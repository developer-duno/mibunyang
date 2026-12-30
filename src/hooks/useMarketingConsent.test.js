// @ts-check
/**
 * useMarketingConsent 훅 테스트 (세션 427)
 * - openConsent → consentOpen=true
 * - submitConsent → POST /api/auth/kakao-consent + 모달 닫힘
 * - 토큰 없으면 fetch 안 하고 닫음
 * - fetch 실패해도 best-effort (모달 닫힘)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { useMarketingConsent } from "./useMarketingConsent";

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  delete (/** @type {any} */ (globalThis).fetch);
});

describe("useMarketingConsent", () => {
  it("openConsent → consentOpen=true", () => {
    const { result } = renderHook(() => useMarketingConsent(vi.fn()));
    expect(result.current.consentOpen).toBe(false);
    act(() => result.current.openConsent());
    expect(result.current.consentOpen).toBe(true);
  });

  it("토큰 없으면 fetch 없이 모달만 닫는다", async () => {
    globalThis.fetch = /** @type {any} */ (vi.fn());
    const { result } = renderHook(() => useMarketingConsent(vi.fn()));
    act(() => result.current.openConsent());
    await act(async () => {
      await result.current.submitConsent(true);
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(result.current.consentOpen).toBe(false);
  });

  it("토큰 있으면 POST /api/auth/kakao-consent 호출 + consent 전달", async () => {
    localStorage.setItem("authToken", "tok-1");
    globalThis.fetch = /** @type {any} */ (vi.fn().mockResolvedValue({ json: async () => ({ ok: true }) }));
    const showToast = vi.fn();
    const { result } = renderHook(() => useMarketingConsent(showToast));
    act(() => result.current.openConsent());
    await act(async () => {
      await result.current.submitConsent(true);
    });

    const call = /** @type {any} */ (globalThis.fetch).mock.calls[0];
    expect(call[0]).toBe("/api/auth/kakao-consent");
    expect(JSON.parse(call[1].body)).toEqual({ token: "tok-1", consent: true });
    expect(result.current.consentOpen).toBe(false);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("마케팅 수신에 동의하셨습니다"));
  });

  // 번호 칸 (그집얼마 세션571)
  it("번호가 있으면 같이 보내고 성공을 돌려준다", async () => {
    localStorage.setItem("authToken", "tok-1");
    globalThis.fetch = /** @type {any} */ (vi.fn().mockResolvedValue({ json: async () => ({ ok: true }) }));
    const { result } = renderHook(() => useMarketingConsent(vi.fn()));
    let ok;
    await act(async () => {
      ok = await result.current.submitConsent(true, "010-0000-0000");
    });
    expect(ok).toBe(true);
    const body = /** @type {any} */ (globalThis.fetch).mock.calls[0][1].body;
    expect(JSON.parse(body)).toEqual({ token: "tok-1", consent: true, phone: "010-0000-0000" });
    expect(result.current.consentMarketing).toBe(true);
  });

  it.each([
    ["서버가 거절", "tok-1", () => Promise.resolve({ json: async () => ({ ok: false }) })],
    ["서버에 안 닿음", "tok-1", () => Promise.reject(new Error("net"))],
    ["토큰이 사라짐", "", () => Promise.reject(new Error("부르면 안 된다"))],
  ])("번호 저장 실패(%s)는 토스트 없이 실패를 돌려준다 — 안내는 창 안에서 한다", async (_name, token, reply) => {
    if (token) localStorage.setItem("authToken", token);
    globalThis.fetch = /** @type {any} */ (vi.fn(reply));
    const showToast = vi.fn();
    const { result } = renderHook(() => useMarketingConsent(showToast));
    let ok;
    await act(async () => {
      ok = await result.current.submitConsent(true, "010-0000-0000");
    });
    expect(ok).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
    expect(result.current.consentSubmitting).toBe(false);
    expect(result.current.consentMarketing).toBeNull();
  });

  it("consent=false 면 거부 토스트를 보여주고 닫는다 (D3 — 토글 피드백)", async () => {
    localStorage.setItem("authToken", "tok-1");
    globalThis.fetch = /** @type {any} */ (vi.fn().mockResolvedValue({ json: async () => ({ ok: true }) }));
    const showToast = vi.fn();
    const { result } = renderHook(() => useMarketingConsent(showToast));
    await act(async () => {
      await result.current.submitConsent(false);
    });
    expect(JSON.parse(/** @type {any} */ (globalThis.fetch).mock.calls[0][1].body).consent).toBe(false);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("마케팅 수신을 거부하셨습니다"));
    expect(result.current.consentOpen).toBe(false);
    expect(result.current.consentMarketing).toBe(false);
  });

  it("submit 성공 시 consentMarketing 상태 + localStorage 갱신 (D3)", async () => {
    localStorage.setItem("authToken", "tok-1");
    globalThis.fetch = /** @type {any} */ (vi.fn().mockResolvedValue({ json: async () => ({ ok: true }) }));
    const { result } = renderHook(() => useMarketingConsent(vi.fn()));
    await act(async () => {
      await result.current.submitConsent(true);
    });
    expect(result.current.consentMarketing).toBe(true);
    expect(localStorage.getItem("mibunyang_consent_marketing")).toBe("true");
    await act(async () => {
      await result.current.submitConsent(false);
    });
    expect(result.current.consentMarketing).toBe(false);
    expect(localStorage.getItem("mibunyang_consent_marketing")).toBe("false");
  });

  it("initConsent 로 현재 상태 초기화 + localStorage 영속, 복원 (D3)", async () => {
    localStorage.setItem("mibunyang_consent_marketing", "true");
    const { result } = renderHook(() => useMarketingConsent(vi.fn()));
    // 초기 상태가 localStorage 에서 복원됨
    expect(result.current.consentMarketing).toBe(true);
    // initConsent 로 서버값 동기화
    act(() => result.current.initConsent(false));
    expect(result.current.consentMarketing).toBe(false);
    expect(localStorage.getItem("mibunyang_consent_marketing")).toBe("false");
    // null = 미선택 → 키 제거
    act(() => result.current.initConsent(null));
    expect(result.current.consentMarketing).toBe(null);
    expect(localStorage.getItem("mibunyang_consent_marketing")).toBe(null);
  });

  it("submit 실패(ok:false) 면 상태 유지 + 재시도 토스트 (best-effort, D3)", async () => {
    localStorage.setItem("authToken", "tok-1");
    globalThis.fetch = /** @type {any} */ (vi.fn().mockResolvedValue({ json: async () => ({ ok: false }) }));
    const showToast = vi.fn();
    const { result } = renderHook(() => useMarketingConsent(showToast));
    await act(async () => {
      await result.current.submitConsent(true);
    });
    // ok:false 면 consentMarketing 미갱신 (null 유지) + 무피드백 방지 토스트 (D3)
    expect(result.current.consentMarketing).toBe(null);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("잠시 후 다시 시도해주세요"));
  });

  it("fetch 실패해도 모달은 닫히고 재시도 토스트 (best-effort, D3)", async () => {
    localStorage.setItem("authToken", "tok-1");
    globalThis.fetch = /** @type {any} */ (vi.fn().mockRejectedValue(new Error("network")));
    const showToast = vi.fn();
    const { result } = renderHook(() => useMarketingConsent(showToast));
    act(() => result.current.openConsent());
    await act(async () => {
      await result.current.submitConsent(true);
    });
    expect(result.current.consentOpen).toBe(false);
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("잠시 후 다시 시도해주세요"));
  });
});
