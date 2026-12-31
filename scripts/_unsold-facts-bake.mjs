// @ts-check
/**
 * 화면 자료를 구울 때 미분양 칸을 「사실」만 남기고 근거 칸을 붙인다 (세션719). 규칙은 `src/utils/unsoldFacts.mjs`.
 * 붙이는 칸: `unsoldRecord`(첫 목록 근거) · `reofferYear`(마지막 다시 모집의 해) · `guUnsold`·`guUnsoldPlace`·`guUnsoldMonth`(시군구 공식 합계와
 * 그 합계가 가리키는 곳 이름·기준월) · `unsoldNoticeAsOf`(청약홈 수를 만든 공고일) · `sidoUnsold`(시도 공식 합계 — 홈 막대) · `unsoldEstimated`(추정이라 지운 단지에만 true — 관리자 점수표).
 */
import {
  hideEstimatedUnsold,
  kstDate,
  latestReofferById,
  reofferYearOf,
  unsoldRecordOf,
} from "../src/utils/unsoldFacts.mjs";
import { selectAll } from "./collectors/_shared.mjs";

/**
 * @typedef {Record<string, any>} Row
 * @typedef {import("../src/utils/unsoldFacts.mjs").ReofferEvent} ReofferEvent
 */

/** 기준월 확인선 — 통계청 추정 카드의 이 비율 이상이 그 달 시계열 점과 값이 같아야 그 달로 친다. */
const MONTH_AGREE_MIN = 0.9;

/**
 * `regions.regional_unsold` 가 어느 달 값인지 — 표에 달이 없다(`recorded_at` 은 인구 수집이 행을 만든 날이다).
 * `collect-unsold-kosis.mjs` 는 한 응답에서 ① 구 합계(최신 달) ② 단지 추정(같은 최신 달) ③ 달마다의 `unsold_history` 점을 쓴다.
 * 그래서 ②와 ③이 값까지 같은 가장 늦은 달이 ①의 달이다. 명단 수집기도 `unsold_history` 에 자기 달 점을 쓰므로 최댓값만 보면 틀린다.
 * 한계: 회차가 ①과 ② 사이에서 끊기면 구 합계만 새 달인데 여기서는 옛 달로 확인된다 — 다음 회차가 바로잡는다.
 * @param {Row[]} apartments 거르기 **전** 카드(출처 `kosis` 가 남아 있는 것)
 * @param {Array<{ apartment_id: string, base_month: string, unsold_count: number | null }>} history
 * @returns {{ month: string | null, agree: number, total: number }} 확인 못 하면 month null(가장 잘 맞은 달의 수를 같이 준다)
 */
export function confirmGuUnsoldMonth(apartments, history) {
  const cards = apartments.filter((a) => a.unsoldSource === "kosis" && a.unsold > 0);
  /** @type {Map<string, Map<string, number | null>>} */
  const byMonth = new Map();
  for (const h of history) {
    const points = byMonth.get(h.base_month) ?? new Map();
    points.set(h.apartment_id, h.unsold_count);
    byMonth.set(h.base_month, points);
  }
  let best = 0;
  for (const month of [...byMonth.keys()].sort().reverse()) {
    const points = /** @type {Map<string, number | null>} */ (byMonth.get(month));
    const agree = cards.filter((a) => [a.id, ...(a.memberIds ?? [])].some((id) => points.get(id) === a.unsold)).length;
    if (agree > 0 && agree / cards.length >= MONTH_AGREE_MIN) return { month, agree, total: cards.length };
    best = Math.max(best, agree);
  }
  return { month: null, agree: best, total: cards.length };
}

/** `시도|시군구` → 가장 최근 공식 합계. 시도 전체 행(gu 없음)은 `시도|` 열쇠로 들어간다. @param {Row[]} regions */
function latestOfficialUnsold(regions) {
  /** @type {Map<string, Row>} */
  const latest = new Map();
  for (const r of regions) {
    if (r.regional_unsold == null) continue;
    const key = `${r.region}|${r.gu ?? ""}`;
    const prev = latest.get(key);
    if (!prev || String(r.recorded_at) > String(prev.recorded_at)) latest.set(key, r);
  }
  return new Map([...latest].map(([key, r]) => [key, /** @type {number} */ (r.regional_unsold)]));
}

/**
 * 단지가 속한 시군구의 공식 합계와 **그 합계가 가리키는 곳 이름**.
 * 통계는 일반구가 있는 시(수원·용인·천안 등)를 시 하나로만 내는데 `regions` 는 그 값을 구마다 복사해 둔다 — 구 줄과 시 줄의
 * 값이 같으면 시 이름으로 적는다(「수원시 권선구 전체 14세대」는 거짓). 시 줄이 없으면 무엇의 합계인지 몰라 붙이지 않는다.
 * 구를 모르는 단지에 시도 합계를 대지 않는다 — 세종만 예외(한 시가 곧 한 구 · 통계에도 「세종시」 줄이 있다).
 * @param {Map<string, number>} official @param {Row} a @returns {{ place: string, total: number } | null}
 */
function guOfficialUnsold(official, a) {
  const gu = a.gu || (a.region === "세종" ? "세종시" : null);
  const total = gu ? official.get(`${a.region}|${gu}`) : undefined;
  if (total == null) return null;
  const [city, ward] = gu.split(" ");
  if (!ward) return { place: gu, total };
  const cityTotal = official.get(`${a.region}|${city}`);
  if (cityTotal == null) return null;
  return { place: cityTotal === total ? city : gu, total };
}

/**
 * 청약홈 공고일의 재료 — VIEW 에 없어 `apartments` 에서 따로 읽는다(읽기만).
 * 못 읽거나 덜 읽어도 굽기를 멈추지 않는다: 까닭을 warn 으로 남기고 빈 배열 → 글자가 달 없이 「청약홈 공고」로 나간다.
 * @param {any} supabase @param {number} minRows 이미 센 `apartments` 행 수 @param {(msg: string) => void} warn
 * @returns {Promise<Row[]>}
 */
export async function loadNoticeRows(supabase, minRows, warn) {
  try {
    /** @type {Row[]} */
    const rows = await selectAll(
      (s) => s.from("apartments").select("id,complex_key,unsold_source,unsold,unsold_as_of"), supabase, "id",
    );
    if (rows.length < minRows) throw new Error(`일부만 읽음 ${rows.length}/${minRows}행`);
    return rows;
  } catch (err) {
    warn(`청약홈 공고일을 못 읽음 — 달 없이 「청약홈 공고」로 굽는다: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/**
 * 카드의 청약홈 수를 만든 공고일을 찾는 함수 — 같은 묶음에서 출처가 청약홈이고 수가 같은 행들 가운데 **가장 새 공고일**.
 * 굽는 날(한국 날짜)보다 뒤인 날짜와 빈 날짜는 읽지 않고, 남는 것이 없으면 null. 그집얼마(`mb_bundle_units.py`)와 같은 규칙이라야
 * 두 사이트의 달이 갈리지 않는다. 묶음 열쇠는 VIEW 와 같고(`COALESCE(complex_key, id)`), 카드의 구성원(`memberIds`)이나 재료 행만 본다 —
 * VIEW 가 구성원에서 뺀 오피스텔 「(오)」 행의 공고일이 아파트 카드에 붙지 않게. `memberIds` 가 없는 카드는 열쇠만 본다.
 * @param {Row[]} rows loadNoticeRows 결과 @param {Date} now @returns {(card: Row) => string | null}
 */
function noticeAsOfFinder(rows, now) {
  const today = kstDate(now);
  const keyOf = (/** @type {unknown} */ bundle, /** @type {unknown} */ n) => `${Number(n)}|${bundle}`;
  /** @type {Map<string, Row[]>} */
  const byKey = new Map();
  for (const r of rows) {
    if (r.unsold_source !== "applyhome" || !r.unsold_as_of || r.unsold_as_of > today) continue;
    const key = keyOf(r.complex_key ?? r.id, r.unsold);
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  return (card) => {
    if (card.unsoldSource !== "applyhome" || !(card.unsold > 0)) return null;
    return (byKey.get(keyOf(card.complexKey ?? card.id, card.unsold)) ?? [])
      .filter((r) => !Array.isArray(card.memberIds) || card.memberIds.includes(r.id) || r.id === card.materialId)
      .map((r) => r.unsold_as_of)
      .sort()
      .at(-1) ?? null;
  };
}

/**
 * @param {Row[]} apartments VIEW `apartments_flat` 카드(임대형 뺀 뒤)
 * @param {{ events: ReofferEvent[], regions: Row[], guUnsoldMonth: string | null, noticeRows: Row[], now: Date }} src
 * @returns {Row[]} 새 배열(입력은 안 바꾼다)
 */
export function attachUnsoldFacts(apartments, { events, regions, guUnsoldMonth, noticeRows, now }) {
  // 빈 표로 구우면 첫 목록·구 합계가 조용히 비어 나간다
  if (events.length === 0) throw new Error("applyhome_events 0행 — 다시 모집 기록 없이 굽지 않는다");
  if (regions.length === 0) throw new Error("regions 0행 — 구 합계 없이 굽지 않는다");
  const byId = latestReofferById(events);
  const official = latestOfficialUnsold(regions);
  const noticeAsOf = noticeAsOfFinder(noticeRows, now);
  return apartments.map((raw) => {
    const a = hideEstimatedUnsold(raw);
    const gu = guOfficialUnsold(official, a);
    return {
      ...a,
      ...(a !== raw && { unsoldEstimated: true }),
      unsoldRecord: unsoldRecordOf(a, byId, now),
      reofferYear: reofferYearOf(a, byId),
      guUnsold: gu?.total ?? null,
      guUnsoldPlace: gu?.place ?? null,
      guUnsoldMonth: gu ? guUnsoldMonth : null,
      sidoUnsold: official.get(`${a.region}|`) ?? null,
      unsoldNoticeAsOf: noticeAsOf(a),
    };
  });
}
