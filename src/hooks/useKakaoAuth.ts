import { useState, useCallback, useRef, useEffect } from "react";
import { TOKEN_KEY } from "@/lib/authToken";
import type { KakaoCallbackResult, UseKakaoAuthReturn } from "@/types/hooks";

/**
 * 카카오 OAuth 프론트 훅
 * - initKakaoLogin(): 카카오 인가 URL로 이동
 * - initKakaoLeave(): 회원 탈퇴 전 본인 확인 — 같은 콜백 주소로, 카카오 로그인을 다시 거치게(prompt=login) 이동
 * - handleKakaoCallback(): 콜백 처리 (state 검증 + POST /api/auth/kakao, 탈퇴 표시가 있으면 /api/auth/kakao-leave)
 * - SDK 미사용 (window.location.href 리다이렉트 — useShare의 Kakao.init 충돌 없음)
 */

// OAuth authorize URL의 client_id는 REST API 키를 사용 (JS키 아님)
const KAKAO_REST_KEY: string = import.meta.env.VITE_KAKAO_REST_API_KEY || "";

function generateState(): string {
  const arr = new Uint8Array(16);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

// 카카오로 넘어가지 못하고 페이지가 그대로면 버튼을 되돌리는 시간 (세션 656)
const LOGIN_START_RESET_MS = 10_000;
// 콜백에서 서버 답을 기다리는 한도 (세션 656)
const CALLBACK_TIMEOUT_MS = 20_000;
const CALLBACK_TIMEOUT_MSG = "로그인 응답이 늦습니다. 다시 시도해주세요.";
const LEAVE_TIMEOUT_MSG = "탈퇴 응답이 늦어요. 잠시 후 다시 눌러 주세요.";
const LEAVE_NO_TOKEN_MSG = "로그인이 만료되었습니다. 다시 로그인한 뒤 탈퇴해 주세요."; // kakao-leave.ts 401 과 같은 글

const STATE_KEY = "kakao_oauth_state";
// 탈퇴 표시 — 값은 그 이동의 state. state 가 같을 때만 탈퇴로 보고, 콜백에서 무조건 지운다(1회용)
const LEAVE_KEY = "kakao_oauth_leave";

/** 지금 주소가 탈퇴하러 카카오에 갔다가 돌아온 것인가 (표시를 지우기 전에만 참) */
export function isLeaveReturn(): boolean {
  try {
    const mark = sessionStorage.getItem(LEAVE_KEY);
    return !!mark && mark === new URLSearchParams(window.location.search).get("state");
  } catch {
    return false; // sessionStorage 접근 실패 — 표시를 못 읽으면 로그인으로 본다
  }
}

export function useKakaoAuth(showToast: (_msg: string) => void): UseKakaoAuthReturn {
  const [kakaoLoading, setKakaoLoading] = useState<boolean>(false);
  const [kakaoError, setKakaoError] = useState<string>("");
  const showToastRef = useRef<(_msg: string) => void>(showToast);
  const startResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);

  /** 이동 시작 — "처리 중"으로 바꾸고, 10초가 지나도 페이지가 그대로면(이동 실패) 버튼을 되돌린다 */
  const markStarted = useCallback(() => {
    setKakaoLoading(true);
    if (startResetTimerRef.current) clearTimeout(startResetTimerRef.current);
    startResetTimerRef.current = setTimeout(() => {
      startResetTimerRef.current = null;
      setKakaoLoading(false);
    }, LOGIN_START_RESET_MS);
  }, []);

  /** 카카오 인가 URL로 이동 (pendingDetailId: 복귀할 상세 ID / pendingTab: 복귀할 탭, 예 "map" — 세션 469) */
  const initKakaoLogin = useCallback(
    (pendingDetailId?: string | null, pendingTab?: string | null) => {
      if (!KAKAO_REST_KEY) {
        showToastRef.current("카카오 로그인을 사용할 수 없습니다");
        return;
      }
      if (kakaoLoading) return; // 중복 클릭 방지

      const state = generateState();
      markStarted();
      try {
        sessionStorage.removeItem(LEAVE_KEY); // 카카오에서 그냥 돌아와 남은 탈퇴 표시
        sessionStorage.setItem(STATE_KEY, state);
        if (pendingDetailId) sessionStorage.setItem("kakao_pending_detail", pendingDetailId);
        if (pendingTab) sessionStorage.setItem("kakao_pending_tab", pendingTab);
      } catch {
        /* sessionStorage 접근 실패 시 무시 */
      }

      const params = new URLSearchParams({
        client_id: KAKAO_REST_KEY,
        redirect_uri: `${window.location.origin}/oauth/kakao/callback`,
        response_type: "code",
        state,
      });
      // 전화번호 수집: 카카오 비즈앱 심사 완료 후 VITE_KAKAO_PHONE_SCOPE=true 로 켜면 동의 화면에 노출.
      // 심사 전 켜면 카카오가 에러를 반환하므로 기본 비활성. (세션 427)
      if (import.meta.env.VITE_KAKAO_PHONE_SCOPE === "true") {
        params.set("scope", "account_email profile_nickname phone_number");
      }
      window.location.href = `https://kauth.kakao.com/oauth/authorize?${params}`;
    },
    [kakaoLoading, markStarted]
  );

  /** 회원 탈퇴 — 카카오에서 본인 확인을 다시 거친 뒤 같은 콜백 주소로 돌아온다 */
  const initKakaoLeave = useCallback(() => {
    if (!KAKAO_REST_KEY) {
      showToastRef.current("카카오 로그인을 사용할 수 없습니다");
      return;
    }
    if (kakaoLoading) return; // 중복 클릭 방지

    const state = generateState();
    try {
      sessionStorage.setItem(STATE_KEY, state);
      sessionStorage.setItem(LEAVE_KEY, state);
    } catch {
      // 표시를 못 남기면 돌아왔을 때 탈퇴인지 알 수 없다 → 보내지 않는다
      showToastRef.current("이 브라우저에서는 탈퇴할 수 없어요. 다른 브라우저에서 다시 해 주세요.");
      return;
    }
    markStarted();
    const params = new URLSearchParams({
      client_id: KAKAO_REST_KEY,
      redirect_uri: `${window.location.origin}/oauth/kakao/callback`,
      response_type: "code",
      state,
      prompt: "login", // 카카오에 로그인돼 있어도 다시 로그인을 거치게 (카카오 문서 「기존 로그인 여부와 상관없이 로그인」)
    });
    window.location.href = `https://kauth.kakao.com/oauth/authorize?${params}`;
  }, [kakaoLoading, markStarted]);

  /** 콜백 처리 — App.jsx에서 pathname 감지 후 호출 */
  const handleKakaoCallback = useCallback(async (): Promise<KakaoCallbackResult> => {
    const params = new URLSearchParams(window.location.search);

    // 탈퇴 표시는 결과(취소·실패 포함)와 상관없이 먼저 꺼내 지운다
    const isLeave = isLeaveReturn();
    try {
      sessionStorage.removeItem(LEAVE_KEY);
    } catch {
      /* sessionStorage 접근 실패 시 무시 */
    }

    // 카카오 에러 처리 (사용자가 동의 거부 등)
    const error = params.get("error");
    if (error) {
      const desc = isLeave
        ? "탈퇴를 취소했습니다"
        : params.get("error_description") || "카카오 로그인이 취소되었습니다";
      setKakaoError(desc);
      showToastRef.current(desc);
      return { ok: false, error: desc };
    }

    const code = params.get("code");
    const urlState = params.get("state");

    if (!code) {
      setKakaoError("인가 코드가 없습니다");
      return { ok: false, error: "인가 코드가 없습니다" };
    }

    // state 검증 (CSRF 방어)
    let savedState = null;
    try {
      savedState = sessionStorage.getItem(STATE_KEY);
      sessionStorage.removeItem(STATE_KEY); // 1회용 즉시 삭제
    } catch {
      /* sessionStorage 접근 실패 시 무시 */
    }

    if (!urlState || urlState !== savedState) {
      setKakaoError("보안 검증에 실패했습니다");
      showToastRef.current("보안 검증에 실패했습니다. 다시 시도해주세요.");
      return { ok: false, error: "state 불일치" };
    }

    // 카카오에 다녀오는 사이 로그인이 풀렸으면(다른 탭에서 로그아웃) 서버에 보내지 않는다
    if (isLeave && !localStorage.getItem(TOKEN_KEY)) {
      setKakaoError(LEAVE_NO_TOKEN_MSG);
      showToastRef.current(LEAVE_NO_TOKEN_MSG);
      return { ok: false, error: LEAVE_NO_TOKEN_MSG };
    }

    setKakaoLoading(true);
    setKakaoError("");

    // 서버 답이 20초 넘게 없으면 끊고 "다시 시도" 안내
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), CALLBACK_TIMEOUT_MS);

    try {
      const res = await fetch(isLeave ? "/api/auth/kakao-leave" : "/api/auth/kakao", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          redirect_uri: `${window.location.origin}/oauth/kakao/callback`,
          ...(isLeave && {
            token: localStorage.getItem(TOKEN_KEY),
            refreshToken: localStorage.getItem("refreshToken"),
          }),
        }),
        signal: controller.signal,
      });

      if (res.status === 429) {
        const msg = "요청이 너무 많습니다. 잠시 후 다시 시도해주세요.";
        setKakaoError(msg);
        showToastRef.current(msg);
        return { ok: false, error: msg };
      }

      const data = await res.json();

      if (data.ok && isLeave) return { ok: true, left: true };

      if (data.ok) {
        // pendingDetail / pendingTab 복원 (세션 469 — 지도 등 탭 복귀)
        let pendingDetail = null;
        let pendingTab = null;
        try {
          pendingDetail = sessionStorage.getItem("kakao_pending_detail");
          sessionStorage.removeItem("kakao_pending_detail");
          pendingTab = sessionStorage.getItem("kakao_pending_tab");
          sessionStorage.removeItem("kakao_pending_tab");
        } catch {
          /* noop: sessionStorage 미가용 무시 */
        }
        return {
          ok: true,
          token: data.token,
          refreshToken: data.refreshToken,
          user: data.user,
          role: data.role || "user",
          pendingDetail,
          pendingTab,
          needsMarketingConsent: !!data.needsMarketingConsent,
          consentMarketing: data.consentMarketing ?? null,
        };
      }

      const failMsg = data.error || (isLeave ? "탈퇴하지 못했어요. 잠시 후 다시 눌러 주세요." : "카카오 로그인 실패");
      setKakaoError(failMsg);
      showToastRef.current(failMsg);
      return { ok: false, error: data.error, statusCode: data.statusCode };
    } catch {
      const timeoutMsg = isLeave ? LEAVE_TIMEOUT_MSG : CALLBACK_TIMEOUT_MSG;
      const msg = controller.signal.aborted ? timeoutMsg : "서버 연결에 실패했습니다";
      setKakaoError(msg);
      showToastRef.current(msg);
      return { ok: false, error: msg };
    } finally {
      clearTimeout(abortTimer);
      setKakaoLoading(false);
    }
  }, []);

  // 카카오에서 뒤로 가기로 돌아오면(bfcache 복원) "처리 중"을 푼다 + 언마운트 때 타이머 정리
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      if (startResetTimerRef.current) clearTimeout(startResetTimerRef.current);
      startResetTimerRef.current = null;
      setKakaoLoading(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      if (startResetTimerRef.current) clearTimeout(startResetTimerRef.current);
      startResetTimerRef.current = null;
    };
  }, []);

  return { kakaoLoading, kakaoError, initKakaoLogin, initKakaoLeave, handleKakaoCallback };
}
