/**
 * 카카오 OAuth 공용 — 인가 코드·redirect_uri 검증 + 토큰 교환 + 사용자 조회.
 * 로그인(auth/kakao)과 회원 탈퇴(auth/kakao-leave)가 같은 검증을 쓴다.
 */

// redirect_uri 화이트리스트 검증 (다중 도메인 대응)
const ALLOWED_ORIGINS = new Set([
  "https://www.xn--hg3bi2ac4o1ig57cnoa.com",
  "https://xn--hg3bi2ac4o1ig57cnoa.com",
  "https://mibunyang.vercel.app",
  "http://localhost:5173",
]);
const CALLBACK_PATH = "/oauth/kakao/callback";

function getAllowedOrigins() {
  const origins = new Set(ALLOWED_ORIGINS);
  for (const origin of (process.env.KAKAO_ALLOWED_ORIGINS || "").split(",")) {
    const trimmed = origin.trim();
    if (trimmed) origins.add(trimmed);
  }
  return origins;
}

export type KakaoIdentity =
  | { ok: true; accessToken: string; userData: any } // 카카오 응답은 외부 JSON — 필드는 쓰는 쪽이 확인
  | { ok: false; status: 400 | 401 | 500; error: string };

const fail = (status: 400 | 401 | 500, error: string): KakaoIdentity => ({ ok: false, status, error });

/** 요청 본문의 { code, redirect_uri } → 카카오 사용자. 네트워크 예외는 그대로 던진다(호출처 catch). */
export async function resolveKakaoUser(body: unknown, logTag: string): Promise<KakaoIdentity> {
  const { code, redirect_uri } = (body ?? {}) as { code?: unknown; redirect_uri?: unknown };

  // 1. code + redirect_uri 검증
  if (!code || typeof code !== "string" || code.length < 10 || code.length > 200) {
    return fail(400, "유효하지 않은 인가 코드입니다");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(code)) {
    return fail(400, "유효하지 않은 인가 코드입니다");
  }
  if (!redirect_uri || typeof redirect_uri !== "string") {
    return fail(400, "redirect_uri가 필요합니다");
  }
  try {
    const origin = new URL(redirect_uri).origin;
    if (!getAllowedOrigins().has(origin) || !redirect_uri.endsWith(CALLBACK_PATH)) {
      return fail(400, "허용되지 않은 redirect_uri입니다");
    }
  } catch {
    return fail(400, "잘못된 redirect_uri 형식입니다");
  }

  const restApiKey = process.env.KAKAO_REST_API_KEY;
  if (!restApiKey) {
    console.error(`[${logTag}] KAKAO_REST_API_KEY 미설정`);
    return fail(500, "서버 설정 오류입니다");
  }

  // 2. 카카오 토큰 교환
  const tokenParams = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: restApiKey,
    redirect_uri,
    code,
  });
  if (process.env.KAKAO_CLIENT_SECRET) {
    tokenParams.append("client_secret", process.env.KAKAO_CLIENT_SECRET);
  }

  const tokenRes = await fetch("https://kauth.kakao.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenParams.toString(),
  });
  const tokenData = await tokenRes.json();

  if (!tokenRes.ok || !tokenData.access_token) {
    console.error(`[${logTag}] 토큰 교환 실패:`, tokenData.error_description || tokenData.error);
    return fail(401, "카카오 인증에 실패했습니다");
  }

  // 3. 사용자 정보 조회
  const userRes = await fetch("https://kapi.kakao.com/v2/user/me", {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  const userData = await userRes.json();

  if (!userRes.ok) {
    console.error(`[${logTag}] 사용자 정보 조회 실패:`, userData.msg || userData.code);
    return fail(401, "카카오 사용자 정보를 가져올 수 없습니다");
  }

  return { ok: true, accessToken: tokenData.access_token, userData };
}
