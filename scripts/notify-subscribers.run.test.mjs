// @ts-check
/**
 * 분양 알림 발송기의 한 회차를 통째로 돌려 본다(2u 세션578) — 가짜 DB + 가짜 통신. 솔라피·텔레그램·DB 는 부르지 않는다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeFakeSupabase } from "./_fake-supabase.mjs";

const h = vi.hoisted(() => ({ sb: /** @type {any} */ (null), runs: /** @type {any[]} */ ([]), telegram: /** @type {string[]} */ ([]) }));

vi.mock("./collectors/_shared.mjs", async (importActual) => ({
  .../** @type {any} */ (await importActual()),
  loadEnv: () => {},
  getSupabase: () => h.sb,
  recordCollectorRun: async (/** @type {string} */ _c, /** @type {any} */ r) => { h.runs.push(r); },
  log: () => {},
  logError: () => {},
}));
vi.mock("./notify-telegram.mjs", () => ({
  sendTelegram: async (/** @type {string} */ t) => { h.telegram.push(t); return { sent: true }; },
}));

const { main, AD_CONSENT_SOURCE } = await import("./notify-subscribers.mjs");

/** @param {number} id @param {string} phone @param {Record<string, any>} [o] */
const sub = (id, phone, o = {}) => ({
  id, phone, region: null, gu: null, apartment_id: null, opt_out_at: null,
  consent_source: AD_CONSENT_SOURCE, consent_at: "2026-12-20T00:00:00Z", ...o,
});
const A = "+821000000001";
const B = "+821000000002";
const C = "+821000000003";

/** @param {any[]} subs @param {any[]} [logs] 있던 발송 기록 */
function fakeDb(subs, logs = []) {
  const subscribers = makeFakeSupabase(subs);
  const others = /** @type {Record<string, any>} */ ({
    presale_schedule_official: makeFakeSupabase(/** @type {any} */ ([{
      id: 1, apartment_id: "ah-1", house_manage_no: "2026000001",
      special_receipt_bgnde: "2026-12-29", general_rank1_bgnde: null, pblanc_url: "https://www.applyhome.co.kr/x",
    }])),
    apartments: makeFakeSupabase(/** @type {any} */ ([{ id: "ah-1", name: "예시마을 1단지", region: "서울", complex_key: "K" }])),
  });
  /** @type {any[]} */
  let logRows = [...logs];
  const alive = () => new Set(subscribers.snapshot().map((r) => r.id));
  return {
    from: (/** @type {string} */ t) => {
      if (t === "subscribers") return subscribers.from(t);
      if (t !== "notification_logs") return others[t].from(t);
      logRows = logRows.filter((l) => alive().has(l.subscriber_id)); // ON DELETE CASCADE
      return {
        select: () => makeFakeSupabase(/** @type {any} */ (logRows)).from(t).select("*"),
        upsert: async (/** @type {any[]} */ rows) => {
          if (rows.some((r) => !alive().has(r.subscriber_id))) return { error: { message: "FK 위반" } };
          for (const r of rows) {
            logRows = logRows.filter((l) => l.subscriber_id !== r.subscriber_id || l.house_manage_no !== r.house_manage_no);
            logRows.push({ id: r.subscriber_id, ...r });
          }
          return { error: null };
        },
      };
    },
    ids: () => subscribers.snapshot().map((r) => r.id),
    logs: () => logRows.filter((l) => alive().has(l.subscriber_id)).map((l) => [l.subscriber_id, l.channel, l.status]),
    logRows: () => logRows,
  };
}

/** 솔라피 응답 꼴(공식 문서 예시) @param {string} code */
const solapi = (code) => ({
  status: 200,
  json: async () => (code === "2000"
    ? { failedMessageList: [], messageList: [{ messageId: "M", statusCode: "2000", statusMessage: "정상 접수" }] }
    : { failedMessageList: [{ to: "x", statusCode: code, statusMessage: "사유" }], messageList: [] }),
});
const fetchMock = vi.fn();
/** 보낸 문자들 */
const sentTo = () => fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).messages[0].to);

/** main 을 돌리고 끝 코드를 돌려준다 @param {string[]} argv */
async function run(argv) {
  try {
    await main(argv);
    return 0;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("exit ")) return Number(e.message.slice(5));
    throw e;
  }
}

beforeEach(() => {
  h.runs = [];
  h.telegram = [];
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T14:00:00+09:00") });
  for (const [k, v] of Object.entries({
    SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_KEY: "x", NOTIFY_LIVE_ON: "true",
    SOLAPI_API_KEY: "KEY", SOLAPI_API_SECRET: "SECRET", SOLAPI_SENDER: "010-0000-0000",
    SUBSCRIBERS_OPT_OUT_SECRET: "test-opt-out-secret", NOTIFY_TEST_PHONE: "010-0000-0009",
  })) vi.stubEnv(k, v);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("실발송 회차", () => {
  it("솔라피가 받아 주면 sent — 보내는 내용이 공식 꼴과 같다", async () => {
    h.sb = fakeDb([sub(42, A)]);
    fetchMock.mockResolvedValue(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(h.sb.logs()).toEqual([[42, "sms", "sent"]]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.solapi.com/messages/v4/send-many/fast");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toMatch(
      /^HMAC-SHA256 apiKey=KEY, date=2026-12-25T05:00:00\.000Z, salt=[0-9a-f]{32}, signature=[0-9a-f]{64}$/,
    );
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      messages: [{ to: "01000000001", from: "01000000000", type: "LMS", subject: "(광고) 미분양아파트 청약 알림" }],
      allowDuplicates: false,
      showMessageList: true,
    });
    expect(body.messages[0].text).toContain("https://미분양아파트.com/stop/42-2c232893106d9eacef05196f64d3909f");
    expect(body.messages[0].text).toContain("12월 29일(화)");
  });

  it("거절되면 failed + 사유, 다음 사람은 계속 보낸다", async () => {
    h.sb = fakeDb([sub(1, A), sub(2, B)]);
    fetchMock.mockResolvedValueOnce(solapi("1062")).mockResolvedValueOnce(solapi("2000"));
    expect(await run(["--live"])).toBe(1);
    expect(h.sb.logs()).toEqual([[1, "sms", "failed"], [2, "sms", "sent"]]);
    expect(h.sb.logRows()[0].fail_reason).toBe("1062 사유");
  });

  it("080 거부 번호면 그 번호의 신청을 모두 지우고, 기록도 남지 않는다", async () => {
    h.sb = fakeDb([sub(1, A), sub(2, A, { region: "부산광역시" }), sub(3, B)]);
    fetchMock.mockResolvedValueOnce(solapi("2061")).mockResolvedValueOnce(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(h.sb.ids()).toEqual([3]);
    expect(h.sb.logs()).toEqual([[3, "sms", "sent"]]);
    expect(h.telegram.at(-1)).toContain("080 거부로 삭제 1");
  });

  it.each(["1030", "2230"])("잔액 부족(%s)이면 회차를 멈추고 알린다 — 남은 사람은 시도한 적이 없는 채로 남는다", async (code) => {
    h.sb = fakeDb([sub(1, A), sub(2, B), sub(3, C)]);
    fetchMock.mockResolvedValueOnce(solapi("2000")).mockResolvedValueOnce(solapi(code));
    expect(await run(["--live"])).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(h.sb.logs()).toEqual([[1, "sms", "sent"], [2, "sms", "failed"]]);
    expect(h.telegram.some((t) => t.includes("멈춤") && t.includes("잔액 부족"))).toBe(true);
    expect(h.runs[0].errorMessage).toContain("잔액 부족");
  });

  it("시간이 넘으면 failed 로 적고, 그 회차에도 다음 회차에도 다시 보내지 않는다", async () => {
    h.sb = fakeDb([sub(1, A)]);
    fetchMock.mockRejectedValue(new DOMException("timeout", "TimeoutError"));
    expect(await run(["--live"])).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.sb.logs()).toEqual([[1, "sms", "failed"]]);
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("옛 동의·2년 지난 동의는 보내지 않고 뺀 수를 남긴다", async () => {
    h.sb = fakeDb([
      sub(1, A), sub(2, B, { consent_source: "upcoming-page" }), sub(3, C, { consent_at: "2024-12-25T04:59:59Z" }),
    ]);
    fetchMock.mockResolvedValue(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000001"]);
    expect(h.runs[0].errorMessage).toBe("보낼 수 없어 뺀 신청 — 광고 동의 없음 1 · 동의 2년 지남 1");
    expect(h.telegram.at(-1)).toContain("광고 동의 없음 1 · 동의 2년 지남 1");
  });

  it("남은 사람이 없어도 뺀 수는 남긴다", async () => {
    h.sb = fakeDb([sub(2, B, { consent_source: "upcoming-page" })]);
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.runs[0].errorMessage).toContain("광고 동의 없음 1");
  });

  it.each([["스위치", { NOTIFY_LIVE_ON: "" }], ["거부 비밀값", { SUBSCRIBERS_OPT_OUT_SECRET: "" }], ["솔라피 열쇠", { SOLAPI_API_KEY: "" }]])(
    "%s 가 없으면 --live 여도 보내지 않고 모의 기록만", async (_n, env) => {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      h.sb = fakeDb([sub(1, A)]);
      expect(await run(["--live"])).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(h.sb.logs()).toEqual([[1, "dry_run", "dry_run"]]);
    });

  it("밤에는 보내지 않는다", async () => {
    vi.setSystemTime(new Date("2026-12-25T21:00:00+09:00"));
    h.sb = fakeDb([sub(1, A)]);
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.sb.logs()).toEqual([]);
  });

  it("보내는 도중 밤 9시가 되면 거기서 멈춘다", async () => {
    vi.setSystemTime(new Date("2026-12-25T20:59:59+09:00"));
    h.sb = fakeDb([sub(1, A), sub(2, B)]);
    fetchMock.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-12-25T21:00:01+09:00"));
      return solapi("2000");
    });
    expect(await run(["--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000001"]);
    expect(h.sb.logs()).toEqual([[1, "sms", "sent"]]);
  });
});

describe("시험 문자 한 통(--test)", () => {
  beforeEach(() => {
    h.sb = { from: () => { throw new Error("시험 문자는 DB 를 건드리지 않는다"); } };
  });

  it("스위치가 꺼져 있어도 시험 번호로 한 통만, DB 는 안 건드린다", async () => {
    vi.stubEnv("NOTIFY_LIVE_ON", "");
    vi.stubEnv("SUPABASE_URL", "");
    fetchMock.mockResolvedValue(solapi("2000"));
    expect(await run(["--test", "--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000009"]);
    const text = JSON.parse(fetchMock.mock.calls[0][1].body).messages[0].text;
    expect(text.split("\n")[0]).toBe("(광고) 미분양아파트");
    expect(text).toMatch(/\/stop\/0-[0-9a-f]{32}\n/);
    expect(h.runs).toEqual([]);
  });

  it.each(["SOLAPI_API_KEY", "SOLAPI_API_SECRET", "SOLAPI_SENDER", "NOTIFY_TEST_PHONE", "SUBSCRIBERS_OPT_OUT_SECRET"])(
    "%s 가 없으면 보내지 않고 실패로 끝난다", async (key) => {
      vi.stubEnv(key, "");
      expect(await run(["--test"])).toBe(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });

  it("밤에는 시험 문자도 보내지 않는다", async () => {
    vi.setSystemTime(new Date("2026-12-26T07:59:00+09:00"));
    expect(await run(["--test"])).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("--dry-run 을 같이 주면 글만 보여 주고 보내지 않는다", async () => {
    expect(await run(["--test", "--dry-run"])).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("솔라피가 거절하면 실패로 끝난다", async () => {
    fetchMock.mockResolvedValue(solapi("1062"));
    expect(await run(["--test"])).toBe(1);
  });
});
