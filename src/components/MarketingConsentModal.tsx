import { memo, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { C, F } from "@/theme";
import { trackEvent } from "@/lib/analytics";
import { PHONE_ERROR, toKakaoPhone } from "@/constants/phoneNumber";

/**
 * 마케팅 수신 동의 모달 — 카카오 신규 가입 직후 1회 표시
 * 개인정보보호법상 수집·이용 동의는 수집 시점에 받아야 하므로 별도 모달로 분리.
 * Props: open, onSubmit(consent: boolean) — 동의/거부 둘 다 서버에 기록(null=미선택 해소)
 *
 * needsPhone = 카카오가 번호를 안 준 새 회원(서버 스위치 KAKAO_PHONE_REQUIRED) — 번호 칸과 나갈 길(로그아웃·회원 탈퇴)이
 * 붙고, 저장이 안 되면 닫지 않는다. 없으면 지금 창 그대로다.
 */
type MarketingConsentModalProps = {
  open: boolean;
  /** 번호 칸이 있을 때는 저장됐는지(true/false)를 돌려준다 */
  onSubmit: (_consent: boolean, _phone?: string) => void | Promise<boolean>;
  submitting?: boolean;
  needsPhone?: boolean;
  /** 이미 마케팅에 동의한 회원이면 번호 칸 창을 체크된 채로 연다 */
  initialConsent?: boolean;
  onLogout?: () => void;
  onLeave?: () => void;
};

const SAVE_ERROR = "저장하지 못했어요. 잠시 후 다시 눌러 주세요. 계속 안 되면 로그아웃한 뒤 다시 로그인해 주세요.";

const EXIT_LINK: CSSProperties = {
  minHeight: 40,
  padding: "0 4px",
  background: "none",
  border: "none",
  color: C.muted,
  fontFamily: "inherit",
  fontSize: F.micro,
  textDecoration: "underline",
  textUnderlineOffset: 3,
  cursor: "pointer",
};

export const MarketingConsentModal = memo(function MarketingConsentModal({
  open,
  onSubmit,
  submitting,
  needsPhone = false,
  initialConsent = false,
  onLogout,
  onLeave,
}: MarketingConsentModalProps) {
  const [choice, setChecked] = useState<boolean | null>(null);
  const checked = choice ?? (needsPhone && initialConsent);
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const badPhone = error === PHONE_ERROR;
  const phoneRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [keyboard, setKeyboard] = useState(0); // 자판이 가린 높이 — 그만큼 더 밀어 올릴 수 있게 한다

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!open || !needsPhone || !viewport) return;
    const measure = () => {
      const hidden = (overlayRef.current?.clientHeight ?? 0) - viewport.height;
      setKeyboard(viewport.scale > 1 ? 0 : Math.max(0, Math.round(hidden)));
    };
    measure();
    viewport.addEventListener("resize", measure);
    return () => viewport.removeEventListener("resize", measure);
  }, [open, needsPhone]);

  if (!open) return null;

  const submitWithPhone = async () => {
    if (!toKakaoPhone(phone)) {
      setError(PHONE_ERROR);
      phoneRef.current?.focus();
      return;
    }
    setError("");
    if (await onSubmit(checked, phone)) trackEvent("marketing_consent", { consent: checked });
    else setError(SAVE_ERROR);
  };

  return (
    <div
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label={needsPhone ? "휴대폰 번호 입력" : "마케팅 수신 동의"}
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
        ...(needsPhone && { overflowY: "auto", overscrollBehavior: "contain", paddingBottom: 16 + keyboard }),
      }}
    >
      <div
        style={{
          background: C.card,
          borderRadius: 16,
          padding: "28px 24px",
          maxWidth: 380,
          width: "100%",
          border: `1px solid ${C.border}`,
          ...(needsPhone && { margin: "auto" }), // 화면보다 길면 가운데 맞춤을 풀어 위쪽이 잘리지 않게
        }}
      >
        <div style={{ fontSize: 36, marginBottom: 10, textAlign: "center" }}>📬</div>

        <div style={{ fontSize: F.xl, fontWeight: 800, color: C.text, marginBottom: 8, textAlign: "center" }}>
          가입을 환영합니다!
        </div>
        <div style={{ fontSize: F.base, color: C.muted, lineHeight: 1.6, marginBottom: 20, textAlign: "center" }}>
          {needsPhone ? (
            "연락받으실 번호를 적고 시작해 주세요."
          ) : (
            <>
              새로운 분양·미분양 정보와 혜택 소식을
              <br />
              가장 먼저 받아보시겠어요?
            </>
          )}
        </div>

        {needsPhone && (
          <>
            <label
              htmlFor="welcome-phone"
              style={{ display: "block", fontSize: F.sm, fontWeight: 700, color: C.text, marginBottom: 6 }}
            >
              휴대폰 번호 (필수)
            </label>
            <input
              id="welcome-phone"
              ref={phoneRef}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="010-0000-0000"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                setError("");
              }}
              aria-invalid={badPhone}
              aria-describedby={badPhone ? "welcome-phone-error welcome-phone-help" : "welcome-phone-help"}
              style={{
                width: "100%",
                boxSizing: "border-box",
                minHeight: 44,
                padding: "10px 12px",
                fontSize: 16, // 16px 아래면 아이폰이 화면을 저절로 키운다
                color: C.text,
                background: C.card,
                border: `1px solid ${badPhone ? C.red : C.border}`,
                outlineColor: badPhone ? C.red : undefined, // 틀리면 칸으로 돌아가므로 초점 테두리도 빨갛게
                borderRadius: 8,
                marginBottom: 6,
              }}
            />
            {badPhone && (
              <div
                id="welcome-phone-error"
                role="alert"
                style={{ fontSize: F.xs, color: C.red, lineHeight: 1.5, marginBottom: 4 }}
              >
                {PHONE_ERROR}
              </div>
            )}
            <div id="welcome-phone-help" style={{ fontSize: F.xs, color: C.muted, lineHeight: 1.5, marginBottom: 16 }}>
              카카오 계정에 번호가 없어 직접 적어 주셔야 해요. 회원 확인과 연락에만 씁니다.
            </div>
          </>
        )}

        {/* 동의 체크박스 */}
        <label
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 10,
            padding: "14px 16px",
            borderRadius: 10,
            background: checked ? C.greenLight : C.bg,
            border: `1px solid ${checked ? C.greenBorder : C.border}`,
            cursor: "pointer",
            marginBottom: 18,
            transition: "background .15s, border-color .15s",
          }}
        >
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            style={{ width: 18, height: 18, marginTop: 1, accentColor: C.green, cursor: "pointer", flexShrink: 0 }}
          />
          <span style={{ fontSize: F.sm, color: C.text, lineHeight: 1.5 }}>
            <strong>(선택)</strong> 마케팅 정보 수신에 동의합니다.
            <br />
            <span style={{ color: C.muted, fontSize: F.xs }}>
              신규 분양 알림, 맞춤 추천, 이벤트 소식을 받습니다. 언제든 철회할 수 있어요.
            </span>
          </span>
        </label>

        {error === SAVE_ERROR && (
          <div role="alert" style={{ fontSize: F.xs, color: C.red, lineHeight: 1.5, marginBottom: 10 }}>
            {SAVE_ERROR}
          </div>
        )}

        {/* 동의하고 시작하기 */}
        <button
          type="button"
          disabled={submitting}
          onClick={() => {
            if (needsPhone) return void submitWithPhone();
            trackEvent("marketing_consent", { consent: checked });
            onSubmit(checked);
          }}
          style={{
            width: "100%",
            minHeight: 44,
            padding: "12px 16px",
            background: submitting ? C.slate100 : C.green,
            color: submitting ? C.muted : C.white,
            fontSize: F.md,
            fontWeight: 700,
            border: "none",
            borderRadius: 8,
            cursor: submitting ? "default" : "pointer",
            marginBottom: 10,
            transition: "background .15s",
          }}
        >
          {submitting ? "처리 중..." : needsPhone ? "시작하기" : checked ? "동의하고 시작하기" : "동의 없이 시작하기"}
        </button>

        <div style={{ fontSize: F.micro, color: C.muted, textAlign: "center", lineHeight: 1.5 }}>
          {needsPhone
            ? "마케팅 정보 수신은 동의하지 않아도 이용할 수 있습니다."
            : "동의하지 않아도 서비스 이용에는 제한이 없습니다."}
        </div>

        {needsPhone && (
          <div style={{ fontSize: F.micro, color: C.muted, textAlign: "center", marginTop: 4 }}>
            번호를 적고 싶지 않으신가요?{" "}
            <button type="button" onClick={onLogout} disabled={submitting} style={EXIT_LINK}>
              로그아웃
            </button>
            ·
            <button type="button" onClick={onLeave} disabled={submitting} style={EXIT_LINK}>
              회원 탈퇴
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
