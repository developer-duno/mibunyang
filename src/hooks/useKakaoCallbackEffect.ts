import { useEffect } from "react";
import type { Dispatch, SetStateAction } from "react";
import { trackEvent } from "@/lib/analytics";
import { TOKEN_KEY, clearAuthTokens } from "@/lib/authToken";
import type { UseKakaoAuthReturn } from "@/types/hooks";
import type { AdminMode } from "@/types/admin";
import type { AuthUser } from "./useAuth";

interface UseKakaoCallbackEffectArgs {
  tab: string;
  kakao: Pick<UseKakaoAuthReturn, "handleKakaoCallback">;
  auth: {
    setLoggedIn: Dispatch<SetStateAction<boolean>>;
    setAuthUser: Dispatch<SetStateAction<AuthUser | null>>;
  };
  admin: Pick<AdminMode, "setAdminLoggedIn">;
  detail: { setDetailAptId: (_id: string | null) => void };
  /** 최근 본 단지 기록 — 로그인 후 pendingDetail 복원 시에도 "본 단지"로 기록 (정책 일관) */
  recordView?: (_id: string) => void;
  setTab: (_tab: string) => void;
  showToast: (_msg: string) => void;
  onNeedsMarketingConsent?: () => void; // 신규 카카오 가입 시 마케팅 동의 모달 열기
  onConsentLoaded?: (_consent: boolean | null) => void; // 로그인 시 현재 마케팅 동의 상태 전달 (정보 탭 토글 초기화, D3)
}

/**
 * 카카오 OAuth 콜백 useEffect 훅
 * tab === "kakaoCallback" 진입 시 1회 실행
 * 의도적으로 [tab]만 deps: kakao/auth/admin/detail 참조 변경 시 재실행 방지
 * (모두 useCallback/useState 안정 참조지만, 의미론적으로 탭 전환 시점만 트리거)
 */
export function useKakaoCallbackEffect({
  tab,
  kakao,
  auth,
  admin,
  detail,
  recordView,
  setTab,
  showToast,
  onNeedsMarketingConsent,
  onConsentLoaded,
}: UseKakaoCallbackEffectArgs): void {
  useEffect(() => {
    if (tab !== "kakaoCallback") return;
    kakao.handleKakaoCallback().then((result) => {
      if (result?.ok && result.left) {
        // 회원 탈퇴 끝 — 이 기기의 로그인 정보·동의 상태를 지운다
        clearAuthTokens();
        localStorage.removeItem("refreshToken");
        auth.setLoggedIn(false);
        auth.setAuthUser(null);
        onConsentLoaded?.(null);
        setTab("list");
        showToast("탈퇴가 끝났습니다");
      } else if (result?.ok) {
        if (result.token) localStorage.setItem(TOKEN_KEY, result.token);
        if (result.refreshToken) localStorage.setItem("refreshToken", result.refreshToken);
        const role = result.role || "user";
        localStorage.setItem("userRole", role);
        auth.setLoggedIn(true);
        auth.setAuthUser((result.user ?? null) as AuthUser | null);
        if (role === "admin") {
          admin.setAdminLoggedIn(true);
          setTab("admin");
        } else {
          // role "expert" 잔존 레코드도 일반 손님 취급 (세션 405 전문가 폐지)
          if (result.pendingDetail) {
            detail.setDetailAptId(result.pendingDetail);
            recordView?.(result.pendingDetail);
          }
          // map 트리거로 로그인한 손님은 지도 탭으로 복귀 (탭이라 목록 착지를 덮음 — 세션 469).
          // pendingDetail 은 모달이라 setTab 을 덮지 않는 것과 대비.
          if (result.pendingTab === "map") {
            setTab("map");
          } else {
            setTab("list"); // 로그인 직후 착지 = 목록 (세션 577 A-12 — "목록이 주력", 홈은 깃발과 무관하게 착지 아님)
          }
          // 현재 마케팅 동의 상태를 정보 탭 토글 초기화에 전달 (D3) — 관리자는 제외
          onConsentLoaded?.(result.consentMarketing ?? null);
          // 신규 가입(또는 동의 미선택) 손님이면 마케팅 동의 모달 — 관리자는 제외
          // 번호를 물어야 하는 회원은 위 setAuthUser(needsPhone)가 번호 칸이 있는 창을 연다 — 두 번 열지 않는다
          if (result.needsMarketingConsent && !result.user?.needsPhone) onNeedsMarketingConsent?.();
        }
        showToast("로그인 성공");
        trackEvent("kakao_login", { role, isNew: !result.user?.affiliation });
      } else {
        setTab("list");
      }
      try {
        window.history.replaceState(null, "", "/");
      } catch {
        /* noop: history.replaceState 미지원 환경 무시 */
      }
    });
  }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
}
