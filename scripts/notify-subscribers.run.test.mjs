// @ts-check
/**
 * 분양 알림 발송기의 한 회차를 통째로 돌려 본다(그집얼마 세션578) — 가짜 DB + 가짜 통신. 솔라피·텔레그램·DB 는 부르지 않는다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeFakeSupabase } from "./_fake-supabase.mjs";

const h = vi.hoisted(() => ({ sb: /** @type {any} */ (null), runs: /** @type {any[]} */ ([]), telegram: /** @type {string[]} */ ([]), ports: /** @type {Set<number>} */ (new Set()), lockError: "" }));

vi.mock("./collectors/_shared.mjs", async (importActual) => ({
  .../** @type {any} */ (await importActual()),
  loadEnv: () => {},
  getSupabase: () => h.sb,
  recordCollectorRun: async (/** @type {string} */ _c, /** @type {any} */ r) => { h.runs.push(r); },
  log: () => {},
  logError: () => {},
}));
// 진짜 포트는 안 쥔다 — 한 컴퓨터에서 여러 시험이 같이 돌면 서로 막는다. 진짜로 쥐는 것은 notify-subscribers.mac.test.mjs
vi.mock("node:net", () => ({
  createServer: () => {
    /** @type {Record<string, (e: any) => void>} */
    const on = {};
    let mine = 0;
    return {
      once: (/** @type {string} */ ev, /** @type {(e: any) => void} */ fn) => { on[ev] = fn; },
      listen: (/** @type {number} */ port, /** @type {string} */ _host, /** @type {() => void} */ ready) => {
        const code = h.lockError || (h.ports.has(port) ? "EADDRINUSE" : "");
        if (code) { on.error(Object.assign(new Error(code), { code })); return; }
        h.ports.add(mine = port);
        ready();
      },
      unref: () => {},
      close: (/** @type {() => void} */ done) => { h.ports.delete(mine); done(); },
    };
  },
}));
vi.mock("./notify-telegram.mjs", () => ({
  sendTelegram: async (/** @type {string} */ t) => { h.telegram.push(t); return { sent: true }; },
}));

const { main, reportCrash, AD_CONSENT_SOURCE } = await import("./notify-subscribers.mjs");

/** @param {number} id @param {string} phone @param {Record<string, any>} [o] */
const sub = (id, phone, o = {}) => ({
  id, phone, region: null, gu: null, apartment_id: null, opt_out_at: null,
  consent_source: AD_CONSENT_SOURCE, consent_at: "2026-12-20T00:00:00Z", ...o,
});
const A = "+821000000001";
const B = "+821000000002";
const C = "+821000000003";

/** @param {Record<string, any>} [o] */
const notice = (o = {}) => ({
  id: 1, apartment_id: "ah-1", house_manage_no: "2026000001",
  special_receipt_bgnde: "2026-12-29", general_rank1_bgnde: null, pblanc_url: "https://www.applyhome.co.kr/x", ...o,
});
const apt = (/** @type {string} */ id, region = "서울") => ({ id, name: `예시마을 ${id}`, region, complex_key: id });

/**
 * @param {any[]} subs
 * @param {{ notices?: any[], apts?: any[], logs?: any[], subsOpts?: any, onApartments?: () => void }} [o]
 *   logs = 있던 발송 기록 · onApartments = 신청을 읽은 뒤·보내기 전에 끼어드는 일
 */
function fakeDb(subs, { notices = [notice()], apts = [apt("ah-1"), apt("ah-2")], logs = [], subsOpts = {}, onApartments } = {}) {
  const subscribers = makeFakeSupabase(subs, subsOpts);
  const others = /** @type {Record<string, any>} */ ({
    presale_schedule_official: makeFakeSupabase(/** @type {any} */ (notices)),
    apartments: makeFakeSupabase(/** @type {any} */ (apts)),
  });
  /** @type {any[]} */
  let logRows = [...logs];
  const alive = () => new Set(subscribers.snapshot().map((r) => r.id));
  return {
    from: (/** @type {string} */ t) => {
      if (t === "subscribers") return subscribers.from(t);
      if (t === "apartments") onApartments?.();
      if (t !== "notification_logs") return others[t].from(t);
      logRows = logRows.filter((l) => alive().has(l.subscriber_id)); // ON DELETE CASCADE
      return {
        // 진짜처럼 달라고 한 칸만 준다 — 칸을 빠뜨리고 읽으면 시험이 알게
        select: (/** @type {string} */ cols) => makeFakeSupabase(/** @type {any} */ (logRows.map((l) =>
          Object.fromEntries(cols.split(",").map((c) => [c.trim(), l[c.trim()]]))))).from(t).select("*"),
        upsert: async (/** @type {any[]} */ rows) => {
          if (rows.some((r) => !alive().has(r.subscriber_id))) return { error: { message: "FK 위반" } };
          // 진짜 표와 같게: UNIQUE 4칸이 같으면 고치고, 한 문장에 같은 열쇠가 두 번이면 거절한다
          const key = (/** @type {any} */ r) => [r.subscriber_id, r.apartment_id, r.house_manage_no, r.event_type].join("|");
          if (new Set(rows.map(key)).size < rows.length) return { error: { message: "ON CONFLICT 같은 행 두 번" } };
          for (const r of rows) {
            const old = logRows.find((l) => key(l) === key(r));
            if (old) Object.assign(old, r);
            else logRows.push({ id: logRows.length + 1, created_at: new Date().toISOString(), ...r }); // DEFAULT NOW()
          }
          return { error: null };
        },
      };
    },
    update: (/** @type {Record<string, any>} */ v, /** @type {number} */ id) => subscribers.from("subscribers").update(v).in("id", [id]),
    ids: () => subscribers.snapshot().map((r) => r.id),
    subs: () => subscribers.snapshot(),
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
/** 문자 보내기 창구 */
const fetchMock = vi.fn();
/** 조회 창구 둘(080 거부 목록 · 잔액) — 부른 주소가 lookups 에 남는다 */
/** @type {string[]} */
let lookups = [];
/** @type {Array<any>} 거부 목록의 쪽들. 숫자 = HTTP 오류 */
let blackPages = [];
/** @type {any} 잔액 답. 숫자 = HTTP 오류 */
let balanceReply = {};
/** 거부 목록 한 쪽(공식 문서 예시 꼴) @param {string[]} phones @param {string|null} [nextKey] */
const blackPage = (phones, nextKey = null) => ({
  startKey: null, nextKey, limit: 20,
  blackList: phones.map((p) => ({
    handleKey: "IM01BL", type: "DENIAL", senderNumber: "01000000000", recipientNumber: p,
    dateCreated: "2026-12-20T14:00:00.000Z", dateUpdated: "2026-12-20T14:00:00.000Z",
  })),
});
const reply = (/** @type {any} */ v) => (typeof v === "number"
  ? { status: v, json: async () => ({ errorCode: "InternalError", blackList: [], balance: 1e9 }) } // 본문이 멀쩡해 보여도 오류는 오류
  : { status: 200, json: async () => v });
const fakeFetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
  const u = new URL(String(url));
  if (u.pathname === "/iam/v1/black") {
    lookups.push(String(url));
    return reply(blackPages[lookups.filter((l) => l.includes("/black")).length - 1]);
  }
  if (u.pathname === "/cash/v1/balance") { lookups.push(String(url)); return reply(balanceReply); }
  return fetchMock(url, init);
};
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
  h.ports.clear();
  h.lockError = "";
  fetchMock.mockReset();
  lookups = [];
  blackPages = Array(9).fill(blackPage([]));
  balanceReply = { balance: 240000, point: 3000, deposit: 0 };
  vi.stubGlobal("fetch", fakeFetch);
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

  it("솔라피가 받지 않으면 failed + 받지 않았다는 사유, 다음 사람은 계속 보낸다", async () => {
    h.sb = fakeDb([sub(1, A), sub(2, B)]);
    fetchMock.mockResolvedValueOnce(solapi("1062")).mockResolvedValueOnce(solapi("2000"));
    expect(await run(["--live"])).toBe(1);
    expect(h.sb.logs()).toEqual([[1, "sms", "failed"], [2, "sms", "sent"]]);
    expect(h.sb.logRows()[0].fail_reason).toBe("접수 안 됨: 1062 사유");
  });

  it("080 거부 번호면 그 번호의 신청을 모두 지우고, 기록도 남지 않는다", async () => {
    h.sb = fakeDb([sub(1, A), sub(2, A, { region: "부산광역시" }), sub(3, B)]);
    fetchMock.mockResolvedValueOnce(solapi("2061")).mockResolvedValueOnce(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(h.sb.ids()).toEqual([3]);
    expect(h.sb.logs()).toEqual([[3, "sms", "sent"]]);
    expect(h.telegram.at(-1)).toContain("080 거부로 삭제 2");
  });

  describe("한 번에 한 발송 회차만", () => {
    const six = Array.from({ length: 6 }, (_, i) => sub(i + 1, `+82100000000${i + 1}`));

    it("첫 회차가 보내는 중에 시작한 둘째는 0통으로 그만두고 알린다 — 같은 분께 두 통이 안 간다. 첫째가 끝나면 풀린다", async () => {
      h.sb = fakeDb(six);
      /** @type {Promise<number> | undefined} */
      let second;
      fetchMock.mockImplementation(async () => {
        second ??= run(["--live"]);
        await second;
        return solapi("2000");
      });
      expect(await run(["--live"])).toBe(0);
      expect(await second).toBe(1);
      expect(sentTo()).toHaveLength(6);
      expect(new Set(sentTo()).size).toBe(6);
      expect(h.telegram[0]).toContain("⏸ 분양알림을 시작하지 않음 — 다른 발송이 아직 도는 중");
      expect(h.runs).toHaveLength(1); // 둘째는 기록을 남기지 않는다 — 첫째의 결과를 덮지 않게
      expect(await run(["--live"])).toBe(0);
    });

    it("멈추거나 죽은 회차도 잠금을 남기지 않는다", async () => {
      h.sb = fakeDb([sub(1, A)]);
      fetchMock.mockResolvedValueOnce(solapi("1030"));
      expect(await run(["--live"])).toBe(1);
      expect(h.ports.size).toBe(0);
      h.sb = { from: () => { throw new Error("끊김"); } };
      await expect(run(["--live"])).rejects.toThrow("끊김");
      expect(h.ports.size).toBe(0);
    });

    it.each([["모의 회차", [], "true"], ["깃허브 점검", ["--dry-run"], "true"], ["스위치가 꺼진 회차", ["--live"], ""]])(
      "%s는 발송 중이어도 막히지 않는다", async (_n, argv, on) => {
        h.lockError = "EADDRINUSE";
        vi.stubEnv("NOTIFY_LIVE_ON", on);
        h.sb = fakeDb([sub(1, A)]);
        expect(await run(argv)).toBe(0);
        expect(fetchMock).not.toHaveBeenCalled();
      });

    it("겹치는지 확인조차 못 하면 보내지 않는다", async () => {
      h.lockError = "EACCES";
      h.sb = fakeDb([sub(1, A)]);
      expect(await run(["--live"])).toBe(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(lookups).toEqual([]);
      expect(h.telegram).toEqual([expect.stringContaining("겹치는지 확인하지 못했습니다(EACCES)")]);
    });
  });

  it("신청자가 적어 연속 실패로 멈추지 않아도 요약 글에 거절 까닭이 실린다", async () => {
    h.sb = fakeDb([sub(1, A), sub(2, B)]);
    fetchMock.mockResolvedValue({ status: 400, json: async () => ({ errorCode: "ValidationError" }) });
    expect(await run(["--live"])).toBe(1);
    expect(h.telegram).toHaveLength(1);
    expect(h.telegram[0]).toContain("실패 2통(마지막 까닭: HTTP 400 ValidationError)");
  });

  it("멈춤 글에 꺾쇠가 섞여도 빼고 보낸다 — 텔레그램이 글을 통째로 거절하지 않게", async () => {
    h.sb = fakeDb([sub(1, A)]);
    blackPages = [blackPage(["01000000001"])];
    const from = h.sb.from;
    h.sb.from = (/** @type {string} */ t) => (t === "subscribers"
      ? { delete: () => ({ in: () => ({ select: async () => ({ data: null, error: { message: "<html>502 & 끊김</html>" } }) }) }) }
      : from(t));
    expect(await run(["--live"])).toBe(1);
    expect(h.telegram).toHaveLength(1);
    expect(h.telegram[0]).toContain("신청 삭제 실패");
    expect(h.telegram[0]).not.toMatch(/[<>&]/);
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

  describe("솔라피가 보낸 곳의 인터넷 주소를 거절하면(HTTP 403) — 다시 시도하지 않고 멈추고, 텔레그램에 까닭이 읽힌다", () => {
    it.each([401, 403])("조회의 답이 HTTP %i 인데 글이 JSON 이 아니어도 까닭을 알리고 0통으로 멈춘다", async (status) => {
      h.sb = fakeDb([sub(1, A)]);
      vi.stubGlobal("fetch", async () => ({ status, json: async () => { throw new SyntaxError("Unexpected token <"); } }));
      expect(await run(["--live"])).toBe(1);
      expect(h.sb.logs()).toEqual([]);
      expect(h.telegram).toHaveLength(1);
      expect(h.telegram[0]).toContain(`수신거부 조회 · 잔액 조회)을 확인(HTTP ${status} 모르는 응답)`);
    });

    // 국외 차단의 답 = https://solapi.com/notices/post-a5fh2t 의 글자. 허용 IP 가 안 맞을 때의 errorCode 는 공지에 없어 아무 이름이나 넣는다
    const refuse = (/** @type {string} */ errorCode) => ({ status: 403, json: async () => ({
      errorCode, errorMessage: "전송자격인증제 및 법령 개정에 따라 해외 IP(192.0.2.1)에서는 문자 · RCS 발송을 이용할 수 없습니다.",
    }) });
    const cases = /** @type {Array<[string, string]>} */ ([
      ["OverseasAccessBlocked", "회원정보 → 해외 IP 발송 예외 허용"],
      ["RequestTimeTooSkewed", "맥미니의 시계가 틀려"], // https://solapi.com/developers/api/authentication-api-key
      ["모르는이름", "checkip.amazonaws.com 을 열면 지금 주소가 보입니다. 솔라피 콘솔의 「API Key 관리」 허용 IP"],
    ]);

    it.each(cases)("보낼 때 %s — 첫 사람에서 멈추고, 고친 뒤 다시 돌리면 둘 다 받는다", async (errorCode, why) => {
      h.sb = fakeDb([sub(1, A), sub(2, B)]);
      fetchMock.mockResolvedValueOnce(refuse(errorCode));
      expect(await run(["--live"])).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(h.telegram[0]).toContain("🚨 분양알림 멈춤");
      expect(h.telegram[0]).toContain(why);
      expect(h.telegram[0]).toContain(`HTTP 403 ${errorCode}`);
      expect(h.telegram.join()).not.toContain("192.0.2.1");
      expect(h.runs[0]).toMatchObject({ fail: 1 });
      fetchMock.mockResolvedValue(solapi("2000"));
      expect(await run(["--live"])).toBe(0);
      expect(h.sb.logs()).toEqual([[1, "sms", "sent"], [2, "sms", "sent"]]);
    });

    it.each(cases)("보내기 전 조회에서 %s — 0통으로 멈춘다", async (errorCode, why) => {
      const fallback = fakeFetch;
      for (const path of ["/iam/v1/black", "/cash/v1/balance"]) {
        h.telegram = [];
        h.sb = fakeDb([sub(1, A)]);
        vi.stubGlobal("fetch", async (/** @type {any} */ url, /** @type {any} */ init) =>
          (new URL(String(url)).pathname === path ? refuse(errorCode) : fallback(url, init)));
        expect(await run(["--live"])).toBe(1);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(h.telegram).toHaveLength(1);
        expect(h.telegram[0]).toContain("🚨 분양알림 멈춤");
        expect(h.telegram[0]).toContain(why);
      }
    });
  });

  it("예상 못 한 오류로 죽어도 텔레그램으로 알린다 — 꺾쇠는 빼서 텔레그램이 거절하지 않게", async () => {
    await reportCrash(new Error("notification_logs upsert 실패: <html>502</html>"), ["--live"]);
    expect(h.telegram).toHaveLength(1);
    expect(h.telegram[0]).toContain("🚨 분양알림이 도중에 멈춤");
    expect(h.telegram[0]).toContain("notification_logs upsert 실패");
    expect(h.telegram[0]).not.toMatch(/[<>&]/);
    expect(h.telegram[0]).toContain("일부만 나갔을 수 있습니다");
  });

  it.each([
    ["스위치가 꺼진 회차", ["--live"], ""],
    ["깃허브 점검", ["--dry-run"], "true"],
    ["점검 인자가 같이 온 회차", ["--live", "--dry-run"], "true"],
  ])("%s가 죽으면 나갔을 수 있다고 말하지 않는다", async (_n, argv, on) => {
    vi.stubEnv("NOTIFY_LIVE_ON", on);
    await reportCrash(new Error("끊김"), argv);
    expect(h.telegram).toHaveLength(1);
    expect(h.telegram[0]).toContain("문자를 보내지 않는 회차였습니다");
    expect(h.telegram[0]).not.toContain("나갔을 수");
  });

  it.each(["SUPABASE_URL", "SUPABASE_SERVICE_KEY"])("%s 가 없어 시작도 못 하면 텔레그램으로 알리고 멈춘다", async (name) => {
    vi.stubEnv(name, "");
    h.sb = fakeDb([sub(1, A)]);
    expect(await run(["--live"])).toBe(1);
    expect(h.telegram).toHaveLength(1);
    expect(h.telegram[0]).toContain("🚨 분양알림을 시작하지 못함");
    expect(lookups).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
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

  it.each([
    ["스위치", { NOTIFY_LIVE_ON: "" }, 1], // 080 거부 목록만 묻는다(잔액은 안 묻는다)
    ["거부 비밀값", { SUBSCRIBERS_OPT_OUT_SECRET: "" }, 0],
    ["솔라피 열쇠", { SOLAPI_API_KEY: "" }, 0],
  ])(
    "%s 가 없으면 --live 여도 보내지 않고 모의 기록만", async (_n, env, asked) => {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      h.sb = fakeDb([sub(1, A)]);
      expect(await run(["--live"])).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(lookups).toHaveLength(asked);
      expect(lookups.every((l) => l.includes("/iam/v1/black"))).toBe(true);
      expect(h.sb.logs()).toEqual([[1, "dry_run", "dry_run"]]);
    });

  it.each([
    ["밤 9시", "2026-12-25T21:00:00+09:00", "지금은 21시라", "내일 아침 8시부터"],
    ["아침 8시 전", "2026-12-25T07:59:59+09:00", "지금은 7시라", "오늘 아침 8시부터"],
  ])("%s에는 보내지 않고, 미뤘다고 텔레그램으로 알린다", async (_n, at, now, again) => {
    vi.setSystemTime(new Date(at));
    h.sb = fakeDb([sub(1, A)]);
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.sb.logs()).toEqual([]);
    expect(h.runs[0]).toMatchObject({ errorMessage: expect.stringContaining("야간 보류") });
    expect(h.telegram).toHaveLength(1); // 기록은 성공이라 감시가 못 잡는다
    expect(h.telegram[0]).toContain("분양알림을 미룸");
    expect(h.telegram[0]).toContain(now);
    expect(h.telegram[0]).toContain(`${again} 밤 9시 사이에 다시 돌려 주세요`);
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

const MON1 = new Date("2026-12-28T14:00:00+09:00");
const MON2 = new Date("2027-01-04T14:00:00+09:00");

describe("같은 사람에게 같은 공고는 한 통", () => {
  /** 두 월요일 회차에 다 잡히는 공고 — 특별공급은 첫 주, 1순위는 다음 주 */
  const spans = notice({ special_receipt_bgnde: "2027-01-04", general_rank1_bgnde: "2027-01-05" });
  beforeEach(() => { fetchMock.mockResolvedValue(solapi("2000")); });

  it("대조: 새 신청 없이 두 회차", async () => {
    h.sb = fakeDb([sub(1, A)], { notices: [spans] });
    vi.setSystemTime(MON1);
    expect(await run(["--live"])).toBe(0);
    vi.setSystemTime(MON2);
    expect(await run(["--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000001"]);
  });

  it("첫 회차 뒤 같은 번호가 지역을 달리해 또 신청", async () => {
    vi.setSystemTime(MON1);
    h.sb = fakeDb([sub(1, A)], { notices: [spans] });
    expect(await run(["--live"])).toBe(0);
    h.sb = fakeDb([sub(1, A), sub(2, A, { region: "서울특별시" })], { notices: [spans], logs: h.sb.logRows() });
    vi.setSystemTime(MON2);
    expect(await run(["--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000001"]);
  });

  it("첫 회차에 보낸 신청 행이 이번엔 안 맞아도(다른 행으로만 맞음) 안 보낸다", async () => {
    vi.setSystemTime(MON2);
    h.sb = fakeDb([sub(1, A, { region: "부산광역시" }), sub(2, A)], {
      notices: [spans],
      logs: [{ id: 1, subscriber_id: 1, apartment_id: "ah-9", house_manage_no: "2026000001", event_type: "receipt_start", channel: "sms", status: "sent", created_at: MON1.toISOString() }],
    });
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("보낸 기록이 옛 동의로 신청한 행(보내지 않는 행)에만 있어도 같은 번호면 안 보낸다", async () => {
    vi.setSystemTime(MON2);
    h.sb = fakeDb([sub(1, A, { consent_source: "upcoming-page" }), sub(2, A)], {
      notices: [spans],
      logs: [{ id: 1, subscriber_id: 1, apartment_id: "ah-1", house_manage_no: "2026000001", event_type: "receipt_start", channel: "sms", status: "sent", created_at: MON1.toISOString() }],
    });
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.telegram.at(-1)).not.toContain("건너뛴"); // 한 주 한 통이 아니라 같은 공고라서 빠진 것
  });

  it("첫 회차 뒤 같은 공고의 단지 id 가 바뀜", async () => {
    vi.setSystemTime(MON1);
    h.sb = fakeDb([sub(1, A)], { notices: [spans] });
    expect(await run(["--live"])).toBe(0);
    h.sb = fakeDb([sub(1, A)], { notices: [{ ...spans, apartment_id: "ah-2" }], logs: h.sb.logRows() });
    vi.setSystemTime(MON2);
    expect(await run(["--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000001"]);
  });

  it("한 공고가 단지 두 행에 붙음, 같은 회차", async () => {
    h.sb = fakeDb([sub(1, A), sub(2, A, { region: "서울" })], { notices: [notice(), notice({ id: 2, apartment_id: "ah-2" })] });
    expect(await run(["--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000001"]);
    expect(h.sb.logs()).toEqual([[1, "sms", "sent"], [2, "sms", "sent"]]);
  });

  it("보내기 전에 pending 부터 적는다 — 보내다 죽어도 흔적이 남게", async () => {
    h.sb = fakeDb([sub(1, A)]);
    /** @type {any[]} */
    let atSend = [];
    fetchMock.mockImplementation(async () => { atSend = h.sb.logs(); return solapi("2000"); });
    expect(await run(["--live"])).toBe(0);
    expect(atSend).toEqual([[1, "sms", "pending"]]);
  });

  it.each(["pending", "sent", "failed"])("%s 로 남은 기록이 있으면 다시 보내지 않는다", async (status) => {
    h.sb = fakeDb([sub(1, A)], {
      logs: [{ id: 1, subscriber_id: 1, apartment_id: "ah-1", house_manage_no: "2026000001", event_type: "receipt_start", channel: "sms", status, fail_reason: null, created_at: "2026-12-14T05:00:00Z" }],
    });
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.telegram.at(-1)).not.toContain("건너뛴");
  });
});

describe("한 번호에 한 주 한 통", () => {
  const TUE = new Date("2026-12-29T14:00:00+09:00");
  const WED = new Date("2026-12-30T14:00:00+09:00");
  /** 월요일 창에 하나, 화·수요일에 다시 돌리면 창에 하나씩 더 들어온다 */
  const notices = [
    notice({ id: 1, house_manage_no: "H1", special_receipt_bgnde: "2026-12-29" }),
    notice({ id: 2, apartment_id: "ah-2", house_manage_no: "H2", special_receipt_bgnde: "2027-01-05" }),
    notice({ id: 3, apartment_id: "ah-3", house_manage_no: "H3", special_receipt_bgnde: "2027-01-06" }),
  ];
  const apts = [apt("ah-1"), apt("ah-2"), apt("ah-3")];
  /** 그 시각에 돌리고 지금까지 보낸 통수 @param {Date} at */
  const sendAt = async (at) => { vi.setSystemTime(at); await run(["--live"]); return fetchMock.mock.calls.length; };
  beforeEach(() => { fetchMock.mockResolvedValue(solapi("2000")); });

  it("월요일에 받은 사람은 화·수요일에 다시 돌려도 0통, 다음 월요일 같은 시각에는 밀린 둘을 한 통으로", async () => {
    h.sb = fakeDb([sub(1, A)], { notices, apts });
    expect(await sendAt(MON1)).toBe(1);
    expect(h.telegram.at(-1)).not.toContain("건너뛴");
    expect(await sendAt(TUE)).toBe(1);
    expect(await sendAt(WED)).toBe(1);
    expect(h.telegram.at(-1)?.split("\n").at(-1)).toBe("최근 6일 안에 문자가 나갔거나 나갔을 수 있어 건너뛴 분 1명"); // 공고는 둘, 사람은 하나
    expect(await sendAt(MON2)).toBe(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).messages[0].text).toContain("단지 2곳입니다");
  });

  it("기준은 돌리는 그 시각 — 144시간에서 1초 모자라면 0통, 꼭 144시간이면 나간다", async () => {
    h.sb = fakeDb([sub(1, A)], { notices, apts });
    expect(await sendAt(MON1)).toBe(1);
    expect(await sendAt(new Date("2027-01-03T13:59:59+09:00"))).toBe(1);
    expect(h.telegram.at(-1)).toContain("건너뛴 분 1명");
    expect(await sendAt(new Date("2027-01-03T14:00:00+09:00"))).toBe(2);
  });

  it("받은 뒤 다른 지역을 더 신청하고 다시 돌려도 0통 — 신청 행이 아니라 번호로 센다", async () => {
    const regional = [apt("ah-1", "서울"), apt("ah-2", "부산")];
    const both = [notices[0], { ...notices[1], special_receipt_bgnde: "2026-12-30" }];
    h.sb = fakeDb([sub(1, A, { region: "서울" })], { notices: both, apts: regional });
    expect(await sendAt(MON1)).toBe(1);
    h.sb = fakeDb([sub(1, A, { region: "서울" }), sub(2, A, { region: "부산" }), sub(3, B, { region: "부산" })], { notices: both, apts: regional, logs: h.sb.logRows() });
    expect(await sendAt(MON1)).toBe(2);
    expect(sentTo()).toEqual(["01000000001", "01000000002"]); // 다른 번호는 막히지 않는다
  });

  it.each([
    ["나갔는지 모르는 HTTP 500", () => fetchMock.mockResolvedValueOnce(reply(500)), 1],
    ["시간 초과", () => fetchMock.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError")), 1],
    ["솔라피가 받지 않은 1062", () => fetchMock.mockResolvedValueOnce(solapi("1062")), 2],
    ["솔라피가 받지 않은 HTTP 429", () => fetchMock.mockResolvedValueOnce(reply(429)), 2],
  ])("월요일 답이 %s 이면 화요일 회차가 부르나", async (_n, arrange, calls) => {
    arrange();
    h.sb = fakeDb([sub(1, A)], { notices, apts });
    expect(await sendAt(MON1)).toBe(1);
    expect(await sendAt(TUE)).toBe(calls);
  });

  it("보내다 죽어 pending 으로 남은 번호도 건너뛴다", async () => {
    h.sb = fakeDb([sub(1, A)], {
      notices, apts,
      logs: [{ id: 1, subscriber_id: 1, apartment_id: "ah-1", house_manage_no: "H1", event_type: "receipt_start", channel: "sms", status: "pending", fail_reason: null, created_at: MON1.toISOString() }],
    });
    expect(await sendAt(TUE)).toBe(0);
    expect(h.telegram.at(-1)).toContain("건너뛴 분 1명");
  });

  it("솔라피가 받지 않은 공고는 같은 날 다시 돌리면 나가고, 기록도 sent 로 바뀐다", async () => {
    fetchMock.mockResolvedValueOnce(solapi("1062"));
    h.sb = fakeDb([sub(1, A)], { notices, apts });
    expect(await sendAt(MON1)).toBe(1);
    expect(h.sb.logs()).toEqual([[1, "sms", "failed"]]);
    expect(await sendAt(MON1)).toBe(2);
    expect(h.sb.logRows()).toMatchObject([{ house_manage_no: "H1", status: "sent", fail_reason: null }]);
    expect(await sendAt(MON1)).toBe(2);
  });

  it("모의 기록은 막지 않고, 실발송으로 바뀐 기록의 시각은 보낸 때다", async () => {
    vi.setSystemTime(new Date("2026-12-22T14:00:00+09:00"));
    h.sb = fakeDb([sub(1, A)], { notices, apts });
    expect(await run([])).toBe(0);
    expect(h.sb.logs()).toEqual([[1, "dry_run", "dry_run"]]);
    expect(await sendAt(MON1)).toBe(1); // 모의 기록에서 144시간
    expect(h.sb.logRows()[0]).toMatchObject({ status: "sent", created_at: MON1.toISOString() });
    expect(await sendAt(TUE)).toBe(1);
  });
});

/** 보낸 문자 글들 */
const sentTexts = () => fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).messages[0].text);

describe("한 회차에 한 사람 한 통 — 새 공고를 모아서", () => {
  const apts = [apt("ah-1", "서울"), apt("ah-2", "부산"), apt("ah-3", "경기"), apt("ah-4", "경기")];
  const notices = [
    notice({ id: 1, apartment_id: "ah-1", house_manage_no: "H1", special_receipt_bgnde: "2027-01-01" }),
    notice({ id: 2, apartment_id: "ah-2", house_manage_no: "H2", special_receipt_bgnde: "2026-12-29" }),
    notice({ id: 3, apartment_id: "ah-3", house_manage_no: "H3", special_receipt_bgnde: "2026-12-29" }),
    notice({ id: 4, apartment_id: "ah-4", house_manage_no: "H4", special_receipt_bgnde: "2026-12-29" }),
  ];
  /** 한 번호가 지역 둘 + 단지 하나로 신청 */
  const three = () => [
    sub(1, A, { region: "서울특별시" }), sub(2, A, { region: "부산광역시" }), sub(3, A, { apartment_id: "ah-3" }),
  ];
  /** 기록을 [신청 번호, 공고, 상태] 로 */
  const logs = () => h.sb.logRows().map((/** @type {any} */ l) => [l.subscriber_id, l.house_manage_no, l.status]).sort();
  beforeEach(() => { fetchMock.mockResolvedValue(solapi("2000")); });

  it("지역 둘 + 단지 하나로 신청 → 한 통에 세 곳(안 맞는 공고는 빠짐) · 기록은 신청 행 × 공고", async () => {
    h.sb = fakeDb(three(), { notices, apts });
    expect(await run(["--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000001"]);
    expect(sentTexts()[0].split("\n").slice(0, 12)).toEqual([
      "(광고) 미분양아파트",
      "곧 청약 접수를 시작하는 단지 3곳입니다.",
      "",
      "[12월 29일(화) 시작]",
      "예시마을 ah-2 (부산)",
      "https://미분양아파트.com/apt/ah-2",
      "예시마을 ah-3 (경기)",
      "https://미분양아파트.com/apt/ah-3",
      "",
      "[1월 1일(금) 시작]",
      "예시마을 ah-1 (서울)",
      "https://미분양아파트.com/apt/ah-1",
    ]);
    expect(logs()).toEqual([[1, "H1", "sent"], [2, "H2", "sent"], [3, "H3", "sent"]]);
    expect(h.sb.logRows().map((/** @type {any} */ l) => l.event_date).sort()).toEqual(["2026-12-29", "2026-12-29", "2027-01-01"]);
    expect(h.telegram.at(-1)).toContain("발송 1통(공고 3건) · 실패 0통");
  });

  it("두 행에 다 맞은 공고는 두 행 모두에 적고, 글에는 한 번만", async () => {
    h.sb = fakeDb([sub(1, A), sub(2, A, { region: "부산" })], { notices: notices.slice(0, 2), apts });
    expect(await run(["--live"])).toBe(0);
    expect(sentTexts()[0]).toContain("단지 2곳입니다");
    expect(logs()).toEqual([[1, "H1", "sent"], [1, "H2", "sent"], [2, "H2", "sent"]]);
  });

  it("일부만 이미 보냈으면 남은 공고만 담고, 하나만 남으면 한 곳짜리 글로 간다", async () => {
    /** @param {string} house @param {string} apartment_id */
    const done = (house, apartment_id) => ({ subscriber_id: 1, apartment_id, house_manage_no: house, event_type: "receipt_start", channel: "sms", status: "sent", created_at: "2026-12-18T05:00:00Z" });
    h.sb = fakeDb([sub(1, A)], { notices, apts, logs: [{ id: 1, ...done("H2", "ah-2") }] });
    expect(await run(["--live"])).toBe(0);
    expect(sentTexts()[0]).toContain("단지 3곳입니다");
    expect(sentTexts()[0]).not.toContain("ah-2");
    expect(await run(["--live"])).toBe(0); // 이제 넷 다 보낸 것
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.telegram.at(-1)).not.toContain("건너뛴");

    h.sb = fakeDb([sub(1, A)], { notices: notices.slice(0, 2), apts, logs: [{ id: 1, ...done("H2", "ah-2") }] });
    expect(await run(["--live"])).toBe(0);
    expect(sentTexts()[1]).toContain("예시마을 ah-1 청약 접수가 1월 1일(금)에 시작됩니다.");
  });

  it("보내기 전에 담은 공고를 모두 pending 으로 적고, 나갔는지 모르면 모두 failed — 다시 보내지 않는다", async () => {
    h.sb = fakeDb(three(), { notices, apts });
    /** @type {any[]} */
    let atSend = [];
    fetchMock.mockImplementation(async () => { atSend = logs(); return reply(500); });
    expect(await run(["--live"])).toBe(1);
    expect(atSend).toEqual([[1, "H1", "pending"], [2, "H2", "pending"], [3, "H3", "pending"]]);
    expect(logs()).toEqual([[1, "H1", "failed"], [2, "H2", "failed"], [3, "H3", "failed"]]);
    expect(h.telegram.at(-1)).toContain("발송 0통(공고 0건) · 실패 1통");
    expect(h.runs[0].fail).toBe(3); // 기록 줄 수
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("보내면 그 번호로 맞은 신청 행 모두에 마지막 알림 시각을 적는다", async () => {
    h.sb = fakeDb([...three(), sub(4, B, { region: "제주" })], { notices, apts });
    expect(await run(["--live"])).toBe(0);
    const at = "2026-12-25T05:00:00.000Z";
    expect(h.sb.subs().map((/** @type {any} */ s) => s.last_notified_at)).toEqual([at, at, at, undefined]);
  });

  it("같은 단지의 공고 둘(묶음 열쇠가 같은 두 행) → 한 곳짜리 글에 빠른 날 · 기록은 둘 다", async () => {
    h.sb = fakeDb([sub(1, A)], { notices: notices.slice(0, 2), apts: apts.map((a) => ({ ...a, complex_key: "K" })) });
    expect(await run(["--live"])).toBe(0);
    expect(sentTexts()[0]).toContain("예시마을 ah-2 청약 접수가 12월 29일(화)에 시작됩니다.");
    expect(sentTexts()[0]).not.toContain("ah-1");
    expect(logs()).toEqual([[1, "H1", "sent"], [1, "H2", "sent"]]);
    expect(h.telegram.at(-1)).toContain("발송 1통(공고 2건)"); // 단지 수가 아니라 공고 수
  });

  it("20곳이라 글에서 줄인 공고도 기록에 남아 다음에 다시 안 간다", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `ah-${i + 1}`);
    const many = ids.map((id, i) => notice({ id: i + 1, apartment_id: id, house_manage_no: `H${i}` }));
    const longNames = ids.map((id) => ({ ...apt(id), name: `예시마을 한신더휴 아르크엘 센트럴파크 공공분양 1블록 ${id}` }));
    h.sb = fakeDb([sub(1, A)], { notices: many, apts: longNames });
    expect(await run(["--live"])).toBe(0);
    expect(sentTexts()[0]).toMatch(/단지 20곳입니다[\s\S]*\n외 \d+곳\nhttps:\/\/미분양아파트\.com\/upcoming\n/);
    expect(logs()).toHaveLength(20);
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.telegram.at(-1)).not.toContain("건너뛴");
  });

  it("전국 + 단지 하나로 신청했는데 20곳이 넘치면, 고른 단지가 맨 앞에 남는다(옛 카드 id 로 골랐어도)", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `ah-${i + 1}`);
    const many = ids.map((id, i) => notice({ id: i + 1, apartment_id: id, house_manage_no: `H${i}`, special_receipt_bgnde: i === 19 ? "2027-01-01" : "2026-12-29" }));
    // 묶음 열쇠는 단지 id 와 다른 글자다(같으면 열쇠를 안 거친 비교도 맞아 버린다)
    const longNames = ids.map((id) => ({ ...apt(id), complex_key: `묶음 ${id}`, name: `예시마을 한신더휴 아르크엘 센트럴파크 공공분양 1블록 ${id}` }));
    h.sb = fakeDb([sub(1, A), sub(2, A, { apartment_id: "ah-99" })], {
      notices: many, apts: [...longNames, { ...apt("ah-99"), complex_key: "묶음 ah-20" }],
    });
    expect(await run(["--live"])).toBe(0);
    expect(sentTexts()[0].split("\n").slice(1, 9)).toEqual([
      "곧 청약 접수를 시작하는 단지 20곳입니다.",
      "",
      "[1월 1일(금) 시작]",
      "예시마을 한신더휴 아르크엘 센트럴파크 공공분양 1블록 ah-20 (서울)",
      "https://미분양아파트.com/apt/ah-20",
      "",
      "[12월 29일(화) 시작]",
      expect.stringContaining("예시마을"),
    ]);
  });

  it("거부 주소에는 지역·전국 신청 행 번호를 먼저, 없으면 단지 행 번호를 쓴다", async () => {
    h.sb = fakeDb([
      sub(1, A, { apartment_id: "ah-1" }), sub(2, A, { region: "부산" }), sub(3, B, { apartment_id: "ah-3" }), sub(4, B, { apartment_id: "ah-4" }),
    ], { notices, apts });
    expect(await run(["--live"])).toBe(0);
    expect(sentTexts()[0]).toMatch(/\/stop\/2-/);
    expect(sentTexts()[1]).toMatch(/\/stop\/3-/);
  });

  it("보내기 직전에 그만 받은 신청 행의 공고는 빠지고 기록도 안 남는다", async () => {
    h.sb = fakeDb(three(), { notices, apts, onApartments: () => { h.sb.update({ opt_out_at: "2026-12-25T05:00:00Z" }, 1).then(() => {}); } });
    expect(await run(["--live"])).toBe(0);
    expect(sentTexts()[0]).toContain("단지 2곳입니다");
    expect(sentTexts()[0]).not.toContain("ah-1");
    expect(sentTexts()[0]).toMatch(/\/stop\/2-/); // 지워진 신청의 거부 주소를 넣지 않는다
    expect(logs()).toEqual([[2, "H2", "sent"], [3, "H3", "sent"]]);
  });

  it("보내다가 080 거부 번호로 나오면 그 번호의 신청을 모두 지운다", async () => {
    h.sb = fakeDb([...three(), sub(4, B)], { notices, apts });
    fetchMock.mockReset().mockResolvedValueOnce(solapi("1061")).mockResolvedValueOnce(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(h.sb.ids()).toEqual([4]);
    expect(sentTo()).toEqual(["01000000001", "01000000002"]);
  });
});

describe("080 거부 목록 — 회차 첫머리에 그 번호의 신청을 지운다", () => {
  it("여러 쪽을 끝까지 받아 모두 지우고, 남은 사람에게만 보낸다", async () => {
    blackPages = [blackPage(["01000000001"], "KEY2"), blackPage(["01000000002"])];
    fetchMock.mockResolvedValue(solapi("2000"));
    h.sb = fakeDb([sub(1, A), sub(2, A, { region: "부산" }), sub(3, B), sub(4, C)]);
    expect(await run(["--live"])).toBe(0);
    expect(h.sb.ids()).toEqual([4]);
    expect(sentTo()).toEqual(["01000000003"]);
    expect(lookups.slice(0, 2)).toEqual([
      "https://api.solapi.com/iam/v1/black?type=DENIAL&senderNumber=01000000000",
      "https://api.solapi.com/iam/v1/black?type=DENIAL&senderNumber=01000000000&startKey=KEY2",
    ]);
    expect(h.telegram.at(-1)).toContain("080 거부로 삭제 3");
  });

  it("보낼 공고가 없는 주에도 지운다", async () => {
    blackPages = [blackPage(["01000000001"])];
    h.sb = fakeDb([sub(1, A), sub(3, B)], { notices: [] });
    expect(await run(["--live"])).toBe(0);
    expect(h.sb.ids()).toEqual([3]);
    expect(h.telegram.at(-1)).toContain("080 거부로 삭제 1");
  });

  it.each([
    ["조회 실패", () => { blackPages = [500]; }],
    ["둘째 쪽 실패", () => { blackPages = [blackPage(["01000000001"], "KEY2"), 429]; }],
    ["모르는 꼴의 답", () => { blackPages = [{ ok: true }]; }],
    ["쪽이 제자리를 돎", () => { blackPages = Array(9).fill(blackPage([], "SAME")); }],
  ])("%s — 0통으로 멈추고 알린다(아무도 지우지 않는다)", async (_n, arrange) => {
    arrange();
    h.sb = fakeDb([sub(1, A), sub(3, B)]);
    expect(await run(["--live"])).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.sb.ids()).toEqual([1, 3]);
    expect(h.sb.logs()).toEqual([]);
    expect(h.telegram.at(-1)).toContain("080 거부 목록을 처리하지 못함");
    expect(h.runs[0]).toMatchObject({ fail: 1, errorMessage: expect.stringContaining("회차 멈춤: 080") });
  });

  /** 거부 목록 한 줄의 칸을 바꾼 쪽 @param {Record<string, any>} o */
  const oddPage = (o) => {
    const page = blackPage(["01000000003", "01000000001"]);
    Object.assign(page.blackList[1], o);
    return JSON.parse(JSON.stringify(page)); // undefined 로 준 칸은 빠진다
  };
  it.each([
    ["다른 발신번호", { senderNumber: "0212345678" }, "다른 발신번호의 줄이 섞임"],
    ["발신번호 칸 없음", { senderNumber: undefined }, "다른 발신번호의 줄이 섞임"],
    ["스팸 신고 줄", { type: "SPAM" }, "080 거부가 아닌 줄이 섞임"],
    ["종류 칸 없음", { type: undefined }, "080 거부가 아닌 줄이 섞임"],
  ])("한 줄이라도 우리 것이 아니면(%s) 아무도 지우지 않고 0통으로 멈춘다", async (_n, odd, why) => {
    blackPages = [oddPage(odd)];
    h.sb = fakeDb([sub(1, A), sub(3, C)]);
    expect(await run(["--live"])).toBe(1);
    expect(h.sb.ids()).toEqual([1, 3]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.telegram.at(-1)).toContain(why);
  });

  it("번호의 꼴이 달라도(하이픈 · +82) 같은 번호로 본다 — 발신번호도 받는 번호도", async () => {
    const page = blackPage(["010-0000-0001", "+82 10-0000-0002", "+821000000003"]);
    page.blackList[0].senderNumber = "010-0000-0000";
    page.blackList[1].senderNumber = "+821000000000";
    blackPages = [page];
    h.sb = fakeDb([sub(1, A), sub(2, B), sub(3, C), sub(4, "+821000000004")]);
    fetchMock.mockResolvedValue(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(h.sb.ids()).toEqual([4]);
  });

  it("거부 번호가 201개여도 모두 지운다", async () => {
    const phones = Array.from({ length: 202 }, (_, i) => `0100000${String(1001 + i)}`);
    blackPages = [blackPage(phones.slice(0, 201))];
    h.sb = fakeDb(phones.map((p, i) => sub(i + 1, `+82${p.slice(1)}`)));
    fetchMock.mockResolvedValue(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(h.sb.ids()).toEqual([202]);
    expect(h.telegram.at(-1)).toContain("080 거부로 삭제 201");
  });

  describe("문자 스위치가 꺼져 있을 때", () => {
    beforeEach(() => { vi.stubEnv("NOTIFY_LIVE_ON", ""); });

    it("--live 회차면 거부한 번호는 지운다 — 문자는 0통", async () => {
      blackPages = [blackPage(["01000000001"])];
      h.sb = fakeDb([sub(1, A), sub(3, B)]);
      expect(await run(["--live"])).toBe(0);
      expect(h.sb.ids()).toEqual([3]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(h.telegram.at(-1)).toContain("080 거부로 삭제 1");
    });

    it("목록을 못 받으면 텔레그램으로만 알리고 모의 회차는 그대로 끝난다", async () => {
      blackPages = [500];
      h.sb = fakeDb([sub(1, A)]);
      expect(await run(["--live"])).toBe(0);
      expect(h.sb.ids()).toEqual([1]);
      expect(h.sb.logs()).toEqual([[1, "dry_run", "dry_run"]]);
      expect(h.telegram).toHaveLength(2);
      expect(h.telegram[0]).toContain("080 거부 목록을 처리하지 못함(HTTP 500 InternalError)");
      expect(h.runs[0]).toMatchObject({ fail: 0, errorMessage: undefined });
    });

    it.each([
      ["밤", ["--live"], "2026-12-25T21:00:00+09:00"],
      ["--dry-run", ["--live", "--dry-run"], "2026-12-25T14:00:00+09:00"],
      ["--live 없음", [], "2026-12-25T14:00:00+09:00"],
    ])("%s 이면 묻지도 지우지도 않는다", async (_n, argv, now) => {
      vi.setSystemTime(new Date(now));
      blackPages = [blackPage(["01000000001"])];
      h.sb = fakeDb([sub(1, A)]);
      expect(await run(argv)).toBe(0);
      expect(lookups).toEqual([]);
      expect(h.sb.ids()).toEqual([1]);
    });
  });

  it("신청을 지우지 못해도 0통으로 멈춘다", async () => {
    blackPages = [blackPage(["01000000001"])];
    h.sb = fakeDb([sub(1, A), sub(3, B)], { subsOpts: { failDeleteAtCall: 1 } });
    expect(await run(["--live"])).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.telegram.at(-1)).toContain("신청 삭제 실패");
  });

  it.each([["--live", "--dry-run"], ["--dry-run"], []])("%s %s — 묻지도 지우지도 않는다", async (...argv) => {
    blackPages = [blackPage(["01000000001"])];
    h.sb = fakeDb([sub(1, A)]);
    expect(await run(argv.filter(Boolean))).toBe(0);
    expect(lookups).toEqual([]);
    expect(h.sb.ids()).toEqual([1]);
  });
});

describe("상한 · 잔액 · 연속 실패", () => {
  /** 신청 n 명. 번호 = 010-0000-0101 부터 @param {number} n */
  const many = (n) => Array.from({ length: n }, (_, i) => sub(i + 1, `+82100000${String(101 + i).padStart(4, "0")}`));

  /** 단지가 다른 공고 둘 */
  const twoNotices = [notice(), notice({ id: 2, apartment_id: "ah-2", house_manage_no: "2026000002" })];

  it("100명이 넘으면 먼저 신청한 사람부터 100통 · 못 보낸 수를 남기고, 다시 돌리면 이어서 보낸다", async () => {
    // 102명 × 공고 2개 = 204건이지만 문자는 102통. 잔액도 이번에 보낼 100통 값만 있으면 된다
    balanceReply = { balance: 5000 };
    h.sb = fakeDb(many(102).reverse(), { notices: twoNotices });
    fetchMock.mockResolvedValue(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(new Set(sentTo()).size).toBe(100);
    expect(fetchMock).toHaveBeenCalledTimes(100);
    expect(sentTo()).not.toContain("01000000201"); // 마지막에 신청한 두 사람
    expect(sentTo()).not.toContain("01000000202");
    expect(h.runs[0].errorMessage).toBe("상한 100통을 넘어 못 보낸 2통");
    expect(h.telegram.at(-1)).toContain("발송 100통(공고 200건)");
    expect(h.telegram.at(-1)).toContain("상한 100통을 넘어 못 보낸 2통");
    expect(await run(["--live"])).toBe(0);
    expect(sentTo().slice(100)).toEqual(["01000000201", "01000000202"]);
    expect(h.runs[1].errorMessage).toBeUndefined();
  });

  it("꼭 100통이면 못 보낸 말이 없다", async () => {
    h.sb = fakeDb(many(100), { notices: twoNotices });
    fetchMock.mockResolvedValue(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(100);
    expect(h.runs[0].errorMessage).toBeUndefined();
  });

  it("잔액이 보낼 수만큼(한 통 50원) 있으면 보내고, 1원이라도 모자라면 0통으로 멈추고 알린다", async () => {
    fetchMock.mockResolvedValue(solapi("2000"));
    balanceReply = { balance: 149, point: 9999 };
    h.sb = fakeDb(many(3), { notices: twoNotices });
    expect(await run(["--live"])).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.sb.logs()).toEqual([]);
    expect(h.telegram.at(-1)).toContain("솔라피 잔액 부족 — 3통에 약 150원이 드는데 149원 남음");
    expect(h.runs[0].errorMessage).toContain("잔액 부족");
    balanceReply = { balance: 150, point: 0 };
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([["HTTP 오류", 500], ["모르는 꼴의 답", { point: 3000 }]])("잔액 조회 %s — 0통으로 멈추고 알린다", async (_n, r) => {
    balanceReply = r;
    h.sb = fakeDb(many(2));
    expect(await run(["--live"])).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.sb.logs()).toEqual([]);
    expect(h.telegram.at(-1)).toContain("잔액을 조회하지 못함");
  });

  it.each([
    ["발신번호 미등록(1062)", solapi("1062"), 8], // 솔라피가 받지 않은 다섯도 다시 나간다
    ["HTTP 429", reply(429), 8],
    ["HTTP 500", reply(500), 3], // 나갔는지 모르는 다섯은 빼고
  ])("%s 가 5번 이어지면 멈추고 알린다 — 고친 뒤에는 나갔는지 모르는 사람만 빠진다", async (_n, r, again) => {
    h.sb = fakeDb(many(8));
    fetchMock.mockResolvedValue(r);
    expect(await run(["--live"])).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(h.sb.logs()).toEqual([1, 2, 3, 4, 5].map((id) => [id, "sms", "failed"]));
    expect(h.telegram.some((t) => t.includes("멈춤") && t.includes("연속 5통 실패") && t.includes("보낼 8통 중 0통만 보냄"))).toBe(true);
    expect(h.runs[0]).toMatchObject({ fail: 5, errorMessage: expect.stringContaining("연속 5통 실패") });
    expect(h.telegram[0]).toContain("아직 시도하지 않은 분과 솔라피가 받지 않은 분에게만 나갑니다(보낸 분과 나갔는지 모르는 분은 빠집니다)");
    fetchMock.mockReset().mockResolvedValue(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(again);
  });

  describe("솔라피가 거절한 적 있는 번호는 맨 뒤 차례", () => {
    const phone = (/** @type {number} */ i) => `01000000${100 + i}`;
    /** 솔라피가 거절한 기록 @param {number} id @param {string} created_at */
    const no = (id, created_at) => ({ id, subscriber_id: id, apartment_id: "ah-1", house_manage_no: "2026000001", event_type: "receipt_start", channel: "sms", status: "failed", fail_reason: "접수 안 됨: 1062 사유", created_at });
    /** 이 번호들은 늘 거절된다 @param {string[]} bad */
    const alwaysReject = (bad) => fetchMock.mockImplementation(async (_u, init) =>
      solapi(bad.includes(JSON.parse(init.body).messages[0].to) ? "1062" : "2000"));

    it("앞 다섯이 계속 거절돼도, 다시 돌리면 뒤의 일곱이 신청 차례대로 모두 받는다", async () => {
      const bad = [1, 2, 3, 4, 5].map(phone);
      const good = [6, 7, 8, 9, 10, 11, 12].map(phone);
      h.sb = fakeDb(many(12));
      alwaysReject(bad);
      expect(await run(["--live"])).toBe(1);
      expect(sentTo()).toEqual(bad); // 연속 5통 실패로 멈춤
      expect(await run(["--live"])).toBe(1);
      expect(sentTo().slice(5)).toEqual([...good, ...bad]);
      expect(h.sb.logs().filter((/** @type {any[]} */ l) => l[2] === "sent").map((/** @type {any[]} */ l) => l[0])).toEqual([6, 7, 8, 9, 10, 11, 12]);
      expect(await run(["--live"])).toBe(1);
      expect(sentTo().slice(17)).toEqual(bad); // 받은 일곱은 또 받지 않는다
    });

    it("거절된 번호끼리는 거절된 지 오래된 차례 — 계속 거절되는 다섯에 여섯째가 갇히지 않는다", async () => {
      const bad = [1, 2, 3, 4, 5].map(phone);
      h.sb = fakeDb(many(7), { logs: [...[1, 2, 3, 4, 5].map((id) => no(id, "2026-12-25T04:00:00Z")), no(6, "2026-12-25T03:00:00Z")] });
      alwaysReject(bad);
      expect(await run(["--live"])).toBe(1);
      expect(sentTo()).toEqual([phone(7), phone(6), ...bad]);
    });

    it("지난주 공고에서 거절된 다섯은 이번 주 새 공고에서도 뒤에 선다", async () => {
      const bad = [1, 2, 3, 4, 5].map(phone);
      h.sb = fakeDb(many(12), { notices: [
        notice({ special_receipt_bgnde: "2026-12-29" }),
        notice({ id: 2, apartment_id: "ah-2", house_manage_no: "2026000002", special_receipt_bgnde: "2027-01-05" }),
      ] });
      alwaysReject(bad);
      vi.setSystemTime(MON1);
      expect(await run(["--live"])).toBe(1);
      expect(sentTo()).toEqual(bad);
      vi.setSystemTime(MON2);
      expect(await run(["--live"])).toBe(1);
      expect(sentTo().slice(5)).toEqual([...[6, 7, 8, 9, 10, 11, 12].map(phone), ...bad]);
    });

    it("100명이 넘으면 거절된 적 있는 사람이 상한에서 밀린다 — 먼저 신청했어도", async () => {
      h.sb = fakeDb(many(101), { logs: [no(1, "2026-12-25T04:00:00Z")] });
      fetchMock.mockResolvedValue(solapi("2000"));
      expect(await run(["--live"])).toBe(0);
      expect(sentTo()).toEqual(Array.from({ length: 100 }, (_, i) => phone(i + 2)));
    });
  });

  it("사이에 한 통이라도 가면 처음부터 다시 센다", async () => {
    h.sb = fakeDb(many(9));
    let n = 0;
    fetchMock.mockImplementation(async () => (++n === 5 ? solapi("2000") : solapi("1062")));
    expect(await run(["--live"])).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(9);
    expect(h.telegram.some((t) => t.includes("멈춤"))).toBe(false);
  });
});

describe("마지막 순간의 막음", () => {
  it("--live --dry-run 은 스위치·열쇠가 다 있어도 보내지도 적지도 않는다", async () => {
    h.sb = fakeDb([sub(1, A)]);
    expect(await run(["--live", "--dry-run"])).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.sb.logs()).toEqual([]);
    expect(h.runs).toEqual([]);
  });

  it("신청을 읽은 뒤 거부한 사람은 보내기 직전에 빠진다", async () => {
    h.sb = fakeDb([sub(1, A), sub(2, B)], { onApartments: () => { h.sb.update({ opt_out_at: "2026-12-25T05:00:00Z" }, 1).then(() => {}); } });
    fetchMock.mockResolvedValue(solapi("2000"));
    expect(await run(["--live"])).toBe(0);
    expect(sentTo()).toEqual(["01000000002"]);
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
    expect(lookups).toEqual([]); // 거부 목록을 받아 지우는 것은 회차에서만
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
