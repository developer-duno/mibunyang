// @ts-check
/**
 * data-audit.mjs 테스트 — null 판정, 감사 계산 검증
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";

// Supabase 연결 방지 — importOriginal 없이 필요한 것만 re-export
//
// ⚠️ `viewJoinGu` 는 **진짜 구현을 그대로 쓴다**(vi.fn() 스텁이 아니다). 이 파일의 시군구 merge
//    테스트가 검증하려는 것이 바로 그 매핑이라, 스텁으로 덮으면 가드가 껍데기가 된다(세션550).
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return {
    loadEnv: vi.fn(),
    getSupabase: vi.fn(),
    log: vi.fn(),
    logError: vi.fn(),
    sleep: vi.fn(),
    createReporter: vi.fn(() => ({ success: vi.fn(), fail: vi.fn(), skip: vi.fn(), summary: vi.fn() })),
    viewJoinGu: orig.viewJoinGu,
  };
});

const { isFieldNull, computeAudit, AUDIT_FIELDS, fetchAllFromView, pickLatestNonNullByRegion, pickLatestNonNullByRegionGu, filterToViewRows, computeReliabilityMirror, fillablePoints, gatedPoints } = await import("./data-audit.mjs");

// 팩토리: 모든 필드가 채워진 아파트 행
function createFullRow(overrides = {}) {
  return {
    id: "ah-100", name: "테스트아파트", region: "서울", gu: "강남구", dong: "역삼동",
    address: "서울시 강남구", roadAddress: "테헤란로 1", district: "역삼1", lat: 37.5, lng: 127.0,
    builder: "삼성물산", units: 500, completion: "202601", layout: "3룸",
    area: 84, price: 50000, pp: 1800,
    maxFloor: 25, parkingRatio: 1.2, floorAreaRatio: 250, exclusiveRatio: 78,
    energyGrade: 2, heating: "지역난방", corridorType: "계단식", heatFuel: "도시가스",
    avgMaintenanceCost: 15, primaryDirection: "남향", floors: "15-25", hasPool: false,
    maintHeat: 10, maintHotwater: 8, maintGas: 5, maintElec: 12, maintWater: 3,
    isRegulated: false, dsr40pass: true,
    discountPct: 5, loanFree: true, balconyFree: true, cashback: 500, benefits: ["발코니무료"],
    hospital: 3, mart: 2, conv: 5, cafe: 8, culture: 1, bank: 4, pharmacy: 3, park: 2,
    hospitalDist: 300, martDist: 200, convDist: 100, cafeDist: 150, cultureDist: 800,
    bankDist: 250, pharmacyDist: 180, parkDist: 400, nearbyFacilities: ["스타벅스"],
    subwayDist: 500, busRoutes: 12, icDist: 5, ktxDist: 30, subwayName: "역삼역", subwayLines: ["2호선"], busStopNames: ["역삼동"],
    schoolScore: 72, schoolGrade: "A", nearbySchools: [{ name: "역삼초" }],
    builderDebtRatio: 180, builderCreditGrade: "A+", hugGuarantee: true,
    nearbyMedian: 45000, recentTrades6m: 15, jeonseRate: 62, pir: 8.5, psr: 0.9,
    avgFloor: 12, nearbyBuildYear: 2018, floorRange: "3-25",
    priceByArea: [{ area: 84, price: 50000 }], rentByArea: [{ area: 84, rent: 3000 }],
    jeonseByArea: [{ area: 84, jeonse: 30000 }], priceByFloor: [{ floor: 10, price: 50000 }],
    naverNearbyMedian: 44000, naverNearbyAvg: 45000, naverJeonseRate: 60,
    naverSellCount: 5, naverJeonseCount: 3, naverWolseCount: 2,
    naverBuildYear: 2018, naverAvgFloor: 11, naverSchoolWalkMin: 8, naverNearbyCount: 20,
    view: "한강뷰", sunlight: "남향", noise: 45, noxious: ["고압선"], noxiousDist: 500,
    transitDev: "GTX-A", devDist: 2.5, cityDev: "마곡지구", industryDev: "판교테크노밸리",
    elecUsageKwh: 65000, gasUsageMj: 180000, energyCollectedAt: "2026-03-26T00:00:00Z",
    competitionRate: 3.5, competitionSupply: 200, competitionApplicants: 700,
    cancelRatio6m: 2.5,
    popGrowth: 1.2, supplyRatio: 95, netMigration: 500,
    priceIndex: 102, avgPriceSqm: 850, newSupply: 5000, initialSaleRate: 95, landCostRatio: 55,
    // ⚠️ 채점이 읽는 값은 `annual.pm25`(3년 평균)다. 최상위 pm25 는 실시간 값이라
    //    그것만 있으면 감사는 "미수집"으로 센다(세션561). 이 픽스처는 "전부 채워진 행"
    //    이어야 하므로 실제 운영 데이터와 같은 모양(annual 포함)으로 둔다.
    airQuality: { pm25: 15, pm10: 30, grade: "좋음", station: "강남구", annual: { pm25: 17.4, pm10: 33, o3: 0.032, years: 3 } },
    crimeSafetyGrade: 2, emergency: 3, emergencyDist: 800,
    emergencyName: "강남세브란스병원", emergencyType: "지역응급의료센터",
    dataReliability: 85,
    ...overrides,
  };
}

// ── isFieldNull 테스트 ───────────────────────────────────────
describe("isFieldNull", () => {
  // 이 테스트가 검증하는 것: 기본 null/undefined 판정
  it("null/undefined → true", () => {
    expect(isFieldNull("name", null)).toBe(true);
    expect(isFieldNull("name", undefined)).toBe(true);
  });

  // 이 테스트가 검증하는 것: 정상 값은 false
  it("채워진 값 → false", () => {
    expect(isFieldNull("name", "테스트")).toBe(false);
    expect(isFieldNull("price", 50000)).toBe(false);
    expect(isFieldNull("isRegulated", false)).toBe(false);
  });

  // 이 테스트가 검증하는 것: 빈 배열 = null
  it("빈 배열 → true, 채워진 배열 → false", () => {
    expect(isFieldNull("benefits", [])).toBe(true);
    expect(isFieldNull("benefits", ["발코니무료"])).toBe(false);
    expect(isFieldNull("noxious", [])).toBe(true);
    expect(isFieldNull("priceByArea", [])).toBe(true);
    expect(isFieldNull("priceByArea", [{ area: 84 }])).toBe(false);
  });

  // 이 테스트가 검증하는 것: COALESCE 기본값 마스킹
  it("COALESCE 기본값 → true", () => {
    expect(isFieldNull("subwayDist", 9999)).toBe(true);
    expect(isFieldNull("icDist", 99)).toBe(true);
    expect(isFieldNull("ktxDist", 99)).toBe(true);
  });

  // 이 테스트가 검증하는 것: 실제 값은 기본값이 아님
  it("COALESCE 필드에 실제 값 → false", () => {
    expect(isFieldNull("subwayDist", 500)).toBe(false);
    expect(isFieldNull("icDist", 3)).toBe(false);
  });

  // 이 테스트가 검증하는 것: units 특수 케이스
  it("units <= 1 → true, units > 1 → false", () => {
    expect(isFieldNull("units", 0)).toBe(true);
    expect(isFieldNull("units", 1)).toBe(true);
    expect(isFieldNull("units", 500)).toBe(false);
  });

  // 이 테스트가 검증하는 것: 영구 미수집 필드
  it("영구 미수집 필드 (quakeDesign, greenBldg) → 항상 true", () => {
    expect(isFieldNull("quakeDesign", true)).toBe(true);
    expect(isFieldNull("greenBldg", "녹색1등급")).toBe(true);
  });
});

// ── computeAudit 테스트 ──────────────────────────────────────
describe("computeAudit", () => {
  // 이 테스트가 검증하는 것: 빈 입력 처리
  it("빈 배열 → total=0, 카테고리 비어있음", () => {
    const audit = computeAudit([]);
    expect(audit.total).toBe(0);
    expect(Object.keys(audit.categories)).toHaveLength(0);
  });

  // 이 테스트가 검증하는 것: 정상 데이터 감사 계산
  it("전체 필드 채워진 행 → 높은 커버리지", () => {
    const rows = [createFullRow(), createFullRow({ region: "부산" })];
    const audit = computeAudit(rows);

    expect(audit.total).toBe(2);
    expect(audit.avgReliability).toBe(85);

    // core 카테고리: 모든 필드 채움
    expect(audit.categories.core.rate).toBe(100);
    expect(audit.categories.price.rate).toBe(100);
    // building: energyGrade 영구 미수집(PERMANENT_NULL, 세션 358) → 12필드 중 11필드만 채움 = 91.7%
    expect(audit.categories.building.rate).toBeCloseTo(91.7, 0);

    // 지역별
    expect(audit.regions["서울"].apartments).toBe(1);
    expect(audit.regions["부산"].apartments).toBe(1);
  });

  // 이 테스트가 검증하는 것: null 필드가 있는 행의 감사
  it("일부 null 필드 → 커버리지 반영", () => {
    const row = createFullRow({
      energyGrade: null,
      parkingRatio: null,
      naverNearbyMedian: null,
      naverJeonseRate: null,
      benefits: [],
    });
    const audit = computeAudit([row]);

    // building: 12개 중 2개 null → ~83% (세션 258: maint 5필드 → maintenance 카테고리 분리)
    expect(audit.categories.building.rate).toBeGreaterThanOrEqual(80);

    // 필드별 상세
    expect(audit.fields["building.energyGrade"].missing).toBe(1);
    expect(audit.fields["building.parkingRatio"].missing).toBe(1);
    expect(audit.fields["building.maxFloor"].filled).toBe(1);
  });
});

// ── AUDIT_FIELDS 구조 테스트 ─────────────────────────────────
describe("AUDIT_FIELDS", () => {
  // 이 테스트가 검증하는 것: 19개 카테고리 정의 (17 기존 + air + safety, 세션 262)
  it("19개 카테고리 존재", () => {
    expect(Object.keys(AUDIT_FIELDS)).toHaveLength(19);
  });

  // 이 테스트가 검증하는 것: 각 카테고리에 collector와 fields 존재
  it("모든 카테고리에 collector + fields 존재", () => {
    for (const [cat, def] of Object.entries(AUDIT_FIELDS)) {
      expect(def.collector, `${cat}.collector 누락`).toBeTruthy();
      expect(def.fields.length, `${cat}.fields 비어있음`).toBeGreaterThan(0);
    }
  });

  // 이 테스트가 검증하는 것: maintenance 카테고리 신규 (세션 258 — building에서 maint 5필드 분리)
  it("maintenance 카테고리에 collector + maint 5필드", () => {
    const m = AUDIT_FIELDS.maintenance;
    expect(m.collector).toBe("collect-maintenance");
    expect(m.fields).toEqual(["maintHeat", "maintHotwater", "maintGas", "maintElec", "maintWater"]);
    // building에서 maint 필드 제거됐는지 — 이중 카운트 방지
    expect(AUDIT_FIELDS.building.fields).not.toContain("maintHeat");
  });

  // 이 테스트가 검증하는 것: air/safety 카테고리 신규 (세션 262 — 미감사 3필드 감사 편입)
  it("air/safety 카테고리에 collector + 신규 6필드", () => {
    expect(AUDIT_FIELDS.air.collector).toBe("collect-air-quality");
    expect(AUDIT_FIELDS.air.fields).toEqual(["airQuality"]);
    expect(AUDIT_FIELDS.safety.fields).toEqual([
      "crimeSafetyGrade", "emergency", "emergencyDist", "emergencyName", "emergencyType",
    ]);
  });

  // 세션648 — 구 전세가율(trade_stats.jeonse_rate)은 늘 null 이라 감사에 남으면 채움률 0%·NULL 급증 경보만 낸다.
  it("trade_stats 묶음에 jeonseRate(구 전세가율)가 없다 (세션648 폐지)", () => {
    expect(AUDIT_FIELDS.trade_stats.fields).toContain("nearbyMedian"); // 양성 앵커 — 묶음 자체는 남는다
    expect(AUDIT_FIELDS.trade_stats.fields).not.toContain("jeonseRate");
  });
});

// ── fetchAllFromView regions merge (세션 351 — fetch/merge 5컬럼 누락 회귀 가드) ──
// 테이블별 mock 응답을 반환하는 Supabase 빌더. fetchAllFromTable 이 이제 keyCol 커서
// (order/gt/limit)로 훑으므로 그 체인도 재현한다 — order/gt/limit 은 통과만 하고,
// 실제 결과는 range()/limit() 어느 쪽이 마지막에 불려도 같은 고정 result 를 낸다
// (테스트 픽스처가 전부 BATCH_SIZE 미만이라 페이지 1개로 끝나는 건 그대로).
/** @param {Record<string, Record<string, unknown>[]>} tableRows */
function makeMockSb(tableRows) {
  return {
    from(/** @type {string} */ table) {
      const rows = tableRows[table] ?? [];
      const result = { data: rows, error: null, count: rows.length };
      /** @type {any} */
      const builder = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        gt: () => builder,
        limit: () => Promise.resolve(result),
        range: () => Promise.resolve(result),
      };
      return builder;
    },
  };
}

describe("fetchAllFromView regions merge", () => {
  // 빈 관련 테이블 7종 (regions 만 케이스별로 덮어씀)
  const EMPTY_RELATED = {
    prices: [], infra: [], schools: [], transport: [], builders: [], trade_stats: [],
  };

  // 이 테스트가 검증하는 것: regions 5개 시장지표 컬럼이 apt 객체에 camelCase 로 merge 되는지
  // (L431 fetch + L491-493 merge 누락 버그 회귀 가드 — 누락 시 priceIndex 등이 undefined)
  it("regions 5개 시장지표 컬럼이 priceIndex 등으로 merge 됨", async () => {
    const sb = makeMockSb({
      apartments: [{ id: "ah-1", region: "서울" }],
      ...EMPTY_RELATED,
      regions: [{
        id: 1, region: "서울", gu: null, recorded_at: "2026-03-20",
        pop_growth: -0.8, supply_ratio: null, net_migration: -167,
        price_index: 232, avg_price_sqm: 16606, new_supply: 1158,
        initial_sale_rate: 100, land_cost_ratio: 59,
      }],
    });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows).toHaveLength(1);
    const apt = rows[0];
    expect(apt.priceIndex).toBe(232);
    expect(apt.avgPriceSqm).toBe(16606);
    expect(apt.newSupply).toBe(1158);
    expect(apt.initialSaleRate).toBe(100);
    expect(apt.landCostRatio).toBe(59);
    // 기존 3컬럼도 유지
    expect(apt.popGrowth).toBe(-0.8);
    expect(apt.netMigration).toBe(-167);
  });

  // 이 테스트가 검증하는 것: 시군구 행(gu non-null, price_index NULL)이 시도 행을 덮어쓰지 않음
  // (VIEW latest_regions 와 일치 — gu IS NULL 필터. 시군구 행이 먼저 와도 시도 값 보존)
  it("시군구 행이 먼저 와도 시도 행 값을 덮어쓰지 않음", async () => {
    const sb = makeMockSb({
      apartments: [{ id: "ah-1", region: "서울" }],
      ...EMPTY_RELATED,
      regions: [
        // 시군구 행이 배열 앞 — price_index NULL (덮어쓰면 안 됨)
        { id: 1, region: "서울", gu: "강남구", recorded_at: "2026-03-20", price_index: null, pop_growth: 1.0 },
        // 시도 행 (gu null) — 진짜 시장지표 보유
        { id: 2, region: "서울", gu: null, recorded_at: "2026-03-20", price_index: 232, pop_growth: -0.8 },
      ],
    });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    const apt = rows[0];
    expect(apt.priceIndex).toBe(232); // 시도 행 값, 시군구 NULL 아님
    expect(apt.popGrowth).toBe(-0.8); // 시도 행 값
  });

  // 이 테스트가 검증하는 것: 같은 시도에 여러 recorded_at — 최신 행 선택 (VIEW ORDER BY recorded_at DESC)
  it("같은 시도 다중 recorded_at — 최신 행 선택", async () => {
    const sb = makeMockSb({
      apartments: [{ id: "ah-1", region: "서울" }],
      ...EMPTY_RELATED,
      regions: [
        { id: 1, region: "서울", gu: null, recorded_at: "2026-01-01", price_index: 100 }, // 구
        { id: 2, region: "서울", gu: null, recorded_at: "2026-03-20", price_index: 232 }, // 최신
      ],
    });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows[0].priceIndex).toBe(232);
  });

  // ── 세종 시군구 조인 (세션550) ────────────────────────────────
  //
  // VIEW 가 `rg.gu = CASE WHEN a.region = '세종' THEN '세종시' ELSE a.gu END` 로 바뀌었다.
  // 이 감사가 옛 `${region}|${gu}` 로 남으면 세종 35곳의 housingPrice 를 **덜 세어**
  // 멀쩡한 데이터를 빈칸으로 보고한다(그 거짓 0% 를 monitor ⑥ 이 회귀로 읽는 사고 경로).
  //
  // ⚠️ 순수함수(pickLatestNonNullByRegionGu)가 아니라 **진짜 merge 경로**로 잰다 —
  //    조회 키를 만드는 자리는 fetchAllFromView 안이고, 거기가 되돌아가도 순수함수는 초록이다.
  const SEJONG_REGIONS = [
    { id: 1, region: "세종", gu: "세종시", recorded_at: "2026-06-01", housing_price: 366 },
    { id: 2, region: "경기", gu: "수원시 장안구", recorded_at: "2026-06-01", housing_price: 512 },
  ];

  it("세종 단지는 gu 가 null 이어도 '세종|세종시' 값을 받는다", async () => {
    const sb = makeMockSb({
      apartments: [{ id: "ah-se", region: "세종", gu: null }],
      ...EMPTY_RELATED,
      regions: SEJONG_REGIONS,
    });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows[0].housingPrice).toBe(366);
  });

  it("세종 단지의 gu 가 쓰레기 표기여도 '세종시' 로 조인된다", async () => {
    const sb = makeMockSb({
      apartments: [{ id: "ah-se2", region: "세종", gu: "6-3생활권" }],
      ...EMPTY_RELATED,
      regions: SEJONG_REGIONS,
    });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows[0].housingPrice).toBe(366);
  });

  it("세종이 아닌 gu 없는 단지는 여전히 null (VIEW 도 조인 안 함)", async () => {
    const sb = makeMockSb({
      apartments: [{ id: "ah-gg", region: "경기", gu: null }],
      ...EMPTY_RELATED,
      regions: SEJONG_REGIONS,
    });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows[0].housingPrice).toBe(null);
  });

  it("세종이 아닌 단지는 자기 gu 값 그대로 조인된다 (비세종 무변경)", async () => {
    const sb = makeMockSb({
      apartments: [{ id: "ah-gg2", region: "경기", gu: "수원시 장안구" }],
      ...EMPTY_RELATED,
      regions: SEJONG_REGIONS,
    });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows[0].housingPrice).toBe(512);
  });
});

// ── fetchAllFromTable keyset 다중 페이지 (세션566) ────────────────────
//
// L368-393 의 keyset 커서 분기(TABLE_KEY_COLS 등재 표 — apartments/apartments_flat 등)는
// 지금까지 전부 BATCH_SIZE(1000) 미만 픽스처만 썼다(L209 주석). 그래서 "가득 찬 첫 페이지
// → 커서로 다음 페이지" 실제 반복 경로에 테스트가 0건이었다. `makeMockSbPaged` 는 표별로
// 호출 순서에 따라 다른 결과를 주는 mock 빌더 체인이고, order/gt 호출을 기록해 커서가
// 실제로 전진했는지까지 확인한다.
//
// ⚠️ fetchAllFromView 는 apartments 뿐 아니라 apartments_flat(뷰 id 보정)·regions 등도
// 같은 keyset 분기를 탄다 — 그 표들은 EMPTY_RELATED_PAGED 로 빈 배열(짧은 첫 페이지)을 줘
// 이번 가드가 겨누는 apartments 경로만 다중 페이지로 만든다.
/**
 * @param {Record<string, Array<Record<string, unknown>[]>>} tablePages
 *   테이블명 → [1페이지 행배열, 2페이지 행배열, ...] (없는 테이블은 빈 배열 1페이지로 취급)
 * @param {{ orderCalls: Array<{ table: string, col: string }>, gtCalls: Array<{ table: string, col: string, val: unknown }> }} spy
 */
function makeMockSbPaged(tablePages, spy) {
  // ⚠️ keyset 루프(data-audit.mjs L373)는 페이지마다 `sb.from(table)` 을 **새로** 부른다
  // (매 while 반복이 새 쿼리 체인을 만든다). pageIdx 를 from() 클로저 안에 두면 호출마다
  // 0 으로 리셋돼 항상 1페이지만 돌려주는 조용한 무한루프가 된다 — 테이블별 진행 상태는
  // from() **밖**, 이 함수 스코프에 둔다.
  /** @type {Record<string, number>} */
  const pageIdxByTable = {};
  return {
    from(/** @type {string} */ table) {
      const pages = tablePages[table] ?? [[]];
      // 실제 코드(L374-376)는 .limit(...) 뒤에도 .eq(/.gt( 을 체이닝할 수 있다고 가정한다
      // (`let q = ...limit(BATCH_SIZE); if (cursor != null) q = q.gt(...)`) — 그래서 이
      // builder 는 limit/range 를 호출해도 즉시 Promise 로 꺼지지 않고 그대로 자신을
      // 반환한다. 실제로 resolve 되는 시점은 `await q`(then 호출)뿐이다.
      /** @type {any} */
      const builder = {
        select: () => builder,
        eq: () => builder,
        order: (/** @type {string} */ col) => {
          spy.orderCalls.push({ table, col });
          return builder;
        },
        gt: (/** @type {string} */ col, /** @type {unknown} */ val) => {
          spy.gtCalls.push({ table, col, val });
          return builder;
        },
        limit: () => builder,
        range: () => builder,
        then: (/** @type {(v: any) => any} */ resolve, /** @type {(e: any) => any} */ reject) => {
          const idx = pageIdxByTable[table] ?? 0;
          const rows = pages[Math.min(idx, pages.length - 1)] ?? [];
          pageIdxByTable[table] = idx + 1;
          return Promise.resolve({ data: rows, error: null, count: rows.length }).then(
            resolve,
            reject,
          );
        },
      };
      return builder;
    },
  };
}

describe("fetchAllFromTable keyset 커서 — 가득 찬 첫 페이지 뒤 다음 페이지 (세션566)", () => {
  const BATCH_SIZE = 1000;
  /** id 1..N (zero-pad) 인 apartments 행 배열
   * @param {number} start
   * @param {number} count
   */
  const makeApts = (start, count) =>
    Array.from({ length: count }, (_, i) => ({
      id: `ah-${String(start + i).padStart(5, "0")}`,
      region: "서울",
    }));

  const page1 = makeApts(1, BATCH_SIZE); // 가득 찬 첫 페이지 — ah-00001..ah-01000
  const page2 = makeApts(BATCH_SIZE + 1, 5); // 짧은 두 번째 페이지 — ah-01001..ah-01005 (< BATCH_SIZE 라 멈춤)
  const allIds = [...page1, ...page2].map((r) => r.id);
  // apartments_flat(뷰 id 보정)도 같은 keyset 분기를 탄다 — 1,005개를 한 페이지로 주면
  // BATCH_SIZE(1,000) 초과라 이 mock 이 페이지를 다 못 대 무한 반복에 빠진다. apartments 와
  // 똑같이 두 페이지로 나눠 준다(이 가드가 겨누는 건 apartments 경로이므로 내용은 무관, 형태만 맞춘다).
  const flatPage1 = allIds.slice(0, BATCH_SIZE).map((id) => ({ id }));
  const flatPage2 = allIds.slice(BATCH_SIZE).map((id) => ({ id }));

  const EMPTY_RELATED = {
    prices: [[]], infra: [[]], schools: [[]], transport: [[]], builders: [[]],
    regions: [[]], trade_stats: [[]],
  };

  it("모든 행이 정확히 한 번씩 반환된다 (길이 + 고유 키)", async () => {
    /** @type {{ orderCalls: any[], gtCalls: any[] }} */
    const spy = { orderCalls: [], gtCalls: [] };
    const sb = makeMockSbPaged(
      {
        apartments: [page1, page2],
        apartments_flat: [flatPage1, flatPage2],
        ...EMPTY_RELATED,
      },
      spy,
    );
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);

    expect(rows).toHaveLength(BATCH_SIZE + 5);
    expect(new Set(rows.map((r) => r.id)).size).toBe(BATCH_SIZE + 5);
    expect(rows.map((r) => r.id).sort()).toEqual([...allIds].sort());
  });

  it("두 번째 요청이 .order(id) 와 .gt(id, 첫 페이지 마지막 키) 를 실제로 썼다", async () => {
    /** @type {{ orderCalls: any[], gtCalls: any[] }} */
    const spy = { orderCalls: [], gtCalls: [] };
    const sb = makeMockSbPaged(
      {
        apartments: [page1, page2],
        apartments_flat: [flatPage1, flatPage2],
        ...EMPTY_RELATED,
      },
      spy,
    );
    await fetchAllFromView(/** @type {any} */ (sb), null);

    const aptOrderCalls = spy.orderCalls.filter((c) => c.table === "apartments");
    const aptGtCalls = spy.gtCalls.filter((c) => c.table === "apartments");

    // 페이지마다 .order("id") 가 불린다 (매 요청 재호출) — 최소 2회(1·2페이지)
    expect(aptOrderCalls.length).toBeGreaterThanOrEqual(2);
    expect(aptOrderCalls.every((c) => c.col === "id")).toBe(true);

    // 두 번째 요청은 .gt("id", <1페이지 마지막 키>) 를 쓴다 — 1페이지 요청엔 gt 가 없어야 함
    expect(aptGtCalls).toHaveLength(1);
    expect(aptGtCalls[0].col).toBe("id");
    expect(aptGtCalls[0].val).toBe(page1[page1.length - 1].id); // "ah-01000"
  });

  it("짧은 두 번째 페이지(< BATCH_SIZE) 이후 3번째 요청을 하지 않는다", async () => {
    /** @type {{ orderCalls: any[], gtCalls: any[] }} */
    const spy = { orderCalls: [], gtCalls: [] };
    const sb = makeMockSbPaged(
      {
        apartments: [page1, page2],
        apartments_flat: [flatPage1, flatPage2],
        ...EMPTY_RELATED,
      },
      spy,
    );
    await fetchAllFromView(/** @type {any} */ (sb), null);

    // apartments 표에 대한 order 호출 수 = 정확히 페이지 수(2) — 3페이지째를 더 열면 안 됨
    const aptOrderCalls = spy.orderCalls.filter((c) => c.table === "apartments");
    expect(aptOrderCalls).toHaveLength(2);
  });
});

// ── VIEW latest_regions 재현 (세션 504) ──────────────────────────
//
// 사고: 이 감사는 "recorded_at 이 가장 큰 행 하나" 를 골라 regions 를 합쳤다. 그런데 VIEW 는
// 세션 391 에서 **컬럼별 최신 non-null** 로 바뀌었고, 이 재현만 5개월 뒤처져 있었다.
//
// 실측(2026-08-08): regions 최신 행 2026-06-01 의 6개 컬럼이 전부 NULL 이라 감사는
// housing_supply_level·price_index·avg_price_sqm·new_supply·initial_sale_rate·land_cost_ratio
// 를 **전부 0/17** 로 봤다. 같은 시각 VIEW 실측은 **17/17**(서울 93.9).
// 그 거짓 0% 를 monitor ⑥ 이 "VIEW 회귀" 로 경보해 **있지도 않은 사고**를 쫓게 만들었다.
describe("pickLatestNonNullByRegion — VIEW 와 같은 방식으로 골라야 한다", () => {
  /** 인구 수집기가 자기 컬럼만 넣고 만든 새 행(6-01) + 값이 있는 옛 행(5-01) */
  const rows = [
    { region: "서울", gu: null, recorded_at: "2026-06-01", pop_growth: -0.4, housing_supply_level: null },
    { region: "서울", gu: null, recorded_at: "2026-05-01", pop_growth: -0.5, housing_supply_level: 93.9 },
  ];

  it("최신 행이 NULL 이면 옛 행의 값을 가져온다 (이번 사고의 본체)", () => {
    const m = pickLatestNonNullByRegion(rows, ["pop_growth", "housing_supply_level"]);
    expect(m.get("서울")?.housing_supply_level).toBe(93.9);
  });

  it("값이 있는 컬럼은 최신 행 것을 쓴다 (컬럼마다 독립)", () => {
    const m = pickLatestNonNullByRegion(rows, ["pop_growth", "housing_supply_level"]);
    expect(m.get("서울")?.pop_growth).toBe(-0.4); // 6-01 값, 5-01 의 -0.5 아님
  });

  it("구(gu) 행은 제외한다 — VIEW 의 WHERE gu IS NULL", () => {
    const withGu = [...rows, { region: "서울", gu: "강남구", recorded_at: "2026-07-01", housing_supply_level: 999 }];
    const m = pickLatestNonNullByRegion(withGu, ["housing_supply_level"]);
    expect(m.get("서울")?.housing_supply_level).toBe(93.9); // 999 가 들어오면 안 된다
  });

  it("입력 순서가 뒤죽박죽이어도 결과가 같다 (정렬에 의존)", () => {
    const shuffled = [rows[1], rows[0]];
    const m = pickLatestNonNullByRegion(shuffled, ["pop_growth", "housing_supply_level"]);
    expect(m.get("서울")?.pop_growth).toBe(-0.4);
    expect(m.get("서울")?.housing_supply_level).toBe(93.9);
  });

  it("모든 행이 NULL 이면 그 컬럼은 없다 (진짜 미수집은 그대로 드러나야 한다)", () => {
    const allNull = [{ region: "부산", gu: null, recorded_at: "2026-06-01", housing_supply_level: null }];
    const m = pickLatestNonNullByRegion(allNull, ["housing_supply_level"]);
    expect(m.get("부산")?.housing_supply_level).toBeUndefined();
  });
});

// ── VIEW latest_regions_gu 재현 (세션 505 — 공시가격) ─────────────
//
// 공시가격은 시도 행에 한 건도 없고 시군구 행에만 있다(라이브 실측 0 / 252). 시도판으로 재면
// 데이터가 멀쩡한데 감사만 0% 를 외치고, 그 거짓 0% 를 monitor ⑥ 이 회귀로 읽는다 — 세션 504 가
// 정정한 착시가 단위만 바꿔 재발하는 자리라 별도 함수 + 별도 테스트로 못 박는다.
describe("pickLatestNonNullByRegionGu — 시군구 단위는 시도판으로 못 잰다", () => {
  const rows = [
    { region: "서울", gu: null, recorded_at: "2026-06-01", housing_price: null },   // 시도 행엔 값 없음
    { region: "서울", gu: "서초구", recorded_at: "2026-06-01", housing_price: null }, // 새 행(다른 수집기)
    { region: "서울", gu: "서초구", recorded_at: "2026-01-01", housing_price: 1489 },
    { region: "충북", gu: "영동군", recorded_at: "2026-01-01", housing_price: 97 },
  ];

  it("region+gu 를 키로 값을 찾는다", () => {
    const m = pickLatestNonNullByRegionGu(rows, ["housing_price"]);
    expect(m.get("서울|서초구")?.housing_price).toBe(1489);
    expect(m.get("충북|영동군")?.housing_price).toBe(97);
  });

  it("최신 시군구 행이 NULL 이면 옛 행 값을 가져온다 (컬럼별 최신 non-null)", () => {
    const m = pickLatestNonNullByRegionGu(rows, ["housing_price"]);
    expect(m.get("서울|서초구")?.housing_price).toBe(1489); // 6-01 의 null 이 덮으면 안 된다
  });

  it("시도 행(gu null)은 키에 안 들어간다 — VIEW 의 WHERE gu IS NOT NULL", () => {
    const m = pickLatestNonNullByRegionGu(rows, ["housing_price"]);
    expect(m.has("서울|null")).toBe(false);
    expect(m.has("서울|undefined")).toBe(false);
  });

  it("입력 순서가 뒤죽박죽이어도 결과가 같다", () => {
    const m = pickLatestNonNullByRegionGu([...rows].reverse(), ["housing_price"]);
    expect(m.get("서울|서초구")?.housing_price).toBe(1489);
  });
});

// 순수함수만 테스트하면 **호출부가 옛 방식으로 되돌아가도 통과**한다.
// ⚠️ 좌변까지 고정 — 부분 문자열만 찾으면 선언부·주석에 걸려 껍데기가 된다.
describe("data-audit — regions 합치기가 새 방식으로 배선돼 있다", () => {
  const src = readFileSync("scripts/collectors/data-audit.mjs", "utf-8");

  it("pickLatestNonNullByRegion 을 실제로 호출한다", () => {
    expect(src).toMatch(/const regionLookup = pickLatestNonNullByRegion\(regions, /);
  });

  // 세션 505 — 시군구 경로를 배선하지 않으면 공시가격이 감사에서만 0% 로 보인다.
  // 그 거짓 0% 를 monitor ⑥ 이 "VIEW 회귀" 로 읽어 세션 504 사고가 그대로 재발한다.
  it("pickLatestNonNullByRegionGu 를 실제로 호출한다 (시군구 경로 배선)", () => {
    expect(src).toMatch(/const regionGuLookup = pickLatestNonNullByRegionGu\(regions, /);
  });

  it("regions 조회에 housing_price 컬럼이 들어 있다 (안 뽑으면 위 배선이 헛돈다)", () => {
    expect(src).toMatch(/fetchAllFromTable\(sb, "regions", "[^"]*,housing_price"/);
  });

  // 세션550 — 조회 키가 옛 `${apt.region}|${apt.gu}` 로 되돌아가면 세종 35곳이 다시 빈칸이 된다.
  it("시군구 조회 키를 viewJoinGu 로 만든다 (VIEW CASE 식의 거울)", () => {
    expect(src).toMatch(/const rg = regionGuLookup\.get\(\s*`\$\{apt\.region\}\|\$\{viewJoinGu\(apt\.region, [^`]*apt\.gu\)*\)\}`/);
    expect(src).not.toMatch(/regionGuLookup\.get\(`\$\{apt\.region\}\|\$\{apt\.gu\}`\)/);
  });

  it("옛 '최신 행 하나' 방식이 남아 있지 않다", () => {
    expect(src).not.toMatch(/if \(!prev \|\| String\(r\.recorded_at\) > String\(prev\.recorded_at\)\)/);
  });
});

// ── 모수를 화면과 같게 (세션 504) ────────────────────────────────
//
// 사고: 이 감사는 `apartments` 테이블(2,635행)을 세는데 손님 화면이 쓰는 건
// `apartments_flat` VIEW(2,043행, dedup 후)다. 차이 592곳은 화면에 없다.
// 그런데 그 592곳이 **오히려 더 잘 채워져 있어** 감사가 실제 화면보다 후하게 나왔다:
//   noxious_dist 73.4%(테이블) vs 66.7%(화면) · crime_safety_grade 73.8% vs 66.9%
// 감사는 "손님이 보는 화면의 빈칸" 을 재는 도구다 — 화면에 없는 단지를 세면 안 된다.
describe("filterToViewRows — 화면에 있는 단지만 센다", () => {
  const rows = /** @type {any[]} */ ([{ id: "a" }, { id: "b" }, { id: "c" }]);

  it("VIEW 에 있는 id 만 남긴다", () => {
    const out = filterToViewRows(rows, new Set(["a", "c"]));
    expect(out.map((r) => r.id)).toEqual(["a", "c"]);
  });

  it("VIEW id 조회 실패(null)면 전체 유지 — fail-open", () => {
    // 감사가 아예 안 도는 것보다 모수가 큰 채로라도 도는 게 낫다.
    // 대신 호출처가 경고 로그를 남긴다(조용한 왜곡 금지).
    expect(filterToViewRows(rows, null)).toHaveLength(3);
  });

  it("빈 Set 이면 0건 — '전부 화면 밖' 도 그대로 드러낸다", () => {
    expect(filterToViewRows(rows, new Set())).toHaveLength(0);
  });
});

// 순수함수만 보면 **호출부가 필터를 안 쓰는 것**을 못 잡는다.
// ⚠️ 좌변까지 고정 — 부분 문자열만 찾으면 선언부·주석에 걸려 껍데기가 된다.
describe("data-audit — 모수 보정이 배선돼 있다", () => {
  const src = readFileSync("scripts/collectors/data-audit.mjs", "utf-8");

  it("apartments 결과를 VIEW id 로 거른다", () => {
    expect(src).toMatch(/const apts = filterToViewRows\(rawApts\.map\(toCamel\), viewIds\);/);
  });

  it("VIEW id 를 apartments_flat 에서 가져온다", () => {
    // 세션635 다: fetchViewIds 가 { ids, materialOf, unitsOf } 를 돌려주게 바뀌어 배선 모양을 따라 고침(뜻은 같다).
    expect(src).toMatch(/const view = await fetchViewIds\(sb, regionFilter\);/);
    expect(src).toMatch(/const viewIds = view \? view\.ids : null;/);
    expect(src).toMatch(/const run = \(cols\) => fetchAllFromTable\(sb, "apartments_flat", cols,/);
    // VIEW 적용 전 폴백 = 지금처럼 id 만 — 세션679: 칸 없음마다 그 묶음만 빼는 꼴로 바뀌어(부채비율 칸 추가) 모양을 따라 고침(뜻은 같다:
    //   materialId·부채비율 칸이 둘 다 빠지면 "id" 하나만 남는다).
    expect(src).toMatch(/const cols = \["id", \.\.\.\(bundled \? \["materialId", "units"\] : \[\]\), \.\.\.\(withBuilder \? VIEW_BUILDER_COLS : \[\]\)\];/);
  });
});

// ── JSON 껍데기 판정 (세션561) ────────────────────────────────
/**
 * 세션561 가드 — `airQuality` 는 껍데기가 아니라 **알맹이**로 센다.
 *
 * ## 왜 이 가드가 있나
 * 옛 `isFieldNull` 은 JSON 최상위가 객체이기만 하면 "채움"으로 셌다. 그래서 채점이 실제로
 * 읽는 `annual.pm25` 가 없는 76곳(실측 2026-09-22: 객체 3,068 vs annual.pm25 2,992)까지
 * 채움으로 세어 **채움률을 영원히 100%** 로 보고했다.
 * 결과: `annual` 이 통째로 날아가도 감사도 모니터도 침묵한다 — 세션560이
 * `mergeKeepingAnnual` 로 막으려 한 바로 그 사고를 **감시할 수단이 없던** 것이다.
 */
describe("isFieldNull — JSON 껍데기는 채움이 아니다 (세션561)", () => {
  it("annual.pm25 가 있으면 채움", () => {
    expect(isFieldNull("airQuality", { pm25: 15, annual: { pm25: 17.4 } })).toBe(false);
  });

  it("객체는 있는데 annual 이 없으면 미수집 — 이게 옛 판정이 놓치던 76곳이다", () => {
    // 실제 운영 데이터의 그 76곳 모양(실시간 키만 있고 annual 키 자체가 없다).
    expect(
      isFieldNull("airQuality", { pm25: 15, pm10: 30, grade: "좋음", station: "강남구" }),
    ).toBe(true);
  });

  it("annual 은 있는데 pm25 가 없어도 미수집 (부분 객체)", () => {
    expect(isFieldNull("airQuality", { annual: { pm10: 33, o3: 0.032 } })).toBe(true);
  });

  it("객체 자체가 없으면 당연히 미수집", () => {
    expect(isFieldNull("airQuality", null)).toBe(true);
    expect(isFieldNull("airQuality", undefined)).toBe(true);
  });

  it("실시간 pm25 가 아무리 좋아도 채움으로 세지 않는다", () => {
    // 최상위 pm25 는 에어코리아 실시간 통합지수 쪽 값이라 채점과 무관하다.
    expect(isFieldNull("airQuality", { pm25: 5, grade: "좋음" })).toBe(true);
  });
});

describe("computeAudit — 껍데기만 있는 행은 채움률에 안 들어간다 (세션561)", () => {
  it("3행 중 1행만 annual 보유 → air 채움 1 / 미수집 2", () => {
    const rows = [
      createFullRow({ airQuality: { pm25: 15, annual: { pm25: 17.4 } } }),
      createFullRow({ airQuality: { pm25: 15, grade: "좋음" } }), // 껍데기만
      createFullRow({ airQuality: null }),
    ];
    const r = computeAudit(rows);
    expect(r.fields["air.airQuality"].filled).toBe(1);
    expect(r.fields["air.airQuality"].missing).toBe(2);
  });
});

// 세션568: 거울 식을 두 묶음으로 — 채울 수 있는 6항 67점 / 거래·공시가 있어야 생기는 3항 33점.
//   기대값의 출처 = VIEW 식의 가중치(price 15·hospital 12·schoolScore 12·busStopNames 10·popGrowth 8·units 10 / cmpScope 15·전세가율 10·부채비율 8).
describe("fillablePoints · gatedPoints — 두 묶음의 합이 거울 식 (세션568)", () => {
  const full = () => /** @type {any} */ ({
    id: "ah-1", price: 50000, hospital: 3, schoolScore: 70, busStopNames: ["정류장"],
    builderDebtRatio: 120, popGrowth: 0.5, cmpScope: "complex", complexJeonseRate: 62.5, units: 300,
  });

  it("전부 채움 67 + 33 = 100 · 전부 빔 0 + 0 = 0", () => {
    expect([fillablePoints(full()), gatedPoints(full())]).toEqual([67, 33]);
    expect(computeReliabilityMirror(full())).toBe(100);
    const empty = /** @type {any} */ ({ id: "ah-2" });
    expect([fillablePoints(empty), gatedPoints(empty), computeReliabilityMirror(empty)]).toEqual([0, 0, 0]);
  });

  it("항마다 빠지면 자기 묶음만 그 점수만큼 준다 · 합은 늘 거울과 같다", () => {
    /** @type {Array<[string, unknown, number, number]>} 칸 · 빠진 값 · fillable · gated */
    const cases = [
      ["price", 0, 52, 33],
      ["hospital", 0, 55, 33],
      ["schoolScore", null, 55, 33],
      ["busStopNames", null, 57, 33],
      ["popGrowth", null, 59, 33],
      ["units", 1, 57, 33],
      ["cmpScope", "none", 67, 18],
      ["complexJeonseRate", null, 67, 23],
      ["builderDebtRatio", null, 67, 25],
    ];
    for (const [key, val, wantF, wantG] of cases) {
      const apt = { ...full(), [key]: val };
      expect([fillablePoints(apt), gatedPoints(apt)], `${key}=${val}`).toEqual([wantF, wantG]);
      expect(computeReliabilityMirror(apt), `${key}=${val} 합`).toBe(wantF + wantG);
    }
  });

  it("computeAudit — fillableRate 는 6항만의 평균, gatedCounts 는 채워진 단지 수(셋이 서로 다른 값)", () => {
    const none = { cmpScope: "none", complexJeonseRate: null, builderDebtRatio: null };
    const rows = [
      full(), // 67/67 · cmp·jeonse·debt
      { ...full(), ...none, cmpScope: "dong_peer", builderDebtRatio: 0 }, // 67/67 · cmp·debt(0 도 값)
      { ...full(), ...none, cmpScope: "complex", price: 0 }, // 52/67 · cmp
      { ...full(), ...none, hospital: 0, units: 1 }, // 45/67 · 없음
    ];
    const audit = computeAudit(rows);
    // (67 + 67 + 52 + 45) / (67 × 4) = 231/268 = 86.19…%
    expect(audit.fillableRate).toBe(86.2);
    expect(audit.gatedCounts).toEqual({ cmp: 3, jeonse: 1, debt: 2 });
    expect(audit.total).toBe(4);
  });

  it("computeAudit — 6항이 다 차면 나머지 3항이 비어도 100", () => {
    const audit = computeAudit([{ ...full(), cmpScope: "none", complexJeonseRate: null, builderDebtRatio: null }]);
    expect(audit.fillableRate).toBe(100);
    expect(audit.gatedCounts).toEqual({ cmp: 0, jeonse: 0, debt: 0 });
  });

  it("computeAudit — 빈 입력이면 두 칸 모두 없다", () => {
    const audit = computeAudit([]);
    expect(audit).not.toHaveProperty("fillableRate");
    expect(audit).not.toHaveProperty("gatedCounts");
  });
});

// 세션609(재검사 🟢 · 보완 보고 4): 거울 식이 VIEW 마이그 20261007000000 의 신뢰도 식과 항 하나씩 짝인지.
//   기대값의 출처 = 그 마이그 `GREATEST(0, LEAST(100, (` 블록(15·12·12·10·8·8·15·10·10 = 100).
describe("computeReliabilityMirror — VIEW dataReliability 식 거울 (세션609)", () => {
  const full = () => /** @type {any} */ ({
    id: "ah-1", price: 50000, hospital: 3, schoolScore: 70, busStopNames: ["정류장"],
    builderDebtRatio: 120, popGrowth: 0.5, cmpScope: "complex", complexJeonseRate: 62.5, units: 300,
  });

  it("전부 채운 입력 → 100", () => {
    expect(computeReliabilityMirror(full())).toBe(100);
    expect(computeReliabilityMirror({ ...full(), cmpScope: "dong_peer" })).toBe(100);
  });

  it("cmpScope 'none' 만 다르면 85 — 판정 범위(complex·dong_peer)만 15점", () => {
    expect(computeReliabilityMirror({ ...full(), cmpScope: "none" })).toBe(85);
  });

  it("항마다 빠지면 그 가중치만큼 준다 — VIEW 의 > 0 조건(price·hospital·units)도 짝", () => {
    /** @type {Array<[string, unknown, number]>} */
    const cases = [
      ["price", 0, 85], ["price", null, 85],
      ["hospital", 0, 88], ["hospital", null, 88],
      ["schoolScore", null, 88],
      ["busStopNames", null, 90],
      ["builderDebtRatio", null, 92],
      ["popGrowth", null, 92],
      ["cmpScope", null, 85],
      ["complexJeonseRate", null, 90],
      ["units", 1, 90], ["units", null, 90],
    ];
    for (const [key, val, want] of cases) {
      expect(computeReliabilityMirror({ ...full(), [key]: val }), `${key}=${val}`).toBe(want);
    }
    // 옛 거울이 세던 칸만 있고 새 칸이 없으면 높게 나오면 안 된다(nearbyMedian 두 번 세던 결함)
    expect(computeReliabilityMirror(/** @type {any} */ ({ id: "ah-2", nearbyMedian: 40000, jeonseRate: 60, busRoutes: 5 }))).toBe(0);
  });

  it("배선 — fetchAllFromView 가 trade_stats 의 cmp_scope·complex_jeonse_rate 를 조회·merge 해 100 을 낸다", async () => {
    // PostgREST 처럼 select 에 적힌 칸만 돌려주는 mock — 조회 칸 목록에서 빠지면 그 칸은 안 온다
    const tables = /** @type {Record<string, Record<string, unknown>[]>} */ ({
      apartments: [{ id: "ah-1", region: "서울", gu: "강남구", builder: "테스트건설", units: 300 }],
      prices: [{ id: 1, apartment_id: "ah-1", price: 50000 }],
      infra: [{ apartment_id: "ah-1", hospital: 3 }],
      schools: [{ apartment_id: "ah-1", school_score: 70 }],
      transport: [{ apartment_id: "ah-1", bus_stop_names: ["정류장"] }],
      builders: [{ name: "테스트건설", debt_ratio: 120 }],
      regions: [{ id: 1, region: "서울", gu: null, recorded_at: "2026-03-20", pop_growth: 0.5 }],
      trade_stats: [{ apartment_id: "ah-1", cmp_scope: "complex", complex_jeonse_rate: 62.5 }],
    });
    const sb = {
      from(/** @type {string} */ table) {
        /** @type {string[]} */
        let cols = [];
        const project = () => (tables[table] ?? []).map((r) =>
          Object.fromEntries(Object.entries(r).filter(([k]) => cols.includes(k))));
        /** @type {any} */
        const builder = {
          select: (/** @type {string} */ c) => { cols = c.split(","); return builder; },
          eq: () => builder, order: () => builder, gt: () => builder,
          limit: () => Promise.resolve({ data: project(), error: null }),
          range: () => Promise.resolve({ data: project(), error: null }),
        };
        return builder;
      },
    };
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows).toHaveLength(1);
    expect(rows[0].cmpScope).toBe("complex");
    expect(rows[0].complexJeonseRate).toBe(62.5);
    expect(rows[0].dataReliability).toBe(100);
  });
});

// 세션635 다 — 묶음 VIEW 는 카드 id(대표)로 내지만 파생표는 재료 행(materialId)에서, 세대수는 묶음 세대수(D7)다.
describe("fetchAllFromView — 묶음 VIEW 의 재료 행으로 파생표를 붙인다(세션635 다)", () => {
  /**
   * @param {Record<string, Record<string, unknown>[]>} tableRows
   * @param {{ flatNoMaterial?: boolean }} [o] true 면 apartments_flat 이 materialId 를 고르는 select 에 칸 없음 오류
   */
  function makeSb(tableRows, o = {}) {
    /** @type {string[]} */
    const flatSelects = [];
    return {
      flatSelects,
      from(/** @type {string} */ table) {
        /** @type {string} */
        let cols = "";
        /** @type {any} */
        const builder = {
          select: (/** @type {string} */ c) => {
            cols = c;
            if (table === "apartments_flat") flatSelects.push(c);
            return builder;
          },
          eq: () => builder,
          order: () => builder,
          gt: () => builder,
          limit: () => builder,
          range: () => builder,
          then: (/** @type {any} */ resolve, /** @type {any} */ reject) => {
            const res =
              table === "apartments_flat" && o.flatNoMaterial && cols.includes("materialId")
                ? { data: null, error: { message: "column apartments_flat.materialId does not exist" } }
                : { data: tableRows[table] ?? [], error: null };
            return Promise.resolve(res).then(resolve, reject);
          },
        };
        return builder;
      },
    };
  }
  const base = {
    apartments: [{ id: "ah-1", region: "경북", units: 3 }],
    prices: [], schools: [], transport: [], builders: [], regions: [], trade_stats: [],
    infra: [{ apartment_id: "ap-9", hospital: 3 }],
  };

  it("materialId 가 ap-9 면 ap-9 의 infra 가 카드 ah-1 에 붙고 세대수는 VIEW 값(614)", async () => {
    const sb = makeSb({ ...base, apartments_flat: [{ id: "ah-1", materialId: "ap-9", units: 614 }] });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows).toHaveLength(1);
    expect(rows[0].hospital).toBe(3);
    expect(rows[0].units).toBe(614);
  });

  it("VIEW 적용 전(materialId 칸 없음)이면 빼고 다시 물어 지금처럼 자기 id 로 붙인다", async () => {
    const sb = makeSb({ ...base, apartments_flat: [{ id: "ah-1" }] }, { flatNoMaterial: true });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(sb.flatSelects[0]).toContain("materialId");
    expect(sb.flatSelects[1]).not.toContain("materialId");
    expect(rows).toHaveLength(1);
    expect(rows[0].hospital).toBeUndefined(); // ap-9 infra 는 안 붙는다(자기 id ah-1 로 찾음)
    expect(rows[0].units).toBe(3);
  });
});

describe("fetchAllFromView — 칸 없음이 아닌 오류(세션636 D10ⓐ)", () => {
  it("칸 없음이 아닌 오류(시간 초과)면 id 만으로 재시도하지 않고 보정을 건너뛴다(세션636 D10ⓐ)", async () => {
    /** @type {string[]} */
    const flatSelects = [];
    const sb = {
      from(/** @type {string} */ table) {
        /** @type {string} */
        let cols = "";
        /** @type {any} */
        const builder = {
          select: (/** @type {string} */ c) => { cols = c; if (table === "apartments_flat") flatSelects.push(c); return builder; },
          eq: () => builder, order: () => builder, gt: () => builder, limit: () => builder, range: () => builder,
          then: (/** @type {any} */ resolve, /** @type {any} */ reject) => {
            const res = table === "apartments_flat"
              ? { data: null, error: { message: "canceling statement due to statement timeout" } }
              : { data: table === "apartments" ? [{ id: "ah-1", region: "경북" }, { id: "ah-9", region: "경북" }] : [], error: null };
            void cols;
            return Promise.resolve(res).then(resolve, reject);
          },
        };
        return builder;
      },
    };
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(flatSelects).toHaveLength(1); // 재시도 없음
    expect(rows).toHaveLength(2); // 보정 건너뜀 = 테이블 전체(fail-open)
  });
});

// 세션679(BACKLOG A-27) — 부채비율 칸은 VIEW apartments_flat 이 낸 값을 그대로 쓴다(VIEW 는 공고 대표사로 builders 를 잇는다 —
//   마이그 20261031000000). 원표 builder 로 다시 붙이면 공동 시공 단지의 채움률·신뢰도가 화면과 어긋난다.
//   VIEW 에 그 칸이 없는 날(칸 없음 오류)만 옛 길(원표 builder 이름으로 builders 붙이기) — materialId 와 같은 관례.
describe("fetchAllFromView — 부채비율은 VIEW 값 (세션679)", () => {
  /**
   * PostgREST 처럼 select 에 적힌 칸만 돌려주는 mock. noBuilderCols 면 apartments_flat 이 부채비율 칸을 고르는 select 에 칸 없음 오류.
   * @param {Record<string, Record<string, unknown>[]>} tables
   * @param {{ noBuilderCols?: boolean }} [o]
   */
  function makeSb(tables, o = {}) {
    /** @type {string[]} */
    const flatSelects = [];
    return {
      flatSelects,
      from(/** @type {string} */ table) {
        /** @type {string[]} */
        let cols = [];
        /** @type {any} */
        const builder = {
          select: (/** @type {string} */ c) => {
            cols = c.split(",").map((x) => x.trim());
            if (table === "apartments_flat") flatSelects.push(c);
            return builder;
          },
          eq: () => builder, order: () => builder, gt: () => builder, limit: () => builder, range: () => builder,
          then: (/** @type {any} */ resolve, /** @type {any} */ reject) => {
            const res =
              table === "apartments_flat" && o.noBuilderCols && cols.includes("builderDebtRatio")
                ? { data: null, error: { message: 'column apartments_flat.builderDebtRatio does not exist' } }
                : { data: (tables[table] ?? []).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => cols.includes(k)))), error: null };
            return Promise.resolve(res).then(resolve, reject);
          },
        };
        return builder;
      },
    };
  }
  // 원표 builder 「(주)현대건설 컨소시엄」은 builders 에 그 이름 행(999)이 있다 — 옛 길이면 999 가 붙는다.
  const base = {
    apartments: [{ id: "ah-1", region: "서울", gu: "강남구", builder: "(주)현대건설 컨소시엄", units: 300 }],
    builders: [{ name: "(주)현대건설 컨소시엄", debt_ratio: 999, credit_grade: "C", hug_guarantee: false }],
  };

  it("VIEW 의 부채비율 값이 원표 builder 연결보다 이긴다 — 채움·신뢰도도 VIEW 값으로", async () => {
    const sb = makeSb({ ...base, apartments_flat: [{ id: "ah-1", materialId: "ah-1", units: 300, builderDebtRatio: 150, builderCreditGrade: "A", hugGuarantee: true }] });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(sb.flatSelects[0]).toContain("builderDebtRatio");
    expect(rows).toHaveLength(1);
    expect(rows[0].builderDebtRatio).toBe(150);
    expect(rows[0].builderCreditGrade).toBe("A");
    expect(rows[0].hugGuarantee).toBe(true);
  });

  it("VIEW 가 연결 못 한 단지(null)는 원표 builder 로 다시 잇지 않는다 — 신뢰도 8점도 안 준다", async () => {
    const sb = makeSb({ ...base, apartments_flat: [{ id: "ah-1", materialId: "ah-1", units: 300, builderDebtRatio: null, builderCreditGrade: null, hugGuarantee: null }] });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(rows[0].builderDebtRatio).toBeNull();
    expect(rows[0].dataReliability).toBe(computeReliabilityMirror(/** @type {any} */ ({ ...rows[0], builderDebtRatio: null })));
    expect(rows[0].dataReliability).toBe(computeReliabilityMirror(/** @type {any} */ ({ ...rows[0], builderDebtRatio: 999 })) - 8);
  });

  it("VIEW 에 부채비율 칸이 없으면(칸 없음 오류) 그 칸만 빼고 다시 묻고, 옛 길(원표 builder 이름)로 붙인다", async () => {
    const sb = makeSb({ ...base, apartments_flat: [{ id: "ah-1", materialId: "ah-1", units: 300 }] }, { noBuilderCols: true });
    const rows = await fetchAllFromView(/** @type {any} */ (sb), null);
    expect(sb.flatSelects).toHaveLength(2);
    expect(sb.flatSelects[0]).toContain("builderDebtRatio");
    expect(sb.flatSelects[1]).not.toContain("builderDebtRatio");
    expect(sb.flatSelects[1]).toContain("materialId"); // 묶음 칸은 그대로 읽는다
    expect(rows).toHaveLength(1);
    expect(rows[0].builderDebtRatio).toBe(999);
  });
});
