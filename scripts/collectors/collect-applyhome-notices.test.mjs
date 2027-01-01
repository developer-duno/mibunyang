// @ts-check
/** 추가 모집 공고 · 경쟁률 수집기 — 창구 실제 응답 표본(`_applyhome-notices.fixture.json`) + 가짜 DB 로 한 회차를 통째로 돌린다. 외부 호출 0. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CMPET_TABLE, NOTICE_TABLE, PHASE, WINDOWS, buildCmpet, buildNotice, canon, dateOrNull, intOrNull, isRateOdd, kindOf, main, parseArgs, planWindow, shortfallOrNull, splitOrphans } from "./collect-applyhome-notices.mjs";
import { extractWarnRuns } from "../monitor-briefing.mjs";
import { checkLocalFailures } from "../monitor-collectors.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FX = JSON.parse(readFileSync(resolve(HERE, "_applyhome-notices.fixture.json"), "utf8"));
const NOW = new Date("2027-01-10T02:30:00Z");
const KEY = "TEST+KEY/==";
const [REMNDR_DETAIL, OPTL_DETAIL, REMNDR_CMPET, OPTL_CMPET] = WINDOWS.map((w) => w.op);
/** @param {string} op @returns {any[]} */
const rowsOf = (op) => structuredClone(FX[op].data);
const RN = () => rowsOf(REMNDR_DETAIL)[0], ON = () => rowsOf(OPTL_DETAIL)[0];
/** @param {any} b */
const rowIn = (b) => { if (!("row" in b)) throw new Error(`거절됨: ${b.reject}`); return b.row; };

// ── 가짜 DB ── PostgREST 꼴: upsert 한 묶음은 칸 합집합(빠진 칸은 NULL) · 부모 없는 자식은 23503 · 없는 표는 PGRST205(count 는 오류 없이 null)
/** @param {{ missing?: string[]; failUpsert?: (table: string, rows: any[]) => boolean; countOff?: number; countOffOf?: string; seed?: Record<string, any[]> }} [opts] */
function fakeDb(opts = {}) {
  /** @type {Record<string, any[]>} */ const tables = { [NOTICE_TABLE]: [], [CMPET_TABLE]: [], collector_runs: [], api_quota_log: [], ...opts.seed };
  /** @type {{ table: string; op: string; rows: any[]; onConflict?: string }[]} */ const writes = [];
  let seq = 1;
  const from = (/** @type {string} */ t) => {
    const q = { head: false, gt: /** @type {any} */ (null), lim: 1000, order: "" };
    /** @type {any} */ const api = {
      select: (/** @type {string} */ _c, /** @type {any} */ o) => { q.head = !!o?.head; return api; },
      order: (/** @type {string} */ k) => { q.order = k; return api; },
      limit: (/** @type {number} */ n) => { q.lim = n; return api; },
      gt: (/** @type {string} */ _k, /** @type {any} */ v) => { q.gt = v; return api; },
      then: (/** @type {any} */ ok, /** @type {any} */ bad) => Promise.resolve().then(() => {
        if (opts.missing?.includes(t)) return q.head ? { data: null, count: null, error: null } : { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${t}' in the schema cache` } };
        const all = [...tables[t]].sort((a, b) => a.id - b.id);
        return q.head ? { data: null, count: all.length + (!opts.countOffOf || opts.countOffOf === t ? opts.countOff ?? 0 : 0), error: null } : { data: structuredClone(all.filter((r) => q.gt == null || r.id > q.gt).slice(0, q.lim)), error: null };
      }).then(ok, bad),
      insert: async (/** @type {any} */ row) => { writes.push({ table: t, op: "insert", rows: [row] }); tables[t].push({ id: seq++, ...row }); return { error: null }; },
      upsert: async (/** @type {any[]} */ rows, /** @type {any} */ { onConflict }) => {
        if (opts.failUpsert?.(t, rows)) return { error: { message: "가짜 저장 실패" } };
        const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))], keys = onConflict.split(",");
        const keyText = (/** @type {any} */ r, ks = keys) => JSON.stringify(ks.map((/** @type {string} */ k) => r[k]));
        const at = new Map(tables[t].map((r) => [keyText(r), r])), parents = new Set(tables[NOTICE_TABLE].map((n) => keyText(n, ["channel", "house_manage_no"])));
        if (t === CMPET_TABLE && rows.some((r) => !parents.has(keyText(r, ["channel", "house_manage_no"])))) return { error: { code: "23503", message: "violates foreign key constraint" } };
        if (new Set(rows.map((r) => keyText(r))).size !== rows.length) return { error: { code: "21000", message: "cannot affect row a second time" } };
        writes.push({ table: t, op: "upsert", rows: structuredClone(rows), onConflict });
        for (const r of rows) {
          const full = Object.fromEntries(cols.map((c) => [c, r[c] ?? null]));
          const hit = at.get(keyText(r));
          if (hit) Object.assign(hit, structuredClone(full)); else tables[t].push({ id: seq++, first_seen_at: "처음", ...structuredClone(full) });
        }
        return { error: null };
      },
    };
    return api;
  };
  return { client: { from }, tables, writes };
}

// ── 가짜 창구 ── 쪽 넘김은 실제 봉투 꼴(currentCount · data · matchCount · page · perPage · totalCount)
/** @type {(AbortSignal | null | undefined)[]} */ let signals = [];
/** @param {Record<string, any[] | ((page: number, n: number) => Response)>} [over] */
function fakeApi(over = {}) {
  /** @type {string[]} */ const urls = [];
  signals = [];
  vi.stubGlobal("fetch", async (/** @type {string} */ url, /** @type {RequestInit} */ init) => {
    urls.push(url);
    signals.push(init?.signal);
    const u = new URL(url), op = String(u.pathname.split("/").pop()), page = Number(u.searchParams.get("page")), per = Number(u.searchParams.get("perPage"));
    const src = over[op] ?? rowsOf(op);
    if (typeof src === "function") return src(page, urls.filter((x) => x.includes(op)).length);
    const data = src.slice((page - 1) * per, page * per);
    return Response.json({ currentCount: data.length, data, matchCount: src.length, page, perPage: per, totalCount: src.length });
  });
  return urls;
}

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rnt-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(globalThis, "setTimeout").mockImplementation(/** @type {any} */ ((/** @type {() => void} */ fn) => { queueMicrotask(fn); return 0; }));
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
/** @param {ReturnType<typeof fakeDb>} db @param {string[]} [argv] @param {Date} [now] */
const go = (db, argv = ["--apply"], now = NOW) => main({ argv, sb: db.client, now, apiKey: KEY });
/** @param {ReturnType<typeof fakeDb>} db */
const lastRun = (db) => db.tables.collector_runs.at(-1);

describe("값 풀기", () => {
  it.each([["2026-12-30", "2026-12-30"], ["20261221", "2026-12-21"], [" 20240229 ", "2024-02-29"], ["2000-02-29", "2000-02-29"], ["2026-01-31", "2026-01-31"]])("날짜 %j → %s", (v, want) => { expect(dateOrNull(v)).toBe(want); });
  it.each([["2023-02-29"], ["1900-02-29"], ["2026-13-01"], ["2026-00-10"], ["2026-04-31"], ["2026-01-00"], ["202612-21"], ["2026-1221"], ["2026.12.21"], ["26-12-21"], ["2026-12-21T00:00"], [""], [null], [undefined]])("날짜로 못 푼다 %j", (v) => { expect(dateOrNull(v)).toBeNull(); });
  it.each([["1,679", 1679], ["3,535", 3535], ["0", 0], [" 18 ", 18], [458, 458]])("수 %j → %d", (v, want) => { expect(intOrNull(v)).toBe(want); });
  it.each([["-"], [""], [" "], [null], [undefined], ["12명"], ["1.5"], ["-3"]])("수가 아니면 null — 0 으로 만들지 않는다 %j", (v) => { expect(intOrNull(v)).toBeNull(); });
  it.each([["04", "remndr"], ["06", "illegal_resupply"], ["11", "optl"], [11, "optl"]])("종류 %j → %s", (v, want) => { expect(kindOf(v)).toBe(want); });
  it.each([["01"], ["4"], [""], [null], ["constructor"]])("모르는 종류 %j", (v) => { expect(kindOf(v)).toBeNull(); });
});

describe("줄 → 행", () => {
  it("무순위 공고 — 실제 응답 한 줄", () => {
    const raw = RN();
    expect(rowIn(buildNotice(raw, "remndr"))).toEqual({
      channel: "remndr", house_manage_no: "2026910330", pblanc_no: "2026910330", kind: "remndr", notice_on: "2026-12-21", total_supply: 45,
      house_nm: raw.HOUSE_NM, supply_addr: raw.HSSPLY_ADRES, sido_nm: raw.SUBSCRPT_AREA_CODE_NM,
      receipt_begin_on: raw.SUBSCRPT_RCEPT_BGNDE, receipt_end_on: raw.SUBSCRPT_RCEPT_ENDDE, raw,
    });
    expect(raw.HOUSE_NM && raw.HSSPLY_ADRES && raw.SUBSCRPT_AREA_CODE_NM && raw.SUBSCRPT_RCEPT_BGNDE).toBeTruthy();
  });

  it("임의공급은 날짜가 붙은 꼴이고, 불법행위 재공급은 무순위 창구에 섞여 온다", () => {
    expect(rowIn(buildNotice(ON(), "optl"))).toMatchObject({ channel: "optl", kind: "optl", house_manage_no: "2026940267", notice_on: "2026-11-30", receipt_begin_on: expect.stringMatching(/^2026-\d\d-\d\d$/) });
    const illegal = rowsOf(REMNDR_DETAIL).find((r) => r.HOUSE_SECD === "06");
    expect(rowIn(buildNotice(illegal, "remndr"))).toMatchObject({ channel: "remndr", kind: "illegal_resupply" });
  });

  it("짝 칸과 때 칸은 만들지 않는다", () => {
    expect(Object.keys(rowIn(buildNotice(RN(), "remndr"))).filter((k) => /^(apartment_id|match|first_seen|raw_changed|fetched)/.test(k))).toEqual([]);
  });

  it("접수일은 못 풀면 NULL — 줄은 넣는다", () => {
    expect(rowIn(buildNotice({ ...RN(), SUBSCRPT_RCEPT_BGNDE: null, SUBSCRPT_RCEPT_ENDDE: "추후" }, "remndr"))).toMatchObject({ receipt_begin_on: null, receipt_end_on: null });
  });

  it.each([
    ["HOUSE_MANAGE_NO", "202691033"], ["HOUSE_MANAGE_NO", "2026-91033"], ["HOUSE_MANAGE_NO", null], ["HOUSE_SECD", "01"], ["HOUSE_SECD", null],
    ["RCRIT_PBLANC_DE", "2026.12.21"], ["RCRIT_PBLANC_DE", null], ["PBLANC_NO", " "], ["TOT_SUPLY_HSHLDCO", null], ["TOT_SUPLY_HSHLDCO", "미정"],
  ])("공고 거절 %s = %j", (col, v) => { expect(buildNotice({ ...RN(), [col]: v }, "remndr")).toEqual({ reject: col }); });

  it("공급 0세대 공고는 정상 줄이다", () => { expect(rowIn(buildNotice({ ...RN(), TOT_SUPLY_HSHLDCO: 0 }, "remndr")).total_supply).toBe(0); });

  it("경쟁률 — 모자람 (△27) · 콤마 낀 접수 · 주택형 끝 공백 · 종류 코드는 무순위만", () => {
    const raw = rowsOf(REMNDR_CMPET)[0];
    expect(rowIn(buildCmpet(raw, "remndr"))).toEqual({ channel: "remndr", house_manage_no: "2026910330", house_ty: "059.9445A", supply: 45, applicants: 18, shortfall: 27, tycd: "01", raw });
    const optl = rowsOf(OPTL_CMPET).map((r) => rowIn(buildCmpet(r, "optl")));
    expect(optl.map((r) => [r.house_ty, r.applicants, r.shortfall, r.tycd])).toEqual([["084.8664B", 6, 4, null], ["084.9843A", 3535, 0, null], ["084.3506B", 14, 0, null], ["084.9109A", 19, 0, null], ["105.9852", 18, 0, null]]);
    expect(optl[4].raw.HOUSE_TY).toBe("105.9852 "); // 원문은 그대로
    expect(rowIn(buildCmpet({ ...raw, REMNDR_HSHLD_PBLANC_TYCD: "01" }, "optl")).tycd).toBeNull();
  });

  it("경쟁률 — 접수 수가 숫자가 아니면 NULL 로 넣는다", () => {
    expect(rowIn(buildCmpet({ ...rowsOf(REMNDR_CMPET)[0], REQ_CNT: "-" }, "remndr"))).toMatchObject({ applicants: null, shortfall: 27 });
  });

  it.each([["(△27)", 27], ["(△1,204)", 1204], [" (△ 3) ", 3], ["(△0)", 0], ["0", 0], ["0.40", 0], ["1.5", 0], ["1,679.25", 0], [3, 0]])("모자람 %j → %d", (v, want) => {
    expect(shortfallOrNull(v)).toBe(want);
    expect(rowIn(buildCmpet({ ...rowsOf(REMNDR_CMPET)[0], CMPET_RATE: v }, "remndr")).shortfall).toBe(want);
  });

  it.each([["-"], [null], [undefined], [""], [" "], ["（△27）"], ["(-27)"], ["-27"], ["(▲27)"], ["▲27"], ["미달"], ["(27)"], ["1e3"], ["0x1b"], ["Infinity"], ["1.5대1"]])("모자람을 못 읽으면 그 줄을 거절한다 — 0(접수가 다 참)으로 넣지 않는다 %j", (v) => {
    expect(buildCmpet({ ...rowsOf(REMNDR_CMPET)[0], CMPET_RATE: v }, "remndr")).toEqual({ reject: "CMPET_RATE" });
  });

  it("칸 이름이 바뀌어 CMPET_RATE 가 없으면 거절한다", () => {
    const { CMPET_RATE, ...rest } = rowsOf(REMNDR_CMPET)[0];
    expect(buildCmpet({ ...rest, CMPET_RT: CMPET_RATE }, "remndr")).toEqual({ reject: "CMPET_RATE" });
  });

  it("검산 — 모자람 = 공급 − 접수(넘치면 0). 접수를 못 읽어도 어긋난 것으로 센다", () => {
    /** @param {number} supply @param {number | null} applicants @param {number} shortfall */ const odd = (supply, applicants, shortfall) => isRateOdd({ supply, applicants, shortfall });
    expect([odd(45, 18, 27), odd(10, 3535, 0), odd(5, 5, 0), odd(3, 0, 3)]).toEqual([false, false, false, false]);
    expect([odd(45, 18, 0), odd(45, 18, 26), odd(10, 3535, 1), odd(5, null, 0), odd(5, null, 5)]).toEqual([true, true, true, true, true]);
    for (const op of [REMNDR_CMPET, OPTL_CMPET]) for (const r of rowsOf(op)) expect(isRateOdd(rowIn(buildCmpet(r, op === OPTL_CMPET ? "optl" : "remndr")))).toBe(false);
  });

  it.each([["11", "remndr"], ["04", "optl"], ["06", "optl"]])("창구와 종류가 어긋난 공고(%s 가 %s 창구에)는 거절한다", (secd, channel) => {
    expect(buildNotice({ ...(channel === "optl" ? ON() : RN()), HOUSE_SECD: secd }, /** @type {"remndr" | "optl"} */ (channel))).toEqual({ reject: "HOUSE_SECD" });
  });

  it.each([["HOUSE_MANAGE_NO", "x"], ["HOUSE_TY", "  "], ["HOUSE_TY", null], ["SUPLY_HSHLDCO", null]])("경쟁률 거절 %s = %j", (col, v) => { expect(buildCmpet({ ...rowsOf(REMNDR_CMPET)[0], [col]: v }, "remndr")).toEqual({ reject: col }); });
});

describe("창구 하나의 계획", () => {
  const WIN = WINDOWS[1];
  /** @param {any[]} rows */ const have = (rows) => new Map(rows.map((r) => [`optl|${r.HOUSE_MANAGE_NO}`, canon(r)]));
  /** @param {any} o */ const flip = (o) => Object.fromEntries(Object.entries(o).reverse());

  it("새 · 바뀜 · 그대로 — 칸 차례만 다르면 그대로다", () => {
    const [a, b, c] = rowsOf(OPTL_DETAIL);
    const p = planWindow(WIN, [a, { ...b, TOT_SUPLY_HSHLDCO: 99 }, c], have([b, flip(c)]));
    expect([p.fresh, p.changed, p.same].map((l) => l.map((r) => r.house_manage_no))).toEqual([["2026940267"], ["2026940273"], ["2026940275"]]);
    expect(p).toMatchObject({ received: 3, inTable: 2, shrink: false, reject: {}, dupRow: 0, dupKeys: [] });
  });

  it("줄어듦 — 받은 줄이 표보다 적을 때만. 같으면 아니다", () => {
    const all = rowsOf(OPTL_DETAIL);
    expect(planWindow(WIN, all, have(all)).shrink).toBe(false);
    expect(planWindow(WIN, all.slice(0, 2), have(all)).shrink).toBe(true);
    expect(planWindow(WIN, all, new Map()).shrink).toBe(false);
  });

  it("같은 줄이 두 번 와도 받은 수를 부풀리지 않는다 — 모자란 창구가 겹침으로 가려지지 않게", () => {
    const all = rowsOf(OPTL_DETAIL), p = planWindow(WIN, [all[0], all[1], flip(all[1])], have(all));
    expect(p).toMatchObject({ received: 2, dupRow: 1, shrink: true });
    expect(p.dupKeys).toEqual([]);
  });

  it("열쇠가 같고 내용이 다르면 둘 다 안 넣고 센다", () => {
    const [a] = rowsOf(OPTL_DETAIL), p = planWindow(WIN, [a, { ...a, TOT_SUPLY_HSHLDCO: 1 }], new Map());
    expect([p.fresh, p.dupKeys]).toEqual([[], ["optl|2026940267"]]);
  });

  it("거절은 까닭별로 세고 번호를 남긴다", () => {
    const [a, b, c] = rowsOf(OPTL_DETAIL), p = planWindow(WIN, [{ ...a, HOUSE_SECD: "12" }, { ...b, RCRIT_PBLANC_DE: "미정" }, { ...c, HOUSE_SECD: "12" }], new Map());
    expect(p).toMatchObject({ received: 3, reject: { HOUSE_SECD: 2, RCRIT_PBLANC_DE: 1 }, rejectIds: ["2026940267", "2026940273", "2026940275"], fresh: [] });
  });

  it("고아 — 창구까지 같은 공고가 있어야 부모다", () => {
    const rows = [{ channel: "optl", house_manage_no: "1" }, { channel: "remndr", house_manage_no: "1" }];
    expect(splitOrphans(rows, new Set(["optl|1"]))).toEqual({ kept: [rows[0]], orphan: [rows[1]] });
  });
});

describe("인자", () => {
  it.each([[[], { apply: false, out: null }], [["--dry-run", "--out=a.json"], { apply: false, dryRun: true, out: "a.json" }], [["--apply"], { apply: true }]])("%j", (argv, want) => { expect(parseArgs(argv)).toMatchObject(want); });
  it.each([[["--apply", "--dry-run"]], [["--apply", "--out=a"]], [["--Apply"]], [["--out="]], [["--force"]]])("거부 %j", (argv) => { expect(() => parseArgs(argv)).toThrow(); });
});

describe("쓰기 회차", () => {
  it("첫 채움 — 창구 넷을 조건 없이 부르고 공고를 먼저, 경쟁률을 나중에 쓴다", async () => {
    const db = fakeDb(), urls = fakeApi(), r = await go(db);
    expect(r).toMatchObject({ ok: 5, fail: 0, skip: 0, status: "success", exitCode: 0, calls: 4 });
    expect(urls.map((u) => new URL(u).pathname)).toEqual([
      "/api/ApplyhomeInfoDetailSvc/v1/getRemndrLttotPblancDetail", "/api/ApplyhomeInfoDetailSvc/v1/getOPTLttotPblancDetail",
      "/api/ApplyhomeInfoCmpetRtSvc/v1/getRemndrLttotPblancCmpet", "/api/ApplyhomeInfoCmpetRtSvc/v1/getOPTLttotPblancCmpet"]);
    for (const u of urls) expect(Object.fromEntries(new URL(u).searchParams)).toEqual({ page: "1", perPage: "1000", serviceKey: KEY });
    expect(db.tables[NOTICE_TABLE]).toHaveLength(5);
    expect(db.tables[CMPET_TABLE]).toHaveLength(6);
    const up = db.writes.filter((w) => w.op === "upsert");
    expect([...new Set(up.map((w) => `${w.table} ${w.onConflict}`))]).toEqual([`${NOTICE_TABLE} channel,house_manage_no`, `${CMPET_TABLE} channel,house_manage_no,house_ty`]);
    expect(db.tables.api_quota_log).toEqual([expect.objectContaining({ collector: PHASE, api_name: "MOLIT_KEY", call_count: 4 })]);
    expect(lastRun(db)).toMatchObject({ collector: PHASE, status: "success", ok_count: 5, fail_count: 0, skip_count: 0, started_at: NOW.toISOString(), error_message: "RNT_WROTE 공고 새 5 · 바뀜 0 · 그대로 0 · 경쟁률 6" });
    expect([...new Set(db.writes.map((w) => w.table))].sort()).toEqual(["api_quota_log", CMPET_TABLE, NOTICE_TABLE, "collector_runs"].sort());
  });

  it("자기 출력 위 둘째 회차 — 짝 칸 · 처음 본 때는 그대로, 받은 때만 오르고 변화 없음은 skip", async () => {
    const db = fakeDb();
    fakeApi();
    await go(db);
    for (const n of db.tables[NOTICE_TABLE]) Object.assign(n, { apartment_id: "ah-1", match_tier: "ok", match_method: "manual", match_basis: { a: 1 }, matched_at: "그때" });
    db.writes.length = 0;
    const later = new Date("2027-01-11T02:30:00Z"), r = await go(db, ["--apply"], later);
    expect(r).toMatchObject({ ok: 0, skip: 5, fail: 0, status: "success" });
    for (const n of db.tables[NOTICE_TABLE]) {
      expect(n).toMatchObject({ apartment_id: "ah-1", match_tier: "ok", match_method: "manual", match_basis: { a: 1 }, matched_at: "그때", first_seen_at: "처음", fetched_at: later.toISOString() });
      expect(n.raw_changed_at ?? null).toBeNull();
    }
    for (const c of db.tables[CMPET_TABLE]) expect(c.fetched_at).toBe(later.toISOString());
    const sent = new Set(db.writes.filter((w) => w.table === NOTICE_TABLE).flatMap((w) => w.rows.flatMap((x) => Object.keys(x))));
    expect([...sent].filter((k) => /^(apartment_id|match|first_seen_at|raw_changed_at)/.test(k))).toEqual([]);
  });

  it("원문이 바뀐 공고만 raw_changed_at 을 얻고 ok 로 센다", async () => {
    const db = fakeDb();
    fakeApi();
    await go(db);
    const [a, b, c] = rowsOf(OPTL_DETAIL);
    fakeApi({ [OPTL_DETAIL]: [a, { ...b, SUBSCRPT_RCEPT_ENDDE: "20270115" }, c] });
    const later = new Date("2027-01-11T02:30:00Z"), r = await go(db, ["--apply"], later);
    expect(r).toMatchObject({ ok: 1, skip: 4 });
    expect(db.tables[NOTICE_TABLE].filter((n) => n.raw_changed_at).map((n) => [n.house_manage_no, n.raw_changed_at, n.receipt_end_on])).toEqual([[b.HOUSE_MANAGE_NO, later.toISOString(), "2027-01-15"]]);
  });

  it.each([[REMNDR_DETAIL, 2], [OPTL_DETAIL, 3], [OPTL_CMPET, 5]])("%s 만 줄었으면 그 창구만 안 쓰고 실패로 남긴다", async (op, n) => {
    const db = fakeDb();
    fakeApi();
    await go(db);
    db.writes.length = 0;
    fakeApi({ [op]: rowsOf(op).slice(1) });
    const r = await go(db);
    expect(r).toMatchObject({ exitCode: 1, status: "failure" });
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_SHRINK ${op} ${n - 1}/${n} · `));
    const win = /** @type {any} */ (WINDOWS.find((w) => w.op === op)), table = win.type === "notice" ? NOTICE_TABLE : CMPET_TABLE;
    const wrote = db.writes.filter((w) => w.op === "upsert").flatMap((w) => w.rows.map((x) => `${w.table}|${x.channel}`));
    expect(wrote).not.toContain(`${table}|${win.channel}`);
    expect(new Set(wrote).size).toBe(3);
  });

  it("무순위 경쟁률 창구가 비면 오류다 — 0줄을 「없음」으로 받지 않는다", async () => {
    const db = fakeDb();
    fakeApi({ [REMNDR_CMPET]: [] });
    expect((await go(db)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toContain(`RNT_FETCH ${REMNDR_CMPET}`);
    expect(db.tables[CMPET_TABLE].map((c) => c.channel)).toEqual(Array(5).fill("optl"));
  });

  it("공고가 표에 없는 경쟁률은 넣지 않고 센다 — 아침 브리핑에 뜬다", async () => {
    const db = fakeDb();
    fakeApi({ [OPTL_CMPET]: [...rowsOf(OPTL_CMPET), { ...rowsOf(OPTL_CMPET)[0], HOUSE_MANAGE_NO: "2020999999" }] });
    expect(await go(db)).toMatchObject({ exitCode: 0, status: "success" });
    expect(db.tables[CMPET_TABLE]).toHaveLength(6);
    expect(extractWarnRuns([lastRun(db)])).toEqual([{ collector: PHASE, steps: ["RNT_ORPHAN_CMPET 1", "RNT_WROTE 공고 새 5 · 바뀜 0 · 그대로 0 · 경쟁률 6"] }]);
  });

  it("거절한 줄이 있으면 까닭과 수가 남고 나머지는 쓴다", async () => {
    const db = fakeDb(), rows = rowsOf(REMNDR_DETAIL);
    fakeApi({ [REMNDR_DETAIL]: [...rows, { ...rows[0], HOUSE_MANAGE_NO: "2026910999", HOUSE_SECD: "12" }] });
    expect(await go(db)).toMatchObject({ ok: 5, exitCode: 0 });
    expect(lastRun(db).error_message).toMatch(/^WARN_STEPS: RNT_REJECT getRemndrLttotPblancDetail HOUSE_SECD 1, /);
  });

  it("모자람을 못 읽은 줄은 안 넣고(이미 맞던 값도 안 덮는다), 검산이 안 맞는 줄은 넣되 수를 알린다", async () => {
    const db = fakeDb();
    fakeApi();
    await go(db);
    const [a, b, ...rest] = rowsOf(OPTL_CMPET);
    fakeApi({ [OPTL_CMPET]: [{ ...a, CMPET_RATE: "（△4）" }, { ...b, REQ_CNT: "-" }, ...rest], [REMNDR_CMPET]: [{ ...rowsOf(REMNDR_CMPET)[0], CMPET_RATE: "(△26)" }] });
    expect(await go(db)).toMatchObject({ exitCode: 0, status: "success" });
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_REJECT ${OPTL_CMPET} CMPET_RATE 1, RNT_RATE_ODD 2, RNT_WROTE 공고 새 0 · 바뀜 0 · 그대로 5 · 경쟁률 5`);
    const kept = db.tables[CMPET_TABLE].find((c) => c.house_ty === a.HOUSE_TY.trim() && c.channel === "optl");
    expect(kept).toMatchObject({ shortfall: 4, applicants: 6 });
    expect(extractWarnRuns([lastRun(db)])[0].steps).toContain("RNT_RATE_ODD 2");
  });

  it("검산이 안 맞는 줄은 원문이 그대로여도 매번 세고, 줄어들어 안 쓰는 창구의 것은 세지 않는다", async () => {
    const db = fakeDb(), [a, ...rest] = rowsOf(OPTL_CMPET), oddRemndr = { ...rowsOf(REMNDR_CMPET)[0], CMPET_RATE: "(△26)" };
    fakeApi({ [OPTL_CMPET]: [{ ...a, REQ_CNT: "-" }, ...rest], [REMNDR_CMPET]: [oddRemndr] });
    for (let i = 0; i < 2; i++) {
      await go(db);
      expect(extractWarnRuns([lastRun(db)])[0].steps).toContain("RNT_RATE_ODD 2");
    }
    fakeApi({ [OPTL_CMPET]: [{ ...a, REQ_CNT: "-" }], [REMNDR_CMPET]: [oddRemndr] });
    await go(db);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_SHRINK ${OPTL_CMPET} 1/5 · RNT_RATE_ODD 1 · `));
  });

  it("공고를 쓴 뒤 다시 읽기가 실패해도 실제로 쓴 수가 남는다", async () => {
    const opts = { countOff: 0, failUpsert: () => { opts.countOff = 1; return false; } }, db = fakeDb(opts);
    fakeApi();
    expect((await go(db)).exitCode).toBe(1);
    expect(db.tables[NOTICE_TABLE]).toHaveLength(5);
    expect(lastRun(db)).toMatchObject({ status: "failure", ok_count: 0 });
    expect(lastRun(db).error_message).toMatch(/^RNT_ERROR applyhome_reoffer_notices 를 다 읽지 못함 .* · RNT_WROTE 공고 새 5 · 바뀜 0 · 그대로 0 · 경쟁률 0$/);
  });

  it("둘째 묶음에서 던져져도 첫 묶음에 쓴 수가 남는다", async () => {
    let n = 0;
    const db = fakeDb({ failUpsert: () => { if (++n === 3) throw new Error("연결 끊김"); return false; } });
    fakeApi({ [OPTL_DETAIL]: Array.from({ length: 700 }, (_, i) => ({ ...ON(), HOUSE_MANAGE_NO: String(2020000000 + i) })) });
    expect((await go(db)).exitCode).toBe(1);
    expect(db.tables[NOTICE_TABLE]).toHaveLength(502);
    expect(lastRun(db).error_message).toBe("RNT_ERROR 연결 끊김 · RNT_WROTE 공고 새 502 · 바뀜 0 · 그대로 0 · 경쟁률 0");
  });

  it("경쟁률 창구도 받은 줄이 창구가 말한 총량보다 모자라면 버린다", async () => {
    const db = fakeDb();
    fakeApi({ [OPTL_CMPET]: () => Response.json({ data: rowsOf(OPTL_CMPET), totalCount: 2278 }) });
    expect((await go(db)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toMatch(new RegExp(`RNT_FETCH ${OPTL_CMPET} .*받은 5건 / 전체 2278건`));
    expect(db.tables[CMPET_TABLE].map((c) => c.channel)).toEqual(["remndr"]);
  });

  it("쪽이 되풀이되면 줄 수가 총량과 맞아도 그 창구를 버린다", async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ ...RN(), HOUSE_MANAGE_NO: String(2020000000 + i) }));
    const db = fakeDb();
    fakeApi({ [REMNDR_DETAIL]: (p) => Response.json({ data: p === 1 ? page1 : page1.slice(0, 794), totalCount: 1794 }) });
    expect((await go(db)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toContain(`RNT_FETCH ${REMNDR_DETAIL} 쪽이 겹쳐 모자람 — 겹친 줄을 뺀 1000건 / 전체 1794건`);
    expect(db.tables[NOTICE_TABLE].map((n) => n.channel)).toEqual(["optl", "optl", "optl"]);
  });

  it("총량이 천 단위를 몇 줄 넘긴 날 2쪽이 1쪽과 통째로 같으면 그 창구를 버린다", async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ ...RN(), HOUSE_MANAGE_NO: String(2020000000 + i) })), db = fakeDb();
    fakeApi({ [REMNDR_DETAIL]: () => Response.json({ data: page1, totalCount: 1003 }) });
    expect((await go(db)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toContain(`RNT_FETCH ${REMNDR_DETAIL} 쪽이 겹쳐 모자람 — 겹친 줄을 뺀 1000건 / 전체 1003건 · 받은 2000건`);
    expect(db.tables[NOTICE_TABLE].map((n) => n.channel)).toEqual(["optl", "optl", "optl"]);
  });

  it.each([[1, true], [5, true], [6, false]])("겹친 줄 %d — 다섯 줄까지는 알리고 쓰고, 넘으면 그 창구를 버린다", async (dup, ok) => {
    const rows = Array.from({ length: 20 }, (_, i) => ({ ...ON(), HOUSE_MANAGE_NO: String(2020000000 + i) })), db = fakeDb();
    fakeApi({ [OPTL_DETAIL]: [...rows, ...rows.slice(0, dup)], [OPTL_CMPET]: [{ ...rowsOf(OPTL_CMPET)[0], HOUSE_MANAGE_NO: "2020000000" }] });
    expect((await go(db)).exitCode).toBe(ok ? 0 : 1);
    expect(lastRun(db).error_message).toContain(ok ? `WARN_STEPS: RNT_DUP_ROW ${OPTL_DETAIL} ${dup}, ` : `RNT_FETCH ${OPTL_DETAIL} 쪽이 겹쳐 모자람 — 겹친 줄을 뺀 20건 / 전체 26건`);
    expect(db.tables[NOTICE_TABLE].filter((n) => n.channel === "optl")).toHaveLength(ok ? 20 : 0);
  });

  it("한 줄이 겹쳐도 겹친 줄을 뺀 수가 총량만큼이면 받는다", async () => {
    const db = fakeDb(), rows = rowsOf(OPTL_DETAIL);
    fakeApi({ [OPTL_DETAIL]: () => Response.json({ data: [...rows, rows[0]], totalCount: rows.length }) });
    expect((await go(db)).exitCode).toBe(0);
    expect(lastRun(db).error_message).toContain(`RNT_DUP_ROW ${OPTL_DETAIL} 1`);
    expect(db.tables[NOTICE_TABLE]).toHaveLength(5);
  });

  it("요청 하나하나의 한도는 15초 — 다시 시도도 새 한도로", async () => {
    const made = /** @type {[number, AbortSignal][]} */ ([]), real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => { const s = real(ms); made.push([ms, s]); return s; });
    const db = fakeDb();
    fakeApi({ [OPTL_CMPET]: () => { throw new Error("무응답"); } });
    expect((await go(db)).calls).toBe(6);
    expect(made.map(([ms]) => ms)).toEqual(Array(6).fill(15_000));
    expect(signals).toEqual(made.map(([, s]) => s));
    expect(new Set(signals).size).toBe(6);
  });

  it("창구 하나가 실패해도 나머지는 쓰고, 실패 회차는 감시 ⑬ 이 듣는 꼴로 남긴다 · 열쇠는 가린다", async () => {
    const db = fakeDb();
    fakeApi({ [OPTL_CMPET]: () => { throw new Error(`connect fail serviceKey=${encodeURIComponent(KEY)} ${KEY}`); } });
    const r = await go(db);
    expect(r).toMatchObject({ exitCode: 1, calls: 6 }); // 앞 셋 1번씩 + 실패 3번
    expect(db.tables[NOTICE_TABLE]).toHaveLength(5);
    expect(db.tables.api_quota_log[0].call_count).toBe(6);
    const run = lastRun(db);
    expect(run).toMatchObject({ status: "failure", ok_count: 0, fail_count: 1 });
    expect(run.error_message).toContain("RNT_WROTE 공고 새 5");
    expect(run.error_message).toContain("***");
    expect(run.error_message).not.toContain(KEY);
    expect(run.error_message).not.toContain(encodeURIComponent(KEY));
    expect(checkLocalFailures([{ ...run, finished_at: NOW.toISOString() }], { now: NOW })).toHaveLength(1);
  });

  it("5xx 는 다시 묻고, 4xx 는 한 번으로 끝낸다", async () => {
    const db = fakeDb();
    fakeApi({ [REMNDR_DETAIL]: (_p, n) => (n < 3 ? new Response("", { status: 500 }) : Response.json({ data: rowsOf(REMNDR_DETAIL), totalCount: 2 })), [OPTL_CMPET]: () => new Response("", { status: 401 }) });
    expect((await go(db)).calls).toBe(3 + 1 + 1 + 1);
    expect(lastRun(db).error_message).toContain(`RNT_FETCH ${OPTL_CMPET} HTTP 401`);
    expect(db.tables[NOTICE_TABLE]).toHaveLength(5);
  });

  it("쪽을 끝까지 넘기고, 모자라면 그 창구를 버린다", async () => {
    const one = ON(), many = Array.from({ length: 2278 }, (_, i) => ({ ...one, HOUSE_MANAGE_NO: String(2020000000 + i) }));
    const db = fakeDb();
    const urls = fakeApi({ [OPTL_DETAIL]: many, [OPTL_CMPET]: [{ ...rowsOf(OPTL_CMPET)[0], HOUSE_MANAGE_NO: "2020000000" }] });
    expect((await go(db)).calls).toBe(6);
    expect(urls.filter((u) => u.includes(OPTL_DETAIL)).map((u) => new URL(u).searchParams.get("page"))).toEqual(["1", "2", "3"]);
    expect(db.tables[NOTICE_TABLE]).toHaveLength(2280);
    expect(Math.max(...db.writes.map((w) => w.rows.length))).toBe(500);
    // 1,000행을 넘긴 표를 다시 읽어도 새 줄 0 (커서로 끝까지 읽는다)
    expect(await go(db)).toMatchObject({ ok: 0, skip: 2280 });
    const db2 = fakeDb();
    fakeApi({ [OPTL_DETAIL]: () => Response.json({ data: rowsOf(OPTL_DETAIL), totalCount: 724 }) });
    await go(db2);
    expect(lastRun(db2).error_message).toMatch(/RNT_FETCH getOPTLttotPblancDetail .*받은 3건 \/ 전체 724건/);
    expect(db2.tables[NOTICE_TABLE].every((n) => n.channel === "remndr")).toBe(true);
  });

  it("공고 저장이 일부 실패하면 그 공고의 경쟁률은 넣지 않고 실패로 남긴다", async () => {
    const db = fakeDb({ failUpsert: (t, rows) => t === NOTICE_TABLE && rows.some((r) => r.house_manage_no === "2026940275") });
    fakeApi();
    expect((await go(db)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toMatch(new RegExp(`RNT_WRITE ${NOTICE_TABLE} 1줄 못 씀 · RNT_ORPHAN_CMPET 3 · RNT_WROTE 공고 새 4 `));
    expect(db.tables[CMPET_TABLE]).toHaveLength(3);
  });

  it.each([[NOTICE_TABLE], [CMPET_TABLE]])("표 %s 를 다 읽지 못했으면 멈춘다 — 덜 읽은 채 「새 줄」로 세지 않는다", async (t) => {
    const db = fakeDb({ countOff: 1, countOffOf: t }), urls = fakeApi();
    expect((await go(db)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_ERROR ${t} 를 다 읽지 못함 — 읽은 0줄 / 표 1줄`));
    expect(urls).toEqual([]);
    expect(db.tables[NOTICE_TABLE]).toEqual([]);
  });

  it.each([[NOTICE_TABLE], [CMPET_TABLE]])("표 %s 가 없으면(마이그 적용 전) 창구를 부르지 않고 실패로 남긴다", async (t) => {
    const db = fakeDb({ missing: [t] }), urls = fakeApi();
    expect(await go(db)).toMatchObject({ exitCode: 1, calls: 0 });
    expect(urls).toEqual([]);
    expect(lastRun(db)).toMatchObject({ status: "failure", ok_count: 0 });
    expect(lastRun(db).error_message).toMatch(/^RNT_NO_TABLE /);
    expect(db.writes.filter((w) => w.op === "upsert")).toEqual([]);
  });

  it("열쇠가 없으면 부르지 않고 실패로 남긴다", async () => {
    const db = fakeDb(), urls = fakeApi();
    expect(await main({ argv: ["--apply"], sb: db.client, now: NOW, apiKey: "" })).toMatchObject({ exitCode: 1, calls: 0 });
    expect([urls.length, lastRun(db).error_message]).toEqual([0, "RNT_ERROR MOLIT_KEY 가 없습니다"]);
  });
});

describe("미리보기 — DB 에 아무것도 안 쓴다", () => {
  it.each([[[]], [["--dry-run"]]])("인자 %j", async (argv) => {
    const db = fakeDb(), urls = fakeApi();
    expect(await go(db, argv)).toMatchObject({ exitCode: 0, calls: 4 });
    expect(urls).toHaveLength(4);
    expect(db.writes).toEqual([]);
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).not.toContain("RNT_WROTE");
  });

  it("파일에는 창구별 수 · 종류별 · 연도별 수만 — 전화번호 · 이름 · 주소는 싣지 않는다", async () => {
    const db = fakeDb(), out = join(dir, "p.json");
    fakeApi({ [OPTL_CMPET]: [...rowsOf(OPTL_CMPET), { ...rowsOf(OPTL_CMPET)[0], HOUSE_MANAGE_NO: "2020999999" }] });
    await go(db, ["--dry-run", `--out=${out}`]);
    const text = readFileSync(out, "utf8"), j = JSON.parse(text);
    expect(j.windows[OPTL_DETAIL]).toEqual({ state: "ok", received: 3, inTable: 0, fresh: 3, changed: 0, same: 0, reject: {}, rejectIds: [], dupRow: 0, dupKey: 0 });
    expect(j.windows[OPTL_CMPET]).toMatchObject({ received: 6, fresh: 6, orphan: 1, rateOdd: 0 });
    expect(j).toMatchObject({ calls: 4, tableMissing: false, byKind: { remndr: 1, illegal_resupply: 1, optl: 3 }, byYear: { remndr: { 2026: 1 }, optl: { 2026: 3 } } });
    for (const r of [...rowsOf(REMNDR_DETAIL), ...rowsOf(OPTL_DETAIL)]) for (const k of ["MDHS_TELNO", "HOUSE_NM", "BSNS_MBY_NM", "HSSPLY_ADRES"]) expect(text).not.toContain(r[k]);
  });

  it("모자람을 못 읽은 줄과 검산이 안 맞는 줄이 미리보기 파일에 보인다", async () => {
    const db = fakeDb(), out = join(dir, "p.json"), [a, b, ...rest] = rowsOf(OPTL_CMPET);
    fakeApi({ [OPTL_CMPET]: [{ ...a, CMPET_RATE: "미달" }, { ...b, REQ_CNT: null }, ...rest] });
    await go(db, ["--dry-run", `--out=${out}`]);
    expect(JSON.parse(readFileSync(out, "utf8")).windows[OPTL_CMPET]).toMatchObject({ received: 5, reject: { CMPET_RATE: 1 }, rejectIds: [a.HOUSE_MANAGE_NO], rateOdd: 1 });
  });

  it("표가 아직 없어도 센다(첫 미리보기) · 있는 파일은 창구를 부르기 전에 거부한다", async () => {
    const db = fakeDb({ missing: [NOTICE_TABLE, CMPET_TABLE] }), out = join(dir, "p.json");
    fakeApi();
    expect(await go(db, ["--dry-run", `--out=${out}`])).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ tableMissing: true, windows: { [OPTL_DETAIL]: { fresh: 3 } } });
    writeFileSync(out, "앞사람 것");
    const urls = fakeApi();
    await expect(go(db, ["--dry-run", `--out=${out}`])).rejects.toThrow("이미 있습니다");
    expect([urls.length, readFileSync(out, "utf8")]).toEqual([0, "앞사람 것"]);
  });

  it("미리보기도 실패는 끝 코드 1 — 워크플로 주석이 이것으로 뜬다", async () => {
    const db = fakeDb(), out = join(dir, "p.json");
    fakeApi({ [REMNDR_DETAIL]: () => new Response("", { status: 403 }) });
    expect((await go(db, ["--dry-run", `--out=${out}`])).exitCode).toBe(1);
    expect([existsSync(out), db.writes]).toEqual([true, []]);
  });
});

describe("멈춤 신호(SIGTERM)", () => {
  it("쪽을 넘기는 중 — 모자란 창구는 쓰지 않고 partial", async () => {
    const db = fakeDb(), full = Array.from({ length: 1000 }, (_, i) => ({ ...ON(), HOUSE_MANAGE_NO: String(2020000000 + i) }));
    const urls = fakeApi({ [REMNDR_DETAIL]: (page) => { if (page === 1) process.emit("SIGTERM"); return Response.json({ data: full, totalCount: 5000 }); } });
    expect(await go(db)).toMatchObject({ status: "partial" });
    expect(urls).toHaveLength(1);
    expect(db.writes.filter((w) => w.op === "upsert")).toEqual([]);
    expect(lastRun(db).status).toBe("partial");
  });

  it("저장하는 중 — 하던 묶음까지만 쓰고 멈춘다", async () => {
    let n = 0;
    const db = fakeDb({ failUpsert: () => { if (++n === 1) process.emit("SIGTERM"); return false; } });
    fakeApi({ [OPTL_DETAIL]: Array.from({ length: 1200 }, (_, i) => ({ ...ON(), HOUSE_MANAGE_NO: String(2020000000 + i) })) });
    expect(await go(db)).toMatchObject({ status: "partial", ok: 2 });
    expect(db.tables[NOTICE_TABLE].map((r) => r.channel)).toEqual(["remndr", "remndr"]);
    expect(db.tables[CMPET_TABLE]).toEqual([]);
  });
});
