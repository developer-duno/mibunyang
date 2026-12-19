// @ts-check
/**
 * 데이터 완성도 배치 감사 스크립트
 *
 * apartments_flat VIEW 전체를 쿼리하여 필드별/카테고리별/지역별 null rate 측정.
 *
 * 사용법:
 *   node scripts/collectors/data-audit.mjs              # 콘솔 리포트
 *   node scripts/collectors/data-audit.mjs --json        # JSON stdout (집계만, PII 미포함)
 *   node scripts/collectors/data-audit.mjs --region=경기  # 특정 지역만
 *
 * 필요 환경변수:
 *   SUPABASE_URL, SUPABASE_SERVICE_KEY
 */
import { loadEnv, getSupabase, log, logError, viewJoinGu } from "./_shared.mjs";

/**
 * @typedef {{ collector: string, fields: string[] }} AuditFieldEntry
 * @typedef {{ collector: string, filled: number, total: number, rate: number }} AuditCategoryStat
 * @typedef {{ category: string, field: string, filled: number, missing: number }} AuditFieldStat
 * @typedef {{ apartments: number, rate: number }} AuditRegionStat
 * @typedef {{ total: number, filled: number, checked: number }} RegionRunStat
 * @typedef {{ cmp: number, jeonse: number, debt: number }} GatedCounts
 * @typedef {{ total: number, avgReliability?: number, fillableRate?: number, gatedCounts?: GatedCounts, categories: Record<string, AuditCategoryStat>, fields: Record<string, AuditFieldStat>, regions: Record<string, AuditRegionStat> }} AuditResult
 * @typedef {{ id: string, name?: string, region?: string, dataReliability?: number, units?: number, [k: string]: unknown }} FlatRow
 */

loadEnv();

const PHASE = "data-audit";
const BATCH_SIZE = 1000;

// ── 영구 미수집 필드 (공공 API 소스 부재) ─────────────────────
// quakeDesign/greenBldg: V4 API에서 제거됨.
// energyGrade: 세션 358 정정 — kaptdEcnt(승강기대수) 오인 제거. 주거용 아파트
//   에너지효율등급은 공공 data.go.kr API 미제공 (scripts/CLAUDE.md "BldEngyHubService 한계").
const PERMANENT_NULL = new Set(["quakeDesign", "greenBldg", "energyGrade"]);

// ── 특수 null 판정 (VIEW COALESCE/기본값 마스킹) ──────────────
/** @type {Record<string, number>} */
const MASKED_DEFAULTS = { subwayDist: 9999, icDist: 99, ktxDist: 99 };

// ── JSON 필드의 "알맹이" 경로 (세션561) ───────────────────────
// 껍데기(객체)가 있다고 채워진 게 아니다. **점수가 실제로 읽는 값**이 있어야 채워진 것이다.
//
// ⚠️ 왜 MASKED_DEFAULTS 로는 못 하나: 그쪽은 `value === 9999` 처럼 **스칼라 일치** 비교라
//    JSON 내부 키를 못 본다. 그래서 경로 기반 분기를 따로 둔다.
//
// airQuality: 채점은 `annual.pm25`(3년 평균) 하나만 쓴다(src/scoring/scoreLocation.ts).
//   최상위 `pm25` 는 **에어코리아 실시간 값**이라 채점과 무관하다 — 그게 있다고 채워진 게 아니다.
//   실측(2026-09-22): 객체 보유 3,068 곳 중 `annual.pm25` 보유는 2,992 곳.
//   나머지 76 곳은 측정소 표본이 얇아 3년 평균을 못 만든 곳이고, 옛 판정은 이 76 곳을
//   "채움"으로 세어 **채움률을 영원히 100%** 로 보고했다. 그래서 annual 이 통째로 날아가도
//   감사도 모니터도 못 잡는 상태였다(세션560 `mergeKeepingAnnual` 이 막으려던 바로 그 사고).
/** @type {Record<string, (v: any) => boolean>} */
const JSON_FIELD_HAS_VALUE = {
  airQuality: (v) => v?.annual?.pm25 != null,
};

// ── AUDIT_FIELDS: 19 카테고리, ~91 필드 ──────────────────────
/** @type {Record<string, AuditFieldEntry>} */
export const AUDIT_FIELDS = {
  core: {
    collector: "applyhome",
    fields: ["name", "region", "gu", "dong", "address", "roadAddress", "district", "lat", "lng", "builder", "units", "completion", "layout"],
  },
  price: {
    collector: "applyhome",
    fields: ["area", "price", "pp"],
  },
  building: {
    collector: "molit-building-info",
    fields: ["maxFloor", "parkingRatio", "floorAreaRatio", "exclusiveRatio", "energyGrade", "heating", "corridorType", "heatFuel", "avgMaintenanceCost", "primaryDirection", "floors", "hasPool"],
  },
  maintenance: {
    collector: "collect-maintenance",
    fields: ["maintHeat", "maintHotwater", "maintGas", "maintElec", "maintWater"],
  },
  risk: {
    collector: "applyhome",
    fields: ["isRegulated", "dsr40pass"],
  },
  benefits: {
    collector: "applyhome",
    fields: ["discountPct", "loanFree", "balconyFree", "cashback", "benefits"],
  },
  infra: {
    collector: "infra-kakao",
    fields: [
      "hospital", "mart", "conv", "cafe", "culture", "bank", "pharmacy", "park",
      "hospitalDist", "martDist", "convDist", "cafeDist", "cultureDist", "bankDist", "pharmacyDist", "parkDist",
      "nearbyFacilities",
    ],
  },
  transport: {
    collector: "transport-tago",
    fields: ["subwayDist", "busRoutes", "icDist", "ktxDist", "subwayName", "subwayLines", "busStopNames"],
  },
  schools: {
    collector: "schools-neis",
    fields: ["schoolScore", "schoolGrade", "nearbySchools"],
  },
  builders: {
    collector: "dart-builders",
    fields: ["builderDebtRatio", "builderCreditGrade", "hugGuarantee"],
  },
  regions: {
    collector: "population+migration+housing",
    // ⚠️ housingPrice 만 **시군구(gu) 단위**다 — VIEW 도 latest_regions_gu 로 가져온다.
    //    아래 재현(fetchAllFromView)이 그 경로를 따로 밟지 않으면 감사만 0% 로 보게 된다.
    fields: ["popGrowth", "supplyRatio", "netMigration", "housingSupplyLevel", "priceIndex", "avgPriceSqm", "newSupply", "initialSaleRate", "landCostRatio", "housingPrice"],
  },
  trade_stats: {
    collector: "trade-stats",
    fields: [
      // jeonseRate(구 전세가율)는 세션648 폐지(늘 null) — 묶음 채움률·NULL 급증에서 뺐다
      "nearbyMedian", "recentTrades6m", "pir", "psr",
      "avgFloor", "nearbyBuildYear", "floorRange",
      "priceByArea", "rentByArea", "jeonseByArea", "priceByFloor",
      "cancelRatio6m",
    ],
  },
  naver: {
    collector: "naver (local-only)",
    fields: [
      "naverNearbyMedian", "naverNearbyAvg", "naverJeonseRate",
      "naverSellCount", "naverJeonseCount", "naverWolseCount",
      "naverBuildYear", "naverAvgFloor", "naverSchoolWalkMin", "naverNearbyCount",
    ],
  },
  environment: {
    collector: "environment",
    fields: ["view", "sunlight", "noise", "noxious", "noxiousDist"],
  },
  future: {
    collector: "manual",
    fields: ["transitDev", "devDist", "cityDev", "industryDev"],
  },
  energy: {
    collector: "collect-building-hub",
    fields: ["elecUsageKwh", "gasUsageMj", "energyCollectedAt"],
  },
  competition: {
    collector: "collect-applyhome",
    fields: ["competitionRate", "competitionSupply", "competitionApplicants"],
  },
  air: {
    collector: "collect-air-quality",
    fields: ["airQuality"],
  },
  safety: {
    collector: "crime-safety+emergency",
    fields: ["crimeSafetyGrade", "emergency", "emergencyDist", "emergencyName", "emergencyType"],
  },
};


// ── null 판정 ────────────────────────────────────────────────
/**
 * @param {string} field
 * @param {unknown} value
 * @returns {boolean}
 */
export function isFieldNull(field, value) {
  // 영구 미수집 필드
  if (PERMANENT_NULL.has(field)) return true;
  // 배열: 빈 배열 = null
  if (Array.isArray(value)) return value.length === 0;
  // 스칼라: null/undefined
  if (value == null) return true;
  // COALESCE 기본값 마스킹
  if (field in MASKED_DEFAULTS && value === MASKED_DEFAULTS[field]) return true;
  // JSON 껍데기 마스킹 — 객체는 있는데 점수가 읽는 알맹이가 없으면 미수집이다
  if (field in JSON_FIELD_HAS_VALUE) return !JSON_FIELD_HAS_VALUE[field](value);
  // units 특수 케이스 (세대수 미상)
  if (field === "units" && typeof value === "number" && value <= 1) return true;
  return false;
}

// ── 감사 계산 ────────────────────────────────────────────────
/**
 * @param {FlatRow[]} rows
 * @returns {AuditResult}
 */
export function computeAudit(rows) {
  const total = rows.length;
  if (total === 0) return { total: 0, categories: {}, fields: {}, regions: {} };

  // 필드별 null 카운트
  /** @type {Record<string, AuditFieldStat>} */
  const fieldStats = {};
  for (const [cat, { fields }] of Object.entries(AUDIT_FIELDS)) {
    for (const f of fields) {
      fieldStats[`${cat}.${f}`] = { category: cat, field: f, filled: 0, missing: 0 };
    }
  }

  // 지역별 집계
  /** @type {Record<string, RegionRunStat>} */
  const regionStats = {};

  for (const row of rows) {
    const region = (typeof row.region === "string" && row.region) ? row.region : "기타";
    if (!regionStats[region]) regionStats[region] = { total: 0, filled: 0, checked: 0 };
    regionStats[region].total++;

    for (const [cat, { fields }] of Object.entries(AUDIT_FIELDS)) {
      for (const f of fields) {
        const key = `${cat}.${f}`;
        const isNull = isFieldNull(f, row[f]);
        if (isNull) fieldStats[key].missing++;
        else fieldStats[key].filled++;

        regionStats[region].checked++;
        if (!isNull) regionStats[region].filled++;
      }
    }
  }

  // 카테고리별 집계
  /** @type {Record<string, AuditCategoryStat>} */
  const categories = {};
  for (const [cat, { collector, fields }] of Object.entries(AUDIT_FIELDS)) {
    let catFilled = 0;
    let catTotal = 0;
    for (const f of fields) {
      const s = fieldStats[`${cat}.${f}`];
      catFilled += s.filled;
      catTotal += s.filled + s.missing;
    }
    categories[cat] = {
      collector,
      filled: catFilled,
      total: catTotal,
      rate: catTotal > 0 ? Math.round((catFilled / catTotal) * 1000) / 10 : 0,
    };
  }

  // 지역별 커버리지율
  /** @type {Record<string, AuditRegionStat>} */
  const regions = {};
  for (const [r, s] of Object.entries(regionStats)) {
    regions[r] = {
      apartments: s.total,
      rate: s.checked > 0 ? Math.round((s.filled / s.checked) * 1000) / 10 : 0,
    };
  }

  // dataReliability 평균
  const reliabilities = rows.map((/** @type {FlatRow} */ r) => /** @type {number} */ (r.dataReliability ?? 0));
  const avgReliability = Math.round(reliabilities.reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0) / total * 10) / 10;

  // 두 갈래(세션568): 채울 수 있는 6항의 평균(%) · 거래·공시가 있어야 생기는 3항의 채워진 단지 수
  const fillableRate = Math.round(rows.reduce((a, r) => a + (fillablePoints(r) / FILLABLE_MAX) * 100, 0) / total * 10) / 10;
  /** @type {GatedCounts} */
  const gatedCounts = { cmp: 0, jeonse: 0, debt: 0 };
  for (const row of rows) {
    const g = gatedFlags(row);
    if (g.cmp) gatedCounts.cmp++;
    if (g.jeonse) gatedCounts.jeonse++;
    if (g.debt) gatedCounts.debt++;
  }

  return { total, avgReliability, fillableRate, gatedCounts, categories, fields: fieldStats, regions };
}

// ── 콘솔 리포트 포맷팅 ──────────────────────────────────────
const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const GREEN = "\x1b[32m";
const RESET = "\x1b[0m";
const DIM = "\x1b[2m";

// 콘솔 리포트 커버리지 임계값
const RATE_EXCELLENT = 80; // % — 녹색 (우수)
const RATE_WARNING = 50;   // % — 노랑 (양호)

/**
 * @param {number} rate
 * @returns {string}
 */
function colorByRate(rate) {
  if (rate >= RATE_EXCELLENT) return GREEN;
  if (rate >= RATE_WARNING) return YELLOW;
  return RED;
}

/**
 * @param {number} rate
 * @returns {string}
 */
function bar(rate) {
  const filled = Math.round(rate / 10);
  return "■".repeat(filled) + "□".repeat(10 - filled);
}

/**
 * @param {AuditResult} audit
 */
function printReport(audit) {
  const { total, avgReliability, categories, fields, regions } = audit;

  log(PHASE, `\n=== 데이터 완성도 감사 ===`);
  log(PHASE, `총 아파트: ${total.toLocaleString()}건  |  평균 dataReliability: ${avgReliability}%\n`);

  // 카테고리별
  log(PHASE, `[카테고리별 커버리지]`);
  for (const [cat, s] of Object.entries(categories)) {
    const c = colorByRate(s.rate);
    const pad = cat.padEnd(14);
    log(PHASE, `  ${c}${pad} ${String(s.rate).padStart(5)}%  ${bar(s.rate)}${RESET}  ${DIM}(${s.collector})${RESET}`);
  }

  // 필드별 상세 (누락률 20% 이상)
  const badFields = Object.entries(fields)
    .map(([key, s]) => ({ key, ...s, rate: (s.filled / (s.filled + s.missing)) * 100 }))
    .filter(f => f.rate < 80 && !PERMANENT_NULL.has(f.field))
    .sort((a, b) => a.rate - b.rate);

  if (badFields.length > 0) {
    log(PHASE, `\n[필드별 상세 — 커버리지 80% 미만]`);
    for (const f of badFields) {
      const c = colorByRate(f.rate);
      log(PHASE, `  ${c}${f.key.padEnd(30)} ${String(f.filled).padStart(5)}/${f.filled + f.missing}  ${f.rate.toFixed(1)}%${RESET}`);
    }
  }

  // 지역별 worst 5
  const worstRegions = Object.entries(regions)
    .sort(([, a], [, b]) => a.rate - b.rate)
    .slice(0, 5);

  if (worstRegions.length > 0) {
    log(PHASE, `\n[지역별 커버리지 worst 5]`);
    log(PHASE, `  ${worstRegions.map(([r, s]) => `${r}: ${s.rate}% (${s.apartments}건)`).join("  |  ")}`);
  }

  log(PHASE, "");
}

// ── 표별 고유 키 (unordered-pagination-loses-rows.md §1 — 페이징 커서용) ──
// scripts/_selectall-keycol-coverage.test.mjs 의 KNOWN_UNIQUE_KEYS 와 같은 값이어야 한다.
// 여기서 쓰는 표만 선언한다 — `builders`(PK "name", 건설사 수만큼이라 BATCH_SIZE 를 넘을
// 일이 없는 소형 참조표)는 아래 목록에 없으면 offset 모드로 남는다(안전 — 행 수가 애초에 작다).
/** @type {Record<string, string>} */
const TABLE_KEY_COLS = {
  apartments: "id",
  apartments_flat: "id",
  prices: "id",
  infra: "apartment_id",
  schools: "apartment_id",
  transport: "apartment_id",
  regions: "id",
  trade_stats: "apartment_id",
};

// ── 테이블별 개별 쿼리 + 메모리 merge (VIEW 타임아웃 방지) ──
/**
 * ⚠️ **정렬 없는 OFFSET 페이징은 1,000행을 넘는 표에서 행을 잃는다**
 * (.claude/rules/collectors/unordered-pagination-loses-rows.md — Postgres 는 ORDER BY 가
 * 없으면 페이지마다 다른 표본을 준다). 이 표들(apartments 3,068·prices 13,716 등)은 전부
 * 그 선을 넘으므로, `TABLE_KEY_COLS` 에 등재된 표는 **고유 키 커서**(order + gt, 손수 구현 —
 * 이 함수는 `table`·`columns` 가 런타임 변수라 공용 `selectAll(fn, sb, keyCol)` 의 정적 가드
 * `_selectall-keycol-coverage.test.mjs` 가 요구하는 "literal from()/select()" 을 만들 수 없다.
 * 이 파일의 안전망은 대신 `scripts/_unbounded-query-coverage.test.mjs` 의 G2 — `.range(` 는
 * 반드시 `.order(` 를 동반해야 한다 — 가 맡는다)로 훑는다. 미등재 표(builders)는 옛 offset
 * 모드 그대로(회귀 0, 행 수가 작아 안전).
 *
 * @param {import("@supabase/supabase-js").SupabaseClient} sb
 * @param {string} table
 * @param {string} columns
 * @param {string | null} filterCol
 * @param {string | null} filterVal
 * @returns {Promise<Record<string, unknown>[]>}
 */
async function fetchAllFromTable(sb, table, columns, filterCol, filterVal) {
  /** @type {Record<string, unknown>[]} */
  const allRows = [];
  const keyCol = TABLE_KEY_COLS[table];

  if (keyCol) {
    // 고유 키 커서 — 페이지 경계에 동률 행이 있어도 안 샌다(unordered-pagination-loses-rows.md §1).
    /** @type {any} */
    let cursor = null;
    let page = 0;
    while (true) {
      let q = sb.from(table).select(columns).order(keyCol, { ascending: true }).limit(BATCH_SIZE);
      if (filterCol && filterVal) q = q.eq(filterCol, filterVal);
      if (cursor != null) q = q.gt(keyCol, cursor);
      const { data, error } = await q;
      if (error) {
        if (page === 0) throw new Error(`${table} 조회 실패: ${error.message}`);
        logError(PHASE, `${table} 배치 ${page} 실패: ${error.message}`);
        break;
      }
      const batch = /** @type {Record<string, unknown>[]} */ (/** @type {unknown} */ (data || []));
      if (batch.length === 0) break;
      allRows.push(...batch);
      if (batch.length < BATCH_SIZE) break;
      cursor = batch[batch.length - 1][keyCol];
      if (cursor == null) {
        logError(PHASE, `${table} 커서 실패: ${keyCol} 컬럼이 select 에 없음 — 페이징 중단`);
        break;
      }
      page++;
    }
    return allRows;
  }

  // 옛 offset 모드 (회귀 0) — TABLE_KEY_COLS 미등재 표(builders 같은 소형 참조표)만.
  let query = sb.from(table).select(columns, { count: "exact" });
  if (filterCol && filterVal) query = query.eq(filterCol, filterVal);
  query = query.range(0, BATCH_SIZE - 1);

  const { data: first, error, count } = await query;
  if (error) throw new Error(`${table} 조회 실패: ${error.message}`);
  allRows.push(.../** @type {Record<string, unknown>[]} */ (/** @type {unknown} */ (first || [])));

  if (count && count > BATCH_SIZE) {
    for (let i = 1; i * BATCH_SIZE < count; i++) {
      const offset = i * BATCH_SIZE;
      let q = sb.from(table).select(columns);
      if (filterCol && filterVal) q = q.eq(filterCol, filterVal);
      q = q.range(offset, offset + BATCH_SIZE - 1);
      const { data: batch, error: bErr } = await q;
      if (bErr) { logError(PHASE, `${table} 배치 ${i} 실패: ${bErr.message}`); break; }
      if (batch) allRows.push(.../** @type {Record<string, unknown>[]} */ (/** @type {unknown} */ (batch)));
      if (!batch || batch.length < BATCH_SIZE) break;
    }
  }
  return allRows;
}

// apartments 컬럼 (core + building + risk + benefits + naver + environment + future + air/safety)
const APT_COLS = "id,name,region,gu,dong,address,road_address,district,lat,lng,builder,units,completion,layout," +
  "max_floor,parking_ratio,floor_area_ratio,exclusive_ratio,energy_grade,heating,corridor_type,heat_fuel,avg_maintenance_cost,maint_heat,maint_hotwater,maint_gas,maint_elec,maint_water,primary_direction,floors,has_pool," +
  "is_regulated,dsr40pass," +
  "discount_pct,loan_free,balcony_free,cashback,benefits," +
  "view,sunlight,noise,noxious,noxious_dist," +
  "air_quality,crime_safety_grade," +
  "transit_dev,dev_dist,city_dev,industry_dev," +
  "naver_nearby_median,naver_nearby_avg,naver_jeonse_rate,naver_sell_count,naver_jeonse_count," +
  "naver_wolse_count,naver_build_year,naver_avg_floor,naver_school_walk_min,naver_nearby_count," +
  "elec_usage_kwh,gas_usage_mj,energy_collected_at," +
  "competition_rate,competition_supply,competition_applicants";

// snake_case → camelCase 변환
/**
 * @param {Record<string, unknown>} row
 * @returns {FlatRow}
 */
function toCamel(row) {
  /** @type {Record<string, string>} */
  const map = {
    road_address: "roadAddress", max_floor: "maxFloor", parking_ratio: "parkingRatio",
    floor_area_ratio: "floorAreaRatio", exclusive_ratio: "exclusiveRatio",
    energy_grade: "energyGrade", has_pool: "hasPool", is_regulated: "isRegulated",
    corridor_type: "corridorType", heat_fuel: "heatFuel",
    avg_maintenance_cost: "avgMaintenanceCost",
    maint_heat: "maintHeat", maint_hotwater: "maintHotwater",
    maint_gas: "maintGas", maint_elec: "maintElec", maint_water: "maintWater",
    primary_direction: "primaryDirection",
    discount_pct: "discountPct", loan_free: "loanFree", balcony_free: "balconyFree",
    noxious_dist: "noxiousDist",
    air_quality: "airQuality", crime_safety_grade: "crimeSafetyGrade",
    transit_dev: "transitDev", dev_dist: "devDist",
    city_dev: "cityDev", industry_dev: "industryDev",
    naver_nearby_median: "naverNearbyMedian", naver_nearby_avg: "naverNearbyAvg",
    naver_jeonse_rate: "naverJeonseRate", naver_sell_count: "naverSellCount",
    naver_jeonse_count: "naverJeonseCount", naver_wolse_count: "naverWolseCount",
    naver_build_year: "naverBuildYear", naver_avg_floor: "naverAvgFloor",
    naver_school_walk_min: "naverSchoolWalkMin", naver_nearby_count: "naverNearbyCount",
    elec_usage_kwh: "elecUsageKwh", gas_usage_mj: "gasUsageMj",
    energy_collected_at: "energyCollectedAt",
    competition_rate: "competitionRate", competition_supply: "competitionSupply",
    competition_applicants: "competitionApplicants",
  };
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(row)) out[map[k] || k] = v;
  return /** @type {FlatRow} */ (out);
}

/** VIEW `apartments_flat` 이 내는 부채비율 칸(마이그 20261031000000 `b.debt_ratio AS "builderDebtRatio"` 등 — 그 전 VIEW 도 같은 이름) */
const VIEW_BUILDER_COLS = /** @type {const} */ (["builderDebtRatio", "builderCreditGrade", "hugGuarantee"]);

/**
 * 화면(apartments_flat VIEW)에 실제로 있는 id 집합 + (묶음 VIEW 면) 카드 id → 재료 행 id · 카드 세대수. 실패하면 null (호출처가 fail-open).
 *
 * 조용히 전체를 세면 감사 수치가 화면과 어긋난 채 초록불이 된다 — 실패는 로그로 드러낸다.
 *
 * @param {any} sb
 * @param {string | null | undefined} regionFilter
 * 세션679: 부채비율 칸(`VIEW_BUILDER_COLS`)도 VIEW 에서 같이 읽어 `builderOf`(카드 id → 그 칸들)로 낸다 — 칸이 없으면 null(옛 길).
 * @returns {Promise<{ ids: Set<unknown>, materialOf: Map<unknown, unknown>, unitsOf: Map<unknown, unknown>, builderOf: Map<unknown, Record<string, unknown>> | null } | null>}
 */
async function fetchViewIds(sb, regionFilter) {
  /** @param {string} cols */
  const run = (cols) => fetchAllFromTable(sb, "apartments_flat", cols, regionFilter ? "region" : null, regionFilter ?? null);
  try {
    // 세션635 다: 묶음 VIEW 는 카드 id(대표)로 내지만 파생표·가격은 재료 행(materialId)에서, 세대수는 묶음 세대수(D7)를 쓴다.
    //   VIEW 적용 전(또는 되돌린 날)엔 materialId 칸이 없어 칸 없음 오류(42703) → 빼고 처음부터 한 번 더(지금과 같은 동작).
    //   세션679: 부채비율 칸도 같은 규칙 — 칸 없음 오류에 그 칸 이름이 있으면 그 칸들만 빼고 처음부터 다시(옛 길 = builders 붙이기).
    /** @type {Record<string, unknown>[]} */
    let rows = [];
    let bundled = true;
    let withBuilder = true;
    for (;;) {
      const cols = ["id", ...(bundled ? ["materialId", "units"] : []), ...(withBuilder ? VIEW_BUILDER_COLS : [])];
      try {
        rows = await run(cols.join(", "));
        break;
      } catch (err) {
        const m = String(err instanceof Error ? err.message : err);
        if (withBuilder && VIEW_BUILDER_COLS.some((c) => m.includes(c))) {
          log(PHASE, "  apartments_flat 에 부채비율 칸 없음 — 원표 builder 이름으로 builders 를 붙인다");
          withBuilder = false;
        } else if (bundled && m.includes("materialId")) {
          log(PHASE, "  apartments_flat 에 materialId 칸 없음(묶음 VIEW 적용 전) — 카드 id 로 붙인다");
          bundled = false;
        } else throw err;
      }
    }
    if (!rows.length) {
      logError(PHASE, "apartments_flat 에서 id 를 0건 받았습니다 — 모수 보정을 건너뜁니다.");
      return null;
    }
    /** @type {Map<unknown, unknown>} */
    const materialOf = new Map();
    /** @type {Map<unknown, unknown>} */
    const unitsOf = new Map();
    if (bundled) {
      for (const r of rows) {
        materialOf.set(r.id, r.materialId ?? r.id);
        unitsOf.set(r.id, r.units ?? null);
      }
    }
    /** @type {Map<unknown, Record<string, unknown>> | null} */
    const builderOf = withBuilder ? new Map(rows.map((r) => [r.id, Object.fromEntries(VIEW_BUILDER_COLS.map((c) => [c, r[c] ?? null]))])) : null;
    return { ids: new Set(rows.map((r) => r.id)), materialOf, unitsOf, builderOf };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logError(PHASE, `apartments_flat id 조회 실패(${msg}) — 모수 보정을 건너뜁니다.`);
    return null;
  }
}

/**
 * VIEW 에 있는 행만 남긴다. viewIds 가 null 이면(조회 실패) 전체 유지 = fail-open.
 *
 * @param {FlatRow[]} rows
 * @param {Set<unknown> | null} viewIds
 * @returns {FlatRow[]}
 */
export function filterToViewRows(rows, viewIds) {
  if (!viewIds) return rows;
  return rows.filter((r) => viewIds.has(r.id));
}

/**
 * VIEW `latest_regions` 의 **컬럼별 최신 non-null** 을 자바스크립트로 재현한다 (세션 504).
 *
 * VIEW 본문(20260804000000 L43-57)이 하는 일과 같아야 한다:
 * ```sql
 * SELECT region,
 *   (array_agg(col ORDER BY recorded_at DESC) FILTER (WHERE col IS NOT NULL))[1] AS col, ...
 * FROM regions WHERE gu IS NULL GROUP BY region
 * ```
 *
 * ⚠️ 왜 "최신 행 하나" 가 아닌가 — regions 는 여러 수집기가 시점을 달리해 채운다.
 * 인구(매월 5일)가 새 `recorded_at` 행을 자기 컬럼만 넣고 만들면, 그 행의 다른 컬럼은 NULL 이다.
 * 최신 행 하나만 보면 그 NULL 을 "값 없음" 으로 읽어 **멀쩡한 데이터를 0% 로 오판**한다
 * (세션 391 이 VIEW 를 이 방식으로 고친 이유이고, 이 재현만 5개월 뒤처져 있었다).
 *
 * @param {Record<string, unknown>[]} regionRows regions 테이블 행 (gu 포함 전체)
 * @param {string[]} cols 스네이크케이스 컬럼명
 * @returns {Map<unknown, Record<string, unknown>>} region → 컬럼별 최신 non-null 묶음
 */
export function pickLatestNonNullByRegion(regionRows, cols) {
  /** @type {Map<unknown, Record<string, unknown>>} */
  const byRegion = new Map();
  // 시도 레벨만 — VIEW 의 `WHERE gu IS NULL` 과 같다.
  const sidoRows = regionRows.filter((r) => r.gu == null);
  // recorded_at 내림차순으로 훑으며 각 컬럼의 **첫** non-null 을 채운다 = ORDER BY DESC 의 [1].
  sidoRows.sort((a, b) => String(b.recorded_at ?? "").localeCompare(String(a.recorded_at ?? "")));
  for (const r of sidoRows) {
    let acc = byRegion.get(r.region);
    if (!acc) { acc = {}; byRegion.set(r.region, acc); }
    for (const c of cols) {
      if (acc[c] == null && r[c] != null) acc[c] = r[c];
    }
  }
  return byRegion;
}

/**
 * 위 함수의 **시군구(gu) 판**. VIEW 의 `latest_regions_gu`(WHERE gu IS NOT NULL, GROUP BY region,gu)
 * 를 그대로 재현한다 — 키가 region 하나가 아니라 `region|gu` 라는 점만 다르다.
 *
 * 시도판과 따로 두는 이유: 시도 행과 시군구 행은 같은 테이블에 살지만 서로 다른 자료다. 공시가격은
 * 시도 행에 한 건도 없어서(라이브 실측 0행) 시도판으로 재면 100% NULL 이 나온다 — 데이터는 멀쩡한데
 * 감사만 0% 를 외치는, 세션 504 가 정정한 바로 그 착시가 재발한다.
 *
 * @param {Record<string, unknown>[]} regionRows regions 테이블 행 (시도+시군구 전체)
 * @param {string[]} cols 스네이크케이스 컬럼명
 * @returns {Map<string, Record<string, unknown>>} "region|gu" → 컬럼별 최신 non-null 묶음
 */
export function pickLatestNonNullByRegionGu(regionRows, cols) {
  /** @type {Map<string, Record<string, unknown>>} */
  const byGu = new Map();
  const guRows = regionRows.filter((r) => r.gu != null);
  guRows.sort((a, b) => String(b.recorded_at ?? "").localeCompare(String(a.recorded_at ?? "")));
  for (const r of guRows) {
    const key = `${r.region}|${r.gu}`;
    let acc = byGu.get(key);
    if (!acc) { acc = {}; byGu.set(key, acc); }
    for (const c of cols) {
      if (acc[c] == null && r[c] != null) acc[c] = r[c];
    }
  }
  return byGu;
}

// 관련 테이블 merge (apartment_id 또는 name 기준)
/**
 * @param {FlatRow[]} aptRows
 * @param {Record<string, unknown>[]} relatedRows
 * @param {string} joinKey
 * @param {string} targetKey
 * @param {Record<string, string>} colMap
 * @param {(apt: FlatRow) => unknown} [keyOf] 조인 열쇠(세션635 다 — 묶음 VIEW 면 재료 행 id). 기본 = apt[targetKey]
 */
function mergeRelated(aptRows, relatedRows, joinKey, targetKey, colMap, keyOf = (/** @type {FlatRow} */ apt) => apt[targetKey]) {
  /** @type {Map<unknown, Record<string, unknown>>} */
  const lookup = new Map();
  for (const r of relatedRows) lookup.set(r[joinKey], r);
  for (const apt of aptRows) {
    const rel = lookup.get(keyOf(apt));
    if (!rel) continue;
    for (const [src, dst] of Object.entries(colMap)) apt[dst] = rel[src];
  }
}

/** 신뢰도 거울 식이 "판정 범위"로 세는 비교 범위 — VIEW `ts.cmp_scope IN ('complex', 'dong_peer')` 와 같다 */
const RELIABILITY_JUDGED_SCOPES = new Set(["complex", "dong_peer"]);

/** 채울 수 있는 6항의 만점(15+12+12+10+8+10) — 나머지 33점은 gatedPoints */
const FILLABLE_MAX = 67;

/**
 * 거울 식 중 우리가 채울 수 있는 6항(0~67) — 세션568.
 * @param {FlatRow} apt
 * @returns {number}
 */
export function fillablePoints(apt) {
  return (
    (Number(apt.price) > 0 ? 15 : 0) +
    (Number(apt.hospital) > 0 ? 12 : 0) +
    (apt.schoolScore != null ? 12 : 0) +
    (apt.busStopNames != null ? 10 : 0) +
    (apt.popGrowth != null ? 8 : 0) +
    ((typeof apt.units === "number" && apt.units > 1) ? 10 : 0)
  );
}

/**
 * 거래·공시가 있어야 생기는 3항이 채워졌나 — 점수(gatedPoints)와 개수(computeAudit gatedCounts)가 같은 조건을 쓴다.
 * @param {FlatRow} apt
 * @returns {{ cmp: boolean, jeonse: boolean, debt: boolean }}
 */
function gatedFlags(apt) {
  return {
    cmp: RELIABILITY_JUDGED_SCOPES.has(/** @type {string} */ (apt.cmpScope)),
    jeonse: apt.complexJeonseRate != null,
    debt: apt.builderDebtRatio != null,
  };
}

/**
 * 거울 식 중 거래·공시가 있어야 생기는 3항(0~33) — 세션568.
 * @param {FlatRow} apt
 * @returns {number}
 */
export function gatedPoints(apt) {
  const g = gatedFlags(apt);
  return (g.cmp ? 15 : 0) + (g.jeonse ? 10 : 0) + (g.debt ? 8 : 0);
}

/**
 * VIEW `apartments_flat."dataReliability"`(마이그 20261007000000) 식의 JS 거울 — 항 하나씩 짝.
 *   VIEW 항 ↔ 거울 칸: p.price > 0 ↔ price · i.hospital > 0 ↔ hospital · sc.school_score ↔ schoolScore ·
 *   t.bus_stop_names ↔ busStopNames · b.debt_ratio ↔ builderDebtRatio · r.pop_growth ↔ popGrowth ·
 *   ts.cmp_scope ↔ cmpScope · ts.complex_jeonse_rate ↔ complexJeonseRate · a.units > 1 ↔ units (합 100).
 *   세션609 정정 전엔 nearbyMedian 15 를 두 번 세고 price 항이 없었다(재검사 🟢 · 보완 보고 4).
 *   항은 두 묶음(fillablePoints 67 + gatedPoints 33)에 나뉘어 있다(세션568 · 아침 브리핑이 둘을 따로 적는다).
 *   VIEW 식을 바꾸면 그 두 함수도 같이 바꾼다 — 시험 = data-audit.test.mjs "computeReliabilityMirror".
 * @param {FlatRow} apt
 * @returns {number}
 */
export function computeReliabilityMirror(apt) {
  return Math.max(0, Math.min(100, fillablePoints(apt) + gatedPoints(apt)));
}

/**
 * @param {import("@supabase/supabase-js").SupabaseClient} sb
 * @param {string | null} regionFilter
 * @returns {Promise<FlatRow[]>}
 */
export async function fetchAllFromView(sb, regionFilter) {
  // 1. apartments 메인 테이블
  log(PHASE, "  apartments 테이블 조회...");
  const rawApts = await fetchAllFromTable(sb, "apartments", APT_COLS, regionFilter ? "region" : null, regionFilter);

  // 세션 504 — 모수를 **화면과 같게** 맞춘다.
  //
  // 이 함수 이름은 fetchAllFromView 지만 실제로 읽는 건 `apartments` 테이블(2,635행)이고,
  // 손님 화면이 쓰는 건 `apartments_flat` VIEW(2,043행, dedup 후)다. 차이 592곳은 화면에 없다.
  // 그런데 그 592곳이 **오히려 더 잘 채워져 있어** 감사가 실제 화면보다 후하게 나왔다:
  //   noxious_dist        1934/2635 = 73.4%  vs  화면 1363/2043 = 66.7%
  //   crime_safety_grade  1945/2635 = 73.8%  vs  화면 1366/2043 = 66.9%
  // 감사는 "손님이 보는 화면의 빈칸" 을 재는 도구이므로 화면에 없는 단지를 세면 안 된다.
  const view = await fetchViewIds(sb, regionFilter);
  const viewIds = view ? view.ids : null;
  const apts = filterToViewRows(rawApts.map(toCamel), viewIds);
  // 세션635 다: 묶음 VIEW 는 파생표·가격을 재료 행에서 붙이고 세대수는 묶음 세대수(D7)다 — 감사도 같은 열쇠·같은 값으로.
  //   VIEW 적용 전엔 materialOf·unitsOf 가 비어 지금과 같다(자기 id · 자기 세대수).
  /** @param {FlatRow} a */
  const joinOf = (a) => view?.materialOf.get(a.id) ?? a.id;
  if (view) for (const a of apts) if (view.unitsOf.has(a.id)) a.units = /** @type {number | undefined} */ (view.unitsOf.get(a.id) ?? undefined);
  log(
    PHASE,
    viewIds
      ? `  apartments: ${apts.length}건 (VIEW 기준 — 화면 밖 ${rawApts.length - apts.length}건 제외)`
      : `  apartments: ${apts.length}건 ⚠️ VIEW id 조회 실패로 테이블 전체를 셉니다(모수가 화면보다 큼)`,
  );

  const aptIds = apts.map(a => a.id);
  if (aptIds.length === 0) return apts;

  // 2~8. 관련 테이블 병렬 쿼리
  log(PHASE, "  관련 테이블 7개 병렬 조회...");
  const [prices, infra, schools, transport, builders, regions, tradeStats] = await Promise.all([
    fetchAllFromTable(sb, "prices", "id,apartment_id,area,price,pp", null, null),
    fetchAllFromTable(sb, "infra", "apartment_id,hospital,mart,conv,cafe,culture,bank,pharmacy,park,hospital_dist,mart_dist,conv_dist,cafe_dist,culture_dist,bank_dist,pharmacy_dist,park_dist,subway_dist,nearby_facilities,emergency,emergency_dist,emergency_name,emergency_type", null, null),
    fetchAllFromTable(sb, "schools", "apartment_id,school_score,school_grade,nearby_schools", null, null),
    fetchAllFromTable(sb, "transport", "apartment_id,subway_dist,bus_routes,ic_dist,ktx_dist,subway_name,subway_lines,bus_stop_names", null, null),
    fetchAllFromTable(sb, "builders", "name,debt_ratio,credit_grade,hug_guarantee", null, null),
    fetchAllFromTable(sb, "regions", "id,region,gu,recorded_at,pop_growth,supply_ratio,net_migration,housing_supply_level,price_index,avg_price_sqm,new_supply,initial_sale_rate,land_cost_ratio,housing_price", null, null),
    fetchAllFromTable(sb, "trade_stats", "apartment_id,nearby_median,recent_trades_6m,pir,psr,avg_floor,nearby_build_year,floor_range,price_by_area,rent_by_area,jeonse_by_area,price_by_floor,cancel_ratio_6m,cmp_scope,complex_jeonse_rate", null, null),
  ]);

  // merge prices (latest per apartment — prices 테이블은 시계열, 최신 1건만)
  const latestPrices = new Map();
  for (const p of prices) {
    if (!latestPrices.has(p.apartment_id)) latestPrices.set(p.apartment_id, p);
  }
  for (const apt of apts) {
    const p = latestPrices.get(joinOf(apt));
    if (!p) continue;
    apt.area = p.area;
    apt.price = p.price;
    apt.pp = p.pp;
  }

  // merge infra
  mergeRelated(apts, infra, "apartment_id", "id", {
    hospital: "hospital", mart: "mart", conv: "conv", cafe: "cafe",
    culture: "culture", bank: "bank", pharmacy: "pharmacy", park: "park",
    hospital_dist: "hospitalDist", mart_dist: "martDist", conv_dist: "convDist",
    cafe_dist: "cafeDist", culture_dist: "cultureDist", bank_dist: "bankDist",
    pharmacy_dist: "pharmacyDist", park_dist: "parkDist", subway_dist: "subwayDist",
    nearby_facilities: "nearbyFacilities",
    emergency: "emergency", emergency_dist: "emergencyDist",
    emergency_name: "emergencyName", emergency_type: "emergencyType",
  }, joinOf);

  // merge schools
  mergeRelated(apts, schools, "apartment_id", "id", {
    school_score: "schoolScore", school_grade: "schoolGrade", nearby_schools: "nearbySchools",
  }, joinOf);

  // merge transport (subwayDist: transport 우선, 없으면 infra에서 이미 설정됨)
  for (const t of transport) {
    const apt = apts.find((/** @type {FlatRow} */ a) => joinOf(a) === t.apartment_id);
    if (!apt) continue;
    if (t.subway_dist != null) apt.subwayDist = t.subway_dist;
    apt.busRoutes = t.bus_routes;
    apt.icDist = t.ic_dist;
    apt.ktxDist = t.ktx_dist;
    apt.subwayName = t.subway_name;
    apt.subwayLines = t.subway_lines;
    apt.busStopNames = t.bus_stop_names;
  }

  // merge builders — 세션679(BACKLOG A-27): VIEW 가 낸 부채비율 칸을 그대로 쓴다. VIEW 는 공고 대표사로 builders 를
  //   잇는데(마이그 20261031000000) 원표 builder 로 다시 붙이면 공동 시공 단지의 채움률·신뢰도가 화면과 어긋난다.
  //   그 칸을 못 읽은 날(칸 없음 — fetchViewIds)만 옛 길(원표 builder 이름으로 builders 붙이기).
  if (view?.builderOf) {
    for (const apt of apts) {
      const b = view.builderOf.get(apt.id);
      if (!b) continue;
      for (const k of VIEW_BUILDER_COLS) apt[k] = b[k];
    }
  } else {
    mergeRelated(apts, builders, "name", "builder", {
      debt_ratio: "builderDebtRatio", credit_grade: "builderCreditGrade", hug_guarantee: "hugGuarantee",
    });
  }

  // merge regions — VIEW latest_regions 재현: gu IS NULL 시도 레벨 + **컬럼별 최신 non-null**
  //
  // ⚠️ 세션 504 정정. 여기는 원래 "recorded_at 이 가장 큰 행 하나" 를 골랐다. 그런데 VIEW 는
  // 세션 391 에서 이미 컬럼별 최신 non-null 로 바뀌었고(array_agg ... FILTER ... [1]),
  // 이 재현 코드만 따라가지 않아 **감사가 VIEW 를 잘못 재고 있었다.**
  //
  // 실측(2026-08-08): regions 최신 행은 2026-06-01 인데 그 행의 6개 컬럼이 전부 NULL 이라
  // 감사는 housing_supply_level·price_index·avg_price_sqm·new_supply·initial_sale_rate·
  // land_cost_ratio 를 **전부 0/17** 로 봤다. 같은 시각 VIEW 실측은 **17/17**(예: 서울 93.9).
  // 그 거짓 0% 를 monitor ⑥(checkViewRegionStale)이 "VIEW 회귀" 로 경보했다 —
  // 있지도 않은 사고를 쫓게 만드는 신호였다([[tool-output-illusion-guard]] 의 자기 도구 버전).
  //
  // VIEW 와 이 재현이 어긋나면 감사 전체가 거짓이 되므로, 방식을 VIEW 와 **글자 그대로 같게** 둔다.
  const REGION_MERGE_COLS = /** @type {const} */ ([
    ["pop_growth", "popGrowth"],
    ["supply_ratio", "supplyRatio"],
    ["net_migration", "netMigration"],
    ["housing_supply_level", "housingSupplyLevel"],
    ["price_index", "priceIndex"],
    ["avg_price_sqm", "avgPriceSqm"],
    ["new_supply", "newSupply"],
    ["initial_sale_rate", "initialSaleRate"],
    ["land_cost_ratio", "landCostRatio"],
  ]);
  const regionLookup = pickLatestNonNullByRegion(regions, REGION_MERGE_COLS.map(([snake]) => snake));
  for (const apt of apts) {
    const r = regionLookup.get(apt.region);
    if (!r) continue;
    for (const [snake, camel] of REGION_MERGE_COLS) {
      apt[camel] = r[snake] ?? null;
    }
  }

  // merge regions (시군구) — VIEW latest_regions_gu 재현 (세션 505).
  // 공시가격은 시도 행에 없고 시군구 행에만 있어서 위 시도 merge 로는 절대 안 붙는다.
  //
  // ⚠️ 조인 키는 `viewJoinGu` 하나로만 만든다(세션550) — VIEW 의
  //    `rg.gu = CASE WHEN a.region = '세종' THEN '세종시' ELSE a.gu END` 의 거울.
  //    세종 단지는 apartments.gu 가 NULL 인데 regions 키는 '세종시' 라, 예전 `${apt.region}|${apt.gu}`
  //    는 세종 35곳을 영영 못 붙여 이 감사가 housingPrice 채움을 35 적게 셌다.
  const REGION_GU_MERGE_COLS = /** @type {const} */ ([
    ["housing_price", "housingPrice"],
  ]);
  const regionGuLookup = pickLatestNonNullByRegionGu(regions, REGION_GU_MERGE_COLS.map(([snake]) => snake));
  for (const apt of apts) {
    // FlatRow 의 gu 는 unknown(인덱스 시그니처) — [[typescript-patterns]] §9 의 parenthesized cast.
    const rg = regionGuLookup.get(
      `${apt.region}|${viewJoinGu(apt.region, /** @type {string | null | undefined} */ (apt.gu))}`,
    );
    for (const [snake, camel] of REGION_GU_MERGE_COLS) {
      apt[camel] = rg?.[snake] ?? null;
    }
  }

  // merge trade_stats
  mergeRelated(apts, tradeStats, "apartment_id", "id", {
    nearby_median: "nearbyMedian", recent_trades_6m: "recentTrades6m",
    pir: "pir", psr: "psr",
    avg_floor: "avgFloor", nearby_build_year: "nearbyBuildYear", floor_range: "floorRange",
    price_by_area: "priceByArea", rent_by_area: "rentByArea",
    jeonse_by_area: "jeonseByArea", price_by_floor: "priceByFloor",
    cancel_ratio_6m: "cancelRatio6m",
    // 세션609: VIEW 신뢰도 식(20261007000000)이 새 비교 칸을 센다 — 거울도 같은 칸을 받아야 한다
    cmp_scope: "cmpScope", complex_jeonse_rate: "complexJeonseRate",
  }, joinOf);

  // dataReliability 계산 (VIEW의 SQL 로직 재현 — 식은 computeReliabilityMirror 한 곳)
  for (const apt of apts) {
    apt.dataReliability = computeReliabilityMirror(apt);
  }

  log(PHASE, `  merge 완료: ${apts.length}건`);
  return apts;
}

// ── CLI 인자 파싱 ────────────────────────────────────────────
/**
 * @returns {{ json: boolean, region: string | null }}
 */
function parseArgs() {
  const args = process.argv.slice(2);
  /** @type {{ json: boolean, region: string | null }} */
  const flags = { json: false, region: null };
  for (const arg of args) {
    if (arg === "--json") flags.json = true;
    else if (arg.startsWith("--region=")) flags.region = arg.slice("--region=".length);
  }
  return flags;
}

// ── 메인 ─────────────────────────────────────────────────────
async function main() {
  const flags = parseArgs();
  const sb = getSupabase();

  // 전체 데이터 조회
  const rows = await fetchAllFromView(sb, flags.region);
  if (rows.length === 0) {
    log(PHASE, "대상 아파트 없음, 종료");
    return;
  }

  log(PHASE, `${rows.length}건 조회 완료${flags.region ? ` (지역: ${flags.region})` : ""}`);

  // 감사 계산
  const audit = computeAudit(rows);

  if (flags.json) {
    // JSON 출력 (집계 통계만, 아파트 이름/주소 등 PII 미포함)
    const output = {
      timestamp: new Date().toISOString(),
      totalApartments: audit.total,
      avgReliability: audit.avgReliability,
      // ⚠️ 착시 경고 (세션446): 아래 필드들은 값이 sentinel(측정 반경 밖 = 정상 데이터)일 때
      //   미수집으로 집계됨. 이 필드의 낮은 채움률은 silent fail 이 아니라 "유의미하게 가까운 값"
      //   비율이다. 0%/저채움을 사고로 단정하기 전 base 테이블 직독 교차 의무
      //   (.claude/rules/meta/tool-output-illusion-guard.md).
      _maskedFields: MASKED_DEFAULTS,
      categories: audit.categories,
      fields: Object.fromEntries(
        Object.entries(audit.fields).map(([k, v]) => [k, { filled: v.filled, missing: v.missing }])
      ),
      regions: audit.regions,
    };
    process.stdout.write(JSON.stringify(output, null, 2) + "\n");
  } else {
    printReport(audit);
  }
}

// CLI 직접 실행 시에만 main() 호출 (테스트 환경 보호)
const isCLI = !!process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() ?? "");
if (isCLI) main().catch(err => { logError(PHASE, err instanceof Error ? err.message : String(err)); process.exit(1); });
