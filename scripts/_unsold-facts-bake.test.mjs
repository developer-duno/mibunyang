// @vitest-environment node
// @ts-check
// 세션719 — 굽기가 미분양 근거 칸을 붙이는 자리.
import { describe, it, expect } from "vitest";
import { attachUnsoldFacts, confirmGuUnsoldMonth, loadNoticeRows } from "./_unsold-facts-bake.mjs";
import { makeFakeSupabase } from "./_fake-supabase.mjs";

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
const SRC = { events: EVENTS, regions: REGIONS, guUnsoldMonth: "202610", noticeRows: [], now: NOW };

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
      unsoldNoticeAsOf: null,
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

describe("unsoldNoticeAsOf — 청약홈 수를 만든 공고일", () => {
  /** @param {string} id @param {string | null} key @param {any} [o] */
  const row = (id, key, o = {}) => ({ id, complex_key: key, unsold_source: "applyhome", unsold: 187, unsold_as_of: "2026-09-22", ...o });
  const CARD = { id: "ah-1", complexKey: "K", unsold: 187, unsoldSource: "applyhome" };
  /** @param {any[]} noticeRows @param {any} [card] @param {Date} [now] */
  const asOf = (noticeRows, card = CARD, now = NOW) => attachUnsoldFacts([card], { ...SRC, noticeRows, now })[0].unsoldNoticeAsOf;

  it("묶음 안 청약홈·같은 수 행의 날짜 — 여럿이면 가장 새 날(행 차례와 무관), 빈 날짜는 건너뛴다", () => {
    const rows = [row("ah-1", "K"), row("ah-2", "K", { unsold_as_of: "2026-10-05" }), row("ah-3", "K", { unsold_as_of: null })];
    expect(asOf([rows[0]])).toBe("2026-09-22");
    expect(asOf(rows)).toBe("2026-10-05");
    expect(asOf([...rows].reverse())).toBe("2026-10-05");
  });
  it("오늘 뒤의 날짜는 읽지 않는다 — 오늘은 한국 날짜다", () => {
    const rows = [row("ah-1", "K"), row("ah-2", "K", { unsold_as_of: "2026-10-05" })];
    // 한국 10-04 23:59 → 아직 앞날 · 1분 뒤(세계시는 여전히 10-04) 한국은 10-05 → 오늘
    expect(asOf(rows, CARD, new Date("2026-10-04T14:59:00Z"))).toBe("2026-09-22");
    expect(asOf(rows, CARD, new Date("2026-10-04T15:00:00Z"))).toBe("2026-10-05");
    expect(asOf(rows.slice(1), CARD, new Date("2026-10-04T14:59:00Z"))).toBeNull();
  });
  it("날짜를 아는 행이 없으면 null", () => {
    expect(asOf([row("ah-1", "K", { unsold_as_of: null })])).toBeNull();
    expect(asOf([])).toBeNull();
  });
  it("수가 다른 행 · 출처가 다른 행 · 다른 묶음은 보지 않는다", () => {
    const other = { unsold_as_of: "2026-12-01" }; // 더 새 날짜라 섞이면 이쪽이 이긴다
    const rows = [
      row("ah-1", "K"),
      row("ah-2", "K", { ...other, unsold: 5 }),
      row("ap-3", "K", { ...other, unsold_source: "kosis" }),
      row("ah-4", "K2", other),
    ];
    expect(asOf(rows)).toBe("2026-09-22");
    expect(asOf(rows.slice(1))).toBeNull();
  });
  it("구성원이 아닌 같은 열쇠의 (오) 행은 보지 않는다 — VIEW 의 memberIds 는 (오) 를 뺀다", () => {
    const card = { ...CARD, memberIds: ["ah-1", "ah-2"], materialId: "ah-1" };
    const off = row("ah-9", "K", { unsold_as_of: "2026-12-01" });
    expect(asOf([row("ah-1", "K"), off], card)).toBe("2026-09-22");
    expect(asOf([row("ah-1", "K"), row("ah-2", "K", { unsold_as_of: "2026-10-05" }), off], card)).toBe("2026-10-05");
    expect(asOf([row("ah-1", "K", { unsold_as_of: null }), off], card)).toBeNull();
    // 묶음이 (오) 뿐이면 그 행이 재료다 · 구성원 칸이 없는 카드(옛 VIEW)는 열쇠만 본다
    expect(asOf([off], { ...card, materialId: "ah-9" })).toBe("2026-12-01");
    expect(asOf([row("ah-1", "K"), off])).toBe("2026-12-01");
  });
  it("묶음 열쇠가 없는 행은 id 가 열쇠다(VIEW 의 COALESCE(complex_key, id) 와 같다)", () => {
    expect(asOf([row("ah-1", null)], { ...CARD, complexKey: "ah-1" })).toBe("2026-09-22");
    expect(asOf([row("ah-1", null)], { ...CARD, complexKey: null })).toBe("2026-09-22");
  });
  it("카드 수가 청약홈 값 1 이상이 아니면 붙이지 않는다", () => {
    for (const o of [{ unsoldSource: "govlist" }, { unsoldSource: "kosis" }, { unsold: 0 }, { unsold: null }]) {
      const card = { ...CARD, ...o };
      expect(asOf([row("ah-1", "K", { unsold: card.unsold })], card)).toBeNull();
    }
  });

  it("apartments 의 다섯 칸만 읽어 그대로 돌려준다", async () => {
    /** @type {string[]} */
    const warns = [];
    /** @type {string[][]} */
    const asked = [];
    const rows = [row("a", "K"), row("b", null)];
    const fake = makeFakeSupabase(/** @type {any} */ (rows));
    const sb = {
      from: (/** @type {string} */ t) => ({
        select: (/** @type {string} */ cols) => (asked.push([t, cols]), fake.from(t).select(cols)),
      }),
    };
    expect(await loadNoticeRows(sb, 2, (m) => warns.push(m))).toEqual(rows);
    expect(asked).toEqual([["apartments", "id,complex_key,unsold_source,unsold,unsold_as_of"]]);
    expect(warns).toEqual([]);
  });
  it("못 읽거나 덜 읽으면 경고 한 줄과 빈 배열 — 굽기는 살고 날짜는 전부 null", async () => {
    /** @type {string[]} */
    const warns = [];
    const denied = makeFakeSupabase(/** @type {any} */ ([row("ah-1", "K")]), { selectError: "permission denied for table apartments" });
    const failed = await loadNoticeRows(denied, 1, (m) => warns.push(m));
    const partial = await loadNoticeRows(makeFakeSupabase(/** @type {any} */ ([row("ah-1", "K")])), 2, (m) => warns.push(m));
    expect([failed, partial]).toEqual([[], []]);
    expect(warns).toHaveLength(2);
    expect(warns[0]).toMatch(/공고일을 못 읽음.*permission denied/);
    expect(warns[1]).toMatch(/일부만 읽음 1\/2행/);
    expect(asOf(failed)).toBeNull();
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
