// @ts-check
/**
 * 단지 하나의 시세 비교 범위 판정 — **순수 함수 모음** (시세 비교 범위 좁히기 나, 세션590)
 *
 * 설계서: docs/superpowers/specs/2026-10-03-trade-scope-narrowing.md §4-3 · §5-2 (R1·R2·R3·R5 · D7~D11)
 * 계획서: docs/superpowers/plans/2026-10-03-trade-scope-b-links-stats.md Task 4
 * 호출: trade-stats.mjs 가 재료(연결 표 active · trade_deals 12개월 완성 batch)를 읽어 단지마다 부르고, 결과를 trade_stats 새 칸에 펼친다.
 *
 * ## 규칙 (상수는 아래 한 곳)
 * - 거래 거름(공통): 해제 거래(cancel_date 가 null·"" 아님) 제외 · 금액·면적 > 0 · 기간 12개월(재료가 이미 12개월)
 * - 판정 종류: 입주 후 → 매매(sale) / 입주 전 → 분양권(presale, R2) / 완공월 모름 → 거래가 있는 쪽(둘 다면 매매).
 *   입주 후 단지가 매매 3건 미만이어도 분양권으로 넘어가지 않는다(T2 로 — R2 그대로, 메인 확인 2026-10-03)
 * - 같은 면적(세션651 개정 — 부동산원 정의) = `sameAreaExact`: 전용면적을 **소수 둘째에서 반올림해 정확히 같을 때만**. 허용 폭 없음.
 *   근거 원문: 한국부동산원 공동주택 실거래가격지수 조사개요 "단지, 면적, 동, 층그룹(1,2층/최상층/중간층)이 같은 아파트를
 *   동일 주택(아파트)으로 가정" (https://www.reb.or.kr/reb/cm/cntnts/cntntsView.do?mi=9811&cntntsId=1193).
 *   자릿수 근거: 거래 면적은 **우리 수집기가 저장할 때** 소수 둘째로 반올림한다(`_trade-deals.mjs` buildDealRow 의
 *   `area` — 그래서 세션651 측정에서 `trade_deals.area` 거래 창 1,057,870행 중 셋째 자리 이상 0건). 우리 대표 면적
 *   (`apt.area` = prices 최근 값)은 43% 가 셋째·넷째 자리 → 대표 면적도 **같은 자릿수**로 반올림해 맞댄다
 *   (두 반올림이 같은 자릿수인지는 `_trade-scope.test.mjs` 가 잠근다).
 *   적정가 T1·T2·`sale_same_n`·분양권 진단·전세가율이 **모두 이 한 판정**을 쓴다(옛 10㎡·3㎡ 폭은 폐지).
 * - T1 같은 단지: 연결 표 active 열쇠의 그 종류 거래 중 같은 면적 ≥ MIN_DEALS → 중앙값(same_area).
 *   아니면 면적 차 ≤ PER_M2_TOL_M2 거래 ≥ MIN_DEALS 의 ㎡당 중앙값 × 우리 면적(per_m2 — 부동산원 정의에 없는 우리 보조 범위). 아니면 T2.
 * - T2 같은 동 또래: 같은 법정동(bjd_code 10자리 ↔ sgg_cd+umd_cd, 매매만) · 같은 면적 · 또래(준공 차 ≤ PEER_YEARS, 둘 다 있을 때만) ≥ MIN_DEALS
 *   → 중앙값(dong_peer, same_area). 계수 없음(R5)
 * - T3: none · 적정가 null · 건수 0. 우리 면적을 모르면 T1·T2 를 건너뛰어 none(면적별 표는 채운다)
 * - 같은 단지 전세가율(R3·D11): apt_seq 열쇠의 같은 면적 전세(갱신 제외) ≥ 3
 *   그리고 같은 면적 매매 ≥ 3 → 전세 중앙 ÷ 매매 중앙 × 100
 * - 면적별 표: 연결 열쇠의 그 종류 거래 · 전세(갱신 제외)를 면적(소수 둘째 반올림)별로 — T1 이 안 돼도 연결이 있으면 채우고(사실 표시용),
 *   표의 종류는 `complex_src`(입주 후 sale · 입주 전 presale · 모름이면 있는 쪽, 연결 없으면 null — 계획서 B6)
 * - 동네 사실: 같은 법정동·같은 면적 매매(나이 제한 없음) ≥ 1 이면 저장 · age_gap_years = 우리 연도 − 그 집들 건축년도 중앙값(양수 = 그 집들이 오래됨)
 * - 우리 단지 거래를 동네 표본에서 빼지 않는다(사실대로)
 * - 같은 동 최근 6개월 매매 건수(세션 578 · 👤 2026-12-25 「동네 실거래 수로 바꾸기」) = `dongSale6m`: 동은 같은 법정동(10자리),
 *   **읍·면은 읍·면 전체(앞 8자리 — 리까지 있는 단지도)** 의 매매만 · 면적·연식 거르지 않음(대표 면적이 없는 단지도 센다) ·
 *   기간은 한국 달력으로 **6개월 전 달의 1일부터**(실거래는 매월 6일에 지난달까지 받는다 — 그날부터 세면 5개월치가 된다).
 *   0건은 「그 시군구 매매 자료가 창 안에 있을 때」만 0 — 자료가 없거나 못 믿으면 null(화면이 「신고된 거래 없음」을 지어내지 않게)
 *
 * ⚠️ `_` 접두 = 라이브러리(DB 접근 0). 시각은 인자(`now`)로 받는다.
 */
import { isMovedIn, completionMonthIndex } from "./_match-gates.mjs";
import { presaleKeyOf } from "./_trade-links.mjs";

/** ㎡당 환산에 쓰는 같은 단지 거래 = 면적 차 이 값 **이하**(㎡, D9). */
export const PER_M2_TOL_M2 = 20;
/** 또래 = 준공연도 차 이 값 **이하**(년, R5). */
export const PEER_YEARS = 10;
/** 문턱 = 거래 이 건수 **이상**(D7). */
export const MIN_DEALS = 3;
/** 비교 기간(개월) — 재료(trade_deals)를 이 기간으로 읽는다. */
export const CMP_MONTHS = 12;
/** 같은 동 매매 건수(dong_sale_6m)의 기간(개월) — 재료(CMP_MONTHS)보다 짧아야 한다. */
export const DONG_SALE_MONTHS = 6;

/**
 * 중앙값 — `trade-stats.mjs median` 과 **같은 정의**(짝수면 두 가운데 평균을 반올림). 그 함수를 import 하지 않는 이유:
 * trade-stats.mjs 가 이 모듈을 import 하므로 거꾸로 import 하면 순환이 된다(세션590 판정). 둘이 같은 값을 내는지는
 * `_trade-scope.test.mjs` 가 같은 입력표로 맞댄다.
 * @param {number[]} arr
 * @returns {number | null}
 */
export function median(arr) {
  if (!arr.length) return null;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

/** 반올림하지 않는 중앙값(㎡당 값처럼 소수가 의미 있는 곳). @param {number[]} arr @returns {number | null} */
function medianRaw(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

/**
 * @typedef {{ trade_type: string; area: number; price: number; deal_month: string; deal_day?: number | null; umd_nm?: string | null; build_year?: number | null;
 *   cancel_date?: string | null; contract_type?: string | null; sgg_cd?: string; umd_cd?: string | null }} ScopeDeal
 * @typedef {{ link_kind: "apt_seq" | "presale"; link_key: string }} ScopeLink
 * @typedef {{ id: string; area: number | null | undefined; completion: unknown; bjd_code?: string | null }} ScopeApt
 * @typedef {{ links: readonly ScopeLink[]; dealsByAptSeq: Map<string, ScopeDeal[]>; dealsByPresaleKey: Map<string, ScopeDeal[]>;
 *   saleByUmd: Map<string, ScopeDeal[]>; saleByEupMyeon: Map<string, ScopeDeal[]>; saleLatestBySgg: Map<string, string>;
 *   droppedKeys: readonly string[]; now: Date }} ScopeCtx
 * @typedef {{ n: number; dong: string | null }} DongSale6m
 * @typedef {{ area: number; n: number; min: number; median: number | null; max: number; last_month: string }} AreaRow
 * @typedef {{ n: number; min: number; median: number | null; max: number; build_year_min: number | null; build_year_max: number | null;
 *   age_gap_years: number | null; peer_n: number; peer_median: number | null }} DongFact
 * @typedef {{ cmp_scope: "complex" | "dong_peer" | "none"; cmp_fair_price: number | null; cmp_n: number; cmp_months: number;
 *   cmp_area_mode: "same_area" | "per_m2" | null; cmp_src: "sale" | "presale" | null;
 *   cmp_min: number | null; cmp_max: number | null;
 *   complex_jeonse_rate: number | null; complex_jeonse_n: number | null; complex_sale_n: number | null; complex_area: number | null;
 *   complex_jeonse_min: number | null; complex_jeonse_max: number | null;
 *   complex_table: AreaRow[]; complex_jeonse_table: AreaRow[]; complex_src: "sale" | "presale" | null; dong_fact: DongFact | null;
 *   dong_sale_6m: DongSale6m | null }} ScopeCols
 */

/** 해제되지 않은 정상 거래인가. @param {ScopeDeal} d */
export function isValidDeal(d) {
  const c = d.cancel_date;
  return (c == null || String(c).trim() === "") && Number(d.price) > 0 && Number(d.area) > 0;
}

/** 전세가율·전세 표에 쓰는 전세인가 — 갱신 계약 제외(D11), 신규·빈칸 포함. @param {ScopeDeal} d */
export function isMarketJeonse(d) {
  return d.trade_type === "jeonse" && String(d.contract_type ?? "").trim() !== "갱신";
}

/**
 * 소수 둘째 반올림 — 거래 저장(`_trade-deals.mjs` buildDealRow `area: Math.round(area * 100) / 100`)과 **같은 식**.
 * 저장·판정이 같은 반올림이라 원문 면적과 저장된 면적이 늘 같은 면적으로 맞는다 — 한쪽만 바꾸면(예: 여기에만 보정을 넣으면
 * 셋째 자리가 5 인 원문 20.115 가 저장 20.11 · 판정 20.12 로 갈라져) 에러 없이 조용히 깨진다. `_trade-scope.test.mjs` 가 잠근다.
 * @param {number} x
 */
const round2 = (x) => Math.round(x * 100) / 100;

/**
 * 같은 면적인가 — 부동산원 "면적이 같은" 정의(머리 주석 근거). 소수 둘째 반올림해 **정확히 같을 때만** 참.
 * 예: 84.9871(우리 넷째) vs 84.99(국토부) → 같음 · 84.98 vs 84.99 → 다름. 되돌리기 = 이 함수 하나.
 * @param {number} a @param {number} b
 */
export const sameAreaExact = (a, b) => round2(a) === round2(b);

/**
 * 면적(소수 둘째 반올림)별 표, 면적 오름차순.
 * @param {readonly ScopeDeal[]} deals
 * @returns {AreaRow[]}
 */
export function areaTable(deals) {
  /** @type {Map<number, ScopeDeal[]>} */
  const g = new Map();
  for (const d of deals) {
    const a = round2(Number(d.area)); // 같은 면적 판정(sameAreaExact)과 같은 반올림
    let list = g.get(a);
    if (!list) { list = []; g.set(a, list); }
    list.push(d);
  }
  return [...g.entries()].sort((x, y) => x[0] - y[0]).map(([area, list]) => {
    const prices = list.map((d) => Number(d.price));
    return {
      area, n: list.length, min: Math.min(...prices), median: median(prices), max: Math.max(...prices),
      last_month: list.reduce((m, d) => (d.deal_month > m ? d.deal_month : m), ""),
    };
  });
}

/**
 * 계약일 "YYYYMMDD" — 일이 비었거나 그 달에 없는 날이면 **그 달 1일**로 본다. 가장 최근 거래의 동 이름을 고를 때만 쓴다(건수는 달로 센다).
 * @param {ScopeDeal} d
 */
export function dealYmd(d) {
  const ym = String(d.deal_month);
  const day = Number(d.deal_day ?? NaN);
  const last = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(4, 6)), 0)).getUTCDate();
  return `${ym}${Number.isInteger(day) && day >= 1 && day <= last ? String(day).padStart(2, "0") : "01"}`;
}

/**
 * 6개월 창의 첫 달 "YYYYMM"(그 달 1일부터) — 한국 날짜 기준. 예: 한국 2026-12-25 → "202606".
 * @param {Date} now
 */
export function dongSaleCutoff(now) {
  const kst = new Date(now.getTime() + 9 * 3600000);
  return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth() - DONG_SALE_MONTHS, 1)).toISOString().slice(0, 7).replace("-", "");
}

/**
 * 읍·면(과 그 아래 리)이면 앞 8자리, 동이면 null. 10자리의 6번째 자리로 가른다 — 1 = 동 · 2 = 읍 · 3·4 = 면
 * (행정표준코드 법정동 전체 표의 존재 코드로 셈: 읍 237곳 모두 2 · 면 1,008곳이 3, 165곳이 4 — 예: 아산 신창면 4420041000).
 * 우리 단지의 bjd_code 는 읍·면까지만인 곳이 많은데 거래의 umd_cd 는 리 단위라, 10자리로 맞대면 늘 0건이 된다.
 * @param {string} bjd
 */
const eupMyeonKey = (bjd) => (/^\d{5}[234]/.test(bjd) ? bjd.slice(0, 8) : null);

/**
 * 같은 동(읍·면은 읍·면 전체) 최근 6개월 아파트 매매 실거래 건수와 그 이름(세션 578).
 * null(모름) = 법정동코드가 10자리 숫자가 아님 · 그 시군구 매매가 창 안에 한 건도 없음(수집이 빈 것과 못 가른다) ·
 *   그 시군구 매매의 창 안 달이 완성 batch 없이 빠졌음(`droppedKeys` = "시군구|YYYYMM|sale" — 일부만 센 수를 내지 않는다).
 * 이름 = 가장 최근 거래의 `umd_nm`(창 안에 없으면 12개월 재료에서 · 그래도 없으면 null) — 읍·면은 첫 낱말만("진접읍 장현리" → "진접읍").
 * 한계 ① 어느 달이 0행으로 통째 빠지면(droppedKeys 에도 안 남음) 그만큼 적게 센다 — 빈 달이 있는 시군구가 늘면 달마다 자료가 있는지 본다.
 * 한계 ② 이번 달과, 다음 수집(매월 6일) 전의 지난달은 아직 덜 찼다 — 더 자주 받게 되기 전엔 끝쪽이 적다.
 * 한계 ③ 옛 시군구 코드를 가진 단지(화성 41590)는 거래 코드와 어긋나 null 이다 — 풀려면 `_trade-links.mjs sggCodesOf`.
 * @param {string | null | undefined} bjdCode
 * @param {Pick<ScopeCtx, "saleByUmd" | "saleByEupMyeon" | "saleLatestBySgg" | "droppedKeys" | "now">} ctx
 * @returns {DongSale6m | null}
 */
export function dongSale6m(bjdCode, ctx) {
  const bjd = String(bjdCode ?? "");
  if (!/^\d{10}$/.test(bjd)) return null;
  const sgg = bjd.slice(0, 5);
  const cutoff = dongSaleCutoff(ctx.now);
  if ((ctx.saleLatestBySgg.get(sgg) ?? "") < cutoff) return null;
  const dropped = ctx.droppedKeys.some((k) => {
    const [s, ym, type] = k.split("|");
    return s === sgg && type === "sale" && ym >= cutoff;
  });
  if (dropped) return null;

  const eupMyeon = eupMyeonKey(bjd);
  let n = 0;
  let dong = null;
  let dongAt = "";
  for (const d of (eupMyeon ? ctx.saleByEupMyeon.get(eupMyeon) : ctx.saleByUmd.get(bjd)) ?? []) {
    if (d.trade_type === "sale" && isValidDeal(d) && d.deal_month >= cutoff) n++;
    const at = dealYmd(d);
    const umd = String(d.umd_nm ?? "").trim();
    const name = eupMyeon ? umd.split(/\s+/)[0] : umd;
    if (name && at > dongAt) { dong = name; dongAt = at; }
  }
  return { n, dong };
}

/**
 * 단지 하나의 새 칸 19개 + 진단(칸에는 안 넣음).
 * @param {ScopeApt} apt
 * @param {ScopeCtx} ctx
 * @returns {{ cols: ScopeCols; diag: { presale_n_if_moved_in: number | null; sale_same_n: number | null; moved_in: boolean } }}
 */
export function computeScopeStats(apt, ctx) {
  const A = Number(apt.area) > 0 ? Number(apt.area) : null;
  const idx = completionMonthIndex(apt.completion);
  const ourYear = idx == null ? null : Math.floor(idx / 12);
  const movedIn = isMovedIn(apt.completion, ctx.now);

  /** @type {ScopeDeal[]} */
  const seqDeals = [];
  /** @type {ScopeDeal[]} */
  const preDeals = [];
  for (const l of ctx.links) {
    if (l.link_kind === "apt_seq") seqDeals.push(...(ctx.dealsByAptSeq.get(l.link_key) ?? []));
    else if (l.link_kind === "presale") preDeals.push(...(ctx.dealsByPresaleKey.get(l.link_key) ?? []));
  }
  const sale = seqDeals.filter((d) => d.trade_type === "sale" && isValidDeal(d));
  const jeonse = seqDeals.filter((d) => isMarketJeonse(d) && isValidDeal(d));
  const presale = preDeals.filter((d) => d.trade_type === "presale" && isValidDeal(d));

  /** @type {"sale" | "presale"} */
  let srcKind;
  if (movedIn) srcKind = "sale";
  else if (idx != null) srcKind = "presale";
  else srcKind = sale.length > 0 ? "sale" : presale.length > 0 ? "presale" : "sale";
  const src = srcKind === "sale" ? sale : presale;

  /** @type {ScopeCols} */
  const cols = {
    cmp_scope: "none", cmp_fair_price: null, cmp_n: 0, cmp_months: CMP_MONTHS, cmp_area_mode: null, cmp_src: null,
    // 실거래 범위(세션661) — 적정가·전세가율과 **같은 거래 집합**의 최저·최고(만원). 범위 none·전세 0건이면 null
    cmp_min: null, cmp_max: null,
    complex_jeonse_rate: null, complex_jeonse_n: null, complex_sale_n: null,
    complex_jeonse_min: null, complex_jeonse_max: null,
    // complex_area = 모든 범위 계산의 기준인 대표 면적 A(소수 넷째 반올림 — 84/85 표기는 읽는 쪽이 정함) — 전세가율 값 유무와 무관
    // (세션650 · 그집얼마 라벨 평수). 칸이 NUMERIC(8,4)(상한 9999.9999)라 10000 이상은 null(넘치면 upsert 전체가 실패한다)
    complex_area: A != null && A < 10000 ? Math.round(A * 10000) / 10000 : null,
    // complex_table 은 T1 이 안 돼도 연결만 있으면 채운다(사실 표시용 · 판정은 cmp_scope) — 그 표의 종류를 complex_src 에 적는다
    // (보완 F8 · 계획서 B6: 입주 전 T2 면 cmp_src 는 sale(동네 매매)인데 표는 분양권이라 cmp_src 로는 표 종류를 알 수 없다)
    complex_table: areaTable(src), complex_jeonse_table: areaTable(jeonse), complex_src: ctx.links.length ? srcKind : null, dong_fact: null,
    dong_sale_6m: dongSale6m(apt.bjd_code, ctx), // 면적과 무관 — 대표 면적이 없는 단지도 센다
  };

  if (A != null) {
    // T1 — 같은 단지
    const same = src.filter((d) => sameAreaExact(Number(d.area), A));
    const near = src.filter((d) => Math.abs(Number(d.area) - A) <= PER_M2_TOL_M2);
    if (same.length >= MIN_DEALS) {
      const prices = same.map((d) => Number(d.price));
      Object.assign(cols, { cmp_scope: "complex", cmp_fair_price: median(prices), cmp_n: same.length, cmp_area_mode: "same_area", cmp_src: srcKind,
        cmp_min: Math.min(...prices), cmp_max: Math.max(...prices) });
    } else if (near.length >= MIN_DEALS) {
      // ㎡당 값의 최저·최고 × 우리 면적 — 적정가(㎡당 중앙값 × A)와 같은 꼴. Math.min(price) 로 내면 면적이 섞여 틀린다
      const perM2s = near.map((d) => Number(d.price) / Number(d.area));
      const perM2 = medianRaw(perM2s);
      Object.assign(cols, { cmp_scope: "complex", cmp_fair_price: perM2 == null ? null : Math.round(perM2 * A), cmp_n: near.length, cmp_area_mode: "per_m2", cmp_src: srcKind,
        cmp_min: Math.round(Math.min(...perM2s) * A), cmp_max: Math.round(Math.max(...perM2s) * A) });
    }
    // 동네 재료(T2 · 동네 사실) — 같은 법정동 매매 · 같은 면적
    const bjd = String(apt.bjd_code ?? "");
    const dongSame = /^\d{10}$/.test(bjd)
      ? (ctx.saleByUmd.get(bjd) ?? []).filter((d) => d.trade_type === "sale" && isValidDeal(d) && sameAreaExact(Number(d.area), A))
      : [];
    const peer = dongSame.filter((d) => ourYear != null && d.build_year != null && Math.abs(Number(d.build_year) - ourYear) <= PEER_YEARS);
    if (cols.cmp_scope === "none" && peer.length >= MIN_DEALS) {
      // 범위도 또래(peer) 집합에서 — 또래 밖 거래가 섞인 dongSame 으로 내면 적정가와 다른 집합이 된다
      const prices = peer.map((d) => Number(d.price));
      Object.assign(cols, { cmp_scope: "dong_peer", cmp_fair_price: median(prices), cmp_n: peer.length, cmp_area_mode: "same_area", cmp_src: "sale",
        cmp_min: Math.min(...prices), cmp_max: Math.max(...prices) });
    }
    if (dongSame.length >= 1) {
      const prices = dongSame.map((d) => Number(d.price));
      const years = dongSame.map((d) => d.build_year).filter((y) => y != null).map(Number);
      const yMed = median(years);
      cols.dong_fact = {
        n: dongSame.length, min: Math.min(...prices), median: median(prices), max: Math.max(...prices),
        build_year_min: years.length ? Math.min(...years) : null, build_year_max: years.length ? Math.max(...years) : null,
        age_gap_years: ourYear != null && yMed != null ? ourYear - yMed : null,
        peer_n: peer.length, peer_median: median(peer.map((d) => Number(d.price))),
      };
    }
    // 같은 단지 전세가율 — 적정가와 같은 판정(sameAreaExact)의 같은 면적 전세(갱신 제외) ≥ 3 그리고 매매 ≥ 3
    const jSame = jeonse.filter((d) => sameAreaExact(Number(d.area), A));
    const sSame = sale.filter((d) => sameAreaExact(Number(d.area), A));
    cols.complex_jeonse_n = jSame.length;
    cols.complex_sale_n = sSame.length;
    // 같은 단지 전세 범위(세션661) — 전세가율과 같은 집합(jSame) · 1건 이상이면 저장(전세가율은 ≥3 문턱이라 범위만 있을 수 있다)
    if (jSame.length >= 1) {
      const jp = jSame.map((d) => Number(d.price));
      cols.complex_jeonse_min = Math.min(...jp);
      cols.complex_jeonse_max = Math.max(...jp);
    }
    if (jSame.length >= MIN_DEALS && sSame.length >= MIN_DEALS) {
      const jm = median(jSame.map((d) => Number(d.price)));
      const sm = median(sSame.map((d) => Number(d.price)));
      if (jm != null && sm != null && sm > 0) cols.complex_jeonse_rate = Math.round((jm / sm) * 1000) / 10;
    }
  }

  const presaleSame = A != null ? presale.filter((d) => sameAreaExact(Number(d.area), A)).length : null;
  // sale_same_n = 같은 면적(sameAreaExact) 매매 수 — 세션651 부터 전세가율과 같은 판정이라 complex_sale_n 과 같은 값(유효 매매 기준)
  const saleSame = A != null ? sale.filter((d) => sameAreaExact(Number(d.area), A)).length : null;
  return { cols, diag: { presale_n_if_moved_in: movedIn ? presaleSame : null, sale_same_n: saleSame, moved_in: movedIn } };
}

/**
 * 새 칸이 전부 비었는가 — trade-stats 의 "모든 값 null 이면 건너뜀" 에 AND 로 덧붙인다(계획서 허용 ③).
 * complex_area 는 보지 않는다 — 면적만 있고 다른 칸이 다 비면 빈 것으로 본다(행을 새로 만들지 않게 · 세션650).
 * dong_sale_6m 은 0건도 값이다 — 다른 칸이 다 비어도 행을 남겨야 화면이 「신고된 거래 없음」을 말한다(세션 578).
 * @param {ScopeCols | null | undefined} cols
 * @returns {boolean}
 */
export function scopeColsEmpty(cols) {
  if (!cols) return true;
  return (cols.cmp_scope == null || cols.cmp_scope === "none")
    && cols.dong_fact == null
    && cols.dong_sale_6m == null
    && (!cols.complex_table || cols.complex_table.length === 0)
    && (!cols.complex_jeonse_table || cols.complex_jeonse_table.length === 0)
    && cols.complex_jeonse_rate == null;
}

/**
 * trade_deals 행 → 계산용 지도 다섯. `saleByEupMyeon` = 읍·면(앞 8자리) → 그 안의 모든 리 매매(동은 안 담는다).
 * `saleLatestBySgg` = 시군구 → 가장 늦은 매매 계약 달("YYYYMM", 해제 포함) — 「그 시군구 매매 자료가 있나」를 단지마다 훑지 않고 답한다. 법정동코드(umd_cd)가 빈 매매는 동별로 셀 수 없으니 「자료 있음」의 근거로도 쓰지 않는다.
 * 분양권 열쇠는 묶기와 **같은 함수**(`_trade-links.mjs presaleKeyOf`)로 만든다.
 * @param {readonly any[]} deals
 * @returns {Pick<ScopeCtx, "dealsByAptSeq" | "dealsByPresaleKey" | "saleByUmd" | "saleByEupMyeon" | "saleLatestBySgg">}
 */
export function indexDeals(deals) {
  /** @type {Map<string, ScopeDeal[]>} */
  const dealsByAptSeq = new Map();
  /** @type {Map<string, ScopeDeal[]>} */
  const dealsByPresaleKey = new Map();
  /** @type {Map<string, ScopeDeal[]>} */
  const saleByUmd = new Map();
  /** @type {Map<string, ScopeDeal[]>} */
  const saleByEupMyeon = new Map();
  /** @type {Map<string, string>} */
  const saleLatestBySgg = new Map();
  /** @param {Map<string, ScopeDeal[]>} m @param {string} k @param {ScopeDeal} d */
  const push = (m, k, d) => { const l = m.get(k); if (l) l.push(d); else m.set(k, [d]); };
  for (const d of deals) {
    if ((d.trade_type === "sale" || d.trade_type === "jeonse") && d.apt_seq) push(dealsByAptSeq, d.apt_seq, d);
    if (d.trade_type === "presale") push(dealsByPresaleKey, presaleKeyOf(d), d);
    if (d.trade_type === "sale" && d.sgg_cd && d.umd_cd) {
      const bjd = `${d.sgg_cd}${d.umd_cd}`;
      push(saleByUmd, bjd, d);
      const eupMyeon = eupMyeonKey(bjd);
      if (eupMyeon) push(saleByEupMyeon, eupMyeon, d);
      if (d.deal_month > (saleLatestBySgg.get(d.sgg_cd) ?? "")) saleLatestBySgg.set(d.sgg_cd, d.deal_month);
    }
  }
  return { dealsByAptSeq, dealsByPresaleKey, saleByUmd, saleByEupMyeon, saleLatestBySgg };
}
