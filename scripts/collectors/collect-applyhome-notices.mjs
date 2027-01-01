// @ts-check
/**
 * 청약홈 추가 모집 공고 · 경쟁률 원문 수집기 — 창구 넷을 조건 없이 전량 받아 원문 표 둘에 쌓는다.
 * 설계서 `docs/superpowers/specs/2027-01-01-applyhome-reoffer-notices-design.md` §3 · 표 `applyhome_reoffer_notices` · `applyhome_reoffer_cmpet`.
 *
 *   node scripts/collectors/collect-applyhome-notices.mjs [--dry-run] [--out=<경로.json>]   (미리보기 — 인자가 없어도 이것)
 *   node scripts/collectors/collect-applyhome-notices.mjs --apply                          (쓰기)
 *
 * - **쓰기는 `--apply` 를 줄 때만.** 매일 도는 워크플로는 미리보기로만 돈다 — 켜기 전 조건과 같이 바꿀 곳은 설계서 §8-1(사장님 허락 뒤).
 * - 미리보기도 창구는 부른다(하루 11회 = 쪽 2+1+5+3 · 다시 시도는 따로). DB 에는 아무것도 안 쓴다(`collector_runs` · `api_quota_log` 도).
 * - `cond[…]` 를 붙이면 0행이 온다 — 늘 전량을 받는다.
 * - 짝 칸(`apartment_id` · `match_*`)은 보내지 않는다(짝짓기 도구 몫 · 보내면 지워진다). 행은 지우지 않는다.
 * - 받은 줄이 표에 있는 그 창구 줄보다 적으면 그 창구만 안 쓴다(`RNT_SHRINK`). 나머지 창구는 쓴다.
 * - 겹친 줄을 뺀 수가 받은 줄 수보다 몇 줄(`OVERLAP_MAX`) 모자란 것은 `RNT_DUP_ROW` 로 알리고 쓴다 — 원문에 똑같은 줄이 원래 있거나, 받는 사이 새 공고가 앞에 끼어 쪽 경계에서 한 줄이 겹치는 날이 있다. 그보다 많으면 쪽이 되풀이된 것으로 보고 던진다.
 * - 바뀌지 않은 줄도 다시 보낸다 — `fetched_at`(마지막으로 받은 때)이 매일 오르고, 바꾸는 규칙을 고치면 나머지 칸도 따라온다.
 * - `ok_count` = 새로 넣었거나 원문이 바뀐 공고 수(0 인 날이 정상) · `skip_count` = 그대로인 공고 수.
 *   실패가 하나라도 있으면 ok 를 0 으로 적는다 — 감시 ⑬ 은 실패 비율 10% 미만이면 조용해서, 창구 하나가 죽은 날이 묻힌다. 실제로 쓴 수는 `RNT_WROTE` 에.
 * - 표식(`collector_runs.error_message`): `RNT_WROTE …` · 실패 `RNT_FETCH`·`RNT_SHRINK`·`RNT_WRITE`·`RNT_NO_TABLE`·`RNT_ERROR` ·
 *   살펴볼 것 `RNT_REJECT`·`RNT_RATE_ODD`(모자람 ≠ 공급 − 접수)·`RNT_ORPHAN_CMPET`·`RNT_DUP_ROW`·`RNT_DUP_KEY` — 성공 회차에 살펴볼 것이 있으면 앞에 `WARN_STEPS:` 를 붙여 아침 브리핑에 뜨게 한다(그래서 표식 안에 쉼표를 쓰지 않는다).
 */
import { existsSync, writeFileSync } from "node:fs";
import { createReporter, fetchWithRetry, getSupabase, loadEnv, log, logError, recordApiQuota, recordCollectorRun, selectAll, sleep, takeOdcloudPage, upsertBatch } from "./_shared.mjs";
import { normHouseTy, parseCmpetRate } from "./collect-applyhome-remndr.mjs";
import { maskKey } from "./collect-building-register.mjs";

export const PHASE = "applyhome-notices";
export const NOTICE_TABLE = "applyhome_reoffer_notices";
export const CMPET_TABLE = "applyhome_reoffer_cmpet";
const DETAIL_BASE = "https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1";
const CMPET_BASE = "https://api.odcloud.kr/api/ApplyhomeInfoCmpetRtSvc/v1";
/** 창구 넷 — 공고가 앞(경쟁률은 공고에 매달린다). */
export const WINDOWS = /** @type {const} */ ([
  { op: "getRemndrLttotPblancDetail", base: DETAIL_BASE, channel: "remndr", type: "notice" },
  { op: "getOPTLttotPblancDetail", base: DETAIL_BASE, channel: "optl", type: "notice" },
  { op: "getRemndrLttotPblancCmpet", base: CMPET_BASE, channel: "remndr", type: "cmpet" },
  { op: "getOPTLttotPblancCmpet", base: CMPET_BASE, channel: "optl", type: "cmpet" },
]);
export const PER_PAGE = 1000;
export const WRITE_BATCH = 500;
const MAX_TRIES = 3;
/** 요청 하나의 한도 — 네 창구가 다 무응답이어도(15초 × 3번 + 쉼 5초) × 4 = 200초라 워크플로 단계 한도 7분 안에 실패를 남기고 끝난다. */
const REQUEST_TIMEOUT_MS = 15_000;
/** 겹친 줄을 뺀 수가 받은 줄 수보다 이만큼까지 모자란 것은 받는다(머리말). */
const OVERLAP_MAX = 5;
const REJECT_IDS_MAX = 20;

/** @typedef {"remndr" | "optl"} Channel */
/** @typedef {typeof WINDOWS[number]} Window */
/** @typedef {Record<string, unknown>} Raw */
/** @typedef {{ row: Record<string, any> } | { reject: string }} Built */
/** @typedef {{ fresh: number; changed: number; same: number; cmpet: number }} Wrote 실제로 쓴 줄 수 */

// ── 줄 → 행 (순수 함수) ─────────────────────────────────

/** 글자 — 앞뒤 공백을 떼고 비면 null. @param {unknown} v */
const text = (v) => normHouseTy(v);

/** 0 이상 정수 — 콤마는 떼고, 숫자가 아니면 null(0 으로 만들지 않는다). @param {unknown} v @returns {number | null} */
export function intOrNull(v) {
  const s = String(v ?? "").replace(/,/g, "").trim();
  return /^\d+$/.test(s) ? Number(s) : null;
}

/** `YYYY-MM-DD` · `YYYYMMDD` 두 꼴만 → `YYYY-MM-DD`. 없는 날짜(2월 30일)와 다른 꼴은 null. @param {unknown} v @returns {string | null} */
export function dateOrNull(v) {
  const m = /^(\d{4})(-?)(\d{2})\2(\d{2})$/.exec(String(v ?? "").trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[3]), Number(m[4])];
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return days && d >= 1 && d <= days ? `${m[1]}-${m[3]}-${m[4]}` : null;
}

const KIND = /** @type {Record<string, string>} */ ({ "04": "remndr", "06": "illegal_resupply", 11: "optl" });
/** 종류 코드 → 종류. 모르는 코드는 null. @param {unknown} v */
export const kindOf = (v) => (Object.hasOwn(KIND, String(v)) ? KIND[String(v)] : null);

/** @param {unknown} v 공고 관리번호(숫자 10자리)가 아니면 null */
const manageNo = (v) => (/^\d{10}$/.test(String(v ?? "")) ? String(v) : null);

/** 공고 한 줄 → 행. 넣을 수 없는 줄은 까닭(원문 칸 이름)을 준다. @param {Raw} raw @param {Channel} channel @returns {Built} */
export function buildNotice(raw, channel) {
  const house_manage_no = manageNo(raw.HOUSE_MANAGE_NO);
  if (!house_manage_no) return { reject: "HOUSE_MANAGE_NO" };
  const kind = kindOf(raw.HOUSE_SECD);
  if (!kind || (kind === "optl") !== (channel === "optl")) return { reject: "HOUSE_SECD" }; // 창구와 종류가 어긋난 줄도
  const notice_on = dateOrNull(raw.RCRIT_PBLANC_DE);
  if (!notice_on) return { reject: "RCRIT_PBLANC_DE" };
  const pblanc_no = text(raw.PBLANC_NO);
  if (!pblanc_no) return { reject: "PBLANC_NO" };
  const total_supply = intOrNull(raw.TOT_SUPLY_HSHLDCO);
  if (total_supply == null) return { reject: "TOT_SUPLY_HSHLDCO" };
  return { row: {
    channel, house_manage_no, pblanc_no, kind, notice_on, total_supply,
    house_nm: text(raw.HOUSE_NM), supply_addr: text(raw.HSSPLY_ADRES), sido_nm: text(raw.SUBSCRPT_AREA_CODE_NM),
    receipt_begin_on: dateOrNull(raw.SUBSCRPT_RCEPT_BGNDE), receipt_end_on: dateOrNull(raw.SUBSCRPT_RCEPT_ENDDE),
    raw,
  } };
}

/**
 * 모자란 세대수 — `(△N)` 이면 N · 숫자(경쟁률)면 0 · 그 밖은 null(못 읽음). 못 읽은 것을 0 으로 두면 「접수가 다 참」이 된다.
 * @param {unknown} v @returns {number | null}
 */
export function shortfallOrNull(v) {
  const s = String(v ?? "").replace(/,/g, "").trim();
  return /^\d+(\.\d+)?$/.test(s) ? 0 : parseCmpetRate(s).shortfall;
}

/** 경쟁률 한 줄 → 행. @param {Raw} raw @param {Channel} channel @returns {Built} */
export function buildCmpet(raw, channel) {
  const house_manage_no = manageNo(raw.HOUSE_MANAGE_NO);
  if (!house_manage_no) return { reject: "HOUSE_MANAGE_NO" };
  const house_ty = normHouseTy(raw.HOUSE_TY);
  if (!house_ty) return { reject: "HOUSE_TY" };
  const supply = intOrNull(raw.SUPLY_HSHLDCO);
  if (supply == null) return { reject: "SUPLY_HSHLDCO" };
  const shortfall = shortfallOrNull(raw.CMPET_RATE);
  if (shortfall == null) return { reject: "CMPET_RATE" };
  return { row: {
    channel, house_manage_no, house_ty, supply, applicants: intOrNull(raw.REQ_CNT), shortfall,
    tycd: channel === "remndr" ? text(raw.REMNDR_HSHLD_PBLANC_TYCD) : null,
    raw,
  } };
}

/** 검산이 안 맞는 경쟁률 줄 — 접수를 못 읽었거나 모자람 ≠ 공급 − 접수. 받아 둔 원문 3,278줄에서는 0줄이라 뜨면 창구의 꼴이 바뀐 신호다. @param {Record<string, any>} r */
export const isRateOdd = (r) => r.applicants == null || r.shortfall !== Math.max(0, r.supply - r.applicants);

/** 원문 비교용 글자 — 칸 차례에 흔들리지 않는다(jsonb 는 차례를 지키지 않는다). @param {unknown} raw */
export const canon = (raw) => JSON.stringify(raw, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/** 표의 열쇠. @param {Record<string, any>} r */
export const keyOf = (r) => [r.channel, r.house_manage_no, ...(r.house_ty === undefined ? [] : [r.house_ty])].join("|");

// ── 창구 하나의 계획 (순수 함수) ─────────────────────────

/**
 * 받은 줄 → 쓸 행. 새 · 바뀜 · 그대로로 가른다.
 * 똑같은 줄이 두 번 오면(받는 사이 쪽이 밀림) 하나로 치고, 열쇠가 같은데 내용이 다르면 어느 쪽이 맞는지 몰라 둘 다 안 넣는다.
 * @param {Window} win @param {Raw[]} rows @param {Map<string, string>} have 표에 있는 그 창구의 열쇠 → 원문 글자
 */
export function planWindow(win, rows, have) {
  const seen = new Set(), distinct = /** @type {Raw[]} */ ([]);
  for (const r of rows) { const c = canon(r); if (!seen.has(c)) { seen.add(c); distinct.push(r); } }
  const reject = /** @type {Record<string, number>} */ ({}), rejectIds = /** @type {string[]} */ ([]);
  /** @type {Map<string, Record<string, any>[]>} */ const byKey = new Map();
  for (const raw of distinct) {
    const b = win.type === "notice" ? buildNotice(raw, win.channel) : buildCmpet(raw, win.channel);
    if ("reject" in b) { reject[b.reject] = (reject[b.reject] ?? 0) + 1; rejectIds.push(String(raw.HOUSE_MANAGE_NO ?? "?").slice(0, 20)); continue; }
    const k = keyOf(b.row);
    byKey.set(k, [...(byKey.get(k) ?? []), b.row]);
  }
  const fresh = /** @type {Record<string, any>[]} */ ([]), changed = /** @type {Record<string, any>[]} */ ([]), same = /** @type {Record<string, any>[]} */ ([]);
  const dupKeys = /** @type {string[]} */ ([]);
  for (const [k, list] of byKey) {
    if (list.length > 1) { dupKeys.push(k); continue; }
    const old = have.get(k);
    (old === undefined ? fresh : old === canon(list[0].raw) ? same : changed).push(list[0]);
  }
  const rateOdd = win.type === "cmpet" ? [...fresh, ...changed, ...same].filter(isRateOdd).length : 0;
  return { received: distinct.length, dupRow: rows.length - distinct.length, inTable: have.size, shrink: distinct.length < have.size, reject, rejectIds, dupKeys, rateOdd, fresh, changed, same };
}

/** 공고가 표에 없는 경쟁률 줄을 덜어 낸다(부모가 없으면 DB 가 거절한다). @param {Record<string, any>[]} rows @param {Set<string>} parents 공고 열쇠 */
export function splitOrphans(rows, parents) {
  const kept = /** @type {Record<string, any>[]} */ ([]), orphan = /** @type {Record<string, any>[]} */ ([]);
  for (const r of rows) (parents.has(`${r.channel}|${r.house_manage_no}`) ? kept : orphan).push(r);
  return { kept, orphan };
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const o = { apply: false, dryRun: false, out: /** @type {string | null} */ (null) };
  for (const a of argv) {
    if (a === "--apply") o.apply = true;
    else if (a === "--dry-run") o.dryRun = true;
    else if (/^--out=.+/.test(a)) o.out = a.slice("--out=".length);
    else throw new Error(`모르는 인자: ${a}`);
  }
  if (o.apply && o.dryRun) throw new Error("--apply 와 --dry-run 은 같이 쓸 수 없습니다");
  if (o.apply && o.out) throw new Error("--out 은 미리보기에서만 씁니다");
  return o;
}

// ── 받기 · 읽기 ─────────────────────────────────────

/**
 * 창구 하나를 끝까지. 멈춤 신호를 받으면 null(모자란 채로 쓰지 않는다).
 * 쪽이 되풀이되면 줄 수만으로는 총량이 채워지므로, 겹친 줄을 뺀 수가 받은 줄 수보다 `OVERLAP_MAX` 넘게 모자라면 던진다.
 * 총량과 맞대면 총량이 천 단위를 몇 줄 넘긴 날(1,003) 2쪽이 1쪽과 통째로 같아도 지나간다.
 * @param {Window} win @param {{ apiKey: string; rpt: ReturnType<typeof createReporter>; onCall: () => void }} ctx
 * @returns {Promise<Raw[] | null>}
 */
export async function fetchWindow(win, { apiKey, rpt, onCall }) {
  /** @type {Raw[]} */ const rows = [];
  let done = false;
  for (let page = 1; !done; page++) {
    if (rpt.interrupted()) break;
    const url = `${win.base}/${win.op}?page=${page}&perPage=${PER_PAGE}&serviceKey=${encodeURIComponent(apiKey)}`;
    const json = await fetchJson(url, onCall);
    const got = takeOdcloudPage(json, rows.length, win.op);
    rows.push(...got.data);
    done = got.done;
    const distinct = done ? new Set(rows.map(canon)).size : 0;
    if (done && distinct < rows.length - OVERLAP_MAX) throw new Error(`쪽이 겹쳐 모자람 — 겹친 줄을 뺀 ${distinct}건 / 전체 ${json.totalCount}건 · 받은 ${rows.length}건 (${win.op})`);
  }
  return done ? rows : null;
}

/** 쪽 하나 — 나간 요청을 하나하나 세려고 다시 시도를 여기서 돈다(4xx 는 다시 해도 같다). @param {string} url @param {() => void} onCall */
async function fetchJson(url, onCall) {
  for (let i = 1; ; i++) {
    onCall();
    try {
      return await (await fetchWithRetry(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }, 1)).json();
    } catch (e) {
      if (i >= MAX_TRIES || (e instanceof Error && /^HTTP 4/.test(e.message))) throw e;
      await sleep(i ** 2 * 1000);
    }
  }
}

/** 표가 아직 없나(마이그 적용 전). `count` 는 없는 표에도 오류를 안 내서 실제로 한 줄 읽어 본다. @param {any} sb @param {string} table */
async function tableMissing(sb, table) {
  const { error } = await sb.from(table).select("id").limit(1);
  if (!error) return false;
  if (error.code === "PGRST205" || error.code === "42P01") return true;
  throw new Error(`${table} 조회 실패: ${error.message}`);
}

/** 읽은 줄 수 = 표의 줄 수인지 본다 — 덜 읽으면 있는 줄을 「새 줄」로 세고 줄어듦도 놓친다. @param {string} table @param {number} n @param {{ count: number | null; error: any }} res */
function assertAllRead(table, n, { count, error }) {
  if (error || count !== n) throw new Error(`${table} 를 다 읽지 못함 — 읽은 ${n}줄 / 표 ${count}줄${error ? ` (${error.message})` : ""}`);
}

/** @param {any} sb @returns {Promise<Record<string, any>[]>} */
async function readNotices(sb) {
  const rows = await selectAll((c) => c.from("applyhome_reoffer_notices").select("id, channel, house_manage_no, raw"), sb, "id");
  assertAllRead(NOTICE_TABLE, rows.length, await sb.from("applyhome_reoffer_notices").select("id", { count: "exact", head: true }));
  return rows;
}

/** @param {any} sb @returns {Promise<Record<string, any>[]>} */
async function readCmpet(sb) {
  const rows = await selectAll((c) => c.from("applyhome_reoffer_cmpet").select("id, channel, house_manage_no, house_ty, raw"), sb, "id");
  assertAllRead(CMPET_TABLE, rows.length, await sb.from("applyhome_reoffer_cmpet").select("id", { count: "exact", head: true }));
  return rows;
}

/** @param {Record<string, any>[]} rows @param {Channel} channel */
const haveOf = (rows, channel) => new Map(rows.filter((r) => r.channel === channel).map((r) => [keyOf(r), canon(r.raw)]));

// ── 한 회차 ────────────────────────────────────────

/** @param {{ argv?: string[]; sb?: any; now?: Date; apiKey?: string }} [deps] */
export async function main(deps = {}) {
  const args = parseArgs(deps.argv ?? process.argv.slice(2));
  if (args.out && existsSync(args.out)) throw new Error(`--out 파일이 이미 있습니다: ${args.out}`); // 창구를 부르기 전에
  loadEnv();
  const now = deps.now ?? new Date();
  const sb = deps.sb ?? getSupabase();
  const apiKey = deps.apiKey ?? process.env.MOLIT_KEY ?? "";
  const rpt = createReporter(PHASE);
  const st = { calls: 0, ok: 0, skip: 0, fails: /** @type {string[]} */ ([]), warns: /** @type {string[]} */ ([]), notes: /** @type {string[]} */ ([]), wrote: /** @type {Wrote | null} */ (null) };
  try {
    await run(args, { now, sb, apiKey, rpt, st });
  } catch (e) {
    st.fails.push(`RNT_ERROR ${maskKey(e, apiKey)}`);
  } finally { // 쓰다가 던져져도 실제로 쓴 수는 남긴다
    if (st.wrote) st.notes.push(`RNT_WROTE 공고 새 ${st.wrote.fresh} · 바뀜 ${st.wrote.changed} · 그대로 ${st.wrote.same} · 경쟁률 ${st.wrote.cmpet}`);
  }
  const failed = st.fails.length > 0;
  for (const f of st.fails) logError(PHASE, f);
  for (const w of [...st.warns, ...st.notes]) log(PHASE, w);
  log(PHASE, `창구 호출 ${st.calls}회(다시 시도 포함)${args.apply ? "" : " · 미리보기 — DB 에 쓰지 않음"}`);
  if (failed) rpt.fail(st.fails.length); else rpt.success(st.ok);
  rpt.skip(st.skip);
  const s = rpt.summary();
  if (args.apply) {
    await recordApiQuota(PHASE, "MOLIT_KEY", st.calls, deps.sb ?? null);
    const marks = [...st.fails, ...st.warns, ...st.notes].map((m) => m.replace(/,/g, " "));
    const errorMessage = !failed && st.warns.length ? `WARN_STEPS: ${marks.join(", ")}` : marks.join(" · ");
    await recordCollectorRun(PHASE, { ...s, startedAt: now.toISOString(), errorMessage: errorMessage.slice(0, 1800) || null }, deps.sb ?? null);
  }
  return { ...s, calls: st.calls, exitCode: failed ? 1 : 0 };
}

/**
 * @param {ReturnType<typeof parseArgs>} args
 * @param {{ now: Date; sb: any; apiKey: string; rpt: ReturnType<typeof createReporter>; st: { calls: number; ok: number; skip: number; fails: string[]; warns: string[]; notes: string[]; wrote: Wrote | null } }} ctx
 */
async function run(args, { now, sb, apiKey, rpt, st }) {
  if (!apiKey) throw new Error("MOLIT_KEY 가 없습니다");
  const missing = await tableMissing(sb, NOTICE_TABLE) || await tableMissing(sb, CMPET_TABLE);
  if (missing && args.apply) { st.fails.push("RNT_NO_TABLE 표가 없습니다(마이그 20270108000000 적용 전) — 창구를 부르지 않고 멈춤"); return; }
  if (missing) st.notes.push("표가 아직 없음(마이그 적용 전) — 전부 새 줄로 셈");
  const dbNotices = missing ? [] : await readNotices(sb), dbCmpet = missing ? [] : await readCmpet(sb);

  // ── 받기 → 창구별 계획 ──
  /** @type {{ win: Window; plan: ReturnType<typeof planWindow> | null; state: string; orphan: number }[]} */
  const results = [];
  for (const win of WINDOWS) {
    if (rpt.interrupted()) break;
    const r = { win, plan: /** @type {ReturnType<typeof planWindow> | null} */ (null), state: "ok", orphan: 0 };
    results.push(r);
    try {
      const rows = await fetchWindow(win, { apiKey, rpt, onCall: () => { st.calls++; } });
      if (!rows) { r.state = "interrupted"; continue; }
      r.plan = planWindow(win, rows, haveOf(win.type === "notice" ? dbNotices : dbCmpet, win.channel));
    } catch (e) {
      r.state = "fetch_failed";
      st.fails.push(`RNT_FETCH ${win.op} ${maskKey(e, apiKey)}`.slice(0, 300));
      continue;
    }
    const p = r.plan;
    if (p.shrink) { r.state = "shrink"; st.fails.push(`RNT_SHRINK ${win.op} ${p.received}/${p.inTable}`); continue; }
    const rejected = Object.entries(p.reject);
    if (rejected.length) st.warns.push(`RNT_REJECT ${win.op} ${rejected.map(([k, n]) => `${k} ${n}`).join(" ")}`);
    if (p.dupRow) st.warns.push(`RNT_DUP_ROW ${win.op} ${p.dupRow}`);
    if (p.dupKeys.length) st.warns.push(`RNT_DUP_KEY ${win.op} ${p.dupKeys.length}`);
  }
  const usable = (/** @type {string} */ type) => results.filter((r) => r.win.type === type && r.state === "ok" && r.plan);
  const noticePlans = usable("notice"), cmpetPlans = usable("cmpet");
  const rateOdd = cmpetPlans.reduce((n, r) => n + (r.plan?.rateOdd ?? 0), 0);
  if (rateOdd) st.warns.push(`RNT_RATE_ODD ${rateOdd}`);
  st.skip = noticePlans.reduce((n, r) => n + (r.plan?.same.length ?? 0), 0);

  // ── 쓰기 ① 공고 ──
  const at = now.toISOString();
  const wrote = { fresh: 0, changed: 0, same: 0, cmpet: 0 };
  if (args.apply) st.wrote = wrote;
  /** 묶음마다 바로 센다(뒤 묶음에서 던져져도 앞 묶음 수가 남게). @param {keyof Wrote} kind @param {string} table @param {string} conflict @param {Record<string, any>[]} rows @param {Record<string, string>} stamps */
  const write = async (kind, table, conflict, rows, stamps) => {
    for (let i = 0; i < rows.length; i += WRITE_BATCH) {
      if (rpt.interrupted()) break;
      const chunk = rows.slice(i, i + WRITE_BATCH).map((r) => ({ ...r, ...stamps }));
      const done = await upsertBatch(table, chunk, conflict, WRITE_BATCH, sb);
      wrote[kind] += done;
      if (done < chunk.length) st.fails.push(`RNT_WRITE ${table} ${chunk.length - done}줄 못 씀`);
    }
  };
  if (args.apply) {
    // 새 줄 · 바뀐 줄 · 그대로인 줄을 따로 보낸다 — 한 묶음은 칸이 같아야 한다(빠진 칸은 NULL 로 덮인다)
    for (const { plan } of noticePlans) {
      if (!plan) continue;
      await write("fresh", NOTICE_TABLE, "channel,house_manage_no", plan.fresh, { fetched_at: at });
      await write("changed", NOTICE_TABLE, "channel,house_manage_no", plan.changed, { fetched_at: at, raw_changed_at: at });
      await write("same", NOTICE_TABLE, "channel,house_manage_no", plan.same, { fetched_at: at });
    }
    st.ok = wrote.fresh + wrote.changed;
  }

  // ── 쓰기 ② 경쟁률 — 부모가 정말 표에 있는 줄만(공고 쓰기가 일부 실패했을 수 있어 표를 다시 읽는다) ──
  if (!rpt.interrupted()) {
    const parentRows = args.apply ? await readNotices(sb) : [...dbNotices, ...noticePlans.flatMap(({ plan }) => (plan ? [...plan.fresh, ...plan.changed, ...plan.same] : []))];
    const parents = new Set(parentRows.map((r) => `${r.channel}|${r.house_manage_no}`));
    for (const r of cmpetPlans) {
      if (!r.plan) continue;
      const { kept, orphan } = splitOrphans([...r.plan.fresh, ...r.plan.changed, ...r.plan.same], parents);
      r.orphan = orphan.length;
      if (args.apply) await write("cmpet", CMPET_TABLE, "channel,house_manage_no,house_ty", kept, { fetched_at: at });
    }
    const orphans = cmpetPlans.reduce((n, r) => n + r.orphan, 0);
    if (orphans) st.warns.push(`RNT_ORPHAN_CMPET ${orphans}`);
  }

  const report = buildReport(results, at, st.calls, missing);
  for (const [op, w] of Object.entries(report.windows)) log(PHASE, `${op}: ${JSON.stringify(w)}`);
  if (!args.apply) log(PHASE, `종류별 ${JSON.stringify(report.byKind)} · 연도별 ${JSON.stringify(report.byYear)}`);
  if (args.out) writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
}

/**
 * 미리보기 — 수와 공고 번호만 싣는다(원문에는 전화번호 · 사업자 이름이 있다).
 * @param {{ win: Window; plan: ReturnType<typeof planWindow> | null; state: string; orphan: number }[]} results @param {string} at @param {number} calls @param {boolean} tableMissingNow
 */
export function buildReport(results, at, calls, tableMissingNow) {
  const windows = /** @type {Record<string, any>} */ ({}), byKind = /** @type {Record<string, number>} */ ({}), byYear = /** @type {Record<string, Record<string, number>>} */ ({});
  for (const { win, plan: p, state, orphan } of results) {
    windows[win.op] = !p ? { state } : {
      state, received: p.received, inTable: p.inTable, fresh: p.fresh.length, changed: p.changed.length, same: p.same.length,
      reject: p.reject, rejectIds: p.rejectIds.slice(0, REJECT_IDS_MAX), dupRow: p.dupRow, dupKey: p.dupKeys.length, ...(win.type === "cmpet" ? { orphan, rateOdd: p.rateOdd } : {}),
    };
    if (!p || win.type !== "notice") continue;
    for (const r of [...p.fresh, ...p.changed, ...p.same]) {
      const y = r.notice_on.slice(0, 4);
      byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
      byYear[r.kind] ??= {};
      byYear[r.kind][y] = (byYear[r.kind][y] ?? 0) + 1;
    }
  }
  return { kind: "applyhome-notices-preview", at, calls, tableMissing: tableMissingNow, windows, byKind, byYear };
}

const isCLI = !!process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() ?? "");
if (isCLI) {
  main().then((r) => { if (r.exitCode) process.exitCode = r.exitCode; }).catch((err) => {
    logError(PHASE, err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
