import { isAdminEmail } from "./auth.js";

/** 가입 직후 번호 칸 스위치 — 정확히 "true" 일 때만 켜진다 (기본 꺼짐, 그집얼마 세션571) */
export const isPhoneRequired = (): boolean => process.env.KAKAO_PHONE_REQUIRED === "true";

/** 이 회원에게 번호를 물어야 하나 — 가입 때 남긴 표시가 있고 아직 번호가 없는 손님만 */
export function needsPhone(
  user: { needsPhone?: unknown; phoneNumber?: unknown } | null | undefined,
  email: string | undefined,
): boolean {
  return isPhoneRequired() && user?.needsPhone === true && !user.phoneNumber && !isAdminEmail(email);
}
