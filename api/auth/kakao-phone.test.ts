// @vitest-environment node
/**
 * 가입 직후 번호 칸 — 서버 쪽 (그집얼마 세션571)
 * 로그인(kakao)·자동 확인과 재발급(verify)·동의 저장(kakao-consent)의 진짜 처리기를 같은 가짜 저장소에 물린다.
 * 스위치 KAKAO_PHONE_REQUIRED 가 정확히 "true" 일 때만 동작하고, 꺼져 있으면 응답·저장이 지금과 같아야 한다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const store = new Map<string, any>();
const clone = (v: any) => (v == null ? null : structuredClone(v));
let beforeSet: null | (() => void) = null; // 저장 직전에 한 번 끼어든다 (겹친 탈퇴 재현)
const kv = {
  get: vi.fn(async (key: string) => clone(store.get(key))),
  set: vi.fn(async (key: string, value: any, opts?: { xx?: boolean }) => {
    beforeSet?.();
    beforeSet = null;
    if (opts?.xx && !store.has(key)) return null;
    store.set(key, clone(value));
    return "OK";
  }),
  del: vi.fn(async (key: string) => store.delete(key)),
  persist: vi.fn(async () => 1),
  sadd: vi.fn(async (key: string, member: string) => {
    if (!store.has(key)) store.set(key, new Set());
    store.get(key).add(member);
  }),
  srem: vi.fn(async (key: string, member: string) => void store.get(key)?.delete(member)),
};
vi.mock("../_lib/redis.js", () => ({ kv }));
vi.mock("../_lib/rateLimit.js", () => ({ checkRateLimit: vi.fn().mockResolvedValue({ limited: false }) }));

const { default: login } = await import("./kakao.js");
const { default: consent } = await import("./kakao-consent.js");
const { default: verify } = await import("./verify.js");
const { createToken } = await import("../_lib/auth.js");
const { blacklistToken } = await import("../_lib/tokenBlacklist.js");

const EMAIL = "user@test.com";
const KAKAO_PHONE = "+82 10-0999-0000";
const CODE = { code: "AAAAAAAAAAAA", redirect_uri: "http://localhost:5173/oauth/kakao/callback" };
let kakaoUser: any;
const json = (body: any) => ({ ok: true, status: 200, json: async () => body });

async function call(handler: any, body: any): Promise<{ status: number; body: any }> {
  const out = { status: 200, body: undefined as any };
  const res: any = {
    setHeader: () => {},
    status: (s: number) => ((out.status = s), res),
    json: (b: any) => ((out.body = b), res),
  };
  await handler({ method: "POST", headers: {}, body }, res);
  return out;
}
const record = (email = EMAIL) => store.get(`user:${email}`);
const snapshot = () => structuredClone([...store.entries()].filter(([k]) => !k.startsWith("bl:")));
/** 카카오가 주는 번호를 바꾼다 (null = 번호 없음) */
const setKakaoPhone = (phone: string | null) => {
  if (phone) kakaoUser.kakao_account.phone_number = phone;
  else delete kakaoUser.kakao_account.phone_number;
};
/** 이 기능 전부터 있던 회원 — 번호도 표시도 없다 */
const putOldMember = (extra = {}) => {
  store.set(`kakao:${kakaoUser.id}`, EMAIL);
  store.set(`user:${EMAIL}`, {
    email: EMAIL,
    name: "Old",
    kakaoId: String(kakaoUser.id),
    role: "user",
    status: "approved",
    phoneNumber: null,
    consentMarketing: false,
    ...extra,
  });
};

beforeEach(() => {
  process.env.AUTH_SECRET = "test-secret-key-for-auth";
  process.env.KAKAO_REST_API_KEY = "test-kakao-key";
  process.env.KAKAO_PHONE_REQUIRED = "true";
  delete process.env.ADMIN_EMAIL;
  store.clear();
  beforeSet = null;
  vi.clearAllMocks();
  kakaoUser = {
    id: 987654321,
    kakao_account: { email: EMAIL, is_email_valid: true, is_email_verified: true, profile: { nickname: "Tester" } },
  };
  for (const m of ["log", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/oauth/token")) return json({ access_token: "kakao-access-token" });
      if (url.endsWith("/v2/user/me")) return json(kakaoUser);
      throw new Error(`모르는 주소 ${url}`);
    })
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.ADMIN_EMAIL;
  delete process.env.KAKAO_PHONE_REQUIRED;
});

/** 로그인 응답·자동 확인·재발급 셋에 실린 「번호 필요」 */
async function asked() {
  const r = await call(login, CODE);
  expect(r.body.ok).toBe(true);
  const v = await call(verify, { token: r.body.token });
  const f = await call(verify, { action: "refresh", refreshToken: r.body.refreshToken });
  return { login: r.body, answers: [r.body.user, v.body.user, f.body.user].map((u) => u.needsPhone) };
}
const YES = [true, true, true];
const NO = [undefined, undefined, undefined];

describe("번호 칸 켜짐 — 누구에게 묻나", () => {
  it("새 가입인데 카카오가 번호를 안 줬으면 기록에 표시가 남고 세 응답 모두 묻는다", async () => {
    const a = await asked();
    expect(a.login.isNew).toBe(true);
    expect(record()).toMatchObject({ needsPhone: true, phoneNumber: null });
    expect(a.answers).toEqual(YES);
  });

  it("창을 닫고 다시 로그인해도 계속 묻는다 (마케팅 선택을 이미 했어도)", async () => {
    const first = await call(login, CODE);
    await call(consent, { token: first.body.token, consent: true });
    const a = await asked();
    expect(a.login).toMatchObject({ isNew: false, needsMarketingConsent: false });
    expect(a.answers).toEqual(YES);
  });

  it("새 가입이고 카카오가 번호를 줬으면 표시도 물음도 없다", async () => {
    setKakaoPhone(KAKAO_PHONE);
    const a = await asked();
    expect(record().phoneNumber).toBe(KAKAO_PHONE);
    expect(record()).not.toHaveProperty("needsPhone");
    expect(a.answers).toEqual(NO);
  });

  it.each([
    ["카카오번호로 찾은 회원", true],
    ["이메일로 찾은 회원", false],
  ])("이미 있던 회원은 번호가 없어도 묻지 않는다 — %s", async (_name, linked) => {
    putOldMember();
    if (!linked) {
      store.delete(`kakao:${kakaoUser.id}`);
      delete record().kakaoId;
    }
    const a = await asked();
    expect(a.login.isNew).toBe(false);
    expect(record()).not.toHaveProperty("needsPhone");
    expect(a.answers).toEqual(NO);
  });

  it("관리자에게는 묻지 않는다", async () => {
    process.env.ADMIN_EMAIL = EMAIL;
    expect((await asked()).answers).toEqual(NO);
  });
});

describe("번호 칸 켜짐 — 저장", () => {
  const signUp = async () => (await call(login, CODE)).body.token as string;

  it.each(["010-0000-0000", "01000000000", " 010 0000 0000 ", "+82 10-0000-0000", "+821000000000"])(
    "「%s」 는 카카오가 주는 꼴로 맞춰 저장하고 손 표시를 남기며 더 묻지 않는다",
    async (phone) => {
      const token = await signUp();
      const r = await call(consent, { token, consent: true, phone });
      expect(r).toEqual({ status: 200, body: { ok: true } });
      expect(record()).toMatchObject({
        phoneNumber: "+82 10-0000-0000",
        phoneSource: "manual",
        consentMarketing: true,
      });
      expect(record()).not.toHaveProperty("needsPhone");
      expect([...store.get("users:consent_marketing")]).toEqual([EMAIL]);
      expect((await asked()).answers).toEqual(NO);
      expect(record().phoneSource).toBe("manual"); // 카카오가 번호를 안 주면 손 번호 그대로
    }
  );

  it.each(["", "010-0000-000", "010-0000-00000", "02-000-0000", "011-000-0000", "011-0000-0000", "010-0000-000a", "0100000.0000", 1000000000, null])(
    "틀린 번호 「%s」 는 400 이고 아무것도 쓰지 않는다",
    async (phone) => {
      const token = await signUp();
      const before = snapshot();
      const r = await call(consent, { token, consent: true, phone });
      expect(r.status).toBe(400);
      expect(r.body).toEqual({ ok: false, error: "휴대폰 번호를 다시 확인해 주세요. 예: 010-0000-0000" });
      expect(snapshot()).toEqual(before);
    }
  );

  it.each([
    ["카카오가 준 번호가 있는 회원", { phoneNumber: KAKAO_PHONE }],
    ["표시가 남았지만 번호가 있는 회원", { phoneNumber: KAKAO_PHONE, needsPhone: true }],
    ["묻지 않은 옛 회원", { phoneNumber: null }],
  ])("번호를 보내도 쓰지 않는다 — %s (마케팅 선택은 저장)", async (_name, extra) => {
    putOldMember(extra);
    const token = createToken({ email: EMAIL, name: "Old" });
    const r = await call(consent, { token, consent: true, phone: "010-0000-0000" });
    expect(r.body).toEqual({ ok: true });
    expect(record().phoneNumber).toBe(extra.phoneNumber);
    expect(record()).not.toHaveProperty("phoneSource");
    expect(record().consentMarketing).toBe(true);
  });

  it("토큰 주인의 기록만 바뀐다 — 남의 이메일을 같이 보내도 소용없다", async () => {
    await signUp();
    store.set("user:other@test.com", { email: "other@test.com", status: "approved", needsPhone: true });
    const token = createToken({ email: "other@test.com", name: "Other" });
    await call(consent, { token, consent: false, phone: "010-0000-0000", email: EMAIL });
    expect(record("other@test.com").phoneNumber).toBe("+82 10-0000-0000");
    expect(record()).toMatchObject({ phoneNumber: null, needsPhone: true });
  });

  it("가짜 토큰·로그아웃한 토큰은 401 이고 아무것도 쓰지 않는다", async () => {
    const token = await signUp();
    await blacklistToken(token, { email: EMAIL, exp: Date.now() + 3600000 } as any);
    const before = snapshot();
    for (const t of ["garbage.token.here", token]) {
      expect((await call(consent, { token: t, consent: true, phone: "010-0000-0000" })).status).toBe(401);
    }
    expect(snapshot()).toEqual(before);
  });

  it("가입한 뒤 막힌 회원의 번호는 403 이고 아무것도 쓰지 않는다", async () => {
    const token = await signUp();
    record().status = "suspended";
    const before = snapshot();
    expect((await call(consent, { token, consent: true, phone: "010-0000-0000" })).status).toBe(403);
    expect(snapshot()).toEqual(before);
  });

  it("저장하는 사이 탈퇴한 회원을 번호와 함께 되살리지 않는다", async () => {
    const token = await signUp();
    beforeSet = () => void store.delete(`user:${EMAIL}`);
    expect((await call(consent, { token, consent: true, phone: "010-0000-0000" })).status).toBe(404);
    expect(record()).toBeUndefined();
  });

  it("옛 화면처럼 번호 없이 마케팅만 보내면 저장하되 표시는 남는다", async () => {
    const token = await signUp();
    expect((await call(consent, { token, consent: false })).body).toEqual({ ok: true });
    expect(record()).toMatchObject({ consentMarketing: false, needsPhone: true, phoneNumber: null });
  });
});

describe("나중에 카카오가 번호를 주면 그 번호가 이긴다", () => {
  it.each([
    ["손으로 적은 회원", { phoneNumber: "+82 10-0000-0000", phoneSource: "manual" }],
    ["아직 안 적은 회원", { needsPhone: true }],
  ])("%s", async (_name, extra) => {
    putOldMember(extra);
    setKakaoPhone(KAKAO_PHONE);
    expect((await asked()).answers).toEqual(NO);
    expect(record().phoneNumber).toBe(KAKAO_PHONE);
    expect(record()).not.toHaveProperty("phoneSource");
    expect(record()).not.toHaveProperty("needsPhone");
  });

  it("스위치를 끈 뒤에도 손으로 적은 번호는 카카오 번호로 바뀐다", async () => {
    putOldMember({ phoneNumber: "+82 10-0000-0000", phoneSource: "manual" });
    setKakaoPhone(KAKAO_PHONE);
    delete process.env.KAKAO_PHONE_REQUIRED;
    await call(login, CODE);
    expect(record().phoneNumber).toBe(KAKAO_PHONE);
    expect(record()).not.toHaveProperty("phoneSource");
  });

  it("카카오가 전에 준 번호는 지금처럼 덮지 않는다", async () => {
    putOldMember({ phoneNumber: "+82 10-0111-0000" });
    setKakaoPhone(KAKAO_PHONE);
    await call(login, CODE);
    expect(record().phoneNumber).toBe("+82 10-0111-0000");
  });
});

describe.each([undefined, "", "false", "TRUE", "1"])("번호 칸 꺼짐 (값 %s) — 지금과 같다", (value) => {
  beforeEach(() => {
    if (value === undefined) delete process.env.KAKAO_PHONE_REQUIRED;
    else process.env.KAKAO_PHONE_REQUIRED = value;
  });

  it("새 가입의 기록과 세 응답에 새 칸이 하나도 없다", async () => {
    const r = await call(login, CODE);
    expect(Object.keys(record())).toEqual([
      "email", "name", "affiliation", "kakaoId", "role", "status", "profileImage", "phoneNumber",
      "consentMarketing", "consentMarketingAt", "createdAt",
    ]);
    expect(r.body).toEqual({
      ok: true,
      token: expect.any(String),
      refreshToken: expect.any(String),
      user: { email: EMAIL, name: "Tester", affiliation: "" },
      isNew: true,
      needsMarketingConsent: true,
      consentMarketing: null,
    });
    expect((await call(verify, { token: r.body.token })).body).toEqual({ ok: true, user: { email: EMAIL, name: "Tester" } });
    expect((await call(verify, { action: "refresh", refreshToken: r.body.refreshToken })).body.user).toEqual({
      email: EMAIL,
      name: "Tester",
    });
  });

  it("번호가 같이 와도(틀린 번호라도) 마케팅 선택만 저장한다", async () => {
    const { token } = (await call(login, CODE)).body;
    for (const phone of ["010-0000-0000", "틀린 번호"]) {
      expect(await call(consent, { token, consent: true, phone })).toEqual({ status: 200, body: { ok: true } });
    }
    expect(record()).toMatchObject({ phoneNumber: null, consentMarketing: true });
    expect(record()).not.toHaveProperty("phoneSource");
  });

  it("켜져 있던 동안 표시가 남은 회원에게도 묻지 않는다", async () => {
    putOldMember({ needsPhone: true });
    expect((await asked()).answers).toEqual(NO);
  });
});
