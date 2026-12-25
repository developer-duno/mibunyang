import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "crypto";

const mockMaybeSingle = vi.fn();
const mockFindEq = vi.fn(() => ({ maybeSingle: mockMaybeSingle }));
const mockSelect = vi.fn(() => ({ eq: mockFindEq }));
const mockDeleteEq = vi.fn();
const mockDelete = vi.fn(() => ({ eq: mockDeleteEq }));
const mockUpdate = vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) }));
const mockUpsert = vi.fn().mockResolvedValue({ error: null });
const mockFrom = vi.fn((table) => {
  if (table === "subscribers") {
    return { select: mockSelect, delete: mockDelete, update: mockUpdate, upsert: mockUpsert };
  }
  return {};
});

vi.mock("./_lib/supabase.js", () => ({
  getMibuyangSupabase: vi.fn(() => ({ from: mockFrom })),
}));

vi.mock("./_lib/rateLimit.js", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ limited: false }),
}));

const { default: handlerImport, normalizeToE164, stopSignature } = await import("./subscribers.js");
const { checkRateLimit } = await import("./_lib/rateLimit.js");
const handler = handlerImport as any;

function makeRes() {
  return { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), setHeader: vi.fn(), end: vi.fn() } as any;
}

const SECRET = "test-opt-out-secret";
// 파이썬 hmac 으로 따로 셈한 값 — scripts/notify-subscribers.test.mjs 도 같은 값으로 잠근다(한쪽만 바뀌면 문자 속 주소가 전부 죽는다)
const STOP_42 = "42-2c232893106d9eacef05196f64d3909f";

async function callDelete(body: unknown) {
  const res = makeRes();
  await handler({ method: "DELETE", headers: {}, body }, res);
  return res;
}

beforeEach(() => {
  process.env.SUBSCRIBERS_OPT_OUT_SECRET = SECRET;
  vi.clearAllMocks();
  mockMaybeSingle.mockResolvedValue({ data: { phone: "+821000000000" }, error: null });
  mockDeleteEq.mockResolvedValue({ error: null });
  mockUpsert.mockResolvedValue({ error: null });
  (checkRateLimit as any).mockResolvedValue({ limited: false });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.SUBSCRIBERS_OPT_OUT_SECRET;
});

describe("subscribers DELETE — 문자 속 주소로 거부", () => {
  it("서명 = 고정 값(발송기와 같은 식)", () => {
    expect(`42-${stopSignature(SECRET, "42")}`).toBe(STOP_42);
  });

  it("맞는 주소면 같은 번호의 신청을 표시가 아니라 정말 지우고 처리 시각을 준다", async () => {
    const res = await callDelete({ token: STOP_42 });
    expect(mockFindEq).toHaveBeenCalledWith("id", "42");
    expect(mockDeleteEq).toHaveBeenCalledWith("phone", "+821000000000");
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    const body = res.json.mock.calls[0][0];
    expect(body.ok).toBe(true);
    expect(Math.abs(Date.now() - Date.parse(body.processed_at))).toBeLessThan(60_000);
    expect(JSON.stringify(body)).not.toContain("0000000"); // 번호를 돌려주지 않는다
  });

  it("다른 신청 번호에 그 서명을 붙이면 401 — 지우지 않는다", async () => {
    const res = await callDelete({ token: STOP_42.replace("42-", "43-") });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "42", "42-zz", `${STOP_42}0`, `a${STOP_42}`, 42, { $gt: "" }])("꼴이 틀린 주소(%j)는 400", async (token) => {
    const res = await callDelete({ token });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: "bad_link" }));
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("옛 방식(전화번호 + 서명)은 받지 않는다", async () => {
    const token = crypto.createHmac("sha256", SECRET).update("+821000000000").digest("hex");
    const res = await callDelete({ phone: "010-0000-0000", token });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("이미 지워진 신청은 404 gone", async () => {
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    const res = await callDelete({ token: STOP_42 });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: "gone" }));
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("찾기·지우기가 실패하면 500 (지웠다고 말하지 않는다)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockMaybeSingle.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    expect((await callDelete({ token: STOP_42 })).status).toHaveBeenCalledWith(500);
    mockDeleteEq.mockResolvedValueOnce({ error: { message: "x" } });
    expect((await callDelete({ token: STOP_42 })).status).toHaveBeenCalledWith(500);
  });

  it.each([undefined, ""])("비밀값이 없거나 비면(%j) 500 — 빈 비밀값으로 만든 서명도 안 통한다", async (secret) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    if (secret === undefined) delete process.env.SUBSCRIBERS_OPT_OUT_SECRET;
    else process.env.SUBSCRIBERS_OPT_OUT_SECRET = secret;
    const res = await callDelete({ token: `42-${stopSignature("", "42")}` });
    expect(res.status).toHaveBeenCalledWith(500);
    expect(mockFrom).not.toHaveBeenCalled();
  });
});

describe("subscribers POST signup", () => {
  it("subscribes with normalized phone and restores opt-in state", async () => {
    const res = makeRes();

    await handler({
      method: "POST",
      headers: {},
      body: {
        phone: "010-1234-5678",
        region: " 서울특별시 ",
        gu: " 강동구 ",
        apartment_id: "apt-123",
        consent: true,
        ad_consent: true,
      },
    }, res);

    expect(mockFrom).toHaveBeenCalledWith("subscribers");
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "+821012345678",
        region: "서울특별시",
        gu: "강동구",
        apartment_id: "apt-123",
        consent_at: expect.any(String),
        consent_source: "upcoming-page-ad-v1",
        opt_out_at: null,
      }),
      { onConflict: "phone,region_key,gu_key,apartment_key" }
    );
    expect(res.status).toHaveBeenCalledWith(200);
    // 화면이 보여 줄 동의 시각 = 저장한 시각 그대로
    const saved = (mockUpsert.mock.calls[0] as any)[0].consent_at;
    expect(res.json).toHaveBeenCalledWith({ ok: true, consent_at: saved });
  });

  it.each([
    [{ consent: false, ad_consent: true }, "개인정보"],
    [{ consent: true }, "광고성 정보"],
    [{ consent: true, ad_consent: false }, "광고성 정보"],
    [{ consent: true, ad_consent: "true" }, "광고성 정보"],
  ])("동의 둘 중 하나라도 true 가 아니면 400 — %j", async (consents, word) => {
    const res = makeRes();

    await handler({
      method: "POST",
      headers: {},
      body: { phone: "010-1234-5678", ...consents },
    }, res);
    expect(res.json).toHaveBeenCalledWith({ ok: false, error: expect.stringContaining(word) });

    expect(mockUpsert).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it.each([
    ["옛 화면의 region:null", { region: null, gu: null, apartment_id: null }],
    ["칸 자체가 없음", {}],
    ["빈 글자", { region: "  ", apartment_id: "" }],
    ["시군구만 있음", { gu: "강동구" }],
  ])("지역도 단지도 없으면 400 — 전국으로 받지 않는다(%s)", async (_n, scope) => {
    const res = makeRes();
    await handler({
      method: "POST",
      headers: {},
      body: { phone: "010-0000-0000", consent: true, ad_consent: true, ...scope },
    }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ ok: false, error: "관심 지역을 골라 주세요" });
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it.each([
    ["010 뒤 7자리(하이픈)", "010-000-0001", null],
    ["010 뒤 7자리", "0100000001", null],
    ["010 뒤 9자리", "010000000011", null],
    ["010 뒤 8자리", "01000000001", "+821000000001"],
    ["011 뒤 7자리", "011-000-0001", "+82110000001"],
    ["011 뒤 8자리", "01100000001", "+821100000001"],
    ["019 뒤 7자리", "0190000001", "+82190000001"],
  ])("번호 자릿수 — %s (%s)", async (_n, phone, saved) => {
    const res = makeRes();
    await handler({
      method: "POST",
      headers: {},
      body: { phone, region: "전국", consent: true, ad_consent: true },
    }, res);
    if (saved) {
      expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ phone: saved }), expect.anything());
      expect(res.status).toHaveBeenCalledWith(200);
    } else {
      expect(mockUpsert).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ ok: false, error: "올바른 휴대폰 번호를 입력해주세요" });
    }
  });

  it("단지만 있으면 지역 없이도 받는다", async () => {
    const res = makeRes();
    await handler({
      method: "POST",
      headers: {},
      body: { phone: "010-0000-0000", region: null, apartment_id: "ap-1", consent: true, ad_consent: true },
    }, res);
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ region: null, apartment_id: "ap-1" }), expect.anything());
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("「전국」을 고르면 지금처럼 region = null 로 저장한다", async () => {
    const res = makeRes();

    await handler({
      method: "POST",
      headers: {},
      body: { phone: "01012345678", region: "전국", consent: true, ad_consent: true },
    }, res);

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "+821012345678",
        region: null,
        gu: null,
        apartment_id: null,
      }),
      { onConflict: "phone,region_key,gu_key,apartment_key" }
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it("returns 429 when subscriber rate limit is exceeded", async () => {
    (checkRateLimit as any).mockResolvedValueOnce({ limited: true, retryAfter: 300 });
    const res = makeRes();

    await handler({
      method: "POST",
      headers: {},
      body: { phone: "010-1234-5678", consent: true, ad_consent: true },
    }, res);

    expect(checkRateLimit).toHaveBeenCalledWith(expect.objectContaining({ method: "POST" }), "subscribers");
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", "300");
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(429);
  });

  it("거부 단추는 신청과 따로 센다 — 신청 횟수가 찼어도 거부는 된다", async () => {
    (checkRateLimit as any).mockImplementation(async (_req: unknown, key: string) =>
      key === "subscribers" ? { limited: true, retryAfter: 300 } : { limited: false });
    const res = makeRes();
    await handler({ method: "DELETE", headers: {}, body: { token: "틀린 주소" } }, res);
    expect(checkRateLimit).toHaveBeenLastCalledWith(expect.objectContaining({ method: "DELETE" }), "subscribers_stop");
    expect(res.status).toHaveBeenCalledWith(400); // 429 가 아니라 거부 처리까지 갔다
  });
});

describe("normalizeToE164", () => {
  it("normalizes 010-1234-5678", () => {
    expect(normalizeToE164("010-1234-5678")).toBe("+821012345678");
  });

  it("normalizes 01012345678", () => {
    expect(normalizeToE164("01012345678")).toBe("+821012345678");
  });

  it("normalizes 010 1234 5678", () => {
    expect(normalizeToE164("010 1234 5678")).toBe("+821012345678");
  });

  it("normalizes legacy 011 numbers", () => {
    expect(normalizeToE164("011-123-4567")).toBe("+82111234567");
  });

  it("normalizes legacy 019 numbers", () => {
    expect(normalizeToE164("019-1234-5678")).toBe("+821912345678");
  });

  it("rejects landline numbers", () => {
    expect(normalizeToE164("02-123-4567")).toBeNull();
  });

  it("rejects empty strings", () => {
    expect(normalizeToE164("")).toBeNull();
  });

  it("rejects null", () => {
    expect(normalizeToE164(null as any)).toBeNull();
  });

  it("rejects non-strings", () => {
    expect(normalizeToE164(1012345678 as any)).toBeNull();
  });

  it("rejects foreign numbers", () => {
    expect(normalizeToE164("+1-234-567-8900")).toBeNull();
  });

  it("010 은 뒤 8자리가 아니면 거절 — 한 자리 빠진 번호", () => {
    expect(normalizeToE164("010-000-0001")).toBeNull();
  });

  it("rejects too-short numbers", () => {
    expect(normalizeToE164("010-12-34")).toBeNull();
  });
});
