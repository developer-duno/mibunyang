// @ts-check
/**
 * 건축물대장 맞춰 보기 게이트 — 창구 실제 응답 9곳과 표본 60곳(2026-12-31)으로 본다. 재료 = `_bldrgst.fixture.json`.
 * 기대값(줄 수·세대 합·날짜)은 원문을 따로 센 값이다.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { NAME_MIN_SIM, VERDICTS, buildEmdCodes, decisionFor, extractTitle, govlistLot, isApproved, isAptTitle, judgeTitles, lotFromKey, lotOf, nameSimilarity, parseAprDay, parseBldDecisions, parseLotAddress, pickAttempt, unitsMatch } from "./_bldrgst-match.mjs";
import { pickBundleUnits } from "./_same-complex.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FX = JSON.parse(readFileSync(resolve(HERE, "_bldrgst.fixture.json"), "utf8"));
/** 그 지번의 응답 줄 전부. @param {string} key @returns {Record<string, any>[]} */
const rowsOf = (key) => FX.responses[key].flatMap((/** @type {any} */ p) => p.response.body.items.item);
const UIJEONGBU = "41150|10100|0|0127|0004", EUNMA = "11680|10600|0|0316|0000", SSANGYONG = "41550|25026|0|0898|0000", GAEBONG = "11530|10700|0|0481|0000",
  MAPO = "11440|10700|0|0451|0000", DONGMYEON = "48330|31025|0|0224|0002", HOUSE = "12300|10900|0|0294|0000", EMPTY = "28177|10200|0|0672|0000", LUCENTIA = "50130|32021|0|2957|0000";
const T = "2026-12-31";
/** 의정부역 실제 줄에서 몇 칸만 바꾼 줄. @param {Record<string, any>} over */
const row = (over = {}) => ({ ...rowsOf(UIJEONGBU)[0], ...over });
const uj = { name: "의정부역 파밀리에Ⅰ", units: 82, todayKst: T };

describe("원문 읽기", () => {
  it("응답 한 줄은 78칸이고, 뽑은 칸이 원문과 같다(번호는 22자리 글자 그대로)", () => {
    const r = rowsOf(UIJEONGBU)[0];
    expect(Object.keys(r)).toHaveLength(78);
    expect(extractTitle(r)).toEqual({
      mgm_bldrgst_pk: "1000000000000005742340", bld_nm: "의정부역 진흥 마제스타워", dong_nm: "의정부역 진흥 마제스타워", main_atch_gb: "주건축물", regstr_kind: "표제부", main_purps: "공동주택",
      etc_purps: "공동주택(아파트),근린생활시설", hhld_cnt: 82, use_apr_day: "2025-05-29", plat_plc: "경기도 의정부시 의정부동 127-4번지", new_plat_plc: "경기도 의정부시 태평로 17 (의정부동)",
    });
  });
  it("공백 한 칸은 빈칸이다", () => {
    expect(extractTitle(rowsOf(HOUSE)[0])).toMatchObject({ bld_nm: null, use_apr_day: null });
  });
  it.each([["20250529", "2025-05-29"], ["20240229", "2024-02-29"], ["20230229", null], ["20251301", null], ["20250500", null], ["1960", null], [" ", null], ["", null], [null, null], ["202505290", null]])("사용승인일 %s → %s", (v, want) => {
    expect(parseAprDay(v)).toBe(want);
  });
});

describe("게이트 ① — 아파트 동만 고른다", () => {
  it.each([[UIJEONGBU, 1], [EUNMA, 28], [SSANGYONG, 14], [GAEBONG, 31], [MAPO, 0], [DONGMYEON, 0], [HOUSE, 0], [LUCENTIA, 2]])("%s → %i동", (key, n) => {
    expect(rowsOf(key).map(extractTitle).filter(isAptTitle)).toHaveLength(n);
  });
  it("부속건축물 · 세대 0 · 연립·다세대·기숙사는 뺀다", () => {
    expect(isAptTitle(extractTitle(row()))).toBe(true);
    expect(isAptTitle(extractTitle(row({ mainAtchGbCdNm: "부속건축물" })))).toBe(false);
    expect(isAptTitle(extractTitle(row({ hhldCnt: 0 })))).toBe(false);
    expect(isAptTitle(extractTitle(row({ hhldCnt: 1 })))).toBe(true);
    for (const etcPurps of ["공동주택(연립주택)", "다세대주택", "다가구용", "기숙사"]) expect(isAptTitle(extractTitle(row({ etcPurps })))).toBe(false);
  });
});

describe("판정 여섯", () => {
  it("ok — 이름·세대 수·날짜가 다 맞는다", () => {
    expect(judgeTitles(rowsOf(UIJEONGBU), uj)).toMatchObject({ verdict: "ok", use_approved_on: "2025-05-29", bld_nm: "의정부역 진흥 마제스타워", units_sum: 82, dong_count: 1, our_units: 82, date_kinds: 1, decided: false });
  });
  it("ok — 부속건축물의 다른 날짜(게스트룸 2025-05-20)는 섞지 않는다", () => {
    expect(judgeTitles(rowsOf(SSANGYONG), { name: "쌍용 더 플래티넘 프리미어", units: 1696, todayKst: T })).toMatchObject({ verdict: "ok", use_approved_on: "2023-12-29", units_sum: 1696, dong_count: 14 });
  });
  it("dates_split — 동마다 날짜가 다르면 날짜를 비운다(확인됨으로는 친다)", () => {
    const j = judgeTitles(rowsOf(EUNMA), { name: "은마아파트", units: 4424, todayKst: T });
    expect(j).toMatchObject({ verdict: "dates_split", use_approved_on: null, date_min: "1979-08-30", date_max: "1980-05-26", date_kinds: 2, dong_count: 28 });
    expect(isApproved(j.verdict)).toBe(true);
  });
  it("no_rows — 0줄 · no_apt_rows — 업무시설·사무소·단독주택뿐", () => {
    expect(judgeTitles(rowsOf(EMPTY), uj).verdict).toBe("no_rows");
    for (const [key, name] of [[MAPO, "마포뉴매드"], [DONGMYEON, "사송 더샵 데시앙 2차"], [HOUSE, "운암자이"]]) expect(judgeTitles(rowsOf(key), { ...uj, name })).toMatchObject({ verdict: "no_apt_rows", use_approved_on: null });
  });
  it("other_building — 이름이 다르면 세대 수가 같아도 안 쓴다", () => {
    expect(judgeTitles(rowsOf(GAEBONG), { name: "개봉 루브루", units: 2414, todayKst: T })).toMatchObject({ verdict: "other_building", use_approved_on: null, bld_nm: "현대아파트", date_min: "2001-08-22" });
  });
  it("needs_review — 세대 수가 다르거나 우리 세대 수가 비었다", () => {
    expect(judgeTitles(rowsOf(UIJEONGBU), { ...uj, units: 90 })).toMatchObject({ verdict: "needs_review", use_approved_on: null, why: "세대 수가 다름" });
    expect(judgeTitles(rowsOf(UIJEONGBU), { ...uj, units: null })).toMatchObject({ verdict: "needs_review", why: "우리 세대 수 빈칸" });
  });
  it("날짜 게이트 — 오늘까지는 맞고 내일이면 아니다", () => {
    const lu = { name: "루첸시아표선IB에듀", units: 50 };
    expect(judgeTitles(rowsOf(LUCENTIA), { ...lu, todayKst: "2026-02-06" })).toMatchObject({ verdict: "ok", use_approved_on: "2026-02-06" });
    expect(judgeTitles(rowsOf(LUCENTIA), { ...lu, todayKst: "2026-02-05" })).toMatchObject({ verdict: "needs_review", use_approved_on: null });
  });
  it.each([" ", "1960", "20270101"])("날짜 게이트 — 한 동이라도 「%s」면 확인된 것이 아니다", (useAprDay) => {
    expect(judgeTitles([row({ hhldCnt: 41 }), row({ hhldCnt: 41, useAprDay })], uj)).toMatchObject({ verdict: "needs_review", use_approved_on: null });
  });
});

describe("게이트 ② — 이름 문턱(표본 60곳)", () => {
  /** @type {any[]} */ const S = FX.sample.filter((/** @type {any} */ x) => x.apt_rows > 0);
  const sim = (/** @type {any} */ x) => Math.max(...x.bld_names.map((/** @type {string} */ n) => nameSimilarity(x.name, n)));
  // apt_rows 는 조사 때 셈(주건축물·공동주택·세대 있음)이라 연립주택뿐인 판교TH212 도 든다 — 이름은 맞지만 게이트 ① 에서 no_apt_rows 가 된다
  it("조사 때 「잡힘」이던 41곳은 전부 문턱 이상, 「다른 건물」 3곳은 전부 문턱 미만", () => {
    const hit = S.filter((x) => x.label === "잡힘"), other = S.filter((x) => x.label === "다른 건물");
    expect([hit.length, other.length]).toEqual([41, 3]);
    expect(hit.filter((x) => sim(x) < NAME_MIN_SIM).map((x) => x.name)).toEqual([]);
    expect(other.filter((x) => sim(x) >= NAME_MIN_SIM).map((x) => x.name)).toEqual([]);
  });
  it("문턱 바로 위(의정부역 0.400)는 통과, 바로 아래(평택 동문 0.333)는 막힌다 — 세대 수가 맞아도", () => {
    expect(judgeTitles([row()], uj)).toMatchObject({ name_sim: 0.4, verdict: "ok" });
    expect(judgeTitles([row({ bldNm: "평택지제역동문디이스트2단지" })], { ...uj, name: "평택 동문 굿모닝힐 맘시티 2차" })).toMatchObject({ name_sim: 0.333, verdict: "other_building" });
  });
  it("차수·블록이 어긋나면 0, 괄호 속 이름도 본다", () => {
    expect(nameSimilarity("힐스테이트 1차", "힐스테이트 2차")).toBe(0);
    expect(nameSimilarity("양주옥정 디에트르(A7BL)", "양주옥정 디에트르(A6BL)")).toBe(0);
    expect(nameSimilarity("고양지축 신혼희망타운(새나루마을 11단지)", "새나루마을 11단지")).toBe(1);
    expect(nameSimilarity("의정부역 파밀리에", null)).toBe(0);
  });
});

describe("게이트 ③ — 세대 수 허용 차이", () => {
  it.each([[20, 21, true], [20, 19, true], [20, 22, false], [50, 51, true], [50, 49, true], [50, 52, false], [50, 48, false], [100, 102, true], [100, 103, false], [1000, 1020, true], [1000, 1021, false], [1000, 979, false]])("우리 %i · 대장 %i → %s", (a, b, want) => {
    expect(unitsMatch(a, b)).toBe(want);
  });
  it("표본 「잡힘」 41곳 가운데 12곳은 우리 세대 수와 안 맞아 사람이 본다(명단)", () => {
    const S = FX.sample.filter((/** @type {any} */ x) => x.apt_rows > 0 && x.label === "잡힘");
    const ours = (/** @type {any} */ x) => pickBundleUnits(x.members)?.units ?? null;
    const off = S.filter((/** @type {any} */ x) => { const u = ours(x); return u == null || !unitsMatch(u, x.units_sum); });
    expect(S).toHaveLength(41);
    expect(off.filter((/** @type {any} */ x) => ours(x) == null)).toHaveLength(2); // 새나루마을 9·11단지 — 우리 세대 수 빈칸
    expect(off.filter((/** @type {any} */ x) => ours(x) != null).map((/** @type {any} */ x) => `${ours(x)}/${x.units_sum}`).sort()).toEqual(
      ["1057/998", "1130/72", "12/266", "1556/1175", "185/75", "218/607", "37/66", "689/1368", "895/447", "895/448"]);
  });
});

describe("지번", () => {
  it("코드 10자리 + 4자리 0채움", () => {
    expect(lotOf("apartments", "4115010100", 127, "4")).toEqual({ sigunguCd: "41150", bjdongCd: "10100", platGbCd: "0", bun: "0127", ji: "0004", key: UIJEONGBU, src: "apartments" });
    expect(lotOf("trade_deals", "4115010100", "0127", null)?.ji).toBe("0000");
  });
  it.each([["", "127", "0"], ["41150", "127", "0"], ["4115010100", null, "0"], ["4115010100", "0", "0"], ["4115010100", "산12", "0"], ["4115010100", "B1", "0"], ["4115010100", "12345", "0"], ["4115010100", "12", "A"]])("(%s, %s, %s) → 물을 지번 없음", (b, m, s) => {
    expect(lotOf("apartments", b, m, s)).toBeNull();
  });
  it("열쇠 글자 ↔ 지번", () => {
    expect(lotFromKey(UIJEONGBU, "apartments")?.key).toBe(UIJEONGBU);
    expect(lotFromKey("41150|10100|1|0127|0004", "apartments")).toBeNull();
    expect(lotFromKey("41150|10100|0|127|4", "apartments")).toBeNull();
  });
  it("명단 주소 → 우리 행들의 주소와 코드로 법정동 코드를 찾는다", () => {
    expect(parseLotAddress("대구 달서구 두류동 638-19")).toEqual({ emd: "두류동", main: "638", sub: "19" });
    for (const a of ["본리동 산12", "평택시 태평로 17", "고덕 A-3블록", "", null]) expect(parseLotAddress(a)).toBeNull();
    const apts = [
      { region: "대구", gu: "달서구", address: "대구 달서구 두류동 1", bjd_code: "2729010100" }, { region: "대구", gu: "달서구", address: "대구 달서구 두류동 2", bjd_code: "2729010100" },
      { region: "대구", gu: "달서구", address: "대구 달서구 본리동 1", bjd_code: "2729010200" }, { region: "대구", gu: "달서구", address: "대구 달서구 본리동 2", bjd_code: "2729019999" },
    ];
    const codes = buildEmdCodes(apts);
    expect(govlistLot(apts[0], "두류동 638-19", codes)).toMatchObject({ key: "27290|10100|0|0638|0019", src: "govlist" });
    expect(govlistLot(apts[0], "본리동 5", codes)).toBeNull(); // 한 이름에 코드가 둘
    expect(govlistLot({ region: "대구", gu: "서구" }, "두류동 638-19", codes)).toBeNull(); // 다른 구의 같은 이름은 안 빌린다
  });
});

describe("여러 지번의 결과 고르기", () => {
  it("확인된 것 → 날짜 갈림 → 사람이 볼 것 → 남의 건물 → 아파트 없음 → 줄 없음", () => {
    const order = ["ok", "dates_split", "needs_review", "other_building", "no_apt_rows", "no_rows"];
    const mk = (/** @type {string} */ verdict) => ({ judgement: /** @type {any} */ ({ verdict }) });
    for (let i = 0; i < order.length; i++) expect(pickAttempt(order.slice(i).reverse().map(mk))?.judgement.verdict).toBe(order[i]);
    expect(pickAttempt([])).toBeNull();
  });
});

describe("사람 판정 파일", () => {
  const base = { apartment_id: "ah-1", q_key: UIJEONGBU, mgm_bldrgst_pk: null, status: "active", names: ["가"], why: "이름이 바뀜", decided_at: "2026-12-31" };
  const parse = (/** @type {any[]} */ ...d) => parseBldDecisions({ decisions: d });
  it("레포에 든 파일이 읽힌다", () => {
    expect(Array.isArray(parseBldDecisions(JSON.parse(readFileSync(resolve(HERE, "../../docs/audits/bldrgst-match-decisions.json"), "utf8"))))).toBe(true);
  });
  it.each(/** @type {Array<[string, any, RegExp]>} */ ([
    ["id 꼴", { apartment_id: "x-1" }, /apartment_id/], ["열쇠·번호 둘 다 없음", { q_key: null }, /있어야/], ["열쇠 꼴", { q_key: "41150-10100" }, /q_key 꼴/], ["번호를 숫자로", { mgm_bldrgst_pk: 1000000000000005742340 }, /따옴표/], ["짧은 번호도 숫자로", { mgm_bldrgst_pk: 11530100188 }, /따옴표/],
    ["모르는 status", { status: "maybe" }, /status/], ["까닭 없음", { why: " " }, /why/], ["날짜 꼴", { decided_at: "2026-13-01" }, /decided_at/], ["이름이 배열 아님", { names: "가" }, /names/],
  ]))("틀린 줄은 던진다 — %s", (_n, over, re) => { expect(() => parse({ ...base, ...over })).toThrow(re); });
  it("배열이 없거나 · 같은 판정이 두 번 · active 가 둘이면 던진다", () => {
    expect(() => parseBldDecisions({})).toThrow(/decisions 배열/);
    expect(() => parse(base, { ...base, status: "rejected" })).toThrow(/두 번/);
    expect(() => parse(base, { ...base, q_key: SSANGYONG })).toThrow(/active 가 둘/);
  });
  it("active — 이름·세대 게이트를 건너지만 날짜 게이트는 그대로", () => {
    const [d] = parse(base);
    expect(judgeTitles(rowsOf(UIJEONGBU), { name: "전혀 다른 이름", units: 999, todayKst: T, decision: d })).toMatchObject({ verdict: "ok", use_approved_on: "2025-05-29", decided: true });
    expect(judgeTitles([row({ useAprDay: " " })], { ...uj, decision: d }).verdict).toBe("needs_review");
    expect(judgeTitles(rowsOf(MAPO), { name: "마포뉴매드", units: null, todayKst: T, decision: d })).toMatchObject({ verdict: "ok", use_approved_on: "2025-06-27" }); // 주거용 오피스텔은 사람 판정으로만
  });
  it("active + 대장 번호 — 그 번호의 줄만 본다", () => {
    const rows = [row({ useAprDay: "20200101", mgmBldrgstPk: "1" }), row()];
    const [d] = parse({ ...base, q_key: null, mgm_bldrgst_pk: "1000000000000005742340" });
    expect(judgeTitles(rows, { ...uj, decision: d })).toMatchObject({ verdict: "ok", use_approved_on: "2025-05-29", dong_count: 1 });
  });
  it("rejected — 다 맞아도 남의 건물", () => {
    const [d] = parse({ ...base, status: "rejected" });
    expect(judgeTitles(rowsOf(UIJEONGBU), { ...uj, decision: d })).toMatchObject({ verdict: "other_building", use_approved_on: null, decided: true });
  });
  it("decisionFor — 열쇠가 같거나 번호가 응답에 있을 때만, active 먼저", () => {
    const ds = parse({ ...base, status: "rejected" }, { ...base, q_key: null, mgm_bldrgst_pk: "1000000000000005742340" });
    expect(decisionFor(ds, UIJEONGBU, rowsOf(UIJEONGBU))?.status).toBe("active");
    expect(decisionFor(ds, UIJEONGBU, [])?.status).toBe("rejected");
    expect(decisionFor(ds, SSANGYONG, rowsOf(SSANGYONG))).toBeNull();
  });
});

describe("마이그와 짝", () => {
  const SQL = readFileSync(resolve(HERE, "../../supabase/migrations/20270105000000_bld_register_title.sql"), "utf8");
  it("지번 출처 세 값 · 표시 값 · 뽑은 칸 이름이 SQL 과 같다", () => {
    expect(SQL).toMatch(/q_lot_src IN \('apartments', 'trade_deals', 'govlist'\)/);
    expect(SQL).toMatch(/use_approved_src[^;]*'bldrgst'/);
    for (const k of Object.keys(extractTitle(row()))) expect(SQL).toMatch(new RegExp(`^\\s+${k}\\s`, "m"));
    expect(VERDICTS).toHaveLength(6);
  });
});
