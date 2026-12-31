// @vitest-environment node
// @ts-check
// 세션719 — 굽기가 미분양 근거 칸을 붙이는 자리.
import { describe, it, expect } from "vitest";
import { attachUnsoldFacts, confirmGuUnsoldMonth } from "./_unsold-facts-bake.mjs";

const NOW = new Date("2026-12-31T00:00:00Z");
const EVENTS = [
  { apartment_id: "b", house_manage_no: "2026930001", raw_response: [{ SUPLY_HSHLDCO: "10", REQ_CNT: "2" }] },
];
const REGIONS = [
  { region: "경기", gu: "평택시", regional_unsold: 3000, recorded_at: "2026-11-05" },
  { region: "경기", gu: "평택시", regional_unsold: 3125, recorded_at: "2026-12-05" },
  { region: "경기", gu: "평택시", regional_unsold: null, recorded_at: "2026-12-20" },
  { region: "경기", gu: null, regional_unsold: 13001, recorded_at: "2026-12-05" },
  { region: "경기", gu: null, regional_unsold: 12000, recorded_at: "2026-11-05" },
  { region: "세종", gu: null, regional_unsold: 43, recorded_at: "2026-12-05" },
  { region: "세종", gu: "세종시", regional_unsold: 43, recorded_at: "2026-12-05" },
  { region: "인천", gu: null, regional_unsold: 3393, recorded_at: "2026-12-05" },
  { region: "부산", gu: "강서구", regional_unsold: 900, recorded_at: "2026-12-05" },
  { region: "서울", gu: "강서구", regional_unsold: 12, recorded_at: "2026-12-05" },
];
const SRC = { events: EVENTS, regions: REGIONS, guUnsoldMonth: "202610", now: NOW };

describe("attachUnsoldFacts", () => {
  it("추정은 지우고 구 합계를, 사실은 그대로 두고 근거를 붙인다", () => {
    const cards = [
      { id: "a", region: "경기", gu: "평택시", unsold: 39, unsoldRate: 2.6, unsoldSource: "kosis" },
      { id: "b", region: "서울", gu: "강서구", unsold: 5, unsoldRate: 1, unsoldSource: "kosis" },
      { id: "c", region: "경기", gu: "평택시", unsold: 72, unsoldRate: 5, unsoldSource: "applyhome" },
    ];
    const [a, b, c] = attachUnsoldFacts(cards, SRC);
    expect(a).toEqual({
      id: "a", region: "경기", gu: "평택시", unsold: null, unsoldRate: null, unsoldSource: null,
      unsoldEstimated: true, unsoldRecord: null, reofferYear: null,
      guUnsold: 3125, guUnsoldPlace: "평택시", guUnsoldMonth: "202610", sidoUnsold: 13001,
    });
    expect(b).toMatchObject({ unsold: null, unsoldRecord: "reoffer", reofferYear: 2026, guUnsold: 12 });
    expect(c).toMatchObject({ unsold: 72, unsoldRate: 5, unsoldSource: "applyhome", unsoldRecord: "fact" });
    expect(c).not.toHaveProperty("unsoldEstimated"); // 지운 단지에만 붙는다
    expect(cards[0].unsold).toBe(39); // 입력은 안 바꾼다
  });

  /** @param {string} region @param {string | null} gu @param {any[]} [regions] */
  const official = (region, gu, regions = []) => {
    const card = { id: "z", region, gu, unsold: 9, unsoldSource: "kosis" };
    const [out] = attachUnsoldFacts([card], { ...SRC, regions: [...REGIONS, ...regions] });
    return [out.guUnsoldPlace, out.guUnsold, out.guUnsoldMonth, out.sidoUnsold];
  };
  /** @param {string} gu @param {number} n */
  const gg = (gu, n) => ({ region: "경기", gu, regional_unsold: n, recorded_at: "2026-12-05" });

  it("세종은 구가 비어도 「세종시」 합계를 붙인다", () => {
    expect(official("세종", null)).toEqual(["세종시", 43, "202610", 43]);
  });
  it("다른 시도는 구가 비면 붙이지 않는다 — 시도 합계로 메우지 않는다", () => {
    expect(official("인천", null)).toEqual([null, null, null, 3393]);
  });

  it("통계가 시 하나로만 낸 값이 구에 복사돼 있으면 시 이름으로 적는다", () => {
    expect(official("경기", "수원시 권선구", [gg("수원시", 14), gg("수원시 권선구", 14)]).slice(0, 2)).toEqual(["수원시", 14]);
  });
  it("구 값이 시 값과 다르면 통계가 구를 따로 낸 것 — 구 이름과 구 값", () => {
    expect(official("경기", "수원시 권선구", [gg("수원시", 14), gg("수원시 권선구", 5)]).slice(0, 2)).toEqual(["수원시 권선구", 5]);
  });
  it("시 줄이 없으면 무엇의 합계인지 몰라 붙이지 않는다", () => {
    expect(official("경기", "수원시 권선구", [gg("수원시 권선구", 14)]).slice(0, 3)).toEqual([null, null, null]);
  });
  it("두 토막이 아닌 구·군·시는 그대로 — 같은 이름의 다른 시도 구와 섞이지 않는다", () => {
    expect(official("서울", "강서구").slice(0, 2)).toEqual(["강서구", 12]);
    expect(official("부산", "강서구").slice(0, 2)).toEqual(["강서구", 900]);
  });

  it("두 표 중 하나라도 0행이면 굽지 않는다", () => {
    expect(() => attachUnsoldFacts([], { ...SRC, events: [] })).toThrow(/applyhome_events 0행/);
    expect(() => attachUnsoldFacts([], { ...SRC, regions: [] })).toThrow(/regions 0행/);
  });
});

describe("confirmGuUnsoldMonth — 구 합계가 어느 달 값인지", () => {
  const cards = Array.from({ length: 10 }, (_, i) => ({ id: `k${i}`, unsold: i + 1, unsoldSource: "kosis" }));
  /** @param {string} month @param {number} n 앞에서 몇 장이 맞나 */
  const points = (month, n) =>
    cards.map((c, i) => ({ apartment_id: c.id, base_month: month, unsold_count: i < n ? c.unsold : 999 }));

  it("추정 카드와 값이 맞는 가장 늦은 달 — 명단이 쓴 더 늦은 달에 끌려가지 않는다", () => {
    const history = [...points("202609", 10), ...points("202610", 10), { apartment_id: "g", base_month: "202611", unsold_count: 3 }];
    expect(confirmGuUnsoldMonth(cards, history)).toEqual({ month: "202610", agree: 10, total: 10 });
  });
  it("열에 아홉이면 확인, 여덟이면 확인 못 함", () => {
    expect(confirmGuUnsoldMonth(cards, points("202610", 9)).month).toBe("202610");
    expect(confirmGuUnsoldMonth(cards, points("202610", 8))).toEqual({ month: null, agree: 8, total: 10 });
  });
  it("묶음의 다른 구성원에 붙은 점도 친다 · 추정 카드가 없으면 확인 못 함", () => {
    const grouped = [{ id: "x", memberIds: ["x", "y"], unsold: 4, unsoldSource: "kosis" }];
    const history = [{ apartment_id: "y", base_month: "202610", unsold_count: 4 }];
    expect(confirmGuUnsoldMonth(grouped, history).month).toBe("202610");
    expect(confirmGuUnsoldMonth([{ id: "x", unsold: 4, unsoldSource: "applyhome" }], history).month).toBeNull();
  });
});
