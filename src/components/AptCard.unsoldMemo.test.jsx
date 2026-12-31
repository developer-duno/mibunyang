// @ts-check
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { AptCard } from "./AptCard";
import { makeApt } from "@/__tests__/factories";
import { computeRegionalStats } from "@/scoring/regionalStats";

/*
 * 세션719 — 카드 memo 비교 함수가 구 공식 합계 칩의 재료까지 보는지.
 * (옛 `AptCard.fallbackMemo.test.jsx` 자리 — 그 시험이 지키던 편차 추정 폴백은 지웠다.)
 */
/** 경기 21단지 — 역세권 200~1,200m(가운데 700m) */
function gyeonggiStats() {
  return computeRegionalStats(
    Array.from(
      { length: 21 },
      (_, i) => /** @type {any} */ ({ region: "경기", pp: 1000 + i * 40, unsoldRate: i, subwayDist: 200 + i * 50 })
    )
  );
}

/**
 * @param {any} apt
 * @returns {any}
 */
function makeProps(apt) {
  return {
    apt,
    res: {
      total: 75,
      cats: {
        price: { label: "가격 매력도", total: 70, subs: [] },
        location: { label: "입지·생활권", total: 80, subs: [] },
        product: { label: "상품성", total: 65, subs: [] },
        benefit: { label: "혜택·할인", total: 60, totalWon: 0, rate: 0, subs: [] },
        risk: { label: "안전도", total: 85, subs: [] },
        future: { label: "미래가치", total: 72, subs: [] },
      },
    },
    rank: 1,
    onDetail: vi.fn(),
    isComp: false,
    onComp: vi.fn(),
    isFav: false,
    onFav: vi.fn(),
    profileWeights: { location: 40, product: 20, price: 20, risk: 10, benefit: 5, future: 5 },
    isDesktop: false,
    regionStats: gyeonggiStats(),
  };
}

describe("AptCard — 단지 수를 모를 때 시군구 공식 합계 칩", () => {
  const unknown = makeApt({
    region: "경기",
    gu: "평택시",
    completion: "202506",
    unsold: null,
    unsoldRate: null,
    guUnsold: 3125,
    guUnsoldPlace: "평택시",
    guUnsoldMonth: "202610",
  });

  it("준공 날짜 칩 바로 뒤에 승인한 글자로 나온다", () => {
    const { container } = render(<AptCard {...makeProps(unknown)} />);
    expect(container.textContent).toContain("평택시 전체 미분양 3,125세대 (10월)");
  });

  it("단지 수를 알거나 완판이면 나오지 않는다", () => {
    for (const unsold of [39, 0]) {
      const { container, unmount } = render(<AptCard {...makeProps({ ...unknown, unsold })} />);
      expect(container.textContent).not.toContain("전체 미분양");
      unmount();
    }
  });

  it.each([
    ["guUnsold", 2000, "평택시 전체 미분양 2,000세대 (10월)"],
    ["guUnsoldMonth", "202611", "평택시 전체 미분양 3,125세대 (11월)"],
    ["guUnsoldPlace", "수원시", "수원시 전체 미분양 3,125세대 (10월)"],
  ])("%s 만 바뀌어도 카드가 다시 그려진다", (field, value, text) => {
    const props = makeProps(unknown);
    const { container, rerender } = render(<AptCard {...props} />);
    rerender(<AptCard {...props} apt={{ ...unknown, [field]: value }} />);
    expect(container.textContent).toContain(text);
  });

  it.each([
    ["unsold", 190, "추가 모집 190세대"],
    ["unsoldSource", "govlist", "미분양 187세대"],
  ])("확인된 수의 %s 만 바뀌어도 카드가 다시 그려진다", (field, value, text) => {
    const known = { ...unknown, unsold: 187, unsoldSource: "applyhome" };
    const props = makeProps(known);
    const { container, rerender } = render(<AptCard {...props} />);
    expect(container.textContent).toContain("추가 모집 187세대");
    rerender(<AptCard {...props} apt={{ ...known, [field]: value }} />);
    expect(container.textContent).toContain(text);
    expect(container.textContent).not.toContain("추가 모집 187세대");
  });

  it("단지 수가 새로 확인되면 칩이 사라진다", () => {
    const props = makeProps(unknown);
    const { container, rerender } = render(<AptCard {...props} />);
    rerender(<AptCard {...props} apt={{ ...unknown, unsold: 0 }} />);
    expect(container.textContent).not.toContain("전체 미분양");
  });
});
