import { BRAND_TIER, LAYOUT_SCORE, resolveBuilder } from "@/constants/brands";
import {
  tierMin,
  tierMax,
  UNIT_TIERS,
  UNIT_UNKNOWN_SCORE,
  UNIT_SMALL_SCORE,
  PARKING_TIERS,
  PARKING_LOW_SCORE,
  PARKING_UNKNOWN_SCORE,
  FAR_TIERS,
  FAR_HIGH_SCORE,
  FAR_UNKNOWN_SCORE,
  ENERGY_SCORES,
  ENERGY_DEFAULT,
  GREEN_BLDG_SCORES,
  EXCL_RATIO_TIERS,
  EXCL_LOW_SCORE,
  EXCL_UNKNOWN_SCORE,
  FLOOR_TIERS,
  FLOOR_LOW_SCORE,
  FLOOR_UNKNOWN_SCORE,
  PRODUCT_MAX,
  HOUSING_TYPE_CAP_DEFAULT,
  HOUSING_TYPE_CAP_NON_APT,
} from "@/constants/scoringTiers";
import type { Apt, Res } from "@/types/scoring";

const IS_DEV =
  typeof import.meta !== "undefined" && !!(import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV;

/**
 * 상품성 점수 (0~100). 9개 항목 합산 후 PRODUCT_MAX 합으로 정규화.
 *
 * PRODUCT_MAX 합계 = 100 (CLAUDE.md L44, 9개 max 합):
 *   brand · units · parking · far · energy · excl · layout · quake · struct
 * 정규화: `Math.max(0, Math.min(rawTotal / maxPossible × 100, 100))`.
 *
 * 핵심 보정:
 *   - 주택유형별 브랜드 상한: presaleHousingType이 "오피스텔"/"도시형" 포함 시
 *     HOUSING_TYPE_CAP_NON_APT(15), 그 외 HOUSING_TYPE_CAP_DEFAULT(20).
 *   - hasPool 보너스: unitSc + 3, 상한 15.
 *   - units ≤ 1: UNIT_UNKNOWN_SCORE(중립 8점) — 0/1 동시 처리.
 *   - 세션539: 용적률(`_noFar`)·전용률(`_noExcl`)·최고층(`_noFloor`)·주차(`_noParking`)는 각각 FAR_UNKNOWN_SCORE(7)·EXCL_UNKNOWN_SCORE(6)·FLOOR_UNKNOWN_SCORE(4)·
 *     PARKING_UNKNOWN_SCORE(8) 로 중립 채점 — 예전엔 가짜 값(300%·60%·10층·0.5대)을 대입해
 *     최하 구간 점수를 줬다(CLAUDE.md "unknown(null) 처리 원칙" 참고).
 *
 * null 처리: `apt.units ?? 0`, `apt.childcare ?? 0` 등 `??` 사용.
 *
 * @example
 * // PRODUCT_MAX 9항목 합 = 100
 * Object.values(PRODUCT_MAX).reduce((a, b) => a + b, 0) === 100  // true
 */
export function scoreProduct(apt: Apt): Res {
  // 세션513: `resolveBuilder` 경유. 옛 코드는 `apt.builder` 를 BRAND_TIER 에 직조회해서,
  //   "수집기가 저장 전에 이미 정규화해 뒀다"는 가정에 기대고 있었다 — 그 가정이 깨지면
  //   ("주식회사 대우건설" 같은 표기) 조용히 미등재 5점으로 떨어진다. 여기서 한 번 더 정규화한다.
  const builder = resolveBuilder(apt.builder as string | null | undefined);
  const brand = (BRAND_TIER as Record<string, { score: number; tier: string }>)[builder];
  if (!brand && IS_DEV) console.warn(`[scoring] Unknown builder: "${builder}"`);
  const b = brand || { score: 5, tier: "기타" };
  // 주택유형별 브랜드 상한: 오피스텔/도시형 → 15, 아파트/null → 20
  const housingType = apt.presaleHousingType as string | undefined;
  const housingCap =
    housingType != null && (housingType.includes("오피스텔") || housingType.includes("도시형"))
      ? HOUSING_TYPE_CAP_NON_APT
      : HOUSING_TYPE_CAP_DEFAULT;
  const brandSc = Math.min(b.score, housingCap);
  const units = (apt.units ?? 0) as number;
  let unitSc: number = units <= 1 ? UNIT_UNKNOWN_SCORE : tierMin(units, UNIT_TIERS, UNIT_SMALL_SCORE);
  if (apt.hasPool) unitSc = Math.min(unitSc + 3, 15);
  // 실측 주차 비율이 없으면 모름 — 분양 공고 주차대수를 세대수로 나눈 추정은 세션719(👤 12-31)에 뺐다.
  const parkingRatio = (apt.parkingRatio ?? 0.5) as number;
  const parkSc: number = apt._noParking
    ? PARKING_UNKNOWN_SCORE
    : tierMin(parkingRatio, PARKING_TIERS, PARKING_LOW_SCORE);
  // 세션539: `_noFar` 면 가짜 값(300%, FAR_HIGH_SCORE 최하점으로 이어짐) 대신 중립 점수를 직접 준다.
  const floorAreaRatio = apt.floorAreaRatio as number;
  const farSc: number = apt._noFar ? FAR_UNKNOWN_SCORE : tierMax(floorAreaRatio, FAR_TIERS, FAR_HIGH_SCORE);
  const energyGrade = apt.energyGrade as string | number | undefined;
  const greenBldg = apt.greenBldg as string | undefined;
  const energySc: number =
    ((ENERGY_SCORES as Record<string, number>)[String(energyGrade)] ?? ENERGY_DEFAULT) +
    ((GREEN_BLDG_SCORES as Record<string, number>)[String(greenBldg)] || 0);
  // 세션539: `_noExcl` 면 가짜 값(60%, EXCL_LOW_SCORE 최하점으로 이어짐) 대신 중립 점수를 직접 준다.
  const exclusiveRatio = apt.exclusiveRatio as number;
  const exclSc: number = apt._noExcl ? EXCL_UNKNOWN_SCORE : tierMin(exclusiveRatio, EXCL_RATIO_TIERS, EXCL_LOW_SCORE);
  const layout = apt.layout as string | undefined;
  const layoutSc = (LAYOUT_SCORE as Record<string, number>)[String(layout)] || 3;
  // 세션508: 내진설계는 이진(있음/없음) 필드 — `=== false`(확인된 미적용)일 때만 0점. null(모름)·true
  //   무페널티. 채워진 800/2,043건 중 98.9%(791/800)가 보유 — 우리 모수(신축 분양 아파트)는
  //   내진설계 의무 대상(2017.12 확대)이라 미수집을 "미적용"으로 단정하면 안 된다.
  const quakeDesign = apt.quakeDesign as boolean | null | undefined;
  const quakeSc = quakeDesign === false ? 0 : 5;
  // 세션537 이 `?? 10`(null 만 잡던 폴백)을 `_noFloor ? 10 : ...` 로 바꿔 0-sentinel 을 맞췄지만,
  //   당시엔 FLOOR_TIERS(35/25/15) 상 0·10 이 둘 다 FLOOR_LOW_SCORE(2) 라 점수만으로는 `_noFloor`
  //   플래그 되돌림을 못 잡았다(문구가 실질 가드였다). 세션539 가 그 가짜 값(10) 대입 자체를 없애고
  //   FLOOR_UNKNOWN_SCORE(4) 를 직접 주면서 이제 점수도 갈린다 — `_noFloor` 가 되돌아가면(0/null 을
  //   다시 실값으로 취급하면) tierMin(0,...)=FLOOR_LOW_SCORE(2) 대 그대로면 FLOOR_UNKNOWN_SCORE(4)
  //   로 값 자체가 달라진다(engine.test.js "최고층 0 은 null 과 동일 취급" 참고).
  const maxFloor = apt.maxFloor as number;
  const structSc: number = apt._noFloor ? FLOOR_UNKNOWN_SCORE : tierMin(maxFloor, FLOOR_TIERS, FLOOR_LOW_SCORE);
  const rawTotal = brandSc + unitSc + parkSc + farSc + energySc + exclSc + layoutSc + quakeSc + structSc;
  const maxPossible = (Object.values(PRODUCT_MAX) as number[]).reduce((a, b) => a + b, 0);
  const total = Math.round(Math.max(0, Math.min((rawTotal / maxPossible) * 100, 100)));
  return {
    total,
    subs: [
      {
        name: "브랜드",
        score: brandSc,
        info: b.tier || "기타",
        // ⚠️ 배점표(`brands.ts` BRAND_TIER)와 한 칸 밀려 있었다 — 실제는 1군Super 20 · 1군 15 ·
        //    2군 10 · 3군 5 이고, 표 미등재도 5다. 옛 legend 를 읽으면 자기 점수와 어긋난다(202곳).
        detail: `${b.tier || "기타"} (1군Super 20점, 1군 15점, 2군 10점, 3군·미등재 5점)`,
      },
      {
        name: "세대수",
        score: unitSc,
        info: units <= 1 ? "정보 없음 (중립)" : `${units.toLocaleString()}세대`,
        detail:
          units <= 1 ? "미확인 (중립 8점)" : `${units.toLocaleString()}세대 (대단지 1500↑, 중대형 700↑, 중형 400↑)`,
      },
      {
        name: "주차",
        score: parkSc,
        info: apt._noParking ? "미수집" : `${parkingRatio}대/세대`,
        detail: apt._noParking
          ? `미수집 (기준: 1.5↑우수, 1.3↑양호, 1.1↑보통 · 중립 ${PARKING_UNKNOWN_SCORE}점)`
          : `${parkingRatio}대/세대 (우수 1.5↑, 양호 1.3↑, 보통 1.1↑)`,
      },
      {
        name: "용적률",
        score: farSc,
        info: apt._noFar ? "정보 없음" : `${floorAreaRatio}%`,
        detail: apt._noFar
          ? `미수집 (기준: 200%↓쾌적, 250%↓보통 · 중립 ${FAR_UNKNOWN_SCORE}점)`
          : `${floorAreaRatio}% (쾌적 200%↓, 보통 250%↓, 밀집 250%↑)`,
      },
      {
        name: "에너지",
        score: energySc,
        info: energyGrade != null ? `${energyGrade}등급` : "정보 없음",
        detail:
          energyGrade != null
            ? `${energyGrade}등급 (1등급 7점, 2등급 5점, 기본 3점)`
            : "미수집 (기준: 1등급 최고 7점, 2등급 5점)",
      },
      {
        name: "전용률",
        score: exclSc,
        info: apt._noExcl ? "정보 없음" : `${exclusiveRatio}%`,
        detail: apt._noExcl
          ? `미수집 (기준: 80%↑우수, 77%↑양호, 74%↑보통 · 중립 ${EXCL_UNKNOWN_SCORE}점)`
          : `${exclusiveRatio}% (우수 80%↑, 양호 77%↑, 보통 74%↑)`,
      },
      {
        name: "평면",
        score: layoutSc,
        info: layout || "정보 없음",
        // ⚠️ "혼합형"은 배점표에도 데이터에도 없는 값이고, 순서도 틀렸다 — 베이 수가 판상/타워보다
        //    먼저다(4베이타워 8 > 3베이판상 7). `LAYOUT_SCORE` 5키를 그대로 옮긴다.
        detail: `${layout || "미수집"} ` + `(4베이판상 10 > 4베이타워 8 > 3베이판상 7 > 3베이타워 5 > 2베이이하 3)`,
      },
      {
        name: "내진",
        score: quakeSc,
        info: quakeDesign === false ? "미적용" : quakeDesign === true ? "적용" : "미수집",
        detail:
          quakeDesign === false
            ? "미적용 확인 (0점)"
            : quakeDesign === true
              ? "적용 확인 (5점)"
              : "미수집 (기준: 적용 5점, 미적용 0점 · 미수집은 5점)",
      },
      {
        name: "구조",
        score: structSc,
        info: apt._noFloor ? "정보 없음" : `최고 ${maxFloor}층`,
        detail: apt._noFloor
          ? `미수집 (기준: 35층↑고층, 25층↑중고층, 15층↑중층 · 중립 ${FLOOR_UNKNOWN_SCORE}점)`
          : `최고 ${maxFloor}층 (고층 35↑, 중고층 25↑, 중층 15↑)`,
      },
    ],
  };
}
