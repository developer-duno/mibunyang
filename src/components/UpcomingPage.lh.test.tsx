// 「LH 선착순」 탭이 /api/upcoming 과 따로 사는지
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UpcomingPage } from "./UpcomingPage";

// 탭을 옮길 때 처음 불러오는 화면 조각들 — 이 시험은 안 보는데, 불러와 그리는 데만 2~4초가 걸려 바쁜 날 5초를 넘겼다
vi.mock("@/components/UpcomingCalendar", () => ({ UpcomingCalendar: () => null }));
vi.mock("@/components/UpcomingCardList", () => ({ UpcomingCardList: () => null }));
vi.mock("@/components/SubscribeForm", () => ({ SubscribeForm: () => null }));

const notice = (id: string, region: string) => ({
  id,
  agency: "LH",
  title: `${region} 선착순 공고`,
  noticeDate: "2026-12-04",
  closeDate: "2027-10-31",
  regions: [region],
  complexes: [],
  units: null,
  price: null,
});
const LH = { ok: true, notices: [notice("1", "경북"), notice("2", "전북")], others: [], news: [], partial: [] };
const UPCOMING = {
  ok: true,
  stages: { plan: [], apply: [], sale: [{ id: "u1", name: "분양단지", region: "서울", presaleStage: "분양중" }] },
  calendar: {},
  totals: { plan: 0, apply: 0, sale: 1 },
};
let replies: Record<string, [number, unknown]>;

beforeEach(() => {
  vi.stubEnv("VITE_FEATURE_UPCOMING", "true");
  replies = { "/api/upcoming": [200, UPCOMING], "/api/lh/sales": [200, LH] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const [status, json] = replies[url];
      return { ok: status === 200, status, json: async () => json };
    })
  );
});
afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const open = (path: string) => {
  window.history.replaceState(null, "", path);
  render(<UpcomingPage onOpenDetail={vi.fn()} onBackToMain={vi.fn()} scored={[]} dataLoading={false} />);
};

describe("UpcomingPage — LH 선착순 탭", () => {
  it("탭에 개수가 붙고, 누르면 공고가 보이며 달력은 숨는다", async () => {
    open("/upcoming");
    await userEvent.click(await screen.findByRole("button", { name: "LH 선착순 2" }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.queryByText(/달력으로 보기/)).toBeNull();
  });

  it("지역 칩에 LH 공고 지역이 나오고, 고르면 개수와 카드가 같이 준다", async () => {
    open("/upcoming?stage=lh");
    await userEvent.click(await screen.findByRole("button", { name: "경북" }));
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "LH 선착순 1" })).toBeInTheDocument();
    // 다른 탭으로 옮겨도 고른 지역 칩이 남아 풀 수 있다
    await userEvent.click(screen.getByRole("button", { name: /^전체/ }));
    expect(screen.getByRole("button", { name: "경북" })).toHaveAttribute("aria-pressed", "true");
  });

  it.each([
    ["실패", 500, { ok: false }],
    ["0건", 200, { ...UPCOMING, stages: { plan: [], apply: [], sale: [] }, totals: { plan: 0, apply: 0, sale: 0 } }],
  ])("분양 목록이 %s여도 ?stage=lh 는 공고를 보여 준다", async (_n, status, json) => {
    replies["/api/upcoming"] = [status, json];
    open("/upcoming?stage=lh");
    expect(await screen.findAllByRole("article")).toHaveLength(2);
    expect(screen.queryByText("데이터를 불러오지 못했습니다")).toBeNull();
    expect(screen.queryByText("현재 분양 임박 단지가 없습니다.")).toBeNull();
  });

  it("LH 공고를 못 받으면 탭에 0 을 적지 않고, 다시 시도로 살아난다", async () => {
    replies["/api/lh/sales"] = [502, { ok: false }];
    open("/upcoming?stage=lh");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "LH 선착순" })).toBeInTheDocument();
    replies["/api/lh/sales"] = [200, LH];
    await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
  });
});
