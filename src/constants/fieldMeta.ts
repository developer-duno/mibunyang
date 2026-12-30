import { BRAND_TIER, LAYOUT_SCORE, resolveBuilder } from "./brands";
import { estimateParkingRatio } from "./parkingEstimate";
import { SENTINEL_RADIUS_KM } from "./sentinels";
import { fmtPrice, fmtMoveIn, fmtRecruitDate, fmtPresaleSchedule, fmtCompetitionRate } from "@/lib/format";
import { fmtArea } from "@/lib/area";
import { UNSOLD_STATE_LABEL, unsoldListSource, unsoldStateOf } from "@/utils/unsoldState.mjs";

// fmt/isEstimated 등 함수의 v/apt 매개변수는 동적 dict — DB row 타입 박제는 BACKLOG-M4c-fieldMeta-apt-type.
// 좁힘 보류 — `any` 사용. 호출처 호환성 우선.
export type FieldMetaEntry = {
  label: string;
  section: string;
  unit?: string;
  hidden?: boolean;
  fmt: (_v: any, _apt?: any) => string;
  isEstimated?: (_v: any, _apt?: any) => any;
  isDefault?: (_v: any) => boolean;
  isNotApplicable?: (_v: any, _apt?: any) => boolean;
};

const n = (v: any, unit: string, fallback = "—"): string => (v != null ? `${v}${unit}` : fallback);
const nk = (v: any, unit: string): string => (v != null ? `${v.toLocaleString("ko-KR")}${unit}` : "—");
// 0 이 "실제 0" 일 수 없는 필드용 — 건물이 서 있으면 연면적·바닥면적이 0 일 수 없으니 0 은 미수집이다.
// 점수 쪽은 이미 그렇게 판정한다(engine.ts `_noFar` → 점수 탭 "정보 없음", 세션 488 감사에서 용적률
// 0% 가 "쾌적한 밀도"로 칭찬되던 사고를 고친 자리). 그런데 표시 쪽만 그 결정을 안 따라와 "0%" 를 그대로
// 내보내, 한 모달 안에서 종합 탭은 "0%" 점수 탭은 "정보 없음" 이라 서로 다른 말을 하고 있었다
// (세션508 적대검증 실측: 198곳/12.4%). 센티널 문구는 형제 필드(heatFuel·corridorType)와 같게 맞춘다.
const nPos = (v: any, unit: string): string => (v != null && v > 0 ? `${v}${unit}` : "미수집");

// 분양 중이 아닌 단지 → presale/competition 필드는 "적용 대상 아님" 분류
// (세션101: 세션100 NULL률 진단으로 confirmed — 1273/2001 단지가 presaleStage null)
const presaleNA = (_v: any, apt?: any): boolean => apt?.presaleStage == null;

// 공기업·신탁·조합은 시공사 신용등급 개념 자체가 없음 → "미등록"이 아니라 "해당없음"
// (세션388 라이브 실측: 미매칭 단지의 51%가 LH/SH·신탁·조합. 판정 정규식 138개사 전수 검증 false positive 0)
// (세션389: LH 정식 법인명 "한국토지주택공사" 가 토큰 누락으로 "미등록" 오표시 → 토지주택공사 토큰 추가, FP 0)
// (세션676 PR-C: builder 는 이제 VIEW 가 고른 공고 시공사가 먼저다 — 이 판정에 걸리는 것은 공고 시공사가 없어
//  원표 값(시행 주체)이 남은 단지뿐이다. 위 51%·아래 611곳은 그 전 실측)
const NO_CREDIT_BUILDER_RE =
  /(LH공사|SH공사|토지주택공사|도시공사|주택도시공사|도시개발공사|개발공사|신탁|자산신탁|토지신탁|조합|정비사업|재개발|재건축|지역주택)/;
const isBuilderNoCreditGrade = (builder: any): boolean =>
  typeof builder === "string" && NO_CREDIT_BUILDER_RE.test(builder);

export const FIELD_META: Record<string, FieldMetaEntry> = {
  // ── 섹션1: 단지 개요 ──
  id: { label: "단지 ID", section: "개요", fmt: (v) => v ?? "—" },
  name: { label: "단지명", section: "개요", fmt: (v) => v ?? "—" },
  dong: { label: "동", section: "개요", fmt: (v) => v ?? "—" },
  gu: { label: "구/시", section: "개요", fmt: (v) => v ?? "—" },
  region: { label: "시/도", section: "개요", fmt: (v) => v ?? "—" },
  area: { label: "전용면적", section: "개요", unit: "㎡", fmt: (v) => (v != null ? fmtArea(v) : "—") },
  price: { label: "분양가", section: "개요", unit: "만원", fmt: (v) => fmtPrice(v) },
  pp: { label: "평당가", section: "개요", unit: "만원", fmt: (v) => nk(v ?? 0, "만원") },
  floors: { label: "층수 범위", section: "개요", fmt: (v) => v ?? "—" },
  // 0층 건물은 없다 → `n`(null 만 검사) 이 아니라 `nPos`(v > 0). 용적률·건폐율과 같은 꼴이다.
  // 세션537: PR #464 가 수집기에서 0 을 sentinel 로 선언했는데 여기가 0 을 "0층"으로 찍고 있었다.
  maxFloor: { label: "최고층", section: "개요", unit: "층", fmt: (v) => nPos(v, "층") },
  units: {
    label: "총세대수",
    section: "개요",
    unit: "세대",
    // 청약홈 계열 행에서 이 값이 단지 총세대수가 아니라 "그 회차 공급 세대수"인 자리가 있다.
    // 미분양(unsold)이 이 값보다 크면 분모가 틀렸다는 신호다 — 숫자 자체가 아니라 "총세대수"라는
    // 라벨이 거짓이 되는 자리라 값을 지우고 "정보 없음"으로 뺀다(예: 총세대수 15·미분양 47).
    // HighlightField 처럼 apt 없이 불릴 수도 있어 apt?.unsold 로 안전하게 접근한다.
    fmt: (v, apt) => {
      if (v == null || v <= 1) return "정보 없음";
      const unsold = apt?.unsold;
      if (unsold != null && Number(unsold) > v) return "정보 없음";
      return nk(v, "세대");
    },
  },
  unsold: {
    label: "미분양 세대",
    section: "개요",
    unit: "세대",
    // 세션689 PR-3: 지자체 명단 등재·수 비공개(VIEW unsoldListedHidden) → 「비공개 (대구시 2026년 9월말 명단)」,
    //   명단 출처 0 → 「0 (… 명단 미등재)」. 글자는 문구표 `UNSOLD_STATE_LABEL`(src/utils/unsoldState.mjs) 한 곳 —
    //   카드 칩·정적 장·점수 detail 과 같은 말. 새 칸이 없으면 옛 그대로(숫자 = N세대 · 0·모름 = 「—」).
    fmt: (v, apt) => {
      const st = unsoldStateOf({ ...(apt ?? {}), unsold: v });
      if (st == null) return nk(v, "세대");
      return UNSOLD_STATE_LABEL[st].field(unsoldListSource(apt));
    },
  },
  // 세션513: ① `resolveBuilder` 경유(표기 변형 68곳이 "기타"로 떨어지던 것 구제 — brands.ts 참조)
  //   ② 조합·신탁·공공은 "기타"가 아니라 **해당없음**이다. "기타"는 배점표의 3군·미등재 칸(5점)을
  //   가리키는 말인데, 애초에 브랜드 등급을 매길 대상이 아닌 시행 주체(실측 611곳/37.1%)에 그 말을 쓰면
  //   "3군 건설사"로 읽힌다. 바로 아래 builderCreditGrade 가 같은 이유로 먼저 고쳐 둔 자리라
  //   판정도 그 헬퍼(isBuilderNoCreditGrade)를 **그대로 재사용**한다 — 두 필드가 어긋나면 안 된다.
  //   점수는 안 바뀐다(어느 쪽이든 brandSc 5점) — 표시만 갈린다.
  //   ③ 세션676 PR-C: 값은 VIEW 의 공고 시공사(공동이면 「대표사 외 N」 — `resolveBuilder` 가 꼬리를 떼고 대표사로
  //   등급을 찾는다)이고, 공고 시공사가 없는 단지만 원표 값이다. 그래서 「해당없음」은 그 남은 단지에만 붙는다.
  builder: {
    label: "시공사",
    section: "개요",
    //   ⚠️ `isNotApplicable` 은 **일부러 안 단다**(아래 builderCreditGrade 와 갈리는 지점).
    //   그 플래그는 `completeness.ts` 에서 `evalTotal = total − na` 로 **완성도 분모에서 필드를 빼는**
    //   용도다. 신용등급은 애초에 존재하지 않는 값이라 빼는 게 맞지만, **시공사명은 수집돼 있다** —
    //   채워진 필드를 "적용 대상 아님"으로 빼면 관리자 완성도가 근거 없이 내려간다(실측: 611곳이
    //   평균 −0.13p·최대 −1p). 여기서 "해당없음"인 것은 이름이 아니라 **브랜드 등급**이고,
    //   그건 아래 fmt 문구만으로 충분히 말해진다.
    fmt: (v) => {
      if (!v) return "—";
      const b = BRAND_TIER[resolveBuilder(v)];
      if (b) return `${v} (${b.tier})`;
      return isBuilderNoCreditGrade(v) ? `${v} (브랜드 해당없음)` : `${v} (기타)`;
    },
  },
  // 잘린 값은 네이버 원문으로 대체 (세션530) — `fmt` 2번째 인자가 행 전체다
  completion: { label: "입주예정", section: "개요", fmt: (v, apt) => fmtMoveIn(v, apt?.presaleMoveIn) },
  layout: {
    label: "평면구조",
    section: "개요",
    fmt: (v) => {
      if (!v) return "—";
      const sc = LAYOUT_SCORE[v];
      return sc ? `${v} (${sc}점)` : v;
    },
  },
  heating: { label: "난방방식", section: "개요", fmt: (v) => v ?? "—" },
  address: { label: "지번 주소", section: "개요", fmt: (v) => v || "—" },
  roadAddress: { label: "도로명 주소", section: "개요", fmt: (v) => v || "—" },
  district: { label: "개발구역", section: "개요", fmt: (v) => v || "—" },
  avgMaintenanceCost: {
    // ⚠️ 이 값은 **네이버 활성 매물에 적힌 관리비의 평균**이다(총관리비 — 경비·청소·수선충당금 포함).
    //    공식 API(`collect-maintenance.mjs`)가 넣는 5개 항목 합계(난방·온수·가스·전기·수도)와는
    //    **재는 범위가 다르다** — 실측(2026-09-23, 950곳): 공식 합계 중앙 8만원 vs 저장값 중앙 11만원.
    //    공식 쪽이 더 정확한 게 아니라 **더 좁다**(공용관리비가 빠져 손님이 실제 내는 돈보다 작다).
    //    그래서 사장님 확정(2026-09-23)으로 **네이버 총관리비를 유지**한다.
    //    다만 "평균"이 무엇의 평균인지 밝히지 않으면 손님이 오해하므로 라벨에 근거를 적는다
    //    ([[name-is-not-content]] — `unsold` 가 매물 수였던 것과 같은 결).
    label: "평균 관리비(매물 기준)",
    section: "개요",
    unit: "만원",
    fmt: (v) => (v != null && v > 0 ? `${v.toLocaleString("ko-KR")}만원` : "미수집"),
  },
  primaryDirection: { label: "대표 향", section: "개요", fmt: (v) => v || "미수집" },
  // ── 섹션2: 가격/시장 ──
  nearbyMedian: {
    label: "주변 아파트 시세",
    section: "가격",
    unit: "만원",
    fmt: (v) => (v ? nk(v, "만원") : "미수집"),
    isEstimated: (v, apt) => apt?._fallbackNearbyMedian,
  },
  // 공시가격 = 정부가 세금 매길 때 쓰는 기준값(MOLIT 공동주택공시가격 시군구 평균, 만원/㎡).
  // 실거래·호가와 뜻이 다르므로 "주변 아파트 시세" 바로 옆에 두되 라벨에 (시군구 평균)을 박아
  // 이 값이 이 단지 값이 아니라 동네 평균임을 드러낸다.
  housingPrice: {
    label: "공시가격(시군구 평균)",
    section: "가격",
    unit: "만원/㎡",
    fmt: (v) => (v != null ? nk(v, "만원/㎡") : "미수집"),
  },
  jeonseRate: {
    label: "전세가율",
    section: "가격",
    unit: "%",
    // 관리자 완성도·전수 표에서 숨김(사장님 결정 10/18 — 구 값 폐지로 늘 빈칸). 세션648 에 구 전세가율과
    // 추정 플래그(_fallbackJeonseRate)를 없앴다. 칸 자체(VIEW·타입) 삭제는 정리 PR.
    hidden: true,
    fmt: (v) => n(v, "%"),
  },
  pir: {
    label: "PIR (소득대비)",
    section: "가격",
    unit: "배",
    fmt: (v) => n(v, "배"),
    isEstimated: (v, apt) => apt?._fallbackPir,
  },
  // `psr`(PSR 주변대비) 항목은 지웠다(세션609 라) — 가격 점수 PSR 축이 세션607 다) 에서 없어졌다(R4).
  //   DB·타입의 칸은 정리 PR 에서 지운다. 관리자 표·서랍에도 더는 안 나온다.
  dataReliability: {
    label: "데이터 신뢰도",
    section: "가격",
    unit: "%",
    fmt: (v) => n(v, "%"),
    isEstimated: (v, apt) => apt?._fallbackDataReliability,
  },
  unsoldRate: {
    label: "미분양률",
    section: "가격",
    unit: "%",
    fmt: (v) => n(v, "%"),
    isDefault: (v) => v === 0,
    isEstimated: (v, apt) => apt?._fallbackUnsoldRate,
  },
  recentTrades6m: {
    label: "구 최근6개월 거래",
    section: "가격",
    unit: "건",
    fmt: (v) => (v != null ? `${v}건` : "미수집"),
  },
  supplyRatio: {
    label: "공급비율",
    section: "가격",
    unit: "%",
    fmt: (v) => n(v, "%"),
    isEstimated: (v, apt) => apt?._fallbackSupplyRatio,
  },
  builderCreditGrade: {
    // 세션592: 신용평가사 등급이 아니라 부채비율로 계산한 구간(`dart-builders.mjs estimateCreditGrade`)이라 이름을
    //   사실대로 바꿨다. 손님 화면에는 이 값이 나오지 않는다(관리자 전수 표에만 — `tabExtraFields` INTERNAL_ONLY).
    label: "시공사 부채비율 구간(계산값)",
    section: "가격",
    fmt: (v, apt) => v ?? (isBuilderNoCreditGrade(apt?.builder) ? "해당없음" : "—"),
    isNotApplicable: (v, apt) => v == null && isBuilderNoCreditGrade(apt?.builder),
  },
  builderDebtRatio: {
    label: "시공사 부채비율",
    section: "가격",
    unit: "%",
    fmt: (v) => n(v, "%"),
    isEstimated: (v, apt) => apt?._fallbackBuilderDebt,
  },
  // 세션 508: null 은 "없음"이 아니라 "미수집" (수집률 0% — 모름을 없음으로 표시하면 거짓)
  hugGuarantee: { label: "HUG 보증", section: "가격", fmt: (v) => (v == null ? "미수집" : v ? "있음" : "없음") },
  isRegulated: { label: "규제지역", section: "가격", fmt: (v) => (v ? "예" : "아니오") },
  dsr40pass: {
    label: "DSR 40% 통과",
    section: "가격",
    fmt: (v) => (v === true ? "통과" : v === false ? "미통과" : "—"),
  },
  popGrowth: {
    label: "인구증감률",
    section: "가격",
    unit: "%",
    fmt: (v) => (v != null ? `${v > 0 ? "+" : ""}${v}%` : "—"),
  },
  nearbyBuildYear: {
    label: "주변 평균 건축연도",
    section: "가격",
    fmt: (v) => (v != null ? `${v}년` : "미수집"),
    isEstimated: (v, apt) => apt?._fallbackNearbyBuildYear,
  },
  avgFloor: {
    label: "평균 거래 층수",
    section: "가격",
    unit: "층",
    fmt: (v) => (v != null ? `${v}층` : "미수집"),
    isEstimated: (v, apt) => apt?._fallbackAvgFloor,
  },
  floorRange: { label: "거래 층수 범위", section: "가격", fmt: (v) => v ?? "미수집" },
  cancelRatio6m: {
    label: "계약해제율",
    section: "안전",
    unit: "%",
    fmt: (v) => (v != null ? `${v}%` : "미수집"),
    isEstimated: (v, apt) => apt?._fallbackCancelRatio6m,
  },
  // ── 청약 경쟁률 ──
  competitionRate: {
    label: "청약 경쟁률",
    section: "안전",
    fmt: (v) => fmtCompetitionRate(v),
    isNotApplicable: presaleNA,
  },
  competitionSupply: {
    label: "공급세대수(청약)",
    section: "안전",
    unit: "세대",
    fmt: (v) => (v != null ? nk(v, "세대") : "미수집"),
    isNotApplicable: presaleNA,
  },
  competitionApplicants: {
    label: "청약신청수",
    section: "안전",
    unit: "명",
    fmt: (v) => (v != null ? nk(v, "명") : "미수집"),
    isNotApplicable: presaleNA,
  },
  // ── 무순위 공고 이벤트 (applyhome_events 시계열 집계) ──
  unsoldEventCount: { label: "무순위 공고 횟수", section: "안전", fmt: (v) => ((v ?? 0) > 0 ? `${v}회` : "—") },
  lastUnsoldEventAt: {
    label: "최근 무순위 공고일",
    section: "안전",
    fmt: (v) => (v ? new Date(v).toLocaleDateString("ko-KR") : "—"),
  },
  crimeSafetyGrade: { label: "치안 안전등급", section: "안전", fmt: (v) => (v != null ? `${v}등급` : "미수집") },
  police: { label: "경찰관서(3km)", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  policeDist: { label: "경찰관서 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "미수집") },
  // ── 보육/의료/환경 ──
  childcare: { label: "어린이집/유치원(1km)", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  childcareDist: { label: "어린이집 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "미수집") },
  emergency: { label: "응급의료기관", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  emergencyDist: { label: "응급의료 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "미수집") },
  airQuality: {
    label: "대기질",
    section: "입지",
    // ⚠️ **두 시간축을 섞지 않는다**(세션560). 채점에 쓰는 건 3년 평균이고, `grade`/`pm25` 최상위
    //    키는 오늘 한 시점 값이다. 옛 표기는 오늘 값만 보여줘, 옆에 놓인 점수(3년 평균 기준)와
    //    손님이 맞대면 앞뒤가 안 맞았다([[score-meaning-and-wording-are-a-pair]] §1).
    // ⚠️ 세션603: 옛 "오늘: grade" 칸을 지웠다 — 실시간 수집을 멈췄고(사장님 결정), 주 1회 값을 "오늘"로
    //    보여 온 것 자체가 거짓이었다. 전환 기간에 옛 grade 가 남아 있어도 그리지 않는다.
    fmt: (v) => {
      const parts: string[] = [];
      if (v?.annual?.pm25 != null) {
        parts.push(`3년평균 PM2.5: ${v.annual.pm25}`);
        if (v.annual.pm10 != null) parts.push(`PM10: ${v.annual.pm10}`);
      }
      return parts.length ? parts.join(" / ") : "미수집";
    },
  },
  noxiousDist: { label: "혐오시설 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "없음") },
  // ── 지역 활력 (KOSIS 시군구 단위, 세션 433) ──
  fertilityRate: { label: "합계출산율", section: "입지", fmt: (v) => (v != null ? `${v}명` : "미수집") },
  doctorsPer1k: {
    label: "인구 천명당 의사수",
    section: "입지",
    unit: "명",
    fmt: (v) => (v != null ? `천명당 ${v}명` : "미수집"),
  },
  hospitalBedsPer1k: {
    label: "인구 천명당 병상수",
    section: "입지",
    unit: "개",
    fmt: (v) => (v != null ? `천명당 ${v}개` : "미수집"),
  },
  netMigration: {
    label: "순이동",
    section: "가격",
    unit: "명",
    fmt: (v) => (v != null ? `${v > 0 ? "+" : ""}${v.toLocaleString("ko-KR")}명` : "미수집"),
  },
  housingSupplyLevel: {
    label: "주택보급률",
    section: "가격",
    unit: "%",
    fmt: (v) => n(v, "%", "미수집"),
  },
  // ── 지역 시장 통계 (KOSIS HUG) ──
  priceIndex: {
    label: "분양가격지수",
    section: "가격",
    unit: "2014=100",
    fmt: (v) => (v != null ? v.toFixed(1) : "미수집"),
  },
  avgPriceSqm: {
    label: "㎡당 평균분양가",
    section: "가격",
    unit: "천원/㎡",
    fmt: (v) => (v != null ? nk(v, "천원") : "미수집"),
  },
  newSupply: {
    label: "신규 분양세대수",
    section: "안전",
    unit: "세대",
    fmt: (v) => (v != null ? nk(v, "세대") : "미수집"),
  },
  initialSaleRate: { label: "초기분양률", section: "안전", unit: "%", fmt: (v) => (v != null ? `${v}%` : "미수집") },
  landCostRatio: { label: "대지비 비율", section: "가격", unit: "%", fmt: (v) => (v != null ? `${v}%` : "미수집") },
  // ── 섹션3: 입지/교통/교육/환경 ──
  subwayDist: {
    label: "지하철 거리",
    section: "입지",
    unit: "m",
    fmt: (v) => (v == null ? "—" : v >= 9000 ? "없음(9999)" : `${v}m`),
    isDefault: (v) => v === 9999,
  },
  busRoutes: { label: "버스 노선", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  icDist: {
    label: "IC 거리",
    section: "입지",
    unit: "km",
    // 수집 sentinel = 99 (측정 반경 밖, devDist 패턴) — scoreLocation 도 90 이상을 미실측 취급
    // ⚠️ 세션591: 손님 입지 탭은 이 fmt 를 더는 안 쓴다(옛 "교통 상세" 카드 해체) — 거리 점 그림이
    //   99 를 "20km 안에 없음"(sentinels.ts SENTINEL_RADIUS_KM)으로 그린다. 세션594: 이 fmt(관리자 전수 표 등)도
    //   같은 말 — 옛 "반경 밖"은 상세 그림과 다른 말이었다.
    fmt: (v) => (v == null ? "—" : v >= 90 ? `${SENTINEL_RADIUS_KM.icDist}km 안에 없음` : `${v}km`),
    isDefault: (v) => v === 99,
  },
  ktxDist: {
    label: "KTX 거리",
    section: "입지",
    unit: "km",
    fmt: (v) => (v == null ? "—" : v >= 90 ? `${SENTINEL_RADIUS_KM.ktxDist}km 안에 없음` : `${v}km`),
    isDefault: (v) => v === 99,
  },
  schoolScore: { label: "학군 점수", section: "입지", fmt: (v) => n(v, "점") },
  schoolGrade: { label: "학군 등급", section: "입지", fmt: (v) => v ?? "—" },
  hospital: { label: "병원", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  mart: { label: "대형마트", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  conv: { label: "편의점", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  park: { label: "공원", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  cafe: { label: "카페", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  culture: { label: "문화시설", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  bank: { label: "은행", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  pharmacy: { label: "약국", section: "입지", unit: "개", fmt: (v) => n(v, "개") },
  // 거리 4종 (세션 487 PR-5) — 수집은 계속 하고 있었는데 `FIELD_META` 에 없어서
  // `LOCATION_SECTIONS` 의 짝이 `null` 로 비어 있었다. 즉 **한 번도 화면에 안 나온 자료**다.
  // 실측 채움률: bank 96.7% · cafe 95.3% · culture 97.2% · pharmacy 76.5%.
  bankDist: { label: "은행 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "—") },
  cafeDist: { label: "카페 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "—") },
  cultureDist: { label: "문화시설 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "—") },
  pharmacyDist: { label: "약국 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "—") },
  hospitalDist: { label: "병원 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "—") },
  martDist: { label: "대형마트 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "—") },
  convDist: { label: "편의점 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "—") },
  parkDist: { label: "공원 거리", section: "입지", unit: "m", fmt: (v) => (v != null ? `${v}m` : "—") },
  view: { label: "조망", section: "입지", fmt: (v) => v ?? "—" },
  sunlight: { label: "일조", section: "입지", fmt: (v) => v ?? "—" },
  noise: { label: "소음", section: "입지", unit: "dB", fmt: (v) => n(v, "dB") },
  noxious: { label: "혐오시설", section: "입지", fmt: (v) => ((v || []).length ? (v || []).join(", ") : "없음") },
  subwayName: { label: "최근접 지하철역", section: "입지", fmt: (v) => v || "—" },
  subwayLines: { label: "지하철 노선", section: "입지", fmt: (v) => v || "—" },
  busStopNames: {
    label: "주변 버스정류장",
    section: "입지",
    fmt: (v) => (v ? v.split(",").slice(0, 5).join(", ") : "—"),
  },
  // ── 섹션4: 상품성/건축 ──
  // 세션576 D5: 실측 주차 비율이 없으면 점수 탭(scoreProduct 주차 항목)과 **같은 산식·같은 꼴**로
  //   `추정 N대/세대` 를 보인다 — 점수 탭은 그 추정치로 채점하는데 종합 탭만 "—" 라 서로 다른 말을 했다(78곳).
  //   HighlightField 처럼 apt 없이 불릴 수 있어 apt 가 없으면 추정하지 않는다.
  parkingRatio: {
    label: "주차 비율",
    section: "상품성",
    unit: "대/세대",
    fmt: (v, apt) => {
      if (v == null && apt) {
        const est = estimateParkingRatio(apt.presaleParking, apt.units, apt.presaleGeneralSupply);
        if (est != null) return `추정 ${est.toFixed(2)}대/세대`;
      }
      return n(v, "대/세대");
    },
  },
  floorAreaRatio: { label: "용적률", section: "상품성", unit: "%", fmt: (v) => nPos(v, "%") },
  energyGrade: { label: "에너지 등급", section: "상품성", fmt: (v) => n(v, "등급") },
  greenBldg: { label: "녹색건축", section: "상품성", hidden: true, fmt: (v) => v || "미인증" },
  quakeDesign: {
    label: "내진설계",
    section: "상품성",
    fmt: (v) => (v === true ? "적용" : v === false ? "미적용" : "미수집"),
  },
  // 0층 건물·용적률 0%·건폐율 0% 와 같은 꼴 — 전용률 0% 도 물리적으로 불가능해 0 은 미수집이다.
  // 점수 쪽은 이미 그렇게 판정한다(engine.ts `_noExcl` → 점수 탭 "정보 없음"). 그런데 이 필드만
  // `n`(null 만 검사)이라 "0%"를 그대로 내보내, 같은 모달 안에서 종합 탭 "0%" vs 점수 탭 "정보 없음"
  // 으로 갈리고 있었다(형제 필드 maxFloor L50·용적률 L374·건폐율 L386 은 이미 nPos). 현재 DB 에
  // 정확히 0인 행은 0건이라 잠복 상태 — PR #464 가 수집기 유입만 막고 이 자리는 안 고쳐져 있었다.
  exclusiveRatio: { label: "전용률", section: "상품성", unit: "%", fmt: (v) => nPos(v, "%") },
  hasPool: { label: "수영장", section: "상품성", fmt: (v) => (v ? "있음" : "없음") },
  heatFuel: { label: "난방연료", section: "상품성", fmt: (v) => v || "미수집" },
  corridorType: { label: "복도유형", section: "상품성", fmt: (v) => v || "미수집" },
  buildingCoverageRatio: { label: "건폐율", section: "상품성", unit: "%", fmt: (v) => nPos(v, "%") },
  // ── 섹션5: 혜택/할인 ──
  discountPct: { label: "할인율", section: "혜택", unit: "%", fmt: (v) => n(v ?? 0, "%"), isDefault: (v) => v === 0 },
  loanFree: { label: "무이자 대출", section: "혜택", fmt: (v) => (v ? "있음" : "없음") },
  loanFreePct: {
    label: "무이자 비율",
    section: "혜택",
    unit: "%",
    fmt: (v) => n(v ?? 0, "%"),
    isDefault: (v) => v === 0,
  },
  optionFree: { label: "옵션 무상", section: "혜택", fmt: (v) => (v ? "있음" : "없음") },
  optionValue: {
    label: "옵션 가치",
    section: "혜택",
    unit: "만원",
    fmt: (v) => nk(v ?? 0, "만원"),
    isDefault: (v) => v === 0,
  },
  balconyFree: { label: "발코니 확장 무상", section: "혜택", fmt: (v) => (v ? "있음" : "없음") },
  balconyValue: {
    label: "발코니 가치",
    section: "혜택",
    unit: "만원",
    fmt: (v) => nk(v ?? 0, "만원"),
    isDefault: (v) => v === 0,
  },
  cashback: {
    label: "캐시백",
    section: "혜택",
    unit: "만원",
    fmt: (v) => nk(v ?? 0, "만원"),
    isDefault: (v) => v === 0,
  },
  contractDiscount: { label: "계약금 할인", section: "혜택", fmt: (v) => (v ? "있음" : "없음") },
  benefits: { label: "혜택 목록", section: "혜택", fmt: (v) => ((v || []).length ? (v || []).join(", ") : "없음") },
  // ── 섹션6: 네이버 교차검증 ──
  naverNearbyMedian: {
    label: "네이버 주변 중위가",
    section: "교차검증",
    unit: "만원",
    fmt: (v) => (v != null ? nk(v, "만원") : "미수집"),
  },
  naverNearbyAvg: {
    label: "네이버 주변 평균가",
    section: "교차검증",
    unit: "만원",
    // ⚠️ 손님 화면에서 뺀 필드다 — 근거·처리 위치는 `lib/tabExtraFields` 의
    //    `INTERNAL_ONLY_FIELDS`. 여기 `hidden: true` 를 쓰면 관리자 전수 표에서도
    //    사라진다(`FieldTable.visibleFields`)라서 쓰지 않았다.
    fmt: (v) => (v != null ? nk(v, "만원") : "미수집"),
  },
  naverJeonseRate: {
    label: "네이버 전세가율",
    section: "교차검증",
    unit: "%",
    fmt: (v) => (v != null ? n(v, "%") : "미수집"),
  },
  naverSellCount: {
    label: "매매 매물",
    section: "교차검증",
    unit: "건",
    fmt: (v) => (v != null ? n(v, "건") : "미수집"),
  },
  naverJeonseCount: {
    label: "전세 매물",
    section: "교차검증",
    unit: "건",
    fmt: (v) => (v != null ? n(v, "건") : "미수집"),
  },
  naverWolseCount: {
    label: "월세 매물",
    section: "교차검증",
    unit: "건",
    fmt: (v) => (v != null ? n(v, "건") : "미수집"),
  },
  naverBuildYear: { label: "네이버 평균 건축연도", section: "교차검증", fmt: (v) => (v != null ? `${v}년` : "미수집") },
  naverAvgFloor: {
    label: "네이버 평균 층수",
    section: "교차검증",
    unit: "층",
    fmt: (v) => (v != null ? `${v}층` : "미수집"),
  },
  naverSchoolWalkMin: {
    label: "최근접 초등 도보",
    section: "교차검증",
    unit: "분",
    fmt: (v) => (v != null ? n(v, "분") : "미수집"),
  },
  naverNearbyCount: {
    label: "주변 단지 수",
    section: "교차검증",
    unit: "개",
    fmt: (v) => (v != null ? n(v, "개") : "미수집"),
  },
  naverFetchedAt: {
    label: "수집 시점",
    section: "교차검증",
    fmt: (v) => (v ? new Date(v).toLocaleDateString("ko-KR") : "미수집"),
  },
  // ── 섹션7: 미래가치 ──
  transitDev: { label: "교통 개발", section: "미래", fmt: (v) => v || "없음" },
  devDist: {
    label: "개발지 거리",
    section: "미래",
    unit: "km",
    fmt: (v) => (v == null ? "—" : v >= 90 ? "없음" : `${v}km`),
    isDefault: (v) => v === 99,
  },
  cityDev: { label: "도시 개발", section: "미래", fmt: (v) => v || "없음" },
  industryDev: { label: "산업 개발", section: "미래", fmt: (v) => v || "없음" },
  // ── 섹션8: 건축HUB 에너지 ──
  elecUsageKwh: {
    label: "월 전기사용량",
    section: "에너지",
    unit: "kWh",
    hidden: true,
    fmt: (v) => (v != null ? `${v.toLocaleString("ko-KR")} kWh` : "미수집"),
  },
  gasUsageMj: {
    label: "월 가스사용량",
    section: "에너지",
    unit: "MJ",
    hidden: true,
    fmt: (v) => (v != null ? `${v.toLocaleString("ko-KR")} MJ` : "미수집"),
  },
  energyCollectedAt: {
    label: "에너지 수집 시점",
    section: "에너지",
    hidden: true,
    fmt: (v) => (v ? new Date(v).toLocaleDateString("ko-KR") : "미수집"),
  },
  // ── 섹션10: 네이버 분양정보 ──
  presaleMinPrice: {
    label: "분양 최저가",
    section: "분양",
    unit: "만원",
    fmt: (v) => (v != null ? fmtPrice(v) : "미수집"),
    isNotApplicable: presaleNA,
  },
  presaleMaxPrice: {
    label: "분양 최고가",
    section: "분양",
    unit: "만원",
    fmt: (v) => (v != null ? fmtPrice(v) : "미수집"),
    isNotApplicable: presaleNA,
  },
  presalePp: {
    label: "평당 분양가",
    section: "분양",
    unit: "만원",
    fmt: (v) => (v != null ? nk(v, "만원") : "미수집"),
    isNotApplicable: presaleNA,
  },
  presaleType: { label: "분양유형", section: "분양", fmt: (v) => v ?? "미수집", isNotApplicable: presaleNA },
  presaleStage: { label: "분양단계", section: "분양", fmt: (v) => v ?? "미수집" },
  presaleStageCode: { label: "분양단계코드", section: "분양", hidden: true, fmt: (v) => v ?? "—" },
  presaleHousingType: { label: "주택유형", section: "분양", fmt: (v) => v ?? "미수집", isNotApplicable: presaleNA },
  presaleGeneralSupply: {
    label: "일반분양 세대",
    section: "분양",
    unit: "세대",
    fmt: (v) => (v != null ? nk(v, "세대") : "미수집"),
    isNotApplicable: presaleNA,
  },
  presaleBuildings: {
    label: "동수",
    section: "분양",
    unit: "동",
    fmt: (v) => (v != null ? n(v, "동") : "미수집"),
    isNotApplicable: presaleNA,
  },
  presaleParking: {
    label: "주차대수",
    section: "분양",
    unit: "대",
    // 세션576 D5: 0 은 네이버 원천 미기재다(주차 0면 아파트는 없다) — `nPos` 와 같은 판정, 천 단위 쉼표는 유지.
    fmt: (v) => (v != null && v > 0 ? nk(v, "대") : "미수집"),
    isNotApplicable: presaleNA,
  },
  presaleMoveIn: { label: "입주시기", section: "분양", fmt: (v) => v ?? "미수집", isNotApplicable: presaleNA },
  presaleRecruitDate: {
    label: "분양시기",
    section: "분양",
    fmt: (v) => (v ? fmtRecruitDate(v) : "미수집"),
    isNotApplicable: presaleNA,
  },
  presaleSchedule: {
    label: "분양일정",
    section: "분양",
    fmt: (v) => fmtPresaleSchedule(v),
    isNotApplicable: presaleNA,
  },
  presaleInquiry: { label: "분양문의", section: "분양", fmt: (v) => v ?? "미수집", isNotApplicable: presaleNA },
  presaleFeatures: { label: "특징", section: "분양", fmt: (v) => v ?? "미수집", isNotApplicable: presaleNA },
  presaleImageUrl: { label: "대표이미지", section: "분양", hidden: true, fmt: (v) => (v ? "있음" : "없음") },
  naverPresaleNo: { label: "네이버 분양번호", section: "분양", hidden: true, fmt: (v) => v ?? "—" },
  naverPresaleSeq: { label: "네이버 공고순번", section: "분양", hidden: true, fmt: (v) => v ?? "—" },
  presaleFetchedAt: {
    label: "분양정보 수집시점",
    section: "분양",
    fmt: (v) => (v ? new Date(v).toLocaleDateString("ko-KR") : "미수집"),
    isNotApplicable: presaleNA,
  },
};

export const FIELD_SECTIONS: { key: string; label: string; fields: string[] }[] = [
  {
    key: "개요",
    label: "단지 개요",
    fields: [
      "id",
      "name",
      "dong",
      "gu",
      "region",
      "address",
      "roadAddress",
      "district",
      "area",
      "price",
      "pp",
      "floors",
      "maxFloor",
      "units",
      "unsold",
      "builder",
      "completion",
      "layout",
      "heating",
      "avgMaintenanceCost",
      "primaryDirection",
    ],
  },
  {
    key: "가격",
    label: "가격/시장 지표",
    fields: [
      "nearbyMedian",
      "housingPrice",
      "pir",
      "dataReliability",
      "nearbyBuildYear",
      "avgFloor",
      "floorRange",
      "priceIndex",
      "avgPriceSqm",
      "landCostRatio",
      "netMigration",
      "housingSupplyLevel",
    ],
  },
  {
    key: "안전",
    label: "안전도/리스크",
    fields: [
      "unsoldRate",
      "competitionRate",
      "competitionSupply",
      "competitionApplicants",
      "unsoldEventCount",
      "lastUnsoldEventAt",
      "crimeSafetyGrade",
      "recentTrades6m",
      "cancelRatio6m",
      "supplyRatio",
      "builderCreditGrade",
      "builderDebtRatio",
      "hugGuarantee",
      "isRegulated",
      "dsr40pass",
      "popGrowth",
      "newSupply",
      "initialSaleRate",
    ],
  },
  {
    key: "입지",
    label: "입지/교통/교육/환경",
    fields: [
      "subwayDist",
      "subwayName",
      "subwayLines",
      "busRoutes",
      "busStopNames",
      "icDist",
      "ktxDist",
      "schoolScore",
      "schoolGrade",
      "hospital",
      "hospitalDist",
      "mart",
      "martDist",
      "conv",
      "convDist",
      "park",
      "parkDist",
      // 거리 4종은 세션 487 PR-5 에 처음 등재 — 개수(cafe/culture/bank/pharmacy)만 있고
      // 거리는 빠져 있었다. ⚠️ 섹션 목록이 **두 벌**이다(여기 = 관리자 전수 표,
      // `lib/dataSections.ts` = 손님 탭). 한쪽만 고치면 `fieldMeta.test.js` 의
      // "hidden 아닌 모든 키가 섹션에 포함" 가드가 잡는다 — 실제로 잡혔다.
      "cafe",
      "cafeDist",
      "culture",
      "cultureDist",
      "bank",
      "bankDist",
      "pharmacy",
      "pharmacyDist",
      "police",
      "policeDist",
      "childcare",
      "childcareDist",
      "emergency",
      "emergencyDist",
      "view",
      "sunlight",
      "noise",
      "noxious",
      "noxiousDist",
      "airQuality",
      "fertilityRate",
      "doctorsPer1k",
      "hospitalBedsPer1k",
    ],
  },
  {
    key: "상품성",
    label: "상품성/건축",
    fields: [
      "parkingRatio",
      "floorAreaRatio",
      "energyGrade",
      "greenBldg",
      "quakeDesign",
      "exclusiveRatio",
      "hasPool",
      "heatFuel",
      "corridorType",
      "buildingCoverageRatio",
    ],
  },
  {
    key: "혜택",
    label: "혜택/할인",
    fields: [
      "discountPct",
      "loanFree",
      "loanFreePct",
      "optionFree",
      "optionValue",
      "balconyFree",
      "balconyValue",
      "cashback",
      "contractDiscount",
      "benefits",
    ],
  },
  { key: "미래", label: "미래가치", fields: ["transitDev", "devDist", "cityDev", "industryDev"] },
  {
    key: "교차검증",
    label: "네이버 교차검증",
    fields: [
      "naverNearbyMedian",
      "naverNearbyAvg",
      "naverJeonseRate",
      "naverSellCount",
      "naverJeonseCount",
      "naverWolseCount",
      "naverBuildYear",
      "naverAvgFloor",
      "naverSchoolWalkMin",
      "naverNearbyCount",
      "naverFetchedAt",
    ],
  },
  {
    key: "분양",
    label: "네이버 분양정보",
    fields: [
      "presaleMinPrice",
      "presaleMaxPrice",
      "presalePp",
      "presaleType",
      "presaleStage",
      "presaleStageCode",
      "presaleHousingType",
      "presaleGeneralSupply",
      "presaleBuildings",
      "presaleParking",
      "presaleMoveIn",
      "presaleRecruitDate",
      "presaleSchedule",
      "presaleInquiry",
      "presaleFeatures",
      "presaleImageUrl",
      "naverPresaleNo",
      "naverPresaleSeq",
      "presaleFetchedAt",
    ],
  },
];
