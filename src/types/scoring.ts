/**
 * 스코어링 도메인 타입 (M1 a-2).
 *
 * scoring/* 모듈이 import 하여 .ts 변환 시 함수 시그니처에 사용.
 * 모든 필드 optional — sanitize() 가 null 폴백 처리하므로 호출처는 부분 객체도 안전.
 *
 * src/scoring/CLAUDE.md 의 함수 시그니처 표 + engine.js JSDoc 기반.
 */

/**
 * 단지별 1km 내 어린이집 상세 1건 — apt.nearbyChildcare 원소 (세션 257 W6-D2).
 *
 * collect-nearby-childcare.mjs 가 regions.childcare.facilities[] 에서 Haversine 으로 골라 채움.
 * 기초 필드(name/distance/capacity)는 항상, 70 필드(type/cctv/enrolled/status/dataStdDate/detail)는
 * childcare-detail cron 미도달 시군구면 null/빈 객체.
 */
export interface NearbyChildcare {
  name: string;
  distance: number;
  capacity?: number | null;
  type?: string | null;
  enrolled?: number | null;
  cctv?: number | null;
  status?: string | null;
  dataStdDate?: string | null;
  detail?: Record<string, unknown> | null;
}

/**
 * 원본 아파트 객체 (DB SELECT 또는 sanitize 결과).
 *
 * sanitize() 후의 a 객체 = 모든 위험·가격·인프라 필드 num()/str() 처리 완료.
 * 본 타입은 sanitize 입력·출력 둘 다 커버 (보수적 partial).
 */
/** 같은 단지 면적별 거래 한 줄(`trade_stats.complex_table` — 세션609 라). 금액 만원 총액. */
export interface TradeScopeAreaRow {
  area: number;
  n: number;
  min: number;
  median: number | null;
  max: number;
  last_month: string;
}

export interface Apt {
  // 식별자
  id?: string;
  name?: string;

  // 위치
  region?: string;
  gu?: string;

  // 가격·시장 (sanitize 후 num)
  price?: number;
  area?: number;
  pir?: number | null;
  psr?: number | null;
  jeonseRate?: number | null;
  nearbyMedian?: number | null;
  avgPriceSqm?: number | null;
  presalePp?: number | null;
  priceIndex?: number | null;
  landCostRatio?: number | null;
  /**
   * 평형별 실거래가 분포 — `trade_stats.price_by_area`(5㎡ 버킷) 가 VIEW `priceByArea` 로
   * 노출되고 정적 JSON 까지 흘러온다(적정가 괴리도 면적 편향 수정). 각 버킷 { area, min, avg, max, count }
   * — **`area` 는 구간 하한이 아니라 5 의 배수로 반올림한 대표값**이다
   * (`trade-stats.mjs` `groupByArea`: `Math.round(t.area / 5) * 5` → 82.5~87.4㎡ 거래가 `area: 85` 로 묶인다).
   * 하한으로 오해하면 "area~area+5" 로 범위를 역산하는 코드가 경계에서 어긋난다.
   * avg/min/max=만원, count=거래건수. `sanitize` 를 거치지 않으므로 원본 그대로.
   */
  priceByArea?: Array<{ area: number; min: number; avg: number; max: number; count: number }> | null;
  /**
   * 시세 비교 범위 좁히기 다(세션607) — `trade_stats` 새 칸이 VIEW `apartments_flat` 으로 노출된 값.
   * 가격 점수(괴리도·전세가율)는 **이 칸만** 읽는다(옛 `nearbyMedian`·`priceByArea`·`jeonseRate` 는 점수 입력 아님).
   * 설계서 `docs/superpowers/specs/2026-10-03-trade-scope-narrowing.md` §4-3·§5-3.
   * - `cmpScope`: 적정가의 범위 — complex(같은 단지) / dong_peer(같은 동 또래) / none(비교 거래 없음)
   * - `cmpFairPrice`: 적정가(만원 총액, 계수 없음) · `cmpN`·`cmpMonths`: 건수·기간 · `cmpAreaMode`: same_area / per_m2
   * - `cmpSrc`: 적정가에 쓴 거래 종류 sale(매매) / presale(분양권)
   * - `complexJeonseRate`: 같은 단지 전세 중앙 ÷ 매매 중앙(%) · `complexJeonseN`·`complexSaleN`: 그 건수
   * ⚠️ 세션651: "적정가"는 코드 안 이름일 뿐 — 손님 화면에서는 "실거래 중앙값"이라 부른다(판정어 삭제).
   */
  cmpScope?: "complex" | "dong_peer" | "none" | null;
  cmpFairPrice?: number | null;
  cmpN?: number | null;
  cmpMonths?: number | null;
  cmpAreaMode?: "same_area" | "per_m2" | null;
  cmpSrc?: "sale" | "presale" | null;
  complexJeonseRate?: number | null;
  complexJeonseN?: number | null;
  complexSaleN?: number | null;
  /**
   * 같은 동(읍·면은 읍·면 전체) 최근 6개월 아파트 매매 실거래 건수와 그 이름(세션 578) — `dongFact` 처럼 상세 전용.
   * `n: 0` = 신고된 거래 없음 · null = 모름(그 시군구 자료가 없거나 덜 받음 → 화면은 건수를 말하지 않는다).
   */
  dongSale6m?: { n: number; dong: string | null } | null;
  /**
   * 시세 비교 범위 좁히기 라(세션609) — 시세 탭 **상세 전용** 3칸(VIEW 20261007000000 끝 3줄).
   * 목록 JSON 에는 없고 상세 버킷(`apartments-detail-16-N.json`)·라이브 API 에만 온다 — 옛 캐시·목록에서는 undefined.
   * - `dongFact`: 같은 동·같은 평수 매매(나이 제한 없음) 사실. `age_gap_years` = 이 단지 연도 − 그 집들 건축년도
   *   중앙값(양수 = 그 집들이 오래됨, `scripts/collectors/_trade-scope.mjs`). 금액은 만원 총액.
   * - `complexTable`·`complexJeonseTable`: 같은 단지 면적별 매매(또는 분양권)·전세 행. `last_month` = "YYYYMM".
   */
  dongFact?: {
    n: number;
    min: number;
    median: number | null;
    max: number;
    build_year_min: number | null;
    build_year_max: number | null;
    age_gap_years: number | null;
    peer_n: number;
    peer_median: number | null;
  } | null;
  complexTable?: TradeScopeAreaRow[] | null;
  complexJeonseTable?: TradeScopeAreaRow[] | null;
  /**
   * 실거래 범위(세션661 · VIEW 20261026000002 끝 4칸) — 적정가·전세가율과 **같은 거래 집합**의 최저·최고(만원).
   * - `cmpMin`·`cmpMax`: 목록·상세 모두(카드 칩·시세 탭 상자). per_m2 는 ㎡당 값의 최저·최고 × 대표 면적. 범위 none 이면 null.
   * - `complexJeonseMin`·`complexJeonseMax`: 같은 단지 같은 면적 전세(갱신 제외) — **상세 전용**(목록 JSON 에는 없다).
   * 값이 없으면(반영 전·옛 캐시) undefined/null — 화면은 지금 모양(중앙값)으로 그린다. 점수는 읽지 않는다.
   */
  cmpMin?: number | null;
  cmpMax?: number | null;
  complexJeonseMin?: number | null;
  complexJeonseMax?: number | null;

  // 위험 (sanitize 후 num + 비관 폴백)
  // unsold = 미분양 세대 수(원시), unsoldRate = 미분양률(%). 100% 초과 폭발값은 null 로 무력화(세션 445).
  //   "미분양 단지 여부" 판정은 unsoldRate(null 가능) 가 아니라 unsold(수) 로 해야 함(R1/R2 회귀 가드).
  unsold?: number | null;
  unsoldRate?: number | null;
  // 세션689 PR-3 — VIEW apartments_flat 끝 3칸(마이그 20261102000002). 운영 DB 적용 전 JSON 에는 없다(undefined = 지금 화면 그대로).
  /** 이긴 미분양 행의 출처(applyhome·kosis·hold·govlist …) */
  unsoldSource?: string | null;
  /** 지자체 명단 등재 · 수 비공개(이긴 행이 govlist 비공개이고 유효) — 판정·글자는 src/utils/unsoldState.mjs */
  unsoldListedHidden?: boolean | null;
  /** 명단 기준월 말일(YYYY-MM-DD · 이긴 행이 govlist 일 때만) */
  unsoldListedAsOf?: string | null;
  /** 청약홈 수를 만든 공고일(YYYY-MM-DD · 굽기가 붙인다) — 청약홈 수가 아니거나 공고일을 모르면 null */
  unsoldNoticeAsOf?: string | null;
  // 세션719 — 굽기(scripts/_unsold-facts-bake.mjs)가 붙이는 칸. 그 전에 구운 JSON 에는 없다(undefined).
  /** 첫 목록에 드는 근거 — 판정은 src/utils/unsoldFacts.mjs `inUnsoldList` */
  unsoldRecord?: "fact" | "reoffer" | "naver" | null;
  /** 추정한 수라 굽기가 지웠다(지운 단지에만 true) — 관리자 점수표 한 줄에만 쓴다 */
  unsoldEstimated?: boolean;
  /** 가장 최근 추가 모집 공고의 해 */
  reofferYear?: number | null;
  /** 그 시군구 전체 미분양(국토교통부 공식 합계 — 이 단지의 수가 아니다) */
  guUnsold?: number | null;
  /** 구 합계가 가리키는 곳 이름 — 일반구가 있는 시는 통계가 시 하나라 「수원시」(단지의 gu 는 「수원시 권선구」) */
  guUnsoldPlace?: string | null;
  /** 구 합계의 기준월 YYYYMM — 확인 못 하면 null */
  guUnsoldMonth?: string | null;
  /** 그 시도 전체 미분양(국토교통부 공식 합계) — 홈 현황판 막대. 기준월은 guUnsoldMonth 와 같은 회차 */
  sidoUnsold?: number | null;
  /** 세션513: 폴백 0 제거, null 보존(모름=중립). 값은 **구(區) 단위 6개월 거래 합계**. */
  recentTrades6m?: number | null;
  cancelRatio6m?: number | null;
  competitionRate?: number | null;
  // 청약홈 잔여세대 경쟁률 동반 필드 (정보성 — 스코어링 미사용, sanitize 무관)
  competitionSupply?: number | null;
  competitionApplicants?: number | null;
  crimeSafetyGrade?: number | null;
  /** 세션508: 폴백 250 제거, null 보존(모름=중립). scoreRisk 가 BUILDER_DEBT_UNKNOWN_ADJ 처리. */
  builderDebtRatio?: number | null;
  /** 인허가율(연간 인허가 호수 ÷ 가구수, %). 세션501: 폴백 150 제거로 null 이 정상값이 됐다. */
  supplyRatio?: number | null;
  _fallbackSupplyRatio?: boolean;
  _fallbackBuilderDebt?: boolean;
  popGrowth?: number | null;
  netMigration?: number | null;
  housingSupplyLevel?: number | null;
  dataReliability?: number;
  initialSaleRate?: number | null;
  isRegulated?: boolean | null;
  naverSellCount?: number | null;

  // 교통
  subwayDist?: number;
  busRoutes?: number;
  busStopNames?: string[] | null;
  icDist?: number;
  ktxDist?: number;

  // 인프라
  /** 세션508: 폴백 75 제거, null 보존(모름=중립). scoreLocation 이 NOISE_UNKNOWN_SCORE 처리. */
  noise?: number | null;
  hospital?: number;
  hospitalDist?: number;
  mart?: number;
  conv?: number;
  park?: number;
  parkDist?: number;
  cafe?: number;
  culture?: number;
  bank?: number;
  pharmacy?: number;

  // 혜택
  /** 세션508: 폴백 false 제거, null 보존(모름=페널티 없음). scoreRisk 가 `=== false` 만 불이익 처리. */
  loanFree?: boolean | null;
  loanFreePct?: number;
  discountPct?: number;
  optionFree?: boolean;
  optionValue?: number;
  balconyFree?: boolean;
  balconyValue?: number;
  cashback?: number;

  // 상품성
  units?: number;
  parkingRatio?: number;
  floorAreaRatio?: number;
  exclusiveRatio?: number;
  maxFloor?: number;
  devDist?: number;
  presaleParking?: number | null;
  presaleGeneralSupply?: number | null;
  presaleHousingType?: string | null;
  presaleInquiry?: string | null;

  // 관리비·방향·연식·브랜드
  avgMaintenanceCost?: number;
  primaryDirection?: string;
  builder?: string;
  completion?: string | null;

  // 환경·교육
  view?: string;
  sunlight?: string;
  schoolGrade?: string;
  naverSchoolWalkMin?: number | null;
  nearbyChildcare?: NearbyChildcare[] | null;

  // 미래가치 (개발)
  transitDev?: string;
  cityDev?: string;
  industryDev?: string;
  presaleType?: string | null;
  presaleStage?: string | null;
  newSupply?: number;

  // sanitize 내부 플래그
  _regionAvgMaint?: number;
  _noView?: boolean;
  _noNoise?: boolean;
  _noBus?: boolean;
  _noParking?: boolean;
  _noFar?: boolean;
  _noExcl?: boolean;
  _noFloor?: boolean;
  _noSunlight?: boolean;
  _noDiscount?: boolean;
  _noCashback?: boolean;
  _noMaint?: boolean;
  /** area 가 84 로 눌리기 전 원본 null/미기재 여부(세션508 계열 관례). scorePrice 가 면적 버킷 매칭 대상에서 제외할 때 사용. */
  _noArea?: boolean;
  /** 좌표 자리표시 의심(VIEW `apartments_flat` — 세션560) — true 면 이 단지 좌표를 다른 단지가 함께 쓴다. */
  coordShared?: boolean;
  /** sanitize 가 `coordShared === true` 를 보고 세우는 플래그(세션568). scoreLocation/scoreRisk 의 좌표 파생 sub 를 중립 처리할 때 쓴다. */
  _coordUnknown?: boolean;
  /** "한 단지 = 한 장" 다)(세션635) — VIEW 가 내는 묶음 칸. 없으면(옛 정적 JSON) 화면은 옛 규칙으로 돈다(src/lib/dedup.ts). */
  complexKey?: string | null;
  /** 묶음 구성원 id((오) 제외, 비면 대표 id 하나) — 시계열·재공고 수·곧분양 판정용. */
  memberIds?: string[] | null;
  /** 재료 행 id(좌표·건물·파생표·가격을 가져온 행). */
  materialId?: string | null;
  /** 대표 행의 원래 공고 이름(카드 name 은 회차·안내문을 뗀 것). */
  noticeName?: string | null;
  /** dedupApartments 가 붙이는 시계열 통합 조회 id(재료 행 먼저). */
  siblingIds?: string[];

  // 추가 필드 (도메인 확장 — strict 회피)
  [key: string]: unknown;
}

/**
 * 단일 카테고리 점수 결과 (모든 scoreXxx 함수의 공통 반환).
 * scorePrice 는 fairPrice/deviation/fairPriceScope/fairPriceSrc/fairPriceN 추가, scoreBenefit 은 totalWon/rate/noData 추가.
 */
export interface Res {
  total: number;
  subs: Array<SubScore>;
  // scorePrice
  fairPrice?: number;
  deviation?: string | number;
  /**
   * 적정가를 **무엇과 비교해** 구했는가 — complex(같은 단지) / dong_peer(같은 동 또래) / none(비교 거래 없음).
   * 화면이 "적정가 산출 과정"·칩 근거를 설명할 때 이 값을 그대로 쓴다 — 없으면 화면이 제 나름대로
   * 다시 계산해 같은 모달에 서로 다른 괴리율이 뜬다(세션527 적대검증이 잡은 결함). 세션607 에
   * 옛 `fairPriceFromAreaBucket`·`fairPriceFromSidoAvg`(폴백 경로 플래그)를 대신한다.
   */
  fairPriceScope?: "complex" | "dong_peer" | "none";
  /** 적정가에 쓴 거래 종류 — sale(매매) / presale(분양권) / null(범위 none) */
  fairPriceSrc?: "sale" | "presale" | null;
  /** 적정가에 쓴 거래 건수(범위 none 이면 0) */
  fairPriceN?: number;
  // scoreBenefit
  totalWon?: number;
  /** 합계 금액의 실제 구성 — 단일 항목이면 그 이름, 둘 이상이면 "혜택 합계" (세션512) */
  wonSource?: string;
  rate?: string;
  noData?: boolean;
  // calcCats 가 추가
  label?: string;
  key?: string;
  // 다른 도메인별 필드
  [key: string]: unknown;
}

export interface SubScore {
  name: string;
  score: number;
  info?: string;
  detail?: string;
  // scorePrice/Location 등 도메인별 추가 필드
  [key: string]: unknown;
}

/**
 * calcCats 반환 — 6개 카테고리 점수.
 */
export interface Cats {
  price: Res;
  location: Res;
  product: Res;
  benefit: Res;
  risk: Res;
  future: Res;
}

/**
 * PROFILES 의 키 (가중치 프로필 5종).
 * src/constants/profiles.js 의 PROFILES 키.
 */
export type Profile = "live" | "invest" | "newlywed" | "edu" | "retire";

/**
 * PROFILES[profile].w — 6 카테고리 가중치.
 * **불변식**: Object.values(w).reduce((a,b) => a+b) === 100
 * (런타임 검증: WeightEditor.test.jsx L165, subContext.test.js, engine.test.js)
 */
export interface ProfileWeights {
  price: number;
  location: number;
  product: number;
  benefit: number;
  risk: number;
  future: number;
}

/**
 * calcAll/calcCats 의 ctx 인자 — 지역 중위값 맵.
 * computeRegionalMedians(apartments) 의 반환을 그대로 받음.
 */
export interface ScoringContext {
  regionMedians?: Record<
    string,
    {
      pir: number | null;
      // psr 중앙값은 세션609 라) 에 뺐다(computeRegionalMedians — PSR 축 삭제, 세션607 다) · R4)
      unsoldRate: number | null;
      supplyRatio: number | null;
      maint: number | null;
    }
  >;
}
