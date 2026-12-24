// @vitest-environment node
// 창구 답을 가짜로 — 성공·일부 실패·목록 실패의 응답 코드와 캐시
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import sample from "../_lib/lhSales.fixture.json";

vi.mock("../_lib/rateLimit.js", () => ({ checkRateLimit: vi.fn().mockResolvedValue({ limited: false }) }));

const { default: handlerImport, forgetLhSales } = await import("./sales.js");
const handler = handlerImport as any;
const KEY = "test-key+/=";

type Reply = unknown | Error;
/** 창구 이름 → 답 만드는 함수. 시험마다 바꿔 끼운다 */
let reply: Record<string, (_q: URLSearchParams) => Reply>;
const fetchMock = vi.fn(async (url: string) => {
  const u = new URL(url);
  const body = reply[u.pathname.split("/").at(-1) as string](u.searchParams);
  if (body instanceof Error) throw body;
  return typeof body === "number" ? { ok: false, status: body } : { ok: true, status: 200, json: async () => body };
});
const ok = { resHeader: [{ SS_CODE: "Y" }] };
const echo = (q: URLSearchParams, keys: string[]) => ({ dsSch: [Object.fromEntries(keys.map((k) => [k, q.get(k)]))] });
const LIST_KEYS = ["PAN_ST_DT", "PAN_ED_DT", "UPP_AIS_TP_CD"];
const byId = (q: URLSearchParams) => sample.list.find((x) => x.row.PAN_ID === q.get("PAN_ID"));

async function call(method = "GET") {
  const res: any = { headers: {} as Record<string, string> };
  res.setHeader = (k: string, v: string) => void (res.headers[k] = v);
  res.status = (c: number) => ((res.code = c), res);
  res.json = (b: unknown) => ((res.body = b), res);
  await handler({ method, headers: {} }, res);
  return res;
}

beforeEach(() => {
  forgetLhSales();
  vi.useFakeTimers({ now: new Date("2026-12-24T00:00:00Z"), toFake: ["Date"] });
  vi.stubEnv("MOLIT_KEY", KEY);
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
  fetchMock.mockClear();
  reply = {
    lhLeaseNoticeInfo1: (q) => [
      echo(q, LIST_KEYS),
      { dsList: q.get("UPP_AIS_TP_CD") === "05" ? sample.list.map((x) => x.row) : [], ...ok },
    ],
    getLeaseNoticeDtlInfo1: (q) => [{ dsSch: [] }, { ...byId(q)?.detail, ...ok }],
    getLeaseNoticeSplInfo1: (q) => [{ dsSch: [] }, { ...byId(q)?.supply, ...ok }],
    getNoticeInfo1: (q) => [echo(q, ["SCH_ST_DT", "SCH_ED_DT"]), { dsList: [], ...ok }],
    ltRsdtRcritNtcList: () => ({
      response: { header: { resultCode: "00" }, body: { totalCount: String(sample.myhome.length), item: sample.myhome } },
    }),
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/lh/sales", () => {
  it("성공 = 공고 11개 · 다른 기관 2곳 · 빠진 것 없음 · 캐시 5분", async () => {
    const res = await call();
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ ok: true, partial: [], news: [], fetchedAt: "2026-12-24T00:00:00.000Z" });
    expect(res.body.notices).toHaveLength(11);
    expect(res.body.others).toHaveLength(2);
    expect(res.headers["Cache-Control"]).toBe("public, s-maxage=300, stale-while-revalidate=600, stale-if-error=3600");
  });

  it("목록은 YYYYMMDD 두 해치, 공지는 YYYY-MM-DD 30일치로 묻는다", async () => {
    await call();
    const asked = fetchMock.mock.calls.map(([u]) => new URL(u));
    const list = asked.filter((u) => u.pathname.endsWith("/lhLeaseNoticeInfo1"));
    expect(list.map((u) => u.searchParams.get("UPP_AIS_TP_CD"))).toEqual(["05", "39"]);
    expect(list[0].searchParams.get("PAN_ST_DT")).toBe("20241224");
    expect(list[0].searchParams.get("PAN_ED_DT")).toBe("20261224");
    const news = asked.find((u) => u.pathname.endsWith("/getNoticeInfo1"));
    expect(news?.searchParams.get("SCH_ST_DT")).toBe("2026-11-24");
    expect(news?.searchParams.get("SCH_ED_DT")).toBe("2026-12-24");
  });

  it("살아 있는 공고가 0건이면 200 에 빈 목록이다", async () => {
    reply.lhLeaseNoticeInfo1 = (q) => [echo(q, LIST_KEYS), { dsList: [{ PAN_NM: "입주자모집공고", CLSG_DT: "2026.12.31" }], ...ok }];
    const res = await call();
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ notices: [], partial: [] });
  });

  it.each<[string, (_q: URLSearchParams) => Reply]>([
    ["창구 오류", () => 500],
    ["연결 끊김", () => new Error(`fetch failed ${KEY}`)],
    ["기간 불일치", (q) => [{ dsSch: [{ ...echo(q, LIST_KEYS).dsSch[0], PAN_ST_DT: "20261024" }] }, { dsList: [], ...ok }]],
    ["결과 표시가 N 인 빈 답", (q) => [echo(q, LIST_KEYS), { dsList: [], resHeader: [{ SS_CODE: "N" }] }]],
    ["신혼희망만 결과 표시가 N", (q) => [
      echo(q, LIST_KEYS),
      q.get("UPP_AIS_TP_CD") === "05" ? { dsList: [{ PAN_NM: "가" }], ...ok } : { dsList: [], resHeader: [{ SS_CODE: "N" }] },
    ]],
    ["두 해치가 통째로 빔", (q) => [echo(q, LIST_KEYS), { dsList: [], ...ok }]],
  ])("목록 실패(%s) = 502 · 캐시 안 함", async (_name, bad) => {
    reply.lhLeaseNoticeInfo1 = bad;
    const res = await call();
    expect(res.code).toBe(502);
    expect(res.body.ok).toBe(false);
    expect(res.body.notices).toBeUndefined();
    expect(res.headers["Cache-Control"]).toBe("no-store");
  });

  it.each([
    ["detail", "getLeaseNoticeDtlInfo1"],
    ["supply", "getLeaseNoticeSplInfo1"],
    ["myhome", "ltRsdtRcritNtcList"],
    ["news", "getNoticeInfo1"],
  ])("%s 만 실패하면 공고는 보이고 partial 에 적히며 캐시는 5분(새로 받는 동안 낡은 답은 안 씀)", async (name, path) => {
    reply[path] = () => 500;
    const res = await call();
    expect(res.code).toBe(200);
    expect(res.body.notices).toHaveLength(11);
    expect(res.body.partial).toEqual([name]);
    expect(res.headers["Cache-Control"]).toBe("public, s-maxage=300, stale-if-error=3600");
  });

  const N = { resHeader: [{ SS_CODE: "N" }] };
  const myhomeAnswer = (totalCount: number, item: unknown) => ({ response: { header: { resultCode: "00" }, body: { totalCount, item } } });
  it.each<[string, string, string, (_q: URLSearchParams) => Reply]>([
    ["상세가 결과 표시 N", "detail", "getLeaseNoticeDtlInfo1", (q) => [{ ...byId(q)?.detail, ...N }]],
    ["공급이 결과 표시 N", "supply", "getLeaseNoticeSplInfo1", (q) => [{ ...byId(q)?.supply, ...N }]],
    ["공지가 결과 표시 N + 빈 목록", "news", "getNoticeInfo1", (q) => [echo(q, ["SCH_ST_DT", "SCH_ED_DT"]), { dsList: [], ...N }]],
    ["마이홈이 정상 표시 + 0줄", "myhome", "ltRsdtRcritNtcList", () => myhomeAnswer(0, "")],
    ["마이홈이 5쪽을 넘어 잘림", "myhome", "ltRsdtRcritNtcList", () => myhomeAnswer(9999, sample.myhome)],
  ])("%s 이면 0건이 아니라 빠진 자료(%s)다", async (_name, name, path, bad) => {
    reply[path] = bad;
    const res = await call();
    expect(res.code).toBe(200);
    expect(res.body.partial).toEqual([name]);
  });

  it("한 번 실패한 창구는 한 번 더 부른다", async () => {
    const good = reply.getNoticeInfo1;
    let n = 0;
    reply.getNoticeInfo1 = (q) => (n++ ? good(q) : 503);
    expect((await call()).body.partial).toEqual([]);
    expect(n).toBe(2);
  });

  it("마이홈이 여러 쪽이면 끝까지 받는다", async () => {
    reply.ltRsdtRcritNtcList = (q) => {
      const at = (Number(q.get("pageNo")) - 1) * 10;
      return {
        response: { header: { resultCode: "00" }, body: { totalCount: sample.myhome.length, item: sample.myhome.slice(at, at + 10) } },
      };
    };
    const res = await call();
    expect(res.body.partial).toEqual([]);
    expect(res.body.others).toHaveLength(2);
  });

  it("열쇠가 응답과 로그에 안 나온다", async () => {
    reply.getNoticeInfo1 = () => new Error(`fetch failed ${KEY}`);
    const res = await call();
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(JSON.stringify(res.body) + logged).not.toContain(KEY);
  });

  describe("함수 안 기억", () => {
    const later = (sec: number) => vi.setSystemTime(Date.parse("2026-12-24T00:00:00Z") + sec * 1000);

    it("5분 안에는 창구를 다시 안 부르고 받은 시각도 그대로, 지나면 새로 받는다", async () => {
      await call();
      const first = fetchMock.mock.calls.length;
      later(299);
      expect((await call()).body.fetchedAt).toBe("2026-12-24T00:00:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(first);
      later(300);
      expect((await call()).body.fetchedAt).toBe("2026-12-24T00:05:00.000Z");
      expect(fetchMock).toHaveBeenCalledTimes(first * 2);
    });
    it("빠진 자료가 있는 답도 5분 기억한다 — 마이홈이 죽은 날 손님마다 다시 부르지 않게", async () => {
      reply.ltRsdtRcritNtcList = () => 500;
      expect((await call()).body.partial).toEqual(["myhome"]);
      const first = fetchMock.mock.calls.length;
      later(299);
      expect((await call()).body.partial).toEqual(["myhome"]);
      expect(fetchMock).toHaveBeenCalledTimes(first);
    });
    it("동시에 온 요청은 한 번의 부름을 같이 기다린다", async () => {
      const all = await Promise.all([call(), call(), call()]);
      expect(all.map((r) => r.code)).toEqual([200, 200, 200]);
      expect(fetchMock.mock.calls.filter(([u]) => u.includes("ltRsdtRcritNtcList"))).toHaveLength(1);
    });
    it("실패하면 5분 동안 바로 502, 그 뒤 다시 부른다", async () => {
      const good = reply.lhLeaseNoticeInfo1;
      reply.lhLeaseNoticeInfo1 = () => 500;
      expect((await call()).code).toBe(502);
      const first = fetchMock.mock.calls.length;
      reply.lhLeaseNoticeInfo1 = good;
      later(299);
      const again = await call();
      expect([again.code, again.headers["Cache-Control"]]).toEqual([502, "no-store"]);
      expect(fetchMock).toHaveBeenCalledTimes(first);
      later(300);
      expect((await call()).code).toBe(200);
    });
  });

  it("열쇠가 없으면 500, GET 이 아니면 405", async () => {
    expect((await call("POST")).code).toBe(405);
    vi.stubEnv("MOLIT_KEY", "");
    expect((await call()).code).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
