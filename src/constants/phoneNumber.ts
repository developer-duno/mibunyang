// 휴대폰 번호 꼴 — 가입 직후 번호 칸(화면)과 저장 창구(api/auth/kakao-consent.ts)가 같은 규칙을 쓴다.
export const PHONE_ERROR = "휴대폰 번호를 다시 확인해 주세요. 예: 010-0000-0000";

/**
 * 손으로 적은 휴대폰 번호를 카카오가 주는 꼴("+82 10-0000-0000")로 맞춘다. 휴대폰 번호가 아니면 null.
 * 하이픈·공백은 지우고, 휴대폰 자동 채우기가 넣는 +82 꼴도 받는다. 010 으로 시작하는 11자리만.
 */
export function toKakaoPhone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^(?:0|\+82)10(\d{4})(\d{4})$/.exec(raw.replace(/[\s-]/g, ""));
  return m && `+82 10-${m[1]}-${m[2]}`;
}
