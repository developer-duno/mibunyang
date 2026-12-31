import { describe, it, expect } from "vitest";
import { SORTERS } from "./useDataPipeline";
import type { ScoredApt } from "@/types/hooks";

// 세션 488 감사: 저가순("price")이 가격 미상(null·0)을 0원으로 취급해 맨 위로 올려
// 첫 30개가 전부 "가격 미상"이 되던 사고. 미상은 맨 뒤로 가야 한다.

/** 최소 ScoredApt 목 — price 정렬은 apt.price 와 res.total 만 본다. */
const mk = (price: number | null, total = 50): ScoredApt =>
  ({ apt: { price }, res: { total } }) as unknown as ScoredApt;

function sortPrices(prices: (number | null)[]): (number | null | undefined)[] {
  const items = prices.map((p) => mk(p));
  return [...items].sort(SORTERS.price).map((i) => i.apt.price);
}

describe("SORTERS.price — 저가순 (미상은 맨 뒤)", () => {
  it("실제 가격은 오름차순", () => {
    expect(sortPrices([50000, 29000, 41000])).toEqual([29000, 41000, 50000]);
  });

  it("null 가격은 맨 뒤로 (가장 싼 집으로 오인 금지)", () => {
    expect(sortPrices([null, 41000, 29000])).toEqual([29000, 41000, null]);
  });

  it("0 가격도 미상이므로 맨 뒤로", () => {
    expect(sortPrices([0, 41000, 29000])).toEqual([29000, 41000, 0]);
  });

  it("실가격이 미상보다 항상 앞선다 (첫 자리는 반드시 실제 최저가)", () => {
    const sorted = sortPrices([null, 0, 35000, null, 28000]);
    expect(sorted[0]).toBe(28000);
    expect(sorted[1]).toBe(35000);
    // 뒤 3자리는 전부 미상(null·0)
    expect(sorted.slice(2).every((p) => p == null || p === 0)).toBe(true);
  });

  it("양쪽 미상이면 종합점수 tie-break", () => {
    const a = mk(null, 80);
    const b = mk(0, 40);
    // 둘 다 미상 → total 높은 a 가 앞
    expect([a, b].sort(SORTERS.price)[0]).toBe(a);
  });
});

// 👤 12-31 「미분양많은순」은 비율이 아니라 확인된 세대수로 — 열쇠 이름 unsoldRate 는 옛것 그대로다.
describe("SORTERS.unsoldRate — 미분양 많은순 (수가 1 이상인 단지만 앞)", () => {
  const apt = (id: string, fields: Record<string, unknown>, total = 50): ScoredApt =>
    ({ apt: { id, ...fields }, res: { total } }) as unknown as ScoredApt;
  const ids = (items: ScoredApt[]) => [...items].sort(SORTERS.unsoldRate).map((x) => x.apt.id);

  it("세대수 내림차순 — 187 > 14 > 그 밖, 비율은 보지 않는다", () => {
    const items = [
      apt("unknown", { unsold: null, unsoldRate: null }, 99),
      apt("zero", { unsold: 0, unsoldRate: 0, unsoldSource: "govlist" }, 10),
      apt("n14", { unsold: 14, unsoldRate: 90, unsoldSource: "govlist" }),
      apt("n187", { unsold: 187, unsoldRate: 5, unsoldSource: "applyhome" }),
    ];
    expect(ids(items)).toEqual(["n187", "n14", "unknown", "zero"]);
    expect(ids(items.reverse())).toEqual(["n187", "n14", "unknown", "zero"]);
  });

  it("추정한 수로는 줄을 세우지 않는다 — 수를 모르는 단지와 같은 줄에서 종합점수로 선다", () => {
    const items = [
      apt("estimated", { unsold: 900, unsoldRate: 60, unsoldSource: "kosis" }, 40),
      apt("noSource", { unsold: 500, unsoldRate: 50 }, 60),
      apt("unknown", { unsold: null, unsoldRate: null }, 50),
      apt("one", { unsold: 1, unsoldRate: 0.1, unsoldSource: "applyhome" }, 10),
    ];
    expect(ids(items)).toEqual(["one", "noSource", "unknown", "estimated"]);
  });

  it("0세대·명단 비공개·모름은 한 줄 — 그 안에서는 종합점수 순이다", () => {
    const items = [
      apt("hidden", { unsold: null, unsoldSource: "govlist", unsoldListedHidden: true }, 70),
      apt("soldOut", { unsold: 0, unsoldSource: null }, 75),
      apt("unknown", { unsold: null }, 80),
      apt("zero", { unsold: 0, unsoldSource: "govlist" }, 60),
      apt("one", { unsold: 1, unsoldSource: "applyhome" }, 5),
    ];
    expect(ids(items)).toEqual(["one", "unknown", "soldOut", "hidden", "zero"]);
  });

  it("세대수가 같으면 종합점수가 높은 쪽이 앞", () => {
    const items = [
      apt("low", { unsold: 14, unsoldRate: 80, unsoldSource: "govlist" }, 30),
      apt("high", { unsold: 14, unsoldRate: 2, unsoldSource: "applyhome" }, 70),
    ];
    expect(ids(items)).toEqual(["high", "low"]);
  });
});
