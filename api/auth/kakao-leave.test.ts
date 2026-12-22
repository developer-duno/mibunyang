// @vitest-environment node
/**
 * auth/kakao-leave.ts 테스트 — 회원 탈퇴 (2u 세션571)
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
  set: vi.fn(async (key: string, value: any, opts?: { xx?: boolean }) => {
    const before = hooks.beforeSet;
    hooks.beforeSet = null;
    await before?.();
    if (opts?.xx && !store.has(key)) return null;
    store.set(key, clone(value));
    return "OK";
  }),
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
    // 로그인이 전화번호를 채우며 새 이메일로 옮겨 적은 기록도 정지 상태다 (새 회원이 아니다)
    expect(store.get("user:third@test.com").status).toBe("suspended");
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
