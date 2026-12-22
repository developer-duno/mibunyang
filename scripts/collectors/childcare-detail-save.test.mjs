// @ts-check
/**
 * childcare-detail.mjs 저장 재시도 — 2026-12-22 경남 합천군 한 곳의 저장이 게이트웨이 HTML 오류로 실패해
 * 회차가 failure 로 남은 사건(2u 세션570). main 을 끝까지 돌리되 DB 는 **진짜 supabase-js + 가짜 fetch** 다
 * (HTML 응답이 `{ error: { message: 본문 } }` 로 바뀌는 길을 그대로 탄다). 외부 호출·DB 쓰기·실제 기다림 0.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createClient } from "@supabase/supabase-js";

const h = vi.hoisted(() => ({
  /** @type {any} */ sb: null,
  /** @type {any[]} */ regions: [],
  /** @type {number[]} */ waits: [],
  /** @type {any[]} */ runs: [],
}));

vi.stubEnv("CHILDCARE_BASIC_API_KEY", "test-key");
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return {
    ...orig,
    loadEnv: () => {},
    getSupabase: () => h.sb,
    getMibuyangSupabase: () => h.sb,
    selectAll: async () => h.regions,
    fetchWithRetry: async () => new Response(
      "<response><item><stcode>A1</stcode><crname>해솔</crname><crtypename>국공립</crtypename></item></response>",
    ),
    sleep: async (/** @type {number} */ ms) => { h.waits.push(ms); },
    recordApiQuota: async () => {},
    recordCollectorRun: async (/** @type {string} */ _phase, /** @type {any} */ run) => { h.runs.push(run); },
  };
});

const { main, isMomentarySaveFailure } = await import("./childcare-detail.mjs");

const HTML = `<html>\n<head><title>502 Bad Gateway</title></head>\n<body>${"긴 본문 ".repeat(200)}</body>\n</html>`;
const html502 = () => new Response(HTML, { status: 502 });
const saved = () => new Response(null, { status: 204 });
/** @param {number} status @param {string} code @param {string} message */
const dbError = (status, code, message) => () => new Response(JSON.stringify({ code, message, details: null, hint: null }), { status });

/** @type {Array<{ url: string, method: string | undefined, body: unknown }>} */
let patches = [];
/** @type {string[]} */
let errors = [];
/** @type {string[]} */
let logs = [];
/** @type {any} */
let exit;

/**
 * 저장 요청에 차례대로 답하게 하고 main 을 끝까지 돌린다(다 쓰면 마지막 답 되풀이).
 * @param {Array<() => Response>} replies
 */
async function run(replies) {
  h.sb = createClient("http://db.invalid", "test", {
    global: {
      fetch: /** @type {any} */ (async (/** @type {any} */ url, /** @type {any} */ init) => {
        const reply = replies[Math.min(patches.length, replies.length - 1)];
        patches.push({ url: String(url), method: init?.method, body: init?.body });
        return reply();
      }),
    },
  });
  await main();
}

/** 저장 재시도 기다림만(300ms 는 창구 호출 간격) */
const saveWaits = () => h.waits.filter((ms) => ms !== 300);

beforeEach(() => {
  patches = []; errors = []; logs = [];
  h.waits = []; h.runs = [];
  h.regions = [{ id: 77, region: "경남", gu: "합천군", recorded_at: "2026-12-01", childcare: { total: 1, facilities: [{ stcode: "A1", crname: "해솔" }] } }];
  exit = vi.spyOn(process, "exit").mockImplementation(/** @type {any} */ (() => undefined));
  vi.spyOn(console, "error").mockImplementation((m) => { errors.push(String(m)); });
  vi.spyOn(console, "log").mockImplementation((m) => { logs.push(String(m)); });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("저장 순간 오류", () => {
  it("★ 게이트웨이 HTML 오류 한 번 → 2초 뒤 같은 행에 같은 값으로 다시 저장, 회차 success", async () => {
    await run([html502, saved]);
    expect(patches.map((p) => p.method)).toEqual(["PATCH", "PATCH"]);
    expect(patches[1]).toEqual(patches[0]);
    expect(patches[0].url).toContain("/regions?id=eq.77");
    expect(saveWaits()).toEqual([2000]);
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toMatchObject({ status: "success", ok: 1, fail: 0, errorMessage: null });
    expect(exit).not.toHaveBeenCalled();
  });

  it("★ 끝내 안 되면 3번에서 멈추고 옛날처럼 실패로 센다 — 로그엔 오류문 첫 줄만", async () => {
    await run([html502]);
    expect(patches).toHaveLength(3);
    expect(saveWaits()).toEqual([2000, 5000]);
    expect(h.runs[0]).toMatchObject({ status: "failure", ok: 0, fail: 1, errorMessage: "UPDATE 실패 1" });
    expect(exit).toHaveBeenCalledWith(1);
    expect(errors).toContain("[update] ERROR: 경남 합천군: <html>");
    expect([...errors, ...logs].join("\n")).not.toContain("긴 본문");
  });

  it("★ 권한 오류는 다시 하지 않는다", async () => {
    await run([dbError(403, "42501", "permission denied for table regions")]);
    expect(patches).toHaveLength(1);
    expect(saveWaits()).toEqual([]);
    expect(h.runs[0]).toMatchObject({ status: "failure", errorMessage: "UPDATE 실패 1" });
    expect(errors).toContain("[update] ERROR: 경남 합천군: permission denied for table regions");
  });
});

describe("isMomentarySaveFailure", () => {
  it.each([
    ["성공", null, 204, false],
    ["응답 없음", { message: "TypeError: fetch failed", code: "" }, 0, true],
    ["게이트웨이 HTML 502", { message: HTML }, 502, true],
    ["DB 코드 없는 500", { message: HTML }, 500, true],
    ["PostgREST 가 DB 에 못 붙음", { message: "x", code: "PGRST001" }, 503, true],
    ["DB 시간 초과", { message: "canceling statement due to statement timeout", code: "57014" }, 500, true],
    ["DB 코드가 있는 500", { message: "boom", code: "XX000" }, 500, false],
    ["없는 칸", { message: "column does not exist", code: "PGRST204" }, 400, false],
    ["HTML 이어도 4xx", { message: HTML }, 403, false],
  ])("%s → %s", (_name, error, status, want) => {
    expect(isMomentarySaveFailure({ error, status: /** @type {number} */ (status) })).toBe(want);
  });
});
