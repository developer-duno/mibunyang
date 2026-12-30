// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

beforeEach(() => {
  process.env.AUTH_SECRET = "test-secret-key-for-auth";
  process.env.KAKAO_REST_API_KEY = "test-kakao-key";
  vi.clearAllMocks();
});

afterEach(() => {
  delete (global as any).fetch;
  delete process.env.KAKAO_CLIENT_SECRET;
  delete process.env.KAKAO_ALLOWED_ORIGINS;
});

vi.mock("../_lib/rateLimit.js", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ limited: false }),
}));

const mockKv = {
  get: vi.fn(),
  set: vi.fn().mockResolvedValue("OK"),
  sadd: vi.fn().mockResolvedValue(1),
};
vi.mock("../_lib/redis.js", () => ({ kv: mockKv }));

const { default: handler } = await import("./kakao.js");

function makeRes() {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
  } as any;
}

// 카카오가 이메일과 함께 주는 유효·인증 여부(세션566 부터 둘 다 true 여야 로그인된다).
const VERIFIED = { is_email_valid: true, is_email_verified: true };

function mockKakaoFetch({ tokenOk = true, userOk = true, userPayload = {} } = {}) {
  global.fetch = vi.fn()
    .mockResolvedValueOnce({
      ok: tokenOk,
      json: async () => tokenOk
        ? { access_token: "kakao-access-token" }
        : { error: "invalid_grant", error_description: "denied" },
    })
    .mockResolvedValueOnce({
      ok: userOk,
      json: async () => userOk
        ? { id: 12345, kakao_account: { email: "kakao@test.com", ...VERIFIED, profile: { nickname: "Tester" } }, ...userPayload }
        : { msg: "user lookup failed", code: -401 },
    }) as any;
}

const VALID_BODY = { code: "AAAAAAAAAAAA", redirect_uri: "http://localhost:5173/oauth/kakao/callback" };

describe("auth/kakao handler", () => {
  it("rejects non-POST methods", async () => {
    const res = makeRes();
    await handler({ method: "GET", body: {}, headers: {} }, res);
    expect(res.status).toHaveBeenCalledWith(405);
  });

  it("rejects missing code", async () => {
    const res = makeRes();
    await handler({ method: "POST", body: { redirect_uri: VALID_BODY.redirect_uri }, headers: {} }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("rejects redirect_uri origins outside the allowlist", async () => {
    const res = makeRes();
    await handler({
      method: "POST",
      body: { code: VALID_BODY.code, redirect_uri: "https://evil.com/oauth/kakao/callback" },
      headers: {},
    }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  // mibunyang.vercel.app 은 남의 사이트다 — 그 주소로 돌아가는 로그인은 받지 않는다(그집얼마 세션584)
  it("남의 사이트 mibunyang.vercel.app 은 400, 우리 두 주소는 통과한다", async () => {
    const statusFor = async (origin: string) => {
      const res = makeRes();
      await handler({
        method: "POST",
        body: { code: VALID_BODY.code, redirect_uri: `${origin}/oauth/kakao/callback` },
        headers: {},
      }, res);
      return res.status.mock.calls[0]?.[0];
    };
    expect(await statusFor("https://mibunyang.vercel.app")).toBe(400);
    expect(await statusFor("https://xn--hg3bi2ac4o1ig57cnoa.com")).not.toBe(400);
    expect(await statusFor("https://www.xn--hg3bi2ac4o1ig57cnoa.com")).not.toBe(400);
  });

  it("allows redirect_uri origins configured by KAKAO_ALLOWED_ORIGINS", async () => {
    process.env.KAKAO_ALLOWED_ORIGINS = "https://preview.example.com, https://staging.example.com";
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce(null);
    mockKv.get.mockResolvedValueOnce(null);
    const res = makeRes();

    await handler({
      method: "POST",
      body: { code: VALID_BODY.code, redirect_uri: "https://staging.example.com/oauth/kakao/callback" },
      headers: {},
    }, res);

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });

  it("rejects configured origins when the callback path is different", async () => {
    process.env.KAKAO_ALLOWED_ORIGINS = "https://staging.example.com";
    global.fetch = vi.fn() as any;
    const res = makeRes();

    await handler({
      method: "POST",
      body: { code: VALID_BODY.code, redirect_uri: "https://staging.example.com/oauth/kakao/other" },
      headers: {},
    }, res);

    expect(global.fetch).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("returns 401 when Kakao token exchange fails", async () => {
    mockKakaoFetch({ tokenOk: false });
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("returns 500 before token exchange when KAKAO_REST_API_KEY is missing", async () => {
    delete process.env.KAKAO_REST_API_KEY;
    global.fetch = vi.fn() as any;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = makeRes();

    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);

    expect(global.fetch).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(500);
    consoleError.mockRestore();
  });

  it("includes optional KAKAO_CLIENT_SECRET in the token exchange body", async () => {
    process.env.KAKAO_CLIENT_SECRET = "test-client-secret";
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce(null);
    mockKv.get.mockResolvedValueOnce(null);
    const res = makeRes();

    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);

    const tokenRequestBody = (global.fetch as any).mock.calls[0][1].body;
    expect(tokenRequestBody).toContain("client_id=test-kakao-key");
    expect(tokenRequestBody).toContain("client_secret=test-client-secret");
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });

  it("creates a new Kakao user when neither kakao id nor email exists", async () => {
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce(null);
    mockKv.get.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(mockKv.set).toHaveBeenCalledWith("user:kakao@test.com", expect.objectContaining({
      kakaoId: "12345",
      status: "approved",
      consentMarketing: null,  // 세션 427: 신규는 미선택 → 동의 모달 신호
      phoneNumber: null,       // 세션 427: 비즈앱 심사 전 null
    }));
    // 회귀 가드: admin 통계의 진실의 원천인 users:{status} set 동기화 누락 방지
    expect(mockKv.sadd).toHaveBeenCalledWith("users:approved", "kakao@test.com");
  });

  it("신규 가입 시 needsMarketingConsent=true + isNew=true 응답 (세션 427)", async () => {
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce(null);
    mockKv.get.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      ok: true,
      isNew: true,
      needsMarketingConsent: true,
    }));
  });

  it("카카오 phone_number 응답 시 신규 사용자에 phoneNumber 저장 (비즈앱 심사 후, 세션 427)", async () => {
    mockKakaoFetch({ userPayload: { kakao_account: { email: "kakao@test.com", ...VERIFIED, profile: { nickname: "Tester" }, phone_number: "+82 10-1234-5678" } } });
    mockKv.get.mockResolvedValueOnce(null);
    mockKv.get.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(mockKv.set).toHaveBeenCalledWith("user:kakao@test.com", expect.objectContaining({
      phoneNumber: "+82 10-1234-5678",
    }));
  });

  it("기존 사용자 phoneNumber 없을 때 카카오 phone 새로 받으면 채움 (심사 후 재로그인, 세션 427)", async () => {
    mockKakaoFetch({ userPayload: { kakao_account: { email: "kakao@test.com", ...VERIFIED, profile: { nickname: "Tester" }, phone_number: "+82 10-9999-8888" } } });
    mockKv.get.mockResolvedValueOnce("kakao@test.com");
    mockKv.get.mockResolvedValueOnce({
      email: "kakao@test.com", name: "Tester", kakaoId: "12345", status: "approved",
      consentMarketing: true, phoneNumber: null,
    });
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(mockKv.set).toHaveBeenCalledWith("user:kakao@test.com", expect.objectContaining({
      phoneNumber: "+82 10-9999-8888",
    }), { xx: true });
    // 이미 동의 선택한 기존 사용자는 동의 모달 미표시
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ needsMarketingConsent: false }));
  });

  it("reuses an existing Kakao-linked user", async () => {
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce("kakao@test.com");
    mockKv.get.mockResolvedValueOnce({
      email: "kakao@test.com",
      name: "Tester",
      kakaoId: "12345",
      status: "approved",
    });
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
  });

  // 적대검증 회귀 가드: 레거시 사용자(consentMarketing 필드 없음) 도 동의 모달 표시 (세션 427)
  // `=== null` 이었다면 undefined 라 false 가 나와 모달이 영영 안 뜨는 버그
  it("레거시 사용자(consentMarketing 없음) 재로그인 시 needsMarketingConsent=true", async () => {
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce("kakao@test.com");
    mockKv.get.mockResolvedValueOnce({
      email: "kakao@test.com", name: "Tester", kakaoId: "12345", status: "approved",
      // consentMarketing 필드 없음 (본 커밋 이전 가입자)
    });
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ needsMarketingConsent: true }));
  });

  // 이미 동의/거부 선택한 사용자는 모달 미표시 (consentMarketing=false 도 "선택함")
  it("동의 거부(consentMarketing=false) 사용자 재로그인 시 needsMarketingConsent=false", async () => {
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce("kakao@test.com");
    mockKv.get.mockResolvedValueOnce({
      email: "kakao@test.com", name: "Tester", kakaoId: "12345", status: "approved",
      consentMarketing: false,
    });
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ needsMarketingConsent: false }));
  });

  it("links an existing email user to Kakao id", async () => {
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce(null);
    mockKv.get.mockResolvedValueOnce({
      email: "kakao@test.com",
      name: "Existing",
      status: "approved",
    });
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(mockKv.set).toHaveBeenCalledWith("user:kakao@test.com", expect.objectContaining({
      kakaoId: "12345",
    }), { xx: true });
  });

  it("stores kakao id lookup with a 90 day TTL", async () => {
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce(null);
    mockKv.get.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(mockKv.set).toHaveBeenCalledWith(
      "kakao:12345",
      "kakao@test.com",
      expect.objectContaining({ ex: 90 * 24 * 60 * 60 }),
    );
  });

  it("rejects rejected users", async () => {
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce("kakao@test.com");
    mockKv.get.mockResolvedValueOnce({
      email: "kakao@test.com",
      name: "Rejected",
      status: "rejected",
    });
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  // 회귀 가드: ADMIN_EMAIL 카카오 로그인 시 role:"admin" 응답 (세션 427 적대검증)
  it("ADMIN_EMAIL 카카오 로그인 시 role:admin 을 반환한다", async () => {
    process.env.ADMIN_EMAIL = "kakao@test.com";
    mockKakaoFetch();
    mockKv.get.mockResolvedValueOnce(null);
    mockKv.get.mockResolvedValueOnce(null);
    const res = makeRes();
    await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true, role: "admin" }));
    delete process.env.ADMIN_EMAIL;
  });

  // 세션566 — 카카오 공식 문서 "이메일은 유효·인증 여부를 항상 확인하고 사용".
  // 인증 안 된 이메일이 관리자 판별·기존 계정 연결에 쓰이면 남의 계정(관리자 포함)에 붙는다.
  describe("인증 안 된 카카오 이메일은 받지 않는다", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["인증 안 됨(is_email_verified=false)", { is_email_valid: true, is_email_verified: false }],
      ["유효하지 않음(다른 계정에 쓰여 만료, is_email_valid=false)", { is_email_valid: false, is_email_verified: true }],
      ["두 값이 아예 없음(추측해서 믿지 않는다)", {}],
    ];
    for (const [label, flags] of cases) {
      it(`${label} → 400 · 계정 생성·연결·토큰 발급 없음 (관리자 이메일이어도)`, async () => {
        process.env.ADMIN_EMAIL = "kakao@test.com";
        mockKakaoFetch({ userPayload: { kakao_account: { email: "kakao@test.com", ...flags, profile: { nickname: "Tester" } } } });
        const res = makeRes();
        await handler({ method: "POST", body: VALID_BODY, headers: {} }, res);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: expect.stringContaining("이메일 인증") }));
        expect(mockKv.get).not.toHaveBeenCalled();
        expect(mockKv.set).not.toHaveBeenCalled();
        delete process.env.ADMIN_EMAIL;
      });
    }
  });
});
