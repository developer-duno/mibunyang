import { memo } from "react";
import type { CSSProperties } from "react";
import { C, F } from "@/theme";

/**
 * 회원 탈퇴 확인 창 — 도움말 패널의 "회원 탈퇴"를 누르면 뜬다.
 * "탈퇴하기" = 카카오 본인 확인으로 이동(실제 삭제는 돌아온 뒤 /api/auth/kakao-leave).
 */
type LeaveConfirmModalProps = {
  open: boolean;
  onClose: () => void;
  onLeave: () => void;
  loading?: boolean;
};

const BTN: CSSProperties = {
  width: "100%",
  minHeight: 44,
  padding: "12px 16px",
  fontSize: F.md,
  borderRadius: 8,
};

export const LeaveConfirmModal = memo(function LeaveConfirmModal({
  open,
  onClose,
  onLeave,
  loading,
}: LeaveConfirmModalProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="회원 탈퇴 확인"
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        background: "rgba(0,0,0,0.5)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 9999,
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: C.card,
          borderRadius: 16,
          padding: "28px 24px",
          maxWidth: 380,
          width: "100%",
          boxSizing: "border-box",
          border: `1px solid ${C.border}`,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ fontSize: F.xl, fontWeight: 800, color: C.text, marginBottom: 10, textAlign: "center" }}>
          정말 탈퇴하시겠어요?
        </div>
        <div style={{ fontSize: F.sm, color: C.sub, lineHeight: 1.7, marginBottom: 18 }}>
          이름·이메일·전화번호 같은 회원 정보가 바로 지워지고 되돌릴 수 없어요.
          <br />
          <br />
          상담 신청과 보내 주신 의견은 개인정보 처리방침에 적힌 보관 기간이 지나면 지워집니다.
          <br />
          <br />
          누르시면 카카오에서 본인 확인을 한 번 거칩니다.
        </div>
        <button
          type="button"
          onClick={onLeave}
          disabled={loading}
          style={{
            ...BTN,
            background: C.red,
            color: C.white,
            fontWeight: 700,
            border: "none",
            marginBottom: 8,
            cursor: loading ? "default" : "pointer",
            opacity: loading ? 0.6 : 1,
          }}
        >
          탈퇴하기
        </button>
        <button
          type="button"
          onClick={onClose}
          style={{
            ...BTN,
            background: C.slate100,
            color: C.sub,
            fontWeight: 600,
            border: `1px solid ${C.border}`,
            cursor: "pointer",
          }}
        >
          그대로 이용하기
        </button>
      </div>
    </div>
  );
});
