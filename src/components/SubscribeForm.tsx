// 분양 시작 알림 신청 폼 — 휴대폰 + 관심 지역(단지를 정해 들어오면 그 단지만) + 동의 둘(개인정보 · 광고성 정보 수신, 그집얼마 세션578)
// spec § 4-4 + § 6-3 (용어 풀이) + 접근성 (aria-required, aria-invalid)

import { memo, useState, useCallback, useEffect, type FormEvent } from "react";
import { C, F } from "@/theme";
import { trackEvent } from "@/lib/analytics";
import type { SubscribeFormProps } from "@/types/components/SubscribeForm.types";

type SubscribeMessage = { type: "success" | "error"; text: string } | null;

/** `api/subscribers.ts` 의 `PHONE_RE` 와 같은 식 — 010 은 뒤 8자리만 */
const PHONE_RE = /^(?:010-?\d{4}|01[16-9]-?\d{3,4})-?\d{4}$/;
const REGIONS = [
  "전국",
  "서울특별시",
  "부산광역시",
  "대구광역시",
  "인천광역시",
  "광주광역시",
  "대전광역시",
  "울산광역시",
  "세종특별자치시",
  "경기도",
  "강원도",
  "충청북도",
  "충청남도",
  "전라북도",
  "전라남도",
  "경상북도",
  "경상남도",
  "제주특별자치도",
];

/** 동의 칸 글 — 사장님이 확인하신 글자 그대로(그집얼마 세션578). 광고 수신 동의는 개인정보 동의와 따로 받는다 */
const PRIVACY_CONSENT_TEXT =
  "(필수) 개인정보 수집·이용에 동의합니다. 휴대폰 번호와 관심 지역·단지를 알림 문자를 보내는 데 쓰고, 알림을 거부하면 바로 지웁니다(080 전화로 거부하시면 다음 월요일까지).";
const AD_CONSENT_TEXT =
  "(필수) 광고성 정보 수신에 동의합니다. 분양 시작 알림을 문자로 받으며, 언제든지 무료로 거부할 수 있습니다.";

/** 서버가 준 동의 시각 → "2026년 12월 25일"(한국 날짜) */
function consentDate(iso: string): string {
  return new Date(iso).toLocaleDateString("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export const SubscribeForm = memo(function SubscribeForm({
  defaultRegion,
  defaultApt,
  defaultAptName,
  onClearApt,
  onSuccess,
}: SubscribeFormProps) {
  const [phone, setPhone] = useState("");
  const [region, setRegion] = useState(defaultRegion || "");
  const [consent, setConsent] = useState(false);
  const [adConsent, setAdConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<SubscribeMessage>(null);

  // 단지를 고르면 앞서 뜬 「관심 지역을 골라 주세요」는 틀린 말이 된다. 신청을 마치고 단지가 풀릴 때는 완료 글을 남긴다
  useEffect(() => {
    if (defaultApt) setMessage(null);
  }, [defaultApt]);

  const phoneInvalid = phone.length > 0 && !PHONE_RE.test(phone);

  const handleSubmit = useCallback(
    async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (!consent || !adConsent) {
        const missing = [!consent && "개인정보 수집·이용 동의", !adConsent && "광고성 정보 수신 동의"].filter(Boolean);
        setMessage({ type: "error", text: `${missing.join("와 ")}에 체크해 주세요` });
        return;
      }
      if (!PHONE_RE.test(phone.trim())) {
        setMessage({ type: "error", text: "올바른 휴대폰 번호를 입력해주세요 (예: 010-1234-5678)" });
        return;
      }
      if (!defaultApt && !region) {
        setMessage({ type: "error", text: "관심 지역을 골라 주세요" });
        return;
      }
      // 단지를 정한 신청은 그 단지만 본다 — 화면에서 숨긴 지역 값은 보내지 않는다
      const regionToSend = defaultApt ? null : region;

      setSubmitting(true);
      setMessage(null);
      try {
        const res = await fetch("/api/subscribers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phone: phone.trim(),
            region: regionToSend,
            gu: null,
            apartment_id: defaultApt || null,
            consent: true,
            ad_consent: true,
          }),
        });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || "신청 실패");

        setMessage({
          type: "success",
          text: `알림 신청을 마쳤습니다. 미분양아파트에서 보내는 광고성 정보 수신에 ${consentDate(json.consent_at)} 동의하셨습니다.`,
        });
        setPhone("");
        setConsent(false);
        setAdConsent(false);
        // 단지 신청 전에 골라 둔 지역은 이 신청과 무관하다 — 다시 나온 지역 칸에 고른 것처럼 남기지 않는다
        if (defaultApt) setRegion("");
        trackEvent("subscriber_signup", { region: regionToSend, hasApt: !!defaultApt });
        onSuccess?.(defaultApt);
      } catch (err) {
        setMessage({ type: "error", text: (err as Error)?.message || "신청 중 오류가 발생했습니다" });
      } finally {
        setSubmitting(false);
      }
    },
    [phone, region, consent, adConsent, defaultApt, onSuccess]
  );

  return (
    <form
      onSubmit={handleSubmit}
      style={{ background: C.redLight, border: `1px solid ${C.redBorder}`, borderRadius: 10, padding: 16 }}
    >
      <div style={{ fontSize: F.md, fontWeight: 700, color: C.red, marginBottom: 6 }}>🔔 분양 시작 알림 받기</div>
      <div style={{ fontSize: F.xs, color: C.muted, marginBottom: 12, lineHeight: 1.5 }}>
        관심 지역이나 단지의 청약 접수가 시작되기 전에 문자로 알려드립니다. 일주일에 한 번, 한 통에 모아 보냅니다. 이
        문자는 광고성 정보라 (광고) 표시가 붙습니다.
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
        <label style={{ flex: 1, minWidth: 180 }}>
          <span style={{ display: "block", fontSize: F.xs, color: C.sub, marginBottom: 4 }}>
            휴대폰{" "}
            <span style={{ color: C.red }} aria-hidden="true">
              *
            </span>
          </span>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="010-1234-5678"
            aria-required="true"
            aria-invalid={phoneInvalid}
            disabled={submitting}
            style={{
              width: "100%",
              padding: "10px 12px",
              fontSize: F.base,
              border: `1px solid ${phoneInvalid ? C.red : C.border}`,
              borderRadius: 4,
              background: "white",
              minHeight: 44,
              boxSizing: "border-box",
            }}
          />
        </label>

        {!defaultApt && (
          <label style={{ flex: 1, minWidth: 180 }}>
            <span style={{ display: "block", fontSize: F.xs, color: C.sub, marginBottom: 4 }}>
              관심 지역{" "}
              <span style={{ color: C.red }} aria-hidden="true">
                *
              </span>
            </span>
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              aria-required="true"
              disabled={submitting}
              style={{
                width: "100%",
                padding: "10px 12px",
                fontSize: F.base,
                border: `1px solid ${C.border}`,
                borderRadius: 4,
                background: "white",
                minHeight: 44,
                boxSizing: "border-box",
              }}
            >
              <option value="">지역을 골라 주세요</option>
              {REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {defaultApt && (
        <p style={{ fontSize: F.xs, color: C.sub, margin: "0 0 12px", lineHeight: 1.5 }}>
          {defaultAptName ? `「${defaultAptName}」 알림만 받습니다.` : "고르신 단지의 알림만 받습니다."}
          {onClearApt && (
            <button
              type="button"
              onClick={onClearApt}
              disabled={submitting}
              style={{
                minHeight: 44,
                padding: "0 8px",
                border: "none",
                background: "none",
                color: C.sub,
                fontSize: F.xs,
                textDecoration: "underline",
                cursor: "pointer",
              }}
            >
              지역으로 받기
            </button>
          )}
        </p>
      )}

      {[
        { text: PRIVACY_CONSENT_TEXT, checked: consent, onChange: setConsent },
        { text: AD_CONSENT_TEXT, checked: adConsent, onChange: setAdConsent },
      ].map((box) => (
        <label
          key={box.text}
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: 6,
            fontSize: F.xs,
            color: C.sub,
            marginBottom: 12,
            cursor: "pointer",
            lineHeight: 1.5,
          }}
        >
          <input
            type="checkbox"
            checked={box.checked}
            onChange={(e) => box.onChange(e.target.checked)}
            disabled={submitting}
            aria-required="true"
            style={{ marginTop: 2, minWidth: 16, minHeight: 16 }}
          />
          <span>{box.text}</span>
        </label>
      ))}
      <p style={{ fontSize: F.xs, color: C.sub, margin: "0 0 12px", lineHeight: 1.5 }}>
        동의하지 않으셔도 됩니다. 다만 알림 문자는 받으실 수 없습니다.
      </p>

      <button
        type="submit"
        disabled={submitting}
        style={{
          padding: "12px 24px",
          fontSize: F.base,
          fontWeight: 700,
          background: submitting ? C.muted : C.red,
          color: "white",
          border: "none",
          borderRadius: 4,
          cursor: submitting ? "wait" : "pointer",
          minHeight: 44,
          width: "100%",
        }}
      >
        {submitting ? "신청 중..." : "🔔 알림 받기"}
      </button>

      {message && (
        <div
          role="status"
          aria-live="polite"
          style={{
            marginTop: 10,
            padding: 10,
            fontSize: F.sm,
            borderRadius: 4,
            background: message.type === "success" ? C.greenLight : C.redLight,
            color: message.type === "success" ? C.green : C.red,
            border: `1px solid ${message.type === "success" ? C.greenBorder : C.redBorder}`,
          }}
        >
          {message.text}
        </div>
      )}
    </form>
  );
});
