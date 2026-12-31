// @ts-check
import { describe, it, expect } from "vitest";
import { breaker, buildBackup, buildPlanRow, buildTitleRows, classifyApproved, decisionsRev, lotOrder, reviewRows, sameFour, samePlanRow, selectTargets, summarize, targetState } from "./_bldrgst-plan.mjs";
import { lotOf } from "./_bldrgst-match.mjs";

/** KST 2026-12-31 12:00 */
const NOW = new Date("2026-12-31T03:00:00Z");
/** @param {Record<string, any>} [over] @returns {any} */
const apt = (over = {}) => ({ id: "ah-1", name: "가", region: "경기", gu: "의정부시", address: null, bjd_code: "4115010100", lot_main: "127", lot_sub: "4", completion: "202612", units: 82, unit_source: null, naver_presale_no: null, complex_key: null,
  use_approved_on: null, use_approved_src: null, use_approved_checked_at: null, use_approved_basis: null, ...over });
/** N일 전에 그 판정을 받은 행. @param {string} verdict @param {number} days @param {string} completion */
const seen = (verdict, days, completion) => apt({ completion, use_approved_checked_at: new Date(NOW.getTime() - days * 86400000).toISOString(), use_approved_basis: { verdict, decisions_rev: null } });
/** @param {string} verdict @param {Record<string, any>} [over] @returns {any} */
const judgement = (verdict, over = {}) => ({ verdict, use_approved_on: null, why: null, bld_nm: "가", name_sim: 1, units_sum: 82, dong_count: 1, our_units: 82, date_min: null, date_max: null, date_kinds: 0, decided: false, ...over });
const LOT = /** @type {any} */ (lotOf("apartments", "4115010100", "127", "4"));
const result = { lot: LOT, batchId: "20261231-120000", fetchedAt: NOW.toISOString(), rows: [{ bldNm: "가", hhldCnt: 40, useAprDay: "20250529", mgmBldrgstPk: "1" }, { bldNm: "가", hhldCnt: 42, useAprDay: "20250529", mgmBldrgstPk: "2" }] };
const META = { tried: [], checkedAt: NOW.toISOString(), rev: null };
/** @param {any} a @param {any} j */
const planOf = (a, j) => buildPlanRow(a, { result, judgement: j }, META);

describe("대상", () => {
  it.each([["202706", "due"], ["202707", "far"], ["202612", "due"], ["202001", "due"], [null, "bad_completion"], ["", "bad_completion"], ["미정", "bad_completion"], ["202613", "bad_completion"]])("입주 예정 %s → %s", (completion, want) => {
    expect(targetState(apt({ completion }), NOW)).toBe(want);
  });
  it("이미 확인된 행은 안 본다", () => {
    expect(targetState(apt({ use_approved_on: "2025-05-29" }), NOW)).toBe("confirmed");
  });
  it("달은 한국 시각으로 센다 — UTC 12/31 15:00 은 한국 1월", () => {
    expect(targetState(apt({ completion: "202707" }), new Date("2026-12-31T14:59:59Z"))).toBe("far");
    expect(targetState(apt({ completion: "202707" }), new Date("2026-12-31T15:00:00Z"))).toBe("due");
  });
});

describe("다시 볼 간격", () => {
  it.each(["no_rows", "no_apt_rows"])("%s — 한 달 앞 ~ 지난 12개월은 회차마다, 그 밖은 30일", (v) => {
    for (const c of ["202701", "202612", "202512"]) expect(targetState(seen(v, 0, c), NOW)).toBe("due");
    for (const c of ["202702", "202511"]) {
      expect(targetState(seen(v, 29, c), NOW)).toBe("wait");
      expect(targetState(seen(v, 30, c), NOW)).toBe("due");
    }
  });
  it.each(["other_building", "needs_review", "dates_split"])("%s — 180일", (v) => {
    expect(targetState(seen(v, 179, "202612"), NOW)).toBe("wait");
    expect(targetState(seen(v, 180, "202612"), NOW)).toBe("due");
  });
  it("사람 판정이 바뀌면 바로, 그대로면 기다린다", () => {
    const d = [/** @type {any} */ ({ apartment_id: "ah-1", q_key: LOT.key, status: "active" })];
    expect(targetState(seen("needs_review", 1, "202612"), NOW, decisionsRev(d))).toBe("due");
    const a = seen("needs_review", 1, "202612");
    a.use_approved_basis.decisions_rev = decisionsRev(d);
    expect(targetState(a, NOW, decisionsRev(d))).toBe("wait");
    expect(targetState(a, NOW, null)).toBe("due"); // 판정을 거둔 날도
    expect(decisionsRev([])).toBeNull();
  });
  it("날수는 한국 날짜로 센다", () => {
    const now = new Date("2026-12-30T15:30:00Z"); // KST 12-31 00:30
    const at = (/** @type {string} */ t) => ({ ...seen("no_rows", 0, "202702"), use_approved_checked_at: t });
    expect(targetState(at("2026-12-01T14:59:00Z"), now)).toBe("due"); // KST 12-01 → 30일
    expect(targetState(at("2026-12-01T15:01:00Z"), now)).toBe("wait"); // KST 12-02 → 29일
  });
  it("근거에 판정이 없거나 모르는 값이면 다시 본다", () => {
    expect(targetState(seen("이상한 값", 1, "202612"), NOW)).toBe("due");
  });
});

describe("차례", () => {
  it("본 적 없는 행 → 오래전에 본 행 → 같으면 id", () => {
    const a = [{ ...seen("needs_review", 200, "202612"), id: "ah-9" }, { ...seen("needs_review", 300, "202612"), id: "ah-8" }, apt({ id: "ah-7" }), apt({ id: "ah-2" }), apt({ id: "ah-3", completion: "209901" })];
    const r = selectTargets(a, NOW, new Map());
    expect(r.targets.map((x) => x.id)).toEqual(["ah-2", "ah-7", "ah-8", "ah-9"]);
    expect(r.counts).toEqual({ due: 4, wait: 0, confirmed: 0, far: 1, bad_completion: 0 });
  });
  it("지번 — 우리 지번 → 실거래 → 명단, 같은 지번은 앞선 출처로 한 번", () => {
    const deal = /** @type {any} */ (lotOf("trade_deals", "4115010100", "200", "0")), gov = /** @type {any} */ (lotOf("govlist", "4115010100", "300", "0")), dup = /** @type {any} */ (lotOf("trade_deals", "4115010100", "127", "4"));
    expect(lotOrder(apt(), { govlist: [gov], deals: [dup, deal] }).map((l) => `${l.src}:${l.bun}`)).toEqual(["apartments:0127", "trade_deals:0200", "govlist:0300"]);
    expect(lotOrder(apt({ lot_main: null }), { deals: [deal] }).map((l) => l.src)).toEqual(["trade_deals"]);
    expect(lotOrder(apt({ lot_main: null }))).toEqual([]);
  });
  it("지번 — 사람이 정한 지번이 맨 앞(rejected 는 앞세우지 않는다)", () => {
    const deal = /** @type {any} */ (lotOf("trade_deals", "4115010100", "200", "0"));
    const d = (/** @type {string} */ status, /** @type {string} */ q_key) => /** @type {any} */ ({ status, q_key });
    expect(lotOrder(apt(), { deals: [deal], decisions: [d("active", deal.key)] }).map((l) => `${l.src}:${l.bun}`)).toEqual(["trade_deals:0200", "apartments:0127"]);
    expect(lotOrder(apt(), { decisions: [d("active", "41150|10100|0|0999|0000")] }).map((l) => `${l.src}:${l.bun}`)).toEqual(["apartments:0999", "apartments:0127"]);
    expect(lotOrder(apt(), { deals: [deal], decisions: [d("rejected", deal.key)] })[0].bun).toBe("0127");
  });
});

describe("쓸 값", () => {
  it("ok → 날짜 + 출처", () => {
    const r = planOf(apt(), judgement("ok", { use_approved_on: "2025-05-29" }));
    expect(r.action).toBe("write_date");
    expect(r.after).toMatchObject({ on: "2025-05-29", src: "bldrgst", checked_at: NOW.toISOString() });
    expect(r.after.basis).toMatchObject({ verdict: "ok", bld_nm: "가", units_sum: 82, lot_src: "apartments", q_key: LOT.key, batch_id: "20261231-120000", decisions_rev: null });
  });
  it("dates_split → 출처만", () => {
    expect(planOf(apt(), judgement("dates_split"))).toMatchObject({ action: "write_split", after: { on: null, src: "bldrgst" } });
  });
  it.each(["no_rows", "no_apt_rows", "other_building", "needs_review"])("%s → 본 때와 근거만", (v) => {
    expect(planOf(apt(), judgement(v))).toMatchObject({ action: "write_checked", after: { on: null, src: null, basis: { verdict: v } } });
  });
  it("전에 확인됨(날짜 갈림)이던 행이 떨어지면 출처를 비우고 따로 센다", () => {
    const r = planOf(apt({ use_approved_src: "bldrgst" }), judgement("needs_review"));
    expect(r).toMatchObject({ action: "write_unconfirm", before: { src: "bldrgst" }, after: { src: null } });
    expect(breaker(summarize([r]))).toMatchObject({ tripped: true });
    expect(reviewRows([planOf(apt({ use_approved_src: "bldrgst" }), judgement("no_rows"))])).toHaveLength(1);
  });
  it("물을 지번이 없으면 no_rows + 까닭", () => {
    expect(buildPlanRow(apt(), null, META)).toMatchObject({ verdict: "no_rows", why: expect.stringContaining("물을 지번이 없음"), after: { basis: { q_key: null, batch_id: null } } });
  });
  it("원문 표 행 — 줄 번호 1부터 · batch 행 수 · 원문 그대로", () => {
    const rows = buildTitleRows(result, "ah-1");
    expect(rows.map((r) => [r.row_no, r.batch_rows, r.hhld_cnt])).toEqual([[1, 2, 40], [2, 2, 42]]);
    expect(rows[0]).toMatchObject({ q_key: LOT.key, q_sigungu_cd: "41150", q_bjdong_cd: "10100", q_plat_gb_cd: "0", q_bun: "0127", q_ji: "0004", q_lot_src: "apartments", apartment_id: "ah-1", use_apr_day: "2025-05-29" });
    expect(rows[1].raw).toBe(result.rows[1]);
  });
});

describe("차단기 · 사람이 볼 것", () => {
  it("새로 확인되는 행이 기준을 넘을 때만", () => {
    const ok = planOf(apt(), judgement("ok", { use_approved_on: "2025-05-29" })), split = planOf(apt(), judgement("dates_split"));
    const n = (/** @type {number} */ k) => breaker(summarize([split, ...Array.from({ length: k - 1 }, () => ok)])).tripped;
    expect([n(100), n(101)]).toEqual([false, true]);
  });
  it("사람이 볼 것 = 남의 건물·사람이 볼 것·날짜 갈림", () => {
    const all = ["ok", "no_rows", "no_apt_rows", "other_building", "needs_review", "dates_split"].map((v) => planOf(apt(), judgement(v, v === "ok" ? { use_approved_on: "2025-05-29" } : {})));
    expect(reviewRows(all).map((r) => r.verdict)).toEqual(["other_building", "needs_review", "dates_split"]);
    expect(summarize(all)).toMatchObject({ rows: 6, byVerdict: { ok: 1, no_rows: 1 }, byAction: { write_date: 1, write_split: 1, write_checked: 4, write_unconfirm: 0 }, confirmedByLotSrc: { apartments: 2 } });
  });
});

describe("승인 대조 · 되돌리기", () => {
  const row = planOf(apt(), judgement("ok", { use_approved_on: "2025-05-29" }));
  const dbAfter = apt({ use_approved_on: "2025-05-29", use_approved_src: "bldrgst", use_approved_checked_at: "2026-12-31T03:00:00+00:00", use_approved_basis: Object.fromEntries(Object.entries(row.after.basis).reverse()) });
  it("이전 값 그대로 = 남음 · 이미 새 값 = 끝남(DB 의 시각 꼴·열쇠 차례가 달라도) · 그 밖 = 건너뜀", () => {
    const cur = (/** @type {any} */ a) => classifyApproved([row], new Map(a ? [["ah-1", a]] : []));
    expect(cur(apt())).toMatchObject({ todo: [row], done: [], other: [] });
    expect(cur(dbAfter)).toMatchObject({ todo: [], done: ["ah-1"], other: [] });
    expect(cur(apt({ use_approved_checked_at: "2026-12-30T00:00:00Z" }))).toMatchObject({ todo: [], other: ["ah-1"] });
    expect(cur(null)).toMatchObject({ other: ["ah-1"] });
  });
  it("다시 세운 줄 — 날짜·근거가 하나라도 다르면 승인한 줄이 아니다", () => {
    expect(samePlanRow(planOf(apt(), judgement("ok", { use_approved_on: "2025-05-29" })), row)).toBe(true);
    expect(samePlanRow(planOf(apt(), judgement("ok", { use_approved_on: "2025-05-30" })), row)).toBe(false);
    expect(samePlanRow(planOf(apt(), judgement("ok", { use_approved_on: "2025-05-29", units_sum: 83 })), row)).toBe(false);
    expect(sameFour(row.before, { ...row.before, src: "bldrgst" })).toBe(false);
  });
  it("역계획 = 앞뒤를 바꾼 줄", () => {
    const b = buildBackup([row], NOW.toISOString());
    expect(b.before.rows[0]).toMatchObject({ id: "ah-1", on: null, src: null });
    expect(b.restore).toMatchObject({ kind: "bldrgst-restore", rows: [{ id: "ah-1", before: row.after, after: row.before }] });
  });
});
