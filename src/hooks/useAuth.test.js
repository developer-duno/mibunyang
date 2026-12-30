// @ts-check
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useAuth } from "./useAuth";

describe("useAuth", () => {
  /** @type {import('vitest').Mock} */
  let showToast;

  beforeEach(() => {
    showToast = vi.fn();
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
    // 기본 fetch 모킹 (마운트 시 verify 호출 포함)
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ok: true, user: { email: "test@test.com" } }),
      })
    );
  });

  it("초기 상태: 로그아웃", () => {
    const { result } = renderHook(() => useAuth(showToast));
    expect(result.current.loggedIn).toBe(false);
    expect(result.current.authError).toBe("");
  });

  it("localStorage에 토큰이 있으면 로그인 상태", () => {
    localStorage.setItem("authToken", "test-token");
    const { result } = renderHook(() => useAuth(showToast));
    expect(result.current.loggedIn).toBe(true);
  });

  // 세션 426: 구 expertToken 만 있을 때 authToken 으로 자동 이관 + 로그인 유지 (마이그레이션 가드)
  it("구 expertToken 만 있으면 authToken 으로 자동 이관하고 로그인 상태를 유지한다", () => {
    localStorage.setItem("expertToken", "legacy-token");
    localStorage.setItem("userRole", "admin");
    const { result } = renderHook(() => useAuth(showToast));
    expect(result.current.loggedIn).toBe(true);
    // 옛 키는 제거되고 새 키로 이관됨
    expect(localStorage.getItem("authToken")).toBe("legacy-token");
    expect(localStorage.getItem("expertToken")).toBeNull();
    expect(localStorage.getItem("userRole")).toBe("admin");
  });

  it("로그인 성공", async () => {
    const { result } = renderHook(() => useAuth(showToast));

    // 폼 입력
    act(() => {
      result.current.setAuthForm({ ...result.current.authForm, email: "a@b.com", password: "12345678" });
    });

    // 로그인 요청 모킹 (다음 fetch 호출이 로그인)
    /** @type {import('vitest').Mock} */ (fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ok: true, token: "abc123", user: { email: "a@b.com" }, role: "admin" }),
    });

    let loginResult;
    await act(async () => {
      loginResult = await result.current.handleLogin();
    });

    expect(loginResult).toEqual({ ok: true, role: "admin" });
    expect(result.current.loggedIn).toBe(true);
    expect(localStorage.getItem("authToken")).toBe("abc123");
    expect(showToast).toHaveBeenCalledWith("로그인되었습니다");
  });

  it("로그인 429 → 에러 메시지", async () => {
    const { result } = renderHook(() => useAuth(showToast));

    /** @type {import('vitest').Mock} */ (fetch).mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: () => Promise.resolve({}),
    });

    await act(async () => {
      await result.current.handleLogin();
    });

    expect(result.current.authError).toContain("너무 많습니다");
  });

  it("로그인 실패(비admin 401 등) → 서버 에러 메시지 표시", async () => {
    const { result } = renderHook(() => useAuth(showToast));

    /** @type {import('vitest').Mock} */ (fetch).mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: () => Promise.resolve({ ok: false, error: "이메일 또는 비밀번호가 일치하지 않습니다" }),
    });

    await act(async () => {
      await result.current.handleLogin();
    });

    expect(result.current.authError).toBe("이메일 또는 비밀번호가 일치하지 않습니다");
  });

  it('네트워크 에러 → "서버 연결 실패"', async () => {
    const { result } = renderHook(() => useAuth(showToast));

    /** @type {import('vitest').Mock} */ (fetch).mockRejectedValueOnce(new Error("network error"));

    await act(async () => {
      await result.current.handleLogin();
    });

    expect(result.current.authError).toBe("서버 연결 실패");
  });

  it("로그아웃 → 양쪽 storage 세션 정리", async () => {
    localStorage.setItem("authToken", "token");
    localStorage.setItem("userRole", "admin");
    // 옛 키 잔재 시뮬레이션 — 로그아웃 시 같이 청소되어야 함
    sessionStorage.setItem("expertToken", "stale");
    sessionStorage.setItem("userRole", "admin");
    /** @type {import('vitest').Mock} */ (fetch).mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ ok: true }),
    });
    const onLogout = vi.fn();
    const { result } = renderHook(() => useAuth(showToast));

    await act(async () => {
      await result.current.handleLogout(onLogout);
    });

    expect(result.current.loggedIn).toBe(false);
    expect(localStorage.getItem("authToken")).toBeNull();
    expect(localStorage.getItem("expertToken")).toBeNull();
    expect(localStorage.getItem("userRole")).toBeNull();
    expect(sessionStorage.getItem("expertToken")).toBeNull();
    expect(sessionStorage.getItem("userRole")).toBeNull();
    expect(onLogout).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith("로그아웃되었습니다");
  });

  // 세션 405: 회원가입(handleExpertSignup)·authMode·authStatus 는 전문가 폐지로 제거됨
  it("가입 API 가 훅에서 제거되었다 (전문가 폐지 가드)", () => {
    const { result } = renderHook(() => useAuth(showToast));
    expect(/** @type {any} */ (result.current).handleExpertSignup).toBeUndefined();
    expect(/** @type {any} */ (result.current).authMode).toBeUndefined();
    expect(/** @type {any} */ (result.current).authStatus).toBeUndefined();
  });

  it("authForm 상태 변경", () => {
    const { result } = renderHook(() => useAuth(showToast));
    act(() => {
      result.current.setAuthForm({ ...result.current.authForm, email: "new@email.com" });
    });
    expect(result.current.authForm.email).toBe("new@email.com");
  });

  // 탈퇴(또는 로그아웃) 전에 보낸 확인의 답이 늦게 와도 알림·상태를 덮지 않는다 (그집얼마 세션571)
  it("기다리는 사이 토큰이 지워졌으면 늦게 온 확인 답을 버린다", async () => {
    localStorage.setItem("authToken", "old");
    /** @type {(v: any) => void} */
    let reply = () => {};
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise((r) => (reply = r))));
    const showToast = vi.fn();
    const { result } = renderHook(() => useAuth(showToast));

    localStorage.removeItem("authToken");
    await act(async () => {
      reply({ status: 403, json: async () => ({ ok: false }) });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(showToast).not.toHaveBeenCalled();
    expect(result.current.authUser).toBeNull();
  });

  // 확인 → 재발급까지 간 뒤 탈퇴가 먼저 끝난 경우: 재발급 답이 성공·거절·끊김 어느 쪽이어도 버린다
  it.each([
    ["성공", { ok: true, token: "new", refreshToken: "new-r", role: "user", user: { email: "a@test.com" } }],
    ["거절", { ok: false }],
    ["끊김", null],
  ])("재발급을 기다리는 사이 토큰이 지워졌으면 늦게 온 재발급 답(%s)을 버린다", async (_name, body) => {
    localStorage.setItem("authToken", "old");
    localStorage.setItem("refreshToken", "old-r");
    /** @type {() => void} */
    let answerRefresh = () => {};
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ status: 401, json: async () => ({ ok: false }) })
      .mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            answerRefresh = () =>
              body ? resolve({ status: 200, json: async () => body }) : reject(new TypeError("Failed to fetch"));
          })
      );
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useAuth(showToast));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    localStorage.removeItem("authToken");
    localStorage.removeItem("refreshToken");
    await act(async () => {
      answerRefresh();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(localStorage.getItem("authToken")).toBeNull();
    expect(localStorage.getItem("refreshToken")).toBeNull();
    expect(localStorage.getItem("userRole")).toBeNull();
    expect(showToast).not.toHaveBeenCalled();
    expect(result.current.authUser).toBeNull();
    // 다른 탭에서 로그아웃한 경우 이 탭도 로그아웃 표시가 된다 (알림은 없이)
    expect(result.current.loggedIn).toBe(false);
  });

  it("재발급을 기다리는 사이 다른 탭이 새로 로그인했으면 그 토큰과 로그인 상태를 그대로 둔다", async () => {
    localStorage.setItem("authToken", "old");
    localStorage.setItem("refreshToken", "old-r");
    let answerRefresh = /** @type {(v: any) => void} */ (() => {});
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ status: 401, json: async () => ({ ok: false }) })
      .mockImplementationOnce(() => new Promise((resolve) => (answerRefresh = resolve)));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useAuth(showToast));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    localStorage.setItem("authToken", "other-tab");
    localStorage.setItem("refreshToken", "other-tab-r");
    await act(async () => {
      answerRefresh({ status: 401, json: async () => ({ ok: false }) });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(localStorage.getItem("authToken")).toBe("other-tab");
    expect(localStorage.getItem("refreshToken")).toBe("other-tab-r");
    expect(result.current.loggedIn).toBe(true);
    expect(showToast).not.toHaveBeenCalled();
  });

  // 위 확인이 평소 재발급까지 버리면 안 된다
  it("토큰이 그대로면 재발급 답을 저장하고, 재발급이 거절되면 로그아웃과 만료 알림을 낸다", async () => {
    localStorage.setItem("authToken", "old");
    localStorage.setItem("refreshToken", "old-r");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ status: 401, json: async () => ({ ok: false }) })
      .mockResolvedValueOnce({
        status: 200,
        json: async () => ({ ok: true, token: "new", refreshToken: "new-r", user: { email: "a@test.com" } }),
      })
      .mockResolvedValue({ status: 401, json: async () => ({ ok: false }) });
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useAuth(showToast));
    await vi.waitFor(() => expect(localStorage.getItem("authToken")).toBe("new"));
    expect(localStorage.getItem("refreshToken")).toBe("new-r");
    expect(showToast).not.toHaveBeenCalled();

    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith("세션이 만료되었습니다. 다시 로그인해주세요."));
    expect(localStorage.getItem("authToken")).toBeNull();
    expect(result.current.loggedIn).toBe(false);
  });
});
