// @ts-check
/** 건축물대장 수집기 — 가짜 DB + 창구 실제 응답(`_bldrgst.fixture.json`)으로 한 회차를 통째로 돌린다. 외부 호출 0. */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { API_BASE, API_ENDPOINT, EXIT_FAILURE, EXIT_FIRST_NEEDS_APPROVAL, PHASE, fetchAllTitles, fetchDealLots, main, parseArgs, updateApartment, writeTitleBatch } from "./collect-building-register.mjs";
import { KaptResultError } from "./_molit-api.mjs";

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
const EUNMA = () => apt("ah-2", "은마아파트", "1168010600", "316", "0", 4424);
const GAEBONG = () => apt("ah-3", "개봉 루브루", "1153010700", "481", "0", 295);
const NONE = () => apt("ah-4", "아직 안 지은 곳", "2817710200", "672", "0", 100);
/** 우리 지번은 0줄이고 실거래 지번에 있는 단지(표본의 쌍용이 이 꼴). */
const SSANG = () => apt("ah-5", "쌍용 더 플래티넘 프리미어", "2817710200", "672", "0", 1696);
/** @param {any[]} apartments @param {Record<string, any[]>} [more] */
const tablesOf = (apartments, more = {}) => ({ apartments, apartment_trade_links: [], trade_deals: [], unsold_gov_list: [], bld_register_title: [], collector_runs: [], api_quota_log: [], ...more });
const SSANG_LINK = { apartment_trade_links: [{ id: 1, apartment_id: "ah-5", link_kind: "apt_seq", link_key: "41550-9", status: "active" }], trade_deals: [{ id: 1, apt_seq: "41550-9", trade_type: "sale", deal_month: "202601", sgg_cd: "41550", umd_cd: "25026", jibun_main: "898", jibun_sub: "0" }] };
/** 이미 한 번 돈 뒤의 DB(첫 회차 아님)로 만드는 행. */
const SEEN = () => apt("ah-90", "본 적 있는 곳", "2817710200", "672", "0", 10, { completion: "202001", use_approved_checked_at: "2026-12-30T00:00:00Z", use_approved_basis: { verdict: "no_rows", decisions_rev: null } });

/** 창구 흉내 — 실제 응답을 지번으로 찾아 준다. @param {(key: string, n: number) => void} [before] */
function fakeApi(before) {
  /** @type {any[]} */ const calls = [];
  const callApi = async (/** @type {any[]} */ ...a) => {
    const [, base, ep, p, , opts] = a;
    calls.push({ base, ep, p, opts });
    const key = `${p.sigunguCd}|${p.bjdongCd}|${p.platGbCd}|${p.bun}|${p.ji}`;
    before?.(key, calls.length);
    const page = FX.responses[key]?.[Number(p.pageNo) - 1];
    if (!page) throw new Error(`재료에 없는 지번 ${key} ${p.pageNo}쪽`);
    return structuredClone(page);
  };
  return { calls, callApi: /** @type {any} */ (callApi) };
}

let dir = "", dec = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bldrgst-")); dec = join(dir, "decisions.json"); writeFileSync(dec, '{"decisions":[]}'); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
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
    // 같은 지번(ah-4·ah-5 의 0줄)은 한 번만 묻는다
    expect(api.calls).toHaveLength(5);
    expect(api.calls[0]).toMatchObject({ base: API_BASE, ep: API_ENDPOINT, p: { platGbCd: "0", numOfRows: "100", pageNo: "1", _type: "json" }, opts: { bigNumbersAsText: true } });
    expect(JSON.parse(readFileSync(path, "utf8")).summary.rows).toBe(5);
    expect(JSON.parse(readFileSync(`${path}.raw.json`, "utf8"))).toHaveLength(5);
  });
  it("첫 회차가 아니어도 미리보기는 쓰지 않는다 — 차단기에 걸려도 파일은 남는다", async () => {
    const { r, db } = await dry([UJ(), SEEN(), { ...GAEBONG(), use_approved_src: "bldrgst", use_approved_checked_at: "2026-01-01T00:00:00Z", use_approved_basis: { verdict: "dates_split", decisions_rev: null } }]);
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
    expect(api.calls).toHaveLength(0);
    expect(r.impact).toMatchObject({ noLot: 1, summary: { byVerdict: { no_rows: 1 } } });
  });
});

describe("첫 회차 — 승인 파일로만", () => {
  it("승인 파일 없는 --apply 는 거부(쓰기 0 · 실패 기록)", async () => {
    const db = fakeDb(tablesOf([UJ()]));
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 0, exitCode: EXIT_FIRST_NEEDS_APPROVAL });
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
    expect(db.tables.api_quota_log).toMatchObject([{ collector: PHASE, call_count: 1 }]);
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
  it("차단기 — 확인이 풀리는 행이 있으면 아무것도 안 쓴다", async () => {
    const db = fakeDb(tablesOf([UJ(), { ...GAEBONG(), use_approved_src: "bldrgst", use_approved_checked_at: "2026-01-01T00:00:00Z", use_approved_basis: { verdict: "dates_split", decisions_rev: null } }]));
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 0, exitCode: EXIT_FAILURE });
    expect(of(db, "ah-1").use_approved_checked_at).toBeNull();
    expect(db.tables.bld_register_title).toEqual([]);
    expect(lastRun(db).error_message).toMatch(/^BLDRGST_BREAKER/);
  });
  it("예산에 닿으면 멈추고 다음 회차가 잇는다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), SEEN()])), api = fakeApi();
    expect(await go(["--apply", "--budget-calls=1"], db, api)).toMatchObject({ wrote: 1 });
    expect(api.calls).toHaveLength(1);
    expect(lastRun(db)).toMatchObject({ status: "success", error_message: expect.stringContaining("BLDRGST_BUDGET 1회") });
    expect(await go(["--apply", "--budget-calls=1"], db, api, new Date("2027-01-01T03:00:00Z"))).toMatchObject({ wrote: 1 });
    expect(of(db, "ah-2").use_approved_src).toBe("bldrgst");
  });
  it("원문 표 쓰기가 실패한 단지는 apartments 를 안 쓴다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), SEEN()]), { failInsert: 1 });
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 1, exitCode: EXIT_FAILURE });
    expect(of(db, "ah-1").use_approved_checked_at).toBeNull();
    expect(of(db, "ah-2").use_approved_src).toBe("bldrgst");
    expect(lastRun(db)).toMatchObject({ status: "failure", error_message: expect.stringMatching(/^BLDRGST_WRITE 실패 1/) });
  });
  it("한 단지 조회 실패는 그 단지만 빼고 실패로 알린다 — 열쇠 글자는 가린다", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), SEEN()]));
    const r = await go(["--apply"], db, fakeApi((k) => { if (k.startsWith("41150")) throw new Error("fetch failed serviceKey=KEY"); }));
    expect(r).toMatchObject({ wrote: 1, exitCode: EXIT_FAILURE });
    expect(r.impact.failed).toEqual([{ id: "ah-1", error: "fetch failed serviceKey=***" }]);
    expect(lastRun(db).error_message).toContain("BLDRGST_FETCH_FAIL 1");
  });
  it("하루 한도 오류면 거기서 멈춘다(나머지를 부르지 않는다)", async () => {
    const db = fakeDb(tablesOf([UJ(), EUNMA(), SEEN()]));
    const api = fakeApi(() => { throw new KaptResultError("quota", "22", "LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS ERROR."); });
    expect(await go(["--apply"], db, api)).toMatchObject({ wrote: 0, exitCode: EXIT_FAILURE });
    expect(api.calls).toHaveLength(1);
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
    const db = fakeDb(tablesOf([UJ(), EUNMA(), SEEN()]), { onUpdate: () => { process.emit("SIGTERM"); } });
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 1 });
    expect(of(db, "ah-2").use_approved_checked_at).toBeNull();
    expect(lastRun(db)).toMatchObject({ status: "partial", error_message: expect.stringContaining("도중 끊김") });
  });
  it("사람 판정(active)이 더해지면 사람이 볼 것이던 단지를 바로 다시 보고 확인한다", async () => {
    const a = { ...UJ(), units: 200, use_approved_checked_at: "2026-12-30T00:00:00Z", use_approved_basis: { verdict: "needs_review", decisions_rev: null } };
    const db = fakeDb(tablesOf([a]));
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 0 });
    writeFileSync(dec, JSON.stringify({ decisions: [{ apartment_id: "ah-1", q_key: "41150|10100|0|0127|0004", status: "active", names: [], why: "세대 수는 우리 쪽이 틀림", decided_at: "2026-12-31" }] }));
    expect(await go(["--apply"], db, fakeApi())).toMatchObject({ wrote: 1 });
    expect(of(db, "ah-1")).toMatchObject({ use_approved_on: "2025-05-29", use_approved_basis: { decided: true } });
  });
});

describe("쓰기 함수", () => {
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
