// @ts-check
/**
 * collect-applyhome-seed.mjs main 끝까지 — 카카오 검색 실패가 「좌표 없는 INSERT」 로 새지 않는지(그집얼마 세션570).
 * 진짜 kakaoSearch·fetchWithRetry·중복 판정을 태우고, 밖은 가짜 fetch · 가짜 시계 · 가짜 DB 다(외부 호출·쓰기·기다림 0).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  /** @type {any[]} */ inserted: [],
  /** @type {any[]} */ runs: [],
  /** @type {any[]} 이미 있는 단지 */ existing: [],
}));

vi.stubEnv("MOLIT_KEY", "test-key");
vi.stubEnv("KAKAO_KEY", "test-key");
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return {
    ...orig,
    loadEnv: () => {},
    getSupabase: () => ({}),
    selectAll: async () => h.existing,
    upsertBatch: async (/** @type {string} */ _t, /** @type {any[]} */ rows) => { h.inserted.push(...rows); return rows.length; },
    recordApiQuota: async () => {},
    recordCollectorRun: async (/** @type {string} */ _p, /** @type {any} */ run) => { h.runs.push(run); },
  };
});

const { main } = await import("./collect-applyhome-seed.mjs");
const { extractWarnRuns } = await import("../monitor-briefing.mjs");

/**
 * 공고 행 — 주소의 지번(1001~)이 후보 번호다.
 * @param {string} name
 * @param {number} i
 */
const row = (name, i) => ({
  HOUSE_MANAGE_NO: 2026900000 + i, HOUSE_NM: name, HSSPLY_ADRES: `부산광역시 해운대구 중동 ${1001 + i}번지`,
  RCRIT_PBLANC_DE: "2026-12-01", SUBSCRPT_AREA_CODE: "200", TOT_SUPLY_HSHLDCO: 10,
});
// 이름이 서로 닮지 않아야 배치 중복으로 접히지 않는다
const NAMES = ["가온누리", "푸른솔", "한빛마을", "별내리", "동산채", "서해숲"];
const rows = NAMES.map(row);
// 보류 비율(10%) 경계용 스무 곳 — 이름이 한 글자도 안 겹친다
const rows20 = [..."가나다라마바사아자차카타파하거너더러머버"].map((c) => row(c.repeat(4), "가나다라마바사아자차카타파하거너더러머버".indexOf(c)));
const json = (/** @type {unknown} */ body, status = 200) => new Response(JSON.stringify(body), { status });
const timeout = () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); };

/** @type {string[]} */
let logs = [];
/** @type {string[]} */
let errors = [];
/** @type {number[]} 카카오 주소검색을 받은 후보 번호(1부터) */
let asked = [];

/** @type {string[]} 카카오 이름검색 질의 */
let named = [];

/**
 * main 을 끝까지 돌린다.
 * @param {(n: number) => Response | null} address 후보 번호(1부터) → 카카오 주소검색 답 · null = 정상 1건
 * @param {any[]} [list]
 * @param {(q: string) => Response} [keyword] 카카오 이름검색 답 — 기본은 정상 0건
 * @returns {Promise<string>} "끝" 또는 "던짐: 문구"
 */
async function run(address, list = rows, keyword = () => json({ documents: [] })) {
  vi.stubGlobal("fetch", async (/** @type {string} */ u) => {
    const url = new URL(u);
    if (url.hostname === "api.odcloud.kr") return json({ data: list, totalCount: list.length });
    if (url.pathname.endsWith("/keyword.json")) {
      const q = url.searchParams.get("query") ?? "";
      named.push(q);
      return keyword(q);
    }
    if (!url.pathname.endsWith("/address.json")) throw new Error(`예상 밖 호출 ${url}`);
    const lot = Number(/(\d+)번지/.exec(url.searchParams.get("query") ?? "")?.[1]);
    asked.push(lot - 1000);
    return address(lot - 1000)
      ?? json({ documents: [{ address_type: "REGION_ADDR", address_name: `부산 해운대구 중동 ${lot}`, y: String(35 + lot / 1e4), x: "129.16" }] });
  });
  const done = main().then(() => "끝", (/** @type {Error} */ e) => `던짐: ${e.message}`);
  await vi.runAllTimersAsync();
  return done;
}
const insertedNames = () => h.inserted.map((r) => r.name).sort();
const without = (/** @type {number[]} */ ...ns) => NAMES.filter((_, i) => !ns.includes(i + 1)).sort();

beforeEach(() => {
  h.inserted = []; h.runs = []; h.existing = []; logs = []; errors = []; asked = []; named = [];
  vi.useFakeTimers();
  vi.spyOn(process, "exit").mockImplementation(/** @type {any} */ (() => undefined));
  vi.spyOn(console, "log").mockImplementation((m) => { logs.push(String(m)); });
  vi.spyOn(console, "error").mockImplementation((m) => { errors.push(String(m)); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("씨앗 main — 공고 목록이 비어 옴", () => {
  it("★ 200 + 0건이면 던진다 — success 로 기록하지 않는다", async () => {
    expect(await run(() => null, [])).toBe("던짐: 청약홈 응답이 모자람 — 받은 0건 / 전체 0건 (getRemndrLttotPblancDetail)");
    expect(h.runs).toEqual([]);
    expect(h.inserted).toEqual([]);
  });
});

describe("씨앗 main — 보류가 초록으로 묻히지 않는다", () => {
  const bad = (/** @type {number[]} */ ...ns) => (/** @type {number} */ n) => (ns.includes(n) ? json({}, 502) : null);

  it("보류 0곳 → success, 경고 글 없음", async () => {
    await run(() => null, rows20);
    expect(h.runs[0]).toMatchObject({ status: "success", ok: 20 });
    expect(h.runs[0].errorMessage).toBeUndefined();
    expect(process.exit).not.toHaveBeenCalled();
  });

  it("★ 꼭 10%(20곳 중 2곳) → success 지만 경고 단계 표식 · 브리핑이 그대로 읽는다", async () => {
    await run(bad(3, 9), rows20);
    expect(h.runs[0]).toMatchObject({ status: "success", ok: 18, skip: 2, errorMessage: "WARN_STEPS: kakao-held-2" });
    expect(extractWarnRuns([{ collector: "applyhome-seed", status: h.runs[0].status, error_message: h.runs[0].errorMessage }]))
      .toEqual([{ collector: "applyhome-seed", steps: ["kakao-held-2"] }]);
    expect(process.exit).not.toHaveBeenCalled();
  });

  it("★ 10% 초과(20곳 중 3곳) → failure · exit 1 — 좌표를 받은 곳은 그대로 등록한다", async () => {
    await run(bad(3, 9, 15), rows20);
    expect(h.runs[0]).toMatchObject({ status: "failure", ok: 17, skip: 3, errorMessage: "카카오 검색 실패로 보류 3/20곳 (10% 초과)" });
    expect(h.inserted).toHaveLength(17);
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it("★ 비율의 분모는 전체 후보다 — 중복으로 빠진 11곳도 센다(등록 7 + 보류 2 로 나누면 22%)", async () => {
    h.existing = rows20.slice(9).map((r, i) => ({ id: `ap-${i}`, name: r.HOUSE_NM, region: "부산", lat: 35 + (1010 + i) / 1e4, lng: 129.16 }));
    await run(bad(3, 9), rows20);
    expect(h.inserted).toHaveLength(7);
    expect(h.runs[0]).toMatchObject({ status: "success", ok: 7, skip: 13, errorMessage: "WARN_STEPS: kakao-held-2" });
    expect(process.exit).not.toHaveBeenCalled();
  });
});

describe("씨앗 main — 카카오 이름검색 실패(주소로는 못 찾은 후보)", () => {
  const none = () => json({ documents: [] });

  it("진짜 못 찾음(200 빈 결과)은 예전대로 좌표 없이 등록한다", async () => {
    expect(await run((n) => (n === 3 ? none() : null))).toBe("끝");
    expect(insertedNames()).toEqual(without());
    expect(h.inserted.filter((r) => r.lat == null).map((r) => r.name)).toEqual([NAMES[2]]);
    expect(h.runs[0]).toMatchObject({ status: "success", ok: 6, skip: 0 });
    expect(h.runs[0].errorMessage).toBeUndefined();
  });

  it.each([
    ["401", () => json({}, 401), "이름검색 거절 (HTTP 401)"],
    ["403", () => json({}, 403), "이름검색 거절 (HTTP 403)"],
    ["한도 초과", () => json({ code: -10, msg: "API limit has been exceeded." }, 400), "이름검색 한도 초과 (code -10)"],
  ])("★ 이름검색만 %s 이어도 첫 후보에서 멈춘다", async (_name, bad, msg) => {
    expect(await run(none, rows, bad)).toContain(msg);
    expect(h.inserted).toEqual([]);
    expect(h.runs).toEqual([]);
    expect(new Set(asked)).toEqual(new Set([1]));
  });

  it.each([
    ["503", () => json({}, 503)],
    ["404", () => json({}, 404)],
    ["400(-2)", () => json({ code: -2, msg: "wrong query" }, 400)],
    ["200 인데 documents 없음", () => json({})],
    ["응답 없음", timeout],
  ])("★ 한 후보의 이름검색만 %s → 그 후보만 보류, 좌표 없는 등록 0", async (_name, bad) => {
    expect(await run((n) => (n === 3 ? none() : null), rows, bad)).toBe("끝");
    expect(insertedNames()).toEqual(without(3));
    expect(h.inserted.every((r) => r.lat != null)).toBe(true);
    expect(logs.join("\n")).toContain(`[보류·카카오] ${NAMES[2]}`);
  });

  it("★ 주소검색은 되는데 이름검색이 연속 3곳 막히면 멈춘다", async () => {
    expect(await run(none, rows, () => json({}, 502))).toBe("던짐: HTTP 502");
    expect(h.inserted).toEqual([]);
    expect(Math.max(...asked)).toBe(3);
    expect(named.length).toBeGreaterThan(0);
  });
});

describe("씨앗 main — 카카오 주소검색 실패", () => {
  it("전부 정상이면 여섯 곳 다 좌표와 함께 들어가고 보류 글이 없다", async () => {
    expect(await run(() => null)).toBe("끝");
    expect(insertedNames()).toEqual(without());
    expect(h.inserted.every((r) => r.lat != null && r.lng != null)).toBe(true);
    expect(logs.join("\n")).not.toContain("카카오 보류");
  });

  it.each([
    ["500", () => json({}, 500)],
    ["502", () => json({}, 502)],
    ["404", () => json({}, 404)],
    ["400(-7 점검)", () => json({ code: -7 }, 400)],
    ["200 인데 documents 없음", () => json({})],
    ["응답 없음", timeout],
  ])("★ 한 주소만 계속 %s → 그 후보만 보류하고 나머지는 들어간다", async (_name, bad) => {
    expect(await run((n) => (n === 3 ? bad() : null))).toBe("끝");
    expect(insertedNames()).toEqual(without(3));
    expect(h.inserted.every((r) => r.lat != null)).toBe(true); // 좌표 없는 INSERT 0
    expect(logs.join("\n")).toContain(`[보류·카카오] ${NAMES[2]}`);
    expect(logs.filter((l) => l.includes("=== 완료 ==="))).toEqual([expect.stringContaining(`카카오 보류 1곳(다음 회차에 다시): ${NAMES[2]}`)]);
    expect(h.runs[0]).toMatchObject({ ok: 5, skip: 1, fail: 0 });
  });

  it("★ 연속 3곳이면 던져 멈춘다 — 앞에서 받은 후보도 넣지 않고, 뒤 후보는 부르지 않는다", async () => {
    expect(await run((n) => (n >= 2 ? json({}, 502) : null))).toBe("던짐: HTTP 502");
    expect(h.inserted).toEqual([]);
    expect(Math.max(...asked)).toBe(4);
  });

  it("★ 보류·멈춤 로그에 몇 번째 후보인지와 원인 코드가 남고, 열쇠는 안 찍힌다", async () => {
    const cut = (/** @type {string} */ code) => { throw new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code }) }); };
    expect(await run((n) => (n === 2 ? cut("ECONNRESET") : n === 3 ? timeout() : n === 4 ? cut("ETIMEDOUT") : null))).toBe("던짐: fetch failed");
    const held = logs.filter((l) => l.includes("[보류·카카오]"));
    expect(held).toEqual([
      expect.stringContaining("2/6번째 후보 · fetch failed · 원인 코드 ECONNRESET"),
      expect.stringContaining("3/6번째 후보 · The operation was aborted due to timeout · 원인 코드 없음"),
    ]);
    expect(errors.join("\n")).toContain("카카오 검색에서 멈춤 — 4/6번째 후보 · fetch failed · 원인 코드 ETIMEDOUT");
    expect([...logs, ...errors].join("\n")).not.toMatch(/test-key|KakaoAK/);
  });

  it("★ 띄엄띄엄 3곳은 연속이 아니다 — 셋 다 보류하고 끝까지 간다", async () => {
    expect(await run((n) => ([1, 2, 4].includes(n) ? json({}, 502) : null))).toBe("끝");
    expect(insertedNames()).toEqual(without(1, 2, 4));
    expect(logs.join("\n")).toContain("카카오 보류 3곳");
  });

  it("★ 주소 없는 후보는 카카오를 안 불렀으니 연속을 끊지 않는다", async () => {
    const list = rows.map((r, i) => (i === 2 ? { ...r, HSSPLY_ADRES: "" } : r));
    expect(await run(() => json({}, 502), list)).toBe("던짐: HTTP 502");
    expect(Math.max(...asked)).toBe(4);
  });

  it.each([
    ["401", () => json({}, 401), "거절 (HTTP 401)"],
    ["403", () => json({}, 403), "거절 (HTTP 403)"],
    ["한도 초과", () => json({ code: -10, msg: "API limit has been exceeded." }, 400), "한도 초과 (code -10)"],
  ])("★ %s 이면 첫 후보에서 멈춘다 — 좌표 없이 success 로 끝나지 않는다", async (_name, bad, msg) => {
    expect(await run(() => bad())).toContain(msg);
    expect(h.inserted).toEqual([]);
    expect(h.runs).toEqual([]);
    expect(new Set(asked)).toEqual(new Set([1]));
  });

  it("400(-2)은 그 주소 글자만의 문제 — 못 찾음으로 보고 이름검색으로 넘어간다", async () => {
    expect(await run((n) => (n === 3 ? json({ code: -2, msg: "wrong query" }, 400) : null))).toBe("끝");
    expect(named.length).toBeGreaterThan(0);
    expect(insertedNames()).toEqual(without());
    expect(logs.join("\n")).not.toContain("카카오 보류");
  });

  it("dry-run 요약에도 보류 수를 적는다", async () => {
    process.argv.push("--dry-run");
    try {
      expect(await run((n) => (n === 3 ? json({}, 502) : null))).toBe("끝");
    } finally {
      process.argv.pop();
    }
    expect(h.inserted).toEqual([]);
    expect(logs.filter((l) => l.includes("DRY-RUN 요약"))).toEqual([expect.stringContaining("카카오 보류 1곳")]);
  });
});
