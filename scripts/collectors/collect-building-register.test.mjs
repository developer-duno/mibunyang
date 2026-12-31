// @ts-check
/** 건축물대장 수집기 — 가짜 DB + 창구 실제 응답(`_bldrgst.fixture.json`)으로 한 회차를 통째로 돌린다. 외부 호출 0. */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { API_BASE, API_ENDPOINT, CANARY, EXIT_FAILURE, EXIT_FIRST_NEEDS_APPROVAL, NEWER_BATCH, PHASE, fetchAllTitles, fetchDealLots, main, maskKey, parseArgs, updateApartment, writeTitleBatch } from "./collect-building-register.mjs";
import { KaptResultError, REQUEST_DELAY, molitApiCall } from "./_molit-api.mjs";

const FX = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "_bldrgst.fixture.json"), "utf8"));
const NOW = new Date("2026-12-31T03:00:00Z");
const EMPTY = "28177|10200|0|0672|0000";

/**
 * 작은 메모리 DB — 이 수집기가 부르는 메서드만.
 * @param {Record<string, any[]>} tables @param {{ failInsert?: number; loseRow?: boolean; failUpdate?: string[]; onUpdate?: (id: string) => void }} [opts] failInsert = 원문 표 몇 번째 넣기를 실패시킬지(1부터)
 */
function fakeDb(tables, opts = {}) {
  /** @type {any[]} */ const writes = [];
  /** @type {string[]} */ const reads = [];
  let seq = 1000, inserts = 0;
  const from = (/** @type {string} */ t) => {
    /** @type {any} */ const q = { op: "select", f: [], eq: {}, ord: [], lim: null, head: false, ret: false };
    const add = (/** @type {(r: any) => boolean} */ fn) => { q.f.push(fn); return api; };
    const run = () => {
      const tb = tables[t];
      if (!tb) return { data: null, count: null, error: { code: "PGRST205", message: `Could not find the table 'public.${t}'` } };
      const hit = tb.filter((r) => q.f.every((/** @type {any} */ fn) => fn(r)));
      if (q.op === "insert") {
        if (t === "bld_register_title" && ++inserts === opts.failInsert) return { data: null, error: { message: "가짜 넣기 실패" } };
        for (const r of opts.loseRow && t === "bld_register_title" ? q.rows.slice(1) : q.rows) tb.push({ id: seq++, ...r });
        writes.push({ op: "insert", t, n: q.rows.length });
        return { data: null, error: null };
      }
      if (q.op === "update") {
        if (opts.failUpdate?.includes(q.eq.id)) return { data: null, error: { message: "가짜 갱신 실패" } };
        for (const r of hit) Object.assign(r, structuredClone(q.set));
        writes.push({ op: "update", t, id: q.eq.id, n: hit.length });
        opts.onUpdate?.(q.eq.id);
        return { data: q.ret ? hit.map((r) => ({ id: r.id })) : null, error: null };
      }
      if (q.op === "delete") { tables[t] = tb.filter((r) => !hit.includes(r)); writes.push({ op: "delete", t, n: hit.length }); return { data: null, error: null, count: hit.length }; }
      reads.push(t);
      const out = [...hit];
      for (const [k, asc] of [...q.ord].reverse()) out.sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (asc ? 1 : -1));
      return { data: q.head ? null : structuredClone(out.slice(0, q.lim ?? 1000)), error: null, count: hit.length };
    };
    /** @type {any} */ const api = {
      select: (/** @type {string} */ _c, /** @type {any} */ o) => { if (q.op === "select") q.head = !!o?.head; else q.ret = true; return api; },
      eq: (/** @type {string} */ k, /** @type {any} */ v) => { q.eq[k] = v; return add((r) => r[k] === v); },
      neq: (/** @type {string} */ k, /** @type {any} */ v) => add((r) => r[k] !== v),
      is: (/** @type {string} */ k, /** @type {any} */ v) => add((r) => (r[k] ?? null) === v),
      gt: (/** @type {string} */ k, /** @type {any} */ v) => add((r) => r[k] > v),
      order: (/** @type {string} */ k, /** @type {any} */ o) => { q.ord.push([k, o?.ascending !== false]); return api; },
      limit: (/** @type {number} */ n) => { q.lim = n; return api; },
      update: (/** @type {any} */ s) => { q.op = "update"; q.set = s; return api; },
      insert: (/** @type {any} */ rows) => { q.op = "insert"; q.rows = Array.isArray(rows) ? rows : [rows]; return api; },
      delete: () => { q.op = "delete"; return api; },
      then: (/** @type {any} */ ok, /** @type {any} */ bad) => Promise.resolve(run()).then(ok, bad),
    };
    return api;
  };
  return { client: { from }, writes, reads, tables };
}

/** @param {string} id @param {string} name @param {string} bjd @param {string | null} main @param {string} sub @param {number | null} units @param {Record<string, any>} [over] */
const apt = (id, name, bjd, main, sub, units, over = {}) => ({ id, name, region: "경기", gu: "가", address: null, bjd_code: bjd, lot_main: main, lot_sub: sub, completion: "202606", units, unit_source: null, naver_presale_no: null, complex_key: null,
  use_approved_on: null, use_approved_src: null, use_approved_checked_at: null, use_approved_basis: null, ...over });
const UJ = () => apt("ah-1", "의정부역 파밀리에Ⅰ", "4115010100", "127", "4", 82);
/** 동마다 날짜가 갈리는 단지(1979-08-30 · 1980-05-26). 입주 예정은 실제 준공 무렵 — 먼 앞날이면 「헐린 옛 건물」 검사에 걸린다. */
const EUNMA = () => apt("ah-2", "은마아파트", "1168010600", "316", "0", 4424, { completion: "198012" });
const GAEBONG = () => apt("ah-3", "개봉 루브루", "1153010700", "481", "0", 295);
const NONE = () => apt("ah-4", "아직 안 지은 곳", "2817710200", "672", "0", 100);
/** 우리 지번은 0줄이고 실거래 지번에 있는 단지(표본의 쌍용이 이 꼴). */
const SSANG = () => apt("ah-5", "쌍용 더 플래티넘 프리미어", "2817710200", "672", "0", 1696, { completion: "202312" });
/** 한 번에 확인되는 단지 여럿. @param {number} n */
const MANY = (n) => Array.from({ length: n }, (_, i) => ({ ...UJ(), id: `ah-${1000 + i}` }));
/** 검수 판정에 붙는 근거 둘. */
const EVIDENCE = [{ source: "naver_complex", value: "준공 2025-05", seen_on: "2026-12-31" }, { source: "molit_trade", value: "건축년도 2025", seen_on: "2026-12-31" }];
/** @param {any[]} apartments @param {Record<string, any[]>} [more] */
const tablesOf = (apartments, more = {}) => ({ apartments, apartment_trade_links: [], trade_deals: [], unsold_gov_list: [], bld_register_title: [], collector_runs: [], api_quota_log: [], ...more });
const SSANG_LINK = { apartment_trade_links: [{ id: 1, apartment_id: "ah-5", link_kind: "apt_seq", link_key: "41550-9", status: "active" }], trade_deals: [{ id: 1, apt_seq: "41550-9", trade_type: "sale", deal_month: "202601", sgg_cd: "41550", umd_cd: "25026", jibun_main: "898", jibun_sub: "0" }] };
/** 이미 한 번 돈 뒤의 DB(첫 회차 아님 — 대상의 절반을 봄)로 만드는 행들. @param {number} n */
const SEENS = (n) => Array.from({ length: n }, (_, i) => ({ ...SEEN(), id: `ah-9${i}` }));
const SEEN = () => apt("ah-90", "본 적 있는 곳", "2817710200", "672", "0", 10, { completion: "202001", use_approved_checked_at: "2026-12-30T00:00:00Z", use_approved_basis: { verdict: "no_rows", decisions_rev: null } });

/** 창구 흉내 — 실제 응답을 지번으로 찾아 준다. @param {(key: string, n: number) => void} [before] */
function fakeApi(before) {
  /** @type {any[]} */ const calls = [];
  const callApi = async (/** @type {any[]} */ ...a) => {
    const [, base, ep, p, , opts] = a;
    calls.push({ base, ep, p, opts });
    const key = `${p.sigunguCd}|${p.bjdongCd}|${p.platGbCd}|${p.bun}|${p.ji}`;
    opts.onRequest(); // 실제 함수처럼 요청마다 부른다
    before?.(key, calls.length);
    const page = FX.responses[key]?.[Number(p.pageNo) - 1];
    if (!page) throw new Error(`재료에 없는 지번 ${key} ${p.pageNo}쪽`);
    return structuredClone(page);
  };
  return { calls, keys: () => calls.map(({ p }) => `${p.sigunguCd}|${p.bjdongCd}|${p.platGbCd}|${p.bun}|${p.ji}`), callApi: /** @type {any} */ (callApi) };
}

let dir = "", dec = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bldrgst-")); dec = join(dir, "decisions.json"); writeFileSync(dec, '{"decisions":[]}'); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
/** 기다림을 바로 넘기고 기다린 길이를 적는다. */
const fastTimers = () => { const waits = /** @type {number[]} */ ([]); vi.spyOn(globalThis, "setTimeout").mockImplementation(/** @type {any} */ ((/** @type {() => void} */ fn, /** @type {number} */ ms) => { waits.push(ms); queueMicrotask(fn); return 0; })); return waits; };
/** @param {string[]} argv @param {ReturnType<typeof fakeDb>} db @param {ReturnType<typeof fakeApi>} api @param {Date} [now] */
const go = (argv, db, api, now = NOW) => main({ argv, sb: db.client, now, apiKey: "KEY", callApi: api.callApi, delayMs: 0, decisionsPath: dec, artifactsRoot: dir });
const dry = async (/** @type {any[]} */ apts, more = {}) => { const db = fakeDb(tablesOf(apts, more)), api = fakeApi(), path = join(dir, "impact.json"); return { r: await go(["--dry-run", `--impact-out=${path}`], db, api), db, api, path }; };
const of = (/** @type {ReturnType<typeof fakeDb>} */ db, /** @type {string} */ id) => db.tables.apartments.find((a) => a.id === id);
const lastRun = (/** @type {ReturnType<typeof fakeDb>} */ db) => db.tables.collector_runs.at(-1);

describe("인자", () => {
  it.each([[["--dry-run", "--impact-out=a"], { dryRun: true, budgetCalls: 3000 }], [["--apply"], { apply: true }], [["--apply", "--budget-calls=5"], { budgetCalls: 5 }], [["--apply", "--apply-from=x"], { applyFrom: "x" }]])("%j", (argv, want) => {
    expect(parseArgs(argv)).toMatchObject(want);
  });
  it.each([[[]], [["--dry-run", "--apply"]], [["--dry-run"]], [["--apply", "--force"]], [["--apply", "--impact-out="]], [["--dry-run", "--impact-out=a", "--apply-from=b"]], [["--apply", "--apply-from=a", "--undo=b"]], [["--apply", "--apply-from=a", "--budget-calls=5"]],
    [["--apply", "--apply-from=a", "--impact-out=a"]], [["--apply", "--budget-calls=0"]], [["--apply", "--budget-calls=-1"]], [["--apply", "--budget-calls=1", "--budget-calls=2"]]])("거부 %j", (argv) => { expect(() => parseArgs(argv)).toThrow(); });
});

describe("쪽 넘김", () => {
  const all = FX.responses["11530|10700|0|0481|0000"][0].response.body.items.item; // 34줄
  const page = (/** @type {any} */ item, total = 34) => ({ response: { header: { resultCode: "00" }, body: { items: { item }, totalCount: String(total) } } });
  it("끝까지 이어 받는다", async () => {
    const pages = [all.slice(0, 20), all.slice(20)];
    /** @type {number[]} */ const asked = [];
    expect(await fetchAllTitles(async (n) => { asked.push(n); return page(pages[n - 1]); })).toEqual(all);
    expect(asked).toEqual([1, 2]);
  });
  it("모자라거나 넘치면 던진다 — 반만 받은 것으로 판정하지 않는다", async () => {
    await expect(fetchAllTitles(async (n) => page(n === 1 ? all.slice(0, 20) : []))).rejects.toThrow("받은 줄 20 ≠ totalCount 34");
    await expect(fetchAllTitles(async () => page(all, 33))).rejects.toThrow("받은 줄 34 ≠ totalCount 33");
  });
  it("한 줄이면 배열이 아니어도 읽고, 0줄과 모르는 모양을 가른다", async () => {
    expect(await fetchAllTitles(async () => page(all[0], 1))).toEqual([all[0]]);
    expect(await fetchAllTitles(async () => FX.responses[EMPTY][0])).toEqual([]);
    expect(await fetchAllTitles(async () => ({}))).toEqual([]);
    await expect(fetchAllTitles(async () => ({ response: { header: {} } }))).rejects.toThrow("응답 모양이 다름");
  });
});

describe("미리보기", () => {
  it("판정하고 파일만 남긴다 — DB 쓰기 0 · 기록 0", async () => {
    const { r, db, api, path } = await dry([UJ(), EUNMA(), GAEBONG(), NONE(), SSANG()], SSANG_LINK);
    expect(db.writes).toEqual([]);
    expect(Object.fromEntries(r.impact.plan.map((/** @type {any} */ p) => [p.id, [p.action, p.after.on, p.after.basis.lot_src]]))).toEqual({
      "ah-1": ["write_date", "2025-05-29", "apartments"], "ah-2": ["write_split", null, "apartments"], "ah-3": ["write_checked", null, "apartments"], "ah-4": ["write_checked", null, "apartments"], "ah-5": ["write_date", "2023-12-29", "trade_deals"] });
    expect(r.impact.summary.byVerdict).toEqual({ ok: 2, no_rows: 1, no_apt_rows: 0, other_building: 1, needs_review: 0, dates_split: 1 });
    expect(r.impact.review.map((/** @type {any} */ x) => x.id).sort()).toEqual(["ah-2", "ah-3"]);
    expect(r.impact.plan.find((/** @type {any} */ p) => p.id === "ah-5").after.basis.tried.map((/** @type {any} */ t) => `${t.src}:${t.verdict}`)).toEqual(["apartments:no_rows", "trade_deals:ok"]);
    // 같은 지번(ah-4·ah-5 의 0줄 · 답을 아는 지번 = ah-5 의 실거래 지번)은 한 번만 묻는다
    expect(api.calls).toHaveLength(5);
    expect(api.keys()[0]).toBe(CANARY.lot.key);
    expect(r.impact.lowSim.map((/** @type {any} */ x) => [x.id, x.name_sim])).toEqual([["ah-1", 0.4]]);
    expect(r.impact.lowSim[0].titles).toMatchObject([{ mgm_bldrgst_pk: "1000000000000005742340", hhld_cnt: 82, use_apr_day: "2025-05-29" }]);
    expect(r.impact.review.find((/** @type {any} */ x) => x.id === "ah-2").titles.length).toBeGreaterThanOrEqual(28);
    expect(api.calls[0]).toMatchObject({ base: API_BASE, ep: API_ENDPOINT, p: { platGbCd: "0", numOfRows: "100", pageNo: "1", _type: "json" }, opts: { bigNumbersAsText: true } });
    expect(JSON.parse(readFileSync(path, "utf8")).summary.rows).toBe(5);
    expect(JSON.parse(readFileSync(`${path}.raw.json`, "utf8"))).toHaveLength(5);
  });
  it("첫 회차가 아니어도 미리보기는 쓰지 않는다 — 차단기에 걸려도 파일은 남는다", async () => {
    const { r, db } = await dry([...MANY(101), ...SEENS(101)]);
    expect(r).toMatchObject({ wrote: 0, impact: { mode: "dry-run", interrupted: false, breaker: { tripped: true } } });
    expect(r.exitCode).toBeUndefined();
    expect(db.writes).toEqual([]);
    const plain = await dry([UJ(), SEEN()]);
    expect(plain.r).toMatchObject({ wrote: 0, impact: { breaker: { tripped: false } } });
    expect(plain.db.writes).toEqual([]);
  });
  it("우리 지번에서 확인되면 실거래를 읽지 않는다", async () => {
    const { db } = await dry([UJ()], { ...SSANG_LINK, apartment_trade_links: [{ ...SSANG_LINK.apartment_trade_links[0], apartment_id: "ah-1" }] });
    expect(db.reads).not.toContain("trade_deals");
  });
  it("명단 번지로도 찾는다 — 행 수가 안 맞는(덜 들어온) batch 는 안 쓴다", async () => {
    const a = { ...NONE(), id: "ah-6", name: "의정부역 파밀리에Ⅰ", units: 82 }, helper = apt("ah-7", "이웃", "4115010100", "1", "0", 1, { address: "경기 가 의정부동 1", completion: "209901" });
    const gov = (/** @type {number} */ rows) => ({ unsold_gov_list: [{ id: 1, source: "gyeonggi", as_of: "2026-11-30", batch_id: "b", batch_rows: rows, fetched_at: "2026-12-01T00:00:00Z", address: "의정부동 127-4", apartment_id: "ah-6" }] });
    const byId = (/** @type {any} */ x) => x.r.impact.plan.find((/** @type {any} */ p) => p.id === "ah-6");
    expect(byId(await dry([a, helper], gov(1)))).toMatchObject({ action: "write_date", after: { basis: { lot_src: "govlist" } } });
    expect(byId(await dry([a, helper], gov(2)))).toMatchObject({ verdict: "no_rows" });
    // 같은 출처에 두 달이 있으면 새 달만, 같은 달을 두 번 받았으면 나중에 받은 것만 — 옛 번지로 묻지 않는다
    const row = gov(1).unsold_gov_list[0], older = { ...row, id: 2, as_of: "2026-10-31", batch_id: "a", address: "의정부동 1" };
    const sooner = { ...older, as_of: "2026-11-30", fetched_at: "2026-11-30T00:00:00Z" };
    for (const list of [[row, older], [older, row], [row, sooner], [sooner, row]]) expect(byId(await dry([a, helper], { unsold_gov_list: list }))).toMatchObject({ action: "write_date" });
  });
  it("세대 수는 묶음 것 — 구성원 행의 작은 값으로 떨어뜨리지 않는다", async () => {
    const { r } = await dry([{ ...UJ(), units: 5, complex_key: "k" }, apt("ah-8", "의정부역 파밀리에Ⅰ", "4115010100", null, "", 82, { complex_key: "k", completion: "209901" })]);
    expect(r.impact.plan[0]).toMatchObject({ verdict: "ok", after: { basis: { our_units: 82 } } });
  });
  it("물을 지번이 없는 행(산·블록)은 부르지 않고 센다", async () => {
    const { r, api } = await dry([{ ...UJ(), lot_main: "산12" }]);
    expect(api.keys()).toEqual([CANARY.lot.key]);
    expect(r.impact).toMatchObject({ noLot: 1, summary: { byVerdict: { no_rows: 1 } } });
  });
});

describe("첫 회차 — 승인 파일로만", () => {
  it.each([["아무도 안 봄", () => [UJ()]], ["1행만 반영됨", () => [UJ(), EUNMA(), SEEN()]]])("승인 파일 없는 --apply 는 거부(%s · 창구 0 · 쓰기 0 · 실패 기록)", async (_n, rows) => {
    const db = fakeDb(tablesOf(rows())), api = fakeApi();
    expect(await go(["--apply"], db, api)).toMatchObject({ wrote: 0, exitCode: EXIT_FIRST_NEEDS_APPROVAL });
    expect(api.calls).toHaveLength(0);
    expect(db.writes.filter((w) => !["collector_runs", "api_quota_log"].includes(w.t))).toEqual([]);
    expect(lastRun(db)).toMatchObject({ collector: PHASE, status: "failure", error_message: expect.stringMatching(/^BLDRGST_FIRST_NEEDS_APPROVAL/) });
  });
  it("승인한 미리보기를 창구를 다시 부르지 않고 그대로 쓴다 · 다시 돌리면 할 것 0", async () => {
    const { db, path } = await dry([UJ(), EUNMA(), GAEBONG(), NONE(), SSANG()], SSANG_LINK);
    const api = fakeApi(), later = new Date("2027-01-02T03:00:00Z");
    expect(await go(["--apply", `--apply-from=${path}`], db, api, later)).toMatchObject({ wrote: 5 });
    expect(api.calls).toHaveLength(0);
    expect(of(db, "ah-1")).toMatchObject({ use_approved_on: "2025-05-29", use_approved_src: "bldrgst", use_approved_checked_at: NOW.toISOString() });
    expect(of(db, "ah-2")).toMatchObject({ use_approved_on: null, use_approved_src: "bldrgst" });
    expect(of(db, "ah-3")).toMatchObject({ use_approved_on: null, use_approved_src: null, use_approved_basis: { verdict: "other_building" } });
    expect(db.tables.bld_register_title).toHaveLength(1 + 31 + 34 + 21); // 0줄 지번은 넣을 것이 없다
    expect(db.tables.bld_register_title.find((r) => r.apartment_id === "ah-1")).toMatchObject({ mgm_bldrgst_pk: "1000000000000005742340", batch_rows: 1, row_no: 1 });
    expect(lastRun(db)).toMatchObject({ status: "success", ok_count: 5, error_message: expect.stringContaining("BLDRGST_REVIEW 2") });
    const before = structuredClone(db.tables.apartments);
    expect(await go(["--apply", `--apply-from=${path}`], db, api, new Date("2027-01-02T04:00:00Z"))).toMatchObject({ wrote: 0 });
    expect(db.tables.apartments).toEqual(before);
  });
  it("그 사이 바뀐 행만 건너뛰고 나머지는 쓴다 · 실패로 알린다", async () => {
    const { db, path } = await dry([UJ(), EUNMA()]);
    of(db, "ah-2").use_approved_checked_at = "2026-12-31T05:00:00Z";
    expect(await go(["--apply", `--apply-from=${path}`], db, fakeApi())).toMatchObject({ wrote: 1, exitCode: EXIT_FAILURE });
    expect(of(db, "ah-2").use_approved_src).toBeNull();
    expect(lastRun(db).error_message).toMatch(/^BLDRGST_PLAN_MISMATCH 1\(ah-2\)/);
  });
  it("승인 뒤 우리 값이 바뀌어 판정이 달라진 행은 안 쓴다", async () => {
    const { db, path } = await dry([UJ(), EUNMA()]);
    of(db, "ah-1").units = 200;
    expect(await go(["--apply", `--apply-from=${path}`], db, fakeApi())).toMatchObject({ wrote: 1, exitCode: EXIT_FAILURE });
    expect(of(db, "ah-1").use_approved_checked_at).toBeNull();
  });
  it("쓸 행이 없는 승인 파일은 성공으로 치지 않는다", async () => {
    const { db, path } = await dry([apt("ah-1", "먼 앞날", "4115010100", "127", "4", 82, { completion: "209901" })]);
    await expect(go(["--apply", `--apply-from=${path}`], db, fakeApi())).rejects.toThrow("쓸 행이 없는");
    expect(lastRun(db).status).toBe("failure");
  });
  it("늦게 반영한 승인 파일은 더 나중에 받은 원문을 지우지 않는다(단지 값은 쓰고 수를 남긴다)", async () => {
    const { db, path } = await dry([UJ()]);
    db.tables.bld_register_title.push({ id: 1, q_key: "41150|10100|0|0127|0004", batch_id: "새것", fetched_at: "2027-01-01T03:00:00.000Z" });
    expect(await go(["--apply", `--apply-from=${path}`], db, fakeApi(), new Date("2027-01-02T03:00:00Z"))).toMatchObject({ wrote: 1 });
    expect(db.tables.bld_register_title.map((r) => r.batch_id)).toEqual(["새것"]);
    expect(of(db, "ah-1").use_approved_on).toBe("2025-05-29");
    expect(lastRun(db)).toMatchObject({ status: "success", error_message: expect.stringContaining("BLDRGST_NEWER_BATCH 1") });
  });
  it("원문 파일이 승인한 것과 다르면 아무것도 안 쓴다", async () => {
    const { db, path } = await dry([UJ()]);
    writeFileSync(`${path}.raw.json`, readFileSync(`${path}.raw.json`, "utf8").replace("20250529", "20250530"));
    await expect(go(["--apply", `--apply-from=${path}`], db, fakeApi())).rejects.toThrow("지문 다름");
    expect(of(db, "ah-1").use_approved_checked_at).toBeNull();
    expect(lastRun(db)).toMatchObject({ status: "failure", error_message: expect.stringMatching(/^BLDRGST_ERROR/) });
  });
});

describe("평시 --apply", () => {
  it("쓰고 기록한다 · 호출 수를 한도 표에 적는다 · 되돌리면 처음 값", async () => {
    const db = fakeDb(tablesOf([UJ(), SEEN()]));
    const start = structuredClone(db.tables.apartments);
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 1 });
    expect(of(db, "ah-1").use_approved_on).toBe("2025-05-29");
    expect(db.tables.api_quota_log).toMatchObject([{ collector: PHASE, call_count: 2 }]); // 답을 아는 지번 + 우리 지번
    expect(lastRun(db).error_message).toContain("BLDRGST_WROTE 확인 1 · 본 때만 0");
    const restore = readdirSync(dir).find((f) => f.startsWith("restore-"));
    expect(await main({ argv: ["--apply", `--undo=${join(dir, String(restore))}`], sb: db.client, now: NOW })).toMatchObject({ wrote: 1 });
    expect(db.tables.apartments).toEqual(start);
    // 두 번째 되돌리기는 값이 달라 아무것도 안 바꾼다
    expect(await main({ argv: ["--apply", `--undo=${join(dir, String(restore))}`], sb: db.client, now: NOW })).toMatchObject({ wrote: 0, exitCode: EXIT_FAILURE });
  });
  it("다른 파일을 --undo·--apply-from 으로 주면 아무것도 안 바꾼다", async () => {
    const db = fakeDb(tablesOf([UJ(), SEEN()])), start = structuredClone(db.tables.apartments);
    await go(["--apply"], db, fakeApi());
    const wrote = structuredClone(db.tables.apartments), file = (/** @type {string} */ p) => join(dir, String(readdirSync(dir).find((f) => f.startsWith(p))));
    expect(wrote).not.toEqual(start);
    // 사본(before-)과 되돌림(restore-)은 이름이 비슷하다
    await expect(go(["--apply", `--undo=${file("before-")}`], db, fakeApi())).rejects.toThrow("restore 파일이 아닙니다");
    await expect(go(["--apply", `--apply-from=${file("restore-")}`], db, fakeApi())).rejects.toThrow("impact 파일이 아닙니다");
    writeFileSync(join(dir, "other.json"), '{"kind":"unsold-impact","plan":[]}');
    await expect(go(["--apply", `--apply-from=${join(dir, "other.json")}`], db, fakeApi())).rejects.toThrow("impact 파일이 아닙니다");
    expect(db.tables.apartments).toEqual(wrote);
  });
  it("확인이 풀리는 행은 그 행만 빼고 쓴다 · 명단과 표식에 남긴다 · 승인하면 쓴다", async () => {
    const was = { ...GAEBONG(), use_approved_src: "bldrgst", use_approved_checked_at: "2026-01-01T00:00:00Z", use_approved_basis: { verdict: "dates_split", decisions_rev: null } };
    const db = fakeDb(tablesOf([UJ(), NONE(), was, SEEN()]));
    const r = await go(["--apply"], db, fakeApi());
    expect(r).toMatchObject({ wrote: 2, impact: { unconfirmHeld: ["ah-3"], breaker: { tripped: false } } });
    expect(r.impact.review.map((/** @type {any} */ x) => x.id)).toEqual(["ah-3"]);
    expect(of(db, "ah-3")).toEqual(was);
    expect(of(db, "ah-1").use_approved_on).toBe("2025-05-29");
    expect(lastRun(db)).toMatchObject({ status: "success", error_message: expect.stringContaining("BLDRGST_UNCONFIRM_HELD 1(ah-3)") });
    expect(lastRun(db).error_message).toContain("BLDRGST_WROTE 확인 1 · 본 때만 1");
    expect(await go(["--apply", `--apply-from=${r.impactPath}`], db, fakeApi(), new Date("2026-12-31T04:00:00Z"))).toMatchObject({ wrote: 1, impact: { unconfirmHeld: [] } });
    expect(lastRun(db).error_message).not.toContain("UNCONFIRM_HELD");
    expect(of(db, "ah-3").use_approved_src).toBeNull();
  });
  it("차단기 — 새로 확인되는 행이 100을 넘으면 아무것도 안 쓴다", async () => {
    const db = fakeDb(tablesOf([...MANY(101), ...SEENS(101)]));
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 0, exitCode: EXIT_FAILURE });
    expect(of(db, "ah-1000").use_approved_checked_at).toBeNull();
    expect(db.tables.bld_register_title).toEqual([]);
    expect(lastRun(db).error_message).toMatch(/^BLDRGST_BREAKER/);
  });
  it("예산에 닿으면 멈추고 다음 회차가 잇는다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)])), api = fakeApi();
    expect(await go(["--apply", "--budget-calls=2"], db, api)).toMatchObject({ wrote: 1 });
    expect(api.keys()).toEqual([CANARY.lot.key, "41150|10100|0|0127|0004", "11680|10600|0|0316|0000"]); // 셋째는 보내기 전에 멈춘 것
    expect(db.tables.api_quota_log[0].call_count).toBe(2);
    expect(lastRun(db)).toMatchObject({ status: "success", error_message: expect.stringContaining("BLDRGST_BUDGET 2회") });
    expect(await go(["--apply", "--budget-calls=2"], db, api, new Date("2027-01-01T03:00:00Z"))).toMatchObject({ wrote: 1 });
    expect(of(db, "ah-2").use_approved_src).toBe("bldrgst");
  });
  it.each([["HTTP 500 두 번", () => ({ ok: false, status: 500, text: async () => "" })], ["일시 코드 04 두 번", () => ({ ok: true, status: 200, text: async () => '{"response":{"header":{"resultCode":"04"},"body":{}}}' })]])("재시도도 예산에 센다 — 지번마다 %s 뒤에 답이 와도 실제 요청이 예산을 안 넘는다", async (_n, bad) => {
    /** @type {Map<string, number>} */ const tries = new Map();
    const fetchMock = vi.fn(async (/** @type {string} */ url) => {
      const p = new URL(url).searchParams, key = ["sigunguCd", "bjdongCd", "platGbCd", "bun", "ji"].map((k) => p.get(k)).join("|"), n = (tries.get(key) ?? 0) + 1;
      tries.set(key, n);
      return n < 3 ? bad() : { ok: true, status: 200, text: async () => JSON.stringify(FX.responses[key][0]) };
    });
    vi.stubGlobal("fetch", fetchMock);
    fastTimers();
    const db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)]));
    expect(await go(["--apply", "--budget-calls=7"], db, { ...fakeApi(), callApi: molitApiCall })).toMatchObject({ wrote: 1, impact: { budgetHit: true, failed: [] } });
    expect(fetchMock).toHaveBeenCalledTimes(7); // 답을 아는 지번 3 + 의정부 3 + 은마 1
    expect(db.tables.api_quota_log).toMatchObject([{ call_count: 7 }]);
  });
  it("지번 사이에 정해 둔 간격을 둔다", async () => {
    const waits = fastTimers(), db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)])), api = fakeApi();
    await main({ argv: ["--apply"], sb: db.client, now: NOW, apiKey: "KEY", callApi: api.callApi, decisionsPath: dec, artifactsRoot: dir });
    expect(api.calls).toHaveLength(3);
    expect(waits).toEqual([REQUEST_DELAY, REQUEST_DELAY]);
  });
  it("이름이 덜 닮은 채 저장한 단지 수를 표식에 남긴다 — 첫 회차는 0.95, 그 뒤는 0.75 미만", async () => {
    const mid = () => ({ ...UJ(), id: "ah-7", name: "의정부역 진흥 마제스타워 파크뷰" }); // 닮음 0.75 와 0.95 사이
    const db = fakeDb(tablesOf([UJ(), mid(), ...SEENS(2)]));
    const r = await go(["--apply"], db, fakeApi());
    expect(r).toMatchObject({ wrote: 2, impact: { lowSimBelow: 0.75 } });
    expect(r.impact.lowSim.map((/** @type {any} */ x) => x.id)).toEqual(["ah-1"]);
    expect(lastRun(db).error_message).toContain("BLDRGST_LOW_SIM 1");
    expect(of(db, "ah-7").use_approved_basis.name_sim).toBeGreaterThanOrEqual(0.75);
    const first = (await dry([UJ(), mid()])).r.impact;
    expect([first.lowSimBelow, first.lowSim.map((/** @type {any} */ x) => x.id)]).toEqual([0.95, ["ah-1", "ah-7"]]);
  });
  it("답을 아는 지번이 0줄이면 실패로 끝낸다 — 전 단지에 「줄 없음」을 적지 않는다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)])), start = structuredClone(db.tables.apartments), api = fakeApi(), real = api.callApi;
    api.callApi = async (/** @type {any[]} */ ...a) => { await real(...a); return structuredClone(FX.responses[EMPTY][0]); };
    await expect(go(["--apply"], db, api)).rejects.toThrow("BLDRGST_CANARY");
    expect(api.calls).toHaveLength(1);
    expect(db.tables.apartments).toEqual(start);
    expect(lastRun(db)).toMatchObject({ status: "failure", error_message: expect.stringContaining("BLDRGST_CANARY") });
    expect(db.tables.api_quota_log).toMatchObject([{ call_count: 1 }]);
    expect(FX.responses[CANARY.lot.key][0].response.body.items.item.length).toBeGreaterThanOrEqual(CANARY.minRows * 2);
  });
  it("조회가 실패한 단지는 다음 회차에 맨 뒤 — 차례가 안 왔어도 표시가 이어진다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), GAEBONG(), ...SEENS(3)])), day = (/** @type {number} */ d) => new Date(`2027-01-0${d}T03:00:00Z`);
    const broken = () => fakeApi((k) => { if (k.startsWith("41150")) throw new Error("fetch failed"); });
    await go(["--apply", "--budget-calls=2"], db, broken(), day(1));
    expect(lastRun(db).error_message).toContain("BLDRGST_RETRY_LATER 1(ah-1)");
    const second = broken();
    await go(["--apply", "--budget-calls=2"], db, second, day(2));
    expect(second.keys()[1]).toBe("11680|10600|0|0316|0000");
    expect(lastRun(db).error_message).toContain("BLDRGST_RETRY_LATER 1(ah-1)"); // 이번엔 차례가 안 왔다
    db.tables.collector_runs.push({ collector: PHASE, started_at: day(3).toISOString(), error_message: "BLDRGST_ERROR 도중 오류" }); // 표식 없는 회차는 건너뛰고 읽는다
    const third = fakeApi();
    await go(["--apply"], db, third, day(4));
    expect(third.keys().slice(1)).toEqual(["11530|10700|0|0481|0000", "41150|10100|0|0127|0004"]);
    expect(lastRun(db).error_message).toMatch(/BLDRGST_RETRY_LATER 0(?!\()/);
  });
  it("원문 표 쓰기가 실패한 단지는 apartments 를 안 쓴다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)]), { failInsert: 1 });
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 1, exitCode: EXIT_FAILURE });
    expect(of(db, "ah-1").use_approved_checked_at).toBeNull();
    expect(of(db, "ah-2").use_approved_src).toBe("bldrgst");
    expect(lastRun(db)).toMatchObject({ status: "failure", error_message: expect.stringMatching(/^BLDRGST_WRITE 실패 1/) });
  });
  it("한 단지 조회 실패는 그 단지만 빼고 실패로 알린다 — 열쇠 글자는 가린다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)]));
    const r = await go(["--apply"], db, fakeApi((k) => { if (k.startsWith("41150")) throw new Error("fetch failed serviceKey=KEY"); }));
    expect(r).toMatchObject({ wrote: 1, exitCode: EXIT_FAILURE });
    expect(r.impact.failed).toEqual([{ id: "ah-1", error: "fetch failed serviceKey=***" }]);
    expect(lastRun(db).error_message).toContain("BLDRGST_FETCH_FAIL 1");
  });
  it("하루 한도 오류면 거기서 멈춘다(나머지를 부르지 않는다)", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)]));
    const api = fakeApi((k) => { if (k !== CANARY.lot.key) throw new KaptResultError("quota", "22", "LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS ERROR."); });
    expect(await go(["--apply"], db, api)).toMatchObject({ wrote: 0, exitCode: EXIT_FAILURE });
    expect(api.calls).toHaveLength(2);
    expect(lastRun(db).error_message).toMatch(/BLDRGST_STOP/);
  });
  it("판정 파일이 깨졌으면 부르기 전에 멈춘다", async () => {
    writeFileSync(dec, '{"decisions":[{"apartment_id":"x"}]}');
    const db = fakeDb(tablesOf([UJ(), SEEN()])), api = fakeApi();
    await expect(go(["--apply"], db, api)).rejects.toThrow("apartment_id");
    expect(api.calls).toHaveLength(0);
    expect(db.reads).toEqual([]);
    expect(lastRun(db).status).toBe("failure");
  });
  it("쓰는 도중 끊기면 partial — 남은 행은 다음 회차가 잇는다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)]), { onUpdate: () => { process.emit("SIGTERM"); } });
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 1 });
    expect(of(db, "ah-2").use_approved_checked_at).toBeNull();
    expect(lastRun(db)).toMatchObject({ status: "partial", error_message: expect.stringContaining("도중 끊김") });
  });
  it("묻는 도중 끊기면 거기서 멈추고, 끊기기 전에 본 것도 쓰지 않는다(다음 회차가 잇는다)", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), ...SEENS(2)])), api = fakeApi((k) => { if (k.startsWith("41150")) process.emit("SIGTERM"); });
    expect(await go(["--apply"], db, api)).toMatchObject({ wrote: 0, impact: { interrupted: true } });
    expect(api.keys()).toEqual([CANARY.lot.key, "41150|10100|0|0127|0004"]);
    expect(lastRun(db).status).toBe("partial");
  });
  it("검수로 정한 지번에 줄이 없으면 우리 지번이 다 맞아도 날짜를 안 쓴다", async () => {
    writeFileSync(dec, JSON.stringify({ decisions: [{ apartment_id: "ah-1", q_key: EMPTY, mgm_bldrgst_pk: null, status: "active", names: [], why: "옮겨 지음", decided_at: "2026-12-31", evidence: EVIDENCE }] }));
    const db = fakeDb(tablesOf([UJ(), SEEN()])), api = fakeApi();
    await go(["--apply"], db, api);
    expect(api.keys()).toEqual([CANARY.lot.key, EMPTY]);
    expect(of(db, "ah-1")).toMatchObject({ use_approved_on: null, use_approved_src: null, use_approved_basis: { verdict: "no_rows" } });
  });
  it("같은 땅의 옛 건물(입주 예정보다 18개월 넘게 이른 날짜)은 쓰지 않는다", async () => {
    const db = fakeDb(tablesOf([{ ...EUNMA(), completion: "202706" }, SEEN()]));
    await go(["--apply"], db, fakeApi());
    expect(of(db, "ah-2")).toMatchObject({ use_approved_on: null, use_approved_src: null, use_approved_basis: { verdict: "needs_review", why: expect.stringContaining("1979-08-30") } });
  });
  it("되돌리기 파일에 새로 적을 날짜가 있으면 아무것도 안 바꾼다", async () => {
    const db = fakeDb(tablesOf([UJ(), SEEN()]));
    await go(["--apply"], db, fakeApi());
    const wrote = structuredClone(db.tables.apartments), file = join(dir, String(readdirSync(dir).find((f) => f.startsWith("restore-"))));
    const j = JSON.parse(readFileSync(file, "utf8"));
    j.rows[0].after.on = "1999-01-01";
    writeFileSync(file, JSON.stringify(j));
    await expect(go(["--apply", `--undo=${file}`], db, fakeApi())).rejects.toThrow("날짜를 새로 적는 줄");
    expect(db.tables.apartments).toEqual(wrote);
  });
  it("되돌리기 파일이 확인 출처만 새로 적어도 아무것도 안 바꾼다 — 승인해 푼 날짜 갈림을 되돌리는 것은 된다", async () => {
    const none = { on: null, src: null, checked_at: null, basis: null }, file = join(dir, "restore-hand.json");
    const seen = { ...none, checked_at: "2026-12-30T00:00:00Z", basis: { verdict: "needs_review" } };
    const undo = async (/** @type {any} */ a, /** @type {any} */ after, /** @type {any} */ before = none) => {
      const db = fakeDb(tablesOf([a])), start = structuredClone(db.tables.apartments);
      writeFileSync(file, JSON.stringify({ kind: "bldrgst-restore", rows: [{ id: a.id, before, after }] }));
      const r = await go(["--apply", `--undo=${file}`], db, fakeApi()).catch((e) => e.message);
      return { r, same: JSON.stringify(start) === JSON.stringify(db.tables.apartments), src: of(db, a.id).use_approved_src };
    };
    for (const basis of [null, {}, { verdict: "ok" }]) expect(await undo(UJ(), { ...none, src: "bldrgst", basis })).toMatchObject({ r: expect.stringContaining("확인 출처를 적는 줄"), same: true });
    const split = { ...none, src: "bldrgst", checked_at: "2026-01-01T00:00:00Z", basis: { verdict: "dates_split" } };
    // 본 적 없는 행은 날짜 갈림이라고 적어 와도(근거 칸을 꾸며도) 안 받는다
    for (const before of [none, { ...none, basis: { verdict: "needs_review" } }]) expect(await undo(UJ(), split, before)).toMatchObject({ r: expect.stringContaining("확인 출처를 적는 줄"), same: true });
    expect(await undo({ ...EUNMA(), use_approved_checked_at: seen.checked_at, use_approved_basis: seen.basis }, split, seen)).toMatchObject({ r: { wrote: 1 }, src: "bldrgst" });
  });
  it("이미 적힌 날짜와 어긋나는 검수 판정을 표식으로 알린다 — 다른 지번의 거부와 같은 지번의 확정은 어긋남이 아니다", async () => {
    const dated = (/** @type {string} */ id) => ({ ...UJ(), id, use_approved_on: "2025-05-29", use_approved_src: "bldrgst", use_approved_checked_at: "2026-12-30T00:00:00Z", use_approved_basis: { verdict: "ok", q_key: "41150|10100|0|0127|0004" } });
    const d = (/** @type {string} */ id, /** @type {string} */ status, /** @type {string} */ q_key, evidence = EVIDENCE) => ({ apartment_id: id, q_key, status, why: "맞대어 봄", decided_at: "2026-12-31", evidence });
    const here = "41150|10100|0|0127|0004";
    writeFileSync(dec, JSON.stringify({ decisions: [d("ah-1", "rejected", EMPTY), d("ah-2", "rejected", here), d("ah-3", "active", here), d("ah-4", "active", EMPTY), d("ah-5", "active", EMPTY, EVIDENCE.slice(0, 1))] }));
    const db = fakeDb(tablesOf(["ah-1", "ah-2", "ah-3", "ah-4", "ah-5"].map(dated))), start = structuredClone(db.tables.apartments);
    expect((await go(["--apply"], db, fakeApi())).impact).toMatchObject({ rejectedButDated: ["ah-2"], activeButDated: ["ah-4", "ah-5"] });
    expect(lastRun(db).error_message).toMatch(/BLDRGST_REJECTED_BUT_DATED 1 · BLDRGST_ACTIVE_BUT_DATED 2/);
    expect(db.tables.apartments).toEqual(start);
  });
  it("대장 번호로 정한 건물이 적힌 날짜의 건물과 다르면 알린다 — 그 건물에서 온 날짜면 조용하다", async () => {
    const here = "41150|10100|0|0127|0004", mine = "1000000000000005742340";
    const d = (/** @type {string} */ id, /** @type {string | null} */ q_key, /** @type {string} */ mgm_bldrgst_pk) => ({ apartment_id: id, q_key, mgm_bldrgst_pk, status: "active", why: "맞대어 봄", decided_at: "2026-12-31", evidence: EVIDENCE });
    const db = fakeDb(tablesOf([...["ah-1", "ah-2", "ah-3", "ah-4"].map((id) => ({ ...UJ(), id })), ...SEENS(4)]));
    writeFileSync(dec, JSON.stringify({ decisions: [d("ah-4", null, mine)] })); // 대장 번호만 적은 판정으로 저장
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 4, impact: { activeButDated: [] } });
    expect(of(db, "ah-1").use_approved_basis.mgm_bldrgst_pks).toEqual([mine]);
    writeFileSync(dec, JSON.stringify({ decisions: [d("ah-1", here, "999"), d("ah-2", here, mine), d("ah-3", null, "999"), d("ah-4", null, mine)] }));
    const next = await go(["--apply"], db, fakeApi(), new Date("2027-01-01T03:00:00Z"));
    expect(next.impact.activeButDated).toEqual(["ah-1", "ah-3"]);
    expect(lastRun(db).error_message).toContain("BLDRGST_ACTIVE_BUT_DATED 2");
  });
  it("근거가 모자란 검수 판정이 다른 지번을 가리키면 우리 지번이 다 맞아도 날짜를 안 쓴다 — 근거를 채우면 정한 지번으로", async () => {
    const lot = "41550|25026|0|0898|0000", decide = (/** @type {any[]} */ evidence) => writeFileSync(dec, JSON.stringify({ decisions: [{ apartment_id: "ah-1", q_key: lot, status: "active", why: "옮겨 지음", decided_at: "2026-12-31", evidence }] }));
    const db = fakeDb(tablesOf([UJ(), SEEN()]));
    decide(EVIDENCE.slice(0, 1));
    const r = await go(["--apply"], db, fakeApi());
    expect(r.impact.review.map((/** @type {any} */ x) => [x.id, x.why])).toEqual([["ah-1", "검수 판정의 근거가 모자람"]]);
    expect(of(db, "ah-1")).toMatchObject({ use_approved_on: null, use_approved_src: null, use_approved_basis: { verdict: "needs_review" } });
    expect(lastRun(db).error_message).toContain("BLDRGST_DECISION_IGNORED 1");
    decide(EVIDENCE);
    await go(["--apply"], db, fakeApi(), new Date("2027-01-01T03:00:00Z"));
    expect(of(db, "ah-1")).toMatchObject({ use_approved_on: "2023-12-29", use_approved_basis: { q_key: lot, decided: true } });
  });
  it("검수 판정(active)이 더해지면 검수할 것이던 단지를 바로 다시 보고 확인한다", async () => {
    const a = { ...UJ(), units: 200, use_approved_checked_at: "2026-12-30T00:00:00Z", use_approved_basis: { verdict: "needs_review", decisions_rev: null } };
    const db = fakeDb(tablesOf([a]));
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 0 });
    const decide = (/** @type {any[]} */ evidence) => writeFileSync(dec, JSON.stringify({ decisions: [{ apartment_id: "ah-1", q_key: "41150|10100|0|0127|0004", status: "active", names: [], why: "세대 수는 우리 쪽이 틀림", decided_at: "2026-12-31", evidence }] }));
    decide(EVIDENCE.slice(0, 1)); // 근거가 하나뿐이면 날짜를 안 쓰고(본 때와 까닭만) 표식에 남긴다
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 1 });
    expect(of(db, "ah-1")).toMatchObject({ use_approved_on: null, use_approved_src: null, use_approved_basis: { why: "검수 판정의 근거가 모자람" } });
    expect(lastRun(db).error_message).toContain("BLDRGST_DECISION_IGNORED 1");
    decide(EVIDENCE);
    expect(await go(["--apply"], db, fakeApi(), new Date("2027-01-01T03:00:00Z"))).toMatchObject({ wrote: 1 });
    expect(of(db, "ah-1")).toMatchObject({ use_approved_on: "2025-05-29", use_approved_basis: { decided: true } });
  });
});

describe("쓰기 함수", () => {
  it("열쇠는 날것과 주소에 실린 꼴을 둘 다 가린다", () => {
    const key = "aB+c/d==";
    expect(maskKey(new Error(`fetch failed ?serviceKey=${encodeURIComponent(key)}&x=1 / ${key}`), key)).toBe("fetch failed ?serviceKey=***&x=1 / ***");
    expect(maskKey("그대로", "")).toBe("그대로");
  });
  it("같은 지번에 더 나중에 받은 batch 가 있으면 손대지 않는다 — 같은 때 받은 것·다른 지번은 해당 없음", async () => {
    const at = (/** @type {string} */ fetched_at) => rows("new").map((r) => ({ ...r, fetched_at }));
    const db = fakeDb({ bld_register_title: [...old().map((r) => ({ ...r, fetched_at: "2027-01-02T00:00:00.000Z" })), { q_key: "먼 지번", batch_id: "x", fetched_at: "2099-01-01T00:00:00.000Z" }] });
    expect(await writeTitleBatch(db.client, /** @type {any} */ (at("2027-01-01T00:00:00.000Z")))).toBe(NEWER_BATCH);
    expect(batches(db)).toEqual(["old", "old", "old"]);
    expect(await writeTitleBatch(db.client, /** @type {any} */ (at("2027-01-02T00:00:00.000Z")))).toBeNull();
    expect(batches(db)).toEqual(["new", "new", "new"]);
  });
  const rows = (/** @type {string} */ b, n = 3) => Array.from({ length: n }, (_, i) => /** @type {any} */ ({ q_key: "K", batch_id: b, row_no: i + 1, batch_rows: n }));
  const old = () => [...rows("old"), { q_key: "다른 지번", batch_id: "old", row_no: 1, batch_rows: 1 }];
  const batches = (/** @type {ReturnType<typeof fakeDb>} */ db) => db.tables.bld_register_title.filter((r) => r.q_key === "K").map((r) => r.batch_id);
  it("새 batch 를 넣고 같은 지번의 옛 batch 만 지운다", async () => {
    const db = fakeDb({ bld_register_title: old() });
    expect(await writeTitleBatch(db.client, rows("new", 250))).toBeNull();
    expect(batches(db)).toEqual(Array(250).fill("new"));
    expect(db.tables.bld_register_title).toHaveLength(251);
  });
  it.each([["넣기 실패(둘째 묶음)", { failInsert: 2 }], ["행 수가 모자람", { loseRow: true }]])("%s → 새 batch 를 치우고 옛 것을 남긴다", async (_n, opts) => {
    const db = fakeDb({ bld_register_title: old() }, opts);
    expect(await writeTitleBatch(db.client, rows("new", 250))).toMatch(/실패/);
    expect(batches(db)).toEqual(["old", "old", "old"]);
  });
  it.each([["날짜가 생김", { use_approved_on: "2025-01-01" }], ["출처가 바뀜", { use_approved_src: "bldrgst" }], ["본 때가 바뀜", { use_approved_checked_at: "2026-12-30T00:00:00Z" }]])("이전 값이 달라졌으면 안 쓴다 — %s", async (_n, over) => {
    const db = fakeDb({ apartments: [{ ...UJ(), ...over }] }), none = { on: null, src: null, checked_at: null, basis: null };
    expect(await updateApartment(db.client, { id: "ah-1", before: none, after: { on: "2025-05-29", src: "bldrgst", checked_at: "t", basis: {} } })).toBe("race");
    expect(of(db, "ah-1")).toMatchObject(over);
  });
  it("실거래 지번은 매매 줄의 최근 것부터(전세·다른 열쇠 줄은 안 본다)", async () => {
    const d = (/** @type {number} */ id, /** @type {string} */ month, /** @type {string} */ main, over = {}) => ({ id, apt_seq: "A", trade_type: "sale", deal_month: month, sgg_cd: "41550", umd_cd: "25026", jibun_main: main, jibun_sub: "0", ...over });
    const db = fakeDb({ trade_deals: [d(1, "202501", "10"), d(2, "202601", "20"), d(3, "202612", "30", { trade_type: "jeonse" }), d(4, "202612", "40", { apt_seq: "B" })] });
    expect((await fetchDealLots(db.client, ["A"])).map((l) => l.bun)).toEqual(["0020", "0010"]);
  });
});
