// @ts-check
/**
 * App.jsx 통합 테스트
 *
 * 13개 훅 + 9개 useMemo를 사용하는 App 컴포넌트의 스모크 테스트.
 * 핵심 동작(렌더링, 프로필 변경, 탭 전환, 에러 표시)을 검증합니다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, waitFor, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// --- 팩토리 함수: 테스트용 아파트 데이터 ---
function makeTestApartments() {
  return [
    {
      id: "apt1",
      name: "테스트파크1차",
      region: "경기",
      gu: "수원시",
      builder: "현대건설",
      completion: "2025-06-01",
      price: 50000,
      area: 84,
      pp: 595,
      nearbyMedian: 55000,
      jeonseRate: 70,
      pir: 5,
      psr: 0.9,
      dataReliability: 80,
      subwayDist: 500,
      busRoutes: 10,
      icDist: 5,
      ktxDist: 15,
      schoolScore: 70,
      schoolGrade: "B+",
      hospital: 3,
      mart: 2,
      conv: 5,
      park: 2,
      cafe: 10,
      culture: 2,
      bank: 2,
      pharmacy: 3,
      view: "그린",
      sunlight: "양호",
      noise: 55,
      noxious: [],
      noxiousDist: null,
      units: 1000,
      parkingRatio: 1.3,
      floorAreaRatio: 220,
      exclusiveRatio: 78,
      maxFloor: 25,
      energyGrade: 2,
      greenBldg: null,
      hasPool: false,
      layout: "4베이판상",
      quakeDesign: true,
      discountPct: 5,
      loanFree: true,
      loanFreePct: 60,
      optionFree: true,
      optionValue: 500,
      balconyFree: true,
      balconyValue: 800,
      cashback: 200,
      unsold: 150,
      unsoldRate: 15,
      recentTrades6m: 20,
      dsr40pass: true,
      hugGuarantee: true,
      builderCreditGrade: "AA",
      builderDebtRatio: 100,
      supplyRatio: 100,
      popGrowth: 0.3,
      netMigration: 500,
      transitDev: "GTX-C 착공",
      devDist: 1,
      cityDev: "신도시",
      industryDev: "테크노밸리",
    },
    {
      id: "apt2",
      name: "힐스테이트강남",
      region: "서울",
      gu: "강남구",
      builder: "현대건설",
      completion: "2026-01-01",
      price: 80000,
      area: 84,
      pp: 952,
      nearbyMedian: 90000,
      jeonseRate: 60,
      pir: 8,
      psr: 1.2,
      dataReliability: 90,
      subwayDist: 200,
      busRoutes: 15,
      icDist: 3,
      ktxDist: 10,
      schoolScore: 85,
      schoolGrade: "A",
      hospital: 5,
      mart: 3,
      conv: 10,
      park: 3,
      cafe: 15,
      culture: 3,
      bank: 3,
      pharmacy: 4,
      view: "블루",
      sunlight: "우수",
      noise: 45,
      noxious: [],
      noxiousDist: null,
      units: 1500,
      parkingRatio: 1.5,
      floorAreaRatio: 200,
      exclusiveRatio: 82,
      maxFloor: 35,
      energyGrade: 1,
      greenBldg: "우수",
      hasPool: true,
      layout: "4베이판상",
      quakeDesign: true,
      discountPct: 3,
      loanFree: false,
      loanFreePct: 0,
      optionFree: false,
      optionValue: 0,
      balconyFree: true,
      balconyValue: 500,
      cashback: 0,
      unsold: 75,
      unsoldRate: 5,
      recentTrades6m: 30,
      dsr40pass: true,
      hugGuarantee: true,
      builderCreditGrade: "AAA",
      builderDebtRatio: 60,
      supplyRatio: 80,
      popGrowth: 0.1,
      netMigration: 200,
      transitDev: "지하철 운행중",
      devDist: 0.5,
      cityDev: "재건축",
      industryDev: null,
    },
  ];
}

// --- 모킹 ---

// staticDataApi: fetchStaticApartments 모킹
// fetchApartmentDetail: DetailModal(lazy) 마운트 시 priceByArea=undefined 면 버킷 fetch 발동 — mock 누락 시 VitestMocker 에러
vi.mock("@/services/staticDataApi", () => ({
  fetchStaticApartments: vi.fn(),
  fetchApartmentDetail: vi.fn().mockResolvedValue(null),
}));

// useUserLocation: 위치 감지 비활성화
vi.mock("@/hooks/useUserLocation", () => ({
  useUserLocation: () => ({ region: null, gu: null, method: null, loading: false, error: null }),
}));

// useShare: 공유 기능 스텁
vi.mock("@/hooks/useShare", () => ({
  useShare: () => ({
    openShareSheet: vi.fn(),
    closeShareSheet: vi.fn(),
    shareKakao: vi.fn(),
    shareSMS: vi.fn(),
    shareCopy: vi.fn(),
    shareSheetOpen: false,
    isMobile: false,
  }),
}));

// useResponsive: 기본 PC 모드 — 세션594 S6 시험만 휴대폰 폭(isPC:false)으로 바꾼다(beforeEach 가 PC 로 되돌림)
const responsive = vi.hoisted(() => ({ isPC: true }));
vi.mock("@/hooks/useResponsive", () => ({
  useResponsive: () => ({ isPC: responsive.isPC }),
}));

// ShareSheet 컴포넌트 스텁
vi.mock("@/components/ShareSheet", () => ({
  ShareSheet: () => null,
}));

// 카카오 키는 useKakaoAuth 가 불러올 때 한 번 읽는다 → App 을 import 하기 전에 넣는다
vi.hoisted(() => {
  vi.stubEnv("VITE_KAKAO_REST_API_KEY", "test-rest-key");
});

import { fetchStaticApartments } from "@/services/staticDataApi";
import App from "./App";

const mockFetch = /** @type {import('vitest').Mock} */ (fetchStaticApartments);

describe("App 통합 테스트", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    responsive.isPC = true;
    // localStorage/sessionStorage 초기화
    try {
      localStorage.clear();
    } catch {
      /* noop: jsdom storage 미가용 환경 무시 */
    }
    try {
      sessionStorage.clear();
    } catch {
      /* noop: jsdom storage 미가용 환경 무시 */
    }
  });

  // 1. 기본 렌더링: 로딩 → 데이터 로드 → 카드 표시
  describe("기본 렌더링", () => {
    it("로딩 중 표시 후 데이터 로드 완료 시 아파트 카드가 표시된다", async () => {
      const testData = makeTestApartments();
      mockFetch.mockResolvedValue({ data: testData, dataUpdatedAt: "2026-03-18T00:00:00Z" });

      render(<App />);

      // 로딩 상태 확인
      expect(screen.getByText(/데이터 로딩 중/)).toBeInTheDocument();

      // 데이터 로드 완료 대기
      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });

      // 헤더의 단지 수 표시 (여러 곳에 나올 수 있으므로 getAllByText)
      expect(screen.getAllByText(/2개 단지/).length).toBeGreaterThanOrEqual(1);
    });

    it('헤더에 "전국 미분양 비교 엔진" 텍스트가 표시된다', async () => {
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });

      render(<App />);

      expect(screen.getByText("전국 미분양 비교 엔진")).toBeInTheDocument();
    });

    it("하단 네비게이션이 렌더링된다", async () => {
      mockFetch.mockResolvedValue({ data: [], dataUpdatedAt: null });

      render(<App />);

      // 세션 577(A-12): 손님 네비 = 목록·지도·(곧 분양 — 테스트 기본 OFF)·문의
      const nav = screen.getByRole("navigation", { name: "메인 내비게이션" });
      expect(Array.from(nav.querySelectorAll("button")).map((b) => b.textContent)).toEqual(["목록", "지도", "문의"]);
    });

    it("바닥글은 주소와 이메일이 한 줄이고 전화번호가 없다", () => {
      mockFetch.mockResolvedValue({ data: [], dataUpdatedAt: null });

      const { container } = render(<App />);

      const footer = /** @type {HTMLElement} */ (container.querySelector("footer"));
      // 줄바꿈은 사업자 줄 뒤 하나뿐 — 그 뒤가 통째로 주소·이메일 한 줄
      const breaks = footer.querySelectorAll("br");
      expect(breaks).toHaveLength(1);
      let line = "";
      for (let node = breaks[0].nextSibling; node; node = node.nextSibling) line += node.textContent;
      expect(line).toBe("대전광역시 유성구 계룡로38번길 92, 201호(구암동, 황제빌라) | 이메일 kyh11kyh@gmail.com");
      expect(footer.querySelector('a[href^="mailto:"]')?.getAttribute("href")).toBe("mailto:kyh11kyh@gmail.com");
      expect(footer.querySelector('a[href^="tel:"]')).toBeNull();
      expect(footer.textContent).not.toMatch(/전화|010-/);
    });

    it("바닥글의 자매 사이트 링크는 그집얼마·그상가얼마 둘이고 주소가 그대로다", () => {
      mockFetch.mockResolvedValue({ data: [], dataUpdatedAt: null });

      const { container } = render(<App />);

      const nav = /** @type {HTMLElement} */ (container.querySelector("footer nav"));
      expect(nav.getAttribute("aria-label")).toBe("함께 보면 좋은 사이트");
      expect(Array.from(nav.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
        ["그집얼마(아파트 매물·시세)", "https://xn--2i0b17tjtjo6d.com"],
        ["그상가얼마(상가 공간분석)", "https://xn--o39a90bi5t73ggug.com"],
      ]);
    });
  });

  // 2. 프로필 변경
  describe("프로필 변경", () => {
    it("프로필 버튼 클릭 시 해당 프로필이 활성화된다", async () => {
      const user = userEvent.setup();
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });

      render(<App />);

      // 데이터 로드 대기
      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });

      // "투자" 프로필 버튼 클릭
      const investBtn = screen.getByRole("button", { name: /^투자$/ });
      await user.click(investBtn);

      // 클릭 후 버튼이 pressed 상태 (aria-pressed)
      expect(investBtn).toHaveAttribute("aria-pressed", "true");
    });
  });

  // 회원가입 화면 (주소 /signup)
  describe("회원가입 화면", () => {
    const h1s = () => screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent);
    // 중괄호 필수 — 돌려준 값이 함수(mock)면 vitest 가 뒷정리로 부른다
    beforeEach(() => {
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      window.history.replaceState(null, "", "/");
    });

    it.each(["/signup", "/signup/", "/signup?x=1"])(
      "%s 로 바로 들어오면 가입 화면만 보이고 h1 은 「회원가입」 하나다",
      async (url) => {
        window.history.replaceState(null, "", url);
        render(<App />);
        expect(h1s()).toEqual(["회원가입"]);
        await waitFor(() => expect(screen.getByText("전국 2개 단지")).toBeInTheDocument()); // 자료가 다 온 뒤에도
        expect(h1s()).toEqual(["회원가입"]);
        expect(screen.getByRole("button", { name: "카카오로 회원가입" })).toBeEnabled();
        expect(screen.queryByText(/테스트파크1차/)).toBeNull();
        expect(screen.queryByRole("button", { name: /검색/ })).toBeNull();
        expect(window.location.pathname + window.location.search).toBe(url);
      }
    );

    it.each(["/signupx", "/signup/abc"])("%s 처럼 비슷한 주소는 가입 화면이 아니라 목록이 보인다", async (url) => {
      window.history.replaceState(null, "", url);
      render(<App />);
      await waitFor(() => expect(screen.getAllByText(/테스트파크1차/).length).toBeGreaterThan(0));
      expect(h1s()).not.toContain("회원가입");
      expect(screen.queryByRole("button", { name: "카카오로 회원가입" })).toBeNull();
    });

    it("단지 자료를 못 받아도 가입 화면은 그대로고 자료 상태 줄도 없다", async () => {
      vi.useFakeTimers();
      try {
        mockFetch.mockRejectedValue(new Error("네트워크 오류"));
        window.history.replaceState(null, "", "/signup");
        render(<App />);
        expect(screen.queryByText(/데이터 로딩 중/)).toBeNull();
        // 재시도 2s + 4s 를 넘겨 실패가 확정된 뒤
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2500);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(4500);
        });
        expect(h1s()).toEqual(["회원가입"]);
        expect(screen.queryByText(/데이터 로딩 실패/)).toBeNull();
        expect(screen.getByRole("button", { name: "카카오로 회원가입" })).toBeEnabled();
        // 목록으로 나가면 실패 줄이 보인다 = 위 단언은 실패가 일어난 뒤의 화면이었다
        fireEvent.click(screen.getByRole("button", { name: "목록으로" }));
        expect(screen.getByText(/데이터 로딩 실패/)).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("머리 칸 단추로 들어갔다가 뒤로·앞으로·목록으로 — 화면과 주소가 같이 움직인다", async () => {
      const user = userEvent.setup();
      render(<App />);
      await waitFor(() => expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument());
      await user.click(screen.getByRole("button", { name: "회원가입" }));
      expect(window.location.pathname).toBe("/signup");
      expect(h1s()).toEqual(["회원가입"]);
      expect(screen.queryByText(/테스트파크1차/)).toBeNull();

      window.history.back();
      await waitFor(() => expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument());
      expect(window.location.pathname).toBe("/");
      expect(h1s()).toEqual(["전국 미분양 비교 엔진"]);

      window.history.forward();
      await waitFor(() => expect(h1s()).toEqual(["회원가입"]));
      expect(window.location.pathname).toBe("/signup");

      await user.click(screen.getByRole("button", { name: "목록으로" }));
      expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      expect(window.location.pathname).toBe("/");
    });

    it("「카카오로 회원가입」을 누르면 카카오 로그인이 시작되고 「처리 중...」이 된다", async () => {
      const user = userEvent.setup();
      window.history.replaceState(null, "", "/signup");
      render(<App />);
      expect(sessionStorage.getItem("kakao_oauth_state")).toBeNull();
      await user.click(screen.getByRole("button", { name: "카카오로 회원가입" }));
      expect(sessionStorage.getItem("kakao_oauth_state")).toMatch(/^[0-9a-f]{32}$/);
      expect(sessionStorage.getItem("kakao_oauth_leave")).toBeNull();
      expect(screen.getByRole("button", { name: "처리 중..." })).toBeDisabled();
    });

    it.each(["user", "admin"])(
      "이미 로그인한 사람(%s)이 /signup 에 오면 안내와 「목록으로」만 보인다",
      async (role) => {
        localStorage.setItem("authToken", "t");
        localStorage.setItem("userRole", role);
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => new Response(JSON.stringify({ ok: true, role, user: { role } }), { status: 200 }))
        );
        const user = userEvent.setup();
        window.history.replaceState(null, "", "/signup");
        render(<App />);
        expect(screen.getByText("이미 로그인되어 있습니다.")).toBeInTheDocument();
        expect(h1s()).toEqual(["회원가입"]);
        expect(screen.queryByRole("button", { name: /회원가입/ })).toBeNull();
        expect(screen.getByText("v3.0")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "목록으로" }));
        await waitFor(() => expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument());
        expect(window.location.pathname).toBe("/");
      }
    );
  });

  // 3. 탭 전환
  describe("탭 전환", () => {
    // 세션 577(A-12): 정보 탭 → 도움말(?) 패널, 상담 탭 → 문의 모달
    it("도움말(?) 클릭 시 InfoPage 본문이 패널로 뜨고 목록은 그대로다", async () => {
      const user = userEvent.setup();
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });

      render(<App />);
      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });

      await user.click(screen.getByLabelText("도움말"));
      expect(screen.getByText("미분양 아파트 비교 엔진")).toBeInTheDocument();
      expect(screen.getByText("카카오로 시작하기")).toBeInTheDocument();
      expect(screen.queryByText("전문가 상담 신청")).toBeNull();
      expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
    });

    // 그집얼마 세션571 — 도움말 창의 "회원 탈퇴" → 확인 창 → 카카오로 (배선)
    it("로그인 손님이 '회원 탈퇴'를 누르면 확인 창이 도움말 패널 밖에 뜨고, '그대로 이용하기'로 닫힌다", async () => {
      const user = userEvent.setup();
      localStorage.setItem("authToken", "t");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });

      render(<App />);
      await user.click(await screen.findByLabelText("도움말"));
      const leaveBtn = screen.getByRole("button", { name: "회원 탈퇴" });
      expect(screen.queryByRole("dialog", { name: "회원 탈퇴 확인" })).toBeNull();
      await user.click(leaveBtn);

      const dialog = screen.getByRole("dialog", { name: "회원 탈퇴 확인" });
      // 패널(transform)의 자손이면 화면 전체를 못 덮는다
      for (let el = dialog.parentElement; el; el = el.parentElement) expect(el.style.transform).toBe("");
      await user.click(screen.getByRole("button", { name: "그대로 이용하기" }));
      expect(screen.queryByRole("dialog", { name: "회원 탈퇴 확인" })).toBeNull();
      expect(screen.getByRole("button", { name: "회원 탈퇴" })).toBeInTheDocument();
    });

    it("확인 창의 '탈퇴하기'를 누르면 로그인이 아니라 탈퇴 길이 시작된다", async () => {
      const user = userEvent.setup();
      localStorage.setItem("authToken", "t");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });

      render(<App />);
      await user.click(await screen.findByLabelText("도움말"));
      await user.click(screen.getByRole("button", { name: "회원 탈퇴" }));
      expect(sessionStorage.getItem("kakao_oauth_leave")).toBeNull();
      await user.click(screen.getByRole("button", { name: "탈퇴하기" }));

      expect(sessionStorage.getItem("kakao_oauth_leave")).toMatch(/^[0-9a-f]{32}$/);
      expect(sessionStorage.getItem("kakao_oauth_leave")).toBe(sessionStorage.getItem("kakao_oauth_state"));
    });

    it.each([
      ["탈퇴 길", "s1", "탈퇴 처리 중...", "카카오 로그인 처리 중..."],
      ["로그인 길", null, "카카오 로그인 처리 중...", "탈퇴 처리 중..."],
      ["state 가 다른 옛 탈퇴 표시가 남은 로그인 길", "old", "카카오 로그인 처리 중...", "탈퇴 처리 중..."],
    ])("카카오에서 돌아온 직후 글 — %s", async (_name, mark, shown, hidden) => {
      localStorage.setItem("authToken", "t");
      sessionStorage.setItem("kakao_oauth_state", "s1");
      if (mark) sessionStorage.setItem("kakao_oauth_leave", mark);
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise(() => {}))); // 서버 답이 아직 안 온 순간
      window.history.pushState(null, "", "/oauth/kakao/callback?code=auth-code&state=s1");
      try {
        render(<App />);
        expect(screen.getByText(shown)).toBeInTheDocument();
        // 콜백이 표시를 지운 뒤 다시 그려져도 글이 바뀌지 않는다
        await waitFor(() => expect(sessionStorage.getItem("kakao_oauth_state")).toBeNull());
        await act(async () => {
          await new Promise((r) => setTimeout(r, 0));
        });
        expect(sessionStorage.getItem("kakao_oauth_leave")).toBeNull();
        expect(screen.getByText(shown)).toBeInTheDocument();
        expect(screen.queryByText(hidden)).toBeNull();
      } finally {
        window.history.pushState(null, "", "/");
        vi.unstubAllGlobals();
      }
    });

    it("확인 창이 열린 채 세션이 끝난 뒤 관리자로 로그인해도 탈퇴 확인 창이 다시 뜨지 않는다", async () => {
      const user = userEvent.setup();
      localStorage.setItem("authToken", "t");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      let alive = true;
      /** @param {string} url */
      const reply = (url) => {
        if (url === "/api/auth/verify") return alive ? { ok: true, user: { email: "a@test.com" } } : { ok: false };
        if (url === "/api/auth/login")
          return { ok: true, token: "adm", role: "admin", user: { email: "adm@test.com" } };
        return { ok: false };
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (/** @type {any} */ url) => ({ ok: true, status: 200, json: async () => reply(String(url)) }))
      );
      try {
        render(<App />);
        await user.click(await screen.findByLabelText("도움말"));
        await user.click(screen.getByRole("button", { name: "회원 탈퇴" }));
        expect(screen.getByRole("dialog", { name: "회원 탈퇴 확인" })).toBeInTheDocument();

        alive = false;
        act(() => void document.dispatchEvent(new Event("visibilitychange")));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "회원 탈퇴 확인" })).toBeNull());

        await user.click(screen.getByRole("button", { name: "관리자 로그인" }));
        await user.type(await screen.findByPlaceholderText("이메일 입력"), "adm@test.com");
        await user.type(screen.getByPlaceholderText("비밀번호 입력"), "pw-for-test");
        await user.click(screen.getByRole("button", { name: "로그인" }));
        await waitFor(() => expect(localStorage.getItem("userRole")).toBe("admin"));
        await waitFor(() => expect(screen.queryByPlaceholderText("비밀번호 입력")).toBeNull());
        expect(screen.queryByRole("dialog", { name: "회원 탈퇴 확인" })).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    // 그집얼마 세션571 — 가입 직후 번호 칸. 자동 확인(verify) 답의 needsPhone 이 창을 연다
    describe("가입 직후 번호 칸", () => {
      const WELCOME = { name: "휴대폰 번호 입력" };
      /** 서버 답 — 시험마다 바꾼다 @type {Record<string, any>} */
      let replies;
      /** @type {any} */
      let fetchSpy;
      beforeEach(() => {
        localStorage.setItem("authToken", "t");
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        replies = {
          "/api/auth/verify": { ok: true, user: { email: "a@test.com", needsPhone: true } },
          "/api/auth/logout": { ok: true },
          "/api/auth/kakao-consent": { ok: true },
        };
        fetchSpy = vi.fn(async (/** @type {any} */ url) => {
          const body = await (replies[String(url)] ?? { ok: false });
          return { ok: true, status: 200, json: async () => body };
        });
        vi.stubGlobal("fetch", fetchSpy);
      });
      afterEach(() => {
        window.history.pushState(null, "", "/");
        vi.unstubAllGlobals();
      });
      const calls = (/** @type {string} */ path) =>
        fetchSpy.mock.calls.filter((/** @type {any[]} */ [u]) => String(u) === path);
      const recheck = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));
      const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

      it("자동 확인이 「번호 필요」를 주면 환영 창이 뜨고, 주지 않으면 안 뜬다", async () => {
        replies["/api/auth/verify"] = { ok: true, user: { email: "a@test.com" } };
        render(<App />);
        await flush();
        expect(screen.queryByRole("dialog", WELCOME)).toBeNull();
        replies["/api/auth/verify"] = { ok: true, user: { email: "a@test.com", needsPhone: true } };
        await recheck();
        expect(await screen.findByRole("dialog", WELCOME)).toBeInTheDocument();
      });

      it("번호를 저장하면 닫히고, 저장 전에 떠난 옛 확인 답이 늦게 와도 다시 뜨지 않는다", async () => {
        const user = userEvent.setup();
        render(<App />);
        await user.type(await screen.findByLabelText("휴대폰 번호 (필수)"), "010-0000-0000");
        await user.click(screen.getByRole("button", { name: "시작하기" }));
        await waitFor(() => expect(screen.queryByRole("dialog", WELCOME)).toBeNull());
        expect(JSON.parse(calls("/api/auth/kakao-consent")[0][1].body)).toEqual({
          token: "t",
          consent: false,
          phone: "010-0000-0000",
        });
        await recheck();
        await flush();
        expect(screen.queryByRole("dialog", WELCOME)).toBeNull();
      });

      it("저장이 실패하면 닫지 않는다", async () => {
        const user = userEvent.setup();
        replies["/api/auth/kakao-consent"] = { ok: false };
        render(<App />);
        await user.type(await screen.findByLabelText("휴대폰 번호 (필수)"), "010-0000-0000");
        await user.click(screen.getByRole("button", { name: "시작하기" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("저장하지 못했어요");
        expect(screen.getByRole("dialog", WELCOME)).toBeInTheDocument();
      });

      it("로그아웃을 누르면 로그아웃되고 창이 닫힌다", async () => {
        const user = userEvent.setup();
        render(<App />);
        const dialog = await screen.findByRole("dialog", WELCOME);
        await user.click(within(dialog).getByRole("button", { name: "로그아웃" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(calls("/api/auth/logout")).toHaveLength(1);
        expect(localStorage.getItem("authToken")).toBeNull();
      });

      it("회원 탈퇴를 누르면 확인 창이 환영 창 위에 뜨고, '그대로 이용하기'면 환영 창으로 돌아온다", async () => {
        const user = userEvent.setup();
        render(<App />);
        const welcome = await screen.findByRole("dialog", WELCOME);
        await user.type(screen.getByLabelText("휴대폰 번호 (필수)"), "010-00");
        await user.click(within(welcome).getByRole("button", { name: "회원 탈퇴" }));
        const leave = screen.getByRole("dialog", { name: "회원 탈퇴 확인" });
        // 층 번호가 같으므로 뒤에 그려진 쪽이 위다
        expect(leave.style.zIndex).toBe(welcome.style.zIndex);
        expect(welcome.compareDocumentPosition(leave) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        await user.click(screen.getByRole("button", { name: "그대로 이용하기" }));
        expect(screen.queryByRole("dialog", { name: "회원 탈퇴 확인" })).toBeNull();
        expect(screen.getByRole("dialog", WELCOME)).toBeInTheDocument();
        expect(screen.getByLabelText("휴대폰 번호 (필수)")).toHaveValue("010-00");
        // 다시 눌러 탈퇴하면 #954 의 탈퇴 길 그대로
        await user.click(within(welcome).getByRole("button", { name: "회원 탈퇴" }));
        await user.click(screen.getByRole("button", { name: "탈퇴하기" }));
        expect(sessionStorage.getItem("kakao_oauth_leave")).toMatch(/^[0-9a-f]{32}$/);
      });

      it.each([
        ["탈퇴가 끝나면 안 뜬다", { ok: true }, false],
        ["탈퇴가 실패하면 그때 뜬다", { ok: false, error: "탈퇴 실패" }, true],
      ])("탈퇴로 돌아온 「탈퇴 처리 중...」 동안에는 띄우지 않는다 — %s", async (_name, answer, shownAfter) => {
        let finish = (/** @type {any} */ _v) => {};
        replies["/api/auth/kakao-leave"] = new Promise((r) => (finish = r));
        sessionStorage.setItem("kakao_oauth_state", "s1");
        sessionStorage.setItem("kakao_oauth_leave", "s1");
        window.history.pushState(null, "", "/oauth/kakao/callback?code=auth-code&state=s1");
        render(<App />);
        await waitFor(() => expect(calls("/api/auth/verify").length).toBeGreaterThan(0));
        await flush();
        expect(screen.getByText("탈퇴 처리 중...")).toBeInTheDocument();
        expect(screen.queryByRole("dialog")).toBeNull();
        await act(async () => finish(answer));
        await waitFor(() => expect(screen.queryByText("탈퇴 처리 중...")).toBeNull());
        await flush();
        expect(screen.queryByRole("dialog", WELCOME) !== null).toBe(shownAfter);
      });

      it("카카오에서 탈퇴를 취소하고 돌아오면 다시 뜬다", async () => {
        sessionStorage.setItem("kakao_oauth_state", "s1");
        sessionStorage.setItem("kakao_oauth_leave", "s1");
        window.history.pushState(null, "", "/oauth/kakao/callback?error=access_denied&state=s1");
        render(<App />);
        expect(await screen.findByRole("dialog", WELCOME)).toBeInTheDocument();
      });

      it("가입 응답에 「번호 필요」가 있으면 번호 칸 창 하나만 뜨고, 로그아웃해도 옛 창이 남지 않는다", async () => {
        const user = userEvent.setup();
        localStorage.clear();
        replies["/api/auth/kakao"] = {
          ok: true,
          token: "t2",
          refreshToken: "r2",
          user: { email: "a@test.com", name: "가", affiliation: "", needsPhone: true },
          isNew: true,
          needsMarketingConsent: true,
          consentMarketing: null,
        };
        sessionStorage.setItem("kakao_oauth_state", "s1");
        window.history.pushState(null, "", "/oauth/kakao/callback?code=auth-code&state=s1");
        render(<App />);
        const dialog = await screen.findByRole("dialog", WELCOME);
        expect(screen.getAllByRole("dialog")).toHaveLength(1);
        await user.click(within(dialog).getByRole("button", { name: "로그아웃" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      });

      it("세션이 끝나면(다른 기기에서 탈퇴 등) 창도 닫힌다", async () => {
        render(<App />);
        await screen.findByRole("dialog", WELCOME);
        replies["/api/auth/verify"] = { ok: false };
        await recheck();
        await waitFor(() => expect(screen.queryByRole("dialog", WELCOME)).toBeNull());
      });
    });

    it("메뉴 '문의' 클릭 시 문의 모달이 열리고 탭은 목록 그대로다", async () => {
      const user = userEvent.setup();
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });

      render(<App />);
      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });

      const nav = screen.getByRole("navigation", { name: "메인 내비게이션" });
      const inquiryBtn = /** @type {HTMLButtonElement} */ (
        Array.from(nav.querySelectorAll("button")).find((b) => b.textContent === "문의")
      );
      await user.click(inquiryBtn);
      expect(await screen.findByRole("dialog", { name: "문의하기" })).toBeInTheDocument();
      expect(inquiryBtn.getAttribute("aria-current")).toBeNull();
      const listBtn = Array.from(nav.querySelectorAll("button")).find((b) => b.textContent === "목록");
      expect(listBtn?.getAttribute("aria-current")).toBe("page");
      expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
    });

    it("문의 모달을 닫고 목록을 누르면 목록 그대로다", async () => {
      const user = userEvent.setup();
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });

      render(<App />);

      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });

      await user.click(screen.getByTestId("feedback-fab"));
      await screen.findByRole("dialog", { name: "문의하기" });
      await user.keyboard("{Escape}");
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: "문의하기" })).not.toBeInTheDocument();
      });

      await user.click(screen.getByText("목록"));

      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });
    });
  });

  // 4. 데이터 에러 → 에러 메시지 + 재시도 버튼
  describe("데이터 에러 처리", () => {
    it("데이터 로딩 실패 시 에러 메시지와 재시도 버튼이 표시된다", async () => {
      vi.useFakeTimers();
      mockFetch.mockRejectedValue(new Error("네트워크 오류"));

      render(<App />);

      // 재시도 3회: 2s + 4s 딜레이 → 타이머 진행
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4500);
      });

      expect(screen.getByText(/데이터 로딩 실패/)).toBeInTheDocument();

      // 재시도 버튼 존재
      const retryBtn = screen.getByText("다시 시도");
      expect(retryBtn).toBeInTheDocument();

      vi.useRealTimers();
    });

    it("재시도 버튼 클릭 시 다시 데이터 로드를 시도한다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      // 처음 3번 실패, 이후 성공
      mockFetch
        .mockRejectedValueOnce(new Error("오류1"))
        .mockRejectedValueOnce(new Error("오류2"))
        .mockRejectedValueOnce(new Error("오류3"))
        .mockResolvedValueOnce({ data: makeTestApartments(), dataUpdatedAt: null });

      render(<App />);

      // 재시도 딜레이 진행
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2500);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4500);
      });

      expect(screen.getByText(/데이터 로딩 실패/)).toBeInTheDocument();

      // 재시도 버튼 클릭 (fake timer + userEvent는 호환 이슈 → fireEvent 사용)
      const retryBtn = screen.getByText("다시 시도");
      await act(async () => {
        retryBtn.click();
      });

      // 성공 시 카드 표시 대기
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      vi.useRealTimers();

      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });
    });
  });

  // 5. hideNoUnsold 토글 — 미분양 없는 단지 표시/숨기기
  describe("미분양 필터 토글", () => {
    it("기본 상태에서 unsoldRate > 0인 아파트만 표시된다", async () => {
      const data = [
        ...makeTestApartments(),
        { ...makeTestApartments()[0], id: "apt3", name: "완판아파트", unsoldRate: 0, unsold: 0 },
      ];
      mockFetch.mockResolvedValue({ data, dataUpdatedAt: null });

      render(<App />);

      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });

      expect(screen.getByTestId("unsold-record-note")).toHaveTextContent(
        "미분양 기록이 있는 단지예요. 지금 남은 세대가 있다는 뜻은 아니에요."
      );
      // unsoldRate=0인 완판아파트는 기본 숨김
      expect(screen.queryByText(/완판아파트/)).not.toBeInTheDocument();
    });

    it('"전체 보기" 버튼 클릭 시 모든 아파트가 표시된다', async () => {
      const user = userEvent.setup();
      const data = [
        ...makeTestApartments(),
        { ...makeTestApartments()[0], id: "apt3", name: "완판아파트", unsoldRate: 0, unsold: 0 },
      ];
      mockFetch.mockResolvedValue({ data, dataUpdatedAt: null });

      render(<App />);

      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });

      // "전체 보기" 버튼 클릭
      const toggleBtn = screen.getByLabelText("미분양 기록이 없는 단지도 보기");
      await user.click(toggleBtn);

      // 안내 한 줄은 거르기가 켜졌을 때만(세션719)
      expect(screen.queryByTestId("unsold-record-note")).not.toBeInTheDocument();
      // 완판아파트가 이제 보여야 함
      await waitFor(() => {
        expect(screen.getByText(/완판아파트/)).toBeInTheDocument();
      });
    });
  });

  // 지역 허브 주소로 들어오면 그 지역·구 단지 전부(미분양 0 포함) — 정적 허브 장과 같은 목록(세션669 결정 30)
  describe("지역 허브 진입 (세션669)", () => {
    const data = () => [
      ...makeTestApartments(),
      { ...makeTestApartments()[0], id: "apt3", name: "완판아파트", unsoldRate: 0, unsold: 0 },
    ];
    afterEach(() => window.history.replaceState(null, "", "/"));

    it("/region/경기/수원시 → 경기·수원시만, 미분양 0 단지도 보이고(숨김 꺼짐) 주소는 허브 그대로", async () => {
      mockFetch.mockResolvedValue({ data: data(), dataUpdatedAt: null });
      const hubPath = `/region/${encodeURIComponent("경기")}/${encodeURIComponent("수원시")}`;
      window.history.replaceState(null, "", hubPath);
      render(<App />);
      await waitFor(() => {
        expect(screen.getByText(/완판아파트/)).toBeInTheDocument();
      });
      expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      expect(screen.queryByText(/힐스테이트강남/)).not.toBeInTheDocument();
      expect(window.location.pathname).toBe(hubPath);
    });

    it("17종 밖 시도(/region/평택) → 무시: 주소 /, 숨김 켜짐(미분양 0 단지 안 보임)", async () => {
      mockFetch.mockResolvedValue({ data: data(), dataUpdatedAt: null });
      window.history.replaceState(null, "", `/region/${encodeURIComponent("평택")}?sort=price`);
      render(<App />);
      await waitFor(() => {
        expect(screen.getByText(/테스트파크1차/)).toBeInTheDocument();
      });
      expect(screen.queryByText(/완판아파트/)).not.toBeInTheDocument();
      expect(window.location.pathname + window.location.search).toBe("/?sort=price");
    });
  });

  // 8. 통합 홈 (VITE_FEATURE_HOME ON) — OFF 경로는 위 기존 테스트 전체가 회귀 가드
  describe("VITE_FEATURE_HOME flag ON", () => {
    beforeEach(() => {
      // 깃발이 켜지면 App 이 /api/upcoming fetch 를 실행 — 실 fetch reject 의 act 밖 setState flaky 방지.
      // (옛 주석은 "CI 가 VITE_FEATURE_UPCOMING=true" 라 했으나 **vitest 를 돌리는 `ci.yml` 의 Test
      //  스텝에는 env 주입이 0 건**이다. 이제 그 기본값은 setup.js 가 OFF 로 고정한다 — 세션555.
      //  ⚠️ 별개로 `e2e.yml:59~60` 은 두 깃발을 "true" 로 주입한다. Playwright 는 vitest setup 을
      //  안 타므로 충돌하지 않지만, "CI 는 언제나 OFF" 로 읽지 말 것.)
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            ok: true,
            stages: { plan: [], apply: [], sale: [] },
            totals: { plan: 0, apply: 0, sale: 0 },
            calendar: {},
          }),
        })
      );
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    // ── 회귀 가드 (세션 487) ──
    // 사장님 지시로 도메인 착륙 지점을 홈 → 목록으로 바꿨다. 이 두 건이 없으면
    // 누가 `isFeatureHome() ? "home" : "list"` 로 되돌려도 아무도 모른다.
    it("홈 기능이 켜져 있어도 도메인 착륙 지점은 **목록**이다", async () => {
      vi.stubEnv("VITE_FEATURE_HOME", "true");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      render(<App />);
      // 목록 화면의 표식(필터 바의 지역 버튼)이 먼저 보이고,
      await waitFor(() => {
        expect(screen.getAllByRole("button", { name: /지역/ }).length).toBeGreaterThan(0);
      });
      // 홈 위젯은 안 보인다.
      expect(screen.queryByText("📊 시장 현황판")).toBeNull();
    });

    // 세션 577(A-12): 메뉴에서 홈을 뺐다 — 깃발을 켜도 홈 버튼이 없다(HomePage 코드는 한 달 뒤 삭제 전까지 남는다)
    it("홈 기능이 켜져 있어도 메뉴에 홈 버튼이 없다", async () => {
      vi.stubEnv("VITE_FEATURE_HOME", "true");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      render(<App />);
      await waitFor(() => {
        expect(screen.getAllByRole("button", { name: /지역/ }).length).toBeGreaterThan(0);
      });
      expect(screen.queryAllByRole("button", { name: "홈" })).toHaveLength(0);
    });

    it("?compare= 딥링크: list 탭 전환 + 비교 시트 열림 (홈이 기본 탭이어도 보존)", async () => {
      vi.stubEnv("VITE_FEATURE_HOME", "true");
      window.history.replaceState(null, "", "/?compare=apt1,apt2");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      render(<App />);
      await waitFor(() => {
        expect(screen.getByText(/2개 비교/)).toBeInTheDocument();
      });
      window.history.replaceState(null, "", "/");
    });

    // ── 세션 503(단계 2-B): 상세 진입 게이트 폐지 ──
    // 세션413 의 "게이트 일괄 차단"을 뒤집은 것. 구글봇은 언제나 비로그인이라, 게이트가 있으면
    // 색인할 내용이 0 이라 sitemap 을 아무리 늘려도 헛수고였다. 이제 상세는 열리고 점수만 가린다(2-A).
    it("옛 ?detail= 딥링크 (비로그인): 상세가 열리고 주소가 /apt/{id} 로 승격된다", async () => {
      vi.stubEnv("VITE_FEATURE_HOME", "true");
      window.history.replaceState(null, "", "/?detail=apt1");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      render(<App />);
      await waitFor(
        () => {
          expect(screen.getByRole("dialog", { name: /상세 분석/ })).toBeInTheDocument();
        },
        { timeout: 5000 }
      );
      expect(screen.queryByRole("dialog", { name: "로그인 안내" })).not.toBeInTheDocument();
      await waitFor(() => {
        expect(window.location.pathname).toBe("/apt/apt1");
      });
      window.history.replaceState(null, "", "/");
    }, 15000);

    it("경로형 /apt/{id} 직진입 (비로그인): 그 단지 상세가 열린다", async () => {
      vi.stubEnv("VITE_FEATURE_HOME", "true");
      window.history.replaceState(null, "", "/apt/apt1");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      render(<App />);
      await waitFor(
        () => {
          expect(screen.getByRole("dialog", { name: /상세 분석/ })).toBeInTheDocument();
        },
        { timeout: 5000 }
      );
      // 복원 전에 주소가 지워지면 안 된다 (첫 렌더 prev=null 가드)
      expect(window.location.pathname).toBe("/apt/apt1");
      window.history.replaceState(null, "", "/");
    }, 15000);

    // ── 세션641: 단지 주소로 바로 들어오면 단지 상세만 (사장님 결정 「단지 페이지만」) ──
    // 구글이 단지 주소에서 뒤에 깔린 목록까지 읽어 단지 페이지 95% 가 중복으로 묶이던 것을 막는다.
    // 목록을 대표하는 요소 = 카드(apt-card). h1 = 상세 창의 단지 이름 하나뿐이어야 한다.
    describe("단지 주소 직접 진입 (세션641)", () => {
      afterEach(() => {
        window.history.replaceState(null, "", "/");
      });

      const h1s = () => screen.queryAllByRole("heading", { level: 1 });

      it("/apt/{id} 직진입: 뒤 목록을 안 그리고 h1 은 정확히 1개(단지 이름)", async () => {
        vi.stubEnv("VITE_FEATURE_HOME", "true");
        window.history.replaceState(null, "", "/apt/apt1");
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        render(<App />);
        await waitFor(() => expect(screen.getByRole("dialog", { name: /상세 분석/ })).toBeInTheDocument(), {
          timeout: 5000,
        });
        expect(screen.queryAllByTestId("apt-card")).toHaveLength(0);
        expect(h1s()).toHaveLength(1);
        expect(h1s()[0].textContent).toContain("테스트파크1차");
      }, 15000);

      it("직진입 뒤 상세를 닫으면 목록이 그려지고 h1 은 머리띠 것이 된다", async () => {
        vi.stubEnv("VITE_FEATURE_HOME", "true");
        window.history.replaceState(null, "", "/apt/apt1");
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        render(<App />);
        await waitFor(() => expect(screen.getByRole("dialog", { name: /상세 분석/ })).toBeInTheDocument(), {
          timeout: 5000,
        });
        expect(screen.queryAllByTestId("apt-card")).toHaveLength(0);
        await act(async () => {
          screen.getByRole("button", { name: "닫기" }).click();
        });
        await waitFor(() => expect(screen.getAllByTestId("apt-card").length).toBeGreaterThan(0));
        expect(screen.queryByRole("dialog", { name: /상세 분석/ })).not.toBeInTheDocument();
        expect(h1s()).toHaveLength(1);
        expect(h1s()[0].textContent).toMatch(/미분양 비교/);
      }, 15000);

      it("목록에서 카드로 연 상세는 지금 그대로 — 목록이 뒤에 남는다", async () => {
        vi.stubEnv("VITE_FEATURE_HOME", "true");
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        render(<App />);
        await waitFor(() => expect(screen.getAllByTestId("apt-card").length).toBeGreaterThan(0));
        const body = /** @type {HTMLElement} */ (screen.getAllByTestId("apt-card")[0].querySelector('[role="button"]'));
        await act(async () => {
          body.click();
        });
        await waitFor(() => expect(screen.getByRole("dialog", { name: /상세 분석/ })).toBeInTheDocument(), {
          timeout: 5000,
        });
        expect(screen.getAllByTestId("apt-card").length).toBeGreaterThan(0);
        // 머리띠 h1 + 상세 창 h1 — 카드로 연 창은 바뀌지 않는다
        expect(h1s()).toHaveLength(2);
      }, 15000);

      it("없는 id 직진입: 빈 화면이 아니라 평소 목록이 보인다", async () => {
        vi.stubEnv("VITE_FEATURE_HOME", "true");
        window.history.replaceState(null, "", "/apt/nope");
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        render(<App />);
        await waitFor(() => expect(screen.getAllByTestId("apt-card").length).toBeGreaterThan(0));
        expect(screen.queryByRole("dialog", { name: /상세 분석/ })).not.toBeInTheDocument();
        expect(h1s()).toHaveLength(1);
      }, 15000);

      it("옛 ?detail= 링크도 직진입과 같다: 뒤 목록 없음 + h1 1개", async () => {
        vi.stubEnv("VITE_FEATURE_HOME", "true");
        window.history.replaceState(null, "", "/?detail=apt1");
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        render(<App />);
        await waitFor(() => expect(screen.getByRole("dialog", { name: /상세 분석/ })).toBeInTheDocument(), {
          timeout: 5000,
        });
        expect(screen.queryAllByTestId("apt-card")).toHaveLength(0);
        expect(h1s()).toHaveLength(1);
        expect(h1s()[0].textContent).toContain("테스트파크1차");
      }, 15000);

      // 검사관 🟠: 받는 중 뼈대. 데이터를 바로 안 주고(멈춘 Promise) 직진입 → 목록 0 + 뼈대 → 다 주면 상세 창
      it("직진입 + 받는 중: 목록 대신 상세 창 로딩 뼈대, 다 받으면 상세 창이 뜬다", async () => {
        vi.stubEnv("VITE_FEATURE_HOME", "true");
        window.history.replaceState(null, "", "/apt/apt1");
        /** @type {(v: unknown) => void} */
        let resolveFetch = () => {};
        mockFetch.mockReturnValue(
          new Promise((r) => {
            resolveFetch = r;
          })
        );
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("detail-skeleton")).toBeInTheDocument());
        expect(screen.queryAllByTestId("apt-card")).toHaveLength(0);
        expect(screen.queryByRole("dialog", { name: /상세 분석/ })).not.toBeInTheDocument();
        await act(async () => {
          resolveFetch({ data: makeTestApartments(), dataUpdatedAt: null });
        });
        await waitFor(() => expect(screen.getByRole("dialog", { name: /상세 분석/ })).toBeInTheDocument(), {
          timeout: 5000,
        });
        expect(screen.queryAllByTestId("apt-card")).toHaveLength(0);
      }, 15000);

      // 상세 id 가 아직 없는 상태(열린 PR #758 은 상세 열기를 "데이터 받은 뒤 effect" 로 미룬다) — 그 흉내로
      // useUrlSync 를 이 시험에서만 비운 App 을 새로 불러온다. 이때도 빈 화면이 아니라 뼈대여야 한다.
      it("직진입 + 받는 중 + 상세 id 아직 없음: 그래도 뼈대가 보인다", async () => {
        vi.stubEnv("VITE_FEATURE_HOME", "true");
        window.history.replaceState(null, "", "/apt/apt1");
        vi.resetModules();
        vi.doMock("@/hooks/useUrlSync", () => ({ useUrlSync: () => {} }));
        try {
          const api = await import("@/services/staticDataApi");
          /** @type {import('vitest').Mock} */ (api.fetchStaticApartments).mockReturnValue(new Promise(() => {}));
          const { default: AppNoUrlSync } = await import("./App");
          render(<AppNoUrlSync />);
          await waitFor(() => expect(screen.getByTestId("detail-skeleton")).toBeInTheDocument());
          expect(screen.queryAllByTestId("apt-card")).toHaveLength(0);
        } finally {
          vi.doUnmock("@/hooks/useUrlSync");
          vi.resetModules();
        }
      }, 15000);
    });

    // (세션 577: "홈 추천 카드 상세 클릭" 시험 삭제 — 메뉴에서 홈이 빠져 손님이 홈 탭에 갈 길이 없다. HomePage 는 한 달 뒤 코드째 삭제)
  });

  // 세션574: 떠 있는 "의견" 버튼 → 세션 577(A-12): "문의" 버튼 + 문의 모달(의견·업체 문의 탭)
  describe("문의 버튼", () => {
    it("비로그인이 누르면 문의 모달이 열리고, 의견 탭의 로그인 버튼 → 로그인 안내(의견 문구)", async () => {
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      render(<App />);
      const fab = screen.getByTestId("feedback-fab");
      await act(async () => {
        fab.click();
      });
      await waitFor(() => {
        expect(screen.getByTestId("feedback-form")).toBeInTheDocument();
      });
      expect(screen.queryByRole("dialog", { name: "로그인 안내" })).not.toBeInTheDocument();
      await act(async () => {
        screen.getByRole("button", { name: "카카오 로그인하고 의견 보내기" }).click();
      });
      expect(screen.getByRole("dialog", { name: "로그인 안내" })).toBeInTheDocument();
      expect(screen.getAllByText(/의견은 카카오 로그인 후/).length).toBeGreaterThan(0);
      expect(screen.queryByTestId("feedback-form")).not.toBeInTheDocument();
    });

    it("지도 탭에서는 의견 버튼을 그리지 않는다 (현위치·선택 단지 카드와 겹침 — 사장님 결정)", async () => {
      localStorage.setItem("authToken", "user-token");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      render(<App />);
      expect(screen.getByTestId("feedback-fab")).toBeInTheDocument();
      const mapNav = screen.getByRole("navigation", { name: "메인 내비게이션" }).querySelectorAll("button");
      const mapBtn = Array.from(mapNav).find((b) => b.textContent === "지도");
      expect(mapBtn).toBeTruthy();
      await act(async () => {
        /** @type {HTMLButtonElement} */ (mapBtn).click();
      });
      await waitFor(() => {
        expect(screen.queryByTestId("feedback-fab")).not.toBeInTheDocument();
      });
    });

    it("로그인 손님이 누르면 의견 폼이 열리고 현재 화면이 첨부된다", async () => {
      localStorage.setItem("authToken", "user-token");
      mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
      render(<App />);
      await act(async () => {
        screen.getByTestId("feedback-fab").click();
      });
      await waitFor(() => {
        expect(screen.getByTestId("feedback-form")).toBeInTheDocument();
      });
      expect(screen.getByTestId("feedback-context").textContent).toMatch(/^현재 화면: /);
      expect(screen.queryByRole("dialog", { name: "로그인 안내" })).not.toBeInTheDocument();
    });

    // 세션714 A-26 ⑳(사장님 결정) — 휴대폰(!isPC)에서 상세 창이 열려 있으면 떠 있는 문의 버튼을 그리지 않는다.
    //   입구는 상세 창 아래 「이 단지 문의하기」(같은 문의 창). 옛 세션594 S6 「상세 맨 아래 빈 칸」 시험은
    //   버튼째 없어져 빈 칸(detail-fab-spacer)도 지웠으므로 이 묶음으로 바꿨다. DetailModal 은 lazy → 넉넉히 기다린다.
    // ⚠️ 변이 대상: App 의 fabVisible 에서 휴대폰·상세 조건을 지우거나 isPC 쪽으로 뒤집으면 빨강.
    describe("휴대폰 상세 창에서는 문의 버튼 숨김 (세션714 ⑳)", () => {
      afterEach(() => {
        window.history.replaceState(null, "", "/");
      });

      it("휴대폰 폭에서 상세를 열면 문의 버튼이 없고, 닫으면 다시 있다", async () => {
        responsive.isPC = false;
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        window.history.replaceState(null, "", "/?detail=apt1");
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("detail-cta-bar")).toBeInTheDocument(), { timeout: 5000 });
        expect(screen.queryByTestId("feedback-fab")).not.toBeInTheDocument();
        await act(async () => {
          screen.getByRole("button", { name: "닫기" }).click();
        });
        await waitFor(() => expect(screen.queryByTestId("detail-cta-bar")).not.toBeInTheDocument());
        expect(screen.getByTestId("feedback-fab")).toBeInTheDocument();
      }, 15000);

      // 세션715 ⑳ 🟡 — 지워졌거나 합쳐진 단지의 옛 링크(`/apt/없는번호`)로 들어오면 상세 창은 안 뜨고 목록이 보이는데,
      //   숨김 조건이 번호만 봐서 문의 버튼까지 사라졌다(운영 390px 재현 · .omc/artifacts/session715/repro.log).
      // ⚠️ 변이 대상: fabVisible 의 `scoredMap.has(...)` 를 지우면 빨강.
      it("휴대폰 폭에서 없는 단지 주소로 들어오면 창이 없으니 문의 버튼은 있다", async () => {
        responsive.isPC = false;
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        window.history.replaceState(null, "", "/apt/nope");
        render(<App />);
        await waitFor(() => expect(screen.getAllByTestId("apt-card").length).toBeGreaterThan(0), { timeout: 5000 });
        expect(screen.queryByTestId("detail-cta-bar")).not.toBeInTheDocument();
        expect(screen.getByTestId("feedback-fab")).toBeInTheDocument();
      }, 15000);

      it("휴대폰 폭 상세 창의 「이 단지 문의하기」를 누르면 문의 창이 열린다", async () => {
        responsive.isPC = false;
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        window.history.replaceState(null, "", "/?detail=apt1");
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("detail-cta-bar")).toBeInTheDocument(), { timeout: 5000 });
        await act(async () => {
          screen.getByText("이 단지 문의하기").click();
        });
        await waitFor(() => expect(screen.getByTestId("feedback-form")).toBeInTheDocument());
      }, 15000);

      it("PC(태블릿 포함 isPC) 폭에서 상세를 열면 문의 버튼은 지금처럼 있다", async () => {
        mockFetch.mockResolvedValue({ data: makeTestApartments(), dataUpdatedAt: null });
        window.history.replaceState(null, "", "/?detail=apt1");
        render(<App />);
        await waitFor(() => expect(screen.getByTestId("detail-cta-bar")).toBeInTheDocument(), { timeout: 5000 });
        expect(screen.getByTestId("feedback-fab")).toBeInTheDocument();
      }, 15000);
    });
  });

  // 세션671 PR-S3 — 상세 맨 아래 같은 구 가까운 단지 칩.
  //  - 후보 = 필터 전 전체 목록(미분양 0 이라 목록에서 숨은 단지도 칩에 나온다 · 허브와 같은 목록)
  //  - 칩으로 다른 단지로 바꾸면 창을 새로 띄운 것과 같은 상태(종합 탭·스크롤 맨 위) + 주소 /apt/B · 뒤로 = A → 목록
  describe("상세 맨 아래 가까운 단지 칩 (세션671)", () => {
    afterEach(() => {
      window.history.replaceState(null, "", "/");
    });

    const withNeighbor = () => {
      const [a1, a2] = makeTestApartments();
      return [
        { ...a1, lat: 37.26, lng: 127.03 },
        a2,
        { ...a1, id: "apt9", name: "옆동네완판", unsold: 0, unsoldRate: 0, lat: 37.27, lng: 127.03 },
      ];
    };

    it("필터로 숨은 단지(미분양 0)도 칩 후보 · 칩으로 바꾸면 종합 탭·맨 위 · 뒤로 1번 A, 2번 목록", async () => {
      mockFetch.mockResolvedValue({ data: withNeighbor(), dataUpdatedAt: null });
      render(<App />);
      await waitFor(() => expect(screen.getAllByTestId("apt-card").length).toBeGreaterThan(0), { timeout: 5000 });
      // 기본 '미분양 없는 단지 숨김' — 목록 카드에는 없다
      expect(screen.queryByText("옆동네완판")).toBeNull();
      const card = /** @type {HTMLElement} */ (
        screen
          .getAllByTestId("apt-card")
          .find((c) => c.textContent?.includes("테스트파크1차"))
          ?.querySelector('[role="button"]')
      );
      await act(async () => {
        card.click();
      });
      await waitFor(() => expect(screen.getByRole("dialog", { name: /테스트파크1차 상세 분석/ })).toBeInTheDocument(), {
        timeout: 5000,
      });
      expect(window.location.pathname).toBe("/apt/apt1");
      const chip = await screen.findByRole("link", { name: /옆동네완판/ });
      expect(chip.textContent).toBe("옆동네완판1.1km · 분양 완료");

      // 점수 탭으로 옮기고 스크롤을 내린 뒤 칩을 누른다
      await act(async () => {
        screen.getByRole("tab", { name: /점수/ }).click();
      });
      expect(screen.getByRole("tab", { name: /점수/ }).getAttribute("aria-selected")).toBe("true");
      const oldBody = screen.getByTestId("detail-scroll-body");
      oldBody.scrollTop = 300;
      await act(async () => {
        screen.getByRole("link", { name: /옆동네완판/ }).click();
      });
      await waitFor(() => expect(screen.getByRole("dialog", { name: /옆동네완판 상세 분석/ })).toBeInTheDocument(), {
        timeout: 5000,
      });
      expect(window.location.pathname).toBe("/apt/apt9");
      expect(screen.getByRole("tab", { name: /종합/ }).getAttribute("aria-selected")).toBe("true");
      const newBody = screen.getByTestId("detail-scroll-body");
      expect(newBody).not.toBe(oldBody); // 창을 새로 띄운 것과 같다(스크롤·펼침 상태가 안 남음)
      expect(newBody.scrollTop).toBe(0);
      expect(document.querySelectorAll('[role="dialog"][aria-label$="상세 분석"]')).toHaveLength(1);

      // 뒤로 1번 = A 상세, 2번 = 목록
      await act(async () => {
        window.history.back();
      });
      await waitFor(() => expect(screen.getByRole("dialog", { name: /테스트파크1차 상세 분석/ })).toBeInTheDocument(), {
        timeout: 5000,
      });
      expect(window.location.pathname).toBe("/apt/apt1");
      await act(async () => {
        window.history.back();
      });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: /상세 분석/ })).toBeNull(), { timeout: 5000 });
      expect(window.location.pathname).toBe("/");
    }, 20000);
  });
});
