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
/** 서로 다른 공고 n 줄. @param {string} op @param {number} n @param {number} [from] @returns {any[]} */
const notices = (op, n, from = 2020000000) => Array.from({ length: n }, (_, i) => ({ ...rowsOf(op)[0], HOUSE_MANAGE_NO: String(from + i) }));
/** 한 공고의 주택형 n 줄(첫 표본 줄의 공고 번호). @param {string} op @param {number} n @param {Record<string, any>} [over] @returns {any[]} */
const types = (op, n, over = {}) => Array.from({ length: n }, (_, i) => ({ ...rowsOf(op)[0], HOUSE_TY: `T${i}`, ...over }));
/** @param {any} b */
const rowIn = (b) => { if (!("row" in b)) throw new Error(`거절됨: ${b.reject}`); return b.row; };

/** 견줄 값 — 때는 글자가 아니라 시각으로. @param {any} v */
const ord = (v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : v);
// ── 가짜 DB ── PostgREST 꼴: 내림차순이면 빈 값이 맨 앞(Postgres 기본) · upsert 한 묶음은 칸 합집합(빠진 칸은 NULL) · 부모 없는 자식은 23503 · 없는 표는 PGRST205(count 는 오류 없이 null)
/** @param {{ missing?: string[]; failUpsert?: (table: string, rows: any[]) => boolean; countOff?: number; countOffOf?: string; failRead?: string; seed?: Record<string, any[]> }} [opts] */
function fakeDb(opts = {}) {
  /** @type {Record<string, any[]>} */ const tables = { [NOTICE_TABLE]: [], [CMPET_TABLE]: [], collector_runs: [], api_quota_log: [], ...opts.seed };
  /** @type {{ table: string; op: string; rows: any[]; onConflict?: string }[]} */ const writes = [];
  let seq = 1;
  const from = (/** @type {string} */ t) => {
    const q = { head: false, gt: /** @type {any} */ (null), lim: 1000, order: "id", asc: true, cols: /** @type {string[]} */ ([]), where: /** @type {((r: any) => boolean)[]} */ ([]) };
    /** @type {any} */ const api = {
      select: (/** @type {string} */ c, /** @type {any} */ o) => { q.head = !!o?.head; q.cols = c.split(",").map((x) => x.trim()); return api; },
      order: (/** @type {string} */ k, /** @type {any} */ o) => { q.order = k; q.asc = o?.ascending !== false; return api; },
      eq: (/** @type {string} */ k, /** @type {any} */ v) => { q.where.push((r) => r[k] === v); return api; },
      not: (/** @type {string} */ k, /** @type {string} */ op, /** @type {any} */ v) => { if (op !== "is" || v !== null) throw new Error("흉내 밖"); q.where.push((r) => r[k] != null); return api; },
      limit: (/** @type {number} */ n) => { q.lim = n; return api; },
      gt: (/** @type {string} */ _k, /** @type {any} */ v) => { q.gt = v; return api; },
      then: (/** @type {any} */ ok, /** @type {any} */ bad) => Promise.resolve().then(() => {
        if (opts.missing?.includes(t)) return q.head ? { data: null, count: null, error: null } : { data: null, error: { code: "PGRST205", message: `Could not find the table 'public.${t}' in the schema cache` } };
        if (opts.failRead === t) return { data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
        const sign = q.asc ? 1 : -1, all = tables[t].filter((r) => q.where.every((f) => f(r))).sort((a, b) => {
          const [x, y] = [ord(a[q.order]), ord(b[q.order])];
          return sign * (x == null ? (y == null ? 0 : 1) : y == null ? -1 : x - y);
        });
        return q.head ? { data: null, count: all.length + (!opts.countOffOf || opts.countOffOf === t ? opts.countOff ?? 0 : 0), error: null } : { data: structuredClone(all.filter((r) => q.gt == null || r.id > q.gt).slice(0, q.lim).map((r) => Object.fromEntries(q.cols.map((k) => [k, r[k]])))), error: null };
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
/** 이번에 쓴 표|창구 갈래. @param {ReturnType<typeof fakeDb>} db */
const wroteTo = (db) => [...new Set(db.writes.filter((w) => w.op === "upsert").flatMap((w) => w.rows.map((x) => `${w.table}|${x.channel}`)))].sort();
const DAY2 = new Date("2027-01-11T02:30:00Z"), DAY3 = new Date("2027-01-12T02:30:00Z"), DAY4 = new Date("2027-01-13T02:30:00Z"), DAY5 = new Date("2027-01-14T02:30:00Z");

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
  /** @param {any[]} rows @param {string} [t] */ const at = (rows, t = "2027-01-10T02:30:00+00:00") => new Map(rows.map((r) => [`optl|${r.HOUSE_MANAGE_NO}`, t]));
  /** @param {any} o */ const flip = (o) => Object.fromEntries(Object.entries(o).reverse());

  it("새 · 바뀜 · 그대로 — 칸 차례만 다르면 그대로다", () => {
    const [a, b, c] = rowsOf(OPTL_DETAIL);
    const p = planWindow(WIN, [a, { ...b, TOT_SUPLY_HSHLDCO: 99 }, c], have([b, flip(c)]), at([b, c]));
    expect([p.fresh, p.changed, p.same].map((l) => l.map((r) => r.house_manage_no))).toEqual([["2026940267"], ["2026940273"], ["2026940275"]]);
    expect(p).toMatchObject({ received: 3, inTable: 2, goneNew: [], goneOld: [], reject: {}, dupRow: 0, dupKeys: [] });
  });

  it("사라짐 — 표에 있는데 안 온 공고만. 다 왔거나 표가 비었으면 없다", () => {
    const all = rowsOf(OPTL_DETAIL);
    expect(planWindow(WIN, all, have(all), at(all))).toMatchObject({ goneNew: [], goneOld: [] });
    expect(planWindow(WIN, all.slice(0, 2), have(all), at(all))).toMatchObject({ goneNew: ["2026940275"], goneOld: [] });
    expect(planWindow(WIN, all, new Map(), new Map())).toMatchObject({ goneNew: [], goneOld: [] });
  });

  it("같은 줄이 두 번 와도 받은 수를 부풀리지 않는다 — 모자란 창구가 겹침으로 가려지지 않게", () => {
    const all = rowsOf(OPTL_DETAIL), p = planWindow(WIN, [all[0], all[1], flip(all[1])], have(all), at(all));
    expect(p).toMatchObject({ received: 2, dupRow: 1, goneNew: ["2026940275"] });
    expect(p.dupKeys).toEqual([]);
  });

  it("열쇠가 같고 내용이 다르면 둘 다 안 넣고 센다", () => {
    const [a] = rowsOf(OPTL_DETAIL), p = planWindow(WIN, [a, { ...a, TOT_SUPLY_HSHLDCO: 1 }], new Map(), new Map());
    expect([p.fresh, p.dupKeys]).toEqual([[], ["optl|2026940267"]]);
  });

  it("거절은 까닭별로 세고 번호를 남긴다", () => {
    const [a, b, c] = rowsOf(OPTL_DETAIL), p = planWindow(WIN, [{ ...a, HOUSE_SECD: "12" }, { ...b, RCRIT_PBLANC_DE: "미정" }, { ...c, HOUSE_SECD: "12" }], new Map(), new Map());
    expect(p).toMatchObject({ received: 3, reject: { HOUSE_SECD: 2, RCRIT_PBLANC_DE: 1 }, rejectIds: ["2026940267", "2026940273", "2026940275"], fresh: [] });
  });

  const CWIN = WINDOWS[2];
  /** 경쟁률 표의 열쇠 → 값. @param {any[]} rows @param {(r: any) => string} v */ const ckeys = (rows, v) => new Map(rows.map((r) => [`remndr|${r.HOUSE_MANAGE_NO}|${String(r.HOUSE_TY).trim()}`, v(r)]));
  const T = "2027-01-10T02:30:00+00:00";

  it("A1 — 거절됐거나 열쇠가 겹친 줄도 「왔다」. 열쇠 칸을 못 읽는 줄만 못 센다", () => {
    const [a, b, c, d] = types(REMNDR_CMPET, 4), table = [a, b, c, d];
    const p = planWindow(CWIN, [{ ...a, CMPET_RATE: "-" }, b, { ...b, REQ_CNT: "1" }, { ...c, HOUSE_TY: " T2 " }, d], ckeys(table, canon), ckeys(table, () => T));
    expect(p).toMatchObject({ reject: { CMPET_RATE: 1 }, dupKeys: ["remndr|2026910330|T1"], goneNew: [], goneOld: [] });
    expect(planWindow(CWIN, [a, b, c, { ...d, HOUSE_TY: null }], ckeys(table, canon), ckeys(table, () => T)).goneNew).toEqual(["2026910330"]);
    const all = rowsOf(OPTL_DETAIL);
    expect(planWindow(WIN, [{ ...all[0], HOUSE_SECD: "12" }, all[1], all[2]], have(all), at(all)).goneNew).toEqual([]);
    expect(planWindow(WIN, [{ ...all[0], HOUSE_MANAGE_NO: "x" }, all[1], all[2]], have(all), at(all)).goneNew).toEqual(["2026940267"]);
  });

  it("A2 — 표 10줄(8줄 지난번 · 2줄 더 옛날) · 셋이 안 옴 → 새로 1 · 이미 2. 시각은 글자가 아니라 때로 견준다", () => {
    const all = notices(OPTL_DETAIL, 10), times = at(all);
    times.set("optl|2020000001", "2027-01-10T11:30:00+09:00"); // 같은 때를 다르게 적은 것
    for (const no of ["2020000008", "2020000009"]) times.set(`optl|${no}`, "2027-01-10T09:00:00+09:00"); // 글자로는 더 크지만 2시간 반 이르다
    const p = planWindow(WIN, all.filter((_, i) => ![1, 8, 9].includes(i)), have(all), times);
    expect([p.goneNew, p.goneOld]).toEqual([["2020000001"], ["2020000008", "2020000009"]]);
  });

  it("F1 — 기준은 가장 새 때와 지난 성공 회차 가운데 이른 쪽. 같으면 새로 · 옛것이면 이미", () => {
    const all = notices(OPTL_DETAIL, 4), times = at(all), ms = (/** @type {string} */ s) => Date.parse(s);
    ["2027-01-08T02:30:00+00:00", "2027-01-09T02:30:00+00:00", "2027-01-10T02:30:00+00:00"].forEach((t, i) => times.set(`optl|202000000${i}`, t));
    const gone = (/** @type {number | undefined} */ lastOk) => { const p = planWindow(WIN, all.slice(3), have(all), times, lastOk); return [p.goneNew.length, p.goneOld.length]; };
    expect(gone(ms("2027-01-09T02:30:00Z"))).toEqual([2, 1]); // 성공 회차가 더 이르다 — 그 뒤에 쓴 줄도 새로
    expect(gone(ms("2027-01-11T02:30:00Z"))).toEqual([1, 2]); // 성공 회차가 더 늦다 — 가장 새 때로
    expect(gone(undefined)).toEqual([1, 2]); // 성공 회차가 없다
  });

  it("F5 — 시각을 못 읽은 줄은 새로 사라진 쪽이고, 다른 줄의 판정을 흔들지 않는다", () => {
    const all = notices(OPTL_DETAIL, 4), times = at(all);
    times.set("optl|2020000000", "null");
    times.set("optl|2020000001", "2027-01-09T02:30:00+00:00");
    expect(planWindow(WIN, all.slice(2), have(all), times)).toMatchObject({ goneNew: ["2020000000"], goneOld: ["2020000001"] });
  });

  it("A3 — 한 공고의 주택형 12줄이 통째로 안 와도 공고 하나로 센다", () => {
    const gone = types(REMNDR_CMPET, 12, { HOUSE_MANAGE_NO: "2026910001" }), rest = types(REMNDR_CMPET, 5), table = [...gone, ...rest];
    expect(planWindow(CWIN, rest, ckeys(table, canon), ckeys(table, () => T)).goneNew).toEqual(["2026910001"]);
  });

  it("A7 — 받은 줄(4,475)이 표(4,456)보다 많아도 안 온 공고를 잡는다", () => {
    const gone = types(REMNDR_CMPET, 3, { HOUSE_MANAGE_NO: "2026910001" }), rest = types(REMNDR_CMPET, 4453), table = [...gone, ...rest];
    const rejected = types(REMNDR_CMPET, 19, { HOUSE_MANAGE_NO: "2020920001", CMPET_RATE: "-" }), fresh = types(REMNDR_CMPET, 3, { HOUSE_MANAGE_NO: "2026910002" });
    const p = planWindow(CWIN, [...rest, ...rejected, ...fresh], ckeys(table, canon), ckeys(table, () => T));
    expect(p).toMatchObject({ received: 4475, inTable: 4456, goneNew: ["2026910001"], goneOld: [] });
  });

  it("고아 — 창구까지 같은 공고가 있어야 부모다", () => {
    const rows = [{ channel: "optl", house_manage_no: "1" }, { channel: "remndr", house_manage_no: "1" }];
    expect(splitOrphans(rows, new Set(["optl|1"]))).toEqual({ kept: [rows[0]], orphan: [rows[1]] });
  });
});

describe("인자", () => {
  it.each([[[], { apply: false, out: null }], [["--dry-run", "--out=a.json"], { apply: false, dryRun: true, out: "a.json" }], [["--apply"], { apply: true, acceptGone: null }], [["--apply", "--accept-gone=12"], { apply: true, acceptGone: 12 }]])("%j", (argv, want) => { expect(parseArgs(argv)).toMatchObject(want); });
  it.each([[["--apply", "--dry-run"]], [["--apply", "--out=a"]], [["--Apply"]], [["--out="]], [["--force"]], [["--accept-gone=4"]], [["--dry-run", "--accept-gone=4"]], [["--apply", "--accept-gone=0"]], [["--apply", "--accept-gone=-1"]], [["--apply", "--accept-gone=1.5"]], [["--apply", "--accept-gone="]], [["--apply", "--accept-gone"]], [["--apply", "--accept-gone=4개"]]])("거부 %j", (argv) => { expect(() => parseArgs(argv)).toThrow(); });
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

  /** 창구 op 에서 공고 n 개가 사라질 수 있는 첫 회차를 쓴 DB 와 창구 재료. @param {string} op @param {number} n */
  async function beforeGone(op, n) {
    const win = /** @type {any} */ (WINDOWS.find((w) => w.op === op)), detail = win.channel === "optl" ? OPTL_DETAIL : REMNDR_DETAIL;
    const going = notices(detail, n), nos = going.map((r) => r.HOUSE_MANAGE_NO);
    /** @type {Record<string, any[]>} */ const full = { [detail]: [...rowsOf(detail), ...going] };
    if (win.type === "cmpet") full[op] = [...rowsOf(op), ...nos.flatMap((no) => types(op, 2, { HOUSE_MANAGE_NO: no }))];
    /** @type {Record<string, any[]>} */ const gone = { ...full, [op]: rowsOf(op) };
    const db = fakeDb();
    fakeApi(full);
    expect((await go(db)).exitCode).toBe(0);
    db.writes.length = 0;
    return { db, nos, gone, full, target: `${win.type === "notice" ? NOTICE_TABLE : CMPET_TABLE}|${win.channel}` };
  }

  it.each([[REMNDR_DETAIL], [OPTL_DETAIL], [REMNDR_CMPET], [OPTL_CMPET]])("A5 — %s 에서 공고 넷이 새로 사라지면 그 창구만 안 쓰고 실패로 남긴다", async (op) => {
    const { db, gone, target } = await beforeGone(op, 4);
    fakeApi(gone);
    expect(await go(db, ["--apply"], DAY2)).toMatchObject({ exitCode: 1, status: "failure" });
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_SHRINK --accept-gone=4 ${op} 새로 사라진 공고 4 > 3 · RNT_WROTE `));
    expect(wroteTo(db)).not.toContain(target);
    expect(wroteTo(db)).toHaveLength(3);
  });

  it.each([[2], [3]])("A4 · A6 — 공고 %d 개까지는 쓰고 번호를 알린다. 다음 회차에는 경고 없이 알림으로만 센다", async (n) => {
    const { db, nos, gone } = await beforeGone(OPTL_DETAIL, n);
    fakeApi(gone);
    expect(await go(db, ["--apply"], DAY2)).toMatchObject({ exitCode: 0, status: "success", skip: 5 });
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_GONE ${OPTL_DETAIL} ${n} ${nos.join(" ")}`);
    expect(wroteTo(db)).toHaveLength(4);
    expect(db.tables[NOTICE_TABLE].filter((r) => nos.includes(r.house_manage_no)).map((r) => r.fetched_at)).toEqual(Array(n).fill(NOW.toISOString())); // 지우지도 새로 적지도 않는다
    expect((await go(db, ["--apply"], DAY3)).exitCode).toBe(0);
    expect(lastRun(db).error_message).toBe(`RNT_GONE_OLD ${OPTL_DETAIL} ${n} · RNT_WROTE 공고 새 0 · 바뀜 0 · 그대로 5 · 경쟁률 6`);
    expect(extractWarnRuns([lastRun(db)])).toEqual([]);
  });

  it("이미 사라져 있던 공고는 쌓여도 문턱에 세지 않는다 — 3 + 3 이어도 쓴다", async () => {
    const { db, gone, full } = await beforeGone(OPTL_DETAIL, 6);
    fakeApi({ ...gone, [OPTL_DETAIL]: full[OPTL_DETAIL].slice(0, 6) });
    expect((await go(db, ["--apply"], DAY2)).exitCode).toBe(0);
    fakeApi(gone);
    expect((await go(db, ["--apply"], DAY3)).exitCode).toBe(0);
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_GONE ${OPTL_DETAIL} 3 2020000000 2020000001 2020000002`);
  });

  it("A3 — 경쟁률 창구에서 한 공고의 주택형 12줄이 통째로 안 와도 쓴다", async () => {
    const db = fakeDb(), rows = rowsOf(OPTL_CMPET);
    fakeApi({ [OPTL_CMPET]: [...rows.slice(1), ...types(OPTL_CMPET, 12)] });
    await go(db);
    fakeApi({ [OPTL_CMPET]: rows.slice(1) });
    expect((await go(db, ["--apply"], DAY2)).exitCode).toBe(0);
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_GONE ${OPTL_CMPET} 1 2026940267`);
    await go(db, ["--apply"], DAY3);
    expect(lastRun(db).error_message).toBe(`RNT_GONE_OLD ${OPTL_CMPET} 1 · RNT_WROTE 공고 새 0 · 바뀜 0 · 그대로 5 · 경쟁률 5`);
  });

  it("A8 — 승인 수가 합과 정확히 같으면 문턱을 넘은 창구도 쓰고, 다르면 아무 창구도 쓰지 않는다", async () => {
    const { db, nos, gone } = await beforeGone(OPTL_DETAIL, 4);
    fakeApi(gone);
    for (const n of [3, 5]) {
      expect(await go(db, ["--apply", `--accept-gone=${n}`], DAY2)).toMatchObject({ exitCode: 1, status: "failure", skip: 0 });
      expect(wroteTo(db)).toEqual([]);
      expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_GONE_MISMATCH 승인 ${n} ≠ 지금 4 · `));
    }
    expect(await go(db, ["--apply", "--accept-gone=4"], DAY2)).toMatchObject({ exitCode: 0, status: "success" });
    expect(wroteTo(db)).toHaveLength(4);
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_GONE ${OPTL_DETAIL} 4 ${nos.join(" ")}`);
  });

  it("A8 — 합은 네 창구를 더한 것이고, 문턱 안이어도 승인 수가 어긋나면 안 쓴다", async () => {
    const { db, gone } = await beforeGone(OPTL_DETAIL, 4), both = { ...gone, [REMNDR_DETAIL]: rowsOf(REMNDR_DETAIL).slice(1) };
    fakeApi(both);
    expect((await go(db, ["--apply"], DAY2)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toContain(`RNT_SHRINK --accept-gone=5 ${OPTL_DETAIL} 새로 사라진 공고 4 > 3`);
    expect(lastRun(db).error_message).toContain(`RNT_GONE ${REMNDR_DETAIL} 1 2026910330`);
    expect((await go(db, ["--apply", "--accept-gone=5"], DAY3)).exitCode).toBe(0); // 글이 시킨 수가 다음 회차에 통한다
    const small = await beforeGone(OPTL_DETAIL, 2);
    fakeApi(small.gone);
    expect((await go(small.db, ["--apply", "--accept-gone=1"], DAY2)).exitCode).toBe(1);
    expect(wroteTo(small.db)).toEqual([]);
  });

  it.each([
    ["절반(1,000줄)만 쓰고 멈춤", "half", 100],
    ["새 2줄만 쓰고 저장이 끊김", "two", 100],
    ["새 2줄만 쓰고 저장이 끊김", "two", 1700],
  ])("F1 — %s(%s) 다음 날 %d 공고가 빠지면 안 쓰고 실패로 남긴다", async (_n, how, lost) => {
    /** @type {{ failUpsert?: (t: string, rows: any[]) => boolean }} */ const opts = {};
    const db = fakeDb(opts), all = [...rowsOf(OPTL_DETAIL), ...notices(OPTL_DETAIL, 1797)], two = notices(OPTL_DETAIL, 2, 2027000000);
    fakeApi({ [OPTL_DETAIL]: all });
    expect((await go(db)).exitCode).toBe(0);
    const day2 = how === "two" ? [...two, ...all] : all;
    let n = 0;
    opts.failUpsert = how === "two"
      ? (_t, rows) => !rows.some((r) => r.house_manage_no === "2027000000")
      : (_t, rows) => { if (rows[0].channel === "optl" && ++n === 2) process.emit("SIGTERM"); return false; };
    fakeApi({ [OPTL_DETAIL]: day2 });
    expect((await go(db, ["--apply"], DAY2)).status).toBe(how === "two" ? "failure" : "partial");
    expect(db.tables[NOTICE_TABLE].filter((r) => r.channel === "optl" && r.fetched_at === DAY2.toISOString())).toHaveLength(how === "two" ? 2 : 1000);
    opts.failUpsert = undefined;
    db.writes.length = 0;
    fakeApi({ [OPTL_DETAIL]: day2.slice(0, day2.length - lost) });
    expect(await go(db, ["--apply"], DAY3)).toMatchObject({ exitCode: 1, status: "failure" });
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_SHRINK --accept-gone=${lost} ${OPTL_DETAIL} 새로 사라진 공고 ${lost} > 3 · `));
    expect(wroteTo(db)).not.toContain(`${NOTICE_TABLE}|optl`);
  }, 30_000);

  it("F1-b — 한 창구만 멈춘 회차가 시킨 승인 수(4 + 3 = 7)가 다음 회차에 그대로 통한다", async () => {
    const db = fakeDb(), a = notices(OPTL_DETAIL, 4), b = notices(REMNDR_DETAIL, 3, 2021000000), base = { [REMNDR_DETAIL]: [...rowsOf(REMNDR_DETAIL), ...b] };
    fakeApi({ ...base, [OPTL_DETAIL]: [...rowsOf(OPTL_DETAIL), ...a], [REMNDR_CMPET]: [...rowsOf(REMNDR_CMPET), ...b.flatMap((r) => types(REMNDR_CMPET, 2, { HOUSE_MANAGE_NO: r.HOUSE_MANAGE_NO }))] });
    expect((await go(db)).exitCode).toBe(0);
    db.writes.length = 0;
    fakeApi(base);
    expect((await go(db, ["--apply"], DAY2)).exitCode).toBe(1);
    expect(wroteTo(db)).toEqual([`${CMPET_TABLE}|optl`, `${CMPET_TABLE}|remndr`, `${NOTICE_TABLE}|remndr`]); // 경쟁률 창구는 그날 썼다
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_SHRINK --accept-gone=7 ${OPTL_DETAIL} 새로 사라진 공고 4 > 3 · `));
    expect(await go(db, ["--apply", "--accept-gone=7"], DAY3)).toMatchObject({ exitCode: 0, status: "success" });
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_GONE ${OPTL_DETAIL} 4 ${a.map((r) => r.HOUSE_MANAGE_NO).join(" ")}, RNT_GONE ${REMNDR_CMPET} 3 ${b.map((r) => r.HOUSE_MANAGE_NO).join(" ")}`);
    expect((await go(db, ["--apply"], DAY4)).exitCode).toBe(0);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_GONE_OLD ${OPTL_DETAIL} 4 · RNT_GONE_OLD ${REMNDR_CMPET} 3 · `));
  });

  it("F1-c — 다른 창구가 429 인 날 묻힌 번호가 다음 성공 회차의 경고에 다시 뜨고, 그다음엔 알림으로 내려간다. 기준은 이 수집기의 success 회차에서만 읽는다", async () => {
    const { db, nos, gone } = await beforeGone(OPTL_DETAIL, 3), want = `WARN_STEPS: RNT_GONE ${OPTL_DETAIL} 3 ${nos.join(" ")}`, out = join(dir, "p.json");
    fakeApi({ ...gone, [REMNDR_CMPET]: () => new Response("", { status: 429 }) });
    expect((await go(db, ["--apply"], DAY2)).status).toBe("failure");
    expect(wroteTo(db)).toContain(`${NOTICE_TABLE}|optl`);
    // 섞인 행 — 다른 수집기의 성공 · 시작 시각이 빈 성공(운영 `applyhome-detail` 꼴) · 더 옛 성공
    db.tables.collector_runs.push(
      { id: 9001, collector: "applyhome-detail", status: "success", started_at: DAY2.toISOString() },
      { id: 9002, collector: PHASE, status: "success", started_at: null },
      { id: 9003, collector: PHASE, status: "success", started_at: "2027-01-01T06:59:42.328+00:00" },
    );
    fakeApi(gone);
    await go(db, ["--dry-run", `--out=${out}`], DAY3); // 미리보기도 같은 기준으로 센다
    expect(JSON.parse(readFileSync(out, "utf8")).windows[OPTL_DETAIL]).toMatchObject({ goneNew: 3, goneNewIds: nos, goneOld: 0 });
    for (const [day, text] of /** @type {[Date, string][]} */ ([[DAY3, want], [DAY4, `RNT_GONE_OLD ${OPTL_DETAIL} 3 · `]])) {
      expect((await go(db, ["--apply"], day)).status).toBe("success");
      expect(lastRun(db).started_at).toBe(day.toISOString());
      expect(lastRun(db).error_message.startsWith(text)).toBe(true);
    }
  });

  it("F1-d — 대가: 한 창구가 죽어 있는 동안 멀쩡한 창구의 사라짐이 쌓여(2 + 2) 멈춘다. 죽은 창구가 살아난 회차에 승인하면 풀린다", async () => {
    const { db, gone, full, target } = await beforeGone(OPTL_DETAIL, 4), dead = { [REMNDR_CMPET]: () => new Response("", { status: 429 }) };
    fakeApi({ ...gone, ...dead, [OPTL_DETAIL]: full[OPTL_DETAIL].slice(0, 5) });
    await go(db, ["--apply"], DAY2);
    expect(wroteTo(db)).toContain(target);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_FETCH ${REMNDR_CMPET} HTTP 429 · RNT_GONE ${OPTL_DETAIL} 2 `));
    fakeApi({ ...gone, ...dead });
    for (const [day, argv, wrote] of /** @type {[Date, string[], boolean][]} */ ([[DAY3, [], false], [DAY3, ["--accept-gone=4"], true], [DAY4, [], false]])) { // 승인해도 실패로 끝난 회차는 기준을 못 올린다
      db.writes.length = 0;
      expect((await go(db, ["--apply", ...argv], day)).status).toBe("failure");
      expect(wroteTo(db).includes(target)).toBe(wrote);
    }
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_SHRINK --accept-gone=4 ${OPTL_DETAIL} 새로 사라진 공고 4 > 3 · RNT_FETCH `));
    fakeApi(gone);
    expect((await go(db, ["--apply", "--accept-gone=4"], DAY4)).status).toBe("success");
    expect((await go(db, ["--apply"], DAY5)).status).toBe("success");
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_GONE_OLD ${OPTL_DETAIL} 4 · `));
  });

  it.each([[["--apply"]], [["--dry-run"]]])("F1 — 지난 회차 기록을 못 읽으면 창구를 부르지 않고 실패한다 %j", async (argv) => {
    const db = fakeDb({ failRead: "collector_runs" }), urls = fakeApi();
    expect((await go(db, argv)).exitCode).toBe(1);
    expect(urls).toEqual([]);
    expect(db.writes.filter((w) => w.op === "upsert")).toEqual([]);
    expect(vi.mocked(console.error).mock.calls.flat().join("\n")).toContain("RNT_ERROR collector_runs 조회 실패: canceling statement");
  });

  it("F4 — 사라진 공고가 많고 다른 창구가 먼저 실패해도, 감시 ⑬ 이 자른 글에 승인 수가 통째로 보인다", async () => {
    const { db, gone, full } = await beforeGone(OPTL_CMPET, 150);
    fakeApi({ ...gone, [OPTL_DETAIL]: rowsOf(OPTL_DETAIL), [REMNDR_DETAIL]: () => new Response("", { status: 503 }) });
    expect(full[OPTL_DETAIL]).toHaveLength(153);
    await go(db, ["--apply"], DAY2);
    const [issue] = checkLocalFailures([{ ...lastRun(db), finished_at: DAY2.toISOString() }], { now: DAY2 });
    expect(issue.detail).toContain(`RNT_SHRINK --accept-gone=300 ${OPTL_DETAIL} `);
  });

  it("T13 — 번호 칸 이름이 바뀐 날은 사라짐이 아니라 진짜 까닭이 감시 글의 앞 80자에 보인다. 승인으로 풀리는 다른 창구의 멈춤은 그대로 맨 앞", async () => {
    const db = fakeDb(), optl = notices(OPTL_DETAIL, 200), remndr = [...rowsOf(REMNDR_DETAIL), ...notices(REMNDR_DETAIL, 4, 2021000000)];
    fakeApi({ [OPTL_DETAIL]: optl, [REMNDR_DETAIL]: remndr });
    await go(db);
    const moved = optl.map(({ HOUSE_MANAGE_NO, ...r }) => ({ ...r, HOUSE_MANAGE_NO_NEW: HOUSE_MANAGE_NO }));
    fakeApi({ [OPTL_DETAIL]: moved, [REMNDR_DETAIL]: remndr });
    await go(db, ["--apply"], DAY2);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_REJECT_MANY ${OPTL_DETAIL} 200/200 · RNT_SHRINK --accept-gone=200 ${OPTL_DETAIL} `));
    expect(checkLocalFailures([{ ...lastRun(db), finished_at: DAY2.toISOString() }], { now: DAY2 })[0].detail).toContain(`RNT_REJECT_MANY ${OPTL_DETAIL} 200/200`);
    fakeApi({ [OPTL_DETAIL]: moved });
    await go(db, ["--apply"], DAY3);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_SHRINK --accept-gone=204 ${REMNDR_DETAIL} 새로 사라진 공고 4 > 3 · RNT_REJECT_MANY ${OPTL_DETAIL} 200/200 · RNT_SHRINK --accept-gone=204 ${OPTL_DETAIL} `));
    // 거절이 아니라 빈칸으로 멈춘 창구도 같다
    const blank = await beforeGone(OPTL_DETAIL, 4);
    fakeApi({ ...blank.gone, [OPTL_DETAIL]: rowsOf(OPTL_DETAIL).map((r) => ({ ...r, HOUSE_NM: "" })) });
    await go(blank.db, ["--apply"], DAY2);
    expect(lastRun(blank.db).error_message).toMatch(new RegExp(`^RNT_BLANK_MANY ${OPTL_DETAIL} house_nm 3/3 · RNT_SHRINK --accept-gone=4 ${OPTL_DETAIL} 새로 사라진 공고 4 > 3 · `));
  });

  it("T15 — 성공한 회차가 아직 한 번도 없으면 가장 새 때만으로 가른다(전날 사라진 3 은 이미 · 오늘 3 만 새로)", async () => {
    const db = fakeDb(), going = notices(OPTL_DETAIL, 6), dead = { [REMNDR_CMPET]: () => new Response("", { status: 429 }) };
    fakeApi({ ...dead, [OPTL_DETAIL]: [...rowsOf(OPTL_DETAIL), ...going] });
    expect((await go(db)).status).toBe("failure");
    fakeApi({ ...dead, [OPTL_DETAIL]: [...rowsOf(OPTL_DETAIL), ...going.slice(0, 3)] });
    expect((await go(db, ["--apply"], DAY2)).status).toBe("failure");
    fakeApi();
    expect((await go(db, ["--apply"], DAY3)).status).toBe("success");
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_GONE ${OPTL_DETAIL} 3 2020000000 2020000001 2020000002`);
  });

  /** 창구 op 의 칸 이름을 바꾼다. @param {string} op @param {string[]} cols */
  const renamed = (op, cols) => rowsOf(op).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [cols.includes(k) ? `${k}_NEW` : k, v])));
  const NOTICE_COLS = [["HOUSE_NM", "house_nm"], ["HSSPLY_ADRES", "supply_addr"], ["SUBSCRPT_AREA_CODE_NM", "sido_nm"], ["SUBSCRPT_RCEPT_BGNDE", "receipt_begin_on"], ["SUBSCRPT_RCEPT_ENDDE", "receipt_end_on"]];

  it.each([
    ...[OPTL_DETAIL, REMNDR_DETAIL].flatMap((op) => NOTICE_COLS.map(([raw, col]) => [op, raw, col])),
    [REMNDR_CMPET, "REMNDR_HSHLD_PBLANC_TYCD", "tycd"],
  ])("F2 — %s 의 %s 이름이 바뀐 날은 그 창구만 안 쓰고 실패한다. 표의 값이 그대로다", async (op, raw, col) => {
    const db = fakeDb(), n = rowsOf(op).length;
    fakeApi();
    await go(db);
    const before = structuredClone([db.tables[NOTICE_TABLE], db.tables[CMPET_TABLE]].flat().filter((r) => col in r));
    db.writes.length = 0;
    fakeApi({ [op]: renamed(op, [raw]) });
    expect(await go(db, ["--apply"], DAY2)).toMatchObject({ exitCode: 1, status: "failure" });
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_BLANK_MANY ${op} ${col} ${n}/${n} · RNT_WROTE `));
    expect(wroteTo(db)).toHaveLength(3);
    const after = [db.tables[NOTICE_TABLE], db.tables[CMPET_TABLE]].flat().filter((r) => col in r);
    expect(after.map((r) => r[col])).toEqual(before.map((r) => r[col]));
    expect(before.some((r) => r[col] != null)).toBe(true);
  });

  it("F2 — 여러 칸이 함께 바뀌면 칸마다 남기고, 승인 인자로도 못 넘긴다. 미리보기에도 보인다", async () => {
    const { db, gone, target } = await beforeGone(OPTL_DETAIL, 4), out = join(dir, "p.json");
    fakeApi({ ...gone, [OPTL_DETAIL]: renamed(OPTL_DETAIL, ["HOUSE_NM", "HSSPLY_ADRES"]) });
    await go(db, ["--dry-run", `--out=${out}`], DAY2);
    expect(JSON.parse(readFileSync(out, "utf8")).windows[OPTL_DETAIL]).toMatchObject({ state: "blank_many+shrink", blank: { house_nm: 3, supply_addr: 3 } });
    expect((await go(db, ["--apply", "--accept-gone=4"], DAY2)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_BLANK_MANY ${OPTL_DETAIL} house_nm 3/3 · RNT_BLANK_MANY ${OPTL_DETAIL} supply_addr 3/3 · `));
    expect(wroteTo(db)).not.toContain(target);
  });

  it.each([[50, 0, true, ""], [51, 0, false, "51/1000"], [48, 40, true, ""], [49, 40, false, "49/960"]])("F2 — 1,000줄 가운데 이름이 빈 %d줄(거절 %d줄은 분모에서 뺀다)", async (bad, rejected, ok, mark) => {
    const db = fakeDb();
    fakeApi({ [OPTL_DETAIL]: notices(OPTL_DETAIL, 1000).map((r, i) => (i < bad ? { ...r, HOUSE_NM: " " } : i >= 1000 - rejected ? { ...r, HOUSE_SECD: "12" } : r)) });
    expect((await go(db)).exitCode).toBe(ok ? 0 : 1);
    expect(db.tables[NOTICE_TABLE].filter((r) => r.channel === "optl")).toHaveLength(ok ? 1000 - rejected : 0);
    expect(lastRun(db).error_message.includes(`RNT_BLANK ${OPTL_DETAIL} house_nm ${bad}`)).toBe(ok); // T14 — 문턱까지는 쓰고 알린다
    if (ok) expect(lastRun(db).error_message).not.toContain("RNT_BLANK_MANY");
    else expect(lastRun(db).error_message).toContain(`RNT_BLANK_MANY ${OPTL_DETAIL} house_nm ${mark}`);
  });

  it("T14 — 200공고 가운데 이름이 빈 10줄은 쓰되 아침 브리핑에 칸 이름과 수로 뜬다", async () => {
    const db = fakeDb();
    fakeApi({ [OPTL_DETAIL]: [...rowsOf(OPTL_DETAIL), ...notices(OPTL_DETAIL, 197).map((r, i) => (i < 10 ? { ...r, HOUSE_NM: "" } : r))] });
    expect((await go(db)).status).toBe("success");
    expect(db.tables[NOTICE_TABLE].filter((r) => r.channel === "optl")).toHaveLength(200);
    expect(extractWarnRuns([lastRun(db)])).toEqual([{ collector: PHASE, steps: [`RNT_BLANK ${OPTL_DETAIL} house_nm 10`] }]);
  });

  it("F2 — 넣으려는 줄이 0 이면(전부 거절) 빈칸으로는 안 걸린다", async () => {
    const db = fakeDb();
    fakeApi({ [OPTL_DETAIL]: rowsOf(OPTL_DETAIL).map((r) => ({ ...r, HOUSE_SECD: "12" })) });
    await go(db);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_REJECT_MANY ${OPTL_DETAIL} 3/3 · `));
    expect(lastRun(db).error_message).not.toContain("RNT_BLANK_MANY");
  });

  it("F3 — 주택형마다 줄이 둘씩 온 날은 그 창구만 안 쓰고 실패한다", async () => {
    const db = fakeDb();
    fakeApi();
    await go(db);
    db.writes.length = 0;
    fakeApi({ [OPTL_CMPET]: rowsOf(OPTL_CMPET).flatMap((r) => [{ ...r, RESIDE_SECD: "01" }, { ...r, RESIDE_SECD: "02" }]) });
    expect(await go(db, ["--apply"], DAY2)).toMatchObject({ exitCode: 1, status: "failure" });
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_DUP_KEY_MANY ${OPTL_CMPET} 5/5 · RNT_WROTE `));
    expect(wroteTo(db)).toHaveLength(3);
  });

  it.each([[5, 0, true], [6, 0, false], [5, 5, true]])("F3 — 열쇠 100개 가운데 겹친 %d개(거절된 %d개도 받은 열쇠로 센다)", async (dup, rejected, ok) => {
    const db = fakeDb(), rows = types(OPTL_CMPET, 100).map((r, i) => (i >= 100 - rejected ? { ...r, CMPET_RATE: "-" } : r));
    fakeApi({ [OPTL_CMPET]: [...rows, ...rows.slice(0, dup).map((r) => ({ ...r, REQ_CNT: "5", CMPET_RATE: "(△5)" }))] });
    expect((await go(db)).exitCode).toBe(ok ? 0 : 1);
    expect(db.tables[CMPET_TABLE].filter((r) => r.channel === "optl")).toHaveLength(ok ? 100 - dup - rejected : 0);
    expect(lastRun(db).error_message).toContain(ok ? `RNT_DUP_KEY ${OPTL_CMPET} ${dup}` : `RNT_DUP_KEY_MANY ${OPTL_CMPET} ${dup}/100`);
    expect(lastRun(db).status).toBe(ok ? "success" : "failure");
  });

  it("F5 — 검산 비율의 분모는 받은 줄이 아니라 넣으려는 줄이다(49/960 은 5% 를 넘고 49/1000 은 안 넘는다)", async () => {
    const db = fakeDb();
    fakeApi({ [REMNDR_CMPET]: types(REMNDR_CMPET, 1000).map((r, i) => (i < 49 ? { ...r, REQ_CNT: "-" } : i >= 960 ? { ...r, CMPET_RATE: "-" } : r)) });
    expect((await go(db)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_RATE_ODD_MANY ${REMNDR_CMPET} 49/960 · `));
    expect(db.tables[CMPET_TABLE].filter((c) => c.channel === "remndr")).toEqual([]);
  });

  it("A4 · E1 — 사라진 공고가 많아도 번호는 20개까지만 적고 수는 다 적는다", async () => {
    const { db, nos, gone } = await beforeGone(OPTL_DETAIL, 21), out = join(dir, "p.json");
    fakeApi(gone);
    await go(db, ["--dry-run", `--out=${out}`], DAY2);
    expect(JSON.parse(readFileSync(out, "utf8")).windows[OPTL_DETAIL]).toMatchObject({ goneNew: 21, goneNewIds: nos.slice(0, 20) });
    expect((await go(db, ["--apply", "--accept-gone=21"], DAY2)).exitCode).toBe(0);
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_GONE ${OPTL_DETAIL} 21 ${nos.slice(0, 20).join(" ")}`);
  });

  it("A8 — 승인해도 거절이 많은 창구는 쓰지 않는다", async () => {
    const { db, gone, target } = await beforeGone(OPTL_DETAIL, 4);
    fakeApi({ ...gone, [OPTL_DETAIL]: rowsOf(OPTL_DETAIL).map((r, i) => (i ? r : { ...r, HOUSE_SECD: "12" })) });
    expect((await go(db, ["--apply", "--accept-gone=4"], DAY2)).exitCode).toBe(1);
    expect(wroteTo(db)).not.toContain(target);
  });

  it.each([[50, true], [51, false]])("B1 — 받은 1,000줄 가운데 거절 %d줄", async (bad, ok) => {
    const db = fakeDb(), rows = notices(REMNDR_DETAIL, 1000).map((r, i) => (i < bad ? { ...r, HOUSE_SECD: "12" } : r));
    fakeApi({ [REMNDR_DETAIL]: rows, [REMNDR_CMPET]: [{ ...rowsOf(REMNDR_CMPET)[0], HOUSE_MANAGE_NO: "2020000999" }] });
    expect((await go(db)).exitCode).toBe(ok ? 0 : 1);
    expect(db.tables[NOTICE_TABLE].filter((n) => n.channel === "remndr")).toHaveLength(ok ? 950 : 0);
    expect(db.tables[NOTICE_TABLE].filter((n) => n.channel === "optl")).toHaveLength(3);
    if (ok) expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_REJECT ${REMNDR_DETAIL} HOUSE_SECD 50`);
    else expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_REJECT_MANY ${REMNDR_DETAIL} 51/1000 · RNT_REJECT ${REMNDR_DETAIL} HOUSE_SECD 51 · `));
  });

  it("B2 — 접수 칸 이름만 바뀌어 온 창구는 안 쓴다. 표의 접수 수가 NULL 로 덮이지 않고 나머지 창구는 쓴다", async () => {
    const db = fakeDb();
    fakeApi();
    await go(db);
    const before = structuredClone(db.tables[CMPET_TABLE].filter((c) => c.channel === "optl"));
    db.writes.length = 0;
    fakeApi({ [OPTL_CMPET]: rowsOf(OPTL_CMPET).map(({ REQ_CNT, ...r }) => ({ ...r, REQ_COUNT: REQ_CNT })) });
    expect(await go(db, ["--apply"], DAY2)).toMatchObject({ exitCode: 1, status: "failure" });
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_RATE_ODD_MANY ${OPTL_CMPET} 5/5 · RNT_WROTE `));
    expect(db.tables[CMPET_TABLE].filter((c) => c.channel === "optl")).toEqual(before);
    expect(before.every((c) => c.applicants != null)).toBe(true);
    expect(wroteTo(db)).toEqual([`${CMPET_TABLE}|remndr`, `${NOTICE_TABLE}|optl`, `${NOTICE_TABLE}|remndr`]);
  });

  it.each([[50, true], [51, false]])("B2 — 1,000줄 가운데 검산이 어긋난 %d줄", async (bad, ok) => {
    const db = fakeDb();
    fakeApi({ [REMNDR_CMPET]: types(REMNDR_CMPET, 1000).map((r, i) => (i < bad ? { ...r, REQ_CNT: "-" } : r)) });
    expect((await go(db)).exitCode).toBe(ok ? 0 : 1);
    expect(db.tables[CMPET_TABLE].filter((c) => c.channel === "remndr")).toHaveLength(ok ? 1000 : 0);
    expect(lastRun(db).error_message).toContain(ok ? "WARN_STEPS: RNT_RATE_ODD 50" : `RNT_RATE_ODD_MANY ${REMNDR_CMPET} 51/1000`);
  });

  it("B3 — 공고 창구를 안 쓴 날에도 부모가 이미 표에 있는 경쟁률 줄은 쓰고, 새 공고의 줄은 넣지 않는다", async () => {
    const db = fakeDb();
    fakeApi();
    await go(db);
    db.writes.length = 0;
    const [a] = rowsOf(OPTL_CMPET);
    fakeApi({ [OPTL_DETAIL]: [...rowsOf(OPTL_DETAIL), ...notices(OPTL_DETAIL, 1), { ...ON(), HOUSE_MANAGE_NO: "2020000002", HOUSE_SECD: "12" }], [OPTL_CMPET]: [...rowsOf(OPTL_CMPET), { ...a, HOUSE_MANAGE_NO: "2020000000" }] });
    expect((await go(db, ["--apply"], DAY2)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_REJECT_MANY ${OPTL_DETAIL} 1/5 · .*RNT_ORPHAN_CMPET 1`));
    expect(wroteTo(db)).toEqual([`${CMPET_TABLE}|optl`, `${CMPET_TABLE}|remndr`, `${NOTICE_TABLE}|remndr`]);
    expect(db.tables[CMPET_TABLE].filter((c) => c.channel === "optl").map((c) => c.fetched_at)).toEqual(Array(5).fill(DAY2.toISOString()));
  });

  it("C1 — 네 창구가 모두 429 여도 기다리지도 다시 부르지도 않고 실패를 남긴다", async () => {
    const db = fakeDb(), busy = () => new Response("", { status: 429, headers: { "Retry-After": "120" } });
    const urls = fakeApi({ [REMNDR_DETAIL]: busy, [OPTL_DETAIL]: busy, [REMNDR_CMPET]: busy, [OPTL_CMPET]: busy });
    expect(await go(db)).toMatchObject({ exitCode: 1, calls: 4 });
    expect(urls).toHaveLength(4);
    expect(vi.mocked(setTimeout).mock.calls).toEqual([]);
    expect(db.tables.collector_runs).toEqual([expect.objectContaining({ status: "failure", ok_count: 0, fail_count: 4, error_message: expect.stringMatching(/^(RNT_FETCH \w+ HTTP 429 · ){4}RNT_WROTE /) })]);
  });

  it("C1 · C2 — 한 창구만 429 면 나머지는 쓰고, 5xx 와 연결 오류는 1초 · 4초 쉬며 세 번 부른다", async () => {
    const db = fakeDb();
    fakeApi({ [REMNDR_DETAIL]: () => new Response("", { status: 429, headers: { "Retry-After": "120" } }), [OPTL_CMPET]: () => new Response("", { status: 503 }) });
    expect((await go(db)).calls).toBe(1 + 1 + 1 + 3);
    expect(vi.mocked(setTimeout).mock.calls.map(([, ms]) => ms)).toEqual([1000, 4000]);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_FETCH ${REMNDR_DETAIL} HTTP 429 · RNT_FETCH ${OPTL_CMPET} HTTP 503 · `));
    expect(db.tables[NOTICE_TABLE].map((n) => n.channel)).toEqual(["optl", "optl", "optl"]);
  });

  /** 이미 아는 거절 19줄(2027-01-01 운영 조회 — 공고별 줄 수). */
  const KNOWN19 = () => [["2021920001", 8], ["2020920007", 3], ["2020920004", 2], ["2020920001", 6]].flatMap(([no, n]) => types(REMNDR_CMPET, Number(n), { HOUSE_MANAGE_NO: no, SUPLY_HSHLDCO: 0, REQ_CNT: "0", CMPET_RATE: "-" }));

  it("D2 · B1 — 지금 운영 꼴(4,475줄 가운데 아는 19줄만 거절)은 쓰고 브리핑에 0줄. 둘째 회차도 새 줄 · 바뀐 줄 · 사라진 공고 0", async () => {
    const db = fakeDb(), out = join(dir, "p.json");
    fakeApi({ [REMNDR_CMPET]: [...types(REMNDR_CMPET, 4456), ...KNOWN19()] });
    expect((await go(db)).exitCode).toBe(0);
    expect(lastRun(db).error_message).toBe(`RNT_REJECT_KNOWN ${REMNDR_CMPET} 19 · RNT_WROTE 공고 새 5 · 바뀜 0 · 그대로 0 · 경쟁률 4461`);
    expect(extractWarnRuns([lastRun(db)])).toEqual([]);
    expect(await go(db, ["--apply"], DAY2)).toMatchObject({ exitCode: 0, ok: 0, skip: 5 });
    expect(lastRun(db).error_message).toBe(`RNT_REJECT_KNOWN ${REMNDR_CMPET} 19 · RNT_WROTE 공고 새 0 · 바뀜 0 · 그대로 5 · 경쟁률 4461`);
    await go(db, ["--dry-run", `--out=${out}`], DAY3);
    for (const w of Object.values(JSON.parse(readFileSync(out, "utf8")).windows)) expect(w).toMatchObject({ state: "ok", fresh: 0, changed: 0, goneNew: 0, goneNewIds: [], goneOld: 0 });
  }, 30_000);

  it.each([
    ["그 공고에서 한 줄 더", { HOUSE_MANAGE_NO: "2021920001", CMPET_RATE: "-" }, "CMPET_RATE 1", 19],
    ["다른 공고의 한 줄", { HOUSE_MANAGE_NO: "2026910330", CMPET_RATE: "-" }, "CMPET_RATE 1", 19],
    ["그 공고의 다른 까닭", { HOUSE_MANAGE_NO: "2021920001", SUPLY_HSHLDCO: null }, "SUPLY_HSHLDCO 1", 19],
  ])("D3 — %s 은 새 거절로 알린다", async (_n, over, want, known) => {
    const db = fakeDb();
    fakeApi({ [REMNDR_CMPET]: [...types(REMNDR_CMPET, 1, { HOUSE_TY: "새 줄", ...over }), ...types(REMNDR_CMPET, 400), ...KNOWN19()] });
    expect((await go(db)).exitCode).toBe(0);
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_REJECT ${REMNDR_CMPET} ${want}`);
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain(`RNT_REJECT_KNOWN ${REMNDR_CMPET} ${known}`);
  });

  it("D3 — 다른 창구에 온 같은 번호는 아는 줄이 아니다", async () => {
    const db = fakeDb();
    fakeApi({ [OPTL_CMPET]: [...types(OPTL_CMPET, 400), ...KNOWN19()] });
    await go(db);
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_REJECT ${OPTL_CMPET} CMPET_RATE 19`);
  });

  it("D4 — 아는 줄도 거절 비율에는 센다", async () => {
    const db = fakeDb();
    fakeApi({ [REMNDR_CMPET]: [...types(REMNDR_CMPET, 360), ...KNOWN19()] });
    expect((await go(db)).exitCode).toBe(1);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_REJECT_MANY ${REMNDR_CMPET} 19/379 · RNT_REJECT_KNOWN ${REMNDR_CMPET} 19 · `));
  });

  it("D1 — 성공 회차의 경고에는 쓴 수 · 아는 거절 · 옛 사라짐이 섞이지 않고, 로그에는 남는다", async () => {
    const { db, gone } = await beforeGone(OPTL_DETAIL, 2);
    fakeApi(gone);
    await go(db, ["--apply"], DAY2);
    vi.mocked(console.log).mockClear();
    fakeApi({ ...gone, [REMNDR_CMPET]: [...rowsOf(REMNDR_CMPET), ...types(REMNDR_CMPET, 400), ...KNOWN19()], [OPTL_CMPET]: [...rowsOf(OPTL_CMPET), { ...rowsOf(OPTL_CMPET)[0], HOUSE_MANAGE_NO: "2020999999" }] });
    expect((await go(db, ["--apply"], DAY3)).status).toBe("success");
    expect(extractWarnRuns([lastRun(db)])).toEqual([{ collector: PHASE, steps: ["RNT_ORPHAN_CMPET 1"] }]);
    const logs = vi.mocked(console.log).mock.calls.flat().join("\n");
    for (const m of ["RNT_WROTE 공고 새 0", `RNT_REJECT_KNOWN ${REMNDR_CMPET} 19`, `RNT_GONE_OLD ${OPTL_DETAIL} 2`]) expect(logs).toContain(m);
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
    expect(extractWarnRuns([lastRun(db)])).toEqual([{ collector: PHASE, steps: ["RNT_ORPHAN_CMPET 1"] }]);
  });

  it("거절한 줄이 있으면 까닭과 수가 남고 나머지는 쓴다", async () => {
    const db = fakeDb(), rows = [...rowsOf(REMNDR_DETAIL), ...notices(REMNDR_DETAIL, 20)];
    fakeApi({ [REMNDR_DETAIL]: [...rows, { ...rows[0], HOUSE_MANAGE_NO: "2026910999", HOUSE_SECD: "12" }] });
    expect(await go(db)).toMatchObject({ ok: 25, exitCode: 0 });
    expect(lastRun(db).error_message).toBe("WARN_STEPS: RNT_REJECT getRemndrLttotPblancDetail HOUSE_SECD 1");
  });

  it("모자람을 못 읽은 줄은 안 넣고(이미 맞던 값도 안 덮는다), 검산이 안 맞는 줄은 넣되 수를 알린다", async () => {
    const db = fakeDb(), pad = types(OPTL_CMPET, 20), [r0, ...remndr] = types(REMNDR_CMPET, 20);
    const [a, b, ...rest] = rowsOf(OPTL_CMPET);
    fakeApi({ [OPTL_CMPET]: [a, b, ...rest, ...pad], [REMNDR_CMPET]: [r0, ...remndr] });
    await go(db);
    fakeApi({ [OPTL_CMPET]: [{ ...a, CMPET_RATE: "（△4）" }, { ...b, REQ_CNT: "-" }, ...rest, ...pad], [REMNDR_CMPET]: [{ ...r0, CMPET_RATE: "(△26)" }, ...remndr] });
    expect(await go(db)).toMatchObject({ exitCode: 0, status: "success" });
    expect(lastRun(db).error_message).toBe(`WARN_STEPS: RNT_REJECT ${OPTL_CMPET} CMPET_RATE 1, RNT_RATE_ODD 2`);
    const kept = db.tables[CMPET_TABLE].find((c) => c.house_ty === a.HOUSE_TY.trim() && c.channel === "optl");
    expect(kept).toMatchObject({ shortfall: 4, applicants: 6 });
    expect(extractWarnRuns([lastRun(db)])[0].steps).toContain("RNT_RATE_ODD 2");
  });

  it("검산이 안 맞는 줄은 원문이 그대로여도 매번 세고, 줄어들어 안 쓰는 창구의 것은 세지 않는다", async () => {
    const db = fakeDb(), nos = notices(OPTL_DETAIL, 4), [a, ...rest] = [...rowsOf(OPTL_CMPET), ...types(OPTL_CMPET, 20)], [r0, ...remndr] = types(REMNDR_CMPET, 20);
    const going = nos.map((n) => ({ ...a, HOUSE_MANAGE_NO: n.HOUSE_MANAGE_NO })), detail = { [OPTL_DETAIL]: [...rowsOf(OPTL_DETAIL), ...nos] }, oddRemndr = [{ ...r0, CMPET_RATE: "(△26)" }, ...remndr];
    fakeApi({ ...detail, [OPTL_CMPET]: [{ ...a, REQ_CNT: "-" }, ...rest, ...going], [REMNDR_CMPET]: oddRemndr });
    for (let i = 0; i < 2; i++) {
      await go(db);
      expect(extractWarnRuns([lastRun(db)])[0].steps).toContain("RNT_RATE_ODD 2");
    }
    fakeApi({ ...detail, [OPTL_CMPET]: [{ ...a, REQ_CNT: "-" }, ...rest], [REMNDR_CMPET]: oddRemndr });
    await go(db);
    expect(lastRun(db).error_message).toMatch(new RegExp(`^RNT_SHRINK --accept-gone=4 ${OPTL_CMPET} 새로 사라진 공고 4 > 3 · .*RNT_RATE_ODD 1 · `));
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
    expect(lastRun(db).error_message).toContain(ok ? `WARN_STEPS: RNT_DUP_ROW ${OPTL_DETAIL} ${dup}` : `RNT_FETCH ${OPTL_DETAIL} 쪽이 겹쳐 모자람 — 겹친 줄을 뺀 20건 / 전체 26건`);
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
    expect(j.windows[OPTL_DETAIL]).toEqual({ state: "ok", received: 3, inTable: 0, fresh: 3, changed: 0, same: 0, goneNew: 0, goneNewIds: [], goneOld: 0, reject: {}, rejectKnown: 0, rejectIds: [], dupRow: 0, dupKey: 0, blank: {} });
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

  it("E1 — 안 쓰는 까닭과 사라진 공고 번호 · 아는 거절 수가 미리보기 파일에 보인다", async () => {
    const db = fakeDb(), out = join(dir, "p.json"), going = notices(OPTL_DETAIL, 4);
    fakeApi({ [OPTL_DETAIL]: [...rowsOf(OPTL_DETAIL), ...going] });
    await go(db);
    db.writes.length = 0;
    const known = types(REMNDR_CMPET, 3, { HOUSE_MANAGE_NO: "2020920007", CMPET_RATE: "-" });
    fakeApi({ [REMNDR_CMPET]: [...rowsOf(REMNDR_CMPET), ...known], [OPTL_CMPET]: rowsOf(OPTL_CMPET).map((r) => ({ ...r, REQ_CNT: null })), [REMNDR_DETAIL]: rowsOf(REMNDR_DETAIL).slice(1) });
    expect((await go(db, ["--dry-run", `--out=${out}`], DAY2)).exitCode).toBe(1);
    expect(db.writes).toEqual([]);
    const { windows } = JSON.parse(readFileSync(out, "utf8"));
    expect(windows[OPTL_DETAIL]).toMatchObject({ state: "shrink", goneNew: 4, goneNewIds: going.map((r) => r.HOUSE_MANAGE_NO), goneOld: 0 });
    expect(windows[REMNDR_DETAIL]).toMatchObject({ state: "ok", goneNew: 1, goneNewIds: ["2026910330"] });
    expect(windows[REMNDR_CMPET]).toMatchObject({ state: "reject_many", reject: { CMPET_RATE: 3 }, rejectKnown: 3 });
    expect(windows[OPTL_CMPET]).toMatchObject({ state: "rate_odd_many", rateOdd: 5 });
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

  it("중간에 멈춘 회차는 살펴볼 것이 있어도 쓴 수를 함께 남긴다(경고 단계로는 성공 회차만 뜬다)", async () => {
    let n = 0;
    const db = fakeDb({ failUpsert: () => { if (++n === 1) process.emit("SIGTERM"); return false; } }), rows = notices(OPTL_DETAIL, 20);
    fakeApi({ [OPTL_DETAIL]: [...rows, rows[0]] });
    expect((await go(db)).status).toBe("partial");
    expect(lastRun(db).error_message).toBe(`RNT_DUP_ROW ${OPTL_DETAIL} 1 · RNT_WROTE 공고 새 2 · 바뀜 0 · 그대로 0 · 경쟁률 0`);
  });
});
