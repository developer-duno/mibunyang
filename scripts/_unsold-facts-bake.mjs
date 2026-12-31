// @ts-check
/**
 * 화면 자료를 구울 때 미분양 칸을 「사실」만 남기고 근거 칸을 붙인다 (세션719). 규칙은 `src/utils/unsoldFacts.mjs`.
 * 붙이는 칸: `unsoldRecord`(첫 목록 근거) · `reofferYear`(마지막 다시 모집의 해) · `guUnsold`·`guUnsoldPlace`·`guUnsoldMonth`(시군구 공식 합계와
 * 그 합계가 가리키는 곳 이름·기준월) · `sidoUnsold`(시도 공식 합계 — 홈 막대) · `unsoldEstimated`(추정이라 지운 단지에만 true — 관리자 점수표).
 */
import {
  hideEstimatedUnsold,
  latestReofferById,
  reofferYearOf,
  unsoldRecordOf,
} from "../src/utils/unsoldFacts.mjs";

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
 * @param {Row[]} apartments VIEW `apartments_flat` 카드(임대형 뺀 뒤)
 * @param {{ events: ReofferEvent[], regions: Row[], guUnsoldMonth: string | null, now: Date }} src
 * @returns {Row[]} 새 배열(입력은 안 바꾼다)
 */
export function attachUnsoldFacts(apartments, { events, regions, guUnsoldMonth, now }) {
  // 빈 표로 구우면 첫 목록·구 합계가 조용히 비어 나간다
  if (events.length === 0) throw new Error("applyhome_events 0행 — 다시 모집 기록 없이 굽지 않는다");
  if (regions.length === 0) throw new Error("regions 0행 — 구 합계 없이 굽지 않는다");
  const byId = latestReofferById(events);
  const official = latestOfficialUnsold(regions);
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
    };
  });
}
