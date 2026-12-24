// @ts-check
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { DongTradeLine } from "./DongTradeLine";
import { makeApt } from "@/__tests__/factories";

/**
 * 같은 동 최근 6개월 아파트 매매 실거래 건수 한 줄 (세션 578, 👤 결정 2026-12-25 「동네 실거래 수로 바꾸기」).
 *
 * 지키는 것: 0건과 모름을 가른다 · 옛 네이버 매물 수와 옛 두 출처 대조 줄이 되돌아오지 않는다.
 */

/** 옛 네이버 매물 칸·옛 대조표 값까지 전부 있는 단지 — 새 줄은 dongSale6m·naverBuildYear 만 쓴다
 * @param {Record<string, unknown>} [over] */
const full = (over = {}) =>
  /** @type {any} */ (
    makeApt({
      nearbyMedian: 50000,
      naverNearbyMedian: 55000,
      jeonseRate: 70,
      naverJeonseRate: 68,
      nearbyBuildYear: 2010,
      naverBuildYear: 2020,
      naverSellCount: 12,
      naverJeonseCount: 5,
      naverWolseCount: 3,
      naverNearbyCount: 30,
      naverFetchedAt: new Date().toISOString(),
      dongSale6m: { n: 53, dong: "장안동" },
      ...over,
    })
  );
/** @param {Record<string, unknown>} [over] */
const lineText = (over) => {
  render(<DongTradeLine apt={full(over)} />);
  return screen.getByTestId("dong-trade-line").textContent;
};

describe("DongTradeLine", () => {
  it("건수가 있으면 「동 이름 + 건수 (최근 6개월)」 뒤에 건축연도", () => {
    expect(lineText()).toBe("장안동 아파트 매매 실거래 53건 (최근 6개월) · 주변 단지 평균 건축연도 2020년");
  });

  it("머리는 굵게 · 괄호는 흐리게 — 건수·건축연도는 둘 다 아님", () => {
    render(<DongTradeLine apt={full()} />);
    const spans = [...screen.getByTestId("dong-trade-line").querySelectorAll("span")];
    expect(spans.map((s) => s.textContent)).toEqual(["장안동 아파트 매매 실거래", " (최근 6개월)"]);
    expect(spans[0].style.fontWeight).toBe("700");
  });

  it("0건은 「신고된 거래 없음」 — 「0건」이라 적지 않는다", () => {
    expect(lineText({ dongSale6m: { n: 0, dong: "장안동" }, naverBuildYear: null })).toBe(
      "장안동 아파트 매매 실거래 신고된 거래 없음 (최근 6개월)"
    );
  });

  it.each([
    ["null", null],
    ["빈 글자", ""],
  ])("동 이름이 %s 이면 「같은 동」", (_label, dong) => {
    expect(lineText({ dongSale6m: { n: 3, dong }, naverBuildYear: null })).toBe(
      "같은 동 아파트 매매 실거래 3건 (최근 6개월)"
    );
  });

  it.each([
    [999, "999건"],
    [1234, "1,234건"],
  ])("천 단위 쉼표 — %i → %s", (n, want) => {
    expect(lineText({ dongSale6m: { n, dong: "장안동" } })).toContain(`실거래 ${want} (최근 6개월)`);
  });

  const BROKEN = /** @type {Array<[string, unknown]>} */ ([
    ["null(모름)", null],
    ["칸 자체가 없음", undefined],
    ["빈 객체", {}],
    ["n 이 null", { n: null, dong: "장안동" }],
    ["n 이 글자", { n: "53", dong: "장안동" }],
    ["n 이 NaN", { n: NaN, dong: "장안동" }],
    ["n 이 음수", { n: -1, dong: "장안동" }],
    ["n 이 소수", { n: 2.5, dong: "장안동" }],
    ["객체가 아님", 53],
  ]);
  it.each(BROKEN)("건수를 모르면(%s) 건축연도만 적고, 그것도 없으면 상자를 안 그린다", (_label, dongSale6m) => {
    expect(lineText({ dongSale6m })).toBe("주변 단지 평균 건축연도 2020년");
    const { container } = render(<DongTradeLine apt={full({ dongSale6m, naverBuildYear: null })} />);
    expect(container.firstChild).toBeNull();
  });

  // ⚠️ 뮤테이션 대상: 네이버 매물 수나 옛 대조 줄(주변 시세·전세가율)을 되살리면 red.
  it("값이 있어도 네이버 매물 수·확인 날짜·옛 대조 줄은 안 그린다", () => {
    const { container } = render(<DongTradeLine apt={full()} />);
    const text = container.textContent ?? "";
    for (const gone of ["네이버", "매물", "12건", "전세", "월세", "마지막 확인", "주변 시세", "공공데이터", "차이"]) {
      expect(text, `'${gone}' 가 되살아났다`).not.toContain(gone);
    }
    for (const gone of ["5억", "55,000", "50,000", "2010", "68%", "70%", "30개"]) {
      expect(text, `뺀 값 '${gone}' 이 보인다`).not.toContain(gone);
    }
    expect(container.querySelector("table")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("값이 전혀 없는 단지(기본 팩토리)는 안 그린다", () => {
    const { container } = render(<DongTradeLine apt={/** @type {any} */ (makeApt())} />);
    expect(container.firstChild).toBeNull();
  });
});
