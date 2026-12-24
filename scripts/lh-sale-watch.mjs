// @ts-check
/**
 * LH 선착순 공고 감시 — 우리 사이트의 `/api/lh/sales` 를 앞 회차와 견줘 **달라진 것만** 텔레그램으로 알린다.
 *
 * 알리는 것: 새 공고 · 고친 공고(정정) · 판매 종료 · 판매 시작/종료 소식(LH 공지).
 * 실행: Windows 작업 `MibunyangLhSaleWatch`(매일 07:00~21:00, 10분마다) → `lh-sale-watch.bat`.
 *
 * 사용법:
 *   node scripts/lh-sale-watch.mjs            한 회차
 *   node scripts/lh-sale-watch.mjs --dry-run  보낼 글만 화면에(발송·상태 저장·실행 기록 없음)
 *
 * 지키는 것
 *  - 첫 회차는 기준만 저장하고 안 보낸다. 기준은 빠진 자료가 없는 회차로만 잡는다
 *    (빠진 채 잡으면 다음 회차에 「다른 기관 공고」가 전부 새 공고로 나간다).
 *  - 빠진 자료가 있는(`partial`) 회차에는 안 보이는 공고를 종료로 세지 않는다.
 *  - 종료는 **서로 다른 답** 두 번에서 안 보일 때만. 사이트가 앞 회차와 같은 답(`fetchedAt` 이 같음)을 주면 세지 않는다.
 *  - 상태는 **보낸 만큼만** 넘긴다 — 발송이 실패한 건은 다음 회차에 다시 보낸다.
 *  - 상태 파일을 못 쓰면 보내지 않는다(같은 글이 10분마다 나가는 것을 막는다).
 *  - 실행 기록(`collector_runs`)은 하루에 성공 한 줄, 못 보낸 알림이 있거나 기준을 못 잡았으면 실패 한 줄.
 *    실패 줄에는 공고 수를 적지 않는다(성공 0) — 감시 ⑬ 은 실패 비율이 10% 이상일 때만 알려, 11개를 적으면 조용하다.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadEnv, log, logError, recordCollectorRun } from "./collectors/_shared.mjs";
import { sendTelegram } from "./notify-telegram.mjs";

/** @typedef {import("../src/types/lhSales.ts").LhNotice} LhNotice */
/** @typedef {import("../src/types/lhSales.ts").LhSalesResponse} LhSalesResponse */
/** @typedef {{ agency: string, regions: string, title: string, noticeDate: string, closeDate: string | null, label: string, url: string | null, missed: number }} SavedNotice */
/**
 * @typedef {{
 *   ready: boolean,
 *   notices: Record<string, SavedNotice>,
 *   news: Record<string, string>,
 *   fails: number,
 *   failNotified: boolean,
 *   recordedDay: string | null,
 *   failedDay: string | null,
 *   fetchedAt: string,
 * }} WatchState  ready = 기준을 잡았나 · news = 이미 본 소식 번호 → 날짜 · recordedDay/failedDay = 성공/실패를 기록한 날 ·
 *   fetchedAt = 마지막으로 본 답을 사이트가 받은 시각
 */
/** @typedef {{ group: keyof typeof GROUPS, line: string, apply: (state: WatchState) => void }} WatchEvent */
/** @typedef {{ type: "bold", offset: number, length: number }} BoldEntity */
/** @typedef {{ text: string, entities: BoldEntity[] }} Message */

const PHASE = "lh-sale-watch";
export const SALES_URL = "https://www.xn--hg3bi2ac4o1ig57cnoa.com/api/lh/sales";
export const STATE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".lh-sale-watch-state.json");
/** 이만큼 잇달아 안 보여야 종료 */
export const END_AFTER = 2;
/** 이만큼 잇달아 실패하면 한 번 알린다(10분마다 → 약 한 시간) */
export const FAIL_LIMIT = 6;
/** 사이트가 창구에서 받은 지 이만큼 지난 답은 새 답이 아니다(창구가 죽으면 한 시간까지 앞 답을 준다 · 평소엔 길어야 20분) */
export const STALE_MIN = 30;
/** 소식은 30일치만 오므로 그보다 넉넉히 기억한다 */
const NEWS_KEEP_DAYS = 60;
const MAX_TEXT = 4096;

const GROUPS = { new: "새 공고", fix: "고친 공고", end: "판매 종료", newsStart: "판매 시작 소식", newsEnd: "판매 종료 소식" };
const GROUP_ORDER = /** @type {(keyof typeof GROUPS)[]} */ (Object.keys(GROUPS));

/** @returns {WatchState} */
export const emptyState = () => ({
  ready: false,
  notices: {},
  news: {},
  fails: 0,
  failNotified: false,
  recordedDay: null,
  failedDay: null,
  fetchedAt: "",
});

/** @param {Date} now */
const kst = (now) => new Date(now.getTime() + 9 * 3600000);
/** @param {Date} now */
const kstDay = (now) => kst(now).toISOString().slice(0, 10);

// ── 글 ───────────────────────────────────────────────

/** @param {number} manwon */
function won(manwon) {
  const eok = Math.floor(manwon / 10000);
  const rest = Math.round(manwon % 10000);
  return [eok && `${eok}억`, (rest || !eok) && `${rest.toLocaleString("ko-KR")}만원`].filter(Boolean).join(" ");
}

/** @param {string} s @param {number} max */
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * 곳 이름 — 「포항보운메트로타워 외 2곳(경북)」. 단지 이름을 모르면 공고 제목.
 * @param {LhNotice} n
 */
function placeOf(n) {
  const first = n.complexes[0]?.name;
  const more = n.complexes.length - 1;
  const name = first ? first + (more > 0 ? ` 외 ${more}곳` : "") : n.title;
  const where = [n.agency !== "LH" && n.agency, n.regions.join("·")].filter(Boolean).join(" ");
  return cut(name, 80) + (where ? `(${where})` : "");
}

/**
 * 한 공고 한 줄: 곳 · 세대 · 금액 · 마감. 모르는 값은 0 이 아니라 까닭을 적는다.
 * @param {LhNotice} n
 * @param {LhSalesResponse["partial"]} partial
 */
function noticeLine(n, partial) {
  const price = n.price
    ? n.price.min === n.price.max
      ? won(n.price.min)
      : `${won(n.price.min)} ~ ${won(n.price.max)}`
    : `금액 — ${partial.includes("myhome") ? "마이홈이 답하지 않음" : "공고문에서 확인"}`;
  const units = n.units != null ? `${n.units.toLocaleString("ko-KR")}세대` : "세대수 — 공고문에서 확인";
  const close = n.closeDate ? `${n.closeDate}까지` : "마감일 — 공고문에서 확인";
  return `${placeOf(n)} · ${units} · ${price} · ${close}${n.correcting ? " · 정정 중" : ""}`;
}

/** @param {string | null} url */
const link = (url) => (url ? `\n    → 공고: ${url}` : "");

/** @param {Date} now */
function head(now) {
  const d = kst(now);
  const day = "일월화수목금토"[d.getUTCDay()];
  const time = d.toISOString().slice(11, 16);
  return `📋 LH 선착순 공고 알림\n${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${day}) ${time}`;
}

/**
 * 머리 줄 · 「■ 결론」 · 번호 칸 제목을 굵게. 위치 단위 = UTF-16 = JS `length`.
 * @param {string} text
 * @returns {Message}
 */
function withBold(text) {
  /** @type {BoldEntity[]} */
  const entities = [];
  let offset = 0;
  for (const line of text.split("\n")) {
    if (offset === 0 || /^\d+\. /.test(line)) entities.push({ type: "bold", offset, length: line.length });
    else if (line.startsWith("■ 결론")) entities.push({ type: "bold", offset, length: 4 });
    offset += line.length + 1;
  }
  return { text, entities };
}

/**
 * 달라진 것 → 글 한 통.
 * @param {WatchEvent[]} events
 * @param {Date} now
 * @returns {Message}
 */
export function formatEvents(events, now) {
  const groups = GROUP_ORDER.map((g) => ({ title: GROUPS[g], lines: events.filter((e) => e.group === g) })).filter(
    (g) => g.lines.length,
  );
  const sum = groups.map((g) => `${g.title} ${g.lines.length}건`).join(", ");
  const body = groups.map((g, i) => `${i + 1}. ${g.title}\n${g.lines.map((e) => `  - ${e.line}`).join("\n")}`);
  return withBold([head(now), `■ 결론\n${sum}이 있습니다.`, ...body].join("\n\n"));
}

/**
 * 4,096자를 넘지 않게 여러 통으로 나눈다 — 통마다 어떤 건이 실렸는지 알아야 보낸 만큼만 상태를 넘긴다.
 * @param {WatchEvent[]} events
 * @param {Date} now
 */
export function splitEvents(events, now) {
  const sorted = GROUP_ORDER.flatMap((g) => events.filter((e) => e.group === g));
  /** @type {WatchEvent[][]} */
  const out = [];
  for (const e of sorted) {
    const last = out.at(-1);
    if (last && formatEvents([...last, e], now).text.length <= MAX_TEXT) last.push(e);
    else out.push([e]);
  }
  return out;
}

/** @param {Date} now @param {string} reason */
export const formatFailure = (now, reason) =>
  withBold(
    `${head(now)}\n\n■ 결론 LH 선착순 공고를 한 시간 가까이 확인하지 못했습니다.\n` +
      `  - ${FAIL_LIMIT}번 잇달아 실패 — ${cut(reason, 200)}\n` +
      `    → 다시 되면 한 번 더 알려 드립니다. 그동안 나온 공고도 그때 함께 알립니다.`,
  );

/** @param {Date} now */
export const formatRecovery = (now) =>
  withBold(`${head(now)}\n\n■ 결론 LH 선착순 공고 확인이 다시 됩니다.\n  - 멈춘 동안 달라진 것이 있으면 이어서 알립니다.`);

// ── 견주기 ───────────────────────────────────────────

/** @param {LhNotice} n @returns {SavedNotice} */
const saved = (n) => ({
  agency: n.agency,
  regions: [...n.regions].sort().join("·"),
  title: n.title.replace(/\s/g, ""),
  noticeDate: n.noticeDate,
  closeDate: n.closeDate,
  label: placeOf(n),
  url: n.url,
  missed: 0,
});

/**
 * 기준을 잡는다 — 지금 보이는 것을 전부 「이미 아는 것」으로.
 * @param {WatchState} state
 * @param {LhSalesResponse} data
 * @returns {WatchState}
 */
function baseline(state, data) {
  return {
    ...state,
    ready: true,
    fetchedAt: data.fetchedAt,
    notices: Object.fromEntries([...data.notices, ...data.others].map((n) => [n.id, saved(n)])),
    news: Object.fromEntries(data.news.map((n) => [n.id, n.date])),
  };
}

/**
 * 앞 회차와 견준다. 알릴 것은 `events`(보낸 뒤 `apply`), 알리지 않고 바로 넘길 것은 `state` 에 담는다.
 * @param {WatchState} prev
 * @param {LhSalesResponse} data
 * @param {Date} now
 * @returns {{ state: WatchState, events: WatchEvent[] }}
 */
export function compare(prev, data, now) {
  const state = structuredClone(prev);
  /** @type {WatchEvent[]} */
  const events = [];
  const list = [...data.notices, ...data.others];
  const ids = new Set(list.map((n) => n.id));
  const partial = data.partial.length > 0;
  const freshAnswer = data.fetchedAt > prev.fetchedAt;
  if (freshAnswer) state.fetchedAt = data.fetchedAt;
  /** 정정으로 번호가 바뀐 옛 공고 — 종료로 세지 않는다 @type {Set<string>} */
  const replaced = new Set();

  for (const n of list) {
    const known = state.notices[n.id];
    if (known) {
      // 빠진 자료가 있는 회차의 이름으로 덮지 않는다
      state.notices[n.id] = partial ? { ...known, closeDate: n.closeDate, missed: 0 } : saved(n);
      continue;
    }
    const next = saved(n);
    const oldId = Object.keys(state.notices).find((id) => {
      const o = state.notices[id];
      return (
        !ids.has(id) && !replaced.has(id) && o.agency === next.agency && o.regions === next.regions && o.title === next.title
      );
    });
    if (oldId) replaced.add(oldId);
    // 최근 정정이 내려가 앞 공고가 다시 보이는 것은 새 소식이 아니다
    if (oldId && next.noticeDate < state.notices[oldId].noticeDate) {
      delete state.notices[oldId];
      state.notices[n.id] = next;
      continue;
    }
    const fix = !!oldId && n.corrected;
    const reason = fix && n.correctionReason ? `\n    → 고친 까닭: ${cut(n.correctionReason.replace(/\s+/g, " "), 150)}` : "";
    events.push({
      group: fix ? "fix" : "new",
      line: noticeLine(n, data.partial) + reason + link(n.url),
      apply: (s) => {
        if (oldId) delete s.notices[oldId];
        s.notices[n.id] = next;
      },
    });
  }

  if (!partial) {
    const today = kstDay(now);
    for (const [id, o] of Object.entries(state.notices)) {
      if (ids.has(id) || replaced.has(id)) continue;
      if (o.missed < END_AFTER && freshAnswer) o.missed += 1;
      if (o.missed < END_AFTER) continue;
      const why = !o.closeDate
        ? "공고 목록에서 내려감"
        : o.closeDate < today
          ? `마감일(${o.closeDate})이 지남`
          : `마감일(${o.closeDate}) 전에 공고 목록에서 내려감`;
      events.push({
        group: "end",
        line: `${o.label} · ${why}${link(o.url)}`,
        apply: (s) => void delete s.notices[id],
      });
    }
  }

  for (const n of data.news) {
    if (state.news[n.id]) continue;
    if (n.kind === "list") {
      state.news[n.id] = n.date;
      continue;
    }
    events.push({
      group: n.kind === "start" ? "newsStart" : "newsEnd",
      line: `${cut(n.title, 150)} · ${n.date}${link(n.url)}`,
      apply: (s) => void (s.news[n.id] = n.date),
    });
  }
  const keepFrom = kstDay(new Date(now.getTime() - NEWS_KEEP_DAYS * 86400000));
  for (const [id, date] of Object.entries(state.news)) if (date < keepFrom) delete state.news[id];

  return { state, events };
}

// ── 한 회차 ──────────────────────────────────────────

/** 실패하면 사장님이 읽을 쉬운 말로 던진다(원문은 cause) @param {typeof fetch} fetchFn @param {Date} now @returns {Promise<LhSalesResponse>} */
async function getSales(fetchFn, now) {
  const res = await fetchFn(SALES_URL, { signal: AbortSignal.timeout(40000) }).catch((cause) => {
    throw new Error("우리 사이트에 연결하지 못함", { cause });
  });
  if (!res.ok) throw new Error(`우리 사이트가 ${res.status} 로 답함`);
  const data = /** @type {any} */ (await res.json().catch(() => null));
  if (data?.ok !== true || ![data.notices, data.others, data.news, data.partial].every(Array.isArray)) {
    throw new Error("우리 사이트가 준 답을 읽지 못함");
  }
  const ageMin = (now.getTime() - Date.parse(data.fetchedAt)) / 60000;
  if (!(ageMin <= STALE_MIN)) throw new Error("우리 사이트가 LH 자료를 새로 받지 못해 앞서 받은 답만 줌");
  return data;
}

/** @param {string} file @returns {WatchState} */
export function readState(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return emptyState();
    throw err;
  }
  try {
    return { ...emptyState(), ...JSON.parse(raw) };
  } catch {
    logError(PHASE, "상태 파일이 깨져 기준을 새로 잡습니다");
    return emptyState();
  }
}

/** @param {string} file @param {WatchState} state */
export function writeState(file, state) {
  writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 1));
  renameSync(`${file}.tmp`, file);
}

/**
 * @param {{
 *   now: Date,
 *   dryRun?: boolean,
 *   load?: () => WatchState,
 *   save?: (state: WatchState) => void,
 *   fetchFn?: typeof fetch,
 *   send?: typeof sendTelegram,
 *   record?: typeof recordCollectorRun,
 *   print?: (text: string) => void,
 *   telegramReady?: boolean,
 * }} opts 시각·창구·발송을 밖에서 넣는다(시험용)
 * @returns {Promise<{ ok: boolean, sent: number, unsent: number }>}
 */
export async function runOnce({
  now,
  dryRun = false,
  load = () => readState(STATE_FILE),
  save = (s) => writeState(STATE_FILE, s),
  fetchFn = fetch,
  send = sendTelegram,
  record = recordCollectorRun,
  print = console.log,
  telegramReady = Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
}) {
  let state = load();
  let sent = 0;
  let unsent = 0;
  const keep = () => {
    if (!dryRun) save(state);
  };
  const startedAt = now.toISOString();
  const day = kstDay(now);
  /** 실패는 하루 한 줄 · 성공 수는 늘 0(머리말) — 까닭은 감시 글에 앞 80자만 보인다 @param {string} errorMessage */
  const recordFailure = async (errorMessage) => {
    if (dryRun || state.failedDay === day) return;
    await record(PHASE, { status: "failure", ok: 0, fail: Math.max(unsent, 1), skip: 0, errorMessage, startedAt });
    state.failedDay = day;
    keep();
  };
  const unsentReason = () => `텔레그램 알림 ${unsent}통을 못 보냄 — 까닭은 lh-sale-watch.log`;

  if (!telegramReady && !dryRun) {
    logError(PHASE, "텔레그램 설정(TELEGRAM_BOT_TOKEN·TELEGRAM_CHAT_ID)이 없어 알릴 수 없음 — 확인하지 않고 끝냄");
    await recordFailure("텔레그램 설정이 없어 알릴 수 없음");
    return { ok: false, sent, unsent };
  }

  /** @param {Message} m */
  const deliver = async (m) => {
    if (dryRun) {
      print(m.text);
      return true;
    }
    const r = await send(m.text, { entities: m.entities });
    if (r.sent) sent += 1;
    else {
      unsent += 1;
      logError(PHASE, `텔레그램 미전송: ${r.reason ?? "까닭 모름"}`);
    }
    return r.sent;
  };

  /** @type {LhSalesResponse} */
  let data;
  try {
    data = await getSales(fetchFn, now);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    state.fails += 1;
    logError(PHASE, `확인 실패 ${state.fails}번째: ${reason}${err instanceof Error && err.cause ? ` (${err.cause})` : ""}`);
    keep();
    if (state.fails >= FAIL_LIMIT && !state.failNotified && (await deliver(formatFailure(now, reason)))) {
      state.failNotified = true;
      keep();
    }
    if (unsent) await recordFailure(unsentReason());
    return { ok: false, sent, unsent };
  }

  state.fails = 0;
  /** @type {WatchEvent[]} */
  let events = [];
  if (state.ready) ({ state, events } = compare(state, data, now));
  else if (!data.partial.length) {
    state = baseline(state, data);
    log(PHASE, `기준 저장: 공고 ${Object.keys(state.notices).length}개 · 소식 ${data.news.length}개(첫 회차라 안 보냄)`);
  } else log(PHASE, `빠진 자료(${data.partial.join(", ")})가 있어 기준을 다음 회차에 잡음`);
  keep();

  if (state.failNotified && (await deliver(formatRecovery(now)))) {
    state.failNotified = false;
    keep();
  }
  for (const part of splitEvents(events, now)) {
    if (!(await deliver(formatEvents(part, now)))) continue;
    for (const e of part) e.apply(state);
    keep();
  }

  const ok = data.notices.length;
  if (unsent) await recordFailure(unsentReason());
  else if (!state.ready) await recordFailure(`알림 기준을 아직 못 잡음 — 빠진 자료: ${data.partial.join(", ")}`);
  else if (!dryRun && state.recordedDay !== day) {
    // 0건도 정상 실행이다 — skip 1 로 남겨 감시가 「빈 성공」으로 읽지 않게
    await record(PHASE, { status: "success", ok, fail: 0, skip: ok ? 0 : 1, startedAt });
    state.recordedDay = day;
    keep();
  }
  log(PHASE, `공고 ${data.notices.length} · 다른 기관 ${data.others.length} · 달라진 것 ${events.length} · 보냄 ${sent} · 못 보냄 ${unsent}`);
  return { ok: unsent === 0, sent, unsent };
}

const argv1 = process.argv[1];
if (argv1 && path.basename(argv1) === "lh-sale-watch.mjs") {
  loadEnv();
  runOnce({ now: new Date(), dryRun: process.argv.includes("--dry-run") })
    .then((r) => {
      if (!r.ok) process.exitCode = 1;
    })
    .catch((/** @type {unknown} */ err) => {
      logError(PHASE, err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
