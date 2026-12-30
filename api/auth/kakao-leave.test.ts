// @vitest-environment node
/**
 * auth/kakao-leave.ts 테스트 — 회원 탈퇴 (그집얼마 세션571)
 * 가입(kakao)·동의(kakao-consent)·재발급(verify)·탈퇴의 진짜 처리기를 같은 가짜 저장소에 물려
 * "지워졌나 / 안 지워졌나"를 저장소에 남은 것으로 본다. 카카오는 전부 가짜 fetch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const store = new Map<string, any>();
type Hook = null | (() => Promise<void>);
const hooks: {
  failExec: boolean;
  loseExecReply: boolean;
  failScan: null | "sunion" | "mget";
  beforeSet: Hook;
  afterUserGet: Hook; // 회원 기록을 읽은 바로 뒤에 한 번 끼어든다 (겹침 재현)
} = {
  failExec: false,
  loseExecReply: false,
  failScan: null,
  beforeSet: null,
  afterUserGet: null,
};

const expiring = new Set<string>(); // 만료가 걸린 키
/** 시간이 지나 만료가 걸린 키가 모두 사라진 것을 흉내 낸다 */
const passTime = () => {
  expiring.forEach((key) => store.delete(key));
  expiring.clear();
};
const clone = (v: any) => (v == null ? null : structuredClone(v));
const srem = (key: string, member: string) => {
  const set = store.get(key) as Set<string> | undefined;
  set?.delete(member);
  if (set?.size === 0) store.delete(key);
};
const kv = {
  get: vi.fn(async (key: string) => {
    const value = clone(store.get(key));
    if (key.startsWith("user:")) {
      const after = hooks.afterUserGet;
      hooks.afterUserGet = null;
      await after?.();
    }
    return value;
  }),
  mget: vi.fn(async (keys: string[]) => {
    if (hooks.failScan === "mget") throw new Error("Redis down for user@test.com");
    return keys.map((k) => clone(store.get(k)));
  }),
  sunion: vi.fn(async (...keys: string[]) => {
    if (hooks.failScan === "sunion") throw new Error("Redis down for user@test.com");
    return [...new Set(keys.flatMap((k) => [...((store.get(k) as Set<string>) ?? [])]))];
  }),
  del: vi.fn(async (key: string) => store.delete(key)),
  set: vi.fn(async (key: string, value: any, opts?: { xx?: boolean; ex?: number }) => {
    const before = hooks.beforeSet;
    hooks.beforeSet = null;
    await before?.();
    if (opts?.xx && !store.has(key)) return null;
    store.set(key, clone(value));
    if (opts?.ex) expiring.add(key);
    else expiring.delete(key);
    return "OK";
  }),
  persist: vi.fn(async (key: string) => (expiring.delete(key) ? 1 : 0)),
  sadd: vi.fn(async (key: string, member: string) => {
    if (!store.has(key)) store.set(key, new Set());
    store.get(key).add(member);
    return 1;
  }),
  srem: vi.fn(async (key: string, member: string) => srem(key, member)),
  multi: vi.fn(() => {
    const ops: Array<() => void> = [];
    return {
      del: (...keys: string[]) => ops.push(() => keys.forEach((k) => store.delete(k))),
      srem: (key: string, ...members: string[]) => ops.push(() => members.forEach((m) => srem(key, m))),
      exec: async () => {
        if (hooks.failExec) throw new Error("Redis down for user@test.com");
        ops.forEach((op) => op());
        if (hooks.loseExecReply) throw new Error("reply lost");
        return [];
      },
    };
  }),
};
vi.mock("../_lib/redis.js", () => ({ kv }));
vi.mock("../_lib/rateLimit.js", () => ({ checkRateLimit: vi.fn().mockResolvedValue({ limited: false }) }));

const { default: leave } = await import("./kakao-leave.js");
const { default: login } = await import("./kakao.js");
const { default: consent } = await import("./kakao-consent.js");
const { default: verify } = await import("./verify.js");
const { default: review } = await import("../admin/review.js");
const { createToken, createRefreshToken } = await import("../_lib/auth.js");
const { hashToken } = await import("../_lib/tokenBlacklist.js");

const EMAIL = "user@test.com";
const KAKAO_ID = 987654321;
const CODE = { code: "AAAAAAAAAAAA", redirect_uri: "http://localhost:5173/oauth/kakao/callback" };
const UNLINK = "https://kapi.kakao.com/v1/user/unlink";

type Reply = { status: number; body: any } | "network-error";
let unlinkReply: Reply;
let kakaoUser: any;
let logs: string[];
let keysAtUnlink: string[]; // 연결 해제를 부른 순간 저장소에 남아 있던 것
let fetchMock: ReturnType<typeof vi.fn>;

const json = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

beforeEach(() => {
  process.env.AUTH_SECRET = "test-secret-key-for-auth";
  process.env.KAKAO_REST_API_KEY = "test-kakao-key";
  delete process.env.ADMIN_EMAIL;
  store.clear();
  expiring.clear();
  Object.assign(hooks, { failExec: false, loseExecReply: false, failScan: null, beforeSet: null, afterUserGet: null });
  vi.clearAllMocks();
  unlinkReply = { status: 200, body: { id: KAKAO_ID } };
  kakaoUser = {
    id: KAKAO_ID,
    kakao_account: {
      email: EMAIL,
      is_email_valid: true,
      is_email_verified: true,
      phone_number: "+82 10-0000-0000",
      profile: { nickname: "Tester" },
    },
  };
  logs = [];
  for (const m of ["log", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
  }
  keysAtUnlink = [];
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith("/oauth/token")) return json(200, { access_token: "kakao-access-token" });
    if (url.endsWith("/v2/user/me")) return json(200, kakaoUser);
    if (url === UNLINK) {
      keysAtUnlink = remaining();
      if (unlinkReply === "network-error") throw new TypeError("fetch failed");
      return json(unlinkReply.status, unlinkReply.body);
    }
    throw new Error(`모르는 주소 ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.ADMIN_EMAIL;
});

async function call(handler: any, body: any, headers: any = {}): Promise<{ status: number; body: any }> {
  const out = { status: 200, body: undefined as any };
  const res: any = {
    setHeader: () => {},
    status: (s: number) => ((out.status = s), res),
    json: (b: any) => ((out.body = b), res),
  };
  await handler({ method: "POST", headers, body }, res);
  return out;
}

/** 가입 + 마케팅 동의까지 마친 회원 */
async function join() {
  const r = await call(login, CODE);
  expect(r.body.ok).toBe(true);
  expect((await call(consent, { token: r.body.token, consent: true })).body.ok).toBe(true);
  return { token: r.body.token as string, refreshToken: r.body.refreshToken as string };
}
/** 무효 토큰(bl:) 말고 저장소에 남은 것 */
const remaining = () => [...store.keys()].filter((k) => !k.startsWith("bl:")).sort();
const MEMBER_KEYS = [`kakao:${KAKAO_ID}`, `user:${EMAIL}`, "users:approved", "users:consent_marketing"];
const unlinkCalls = () => fetchMock.mock.calls.filter(([u]) => u === UNLINK);

describe("auth/kakao-leave — 정상 탈퇴", () => {
  it("연결을 끊은 뒤 회원 정보 다섯 갈래를 모두 지우고 두 토큰을 무효로 만든다", async () => {
    const t = await join();
    expect(remaining()).toEqual(MEMBER_KEYS);
    // 다른 상태 모음에 남은 찌꺼기도, 다른 회원의 것도 구분한다
    for (const s of ["pending", "rejected", "suspended"]) await kv.sadd(`users:${s}`, EMAIL);
    await kv.sadd("users:approved", "other@test.com");

    const r = await call(leave, { ...CODE, ...t });

    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(remaining()).toEqual(["users:approved"]);
    expect([...store.get("users:approved")]).toEqual(["other@test.com"]);
    expect(store.has(`bl:${hashToken(t.token)}`)).toBe(true);
    expect(store.has(`bl:${hashToken(t.refreshToken)}`)).toBe(true);
    const [, init] = unlinkCalls()[0];
    expect(init).toMatchObject({ method: "POST", headers: { Authorization: "Bearer kakao-access-token" } });
    expect(init.body).toBeUndefined();
  });

  it("연결 해제가 삭제보다 먼저다", async () => {
    const t = await join();
    await call(leave, { ...CODE, ...t });
    expect(keysAtUnlink).toEqual(MEMBER_KEYS);
  });

  it("탈퇴 뒤 다른 기기의 토큰도 확인·재발급이 거부된다", async () => {
    const t = await join();
    // 같은 1/1000초에 만들면 글자까지 같은 토큰이 되므로 유효 기간을 달리한다
    const other = {
      token: createToken({ email: EMAIL, name: "x" }),
      refreshToken: createRefreshToken(EMAIL, { ttl: 86400000 }),
    };
    expect((await call(verify, { token: other.token })).status).toBe(200);

    await call(leave, { ...CODE, ...t });

    expect((await call(verify, { token: other.token })).status).toBe(403);
    expect((await call(verify, { action: "refresh", refreshToken: other.refreshToken })).status).toBe(403);
    expect((await call(verify, { token: t.token })).status).toBe(401);
    expect((await call(verify, { action: "refresh", refreshToken: t.refreshToken })).status).toBe(401);
  });

  it("탈퇴 뒤 다시 가입하면 새 회원이다 (옛 동의가 따라오지 않는다)", async () => {
    const t = await join();
    await call(leave, { ...CODE, ...t });
    const again = await call(login, CODE);
    expect(again.body).toMatchObject({ ok: true, isNew: true, needsMarketingConsent: true, consentMarketing: null });
  });
});

describe("auth/kakao-leave — 거절 (연결 해제도 삭제도 0)", () => {
  async function expectUntouched(body: any, status: number, error?: string) {
    const before = remaining();
    const r = await call(leave, body);
    expect(r.status).toBe(status);
    if (error) expect(r.body.error).toBe(error);
    expect(r.body.ok).toBe(false);
    expect(unlinkCalls()).toHaveLength(0);
    expect(remaining()).toEqual(before);
  }

  it("다른 카카오 계정이면 403 — 이메일이 같아도 카카오번호로 가른다", async () => {
    const t = await join();
    kakaoUser = { ...kakaoUser, id: 111 };
    await expectUntouched({ ...CODE, ...t }, 403, "로그인한 계정과 다른 카카오 계정입니다");
  });

  it("회원 기록에 카카오번호가 없으면 403", async () => {
    const t = await join();
    const { kakaoId: _drop, ...rest } = store.get(`user:${EMAIL}`);
    store.set(`user:${EMAIL}`, rest);
    await expectUntouched({ ...CODE, ...t }, 403, "로그인한 계정과 다른 카카오 계정입니다");
  });

  it("로그아웃된(막힌) 토큰이면 401", async () => {
    const t = await join();
    store.set(`bl:${hashToken(t.token)}`, 1);
    await expectUntouched({ ...CODE, ...t }, 401);
  });

  it("깨진 토큰·재발급 토큰으로는 401, 토큰이 없으면 400", async () => {
    const t = await join();
    await expectUntouched({ ...CODE, token: "a.b.c" }, 401);
    await expectUntouched({ ...CODE, token: t.refreshToken }, 401);
    await expectUntouched(CODE, 400);
  });

  it("막힌(강제 로그아웃) 회원이면 403", async () => {
    const t = await join();
    store.get(`user:${EMAIL}`).status = "suspended";
    await expectUntouched({ ...CODE, ...t }, 403, "접근 권한이 없습니다");
  });

  it("관리자 이메일이면 토큰에 관리자 표시가 없어도 403", async () => {
    const t = await join();
    process.env.ADMIN_EMAIL = EMAIL;
    await expectUntouched({ ...CODE, ...t }, 403, "관리자 계정은 탈퇴할 수 없습니다");
  });

  it("토큰에 관리자 표시가 있으면 관리자 이메일 설정과 달라도 403", async () => {
    await join();
    const token = createToken({ email: EMAIL, role: "admin" });
    await expectUntouched({ ...CODE, token }, 403, "관리자 계정은 탈퇴할 수 없습니다");
  });

  it("허용되지 않은 되돌아오는 주소면 400", async () => {
    const t = await join();
    await expectUntouched({ ...t, code: CODE.code, redirect_uri: "https://evil.com/oauth/kakao/callback" }, 400);
  });
});

describe("auth/kakao-leave — 도중 실패", () => {
  it.each<[string, Reply]>([
    ["서버 오류", { status: 500, body: { code: -1 } }],
    ["토큰 오류", { status: 401, body: { code: -401 } }],
    ["다른 번호로 답함", { status: 200, body: { id: 5 } }],
    ["번호는 맞지만 실패 상태로 답함", { status: 500, body: { id: KAKAO_ID } }],
    ["네트워크 끊김", "network-error"],
  ])("연결 해제 실패(%s) → 502, 아무것도 안 지우고 토큰도 살아 있다", async (_name, reply) => {
    const t = await join();
    unlinkReply = reply;
    const r = await call(leave, { ...CODE, ...t });
    expect(r.status).toBe(502);
    expect(remaining()).toEqual(MEMBER_KEYS);
    expect((await call(verify, { token: t.token })).status).toBe(200);
  });

  it("카카오가 연결 해제에 답이 없으면 정한 시간에 끊고 502, 아무것도 안 지운다", async () => {
    const t = await join();
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    const answer = fetchMock.getMockImplementation() as any;
    fetchMock.mockImplementation((url: string, init: any) => {
      if (url !== UNLINK) return answer(url, init);
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
        limit.abort(new DOMException("timed out", "TimeoutError"));
      });
    });
    const r = await call(leave, { ...CODE, ...t });
    expect(r.status).toBe(502);
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(remaining()).toEqual(MEMBER_KEYS);
  });

  it("삭제가 실패하면 500, 다시 누르면(연결은 이미 끊김 -101) 끝까지 지워진다", async () => {
    const t = await join();
    hooks.failExec = true;
    expect((await call(leave, { ...CODE, ...t })).status).toBe(500);

    hooks.failExec = false;
    unlinkReply = { status: 400, body: { code: -101 } };
    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual([]);
  });

  it("지워졌는데 답만 잃었으면 다시 눌렀을 때 성공으로 끝난다", async () => {
    const t = await join();
    hooks.loseExecReply = true;
    expect((await call(leave, { ...CODE, ...t })).status).toBe(500);
    expect(remaining()).toEqual([]);

    hooks.loseExecReply = false;
    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(store.has(`bl:${hashToken(t.token)}`)).toBe(true);
  });

  it.each([
    ["다른 이메일", { email: "someone@test.com" }],
    ["인증 안 된 이메일", { is_email_verified: false }],
    ["유효하지 않은 이메일", { is_email_valid: false }],
  ])("기록이 없을 때 카카오가 %s 이면 403", async (_name, patch) => {
    kakaoUser.kakao_account = { ...kakaoUser.kakao_account, ...patch };
    const r = await call(leave, { ...CODE, token: createToken({ email: EMAIL }) });
    expect(r.status).toBe(403);
    expect(unlinkCalls()).toHaveLength(0);
  });

  it("실패 로그에 이메일·카카오번호·토큰이 없다", async () => {
    const t = await join();
    unlinkReply = { status: 500, body: { code: -1, msg: `${EMAIL} ${KAKAO_ID}` } };
    await call(leave, { ...CODE, ...t });
    unlinkReply = { status: 200, body: { id: KAKAO_ID } };
    hooks.failExec = true;
    await call(leave, { ...CODE, ...t });
    const text = logs.join("\n");
    expect(logs.length).toBeGreaterThanOrEqual(2);
    for (const secret of [EMAIL, String(KAKAO_ID), t.token, t.refreshToken, "kakao-access-token"]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe("auth/kakao-leave — 이메일 대소문자", () => {
  it("토큰의 이메일이 대문자여도 소문자로 저장된 회원 정보를 지운다", async () => {
    await join();
    const r = await call(leave, { ...CODE, token: createToken({ email: "User@Test.com" }) });
    expect(r.status).toBe(200);
    expect(remaining()).toEqual([]);
  });

  it("기록이 이미 없을 때 카카오 이메일이 대문자여도 같은 사람으로 본다", async () => {
    kakaoUser.kakao_account.email = "User@Test.com";
    const r = await call(leave, { ...CODE, token: createToken({ email: EMAIL }) });
    expect(r.status).toBe(200);
  });
});

describe("auth/kakao-leave — 카카오 이메일을 바꾼 회원의 옛 기록", () => {
  const NEW_EMAIL = "new@test.com";
  const member = (kakaoId?: unknown) => ({ name: "x", status: "approved", ...(kakaoId !== undefined && { kakaoId }) });

  it.each([1, 2])("이메일을 바꾸고 %d번 로그인한 뒤 탈퇴해도 남는 것이 없다", async (logins) => {
    await join();
    kakaoUser.kakao_account.email = NEW_EMAIL;
    let last: any;
    for (let i = 0; i < logins; i++) last = await call(login, CODE);
    expect(store.has(`user:${EMAIL}`)).toBe(true); // 로그인은 옛 기록을 옮기지 않는다

    const { token, refreshToken } = last.body;
    expect((await call(leave, { ...CODE, token, refreshToken })).status).toBe(200);
    expect(remaining()).toEqual([]);
  });

  it("옛 이메일로 로그인돼 있던 기기에서 탈퇴해도 새 이메일이 모음에 남지 않는다", async () => {
    const t = await join();
    kakaoUser.kakao_account.email = NEW_EMAIL;
    await call(login, CODE);
    expect([...store.get("users:approved")]).toContain(NEW_EMAIL);

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual([]);
  });

  it("네 모음 어디에 있든 같은 번호는 지우고, 번호가 다르거나 없는 기록은 그대로 둔다", async () => {
    const t = await join();
    for (const s of ["pending", "approved", "rejected", "suspended"]) {
      store.set(`user:same-${s}@test.com`, member(String(KAKAO_ID)));
      await kv.sadd(`users:${s}`, `same-${s}@test.com`);
    }
    await kv.sadd("users:consent_marketing", "same-pending@test.com");
    store.set("user:other@test.com", member("111"));
    store.set("user:near@test.com", member("987000000")); // 앞자리만 같은 다른 번호
    store.set("user:none@test.com", member());
    const others = ["other@test.com", "near@test.com", "none@test.com", "norecord@test.com"];
    for (const e of others) {
      await kv.sadd("users:approved", e);
      await kv.sadd("users:consent_marketing", e);
    }

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual([
      "user:near@test.com",
      "user:none@test.com",
      "user:other@test.com",
      "users:approved",
      "users:consent_marketing",
    ]);
    expect([...store.get("users:approved")]).toEqual(others);
    expect([...store.get("users:consent_marketing")]).toEqual(others);
  });

  it("역참조가 남(다른 번호)의 기록이 있는 이메일을 가리켜도 그 기록과 모음은 남는다", async () => {
    const t = await join();
    store.set("user:other@test.com", member("222"));
    await kv.sadd("users:approved", "other@test.com");
    await kv.sadd("users:consent_marketing", "other@test.com");
    store.set(`kakao:${KAKAO_ID}`, "other@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(store.has(`user:${EMAIL}`)).toBe(false);
    expect(store.get("user:other@test.com")).toEqual(member("222"));
    expect([...store.get("users:approved")]).toEqual(["other@test.com"]);
    expect([...store.get("users:consent_marketing")]).toEqual(["other@test.com"]);
  });

  // 정지·거절·대기 회원은 스스로 탈퇴할 수 없다 — 같은 번호의 다른 이메일로 탈퇴해 지우는 길도 막는다
  it.each(["suspended", "rejected", "pending"])("같은 번호라도 막힌(%s) 기록과 그 모음은 남는다", async (status) => {
    const t = await join();
    const blocked = { ...member(String(KAKAO_ID)), status };
    store.set("user:blocked@test.com", blocked);
    store.set("user:same@test.com", member(String(KAKAO_ID)));
    await kv.sadd(`users:${status}`, "blocked@test.com");
    await kv.sadd("users:consent_marketing", "blocked@test.com");
    await kv.sadd("users:approved", "same@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual(["user:blocked@test.com", `users:${status}`, "users:consent_marketing"].sort());
    expect(store.get("user:blocked@test.com")).toEqual(blocked);
    expect([...store.get(`users:${status}`)]).toEqual(["blocked@test.com"]);
    expect([...store.get("users:consent_marketing")]).toEqual(["blocked@test.com"]);
  });

  it("같은 번호라도 관리자 이메일의 기록은 남는다", async () => {
    const t = await join();
    process.env.ADMIN_EMAIL = "boss@test.com";
    const boss = { ...member(String(KAKAO_ID)), passwordHash: "h" };
    store.set("user:boss@test.com", boss);
    await kv.sadd("users:approved", "boss@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual(["user:boss@test.com", "users:approved"]);
    expect(store.get("user:boss@test.com")).toEqual(boss);
    expect([...store.get("users:approved")]).toEqual(["boss@test.com"]);
  });

  it("역참조가 남겨 둔 정지 기록을 가리키면 남아서, 이메일을 또 바꿔 로그인해도 403 이다", async () => {
    const t = await join();
    store.set("user:blocked@test.com", { ...member(String(KAKAO_ID)), status: "suspended" });
    await kv.sadd("users:suspended", "blocked@test.com");
    store.set(`kakao:${KAKAO_ID}`, "blocked@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(store.has(`user:${EMAIL}`)).toBe(false);
    expect(store.get(`kakao:${KAKAO_ID}`)).toBe("blocked@test.com");

    kakaoUser.kakao_account.email = "third@test.com";
    for (let i = 0; i < 2; i++) expect((await call(login, CODE)).status).toBe(403);
    // 막힌 로그인은 아무것도 쓰지 않는다 — 새 이메일로 옮겨 적은 기록도 없다
    expect(store.has("user:third@test.com")).toBe(false);
    expect(store.get("users:approved")?.size ?? 0).toBe(0);
  });

  it.each([
    ["옛 이메일", EMAIL, NEW_EMAIL],
    ["새 이메일", NEW_EMAIL, EMAIL],
  ])("기록이 둘인 회원의 %s 쪽을 정지하면, 다른 쪽으로 탈퇴해도 정지된 이메일로는 다시 못 들어온다", async (_name, banned, free) => {
    await join();
    kakaoUser.kakao_account.email = NEW_EMAIL;
    for (let i = 0; i < 2; i++) expect((await call(login, CODE)).status).toBe(200);
    store.set("user:admin@test.com", { status: "approved" });
    const authorization = `Bearer ${createToken({ email: "admin@test.com", role: "admin" })}`;
    expect((await call(review, { email: banned, action: "force-logout" }, { authorization })).status).toBe(200);

    expect((await call(leave, { ...CODE, token: createToken({ email: free }) })).status).toBe(200);
    expect(store.has(`user:${free}`)).toBe(false);
    expect(store.get(`user:${banned}`).status).toBe("suspended");
    expect([...store.get("users:suspended")]).toEqual([banned]);

    kakaoUser.kakao_account.email = banned;
    const again = await call(login, CODE);
    expect(again).toEqual({ status: 403, body: { ok: false, error: "접근 권한이 없습니다" } });
  });

  it("역참조가 남의 기록을 가리키면 역참조는 지워서, 다시 가입할 때 그 사람 이름으로 들어가지 않는다", async () => {
    const t = await join();
    const other = { ...member("222"), name: "남의 이름" };
    store.set("user:other@test.com", other);
    await kv.sadd("users:approved", "other@test.com");
    store.set(`kakao:${KAKAO_ID}`, "other@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual(["user:other@test.com", "users:approved"]);
    expect(store.get("user:other@test.com")).toEqual(other);

    const again = await call(login, CODE);
    expect(again.body).toMatchObject({ ok: true, isNew: true, user: { email: EMAIL, name: "Tester" } });
  });

  it("정지로 만료가 없어진 역참조도 다른 이메일로 탈퇴할 때 남아서, 시간이 지나 이메일을 바꿔 와도 403 이다", async () => {
    const t = await join();
    kakaoUser.kakao_account.email = NEW_EMAIL;
    for (let i = 0; i < 2; i++) expect((await call(login, CODE)).status).toBe(200);
    store.set("user:admin@test.com", { status: "approved" });
    const authorization = `Bearer ${createToken({ email: "admin@test.com", role: "admin" })}`;
    expect((await call(review, { email: NEW_EMAIL, action: "force-logout" }, { authorization })).status).toBe(200);

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(store.has(`user:${EMAIL}`)).toBe(false);
    passTime();
    expect(store.get(`kakao:${KAKAO_ID}`)).toBe(NEW_EMAIL);
    kakaoUser.kakao_account.email = "third@test.com";
    expect((await call(login, CODE)).status).toBe(403);
  });

  it("역참조와 상관없는 남의 정지 기록이 있어도, 새 이메일을 가리키는 역참조는 지운다", async () => {
    const t = await join();
    kakaoUser.kakao_account.email = NEW_EMAIL;
    await call(login, CODE);
    store.set("user:other@test.com", { ...member("222"), status: "suspended" });
    await kv.sadd("users:suspended", "other@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual(["user:other@test.com", "users:suspended"]);
  });

  it("역참조가 관리자 기록을 가리키면 역참조도 남는다", async () => {
    const t = await join();
    process.env.ADMIN_EMAIL = "boss@test.com";
    store.set("user:boss@test.com", member(String(KAKAO_ID)));
    await kv.sadd("users:approved", "boss@test.com");
    store.set(`kakao:${KAKAO_ID}`, "boss@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(store.get(`kakao:${KAKAO_ID}`)).toBe("boss@test.com");
  });

  // 번호가 없던 옛 기록이 정지된 경우 — 역참조를 지우면 이메일을 또 바꿔 새 회원으로 들어온다
  it("역참조가 번호 없는 정지 기록을 가리켜도 역참조는 남는다", async () => {
    const t = await join();
    store.set("user:legacy@test.com", { ...member(), status: "suspended" });
    await kv.sadd("users:suspended", "legacy@test.com");
    store.set(`kakao:${KAKAO_ID}`, "legacy@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual([`kakao:${KAKAO_ID}`, "user:legacy@test.com", "users:suspended"]);
    kakaoUser.kakao_account.email = "third@test.com";
    expect((await call(login, CODE)).status).toBe(403);
  });

  it("역참조가 가리키는 막힌 기록이 상태 모음에서 빠져 있어도 역참조는 남는다", async () => {
    const t = await join();
    store.set("user:old@test.com", { ...member(String(KAKAO_ID)), status: "suspended" });
    store.set(`kakao:${KAKAO_ID}`, "old@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual([`kakao:${KAKAO_ID}`, "user:old@test.com"]);
    kakaoUser.kakao_account.email = "third@test.com";
    for (let i = 0; i < 2; i++) expect((await call(login, CODE)).status).toBe(403);
  });

  it("역참조가 가리키는 남의 기록이 모음에서 빠져 있어도, 막힌 기록이 아니면 역참조는 지운다", async () => {
    const t = await join();
    store.set("user:other@test.com", { ...member("other"), status: "approved" });
    store.set(`kakao:${KAKAO_ID}`, "other@test.com");

    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual(["user:other@test.com"]);
  });

  it("역참조가 만료된 회원이 탈퇴하는 사이 다른 기기가 로그인해도 역참조가 남지 않는다", async () => {
    const t = await join();
    store.delete(`kakao:${KAKAO_ID}`);
    const scan = kv.sunion.getMockImplementation()!;
    kv.sunion.mockImplementationOnce(async (...keys: string[]) => {
      const emails = await scan(...keys);
      expect((await call(login, CODE)).status).toBe(200);
      expect(store.has(`kakao:${KAKAO_ID}`)).toBe(true);
      return emails;
    });
    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(remaining()).toEqual([]);
  });

  it("카카오가 번호를 안 주면 번호 없는 기록을 같은 사람으로 보지 않는다", async () => {
    store.set("user:none@test.com", member());
    await kv.sadd("users:approved", "none@test.com");
    delete kakaoUser.id;
    unlinkReply = { status: 400, body: { code: -101 } };
    await call(leave, { ...CODE, token: createToken({ email: EMAIL }) });
    expect(remaining()).toEqual(["user:none@test.com", "users:approved"]);
  });

  it("회원이 250명이어도 100개씩 묶어 읽는다", async () => {
    const t = await join();
    for (let i = 0; i < 250; i++) {
      const email = `m${i}@test.com`;
      store.set(`user:${email}`, member(i === 249 ? String(KAKAO_ID) : `other-${i}`));
      await kv.sadd("users:approved", email);
    }
    kv.get.mockClear();
    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    expect(store.has("user:m249@test.com")).toBe(false);
    expect(store.get("users:approved").size).toBe(249);
    expect(kv.sunion).toHaveBeenCalledTimes(1);
    expect(kv.mget.mock.calls.map(([keys]) => keys.length)).toEqual([100, 100, 51]);
    expect(kv.get.mock.calls.length).toBeLessThan(6);
  });

  it.each(["sunion", "mget"] as const)("훑기(%s)가 실패하면 500·삭제 0, 다시 누르면 끝까지 지워진다", async (step) => {
    await join();
    kakaoUser.kakao_account.email = NEW_EMAIL;
    const { token, refreshToken } = (await call(login, CODE)).body;
    const before = remaining();
    hooks.failScan = step;
    expect((await call(leave, { ...CODE, token, refreshToken })).status).toBe(500);
    expect(remaining()).toEqual(before);
    expect(logs.join("\n")).not.toContain("@test.com");

    hooks.failScan = null;
    unlinkReply = { status: 400, body: { code: -101 } };
    expect((await call(leave, { ...CODE, token, refreshToken })).status).toBe(200);
    expect(remaining()).toEqual([]);
  });
});

// 겹침: 상대가 회원 기록을 읽은 바로 뒤에 탈퇴가 끝까지 돌고, 그다음 상대의 쓰기가 이어진다
describe("탈퇴와 겹친 관리자 심사·다른 기기 로그인", () => {
  const leaveNow = (t: { token: string; refreshToken: string }) => async () => {
    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
  };

  it.each(["approve", "reject", "force-logout"])("관리자 심사(%s) → 404, 남는 것이 없다", async (action) => {
    const t = await join();
    const authorization = `Bearer ${createToken({ email: "admin@test.com", role: "admin" })}`;
    store.set("user:admin@test.com", { status: "approved" });
    // 첫 읽기 = 관리자 확인, 둘째 읽기 = 심사할 회원
    hooks.afterUserGet = async () => void (hooks.afterUserGet = leaveNow(t));
    const r = await call(review, { email: EMAIL, action }, { authorization });
    expect(r.status).toBe(404);
    store.delete("user:admin@test.com");
    expect(remaining()).toEqual([]);
  });

  it("탈퇴를 누른 사이 본인이 정지되면 403 — 연결 해제도 삭제도 없다", async () => {
    const t = await join();
    store.set("user:admin@test.com", { status: "approved" });
    const authorization = `Bearer ${createToken({ email: "admin@test.com", role: "admin" })}`;
    hooks.afterUserGet = async () => {
      expect((await call(review, { email: EMAIL, action: "force-logout" }, { authorization })).status).toBe(200);
    };
    const r = await call(leave, { ...CODE, ...t });
    expect(r).toEqual({ status: 403, body: { ok: false, error: "접근 권한이 없습니다" } });
    expect(fetchMock.mock.calls.some(([url]) => url === UNLINK)).toBe(false);
    expect(store.get(`user:${EMAIL}`).status).toBe("suspended");
    expect([...store.get("users:suspended")]).toEqual([EMAIL]);
    expect(store.get(`kakao:${KAKAO_ID}`)).toBe(EMAIL);
    expect((await call(login, CODE)).status).toBe(403);
  });

  it("카카오 연결을 끊는 사이 본인이 정지되면 탈퇴는 끝나고 역참조까지 남는 것이 없다", async () => {
    const t = await join();
    store.set("user:admin@test.com", { status: "approved" });
    const authorization = `Bearer ${createToken({ email: "admin@test.com", role: "admin" })}`;
    const reply = fetchMock.getMockImplementation() as (url: string) => Promise<unknown>;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === UNLINK) await call(review, { email: EMAIL, action: "force-logout" }, { authorization });
      return reply(url);
    });
    expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
    store.delete("user:admin@test.com");
    expect(remaining()).toEqual([]);
  });

  async function loginWhileLeaving(t: { token: string; refreshToken: string }) {
    hooks.afterUserGet = leaveNow(t);
    const r = await call(login, CODE);
    expect(r).toEqual({ status: 403, body: { ok: false, error: "접근 권한이 없습니다" } });
    expect(remaining()).toEqual([]);
  }

  it("다른 기기의 평범한 로그인 → 토큰 없음, 남는 것이 없다", async () => {
    await loginWhileLeaving(await join());
  });

  it("다른 기기 로그인 + 새 전화번호 → 토큰 없음, 남는 것이 없다", async () => {
    const phone = kakaoUser.kakao_account.phone_number;
    delete kakaoUser.kakao_account.phone_number;
    const t = await join();
    kakaoUser.kakao_account.phone_number = phone;
    await loginWhileLeaving(t);
  });

  it("역참조가 만료된(90일) 회원의 로그인 → 토큰 없음, 남는 것이 없다", async () => {
    const t = await join();
    store.delete(`kakao:${KAKAO_ID}`);
    await loginWhileLeaving(t);
  });

  it("이메일을 바꾼 회원의 로그인 + 새 전화번호 → 토큰 없음, 남는 것이 없다", async () => {
    const phone = kakaoUser.kakao_account.phone_number;
    delete kakaoUser.kakao_account.phone_number;
    const t = await join();
    Object.assign(kakaoUser.kakao_account, { phone_number: phone, email: "new@test.com" });
    await loginWhileLeaving(t);
  });

  it("되돌릴 때 역참조가 이미 다른 이메일로 바뀌었으면 건드리지 않는다", async () => {
    const t = await join();
    hooks.afterUserGet = async () => {
      await leaveNow(t)();
      hooks.afterUserGet = async () => void store.set(`kakao:${KAKAO_ID}`, "new@test.com");
    };
    expect((await call(login, CODE)).status).toBe(403);
    expect(store.get(`kakao:${KAKAO_ID}`)).toBe("new@test.com");
  });

  it("새 가입 길은 그대로다 — 역참조가 기록 없는 옛 이메일을 가리켜도 새 이메일로 가입된다", async () => {
    store.set(`kakao:${KAKAO_ID}`, "gone@test.com");
    const r = await call(login, CODE);
    expect(r.body).toMatchObject({ ok: true, isNew: true, user: { email: EMAIL } });
    expect(remaining()).toEqual([`kakao:${KAKAO_ID}`, `user:${EMAIL}`, "users:approved"]);
  });

  it("겹치지 않으면 이메일을 바꾼 회원의 첫 로그인은 전과 같다 — 새 이메일로 로그인되고 번호가 저장된다", async () => {
    const phone = kakaoUser.kakao_account.phone_number;
    delete kakaoUser.kakao_account.phone_number;
    await join();
    Object.assign(kakaoUser.kakao_account, { phone_number: phone, email: "new@test.com" });
    const r = await call(login, CODE);
    expect(r.body).toMatchObject({ ok: true, isNew: false, user: { email: "new@test.com" } });
    expect(store.get("user:new@test.com").phoneNumber).toBe(phone);
    expect((await call(verify, { token: r.body.token })).status).toBe(200);
  });
});

describe("막힌 회원의 카카오 로그인", () => {
  const DENIED = { status: 403, body: { ok: false, error: "접근 권한이 없습니다" } };
  const PENDING = { status: 403, body: { ok: false, error: "관리자 승인 대기중입니다", statusCode: "PENDING" } };
  const PHONE = "+82 10-0000-0000";
  const member = { email: EMAIL, name: "옛 회원" }; // 카카오번호가 없던 옛 기록
  const snapshot = () => structuredClone(Object.fromEntries(store));

  /** 가입한 회원을 막는다. saved = 기록에 저장된 번호, given = 이번에 카카오가 주는 번호 */
  async function block(status: string, saved: string | null, given: string | null) {
    await join();
    store.set(`user:${EMAIL}`, { ...store.get(`user:${EMAIL}`), status, phoneNumber: saved });
    store.set("users:" + status, new Set([EMAIL]));
    store.delete("users:approved");
    kakaoUser.kakao_account.phone_number = given ?? undefined;
    vi.clearAllMocks();
  }
  const LINK = `kakao:${KAKAO_ID}`;
  /** 쓴 것은 역참조의 만료 없애기뿐이다 */
  function expectOnlyPinned() {
    for (const fn of [kv.set, kv.sadd, kv.srem, kv.del, kv.multi]) expect(fn).not.toHaveBeenCalled();
    for (const [key] of kv.persist.mock.calls) expect(key).toBe(LINK);
    expect(expiring.has(LINK)).toBe(false);
  }

  describe.each([
    ["suspended", DENIED],
    ["rejected", DENIED],
    ["pending", PENDING],
  ])("%s", (status, reply) => {
    it.each([
      ["카카오가 번호를 줌", null, PHONE],
      ["카카오가 번호를 안 줌", null, null],
      ["번호가 이미 저장돼 있음", PHONE, PHONE],
    ])("이메일을 바꿔 세 번 로그인해도 계속 막히고 저장소가 그대로다 — %s", async (_name, saved, given) => {
      await block(status, saved, given);
      const before = snapshot();
      kakaoUser.kakao_account.email = "new@test.com";
      for (let i = 0; i < 3; i++) expect(await call(login, CODE)).toEqual(reply);
      expect(snapshot()).toEqual(before);
      expect(store.has("user:new@test.com")).toBe(false);
      expect([...store.get(`users:${status}`)]).toEqual([EMAIL]);
      expect(store.get(LINK)).toBe(EMAIL);
      expectOnlyPinned();
    });

    it("이메일을 안 바꿔도 전과 같은 답이고, 역참조의 만료만 없어져 시간이 지나 이메일을 바꿔 와도 막힌다", async () => {
      await block(status, null, PHONE);
      expect(expiring.has(LINK)).toBe(true);
      expect(await call(login, CODE)).toEqual(reply);
      expectOnlyPinned();

      passTime();
      expect(store.get(LINK)).toBe(EMAIL);
      kakaoUser.kakao_account.email = "new@test.com";
      expect(await call(login, CODE)).toEqual(reply);
      expect(store.has("user:new@test.com")).toBe(false);
    });

    it("역참조 없이 이메일로 찾은 회원은 번호 연동과 만료 없는 역참조만 적혀, 이메일을 바꿔 다시 와도 막힌다", async () => {
      await block(status, null, PHONE);
      passTime();
      const { kakaoId: _drop, ...legacy } = store.get(`user:${EMAIL}`); // 카카오번호가 없던 옛 기록
      store.set(`user:${EMAIL}`, legacy);
      const before = snapshot();
      const linked = { ...legacy, kakaoId: String(KAKAO_ID) };
      expect(await call(login, CODE)).toEqual(reply);
      expect(kv.set.mock.calls).toEqual([
        [`user:${EMAIL}`, linked, { xx: true }],
        [LINK, EMAIL],
      ]);
      for (const fn of [kv.sadd, kv.srem, kv.del, kv.multi, kv.persist]) expect(fn).not.toHaveBeenCalled();
      expect(snapshot()).toEqual({ ...before, [`user:${EMAIL}`]: linked, [LINK]: EMAIL });

      passTime();
      kakaoUser.kakao_account.email = "new@test.com";
      expect(await call(login, CODE)).toEqual(reply);
      expect(store.has("user:new@test.com")).toBe(false);
    });

    it.each([
      ["만료 없애기", false, "persist", 1],
      ["번호 연동", true, "set", 1],
      ["역참조", true, "set", 2],
    ] as const)("%s 쓰기가 실패해도 답은 같고, 역참조가 새로 적히지 않고, 로그에 개인정보가 없다", async (_name, byEmail, command, nth) => {
      await block(status, null, PHONE);
      if (byEmail) passTime();
      const real = kv.set.getMockImplementation()!;
      if (nth === 2) kv.set.mockImplementationOnce(real);
      kv[command].mockRejectedValueOnce(new Error(`Redis down: ["${command}","${LINK}","${EMAIL}"]`));
      expect(await call(login, CODE)).toEqual(reply);
      expect(kv[command]).toHaveBeenCalledTimes(nth);
      expect(store.has(LINK)).toBe(!byEmail);
      expect(logs).toHaveLength(1);
      expect(logs[0]).not.toMatch(/@test\.com|987654321/);
    });
  });

  it("이메일로 찾은 막힌 기록이 그사이 지워졌으면 되살리지도, 역참조를 적지도 않는다", async () => {
    await block("suspended", null, PHONE);
    store.clear();
    store.set(`user:${EMAIL}`, { ...member, status: "suspended" });
    hooks.afterUserGet = async () => void store.delete(`user:${EMAIL}`);
    expect(await call(login, CODE)).toEqual(DENIED);
    expect(remaining()).toEqual([]);
  });

  it("카카오번호가 없던 대기 회원이 막힌 로그인 뒤 승인되면, 로그인되고 번호가 있어 탈퇴도 된다", async () => {
    store.set(`user:${EMAIL}`, { ...member, status: "pending" });
    await kv.sadd("users:pending", EMAIL);
    expect(await call(login, CODE)).toEqual(PENDING);

    store.set("user:admin@test.com", { status: "approved" });
    const authorization = `Bearer ${createToken({ email: "admin@test.com", role: "admin" })}`;
    expect((await call(review, { email: EMAIL, action: "approve" }, { authorization })).status).toBe(200);
    store.delete("user:admin@test.com");

    const r = await call(login, CODE);
    expect(r.status).toBe(200);
    expect(store.get(`user:${EMAIL}`).kakaoId).toBe(String(KAKAO_ID));
    const { token, refreshToken } = r.body;
    expect((await call(leave, { ...CODE, token, refreshToken })).status).toBe(200);
    expect(remaining()).toEqual([]);
  });

  // 다른 카카오 계정이 막힌 회원의 이메일을 이어받은 경우 — 403 이지만 그 기록을 제 것으로 삼지 않는다
  describe("찾은 막힌 기록에 다른 카카오번호가 있으면", () => {
    const BLOCKED = "blocked@test.com";
    const OWN = "own@test.com";
    const MINE = "kakao:222";
    const THEIRS = "kakao:111";
    const as = (id: number, email: string) => {
      kakaoUser.id = id;
      kakaoUser.kakao_account.email = email;
      return call(login, CODE);
    };
    const statuses = async (id: number, emails: string[]) => {
      const out: number[] = [];
      for (const email of emails) out.push((await as(id, email)).status);
      return out;
    };
    /** 막힌 111 의 것 — 기록·번호·모음·역참조(만료 없음) */
    const theirs = () => ({
      record: structuredClone(store.get(`user:${BLOCKED}`)),
      link: store.get(THEIRS),
      expires: expiring.has(THEIRS),
      set: [...store.get("users:suspended")],
    });
    async function blockTheirs() {
      expect((await as(111, BLOCKED)).status).toBe(200);
      store.set(`user:${BLOCKED}`, { ...store.get(`user:${BLOCKED}`), status: "suspended" });
      store.delete("users:approved");
      await kv.sadd("users:suspended", BLOCKED);
      expect((await as(111, BLOCKED)).status).toBe(403); // 당사자의 막힌 로그인 — 만료가 없어진다
      expect(theirs()).toMatchObject({ record: { kakaoId: "111" }, link: BLOCKED, expires: false });
    }

    it("승인 회원이 그 이메일로 다녀가도, 제 이메일로 돌아오면 두 번째부터 다시 로그인된다", async () => {
      await blockTheirs();
      expect((await as(222, OWN)).status).toBe(200);
      const before = theirs();

      expect(await statuses(222, [BLOCKED, BLOCKED])).toEqual([200, 403]);
      vi.clearAllMocks();
      expect((await as(222, BLOCKED)).status).toBe(403);
      for (const fn of [kv.set, kv.persist, kv.sadd, kv.srem, kv.del]) expect(fn).not.toHaveBeenCalled();

      expect(await as(222, OWN)).toEqual(DENIED);
      expect(kv.set.mock.calls).toEqual([[MINE, OWN, { ex: 90 * 24 * 60 * 60 }]]);
      for (const fn of [kv.persist, kv.sadd, kv.srem, kv.del]) expect(fn).not.toHaveBeenCalled();
      expect(await statuses(222, [OWN, OWN])).toEqual([200, 200]);
      expect(theirs()).toEqual(before);

      passTime();
      expect((await as(222, OWN)).status).toBe(200);
      expect(theirs()).toEqual(before);
      // 막힌 당사자는 이메일을 바꿔도 계속 막힌다
      expect(await statuses(111, [BLOCKED, "third@test.com", "third@test.com"])).toEqual([403, 403, 403]);
    });

    it("처음 온 사람이 그 이메일로 한 번 로그인해도, 제 이메일로 바꾸면 두 번째에 새 회원이 된다", async () => {
      await blockTheirs();
      const before = theirs();
      vi.clearAllMocks();
      expect(await as(222, BLOCKED)).toEqual(DENIED);
      expect(kv.set.mock.calls.filter(([key]) => key.startsWith("user:"))).toEqual([]);
      expect(theirs()).toEqual(before);

      expect(await as(222, OWN)).toEqual(DENIED);
      expect((await as(222, OWN)).body).toMatchObject({ ok: true, isNew: true, user: { email: OWN } });
      expect(store.get(`user:${OWN}`).kakaoId).toBe("222");
      expect(theirs()).toEqual(before);
    });
  });

  // 알고 남긴 틈: 고치기 전에 이미 역참조가 새 이메일로 바뀐 회원은 저장소만 보고 가를 수 없다
  it("전에 이미 역참조가 기록 없는 새 이메일로 바뀐 정지 회원은 새 회원으로 들어온다 (지금 동작)", async () => {
    await block("suspended", PHONE, PHONE);
    store.set(`kakao:${KAKAO_ID}`, "new@test.com");
    store.set("users:suspended", new Set(["new@test.com"]));
    kakaoUser.kakao_account.email = "new@test.com";
    const r = await call(login, CODE);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ isNew: true, user: { email: "new@test.com" } });
    expect(store.get("user:new@test.com").status).toBe("approved");
  });
});

describe("관리자 심사와 역참조", () => {
  const LINK = `kakao:${KAKAO_ID}`;
  const decide = (action: string) => {
    store.set("user:admin@test.com", { status: "approved" });
    const authorization = `Bearer ${createToken({ email: "admin@test.com", role: "admin" })}`;
    return call(review, { email: EMAIL, action }, { authorization });
  };

  it.each(["force-logout", "reject"])("%s → 역참조의 만료가 없어져, 시간이 지나 이메일을 바꿔 와도 403 이다", async (action) => {
    await join();
    expect(expiring.has(LINK)).toBe(true);
    expect((await decide(action)).status).toBe(200);
    passTime();
    expect(store.get(LINK)).toBe(EMAIL);
    kakaoUser.kakao_account.email = "new@test.com";
    expect((await call(login, CODE)).status).toBe(403);
  });

  it("역참조가 이미 만료된 회원을 정지하면 만료 없이 새로 적는다", async () => {
    await join();
    passTime();
    expect((await decide("force-logout")).status).toBe(200);
    passTime();
    expect(store.get(LINK)).toBe(EMAIL);
  });

  it("역참조가 기록이 있는 다른 이메일을 가리키면 값도 만료도 그대로다", async () => {
    await join();
    store.set("user:new@test.com", { email: "new@test.com", status: "approved", kakaoId: String(KAKAO_ID) });
    store.set(LINK, "new@test.com");
    expect((await decide("force-logout")).status).toBe(200);
    expect(store.get(LINK)).toBe("new@test.com");
    expect(expiring.has(LINK)).toBe(true);
  });

  it("이메일을 바꿔 한 번 로그인해 역참조만 기록 없는 새 이메일이면, 정지할 때 되돌려 적어 새 이메일로도 막힌다", async () => {
    await join();
    kakaoUser.kakao_account.email = "new@test.com";
    expect((await call(login, CODE)).status).toBe(200);
    expect(store.get(LINK)).toBe("new@test.com");
    expect(store.has("user:new@test.com")).toBe(false);

    expect((await decide("force-logout")).status).toBe(200);
    expect(store.get(LINK)).toBe(EMAIL);
    expect(expiring.has(LINK)).toBe(false);
    passTime();
    for (let i = 0; i < 2; i++) expect((await call(login, CODE)).status).toBe(403);
    expect(store.has("user:new@test.com")).toBe(false);
  });

  /** 심사가 기록을 정지로 저장한 뒤, 역참조를 적기 직전에 끼어든다 */
  const beforeLinkWrite = (step: () => Promise<void>) => {
    hooks.beforeSet = async () => void (hooks.beforeSet = step);
  };

  it("정지를 저장한 바로 뒤 탈퇴 삭제가 끝나면, 방금 적은 역참조를 지워 남는 것이 없다", async () => {
    await join();
    beforeLinkWrite(async () => {
      for (const key of [`user:${EMAIL}`, LINK, "users:approved", "users:suspended", "users:consent_marketing"]) store.delete(key);
    });
    expect((await decide("force-logout")).status).toBe(200);
    store.delete("user:admin@test.com");
    expect(remaining()).toEqual([]);
  });

  it("되지울 때 역참조가 이미 다른 이메일로 바뀌었으면 건드리지 않는다", async () => {
    await join();
    beforeLinkWrite(async () => {
      store.delete(`user:${EMAIL}`);
      // 심사가 적은 뒤 회원 기록을 다시 읽는 사이 새 이메일로 다시 가입했다
      hooks.afterUserGet = async () => void store.set(LINK, "new@test.com");
    });
    expect((await decide("force-logout")).status).toBe(200);
    expect(store.get(LINK)).toBe("new@test.com");
  });

  it("다시 승인하면 역참조는 건드리지 않고, 다음 로그인이 90일 만료를 다시 건다", async () => {
    await join();
    await decide("force-logout");
    vi.clearAllMocks();
    expect((await decide("approve")).status).toBe(200);
    for (const fn of [kv.get, kv.set, kv.persist]) {
      expect(fn.mock.calls.filter(([key]) => key.startsWith("kakao:"))).toEqual([]);
    }
    expect(expiring.has(LINK)).toBe(false);

    expect((await call(login, CODE)).status).toBe(200);
    expect(kv.set).toHaveBeenCalledWith(LINK, EMAIL, { ex: 90 * 24 * 60 * 60 });
    expect(expiring.has(LINK)).toBe(true);
  });
});

describe("탈퇴와 겹친 동의 저장", () => {
  it.each([true, false])("동의(%s)가 기록을 읽은 뒤 탈퇴가 끝나도 지운 회원이 되살아나지 않는다", async (value) => {
    const t = await join();
    hooks.beforeSet = async () => {
      expect((await call(leave, { ...CODE, ...t })).status).toBe(200);
      // 동의 저장의 집합 넣기가 탈퇴 삭제보다 늦게 도착한 경우
      if (value) await kv.sadd("users:consent_marketing", EMAIL);
    };
    const other = createToken({ email: EMAIL });
    const r = await call(consent, { token: other, consent: value });
    expect(r.status).toBe(404);
    expect(remaining()).toEqual([]);
  });
});
