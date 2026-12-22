import { memo, useEffect } from "react";
import { C, F } from "@/theme";
import { trackEvent } from "@/lib/analytics";
import type { LoginTrigger } from "@/types/hooks";

/**
 * 로그인 유도 모달 — 비로그인 사용자가 상세/비교/지도/관심매물 접근 시 표시
 * Props: open, onClose, onKakaoLogin, kakaoLoading (세션 405 — 카카오 단독, 관리자 입구는 InfoPage)
 */
// trigger 별 카피 (세션 469) — 지도 요청 손님에게 지도 언급 노출. 모듈 레벨 상수라 memo 재생성 무관.
const PROMPT_COPY = {
  detail: { title: "로그인이 필요합니다", body: ["점수 분석과 상세 정보를", "이용하려면 로그인해주세요."] },
  map: { title: "로그인이 필요합니다", body: ["지도에서 단지 위치와 시세를", "확인하려면 로그인해주세요."] },
  // 세션574 — 떠 있는 "의견" 버튼을 비로그인이 눌렀을 때
  feedback: { title: "로그인이 필요합니다", body: ["의견은 카카오 로그인 후", "보낼 수 있어요."] },
} as const;
const DEFAULT_COPY = PROMPT_COPY.detail; // trigger null → detail 문구 재사용

type LoginPromptModalProps = {
  open: boolean;
  onClose: () => void;
  onKakaoLogin: () => void;
  kakaoLoading?: boolean;
  trigger?: LoginTrigger;
};

export const LoginPromptModal = memo(function LoginPromptModal({
  open,
  onClose,
  onKakaoLogin,
  kakaoLoading,
  trigger,
}: LoginPromptModalProps) {
  useEffect(() => {
    if (open) trackEvent("login_prompt_shown", { trigger: trigger || "unknown" });
  }, [open, trigger]);

  if (!open) return null;

  const copy = (trigger && PROMPT_COPY[trigger]) || DEFAULT_COPY;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="로그인 안내"
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        background: "rgba(0,0,0,0.5)",
        backdropFilter: "blur(4px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 9999,
        padding: 16,
      }}
      onClick={() => {
        trackEvent("login_prompt_dismissed", { trigger });
        onClose();
      }}
    >
      <div
        style={{
          background: C.card,
          borderRadius: 16,
          padding: "32px 24px",
          maxWidth: 360,
          width: "100%",
          textAlign: "center",
          border: `1px solid ${C.border}`,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 안내 아이콘 */}
        <div style={{ fontSize: 40, marginBottom: 12 }}>🔒</div>

        <div style={{ fontSize: F.xl, fontWeight: 800, color: C.text, marginBottom: 8 }}>{copy.title}</div>
        <div style={{ fontSize: F.base, color: C.muted, lineHeight: 1.6, marginBottom: 24 }}>
          {copy.body[0]}
          <br />
          {copy.body[1]}
        </div>

        {/* 카카오 로그인 버튼 */}
        <button
          type="button"
          onClick={() => {
            trackEvent("login_prompt_kakao_click", { trigger });
            onKakaoLogin();
          }}
          disabled={kakaoLoading}
          style={{
            width: "100%",
            minHeight: 44,
            padding: "12px 16px",
            background: kakaoLoading ? "#E5D85C" : "#FEE500",
            color: "#191919",
            fontSize: F.md,
            fontWeight: 700,
            border: "none",
            borderRadius: 8,
            cursor: kakaoLoading ? "default" : "pointer",
            marginBottom: 12,
            transition: "background .15s",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
          }}
        >
          {/* 카카오 로고 SVG */}
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
            <path
              fillRule="evenodd"
              clipRule="evenodd"
              d="M9 1C4.58 1 1 3.79 1 7.21c0 2.17 1.44 4.08 3.62 5.18l-.93 3.4c-.08.3.26.54.52.36l4.07-2.68c.24.02.47.03.72.03 4.42 0 8-2.79 8-6.22S13.42 1 9 1z"
              fill="#191919"
            />
          </svg>
          {kakaoLoading ? "처리 중..." : "카카오로 시작하기"}
        </button>

        {/* 개인정보 수집 안내 (카카오 동의항목과 화면 일치 — 심사 기준) */}
        <div style={{ fontSize: F.micro, color: C.muted, lineHeight: 1.5, marginBottom: 8 }}>
          카카오 로그인 시 닉네임·이메일·전화번호(필수), 프로필 사진(선택)을 수집합니다. 전화번호는 회원가입과 회원
          확인, 회원님께 드리는 연락에 사용되며, 광고 문자는 따로 동의하신 분께만 보냅니다.{" "}
          <a
            href="/privacy.html"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: C.muted, textDecoration: "underline" }}
          >
            개인정보 처리방침
          </a>
        </div>

        {/* 닫기 */}
        <button
          type="button"
          onClick={() => {
            trackEvent("login_prompt_dismissed", { trigger });
            onClose();
          }}
          style={{
            background: "transparent",
            border: "none",
            color: C.muted,
            fontSize: F.xs,
            cursor: "pointer",
            padding: "4px 0",
            marginTop: 4,
          }}
        >
          나중에 하기
        </button>
      </div>
    </div>
  );
});
