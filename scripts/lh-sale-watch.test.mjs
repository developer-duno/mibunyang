// @ts-check
/** LH 선착순 공고 감시 — 시각·창구·발송·상태를 전부 밖에서 넣어 잰다(실제 발송 0 · 파일은 임시 폴더) */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FAIL_LIMIT, STALE_MIN, emptyState, readState, runOnce, writeState } from "./lh-sale-watch.mjs";
import { checkLocalFailures } from "./monitor-collectors.mjs";

const NOW = new Date("2026-12-24T00:10:00Z"); // 목요일 09:10 KST

/** @param {string} id @param {Record<string, any>} [over] @returns {any} */
const notice = (id, over = {}) => ({
  id, agency: "LH", title: `${id} 선착순 공고`, corrected: false, correcting: false, correctionReason: null, noticeDate: "2026-12-01",
  closeDate: "2027-10-31", contractStart: null, contractEnd: null, phone: null, guide: null, url: `https://apply.lh.or.kr/${id}`,
  regions: ["경북"], complexes: [{ name: `${id}단지` }], units: 37, price: { min: 12550, max: 17500 }, ...over,
});
/** fetchedAt 을 비워 두면 round 가 회차마다 새 시각을 넣는다 @param {any[]} notices @param {Record<string, any>} [over] */
const answer = (notices, over = {}) => ({ ok: true, fetchedAt: "", notices, others: [], news: [], partial: [], ...over });

/** @type {import("./lh-sale-watch.mjs").WatchState} */
let state;
/** @type {any} */
let site;
/** @type {any} */
let send;
/** @type {any} */
let record;
const save = vi.fn((s) => void (state = structuredClone(s)));

let tick = 0;
/** @param {number} minAgo 사이트가 자료를 받은 시각 @param {Date} [now] */
const at = (minAgo, now = NOW) => new Date(now.getTime() - minAgo * 60000 + ++tick).toISOString();

/** 한 회차. body = 응답 본문 또는 던질 오류 @param {any} body @param {Record<string, any>} [opts] */
async function round(body, opts = {}) {
  site = body?.fetchedAt === "" ? { ...body, fetchedAt: at(5, opts.now) } : body;
  send.mockClear();
  const fetchFn = /** @type {any} */ (async () => {
    if (site instanceof Error) throw site;
    return typeof site === "number" ? { ok: false, status: site } : { ok: true, status: 200, json: async () => site };
  });
  const r = await runOnce({ now: NOW, load: () => structuredClone(state), save, fetchFn, send, record, telegramReady: true, ...opts });
  return { ...r, texts: send.mock.calls.map((/** @type {any[]} */ c) => c[0]) };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  state = emptyState();
  save.mockClear();
  send = vi.fn(async () => ({ sent: true }));
  record = vi.fn(async () => {});
});

describe("첫 회차", () => {
  it("기준만 저장하고 0통, 같은 답이 또 와도 0통", async () => {
    const body = answer([notice("가"), notice("나")], { news: [{ id: "9", title: "종료", date: "2026-12-23", kind: "end", url: null }] });
    expect((await round(body)).texts).toEqual([]);
    expect(Object.keys(state.notices)).toEqual(["가", "나"]);
    expect((await round(body)).texts).toEqual([]);
  });
  it("빠진 자료가 있으면 기준을 안 잡는다 — 다음 회차에 다른 기관이 새 공고로 나가지 않게", async () => {
    await round(answer([notice("가")], { partial: ["myhome"] }));
    expect(state.ready).toBe(false);
    expect((await round(answer([notice("가")], { others: [notice("나", { agency: "강원개발공사" })] }))).texts).toEqual([]);
    expect(state.ready).toBe(true);
  });
});

describe("새 공고", () => {
  beforeEach(() => round(answer([notice("가")])));

  it("1통 — 결론 먼저, 한 공고 한 줄, 굵은 자리가 맞는다", async () => {
    const { texts } = await round(answer([notice("가"), notice("포항", { complexes: [{ name: "포항보운" }, {}, {}] })]));
    expect(texts).toEqual([
      "📋 LH 선착순 공고 알림\n2026년 12월 24일(목) 09:10\n\n■ 결론\n새 공고 1건이 있습니다.\n\n1. 새 공고\n" +
        "  - 포항보운 외 2곳(경북) · 37세대 · 1억 2,550만원 ~ 1억 7,500만원 · 2027-10-31까지\n    → 공고: https://apply.lh.or.kr/포항",
    ]);
    const bold = send.mock.calls[0][1].entities.map((/** @type {any} */ e) => texts[0].substr(e.offset, e.length));
    expect(bold).toEqual(["📋 LH 선착순 공고 알림", "■ 결론", "1. 새 공고"]);
    expect((await round(answer([notice("가"), notice("포항")]))).texts).toEqual([]);
  });
  it("모르는 값은 0 이 아니라 까닭을 적고, 다른 기관은 이름을 붙인다", async () => {
    const other = notice("정선", { agency: "강원개발공사", regions: ["강원"], units: null, price: null });
    const a = await round(answer([notice("가")], { others: [other] }));
    expect(a.texts[0]).toContain("정선단지(강원개발공사 강원) · 세대수 — 공고문에서 확인 · 금액 — 공고문에서 확인 ·");
    const b = await round(answer([notice("가"), notice("다", { price: null })], { partial: ["myhome"] }));
    expect(b.texts[0]).toContain("금액 — 마이홈이 답하지 않음");
  });
  it("마감일을 모르면 그렇게 적고, 새 공고를 못 찾은 옛 공고는 「정정 중」을 붙인다", async () => {
    const { texts } = await round(answer([notice("가"), notice("나", { closeDate: null, correcting: true })]));
    expect(texts[0]).toContain(" · 마감일 — 공고문에서 확인 · 정정 중\n");
  });
  it("발송이 실패하면 다음 회차에 다시 보낸다", async () => {
    const body = answer([notice("가"), notice("나")]);
    send.mockResolvedValueOnce({ sent: false, reason: "텔레그램 API 500" });
    const failed = await round(body);
    expect(failed).toMatchObject({ ok: false, sent: 0, unsent: 1 });
    expect(state.notices).not.toHaveProperty("나");
    expect((await round(body)).texts).toHaveLength(1);
    expect((await round(body)).texts).toHaveLength(0);
  });
  it("길면 나눠 보내고, 못 보낸 통에 실린 것만 다시 보낸다", async () => {
    const many = Array.from({ length: 60 }, (_, i) => notice(`${"긴이름".repeat(15)}${i}번`));
    const body = answer([notice("가"), ...many]);
    send.mockResolvedValueOnce({ sent: true }).mockResolvedValueOnce({ sent: false });
    const first = await round(body);
    expect(first.texts.length).toBeGreaterThan(2);
    for (const t of first.texts) expect(t.length).toBeLessThanOrEqual(4096);
    const second = await round(body);
    expect(second.texts).toEqual([first.texts[1]]);
    const count = (/** @type {string} */ t) => t.match(/→ 공고/g)?.length ?? 0;
    expect(first.texts.reduce((/** @type {number} */ s, /** @type {string} */ t) => s + count(t), 0)).toBe(60);
  });
  it("상태를 못 쓰면 보내지 않는다(10분마다 같은 글이 나가지 않게)", async () => {
    const broken = () => {
      throw new Error("EACCES");
    };
    await expect(round(answer([notice("가"), notice("나")]), { save: broken })).rejects.toThrow("EACCES");
    expect(send).not.toHaveBeenCalled();
  });
});

describe("정정", () => {
  const old = notice("1", { title: "대전 선착순 공고" });
  const fixed = notice("2", { title: "대전 선착순 공고", corrected: true, correctionReason: "세대수\n변경", noticeDate: "2026-12-15" });
  beforeEach(() => round(answer([old])));

  it("「고친 공고」로 한 번만 — 새 공고도 종료도 아니다", async () => {
    const { texts } = await round(answer([fixed]));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("고친 공고 1건이 있습니다.");
    expect(texts[0]).toContain("→ 고친 까닭: 세대수 변경");
    for (let i = 0; i < 3; i++) expect((await round(answer([fixed]))).texts).toEqual([]);
    expect(Object.keys(state.notices)).toEqual(["2"]);
  });
  it("한 회차 비었다가 정정본으로 돌아와도 「판매 종료」를 같이 보내지 않는다", async () => {
    await round(answer([]));
    const { texts } = await round(answer([fixed]));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("고친 공고 1건이 있습니다.");
    expect(texts[0]).not.toContain("판매 종료");
  });
  it("발송이 실패하면 다음에도 「고친 공고」다", async () => {
    send.mockResolvedValueOnce({ sent: false });
    await round(answer([fixed]));
    expect((await round(answer([fixed]))).texts[0]).toContain("고친 공고 1건");
  });
  it("정정이 내려가 앞 공고가 다시 보여도 알리지 않는다", async () => {
    await round(answer([fixed]));
    expect((await round(answer([old]))).texts).toEqual([]);
    expect(Object.keys(state.notices)).toEqual(["1"]);
  });
  it("시도나 기관이 다르면 이름이 같아도 「고친 공고」가 아니라 새 공고이고, 앞 공고는 따로 종료된다", async () => {
    for (const over of [{ regions: ["충남"] }, { agency: "대전도시공사" }]) {
      state = emptyState();
      await round(answer([old]));
      const other = answer([{ ...fixed, ...over }]);
      expect((await round(other)).texts[0]).toContain("새 공고 1건이 있습니다.");
      expect((await round(other)).texts[0]).toContain("판매 종료 1건이 있습니다.");
    }
  });
  it("옛 공고 하나는 새 공고 하나하고만 짝짓는다", async () => {
    const { texts } = await round(answer([fixed, { ...fixed, id: "3" }]));
    expect(texts[0]).toContain("새 공고 1건, 고친 공고 1건이 있습니다.");
  });
  it("제목이 같아도 옛 공고가 그대로 있으면 새 공고다", async () => {
    expect((await round(answer([old, notice("3", { title: "대전 선착순 공고", regions: ["충남"] })]))).texts[0]).toContain("새 공고 1건");
  });
});

describe("판매 종료", () => {
  beforeEach(() => round(answer([notice("가"), notice("나", { closeDate: "2026-12-23" })])));

  it("두 회차 잇달아 안 보일 때 한 번, 까닭을 나눠 적는다", async () => {
    expect((await round(answer([]))).texts).toEqual([]);
    const { texts } = await round(answer([]));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("1. 판매 종료\n  - 가단지(경북) · 마감일(2027-10-31) 전에 공고 목록에서 내려감\n    → 공고: https://apply.lh.or.kr/가");
    expect(texts[0]).toContain("나단지(경북) · 마감일(2026-12-23)이 지남");
    expect((await round(answer([]))).texts).toEqual([]);
  });
  it("한 회차만 빠졌다 돌아오면 처음부터 다시 센다", async () => {
    const both = answer([notice("가"), notice("나")]);
    for (const body of [answer([notice("나")]), both, answer([notice("나")]), both]) expect((await round(body)).texts).toEqual([]);
  });
  it("같은 답을 두 번 읽은 것은 한 번이다 — 앞서 본 답보다 오래된 답도 세지 않는다", async () => {
    const [older, flawed, next] = [at(9), at(5), at(1)];
    for (const fetchedAt of [flawed, flawed, older, flawed]) expect((await round(answer([], { fetchedAt }))).texts).toEqual([]);
    expect(state.notices["가"].missed).toBe(1);
    expect((await round(answer([], { fetchedAt: next }))).texts).toHaveLength(1);
  });
  it("종료를 못 보냈으면 같은 답이어도 다음 회차에 다시 보낸다", async () => {
    await round(answer([]));
    const again = answer([], { fetchedAt: at(1) });
    send.mockResolvedValueOnce({ sent: false });
    await round(again);
    expect((await round(again)).texts).toHaveLength(1);
  });
  it("마감일을 모르던 공고가 사라지면 마감일 이야기를 하지 않는다", async () => {
    state = emptyState();
    await round(answer([notice("다", { closeDate: null })]));
    await round(answer([]));
    expect((await round(answer([]))).texts[0]).toContain("다단지(경북) · 공고 목록에서 내려감");
  });
  it("빠진 자료가 있는 회차의 이름으로 덮지 않는다", async () => {
    await round(answer([notice("가", { complexes: [] }), notice("나")], { partial: ["detail"] }));
    await round(answer([notice("나")]));
    expect((await round(answer([notice("나")]))).texts[0]).toContain("- 가단지(경북) · ");
  });
  it("빠진 자료가 있는 회차는 세지 않는다", async () => {
    const lack = answer([], { partial: ["myhome"] });
    for (let i = 0; i < 4; i++) expect((await round(lack)).texts).toEqual([]);
    expect((await round(answer([]))).texts).toEqual([]);
    expect((await round(answer([]))).texts).toHaveLength(1);
  });
  it("발송이 실패하면 다시 보낸다", async () => {
    await round(answer([]));
    send.mockResolvedValueOnce({ sent: false });
    await round(answer([]));
    expect((await round(answer([]))).texts).toHaveLength(1);
  });
});

describe("판매 소식", () => {
  it("시작·종료만 한 번씩 알리고, 남은 집 목록은 알리지 않는다", async () => {
    await round(answer([]));
    const news = [
      { id: "1", title: "빛가람LH3단지 일반매각 공고 종료 안내", date: "2026-12-23", kind: "end", url: "https://apply.lh.or.kr/n1" },
      { id: "2", title: "원주무실 선착순 동호지정 개시", date: "2026-12-23", kind: "start", url: null },
      { id: "3", title: "잔여세대 목록", date: "2026-12-23", kind: "list", url: null },
    ];
    const { texts } = await round(answer([], { news }));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("판매 시작 소식 1건, 판매 종료 소식 1건이 있습니다.");
    expect(texts[0]).not.toContain("잔여세대 목록");
    expect((await round(answer([], { news }))).texts).toEqual([]);
  });
});

describe("확인 실패", () => {
  it("6번 잇달아 실패하면 한 번, 다시 되면 한 번", async () => {
    await round(answer([notice("가")]));
    for (let i = 1; i < FAIL_LIMIT; i++) expect(await round(502)).toMatchObject({ ok: false, texts: [] });
    const sixth = await round(new Error("fetch failed"));
    expect(sixth.texts).toHaveLength(1);
    expect(sixth.texts[0]).toContain("■ 결론 LH 선착순 공고를 한 시간 가까이 확인하지 못했습니다.");
    expect(sixth.texts[0]).toContain("6번 잇달아 실패 — 우리 사이트에 연결하지 못함");
    expect(sixth.texts[0]).not.toContain("fetch failed");
    for (let i = 0; i < 8; i++) expect((await round(502)).texts).toEqual([]);
    const back = await round(answer([notice("가"), notice("나")]));
    expect(back.texts[0]).toContain("다시 됩니다");
    expect(back.texts[1]).toContain("새 공고 1건");
    expect((await round(answer([notice("가"), notice("나")]))).texts).toEqual([]);
  });
  it("「다시 됩니다」를 못 보냈으면 다음 회차에 다시 보낸다", async () => {
    for (let i = 0; i < FAIL_LIMIT; i++) await round(502);
    send.mockResolvedValueOnce({ sent: false });
    await round(answer([]));
    expect((await round(answer([]))).texts[0]).toContain("다시 됩니다");
    expect((await round(answer([]))).texts).toEqual([]);
  });
  it("사이트가 앞서 받은 답만 주면 성공이 아니라 실패다", async () => {
    await round(answer([notice("가")]));
    expect((await round(answer([], { fetchedAt: at(STALE_MIN + 1) }))).ok).toBe(false);
    expect(state).toMatchObject({ fails: 1, notices: { 가: { missed: 0 } } });
    expect((await round(answer([notice("가")], { fetchedAt: at(STALE_MIN - 1) }))).ok).toBe(true);
  });
  it("사이사이 성공하면 처음부터 센다", async () => {
    for (let i = 0; i < 10; i++) expect((await round(i % 5 === 4 ? answer([]) : 502)).texts).toEqual([]);
  });
  it("받은 시각이 없거나 못 읽는 답도 실패다", async () => {
    await round(answer([notice("가")]));
    for (const fetchedAt of [undefined, null, "방금"]) expect((await round(answer([notice("가")], { fetchedAt }))).ok).toBe(false);
    expect(state.fails).toBe(3);
  });
  it("모양이 다른 답은 0건이 아니라 실패다 — 종료로 세지 않는다", async () => {
    await round(answer([notice("가")]));
    for (const bad of [{ ok: false }, { ok: true, notices: [] }, null]) expect((await round(bad)).ok).toBe(false);
    expect(state.notices["가"].missed).toBe(0);
  });
});

describe("실행 기록과 --dry-run", () => {
  it("못 보낸 알림이 있으면 그날 실패 한 줄, 다시 되면 성공 한 줄", async () => {
    const body = answer([notice("가"), notice("나")]);
    await round(answer([notice("가")]), { record: vi.fn() });
    state.recordedDay = null;
    send.mockResolvedValueOnce({ sent: false });
    await round(body);
    expect(record).toHaveBeenCalledWith("lh-sale-watch", {
      status: "failure", ok: 0, fail: 1, skip: 0, startedAt: NOW.toISOString(),
      errorMessage: "텔레그램 알림 1통을 못 보냄 — 까닭은 lh-sale-watch.log",
    });
    send.mockResolvedValueOnce({ sent: false });
    await round(answer([notice("가"), notice("나"), notice("다")]));
    await round(answer([notice("가"), notice("나"), notice("다")]));
    expect(record.mock.calls.map((/** @type {any[]} */ c) => c[1].status)).toEqual(["failure", "success"]);
  });
  it("성공으로 적은 날에도 뒤에 못 보내면 실패를 남긴다", async () => {
    await round(answer([notice("가")]));
    send.mockResolvedValueOnce({ sent: false });
    await round(answer([notice("가"), notice("나")]));
    expect(record.mock.calls.map((/** @type {any[]} */ c) => c[1].status)).toEqual(["success", "failure"]);
  });
  it.each([1, 11, 40])("공고가 %i개여도 못 보낸 알림과 못 잡은 기준을 감시 ⑬ 이 한 번씩 잡는다", async (count) => {
    const many = Array.from({ length: count }, (_, i) => notice(`공고${i}`));
    /** 남긴 기록을 감시가 읽는 행으로 옮겨 진짜 판정 함수에 넣는다 */
    const alarms = () =>
      checkLocalFailures(
        record.mock.calls.map((/** @type {any[]} */ [collector, r]) => ({
          collector, status: r.status, ok_count: r.ok, fail_count: r.fail, error_message: r.errorMessage ?? null, finished_at: NOW.toISOString(),
        })),
        { now: NOW }
      ).map((i) => i.detail);
    await round(answer(many, { partial: ["myhome"] }));
    expect(alarms()).toEqual([expect.stringContaining("기준을 아직 못 잡음")]);

    state = emptyState();
    record.mockClear();
    await round(answer(many.slice(1)));
    send.mockResolvedValue({ sent: false });
    await round(answer(many));
    expect(record.mock.calls.map((/** @type {any[]} */ c) => c[1].status)).toEqual(["success", "failure"]);
    expect(alarms()).toEqual([expect.stringContaining("1통을 못 보냄")]);
  });
  it("확인 실패 알림조차 못 보내도 실패로 남긴다", async () => {
    for (let i = 1; i < FAIL_LIMIT; i++) await round(502);
    send.mockResolvedValueOnce({ sent: false });
    await round(502);
    expect(record).toHaveBeenCalledWith("lh-sale-watch", expect.objectContaining({ status: "failure", ok: 0, fail: 1 }));
  });
  it("기준을 못 잡은 날은 실패다 — 무엇이 빠졌는지 적는다", async () => {
    await round(answer([notice("가")], { partial: ["myhome"] }));
    await round(answer([notice("가")], { partial: ["myhome"] }));
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][1]).toMatchObject({ status: "failure", errorMessage: "알림 기준을 아직 못 잡음 — 빠진 자료: myhome" });
  });
  it("텔레그램 설정이 없으면 첫 회차에 바로 실패 — 창구도 안 부르고 기준도 안 잡는다", async () => {
    const fetchFn = vi.fn();
    const r = await round(answer([notice("가")]), { telegramReady: false, fetchFn });
    expect(r.ok).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(state.ready).toBe(false);
    expect(record).toHaveBeenCalledWith("lh-sale-watch", expect.objectContaining({ status: "failure", errorMessage: "텔레그램 설정이 없어 알릴 수 없음" }));
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    expect((await round(answer([notice("가")]), { telegramReady: undefined, fetchFn })).ok).toBe(false);
    vi.unstubAllEnvs();
  });
  it("하루 첫 성공 때만 한 줄 — 한 번 확인 못 한 것은 기록하지 않는다", async () => {
    await round(502);
    expect(record).not.toHaveBeenCalled();
    await round(answer([notice("가")]));
    await round(answer([notice("가")]));
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith("lh-sale-watch", expect.objectContaining({ status: "success", ok: 1, skip: 0 }));
    // 한국 자정을 넘기면 다음 날
    await round(answer([]), { now: new Date("2026-12-24T15:00:00Z") });
    expect(record).toHaveBeenCalledTimes(2);
    expect(record).toHaveBeenLastCalledWith("lh-sale-watch", expect.objectContaining({ ok: 0, skip: 1 }));
  });
  it("--dry-run 은 글만 찍는다", async () => {
    await round(answer([notice("가")]));
    save.mockClear();
    record.mockClear();
    const print = vi.fn();
    const { texts } = await round(answer([notice("가"), notice("나")]), { dryRun: true, print });
    expect(print).toHaveBeenCalledWith(expect.stringContaining("새 공고 1건"));
    expect([texts.length, save.mock.calls.length, record.mock.calls.length]).toEqual([0, 0, 0]);
  });
});

describe("상태 파일", () => {
  it("쓰고 읽는다 · 없으면 새로 · 깨졌으면 기준을 새로 잡는다", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lh-sale-watch-"));
    const file = path.join(dir, "state.json");
    try {
      expect(readState(file)).toEqual(emptyState());
      writeState(file, { ...emptyState(), ready: true, fails: 3 });
      expect(readState(file)).toMatchObject({ ready: true, fails: 3 });
      writeFileSync(file, "{깨짐");
      expect(readState(file)).toEqual(emptyState());
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
  it("git 이 상태 파일을 무시한다", () => {
    expect(readFileSync(new URL("../.gitignore", import.meta.url), "utf8")).toMatch(/^\.lh-sale-watch-state\.json\r?$/m);
  });
});
