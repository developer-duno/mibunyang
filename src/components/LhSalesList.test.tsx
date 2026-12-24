import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LhSalesList } from "./LhSalesList";
import type { LhComplex, LhNotice, LhSalesResponse } from "@/types/lhSales";

const complex = (name: string, over: Partial<LhComplex> = {}): LhComplex => ({
  name,
  address: `경상북도 포항시 북구 ${name}로 1`,
  region: "경북",
  area: { min: 84.814, max: 84.951 },
  units: 14,
  moveIn: "2020-04",
  price: { min: 17500, max: 17500 },
  ...over,
});
const notice = (over: Partial<LhNotice> = {}): LhNotice => ({
  id: "1",
  agency: "LH",
  title: "포항권 잔여세대 선착순 일반매각 공고",
  corrected: false,
  correcting: false,
  correctionReason: null,
  noticeDate: "2026-12-04",
  closeDate: "2027-10-31",
  contractStart: "2027-01-07",
  contractEnd: "2027-10-31",
  phone: "1600-1004",
  guide: "안내 글",
  url: "https://apply.lh.or.kr/a",
  regions: ["경북"],
  complexes: [complex("가단지")],
  units: 14,
  price: { min: 17500, max: 17500 },
  ...over,
});
const body = (over: Partial<LhSalesResponse> = {}): LhSalesResponse => ({
  ok: true,
  fetchedAt: "",
  notices: [notice()],
  others: [],
  news: [],
  partial: [],
  ...over,
});
const show = (over: Partial<LhSalesResponse> | null, region = "전국", error = false) => {
  const refetch = vi.fn();
  const data = over && body(over);
  render(<LhSalesList sales={{ data, loading: !data && !error, error, refetch }} region={region} />);
  return refetch;
};

describe("LhSalesList", () => {
  it("카드에 이름·지역·면적·세대수·금액과 그 출처·마감·공고 주소를 적는다", () => {
    show({});
    const card = within(screen.getByRole("article", { name: "가단지" }));
    expect(card.getByText("경북 · 전용 84.81~84.95㎡ · 2020.04 입주")).toBeInTheDocument();
    expect(card.getByText("이번 공고 14세대 · 1억 7,500만")).toBeInTheDocument();
    expect(card.getByText("마이홈에 적힌 금액 · 계약금+중도금+잔금")).toBeInTheDocument();
    expect(card.getByText("2027.10.31까지 · 선착순 · 계약 2027.01.07부터")).toBeInTheDocument();
    expect(card.getByRole("link", { name: "LH 공고 보기" })).toHaveAttribute("href", "https://apply.lh.or.kr/a");
  });

  it("모르는 값은 지어내지 않는다 — 금액·세대수·마감일은 공고문으로, 면적은 뺀다", () => {
    show({
      notices: [
        notice({
          units: null,
          price: null,
          closeDate: null,
          complexes: [complex("가단지", { area: null, units: null, price: null })],
        }),
      ],
    });
    expect(screen.getByText("세대수는 공고문에서 확인 · 금액은 공고문에서 확인")).toBeInTheDocument();
    expect(screen.getByText(/^마감일은 공고문에서 확인 · /)).toBeInTheDocument();
    expect(screen.queryByText(/마이홈에 적힌 금액/)).toBeNull();
    expect(screen.queryByText(/이번 공고|㎡/)).toBeNull();
  });

  it("세대수만 모르면 금액은 그대로 보인다", () => {
    show({ notices: [notice({ units: null })] });
    expect(screen.getByText("세대수는 공고문에서 확인 · 1억 7,500만")).toBeInTheDocument();
  });

  it("새 공고를 못 찾은 옛 공고는 「정정 중」, 고친 공고는 「정정 공고」", () => {
    show({ notices: [notice({ corrected: true, correcting: true })], others: [notice({ id: "2", corrected: true })] });
    expect(screen.getAllByText(/^정정 (중|공고) ·/).map((e) => e.textContent)).toEqual(["정정 중 · ", "정정 공고 · "]);
  });

  it("단지가 여럿이면 3곳까지 보이고 나머지는 눌러서 편다", async () => {
    show({ notices: [notice({ complexes: ["가", "나", "다", "라", "마"].map((n) => complex(`${n}단지`)) })] });
    expect(screen.getByRole("article", { name: "가단지" })).toHaveTextContent("가단지 외 4곳");
    expect(screen.queryByText("라단지")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "2곳 더 보기" }));
    expect(screen.getByText("라단지")).toBeInTheDocument();
    expect(screen.getByText("마단지")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /더 보기/ })).toBeNull();
  });

  it("지역 칩은 LH 공고와 다른 기관 둘 다 거른다", () => {
    const gangwon = notice({ id: "2", agency: "강원개발공사", regions: ["강원"], complexes: [complex("산수빌")] });
    show({ others: [gangwon] }, "강원");
    expect(screen.queryByRole("article", { name: "가단지" })).toBeNull();
    expect(screen.getByText("강원에 지금 나온 LH 선착순 공고가 없습니다.")).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "산수빌" })).toHaveTextContent("강원개발공사");
  });

  it("0건과 실패는 다른 화면이고, 실패에는 다시 시도가 있다", async () => {
    show({ notices: [] });
    expect(screen.getByText("지금 나온 LH 선착순 공고가 없습니다.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    const refetch = show(null, "전국", true);
    expect(screen.getByRole("alert")).toHaveTextContent("LH 공고를 불러오지 못했습니다");
    await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("받는 중에는 0건이라고 말하지 않는다", () => {
    show(null);
    expect(screen.queryByText(/없습니다|못했습니다/)).toBeNull();
  });

  it("일부가 빠졌으면 무엇인지 적고, 소식을 못 받았으면 「소식 없음」이라 하지 않는다", () => {
    show({ partial: ["myhome", "news"] });
    expect(screen.getByRole("status")).toHaveTextContent("금액과 다른 기관 공고, 최근 판매 소식");
    expect(screen.queryByText(/올라온 소식이 없습니다/)).toBeNull();
  });

  it("판매 소식은 5개까지, 종류를 붙이고 눌러서 편다", async () => {
    const news = Array.from({ length: 7 }, (_, i) => ({
      id: String(i),
      title: `소식${i}`,
      date: "2026-12-23",
      kind: i ? ("list" as const) : ("end" as const),
      url: "https://apply.lh.or.kr/n",
    }));
    show({ news });
    expect(screen.getByText("판매 종료")).toBeInTheDocument();
    expect(screen.queryByText("소식5")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "소식 2개 더 보기" }));
    expect(screen.getByText("소식6")).toBeInTheDocument();
  });
});
