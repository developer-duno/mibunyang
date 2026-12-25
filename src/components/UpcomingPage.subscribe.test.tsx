// 곧 분양 화면과 진짜 신청 칸을 이어서 — 신청이 끝난 뒤 고른 단지와 지역이 어떻게 남는지
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { UpcomingPage } from "./UpcomingPage";
import "./SubscribeForm"; // 첫 시험이 조각 불러오기를 기다리지 않게 미리

vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/components/UpcomingCalendar", () => ({ UpcomingCalendar: () => null }));
// 카드의 「알림」 단추만 남긴다 — 답을 기다리는 동안에도 눌린다
vi.mock("@/components/UpcomingCardList", () => ({
  UpcomingCardList: ({
    items,
    onSubscribe,
  }: {
    items: { id: string; name: string }[];
    onSubscribe: (_id: string) => void;
  }) =>
    items.map((a) => (
      <button key={a.id} type="button" onClick={() => onSubscribe(a.id)}>
        {`${a.name} 알림`}
      </button>
    )),
}));

const UPCOMING = {
  ok: true,
  stages: {
    plan: [],
    apply: [],
    sale: [
      { id: "ap-1", name: "가마을", region: "서울", presaleStage: "분양중" },
      { id: "ap-2", name: "나마을", region: "경기", presaleStage: "분양중" },
    ],
  },
  calendar: {},
  totals: { plan: 0, apply: 0, sale: 2 },
};
/** 신청 창구로 보낸 것들과, 기다리는 답 */
let sent: { region: string | null; apartment_id: string | null }[];
let answer: () => Promise<void>;

beforeEach(() => {
  sent = [];
  vi.stubEnv("VITE_FEATURE_UPCOMING", "true");
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { body: string }) => {
      if (url !== "/api/subscribers") return { ok: true, status: 200, json: async () => UPCOMING };
      sent.push(JSON.parse(init!.body));
      await new Promise<void>((done) => {
        answer = () => act(async () => done());
      });
      return { ok: true, status: 200, json: async () => ({ ok: true, consent_at: "2026-12-25T05:00:00.000Z" }) };
    })
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const pick = (name: string) => fireEvent.click(screen.getByRole("button", { name: `${name} 알림` }));
const picked = (name: string) => screen.queryByText(new RegExp(`「${name}」 알림만 받습니다`));
const region = () => screen.getByRole("combobox", { name: "관심 지역" });
/** 번호와 동의 둘을 채우고 보낸다 — 답은 answer() 를 부를 때 온다 */
const send = () => {
  fireEvent.change(screen.getByPlaceholderText("010-1234-5678"), { target: { value: "010-0000-0001" } });
  for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
  fireEvent.click(screen.getByRole("button", { name: "🔔 알림 받기" }));
};
const open = async () => {
  render(<UpcomingPage onOpenDetail={vi.fn()} onBackToMain={vi.fn()} scored={[]} dataLoading={false} />);
  await screen.findByRole("combobox", { name: "관심 지역" });
};

describe("UpcomingPage — 알림 신청이 끝난 뒤", () => {
  it("신청한 단지는 풀리고, 그 전에 골라 둔 지역도 비며, 완료 글은 남는다", async () => {
    await open();
    fireEvent.change(region(), { target: { value: "경기도" } });
    pick("가마을");
    expect(picked("가마을")).toBeInTheDocument();
    send();
    await answer();
    expect(sent).toMatchObject([{ region: null, apartment_id: "ap-1" }]);
    expect(picked("가마을")).not.toBeInTheDocument();
    expect(region()).toHaveValue("");
    expect(screen.getByText(/알림 신청을 마쳤습니다/)).toBeInTheDocument();
  });

  it("보내는 중에 다른 단지를 고르면 그 단지는 풀리지 않고, 이어서 신청된다", async () => {
    await open();
    pick("가마을");
    send();
    pick("나마을");
    await answer();
    expect(picked("나마을")).toBeInTheDocument();
    send();
    await answer();
    expect(sent.map((s) => s.apartment_id)).toEqual(["ap-1", "ap-2"]);
    expect(picked("나마을")).not.toBeInTheDocument();
  });

  it("지역 신청을 보내는 중에 고른 단지도 풀리지 않는다 · 지역 신청은 고른 지역을 비우지 않는다", async () => {
    await open();
    fireEvent.change(region(), { target: { value: "경기도" } });
    send();
    pick("나마을");
    await answer();
    expect(sent).toMatchObject([{ region: "경기도", apartment_id: null }]);
    expect(picked("나마을")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "지역으로 받기" }));
    expect(region()).toHaveValue("경기도");
  });
});
