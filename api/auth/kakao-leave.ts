import { kv } from "../_lib/redis.js";
import { verifyToken, verifyRefreshToken, isAdminEmail } from "../_lib/auth.js";
import { blacklistToken, isBlacklisted } from "../_lib/tokenBlacklist.js";
import { isUserAccessDenied } from "../_lib/userAccess.js";
import { withHandler } from "../_lib/handler.js";
import { resolveKakaoUser } from "../_lib/kakaoOAuth.js";

/**
 * 회원 탈퇴
 * POST /api/auth/kakao-leave  { code, redirect_uri, token, refreshToken? }
 * - token: 지금 로그인 토큰 / code: 방금 다시 받은 카카오 인가 코드(본인 확인 + 연결 해제에 쓸 접근 토큰)
 * 순서 고정: ① 카카오 연결 해제 → ② 회원 정보 삭제(같은 카카오번호의 옛 이메일 기록까지) → 토큰 무효 등록.
 *   ① 실패 = 아무것도 안 지운다. ② 실패 = 실패로 답하고, 다시 누르면 ①부터 다시 돌아 끝까지 간다
 *   (토큰 무효 등록이 맨 뒤인 이유 — 먼저 하면 다시 누를 때 401 로 막힌다).
 * 로그에 이메일·카카오번호·토큰을 찍지 않는다.
 */

type UserRecord = { kakaoId?: string; status?: string } | null;

const UNLINK_URL = "https://kapi.kakao.com/v1/user/unlink";
const UNLINK_TIMEOUT_MS = 10_000;
const KAKAO_NOT_LINKED = -101; // 앱과 연결돼 있지 않은 사용자 — 이미 끊긴 것이므로 성공으로 본다
const STATUS_SETS = ["users:pending", "users:approved", "users:rejected", "users:suspended"] as const;
const USER_SETS = [...STATUS_SETS, "users:consent_marketing"];
const SCAN_CHUNK = 100;

/**
 * 이 카카오번호의 회원 정보가 있는 이메일 전부. 카카오 이메일을 바꾼 회원은 로그인이 옛 기록을 옮기지 않아
 * `user:옛이메일` 이 남아 있다. 번호가 없거나 다른 기록은 남의 것으로 보고 고르지 않는다.
 * 막힌(정지·거절·대기) 기록과 관리자 이메일도 고르지 않는다 — 본인 이메일로는 못 하는 탈퇴를 다른 이메일로 돌아서 못 하게.
 * keepLink = 역참조가 그렇게 남긴 기록을 가리킨다. 막힌 기록이면 번호가 달라도 남긴다 — 로그인이 이것으로 찾아 막는다.
 */
async function findEmailsByKakaoId(
  kakaoId: string,
  linked: string | null,
): Promise<{ found: string[]; keepLink: boolean }> {
  const emails = (await kv.sunion(...STATUS_SETS)) as string[];
  const found: string[] = [];
  let keepLink = false;
  for (let i = 0; i < emails.length; i += SCAN_CHUNK) {
    const chunk = emails.slice(i, i + SCAN_CHUNK);
    const records = await kv.mget<UserRecord[]>(chunk.map((e) => `user:${e}`));
    chunk.forEach((e, j) => {
      const record = records[j];
      // 기록 없이 모음에만 있는 이메일은 역참조가 가리킬 때만 이 회원 것이다 (이메일을 바꾼 뒤 첫 로그인)
      const mine = record ? record.kakaoId != null && String(record.kakaoId) === kakaoId : e === linked;
      const blocked = record !== null && isUserAccessDenied(record);
      if (mine && !blocked && !isAdminEmail(e)) found.push(e);
      else if (e === linked && (mine || blocked)) keepLink = true;
    });
  }
  // 막힌 기록이 상태 모음에서 빠져 있으면 위에서 못 본다 — 역참조가 가리키는 것은 따로 읽는다
  if (linked && !emails.includes(linked)) {
    const record = (await kv.get(`user:${linked}`)) as UserRecord;
    if (record && isUserAccessDenied(record)) keepLink = true;
  }
  return { found, keepLink };
}

async function unlinkKakao(accessToken: string, kakaoId: string): Promise<boolean> {
  try {
    const res = await fetch(UNLINK_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(UNLINK_TIMEOUT_MS),
    });
    const data = (await res.json()) as { id?: unknown; code?: unknown };
    if (res.ok && String(data.id) === kakaoId) return true;
    if (data.code === KAKAO_NOT_LINKED) return true;
    console.error("[auth/kakao-leave] 연결 해제 실패:", res.status, data.code);
  } catch (err) {
    console.error("[auth/kakao-leave] 연결 해제 요청 실패:", err instanceof Error ? err.name : "unknown");
  }
  return false;
}

export default withHandler({ method: "POST", cors: {}, rateLimit: "kakao", handler: async (req, res) => {
  const { token, refreshToken } = (req.body ?? {}) as { token?: unknown; refreshToken?: unknown };
  if (!token || typeof token !== "string") {
    return res.status(400).json({ ok: false, error: "token이 필요합니다" });
  }

  // 1. 지금 로그인 토큰 — refresh token 도 서명은 같으므로 종류까지 본다
  const payload = verifyToken(token);
  if (!payload?.email || payload.type === "refresh") {
    return res.status(401).json({ ok: false, error: "로그인이 만료되었습니다. 다시 로그인한 뒤 탈퇴해 주세요." });
  }
  if (await isBlacklisted(token)) {
    return res.status(401).json({ ok: false, error: "로그아웃된 토큰입니다" });
  }
  const email = payload.email.toLowerCase().trim();
  if (payload.role === "admin" || isAdminEmail(email)) {
    return res.status(403).json({ ok: false, error: "관리자 계정은 탈퇴할 수 없습니다" });
  }

  try {
    // 기록 없음(null)은 막지 않는다 — 지난번에 지워졌는데 답만 못 받은 경우. 아래에서 이메일로 본인을 본다.
    const user = (await kv.get(`user:${email}`)) as UserRecord;
    if (user && isUserAccessDenied(user)) {
      return res.status(403).json({ ok: false, error: "접근 권한이 없습니다" });
    }

    // 2. 방금 확인한 카카오 계정이 이 회원인가
    const identity = await resolveKakaoUser(req.body, "auth/kakao-leave");
    if (!identity.ok) return res.status(identity.status).json({ ok: false, error: identity.error });
    const kakaoId = String(identity.userData.id);
    const account = identity.userData.kakao_account;
    const sameAccount = user
      ? user.kakaoId != null && String(user.kakaoId) === kakaoId
      : account?.is_email_valid === true &&
        account?.is_email_verified === true &&
        String(account?.email).toLowerCase().trim() === email;
    if (!sameAccount) {
      return res.status(403).json({ ok: false, error: "로그인한 계정과 다른 카카오 계정입니다" });
    }

    // 카카오를 다녀오는 사이 정지됐으면 멈춘다 — 여기서 지우면 정지 기록이 사라져 새 회원으로 들어올 수 있다
    const latest = (await kv.get(`user:${email}`)) as UserRecord;
    if (latest && isUserAccessDenied(latest)) {
      return res.status(403).json({ ok: false, error: "접근 권한이 없습니다" });
    }

    // 3. ① 카카오 연결 해제 — 실패하면 아무것도 지우지 않는다
    if (!(await unlinkKakao(identity.accessToken, kakaoId))) {
      return res.status(502).json({
        ok: false,
        error: "카카오 연결을 끊지 못해 탈퇴하지 못했습니다. 잠시 후 다시 시도해 주세요.",
      });
    }

    // 4. ② 회원 정보 삭제 — 한 묶음(MULTI)이라 겹친 동의 저장이 중간에 끼어들지 못한다
    const linked = (await kv.get(`kakao:${kakaoId}`)) as string | null;
    const { found, keepLink } = await findEmailsByKakaoId(kakaoId, linked);
    const emails = [...new Set([email, ...found])];
    const tx = kv.multi();
    tx.del(...emails.map((e) => `user:${e}`));
    // 남의 기록을 가리키는 낡은 역참조도 지운다 — 두면 다시 가입할 때 그 사람 이름으로 들어간다
    // 연결을 끊는 사이 본인이 정지돼 keepLink 가 된 경우도 지운다 — 본인 기록은 위에서 지워진다
    if (!keepLink || linked === email) tx.del(`kakao:${kakaoId}`);
    for (const set of USER_SETS) tx.srem(set, ...emails);
    await tx.exec();
  } catch (err) {
    console.error("[auth/kakao-leave] error:", err instanceof Error ? err.name : "unknown");
    return res.status(500).json({ ok: false, error: "탈퇴를 끝내지 못했습니다. 다시 한 번 시도해 주세요." });
  }

  // 5. 이 기기의 토큰 무효 등록 (다른 기기 토큰은 기록이 없어져 verify 가 막는다)
  await blacklistToken(token, payload);
  if (refreshToken && typeof refreshToken === "string") {
    const rtPayload = verifyRefreshToken(refreshToken);
    if (rtPayload) await blacklistToken(refreshToken, rtPayload);
  }

  return res.json({ ok: true });
}});
