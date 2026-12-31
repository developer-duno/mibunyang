// @ts-check
/**
 * 미분양 「사실」만 남기는 규칙 — 단일 출처 (세션719 · 👤 2026-12-31 「추정하면 안 돼」).
 *
 * 통계청 시군구 합계를 세대수 비율로 나눈 수(출처 `kosis`)는 그 단지의 미분양 수가 아니다. DB·VIEW·수집기는 그대로 두고,
 * 화면 자료를 굽는 길목(`scripts/collect-data.mjs`·`scripts/compute-scores.mjs`·`api/supabase/apartments.ts`)이
 * 이 파일의 `hideEstimatedUnsold` 로 거른다. 화면은 거른 자료와 굽기가 붙인 칸(`unsoldRecord`·`reofferYear`·`guUnsold`·`guUnsoldPlace`·`guUnsoldMonth`·`sidoUnsold`·`unsoldNoticeAsOf`)만 읽는다.
 * node 스크립트와 화면(.ts·.tsx)이 같이 읽어 `.mjs` 다(`unsoldState.mjs` 와 같은 자리).
 */
import { countsAsUnsold, isUnsoldListedHidden, unsoldFieldLabel, unsoldName } from "./unsoldState.mjs";

/**
 * @typedef {Record<string, any>} Apt
 * @typedef {"fact" | "reoffer" | "naver"} UnsoldRecord
 * @typedef {{ apartment_id: string, house_manage_no: string | number, raw_response?: unknown }} ReofferEvent
 */

/** 단지에서 직접 온 수·판정으로 치는 출처. 여기에 없는 새 출처 글자는 사실로 치지 않는다(허용 목록). */
const FACT_SOURCES = new Set(["applyhome", "govlist", "hold"]);

/** 「최근」의 길이(달) — 다시 모집 기록·네이버 단계 기록에 같이 쓴다. */
const RECENT_MONTHS = 6;

/**
 * 네이버 「미분양」 단계를 기록으로 치는 두 경계. 분양 정보 수집(`naver-presale.mjs`)은 계속 돈다
 * (2026-12-26 에 끈 것은 매물 창구 — `_naver-land.mjs`). 2026-12 뒤에 본 단계만 치고, 본 지 RECENT_MONTHS 가 지나면
 * 빠진다 — 이 수집이 멈추면 여섯 달 뒤 저절로 다 빠진다. 준공이 2024-01 전이면 단계 글자가 낡은 채 남은 것이라 치지 않는다.
 */
const NAVER_SEEN_FROM = "2026-12";
const NAVER_COMPLETION_FROM = "202401";

/**
 * 추정한 미분양 수를 지운다 — 지울 것이 없으면 **같은 객체**를 돌려준다.
 *   출처가 허용 목록 밖(`kosis` · 모르는 새 글자)이면 0 이든 1 이상이든 추정이다.
 *   출처가 비었고 1 이상이면 어디서 온 수인지 모른다. 출처가 비었고 0 은 완판 확인 명단이 받치므로 둔다.
 * @template {Apt} T
 * @param {T} apt @returns {T}
 */
export function hideEstimatedUnsold(apt) {
  const source = apt.unsoldSource || null;
  const estimated = source == null ? Number(apt.unsold ?? 0) > 0 : !FACT_SOURCES.has(source);
  if (!estimated) return apt;
  return { ...apt, unsold: null, unsoldRate: null, unsoldSource: null };
}

/**
 * 확인된 미분양 수 — 추정한 수와 명단 비공개는 null, 완판 확인은 0. 1 이상이면 상세 「미분양 세대」의 「N세대」와 같은 수다.
 * 수로 줄을 세울 때는 `unsold` 를 바로 읽지 말고 이것을 쓴다(「미분양많은순」).
 * @param {Apt} apt @returns {number | null}
 */
export function knownUnsoldCount(apt) {
  const a = hideEstimatedUnsold(apt);
  return a.unsold == null || isUnsoldListedHidden(a) ? null : Number(a.unsold);
}

/**
 * 확인된 수 한 줄 — 「추가 모집 187세대 · 청약홈 2026년 9월 공고」 · 명단 수는 「미분양 25세대」.
 * 0·모름·비공개·추정한 수는 null(부르는 곳이 자기 글자를 낸다). 단지 정적 장·지역 허브·가까운 단지가 같이 쓴다.
 * @param {Apt} apt @returns {string | null}
 */
export function unsoldLine(apt) {
  const n = knownUnsoldCount(apt);
  return n ? `${unsoldName(apt)} ${unsoldFieldLabel(n, apt)}` : null;
}

/** 그 시각의 한국 날짜 `YYYY-MM-DD`. @param {Date} t */
export function kstDate(t) {
  return new Date(t.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

/** `now`(한국 날짜)에서 RECENT_MONTHS 달 앞 날짜 — 그 달에 없는 날이면 말일. @param {Date} now */
function recentSince(now) {
  const [y, m, d] = kstDate(now).split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m - RECENT_MONTHS, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - RECENT_MONTHS, Math.min(d, lastDay))).toISOString().slice(0, 10);
}

/**
 * 단지 id → 그 단지의 가장 최근 다시 모집(무순위·잔여세대) 기록. 공고 번호 앞 네 자리가 해라 번호가 클수록 새 공고다.
 * @template {ReofferEvent} E
 * @param {Iterable<E>} rows `applyhome_events` 행 @returns {Map<string, E>}
 */
export function latestReofferById(rows) {
  /** @type {Map<string, E>} */
  const byId = new Map();
  for (const r of rows) {
    const prev = byId.get(r.apartment_id);
    if (!prev || String(r.house_manage_no) > String(prev.house_manage_no)) byId.set(r.apartment_id, r);
  }
  return byId;
}

/** 묶음(`memberIds`, 비면 자기 id) 전체에서 가장 최근 다시 모집 기록. @template {ReofferEvent} E @param {Apt} apt @param {Map<string, E>} events */
function latestReoffer(apt, events) {
  const ids = Array.isArray(apt.memberIds) && apt.memberIds.length > 0 ? apt.memberIds : [apt.id];
  const own = ids.map((id) => events.get(String(id))).filter((e) => e != null);
  return latestOf(own);
}

/** @template {ReofferEvent} E @param {E[]} list @returns {E | null} */
function latestOf(list) {
  return list.reduce(
    (/** @type {E | null} */ best, e) =>
      best == null || String(e.house_manage_no) > String(best.house_manage_no) ? e : best,
    null
  );
}

/** 공고 번호 앞 네 자리(해) — 꼴이 어긋나면 null. @param {ReofferEvent | null} e @returns {number | null} */
function noticeYear(e) {
  const m = /^(20\d{2})\d/.exec(String(e?.house_manage_no ?? ""));
  return m ? Number(m[1]) : null;
}

/**
 * 가장 최근 다시 모집의 해 — 공고 날짜는 저장된 곳이 없어 해까지만 안다.
 * @param {Apt} apt @param {Map<string, ReofferEvent>} events latestReofferById 결과 @returns {number | null}
 */
export function reofferYearOf(apt, events) {
  return noticeYear(latestReoffer(apt, events));
}

/** 「1,234」 같은 글자 → 수, 비었거나 수가 아니면 NaN. @param {unknown} v */
function count(v) {
  return v == null || v === "" ? NaN : Number(String(v).replace(/,/g, ""));
}

/**
 * 그 회차가 다 찼나 — 모든 주택형에서 신청 ≥ 공급. 줄이 없거나 공급 수를 모르는 줄이 있으면 다 찼다고 하지 않는다.
 * @param {ReofferEvent} e
 */
function isFullyTaken(e) {
  const lines = Array.isArray(e.raw_response) ? e.raw_response : [];
  return lines.length > 0 && lines.every((x) => (count(x?.REQ_CNT) || 0) >= count(x?.SUPLY_HSHLDCO));
}

/**
 * 「미분양 기록」의 근거 — 첫 목록에 넣는 까닭 하나. **거른 뒤**(`hideEstimatedUnsold`)의 단지를 넘긴다.
 * 지금 남아 있다는 뜻이 아니라 근거가 있다는 뜻이다(손님 안내 문구도 그렇게 적는다).
 *   완판 확인(`unsold === 0`)이면 다른 근거가 있어도 null.
 *   reoffer = 가장 최근 다시 모집 공고의 해가 여섯 달 앞 날짜의 해 이상이고 다 차지 않음(👤 12-31 「다 찬 회차는 빼기」).
 *     「올해」로 재면 새해 첫날 전부 빠진다.
 * @param {Apt} apt @param {Map<string, ReofferEvent>} events latestReofferById 결과 @param {Date} now
 * @returns {UnsoldRecord | null}
 */
export function unsoldRecordOf(apt, events, now) {
  if (apt.unsold === 0) return null;
  if (countsAsUnsold(apt)) return "fact";
  const since = recentSince(now);
  const e = latestReoffer(apt, events);
  if (e && (noticeYear(e) ?? 0) >= Number(since.slice(0, 4)) && !isFullyTaken(e)) return "reoffer";
  if (apt.presaleStage === "미분양" && String(apt.completion ?? "") >= NAVER_COMPLETION_FROM) {
    const seenAt = new Date(String(apt.presaleFetchedAt ?? ""));
    const seen = Number.isNaN(seenAt.getTime()) ? "" : kstDate(seenAt);
    if (seen >= NAVER_SEEN_FROM && seen >= since) return "naver";
  }
  return null;
}

/**
 * 첫 목록·예산 칸·허브 정렬과 제목 수·가까운 단지 정렬이 모두 쓰는 한 판정(목록 수 = 칸 수).
 * `unsoldRecord` 칸이 아예 없으면(이 칸을 굽기 전 자료) 옛 규칙으로 선다. 칸이 있는데 null 이면 「기록 없음」이다.
 * @param {Apt | null | undefined} apt @returns {boolean}
 */
export function inUnsoldList(apt) {
  if (apt == null) return false;
  return apt.unsoldRecord === undefined ? countsAsUnsold(apt) : apt.unsoldRecord != null;
}

/** 기준월 YYYYMM 을 읽는다 — 확인 못 한 달(null·깨진 글자)이면 null. @param {unknown} month */
function readMonth(month) {
  const m = /^(\d{4})(0[1-9]|1[0-2])$/.exec(String(month ?? ""));
  return m ? { year: m[1], month: Number(m[2]) } : null;
}

/** 공식 합계의 출처 글자 — 「국토교통부 2026년 10월」, 달을 모르면 「국토교통부」. @param {unknown} month @returns {string} */
export function officialUnsoldSource(month) {
  const m = readMonth(month);
  return `국토교통부${m ? ` ${m.year}년 ${m.month}월` : ""}`;
}

/**
 * 공식 합계 한 줄 — 상세·단지 정적 장·지역 허브가 같은 글을 쓴다. 곳 이름이나 합계가 없으면 null.
 * @param {string | null | undefined} place 합계가 가리키는 곳 @param {number | null | undefined} total @param {unknown} month
 * @returns {{ label: string, total: string, value: string } | null}
 */
export function officialUnsoldText(place, total, month) {
  if (total == null || !place) return null;
  const text = `${Number(total).toLocaleString("ko-KR")}세대`;
  return { label: `${place} 전체 미분양`, total: text, value: `${text} · ${officialUnsoldSource(month)}` };
}

/**
 * 단지 수를 모를 때만 보여 주는 시군구 공식 합계 — 단지 수·명단 비공개·완판 확인이 있으면 null.
 * @param {Apt | null | undefined} apt
 * @returns {{ label: string, value: string, chip: string } | null}
 *   label·value = 상세 한 줄 · chip = 카드 칩
 */
export function guUnsoldText(apt) {
  if (apt == null || apt.unsold != null || countsAsUnsold(apt)) return null;
  // 이름은 단지의 구(gu)가 아니라 합계가 가리키는 곳 — 수원시 권선구 단지라도 통계는 「수원시」 하나다
  const t = officialUnsoldText(apt.guUnsoldPlace, apt.guUnsold, apt.guUnsoldMonth);
  if (!t) return null;
  const m = readMonth(apt.guUnsoldMonth);
  return { label: t.label, value: t.value, chip: `${t.label} ${t.total}${m ? ` (${m.month}월)` : ""}` };
}
