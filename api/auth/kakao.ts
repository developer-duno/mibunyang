import { kv } from "../_lib/redis.js";
import { createToken, createRefreshToken, isAdminEmail } from "../_lib/auth.js";
import { withHandler } from "../_lib/handler.js";
import { resolveKakaoUser } from "../_lib/kakaoOAuth.js";
import { isUserAccessDenied } from "../_lib/userAccess.js";
import { isPhoneRequired, needsPhone } from "../_lib/phoneRequired.js";

/**
 * 카카오 OAuth 콜백 — 인가 코드 교환 + KV 사용자 조회/생성 + JWT 발급
 * POST /api/auth/kakao  { code: string }
 */

type KakaoUser = {
  email: string;
  name: string;
  affiliation?: string;
  kakaoId?: string;
  role?: string;
  status?: string;
  profileImage?: string | null;
  phoneNumber?: string | null;       // 카카오 비즈앱 심사 완료 후 채워짐 (그 전까지 null)
  needsPhone?: boolean;              // 가입 때 카카오가 번호를 안 줬다 → 번호 칸을 띄운다 (KAKAO_PHONE_REQUIRED)
  phoneSource?: "manual";            // 손님이 번호 칸에 직접 적은 번호 (카카오가 준 번호에는 없다)
  consentMarketing?: boolean | null; // null=아직 선택 안 함, true=동의, false=거부
  consentMarketingAt?: string | null;
  createdAt?: string;
  [k: string]: unknown;
};

export default withHandler({ method: "POST", cors: {}, rateLimit: "kakao", handler: async (req, res) => {
  try {
    // 1~3. 인가 코드·주소 검증 → 토큰 교환 → 사용자 조회 (탈퇴와 공용)
    const identity = await resolveKakaoUser(req.body, "auth/kakao");
    if (!identity.ok) return res.status(identity.status).json({ ok: false, error: identity.error });
    const { userData } = identity;

    const kakaoId = String(userData.id);
    const kakaoEmail = userData.kakao_account?.email;
    const kakaoNickname = userData.kakao_account?.profile?.nickname || "사용자";
    const kakaoProfileImage = userData.kakao_account?.profile?.profile_image_url || null;
    // 전화번호: 카카오 비즈앱 심사 완료 후 채워짐. 심사 전엔 undefined → null로 저장.
    const kakaoPhone: string | null = userData.kakao_account?.phone_number ?? null;

    // 4. 이메일 필수 체크
    if (!kakaoEmail) {
      return res.status(400).json({
        ok: false,
        error: "카카오 계정에 이메일이 연결되어 있지 않습니다. 카카오 계정 설정에서 이메일을 연결해주세요.",
      });
    }

    // 4-1. 이메일 유효·인증 확인 (세션566) — 카카오 공식 문서: "유효 여부와 인증 여부를 항상 확인하고 사용".
    // 인증 안 된 이메일로 아래 B(기존 계정 연결)·7(관리자 판별)이 되면 남의 계정·관리자 권한에 붙는다.
    // 값이 없을 때도 거절한다(추측해서 믿지 않는다).
    if (userData.kakao_account?.is_email_valid !== true || userData.kakao_account?.is_email_verified !== true) {
      // 막힌 손님 수를 알 수 있게 남긴다 — 개인정보(이메일·id) 없이 두 값만(세션566 맹점 검사관)
      console.warn("[auth/kakao] 이메일 유효·인증 미확인으로 로그인 거절", {
        valid: userData.kakao_account?.is_email_valid === true,
        verified: userData.kakao_account?.is_email_verified === true,
      });
      return res.status(400).json({
        ok: false,
        error: "카카오 계정의 이메일 인증이 필요합니다. 카카오 계정 설정에서 이메일 인증 후 다시 시도해 주세요.",
      });
    }

    const emailNorm = kakaoEmail.toLowerCase().trim();

    // 5. KV 조회 — 3분기 처리
    const existingByKakao = (await kv.get(`kakao:${kakaoId}`)) as string | null;
    let user: KakaoUser | null = null;
    let isNew = false;
    let foundByEmail = false;
    // 찾은 기록에 다른 카카오번호가 있나 — 이메일을 이어받았을 뿐 이 사람 기록이 아니다
    const hasOtherKakaoId = (u: KakaoUser | null) => u?.kakaoId != null && String(u.kakaoId) !== kakaoId;
    let isOthersRecord = false;

    if (existingByKakao) {
      // A. kakaoId 기존: 이전에 카카오 로그인한 적 있음
      user = (await kv.get(`user:${existingByKakao}`)) as KakaoUser | null;
      if (!user) {
        // 역참조는 있는데 user 키가 사라진 경우 (비정상) → 신규 생성으로 폴백
        isNew = true;
      }
      isOthersRecord = hasOtherKakaoId(user);
    }

    if (!isNew && !user) {
      // B. kakaoId 신규 → email로 기존 사용자 검색
      user = (await kv.get(`user:${emailNorm}`)) as KakaoUser | null;
      if (user) {
        foundByEmail = true;
        isOthersRecord = hasOtherKakaoId(user);
        // 기존 사용자에 kakaoId 연동 (저장은 아래 6·막히지 않은 갈래에서)
        user.kakaoId = kakaoId;
        if (kakaoProfileImage) user.profileImage = kakaoProfileImage;
        // 레거시 사용자(consentMarketing 필드 없음) DB 일관성 — 이미 set 중이라 추가 write 0 (세션 427)
        if (user.consentMarketing !== true && user.consentMarketing !== false) user.consentMarketing = null;
      } else {
        isNew = true;
      }
    }

    // 6. status 체크 — 모음·전화번호·역참조 값을 쓰기 전에 끝낸다. 역참조를 새 이메일로 바꾼 뒤에 막으면
    //    카카오 이메일을 바꾼 정지 회원이 다음 로그인에서 새 회원으로 들어온다 (그집얼마 세션571)
    if (user && isUserAccessDenied(user)) {
      // 막힌 기록을 가리키는 역참조는 만료를 없앤다 — 90일 뒤 사라지면 같은 길로 들어온다. 실패해도 답은 403.
      // 이메일로 찾았으면 번호 연동이 먼저다 — 역참조만 적으면 승인된 뒤에도 기록에 번호가 없어 탈퇴를 못 한다
      // 남의 기록이면 손대지 않고, 역참조만 지금 이메일로(90일) — 그래야 제 이메일로 돌아온 다음 로그인이 제 기록을 찾는다
      try {
        if (isOthersRecord) {
          if (existingByKakao !== emailNorm) await kv.set(`kakao:${kakaoId}`, emailNorm, { ex: 90 * 24 * 60 * 60 });
        } else if (!foundByEmail) await kv.persist(`kakao:${kakaoId}`);
        else if (await kv.set(`user:${emailNorm}`, user, { xx: true })) await kv.set(`kakao:${kakaoId}`, emailNorm);
      } catch (err) {
        console.error("[auth/kakao] 막힌 회원 역참조 저장 실패:", err instanceof Error ? err.name : "unknown");
      }
    }
    if (user?.status === "rejected" || user?.status === "suspended") {
      return res.status(403).json({ ok: false, error: "접근 권한이 없습니다" });
    }
    // pending = 구 전문가 가입 잔존 미승인 계정 — 가입 폐지 후에도 차단 보존 (세션 405)
    if (user?.status === "pending") {
      return res.status(403).json({ ok: false, error: "관리자 승인 대기중입니다", statusCode: "PENDING" });
    }

    if (foundByEmail) await kv.set(`user:${emailNorm}`, user, { xx: true }); // 그사이 탈퇴한 기록을 되살리지 않는다

    // 기존 회원의 기록을 실제로 읽은 자리 — 카카오 이메일을 바꾼 회원은 옛 이메일 아래에 있다
    const recordKey = `user:${existingByKakao || emailNorm}`;
    let copiedToNewEmail = false;

    if (isNew) {
      // C. 완전 신규 카카오 사용자
      user = {
        email: emailNorm,
        name: kakaoNickname,
        affiliation: "",
        kakaoId,
        role: "user",
        status: "approved",
        profileImage: kakaoProfileImage,
        phoneNumber: kakaoPhone,       // 비즈앱 심사 전 null, 심사 후 자동 채워짐
        consentMarketing: null,        // 신규: 아직 선택 안 함 → 프론트에서 팝업 표시
        consentMarketingAt: null,
        createdAt: new Date().toISOString(),
        ...(isPhoneRequired() && !kakaoPhone && { needsPhone: true }),
      };
      await kv.set(`user:${emailNorm}`, user);
    } else if (user && kakaoPhone && (!user.phoneNumber || user.phoneSource === "manual")) {
      // 기존 사용자 전화번호 업데이트 (비즈앱 심사 후 새로 받아온 경우) — 손으로 적은 번호보다 카카오 번호가 이긴다
      user.phoneNumber = kakaoPhone;
      delete user.phoneSource;
      delete user.needsPhone;
      if (recordKey === `user:${emailNorm}`) {
        await kv.set(recordKey, user, { xx: true }); // 그사이 탈퇴한 기록을 되살리지 않는다
      } else {
        await kv.set(`user:${emailNorm}`, user); // 이메일을 바꾼 회원 — 새 이메일 기록이 아직 없다
        copiedToNewEmail = true;
      }
    }

    // status set 동기화 — admin 통계/목록의 진실의 원천 (idempotent: 이미 있으면 no-op)
    // signup.ts / review.ts 와 동일 패턴. 누락 시 admin 대시보드에서 카카오 가입자 카운트 0
    await kv.sadd(`users:${user!.status || "approved"}`, emailNorm);

    // 역참조 키 저장 (TTL 90일)
    await kv.set(`kakao:${kakaoId}`, emailNorm, { ex: 90 * 24 * 60 * 60 });

    // 기존 회원의 기록이 그사이 탈퇴로 지워졌으면 방금 쓴 것을 되돌리고 로그인시키지 않는다
    if (!isNew && (await kv.get(recordKey)) === null) {
      await kv.srem(`users:${user!.status || "approved"}`, emailNorm);
      if (copiedToNewEmail) await kv.del(`user:${emailNorm}`);
      if ((await kv.get(`kakao:${kakaoId}`)) === emailNorm) await kv.del(`kakao:${kakaoId}`);
      return res.status(403).json({ ok: false, error: "접근 권한이 없습니다" });
    }

    // 7. 관리자 판별 — ADMIN_EMAIL 파생 단일 출처 (세션 405, api/_lib/auth.ts 공유)
    const isAdmin = isAdminEmail(emailNorm);

    // 8. JWT 발급 — 비admin 은 전부 "user" (레거시 record 의 role "expert" 정규화, 세션 405)
    const role = isAdmin ? "admin" : "user";
    const token = createToken(
      { email: emailNorm, name: user!.name, ...(role !== "user" && { role }) },
      isAdmin ? { ttl: 3600000 } : undefined,
    );

    const refreshToken = createRefreshToken(emailNorm);
    res.json({
      ok: true,
      token,
      refreshToken,
      user: { email: emailNorm, name: user!.name, affiliation: user!.affiliation || "", ...(needsPhone(user, emailNorm) && { needsPhone: true }) },
      ...(role !== "user" && { role }),
      isNew,                                         // 프론트에서 신규 여부 판별 (마케팅 동의 팝업)
      // 동의 미선택 = boolean 이 아닌 모든 값. 신규(null) + 레거시 사용자(필드 자체 없음 → undefined)
      // 둘 다 포착해야 함. `=== null` 은 undefined 를 놓쳐 본 커밋 이전 가입자에게 모달이 영영 안 뜸. (세션 427 적대검증)
      needsMarketingConsent: user!.consentMarketing !== true && user!.consentMarketing !== false,
      // 현재 마케팅 동의 상태 — 정보 탭 토글 UI 가 켜짐/꺼짐 표시에 사용 (D3, 세션 443).
      // true=동의 / false=거부 / null=미선택(needsMarketingConsent 로도 포착).
      consentMarketing: user!.consentMarketing ?? null,
    });
  } catch (err) {
    console.error("[auth/kakao] error:", err instanceof Error ? err.message : String(err));
    res.status(500).json({ ok: false, error: "서버 오류가 발생했습니다" });
  }
}});
