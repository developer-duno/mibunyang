// @ts-check
/**
 * _shared.mjs 테스트 — 순수 유틸 함수 검증 (모킹 불필요)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  resolveBuilder, resolveBuilderForWrite, stripBuilderTail, stringSimilarity, today, sleep,
  REGION_MAP, VALID_REGIONS, createReporter, recordCollectorRun, recordApiQuota,
  REGION_LAWD_PREFIX, GU_LAWD_MAP, getLawdCd, normalizeGu, guParentCity,
  setupGracefulShutdown, clampUnsoldRate, budgetExceeded, fetchWithRetry,
  BUILDER_ALIASES, BUILDER_CANONICALS, selectAll,
  EXCL_RATIO_MIN, EXCL_RATIO_MAX, isPlausibleExclRatio,
  EXCL_RATIO_SOURCE_TYPES, canUseComplexForExclRatio,
  EXCL_RATIO_APT_LIKE_TYPES, isPlausibleExclRatioFor,
  JEONNAM_GWANGJU_SGG_OLD_TO_NEW, GWANGJU_GU_NAMES, resolveRegionName,
  RETIRED_GU, HWASEONG_BARE_GU, createRegionResolutionTracker,
  GU_LAWD_CODES, HWASEONG_LAWD_CODES,
  INFRA_ROW_MISSING_MARKER, formatInfraRowMissing, parseInfraRowMissing,
  KAKAO_CONN_BREAKER, KAKAO_CONN_MIN_MS, isConnectionFailure, createConnectionBreaker, assertKakaoShape,
  RETRY_AFTER_MAX_MS,
} from "./_shared.mjs";
import {
  resolveBuilder as brandsResolveBuilder,
  stripBuilderTail as brandsStripBuilderTail,
  BUILDER_ALIASES as BRANDS_BUILDER_ALIASES,
  BRAND_TIER,
} from "@/constants/brands";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

/**
 * 별칭표 정본을 **직접 읽는다**. 소스 정규식으로 세면 표가 늘거나 줄 때 가드가 조용히 뒤처진다
 * (세션491: 정규식 가드가 선언부·주석에 걸려 통째로 무효였던 선례).
 * `_shared.mjs` 와 같은 fs 방식 — import 속성 문제를 피한다.
 * @type {Array<{ region: string, canonical: string, parentCity: string, forms: string[] }>}
 */
const GU_ALIAS_ENTRIES = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../../src/data/sigungu-aliases.json"),
    "utf8",
  ),
).entries;

/**
 * 엔트리에서 구명만 뽑는다. **정식 2단 form 에서만** 뽑아야 한다 —
 * bare·압축형까지 긁으면 "고양고양덕양구" 같은 겹말이 나온다(세션522 생성기 실사고).
 * @param {{ parentCity: string, forms: string[] }} e
 * @returns {string[]}
 */
function guNamesOf(e) {
  return e.forms.filter((f) => f.startsWith(e.parentCity + " ")).map((f) => f.slice(e.parentCity.length + 1));
}

describe("resolveBuilder", () => {
  // 정방향: 원본 이름이 별칭 테이블에 없으면 원본 반환
  it("GS건설은 그대로 반환한다", () => {
    expect(resolveBuilder("GS건설")).toBe("GS건설");
  });

  // 별칭 해소
  it("지에스건설 → GS건설 별칭 해소", () => {
    expect(resolveBuilder("지에스건설")).toBe("GS건설");
  });

  it("(주)현대건설 → 현대건설 별칭 해소", () => {
    expect(resolveBuilder("(주)현대건설")).toBe("현대건설");
  });

  // 알 수 없는 건설사
  it("알 수 없는 건설사는 원본(trim) 반환", () => {
    expect(resolveBuilder("무명건설")).toBe("무명건설");
  });

  // null/undefined
  it("null 입력 시 '기타' 반환", () => {
    expect(resolveBuilder(null)).toBe("기타");
  });

  it("빈 문자열 시 '기타' 반환", () => {
    expect(resolveBuilder("")).toBe("기타");
  });
});

describe("stringSimilarity", () => {
  // 동일 문자열
  it("동일 문자열은 1.0을 반환한다", () => {
    expect(stringSimilarity("힐스테이트", "힐스테이트")).toBe(1);
  });

  // 완전 다른 문자열
  it("완전 다른 문자열은 0에 가까운 값을 반환한다", () => {
    expect(stringSimilarity("가나다", "ABCDE")).toBe(0);
  });

  // 부분 유사
  it("부분 유사 문자열은 0~1 사이값을 반환한다", () => {
    const sim = stringSimilarity("힐스테이트화성", "힐스테이트수원");
    expect(sim).toBeGreaterThan(0);
    expect(sim).toBeLessThan(1);
  });

  // 빈 문자열
  it("빈 문자열은 0을 반환한다", () => {
    expect(stringSimilarity("", "테스트")).toBe(0);
  });

  // null 처리
  it("null 입력은 0을 반환한다", () => {
    expect(stringSimilarity(null, "테스트")).toBe(0);
  });
});

describe("today (KST 고정)", () => {
  it("YYYY-MM-DD 형식을 반환한다", () => {
    expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  // 환경 무관 증명 — UTC 자정 직전(=KST 익일)에 today() 가 KST 날짜를 줘야 한다.
  // GitHub Actions(UTC 러너)에서 KST 05:30~08:00 발화 시 recorded_at 하루 밀림 차단의 핵심 보증.
  it("UTC 23:30 (= KST 익일 08:30) 에 KST 날짜를 반환한다", () => {
    vi.useFakeTimers();
    try {
      // 2026-06-15T23:30:00Z = KST 2026-06-16 08:30 → today() 는 06-16 이어야 함
      vi.setSystemTime(new Date("2026-06-15T23:30:00Z"));
      expect(today()).toBe("2026-06-16");
    } finally {
      vi.useRealTimers();
    }
  });

  it("UTC 14:59 (= KST 동일일 23:59) 에 KST 날짜를 반환한다", () => {
    vi.useFakeTimers();
    try {
      // 2026-06-16T14:59:00Z = KST 2026-06-16 23:59 → today() 는 06-16 (UTC toISOString 도 06-16, 경계 안)
      vi.setSystemTime(new Date("2026-06-16T14:59:00Z"));
      expect(today()).toBe("2026-06-16");
    } finally {
      vi.useRealTimers();
    }
  });

  it("UTC 15:00 (= KST 익일 00:00) 에 KST 익일 날짜를 반환한다 (UTC 와 갈리는 경계)", () => {
    vi.useFakeTimers();
    try {
      // 2026-06-16T15:00:00Z = UTC 06-16 BUT KST 2026-06-17 00:00 → today() 는 06-17 (UTC toISOString 이면 06-16 = 옛 버그)
      vi.setSystemTime(new Date("2026-06-16T15:00:00Z"));
      expect(today()).toBe("2026-06-17");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("clampUnsoldRate (세션 445 — 100% 초과 무력화)", () => {
  it("100% 초과는 null (폭발값 무력화)", () => {
    expect(clampUnsoldRate(229.4)).toBe(null);
    expect(clampUnsoldRate(2900)).toBe(null);
    expect(clampUnsoldRate(100.1)).toBe(null);
  });

  it("100 이하(100 포함)는 그대로", () => {
    expect(clampUnsoldRate(100)).toBe(100);
    expect(clampUnsoldRate(7.2)).toBe(7.2);
    expect(clampUnsoldRate(0)).toBe(0);
  });

  it("null/undefined 입력은 null 출력", () => {
    expect(clampUnsoldRate(null)).toBe(null);
    expect(clampUnsoldRate(undefined)).toBe(null);
  });
});

describe("isPlausibleExclRatio (세션538 — 전용률 유입 게이트)", () => {
  it("경계값(60/90)을 포함한다", () => {
    expect(isPlausibleExclRatio(EXCL_RATIO_MIN)).toBe(true);
    expect(isPlausibleExclRatio(EXCL_RATIO_MAX)).toBe(true);
    expect(isPlausibleExclRatio(60)).toBe(true);
    expect(isPlausibleExclRatio(90)).toBe(true);
  });

  it("경계 밖은 거짓", () => {
    expect(isPlausibleExclRatio(59.9)).toBe(false);
    expect(isPlausibleExclRatio(90.1)).toBe(false);
    expect(isPlausibleExclRatio(0)).toBe(false);
    expect(isPlausibleExclRatio(100)).toBe(false);
  });

  it("범위 안은 참", () => {
    expect(isPlausibleExclRatio(74.8)).toBe(true);
    expect(isPlausibleExclRatio(61.2)).toBe(true);
    expect(isPlausibleExclRatio(83.3)).toBe(true);
  });

  it("null/undefined/NaN/문자열은 거짓 (모르면 안 쓴다)", () => {
    expect(isPlausibleExclRatio(null)).toBe(false);
    expect(isPlausibleExclRatio(undefined)).toBe(false);
    expect(isPlausibleExclRatio(NaN)).toBe(false);
    expect(isPlausibleExclRatio("75")).toBe(false);
  });
});

describe("canUseComplexForExclRatio (세션538 — 전용률 출처 게이트)", () => {
  it("아파트·아파트분양권은 재료로 쓸 수 있다", () => {
    expect(canUseComplexForExclRatio("아파트")).toBe(true);
    expect(canUseComplexForExclRatio("아파트분양권")).toBe(true);
  });

  it("오피스텔·오피스텔분양권·재건축은 쓸 수 없다 (계약면적 혼입/정비사업 특수)", () => {
    expect(canUseComplexForExclRatio("오피스텔")).toBe(false);
    expect(canUseComplexForExclRatio("오피스텔분양권")).toBe(false);
    expect(canUseComplexForExclRatio("재건축")).toBe(false);
  });

  it("null/undefined(모름)은 쓸 수 없다 — 모르면 안 쓴다", () => {
    expect(canUseComplexForExclRatio(null)).toBe(false);
    expect(canUseComplexForExclRatio(undefined)).toBe(false);
    expect(canUseComplexForExclRatio("")).toBe(false);
  });

  it("EXCL_RATIO_SOURCE_TYPES 는 정확히 아파트·아파트분양권 2종", () => {
    expect(EXCL_RATIO_SOURCE_TYPES.size).toBe(2);
    expect(EXCL_RATIO_SOURCE_TYPES.has("아파트")).toBe(true);
    expect(EXCL_RATIO_SOURCE_TYPES.has("아파트분양권")).toBe(true);
  });
});

describe("isPlausibleExclRatioFor (세션538 — 유형별 잣대)", () => {
  // 60~90 은 **아파트 잣대**다. prices(네이버 분양 API) 재료는 오피스텔에서도 진짜 전용률이라
  // 아파트 잣대를 그대로 대면 멀쩡한 값을 지운다 — 라이브 실측 16건이 그 대상이었다(세션538).
  it("아파트 계열에는 60~90 잣대를 그대로 댄다", () => {
    expect(isPlausibleExclRatioFor(75, "아파트")).toBe(true);
    expect(isPlausibleExclRatioFor(75, "주상복합")).toBe(true);
    expect(isPlausibleExclRatioFor(55.7, "아파트")).toBe(false); // 실측 오염값
    expect(isPlausibleExclRatioFor(93.9, "아파트")).toBe(false); // 루첸시아표선IB에듀
    expect(isPlausibleExclRatioFor(100, "아파트")).toBe(false); // 청계백상앨리츠
  });

  it("오피스텔의 50%대는 살린다 — 아파트 잣대를 대면 안 된다", () => {
    // 라이브 실측: 중화역라온프라이빗센트로(오) 58.0 · e편한세상범일국제금융시티(오) 54.0
    expect(isPlausibleExclRatioFor(58, "오피스텔")).toBe(true);
    expect(isPlausibleExclRatioFor(54, "오피스텔")).toBe(true);
    expect(isPlausibleExclRatioFor(59, "오피스텔")).toBe(true);
  });

  it("정의상 불가능한 값은 유형과 무관하게 막는다 (공급 = 전용 + 주거공용)", () => {
    expect(isPlausibleExclRatioFor(100, "오피스텔")).toBe(false);
    expect(isPlausibleExclRatioFor(120, "생활숙박시설")).toBe(false);
    expect(isPlausibleExclRatioFor(0, "오피스텔")).toBe(false);
    expect(isPlausibleExclRatioFor(-5, "아파트")).toBe(false);
  });

  it("유형 미상은 정의상 한계만 적용한다 (모른다고 나쁘게 단정하지 않는다)", () => {
    expect(isPlausibleExclRatioFor(58, null)).toBe(true);
    expect(isPlausibleExclRatioFor(58, undefined)).toBe(true);
    expect(isPlausibleExclRatioFor(100, null)).toBe(false);
  });

  it("숫자가 아니면 거짓", () => {
    expect(isPlausibleExclRatioFor(null, "아파트")).toBe(false);
    expect(isPlausibleExclRatioFor(NaN, "아파트")).toBe(false);
    expect(isPlausibleExclRatioFor("75", "아파트")).toBe(false);
  });

  it("EXCL_RATIO_APT_LIKE_TYPES 는 정확히 아파트·주상복합 2종", () => {
    expect(EXCL_RATIO_APT_LIKE_TYPES.size).toBe(2);
    expect(EXCL_RATIO_APT_LIKE_TYPES.has("아파트")).toBe(true);
    expect(EXCL_RATIO_APT_LIKE_TYPES.has("주상복합")).toBe(true);
    expect(EXCL_RATIO_APT_LIKE_TYPES.has("오피스텔")).toBe(false);
  });
});

describe("REGION_MAP / VALID_REGIONS", () => {
  it("VALID_REGIONS는 17개 시도를 포함한다", () => {
    expect(VALID_REGIONS).toHaveLength(17);
  });

  it("REGION_MAP에 주요 시도가 매핑되어 있다", () => {
    expect(REGION_MAP["서울특별시"]).toBe("서울");
    expect(REGION_MAP["경기도"]).toBe("경기");
    expect(REGION_MAP["제주특별자치도"]).toBe("제주");
  });
});

describe("REGION_LAWD_PREFIX / GU_LAWD_MAP", () => {
  it("REGION_LAWD_PREFIX는 17개 시도 매핑", () => {
    expect(Object.keys(REGION_LAWD_PREFIX)).toHaveLength(17);
    expect(REGION_LAWD_PREFIX["서울"]).toBe("11");
    expect(REGION_LAWD_PREFIX["제주"]).toBe("50");
  });

  it("GU_LAWD_MAP은 17개 region 중첩 구조", () => {
    expect(Object.keys(GU_LAWD_MAP)).toHaveLength(17);
    expect(GU_LAWD_MAP["서울"]["강남구"]).toBe("11680");
    expect(GU_LAWD_MAP["부산"]["중구"]).toBe("26110");
    expect(GU_LAWD_MAP["경남"]["거제시"]).toBe("48310");
    expect(GU_LAWD_MAP["제주"]["제주시"]).toBe("50110");
    // 강원특별자치도·전북특별자치도 출범 이후 51xxx/52xxx 개편 코드
    expect(GU_LAWD_MAP["강원"]["춘천시"]).toBe("51110");
    expect(GU_LAWD_MAP["전북"]["전주시 완산구"]).toBe("52111");
    expect(GU_LAWD_MAP["전북"]["전주시 덕진구"]).toBe("52113");
  });

  it("GU_LAWD_MAP 각 코드는 5자리 문자열", () => {
    for (const guMap of Object.values(GU_LAWD_MAP)) {
      for (const code of Object.values(guMap)) {
        expect(code).toMatch(/^\d{5}$/);
      }
    }
  });
});

describe("getLawdCd", () => {
  // 동명이구 해소 — region별 정확한 코드 반환
  it("서울 중구 → 11140", () => {
    expect(getLawdCd("서울", "중구")).toBe("11140");
  });
  it("부산 중구 → 26110", () => {
    expect(getLawdCd("부산", "중구")).toBe("26110");
  });
  it("울산 중구 → 31110", () => {
    expect(getLawdCd("울산", "중구")).toBe("31110");
  });

  // 고유 키 직접 매칭
  it("서울 강남구 → 11680", () => {
    expect(getLawdCd("서울", "강남구")).toBe("11680");
  });
  it("경기 화성시 → 41591", () => {
    expect(getLawdCd("경기", "화성시")).toBe("41591");
  });

  // shortGu 접두사 매칭 (최소 2자)
  it("경기 수원 → 41110 (접미사 제거 후 접두사 매칭)", () => {
    expect(getLawdCd("경기", "수원")).toBe("41110");
  });

  // null/undefined 가드
  it("gu가 null이면 prefix 폴백", () => {
    expect(getLawdCd("서울", null)).toBe("11000");
  });
  it("미등록 region → null", () => {
    expect(getLawdCd("미래도", "미래구")).toBeNull();
  });

  it("강원 춘천시 → 51110 (강원특별자치도)", () => {
    expect(getLawdCd("강원", "춘천시")).toBe("51110");
  });
  it("전북 전주시 덕진구 → 52113 (전북특별자치도)", () => {
    expect(getLawdCd("전북", "전주시 덕진구")).toBe("52113");
  });
  it("전북 전주시 완산구 → 52111", () => {
    expect(getLawdCd("전북", "전주시 완산구")).toBe("52111");
  });
  it("경남 거제시 → 48310", () => {
    expect(getLawdCd("경남", "거제시")).toBe("48310");
  });
  it("제주 서귀포시 → 50130", () => {
    expect(getLawdCd("제주", "서귀포시")).toBe("50130");
  });
  it("세종 null gu → 36110 (특별자치시)", () => {
    expect(getLawdCd("세종", null)).toBe("36110");
  });
  it("세종 임의 gu → 36110 (region 단일)", () => {
    expect(getLawdCd("세종", "행정중심복합도시")).toBe("36110");
  });
  // 통합시 복합 gu (정식)
  it("충북 청주시 흥덕구 → 43113", () => {
    expect(getLawdCd("충북", "청주시 흥덕구")).toBe("43113");
  });
  it("충남 천안시 서북구 → 44133", () => {
    expect(getLawdCd("충남", "천안시 서북구")).toBe("44133");
  });
  it("경북 포항시 북구 → 47113", () => {
    expect(getLawdCd("경북", "포항시 북구")).toBe("47113");
  });
  it("경남 창원시 의창구 → 48121", () => {
    expect(getLawdCd("경남", "창원시 의창구")).toBe("48121");
  });
  // 통합시 단독 구 형식 (apartments 원천 불일치 보정)
  it("충북 상당구 → 43111 (단독 구 매칭)", () => {
    expect(getLawdCd("충북", "상당구")).toBe("43111");
  });
  it("충남 동남구 → 44131 (단독 구 매칭)", () => {
    expect(getLawdCd("충남", "동남구")).toBe("44131");
  });
  it("경남 의창구 → 48121 (단독 구 매칭)", () => {
    expect(getLawdCd("경남", "의창구")).toBe("48121");
  });
  // 기존 광주 북구는 여전히 정확 매칭 (경북 북구와 충돌 없어야 함)
  // 2026-07-01 전남광주통합특별시 통합으로 29170 → 12300 (세션545)
  it("광주 북구 → 12300 (단독 구 매칭 회귀 검증)", () => {
    expect(getLawdCd("광주", "북구")).toBe("12300");
  });
  // 경기 통합시 복합 gu (세션92-d)
  it("경기 수원시 영통구 → 41117", () => {
    expect(getLawdCd("경기", "수원시 영통구")).toBe("41117");
  });
  it("경기 성남시 분당구 → 41135", () => {
    expect(getLawdCd("경기", "성남시 분당구")).toBe("41135");
  });
  it("경기 고양시 덕양구 → 41281", () => {
    expect(getLawdCd("경기", "고양시 덕양구")).toBe("41281");
  });
  it("경기 용인시 기흥구 → 41463", () => {
    expect(getLawdCd("경기", "용인시 기흥구")).toBe("41463");
  });
  it("경기 부천시 소사구 → 41194", () => {
    expect(getLawdCd("경기", "부천시 소사구")).toBe("41194");
  });
  // 단독 구 경기 버전
  it("경기 영통구 → 41117 (단독 구 매칭)", () => {
    expect(getLawdCd("경기", "영통구")).toBe("41117");
  });
  it("미등록 군 → prefix 폴백", () => {
    expect(getLawdCd("경북", "미래군")).toBe("47000");
  });
  // 세션644: 경기 세 군이 표에 없어 시도 전체 41000 으로 폴백 → 국토부 매매 API 0건이었다
  it("경기 연천군·가평군·양평군 → 41800·41820·41830 (41000 폴백 아님)", () => {
    expect(getLawdCd("경기", "연천군")).toBe("41800");
    expect(getLawdCd("경기", "가평군")).toBe("41820");
    expect(getLawdCd("경기", "양평군")).toBe("41830");
  });
  it("세 군 이름은 경기 밖 어느 시도에도 없다 (전 지역 폴백이 남의 코드를 주지 않게)", () => {
    for (const [region, guMap] of Object.entries(GU_LAWD_MAP)) {
      if (region === "경기") continue;
      for (const gu of ["연천군", "가평군", "양평군"]) {
        expect(Object.prototype.hasOwnProperty.call(guMap, gu)).toBe(false);
      }
    }
  });
});

// 세션589: 실거래 수집기만 화성 4코드를 돈다. GU_LAWD_MAP 값(41591)은 다른 소비처 때문에 불변.
describe("GU_LAWD_CODES · HWASEONG_LAWD_CODES (세션589)", () => {
  it("화성시 → 4코드, 순서 고정(만세·효행·병점·동탄)", () => {
    expect(GU_LAWD_CODES("경기", "화성시")).toEqual(["41591", "41593", "41595", "41597"]);
    expect(HWASEONG_LAWD_CODES).toEqual(["41591", "41593", "41595", "41597"]);
  });
  it("돌려받은 배열을 바꿔도 상수는 그대로(사본)", () => {
    const a = GU_LAWD_CODES("경기", "화성시");
    a.pop();
    expect(GU_LAWD_CODES("경기", "화성시")).toHaveLength(4);
  });
  it("그 밖 = [getLawdCd()] — 강남구·세종·미지 구 폴백", () => {
    expect(GU_LAWD_CODES("서울", "강남구")).toEqual(["11680"]);
    expect(GU_LAWD_CODES("세종", null)).toEqual(["36110"]);
    expect(GU_LAWD_CODES("서울", "없는구")).toEqual([getLawdCd("서울", "없는구")]);
    expect(GU_LAWD_CODES("미지시도", "미지구")).toEqual([]);
  });
  it("화성시 한 코드 조회(getLawdCd)·GU_LAWD_MAP 값은 여전히 41591", () => {
    expect(getLawdCd("경기", "화성시")).toBe("41591");
    expect(GU_LAWD_MAP["경기"]["화성시"]).toBe("41591");
  });
  it("다른 시도의 '화성시' 는 4코드가 아니다(경기 한정)", () => {
    expect(GU_LAWD_CODES("서울", "화성시")).toHaveLength(1);
  });
});

describe("createReporter", () => {
  it("성공/실패 카운트를 정확히 집계한다", () => {
    const rpt = createReporter("test");
    rpt.success(5);
    rpt.fail(2);
    rpt.skip(1);
    const result = rpt.summary();
    expect(result.ok).toBe(5);
    expect(result.fail).toBe(2);
    expect(result.skip).toBe(1);
    expect(result.total).toBe(8);
  });
});

describe("sleep", () => {
  it("최소 지연 시간을 보장한다", async () => {
    const start = Date.now();
    await sleep(50);
    expect(Date.now() - start).toBeGreaterThanOrEqual(40); // 타이머 오차 허용
  });
});

describe("normalizeGu (세션95 단계 B)", () => {
  it("경기 화성시 동탄구 → 화성시 (복합 문자열)", () => {
    expect(normalizeGu("경기", "화성시 동탄구")).toBe("화성시");
  });
  it("경기 화성시 만세구/효행구/병점구 → 화성시", () => {
    expect(normalizeGu("경기", "화성시 만세구")).toBe("화성시");
    expect(normalizeGu("경기", "화성시 효행구")).toBe("화성시");
    expect(normalizeGu("경기", "화성시 병점구")).toBe("화성시");
  });
  it("경기 동탄구 단독 → 화성시 (비법정 구 화이트리스트)", () => {
    expect(normalizeGu("경기", "동탄구")).toBe("화성시");
  });
  it("경기 수원시 장안구 → 그대로 (법정 구)", () => {
    expect(normalizeGu("경기", "수원시 장안구")).toBe("수원시 장안구");
  });
  it("서울 강남구 → 그대로 (비경기 region)", () => {
    expect(normalizeGu("서울", "강남구")).toBe("강남구");
  });
  it("null/undefined gu → 그대로 (getLawdCd 호환)", () => {
    expect(normalizeGu("경기", null)).toBeNull();
    expect(normalizeGu("세종", undefined)).toBeUndefined();
  });
});

// 세션510 ① 수집기 — 전국 일반구 표기 통일. 진실의 원천 = src/data/sigungu-aliases.json
// 2026-08-11 운영 스냅샷(n=1,646) 실측: 같은 구가 두 표기로 갈린 쌍 28개 · 영향 266단지(16.2%).
// regions 쪽은 세 표기로 갈려 시군구 4지표가 310곳(19.4%)에서 값이 있는데도 "미수집"으로 떴다.
describe("normalizeGu — 전국 일반구 별칭표 (세션510)", () => {
  it("단독 구를 '시 구' 로 편다 — 이게 이번 사고의 본체다", () => {
    expect(normalizeGu("경기", "장안구")).toBe("수원시 장안구");
    expect(normalizeGu("경기", "처인구")).toBe("용인시 처인구");
    expect(normalizeGu("충북", "흥덕구")).toBe("청주시 흥덕구");
    expect(normalizeGu("경남", "성산구")).toBe("창원시 성산구");
  });

  it("이미 '시 구' 인 것은 그대로 (기존 동작 보존)", () => {
    expect(normalizeGu("경기", "수원시 장안구")).toBe("수원시 장안구");
    expect(normalizeGu("충남", "천안시 서북구")).toBe("천안시 서북구");
  });

  it("같은 이름 구가 여러 지역에 있어도 지역별로 갈린다 — '북구' 함정", () => {
    // 북구는 대구·부산·광주·울산에도 있다. 지역을 빼고 맞추면 포항 북구와 뒤섞인다.
    expect(normalizeGu("경북", "북구")).toBe("포항시 북구");
    expect(normalizeGu("대구", "북구")).toBe("북구"); // 광역시 자치구 — 손대지 않는다
    expect(normalizeGu("부산", "북구")).toBe("북구");
  });

  it("화성시 비법정구는 여전히 '화성시' 로 접는다 (세션94 규칙 유지)", () => {
    // 통계가 시 단위로만 나와서 구로 펴면 붙일 행이 없다.
    expect(normalizeGu("경기", "동탄구")).toBe("화성시");
    expect(normalizeGu("경기", "화성시 병점구")).toBe("화성시");
  });

  it("광역시 자치구는 대상이 아니다", () => {
    expect(normalizeGu("서울", "강남구")).toBe("강남구");
    expect(normalizeGu("인천", "연수구")).toBe("연수구");
  });
});

// 세션522 — 압축형("수원장안구") 전수 가드.
// 세션510 이 별칭표를 만들 때 forms 에 정식 2단("수원시 장안구")과 bare("장안구") 둘만 넣었다.
// 그런데 KOSIS/KAB·MOLIT 공시가격 CSV 는 **공백도 '시'도 없는 압축형**을 쓴다. 그게 표에 없으니
// normalizeGu 가 원문을 그대로 돌려줬고, 별칭표를 도입하고도 35개 도시 중 34개에서 무효였다
// (2026-08-22 라이브 실측: regions 에 압축형 행이 도시마다 2행씩 살아 있었다).
//
// 이 블록은 JSON 을 **직접 import 해서 전수 순회**한다 — 소스 정규식으로 세면 표가 늘 때
// 가드가 조용히 뒤처진다.
describe("normalizeGu — 압축형 별칭 전수 (세션522)", () => {
  it("모든 엔트리가 압축형·공백제거 form 을 갖는다", () => {
    // 압축형   = parentCity 에서 '시' 를 뗀 것 + 구명 ("수원장안구")  — KOSIS/KAB · MOLIT CSV 원문
    // 공백제거 = parentCity + 구명                  ("수원시장안구") — migration.normalizeC1Name 결과
    // 두 규칙 다 DB·수집기 실측에서 나온 실제 표기다.
    for (const e of GU_ALIAS_ENTRIES) {
      const guNames = guNamesOf(e);
      expect(guNames.length, `${e.region}|${e.canonical} 에 '시 구' 형 form 이 없다`).toBeGreaterThan(0);
      for (const g of guNames) {
        for (const want of [e.parentCity.replace(/시$/, "") + g, e.parentCity + g]) {
          expect(e.forms, `${e.region}|${e.canonical} 에 "${want}" 가 없다`).toContain(want);
        }
      }
    }
  });

  it("압축형·공백제거형이 canonical 로 접힌다 — 전 엔트리", () => {
    for (const e of GU_ALIAS_ENTRIES) {
      for (const g of guNamesOf(e)) {
        for (const f of [e.parentCity.replace(/시$/, "") + g, e.parentCity + g]) {
          expect(normalizeGu(e.region, f), `${e.region}|${f}`).toBe(e.canonical);
        }
      }
    }
  });

  it("forms 에 적힌 모든 표기가 canonical 로 접힌다 — 전 엔트리", () => {
    for (const e of GU_ALIAS_ENTRIES) {
      for (const f of e.forms) {
        expect(normalizeGu(e.region, f), `${e.region}|${f}`).toBe(e.canonical);
      }
    }
  });

  it("2026-08-22 라이브에서 실제로 관측된 압축형 표본", () => {
    // 표가 통째로 날아가도 이 줄들은 남아 사고를 재현한다.
    expect(normalizeGu("경기", "수원장안구")).toBe("수원시 장안구");
    expect(normalizeGu("경기", "성남분당구")).toBe("성남시 분당구");
    expect(normalizeGu("충북", "청주상당구")).toBe("청주시 상당구");
    expect(normalizeGu("경북", "포항남구")).toBe("포항시 남구");
    expect(normalizeGu("경남", "창원마산합포구")).toBe("창원시 마산합포구");
    expect(normalizeGu("경기", "화성동탄구")).toBe("화성시");
  });

  it("고양시 일산서구 — 형제 구는 등재됐는데 이것만 빠져 있었다 (세션522 발견)", () => {
    expect(normalizeGu("경기", "일산서구")).toBe("고양시 일산서구");
    expect(normalizeGu("경기", "고양일산서구")).toBe("고양시 일산서구");
    expect(guParentCity("경기", "고양일산서구")).toBe("고양시");
  });
});

describe("guParentCity — 시 단위 지표를 어느 시에 붙일지 (세션510)", () => {
  it("일반구의 부모 시를 돌려준다", () => {
    expect(guParentCity("경기", "장안구")).toBe("수원시");
    expect(guParentCity("경기", "수원시 장안구")).toBe("수원시");
    expect(guParentCity("경남", "마산회원구")).toBe("창원시");
  });

  it("광역시 자치구·미등재는 null — 추측으로 채우지 않는다", () => {
    // null 이 곧 "이 값을 시 단위로 쓸 수 없다"는 신호다. 호출부가 임의로 메우면 거짓이 된다.
    expect(guParentCity("서울", "강남구")).toBeNull();
    expect(guParentCity("경기", "없는구")).toBeNull();
    expect(guParentCity("경기", null)).toBeNull();
  });
});

describe("recordCollectorRun (수집기 모니터링 에픽 1단계)", () => {
  // fake Supabase 클라이언트 — insert 인자를 캡처. sbOverride 인자로 주입.
  /** @param {{ error?: unknown }} [insertResult] */
  function makeFakeSb(insertResult = { error: null }) {
    const insert = vi.fn(async () => insertResult);
    return {
      sb: /** @type {any} */ ({ from: vi.fn(() => ({ insert })) }),
      insert,
    };
  }

  it("summary() 결과를 collector_runs 에 올바르게 INSERT 한다", async () => {
    const { sb, insert } = makeFakeSb();
    await recordCollectorRun("molit-units", { elapsed: "3.2", ok: 10, fail: 0, skip: 2 }, sb);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith({
      collector: "molit-units",
      status: "success",
      ok_count: 10,
      fail_count: 0,
      skip_count: 2,
      elapsed_sec: 3.2,
      error_message: null,
      started_at: null,
    });
  });

  it("fail > 0 이면 status 를 failure 로 자동 판정한다", async () => {
    const { sb, insert } = makeFakeSb();
    await recordCollectorRun("collect-trades", { ok: 5, fail: 3, skip: 0 }, sb);
    expect(/** @type {any[]} */ (insert.mock.calls[0])[0]).toMatchObject({ status: "failure", fail_count: 3 });
  });

  it("status 를 명시하면 (partial) 그대로 사용한다", async () => {
    const { sb, insert } = makeFakeSb();
    await recordCollectorRun("schools-neis", { status: "partial", ok: 8, fail: 1 }, sb);
    expect(/** @type {any[]} */ (insert.mock.calls[0])[0]).toMatchObject({ status: "partial" });
  });

  it("insert 가 error 를 반환해도 throw 하지 않는다", async () => {
    const { sb } = makeFakeSb({ error: { message: "DB 연결 실패" } });
    await expect(
      recordCollectorRun("population", { ok: 1, fail: 0 }, sb)
    ).resolves.toBeUndefined();
  });

  it("--dry-run argv 있으면 sbOverride 없이 getSupabase 호출 안 함 (INSERT skip)", async () => {
    // dry-run 가드가 동작하면: console.log 에 'dry-run 기록 skip' 만 찍히고
    // getSupabase() 까지 도달 안 함 → SUPABASE 키 부재 에러(console.error)가 없어야 함.
    // 가드를 되돌리면 getSupabase() 가 throw → console.error 에 'SUPABASE' 메시지 발생 → 두 expect 모두 FAIL.
    const orig = process.argv;
    process.argv = [...orig, "--dry-run"];
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    /** @type {string[]} */
    let logMsgs = [];
    /** @type {string[]} */
    let errMsgs = [];
    try {
      await recordCollectorRun("dry-test", { ok: 0 });
    } finally {
      logMsgs = logSpy.mock.calls.map(c => c.join(" "));
      errMsgs = errSpy.mock.calls.map(c => c.join(" "));
      process.argv = orig;
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
    // dry-run skip 메시지가 찍혔다 = 조기 return 경로 진입
    expect(logMsgs.some(m => m.includes("dry-run"))).toBe(true);
    // SUPABASE 키 부재 에러가 없다 = getSupabase() 미호출 (DB 접근 시도 안 함)
    expect(errMsgs.some(m => m.includes("SUPABASE"))).toBe(false);
  });

  it("--dry-run argv 있어도 sbOverride 주입 시 INSERT 수행 (테스트 격리)", async () => {
    const orig = process.argv;
    process.argv = [...orig, "--dry-run"];
    /** @type {Array<Record<string, unknown>>} */
    const rows = [];
    /** @type {any} */
    const sb = { from: () => ({ insert: (/** @type {Record<string, unknown>} */ r) => { rows.push(r); return { error: null }; } }) };
    try {
      await recordCollectorRun("dry-test", { ok: 5 }, sb);
    } finally {
      process.argv = orig;
    }
    expect(rows).toHaveLength(1);
    expect(rows[0].collector).toBe("dry-test");
  });
});

describe("recordApiQuota (dry-run 가드)", () => {
  it("sbOverride 주입 시 api_quota_log 에 INSERT", async () => {
    /** @type {Array<Record<string, unknown>>} */
    const rows = [];
    /** @type {any} */
    const sb = { from: () => ({ insert: (/** @type {Record<string, unknown>} */ r) => { rows.push(r); return { error: null }; } }) };
    await recordApiQuota("quota-test", "TEST_KEY", 5, sb);
    expect(rows).toHaveLength(1);
    expect(rows[0].collector).toBe("quota-test");
    expect(rows[0].call_count).toBe(5);
  });

  it("callCount 0 이면 INSERT 안 함 (기존 가드 유지)", async () => {
    /** @type {Array<Record<string, unknown>>} */
    const rows = [];
    /** @type {any} */
    const sb = { from: () => ({ insert: (/** @type {Record<string, unknown>} */ r) => { rows.push(r); return { error: null }; } }) };
    await recordApiQuota("quota-test", "TEST_KEY", 0, sb);
    expect(rows).toHaveLength(0);
  });

  it("--dry-run argv 있으면 sbOverride 없이 getSupabase 호출 안 함 (console spy)", async () => {
    const orig = process.argv;
    process.argv = [...orig, "--dry-run"];
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await recordApiQuota("quota-test", "TEST_KEY", 5);
    } finally {
      process.argv = orig;
    }
    const logMsgs = logSpy.mock.calls.map((c) => c.join(" "));
    const errMsgs = errSpy.mock.calls.map((c) => c.join(" "));
    logSpy.mockRestore();
    errSpy.mockRestore();
    expect(logMsgs.some((m) => m.includes("dry-run"))).toBe(true);
    expect(errMsgs.some((m) => m.includes("SUPABASE"))).toBe(false);
  });
});

// 세션 327: graceful shutdown 단위 테스트 신규 (PR #28 회귀 가드)
describe("setupGracefulShutdown", () => {
  it("SIGTERM 받기 전에는 interrupted=false", () => {
    const isInterrupted = setupGracefulShutdown("test-setup-1");
    expect(isInterrupted()).toBe(false);
  });

  it("SIGTERM emit 후 interrupted=true", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const isInterrupted = setupGracefulShutdown("test-setup-2");
    expect(isInterrupted()).toBe(false);
    process.emit("SIGTERM");
    expect(isInterrupted()).toBe(true);
    logSpy.mockRestore();
  });
});

describe("createReporter graceful shutdown", () => {
  it("SIGTERM 받기 전에는 rpt.interrupted()=false + summary.status=success", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const rpt = createReporter("test-rpt-1");
    rpt.success(10);
    expect(rpt.interrupted()).toBe(false);
    const sum = rpt.summary();
    expect(sum.status).toBe("success");
    expect(sum.ok).toBe(10);
    logSpy.mockRestore();
  });

  it("SIGTERM emit 후 rpt.interrupted()=true + summary.status=partial", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const rpt = createReporter("test-rpt-2");
    rpt.success(5);
    process.emit("SIGTERM");
    expect(rpt.interrupted()).toBe(true);
    const sum = rpt.summary();
    expect(sum.status).toBe("partial");
    expect(sum.ok).toBe(5);
    logSpy.mockRestore();
  });
});

// ── budgetExceeded — job timeout 전에 스스로 멈추는 벽시계 예산 (세션 490) ──
describe("budgetExceeded — 벽시계 예산", () => {
  const T0 = Date.parse("2026-08-05T00:00:00Z");
  const min = (/** @type {number} */ n) => T0 + n * 60_000;

  it("예산 미만이면 false", () => {
    expect(budgetExceeded(T0, 150, min(149))).toBe(false);
  });

  it("예산 정확히 도달하면 true (경계 포함)", () => {
    expect(budgetExceeded(T0, 150, min(150))).toBe(true);
  });

  it("예산 초과면 true", () => {
    expect(budgetExceeded(T0, 150, min(151))).toBe(true);
  });

  it("budgetMin=0 은 비활성 — 아무리 지나도 false", () => {
    expect(budgetExceeded(T0, 0, min(100000))).toBe(false);
  });

  it("budgetMin 음수도 비활성", () => {
    expect(budgetExceeded(T0, -5, min(100000))).toBe(false);
  });

  it("시작 직후는 false", () => {
    expect(budgetExceeded(T0, 150, T0)).toBe(false);
  });
});

// 세션 496: fetchWithRetry 가 호출자의 signal 을 무조건 AbortSignal.timeout(30000) 으로
// 덮어쓰던 결함. transport-tago 의 searchBusStopsTago 가 15000ms 짧은 timeout 을 넘겨도
// 조용히 무시돼 30초로 늘어나던 것을 잡는 회귀 가드. 46개 수집기가 공유하는 함수라
// "호출자 미지정 시 30초 기본값 유지"도 함께 검증한다.
describe("fetchWithRetry — AbortSignal (세션 496: 호출자 signal 존중, 기본값 회귀 없음)", () => {
  const originalFetch = global.fetch;

  it("호출자가 signal 을 넘기면 fetch 에 그 signal 이 그대로 전달된다 (덮어쓰기 금지)", async () => {
    /** @type {AbortSignal | undefined} */
    let receivedSignal;
    global.fetch = /** @type {any} */ (vi.fn(async (_url, opts) => {
      receivedSignal = opts.signal;
      return { ok: true, json: async () => ({}) };
    }));
    try {
      const callerSignal = AbortSignal.timeout(15000);
      await fetchWithRetry("https://example.com", { signal: callerSignal });
      expect(receivedSignal).toBe(callerSignal);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("호출자가 signal 을 안 넘기면 fetch 는 AbortSignal 인스턴스를 받는다 (30초 기본값 유지)", async () => {
    /** @type {any} */
    let receivedSignal;
    global.fetch = /** @type {any} */ (vi.fn(async (_url, opts) => {
      receivedSignal = opts.signal;
      return { ok: true, json: async () => ({}) };
    }));
    try {
      await fetchWithRetry("https://example.com", { headers: { "X-Test": "1" } });
      expect(receivedSignal).toBeInstanceOf(AbortSignal);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("options 자체를 안 넘겨도(기본 {}) 여전히 AbortSignal 기본값이 붙는다", async () => {
    /** @type {any} */
    let receivedSignal;
    global.fetch = /** @type {any} */ (vi.fn(async (_url, opts) => {
      receivedSignal = opts.signal;
      return { ok: true, json: async () => ({}) };
    }));
    try {
      await fetchWithRetry("https://example.com");
      expect(receivedSignal).toBeInstanceOf(AbortSignal);
    } finally {
      global.fetch = originalFetch;
    }
  });
});

// 그집얼마 세션556(#931 검사 덤): 429 의 Retry-After 를 상한 없이 따르면 120초 × 3번 = 한 곳 360초.
describe("fetchWithRetry — 429 Retry-After 는 최대 60초까지만 기다린다", () => {
  /** 첫 번째는 429(Retry-After = after초), 그다음은 성공 — 두 번째 부름이 몇 ms 뒤에 오는지 잰다. @param {string} after */
  async function secondCallAfter(after) {
    vi.useFakeTimers();
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => (++calls === 1
      ? { ok: false, status: 429, headers: new Headers({ "Retry-After": after }) }
      : { ok: true, status: 200, headers: new Headers() })));
    try {
      const p = fetchWithRetry("https://example.com");
      let waited = 0;
      while (calls < 2 && waited < 200_000) { await vi.advanceTimersByTimeAsync(1_000); waited += 1_000; }
      await p;
      return waited;
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  }

  it("상한 상수 = 60초", () => {
    expect(RETRY_AFTER_MAX_MS).toBe(60_000);
  });

  it("Retry-After 120초 → 60초 뒤 다시 부른다", async () => {
    expect(await secondCallAfter("120")).toBe(60_000);
  });

  it("상한 아래(30초)는 그대로 따른다", async () => {
    expect(await secondCallAfter("30")).toBe(30_000);
  });
});

// ── 카카오 연결 차단기 (그집얼마 세션552) ──────────────────────────
describe("isConnectionFailure — 응답이 아예 안 온 실패만 참", () => {
  /** fetchWithRetry 가 실제로 던지는 오류를 받는다(재시도 대기는 가짜 시계). @param {() => Promise<any>} impl */
  async function thrownBy(impl) {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(impl));
    try {
      const p = fetchWithRetry("https://example.com").catch((e) => e);
      await vi.runAllTimersAsync();
      return await p;
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  }
  /** @param {number} status */
  const res = (status) => async () => ({ ok: false, status, headers: new Headers() });

  it("연결 실패(fetch failed)·시간 초과·중단 → 참", async () => {
    expect(isConnectionFailure(await thrownBy(async () => { throw new TypeError("fetch failed"); }))).toBe(true);
    expect(isConnectionFailure(await thrownBy(async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }))).toBe(true);
    expect(isConnectionFailure(new DOMException("This operation was aborted", "AbortError"))).toBe(true);
  });

  it("429·500·503 재시도 소진 · HTTP 4xx → 거짓(응답은 왔다)", async () => {
    for (const status of [429, 500, 503]) {
      const err = await thrownBy(res(status));
      expect(err.message).toBe("fetchWithRetry: 3회 재시도 소진");
      expect(isConnectionFailure(err)).toBe(false);
    }
    const e401 = await thrownBy(res(401));
    expect(e401.message).toBe("HTTP 401");
    expect(isConnectionFailure(e401)).toBe(false);
  });

  it("본문이 오다 끊긴 것(terminated) → 거짓(응답은 왔다)", () => {
    expect(isConnectionFailure(new TypeError("terminated"))).toBe(false);
  });

  it("응답 모양 깨짐 · 다른 TypeError · 감싼 오류 · Error 아닌 값 → 거짓", () => {
    expect(isConnectionFailure(new SyntaxError("Unexpected end of JSON input"))).toBe(false);
    expect(isConnectionFailure(new TypeError("Cannot read properties of undefined"))).toBe(false);
    expect(isConnectionFailure(new Error("NEIS 학교기본정보 받기 실패: fetch failed"))).toBe(false);
    expect(isConnectionFailure("fetch failed")).toBe(false);
    expect(isConnectionFailure(null)).toBe(false);
  });
});

describe("assertKakaoShape — 세 수집기가 같이 쓰는 카카오 응답 모양 검사 (그집얼마 세션553)", () => {
  for (const body of [null, "x", {}, { documents: [] }, { meta: {} }, { meta: [], documents: [] }, { meta: {}, documents: {} }]) {
    it(`${JSON.stringify(body)} → 질의를 적어 던진다 · 연결 실패로 안 친다`, () => {
      /** @type {unknown} */
      let err;
      try { assertKakaoShape(body, "중학교"); } catch (e) { err = e; }
      expect(String(err)).toContain("카카오 응답 모양 깨짐 (중학교)");
      expect(isConnectionFailure(err)).toBe(false);
    });
  }
  it("정상 0건은 그대로 돌려준다", () => {
    const body = { meta: { is_end: true }, documents: [] };
    expect(assertKakaoShape(body, "중학교")).toBe(body);
  });
});

describe("createConnectionBreaker — 연속 연결 실패 + 60초", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  /** 앞 실패에서 sec 초 뒤(기본 36초 = 재시도 3회) 연결 실패 1건을 만든다. @param {number} [sec] */
  const down = (sec = 36) => { vi.advanceTimersByTime(sec * 1000); return new TypeError("fetch failed"); };

  it("N−1 번은 안 걸리고 N 번째에 걸린다 — 사유 글에 표식·N·M·마지막 오류", () => {
    const b = createConnectionBreaker(3);
    b.failure(down()); b.failure(down(90));
    expect(b.tripped(7)).toBeNull();
    b.failure(down());
    expect(KAKAO_CONN_BREAKER).toBe("KAKAO_CONN_BREAKER");
    expect(b.tripped(7)).toBe("KAKAO_CONN_BREAKER 카카오 연결 실패 연속 3곳 — 남은 7곳 안 함 (fetch failed)");
  });

  it("개수가 차도 첫 실패부터 60초가 안 됐으면 안 걸린다 — 59.999초 안 걸림 · 60초 걸림", () => {
    expect(KAKAO_CONN_MIN_MS).toBe(60_000);
    const b = createConnectionBreaker(3);
    b.failure(down()); b.failure(down(5)); b.failure(down(5)); b.failure(down(49.999));
    expect(b.tripped()).toBeNull();
    b.failure(down(0.001));
    expect(b.tripped(1)).toContain("연속 5곳 — 남은 1곳"); // 문턱 3 이 아니라 걸린 순간의 실제 연속 수
  });

  it("성공이 있으면 시간도 0 부터 — 앞 연속의 첫 실패 시각을 이어 쓰지 않는다", () => {
    const b = createConnectionBreaker(3);
    b.failure(down()); b.success();
    b.failure(down(100)); b.failure(down(5)); b.failure(down(5));
    expect(b.tripped()).toBeNull();
  });

  it("중간에 성공이 있으면 0 부터 다시 센다", () => {
    const b = createConnectionBreaker(3);
    b.failure(down()); b.failure(down()); b.success(); b.failure(down()); b.failure(down());
    expect(b.tripped()).toBeNull();
    b.failure(down());
    expect(b.tripped()).not.toBeNull();
  });

  it("연결 실패가 아닌 오류는 세지도, 0 으로 되돌리지도 않는다", () => {
    const b = createConnectionBreaker(3);
    b.failure(down()); b.failure(down());
    b.failure(new Error("HTTP 400")); b.failure(new Error("fetchWithRetry: 3회 재시도 소진"));
    expect(b.tripped()).toBeNull();
    b.failure(down());
    expect(b.tripped()).not.toBeNull();
  });

  it("연결 실패가 아닌 오류(HTTP 400)는 첫 실패 시각으로 치지 않는다 — 60초 뒤 문턱만큼 이어져도 아직 안 걸린다", () => {
    const b = createConnectionBreaker(3);
    b.failure(new Error("HTTP 400"));
    b.failure(down(61)); b.failure(down(5)); b.failure(down(5));
    expect(b.tripped()).toBeNull();
  });

  it("한번 걸리면 뒤늦은 성공으로 안 풀리고 사유 글도 그대로", () => {
    const b = createConnectionBreaker(2);
    b.failure(down()); b.failure(down());
    const reason = b.tripped(4);
    expect(reason).toBeNull(); // 36초 — 아직
    b.failure(down());
    const first = b.tripped(4);
    expect(first).toContain("연속 3곳 — 남은 4곳 안 함 (fetch failed)");
    // 같이 부르던 다른 단지가 늦게 실패해도(성공 없이) 처음 걸린 순간의 수·오류 글이 남는다
    b.failure(new DOMException("늦은 시간 초과", "TimeoutError"));
    expect(b.tripped(4)).toBe(first);
    b.success();
    expect(b.tripped(4)).toBe(first);
  });
});

// ── resolveBuilder 3벌 동기화 대조 (세션515) ──────────────────
//
// 같은 건설사명을 수집기(`_shared.mjs`)와 화면(`src/constants/brands.ts`)이 다르게 해석하면
// 저장 표기와 등급 조회가 어긋난다. 세션513이 정본만 정규화 폴백을 갖도록 고쳐 사본이 뒤처져
// 있던 것을 잇는 자리라, **두 구현이 같은 답을 내는지**를 여기서 잠근다.
describe("resolveBuilder — brands.ts 정본과 동기화", () => {
  const canonicals = Object.keys(BRAND_TIER);

  // 법인격·공백 변형까지 만들어야 "정규화 폴백이 살아 있는가"를 실제로 묻게 된다.
  // 정식 이름만 넣으면 열거식 사본으로 되돌려도 통과해 가드가 껍데기가 된다.
  /** @param {string} c @returns {string[]} */
  const variants = (c) => [
    c, `(주)${c}`, `${c}(주)`, `주식회사 ${c}`, `㈜${c}`,
    c.length > 2 ? `${c.slice(0, 2)} ${c.slice(2)}` : `${c} `,
  ];

  /** @type {string[]} */
  const corpus = [...new Set([
    ...Object.keys(BRANDS_BUILDER_ALIASES),
    ...Object.keys(BUILDER_ALIASES),
    ...canonicals,
    ...canonicals.flatMap(variants),
  ])];

  it("코퍼스 전 항목에서 두 구현의 출력이 같다", () => {
    /** @type {Array<[string, string, string]>} */
    const mismatches = [];
    for (const name of corpus) {
      const mine = resolveBuilder(name);
      const theirs = brandsResolveBuilder(name);
      if (mine !== theirs) mismatches.push([name, mine, theirs]);
    }
    expect(mismatches).toEqual([]);
  });

  it("코퍼스가 법인격 변형을 실제로 담고 있다(가드가 껍데기가 되는 것 차단)", () => {
    expect(corpus.length).toBeGreaterThan(canonicals.length * 5);
    expect(corpus).toContain("주식회사 GS건설");
  });

  it("BUILDER_ALIASES 표가 양쪽 동일하다", () => {
    expect(BUILDER_ALIASES).toEqual(BRANDS_BUILDER_ALIASES);
  });

  it("BUILDER_CANONICALS 가 BRAND_TIER 키 목록과 동일하다", () => {
    expect([...BUILDER_CANONICALS]).toEqual(canonicals);
  });

  it("null·빈 문자열은 양쪽 다 '기타'", () => {
    for (const empty of [null, undefined, "", "   "]) {
      expect(resolveBuilder(empty)).toBe(brandsResolveBuilder(empty));
    }
    expect(resolveBuilder(null)).toBe("기타");
    expect(resolveBuilder("")).toBe("기타");
  });
});

// ── selectAll 옵트인 커서 페이징 (세션534) ────────────────────
//
// 사고: 무정렬 `.range()` 페이징은 큰 표(>1000행)에서 페이지마다 다른 표본을 준다(세션513·514).
// keyCol 을 넘긴 호출처만 고유키 커서로 훑고, 미지정이면 기존 offset 동작 그대로(회귀 0).
// 이 가드는 **쿼리를 어떻게 만드는지**(order/gt vs range)를 잠근다 — 배선이라 mock 으로 본다.
describe("selectAll — 옵트인 고유키 커서 페이징", () => {
  /**
   * 쿼리 빌더 mock. 호출 메서드를 순서대로 기록하고 페이지를 순차 반환한다.
   * @param {Array<Array<Record<string, any>>>} pages
   */
  function makeClient(pages) {
    /** @type {Array<{ method: string, args: any[] }>} */
    const calls = [];
    let page = 0;
    const builder = {
      /** @param {string} t */
      from(t) { calls.push({ method: "from", args: [t] }); return builder; },
      /** @param {string} s */
      select(s) { calls.push({ method: "select", args: [s] }); return builder; },
      /** @param {string} c @param {any} o */
      order(c, o) { calls.push({ method: "order", args: [c, o] }); return builder; },
      /** @param {number} n */
      limit(n) { calls.push({ method: "limit", args: [n] }); return builder; },
      /** @param {string} c @param {any} v */
      gt(c, v) { calls.push({ method: "gt", args: [c, v] }); return builder; },
      /** @param {string} c @param {any} v */
      eq(c, v) { calls.push({ method: "eq", args: [c, v] }); return builder; },
      /** @param {number} a @param {number} b */
      range(a, b) { calls.push({ method: "range", args: [a, b] }); return builder; },
      /** @param {any} r */
      then(r) { return Promise.resolve({ data: pages[page++] ?? [], error: null }).then(r); },
    };
    return { client: builder, calls };
  }

  /** @param {number} n @param {number} start @param {boolean} withId */
  const rows = (n, start = 0, withId = true) =>
    Array.from({ length: n }, (_, i) => (withId ? { id: start + i + 1, v: "x" } : { v: "x" }));

  it("keyCol 지정 시 order(고유키 asc)+limit 로 페이징 — range 를 쓰지 않는다", async () => {
    const { client, calls } = makeClient([rows(1000), rows(3, 1000)]);
    const out = await selectAll((s) => s.from("t").select("id"), /** @type {any} */ (client), "id");
    const orders = calls.filter((c) => c.method === "order");
    expect(orders.length).toBe(2); // 2페이지 = order 2회
    expect(orders[0].args).toEqual(["id", { ascending: true }]);
    expect(calls.some((c) => c.method === "range")).toBe(false); // 무정렬 OFFSET 금지
    expect(out.length).toBe(1003);
  });

  it("2페이지부터 커서(gt 마지막 키)로 이어받는다", async () => {
    const { client, calls } = makeClient([rows(1000), rows(2, 1000)]);
    await selectAll((s) => s.from("t").select("id"), /** @type {any} */ (client), "id");
    const gts = calls.filter((c) => c.method === "gt");
    expect(gts.length).toBe(1); // 1페이지엔 커서 없음, 2페이지에만
    expect(gts[0].args).toEqual(["id", 1000]); // 1페이지 마지막 id
  });

  it("전량 반환·중복 0", async () => {
    const { client } = makeClient([rows(1000), rows(1000, 1000), rows(7, 2000)]);
    const out = await selectAll((s) => s.from("t").select("id"), /** @type {any} */ (client), "id");
    expect(out.length).toBe(2007);
    expect(new Set(out.map((r) => r.id)).size).toBe(2007); // 중복 없음
  });

  it("keyCol 이 select 에 없으면(커서 값 null) 즉시 throw — 조용히 도는 것보다 낫다", async () => {
    // 첫 페이지가 꽉 차(1000) 다음 페이지로 넘어가려는데 id 가 없어 커서를 못 만든다.
    const { client } = makeClient([rows(1000, 0, false)]);
    await expect(
      selectAll((s) => s.from("t").select("v"), /** @type {any} */ (client), "id"),
    ).rejects.toThrow(/컬럼이 select에 없음/);
  });

  // ⚠️ 세션546 M1 — 커서 계산·검사가 `data.length < PAGE` **뒤**에 있으면 이 케이스가 통과한다.
  // 그러면 "키를 select 에서 빼먹었다"는 결함이 그 표가 1,001행이 되는 날까지 잠복한다.
  // 뮤테이션(두 줄 순서 되돌리기) → 이 테스트 red.
  it("첫 페이지가 PAGE 미만이어도 keyCol 이 select 에 없으면 즉시 throw (1,000행 미만 표 잠복 차단)", async () => {
    const { client } = makeClient([rows(900, 0, false)]); // 900행 = PAGE 미만 + id 없음
    await expect(
      selectAll((s) => s.from("t").select("v"), /** @type {any} */ (client), "id"),
    ).rejects.toThrow(/컬럼이 select에 없음/);
  });

  it("정상 종료 경로는 그대로 — PAGE 미만 마지막 페이지에서 키가 있으면 throw 없이 끝난다", async () => {
    const { client } = makeClient([rows(900)]);
    const out = await selectAll((s) => s.from("t").select("id"), /** @type {any} */ (client), "id");
    expect(out.length).toBe(900);
  });

  it("빈 첫 페이지는 커서 검사 전에 끝난다 — 0행 표에서 거짓 throw 없음", async () => {
    const { client } = makeClient([[]]);
    const out = await selectAll((s) => s.from("t").select("id"), /** @type {any} */ (client), "id");
    expect(out).toEqual([]);
  });

  it("keyCol 미지정(기본 null) = 기존 offset 모드 그대로 — range 를 쓰고 order 는 안 붙인다(회귀 0)", async () => {
    const { client, calls } = makeClient([rows(1000), rows(3, 1000)]);
    const out = await selectAll((s) => s.from("t").select("id"), /** @type {any} */ (client));
    expect(calls.some((c) => c.method === "range")).toBe(true); // 기존 동작 = OFFSET
    expect(calls.some((c) => c.method === "order")).toBe(false); // 커서 아님
    expect(out.length).toBe(1003);
  });
});

// ── 전남광주통합특별시 (2026-07-01) — 세션545 ─────────────────
//
// ⚠️ 이 블록이 지키는 것은 "값이 예쁘다" 가 아니라 **세 표의 정합**이다.
// `JEONNAM_GWANGJU_SGG_OLD_TO_NEW` 는 데이터 재매핑
// (`scripts/remap-jeonnam-gwangju-codes.mjs`)이 `apartments.bjd_code` 앞 5자리를 옮길 때 쓰고,
// `GU_LAWD_MAP` 은 실거래가·어린이집 API 호출에 쓴다. 둘이 어긋나면 재매핑이 만든 코드로는
// API 를 못 부르는데 **에러 없이** 0건이 돌아온다(그게 이번 사고의 모양이었다).
describe("전남광주통합특별시 코드 전환 (세션545)", () => {
  it("REGION_LAWD_PREFIX: 광주·전남 모두 '12'", () => {
    expect(REGION_LAWD_PREFIX["광주"]).toBe("12");
    expect(REGION_LAWD_PREFIX["전남"]).toBe("12");
  });

  it("OLD_TO_NEW 는 27항목 (광주 5구 + 전남 22 시군)", () => {
    expect(Object.keys(JEONNAM_GWANGJU_SGG_OLD_TO_NEW)).toHaveLength(27);
  });

  it("OLD_TO_NEW 의 옛 코드는 전부 29/46 접두, 새 코드는 전부 12 접두", () => {
    for (const [oldCd, newCd] of Object.entries(JEONNAM_GWANGJU_SGG_OLD_TO_NEW)) {
      expect(oldCd).toMatch(/^(29|46)\d{3}$/);
      expect(newCd).toMatch(/^12\d{3}$/);
    }
  });

  it("정합 → : OLD_TO_NEW 의 새 코드 집합 == GU_LAWD_MAP 광주+전남 값 집합", () => {
    const fromTable = new Set(Object.values(JEONNAM_GWANGJU_SGG_OLD_TO_NEW));
    const fromMap = new Set([
      ...Object.values(GU_LAWD_MAP["광주"]),
      ...Object.values(GU_LAWD_MAP["전남"]),
    ]);
    expect([...fromTable].sort()).toEqual([...fromMap].sort());
  });

  it("정합 ← : GU_LAWD_MAP 광주+전남 값이 전부 OLD_TO_NEW 에 있고 중복이 없다", () => {
    const values = [
      ...Object.values(GU_LAWD_MAP["광주"]),
      ...Object.values(GU_LAWD_MAP["전남"]),
    ];
    expect(new Set(values).size).toBe(values.length); // 코드 중복 0
    expect(values).toHaveLength(27);
    const news = new Set(Object.values(JEONNAM_GWANGJU_SGG_OLD_TO_NEW));
    for (const v of values) expect(news.has(v)).toBe(true);
  });

  it("GWANGJU_GU_NAMES = 광주 5구, GU_LAWD_MAP['광주'] 키와 같다", () => {
    expect([...GWANGJU_GU_NAMES].sort()).toEqual(Object.keys(GU_LAWD_MAP["광주"]).sort());
  });

  it("대표 코드 — 순천시 12150 · 광주 북구 12300", () => {
    expect(getLawdCd("전남", "순천시")).toBe("12150");
    expect(getLawdCd("광주", "북구")).toBe("12300");
  });

  // ⚠️ 위 집합 정합 테스트만으로는 **두 새 코드가 옛 키끼리 뒤바뀌어도 초록**이다
  //    (집합이 같은지만 보므로 짝이 어긋나는 것을 못 본다). 그래서 실측으로 확인한 짝을
  //    리터럴로 못 박는다 — 앵커는 표에서 읽지 않는다.
  //    측정 출처 = 카카오 coord2regioncode + 국토부 실거래가 API(202608/202604) 실측 2026-09-10.
  it("실측 앵커 — 옛↔새 짝이 리터럴로 고정된다 (집합 정합만으로는 뒤바뀜을 못 잡는다)", () => {
    expect(JEONNAM_GWANGJU_SGG_OLD_TO_NEW["46150"]).toBe("12150"); // 전남 순천시
    expect(JEONNAM_GWANGJU_SGG_OLD_TO_NEW["29170"]).toBe("12300"); // 광주 북구
    expect(JEONNAM_GWANGJU_SGG_OLD_TO_NEW["46230"]).toBe("12190"); // 전남 광양시
    expect(JEONNAM_GWANGJU_SGG_OLD_TO_NEW["46820"]).toBe("12790"); // 전남 영암군
    expect(JEONNAM_GWANGJU_SGG_OLD_TO_NEW["46910"]).toBe("12870"); // 전남 신안군
    expect(JEONNAM_GWANGJU_SGG_OLD_TO_NEW["29110"]).toBe("12210"); // 광주 동구
  });
});

describe("resolveRegionName (통합 시도 분할)", () => {
  it("직접 매핑: 전라남도 → 전남 (gu 무관)", () => {
    expect(resolveRegionName("전라남도", "순천시")).toBe("전남");
    expect(resolveRegionName("전라남도")).toBe("전남");
  });

  it("통합 + 광주 자치구 → 광주", () => {
    expect(resolveRegionName("전남광주통합특별시", "북구")).toBe("광주");
    expect(resolveRegionName("전남광주통합특별시", "광산구")).toBe("광주");
  });

  it("통합 + 전남 시 → 전남", () => {
    expect(resolveRegionName("전남광주통합특별시", "순천시")).toBe("전남");
  });

  it("통합 + 전남 군 → 전남", () => {
    expect(resolveRegionName("전남광주통합특별시", "무안군")).toBe("전남");
  });

  it("통합인데 gu 가 비면 null — 시도 단위는 못 가른다", () => {
    expect(resolveRegionName("전남광주통합특별시", null)).toBeNull();
    expect(resolveRegionName("전남광주통합특별시", "")).toBeNull();
    expect(resolveRegionName("전남광주통합특별시", "   ")).toBeNull();
  });

  it("미지의 시도명 → null (조용히 아무 데나 붙이지 않는다)", () => {
    expect(resolveRegionName("어딘가시", "북구")).toBeNull();
    expect(resolveRegionName(null, "북구")).toBeNull();
  });

  it("복합 gu 는 첫 공백 토큰으로 판정", () => {
    expect(resolveRegionName("전남광주통합특별시", "순천시 어딘가동")).toBe("전남");
    expect(resolveRegionName("전남광주통합특별시", "북구 월출동")).toBe("광주");
  });

  // ⚠️ else 폴백("광주 5구가 아니면 전남") 금지 — 둘째 토큰에는 시군구가 아닌 것이 섞인다.
  //    전남으로 오라벨되면 호출자의 폴백(seed 의 AREA_CODE_REGION)이 꺼지지도 않는다.
  it("시군구가 아닌 토큰(지구·블록)은 null — 전남으로 흘려보내지 않는다", () => {
    expect(resolveRegionName("전남광주통합특별시", "첨단3지구")).toBeNull();
    expect(resolveRegionName("전남광주통합특별시", "A7블록(전남광주통합특별시")).toBeNull();
    expect(resolveRegionName("전남광주통합특별시", "어딘가동")).toBeNull();
  });

  it("전남 22 시군은 GU_LAWD_MAP['전남'] 명단 그대로 통과한다", () => {
    for (const gu of Object.keys(GU_LAWD_MAP["전남"])) {
      expect(resolveRegionName("전남광주통합특별시", gu)).toBe("전남");
    }
  });

  // 세션567 — KOSIS C1_NM 은 "전남광주통합특별시" 가 아니라 "전남광주" 로 온다.
  // MERGED_SIDO_RE 를 /^전남광주통합/ → /^전남광주/ 로 넓힌 뒤의 회귀 확인.
  describe("KOSIS 원문('전남광주', 통합 접두어 없음) — 세션567", () => {
    it("전남광주 + 북구 → 광주", () => {
      expect(resolveRegionName("전남광주", "북구")).toBe("광주");
    });

    it("전남광주 + 순천시 → 전남", () => {
      expect(resolveRegionName("전남광주", "순천시")).toBe("전남");
    });

    it("전남광주 + 계('소계' 성격의 시도 합계 행) → null — 못 가른다", () => {
      expect(resolveRegionName("전남광주", "계")).toBeNull();
    });

    it("전남광주 + gu 없음 → null", () => {
      expect(resolveRegionName("전남광주", null)).toBeNull();
    });
  });

  it("REGION_MAP 에 통합 이름이 **없다** — 단일값 표라 넣으면 27 시군구가 한쪽으로 오라벨된다", () => {
    expect(REGION_MAP["전남광주통합특별시"]).toBeUndefined();
    expect(VALID_REGIONS).not.toContain("전남광주통합특별시");
  });
});

// ── createRegionResolutionTracker (세션568) ──────────────────
// 시도 단위 합계만 주는 KOSIS 표(market-stats·avg-income·housing-supply-ratio)에서
// REGION_MAP 무음 continue 를 없애는 집계기. "가를 수 없음"과 "알 수 없는 이름"을 구분해 센다.
describe("createRegionResolutionTracker", () => {
  it("기존 이름('서울' 등)은 그대로 매핑된다", () => {
    const t = createRegionResolutionTracker();
    expect(t.resolve("서울")).toBe("서울");
    expect(t.resolve("서울특별시")).toBe("서울");
    expect(t.resolve("전라남도")).toBe("전남");
    expect(t.summary()).toEqual({ unmergeable: 0, unknown: 0, unknownNames: [], unknownCounts: {} });
  });

  it("'전남광주' 시도 단위 합계(c1만, gu 없음) → 어느 쪽에도 안 들어가고 unmergeable 집계", () => {
    const t = createRegionResolutionTracker();
    expect(t.resolve("전남광주")).toBeNull();
    expect(t.resolve("전남광주통합특별시")).toBeNull();
    expect(t.summary()).toEqual({ unmergeable: 2, unknown: 0, unknownNames: [], unknownCounts: {} });
  });

  it("모르는 이름('전국'·'수도권' 등)은 unknown 으로 집계되고 이름이 기록된다", () => {
    const t = createRegionResolutionTracker();
    expect(t.resolve("전국")).toBeNull();
    expect(t.resolve("수도권")).toBeNull();
    expect(t.resolve("전국")).toBeNull(); // 같은 이름 재등장 — 개수만 누적
    const s = t.summary();
    expect(s.unmergeable).toBe(0);
    expect(s.unknown).toBe(3);
    expect(s.unknownNames.sort()).toEqual(["수도권", "전국"]);
  });

  it("null/undefined/빈 문자열 C1_NM 은 unknown 으로 안 잡힌다(카운트 오염 방지)", () => {
    const t = createRegionResolutionTracker();
    expect(t.resolve(null)).toBeNull();
    expect(t.resolve(undefined)).toBeNull();
    expect(t.resolve("")).toBeNull();
    expect(t.summary()).toEqual({ unmergeable: 0, unknown: 0, unknownNames: [], unknownCounts: {} });
  });

  it("tracker 는 호출마다 독립 — 서로 다른 인스턴스가 집계를 공유하지 않는다", () => {
    const t1 = createRegionResolutionTracker();
    const t2 = createRegionResolutionTracker();
    t1.resolve("전남광주");
    expect(t1.summary().unmergeable).toBe(1);
    expect(t2.summary().unmergeable).toBe(0);
  });
});

// ── getLawdCd 프로토타입 키 (세션545 적대검증) ────────────────
//
// `regionMap?.[gu]` 는 gu 가 "constructor"·"toString" 같은 프로토타입 키일 때 **함수를 돌려준다**.
// 그 값이 LAWD_CD 로 URL 에 실리면 무슨 일이 벌어질지 알 수 없다. 자매 `resolveRegionName` 은
// 이미 hasOwnProperty 로 막아 둔 자리라 여기만 뚫려 있었다.
describe("getLawdCd — 프로토타입 키 방어 (세션545)", () => {
  it("constructor·toString·valueOf 는 코드가 아니라 시도 폴백", () => {
    for (const k of ["constructor", "toString", "valueOf", "hasOwnProperty"]) {
      const v = getLawdCd("전남", k);
      expect(typeof v === "string" || v === null).toBe(true);
      expect(typeof v).not.toBe("function");
    }
  });

  it("실재 시군구는 그대로 (회귀 0)", () => {
    expect(getLawdCd("전남", "순천시")).toBe("12150");
    expect(getLawdCd("광주", "북구")).toBe("12300");
    expect(getLawdCd("경기", "화성시")).toBe("41591");
  });
});

// ── 인천 2026-07-01 개편 (세션546) ─────────────────────────────
// 중구·동구 → 제물포구·영종구 / 서구 → 서해구·검단구.
//
// 앵커를 **리터럴로** 못 박는 이유가 둘이다:
//   ① 표에서 읽어 비교하면 표를 바꿔도 테스트가 따라와 아무것도 안 지킨다(파생 가드 함정).
//   ② 옛 3항목은 표에 **남겨 둔다** — 지우면 `getLawdCd` 의 전 지역 폴백이 "중구"에 서울 11140,
//      "동구"에 부산 26170 을 조용히 준다. 그 코드로 실거래를 부르면 남의 지역 거래가 인천
//      단지에 붙는데 **에러가 안 난다**. 그래서 이름은 남기고 `RETIRED_GU` 로 null 을 만든다.
//
// 측정 출처 = 국토부 실거래가 raw(202605·202608) · 행안부 인구 lv=2 202607 · 카카오
//            coord2regioncode. 2026-09-11 실측(스펙 §0-1).
describe("인천 2026 개편 — 코드표 앵커 (세션546)", () => {
  it("인천 키 집합 = 옛 10 + 새 4 = 14 (은퇴 3 포함, 지우지 않는다)", () => {
    expect(Object.keys(GU_LAWD_MAP["인천"]).sort()).toEqual(
      [
        "중구", "동구", "미추홀구", "연수구", "남동구",
        "부평구", "계양구", "서구", "강화군", "옹진군",
        "제물포구", "영종구", "서해구", "검단구",
      ].sort(),
    );
  });

  it("새 4구 코드 리터럴", () => {
    expect(GU_LAWD_MAP["인천"]["제물포구"]).toBe("28125");
    expect(GU_LAWD_MAP["인천"]["영종구"]).toBe("28155");
    expect(GU_LAWD_MAP["인천"]["서해구"]).toBe("28275");
    expect(GU_LAWD_MAP["인천"]["검단구"]).toBe("28290");
  });

  it("동구는 28140 — 28120 은 개편과 무관하게 처음부터 틀린 값이었다", () => {
    expect(GU_LAWD_MAP["인천"]["동구"]).toBe("28140");
    expect(GU_LAWD_MAP["인천"]["동구"]).not.toBe("28120");
  });

  it("RETIRED_GU 는 인천 3구만", () => {
    expect(Object.keys(RETIRED_GU)).toEqual(["인천"]);
    expect([...RETIRED_GU["인천"]].sort()).toEqual(["동구", "서구", "중구"]);
  });

  it("은퇴 gu 는 코드가 아니라 null — 폴백이 서울·부산 코드를 주지 않는다", () => {
    expect(getLawdCd("인천", "중구")).toBeNull();
    expect(getLawdCd("인천", "동구")).toBeNull();
    expect(getLawdCd("인천", "서구")).toBeNull();
  });

  it("새 구는 정상 코드", () => {
    expect(getLawdCd("인천", "검단구")).toBe("28290");
    expect(getLawdCd("인천", "제물포구")).toBe("28125");
    expect(getLawdCd("인천", "영종구")).toBe("28155");
    expect(getLawdCd("인천", "서해구")).toBe("28275");
  });

  it("은퇴는 인천에만 — 같은 이름의 다른 지역은 그대로", () => {
    expect(getLawdCd("서울", "중구")).toBe("11140");
    expect(getLawdCd("부산", "중구")).toBe("26110");
    expect(getLawdCd("부산", "동구")).toBe("26170");
    expect(getLawdCd("부산", "서구")).toBe("26140");
    expect(getLawdCd("대전", "서구")).toBe("30170");
  });

  it("인천 안 바뀐 구는 회귀 0", () => {
    expect(getLawdCd("인천", "미추홀구")).toBe("28177");
    expect(getLawdCd("인천", "연수구")).toBe("28185");
    expect(getLawdCd("인천", "강화군")).toBe("28710");
  });

  it("새 구 이름은 별칭표가 건드리지 않는다 (광역시 자치구)", () => {
    for (const g of ["제물포구", "영종구", "서해구", "검단구"]) {
      expect(normalizeGu("인천", g)).toBe(g);
    }
  });
});

describe("화성특례시 별칭 (세션546)", () => {
  it("시 승격 표기도 '화성시' 로 접는다", () => {
    expect(normalizeGu("경기", "화성특례시")).toBe("화성시");
  });

  it("기존 화성 규칙 회귀 0", () => {
    expect(normalizeGu("경기", "화성시 동탄구")).toBe("화성시");
    expect(normalizeGu("경기", "동탄구")).toBe("화성시");
    expect(normalizeGu("경기", "화성시")).toBe("화성시");
  });

  it("HWASEONG_BARE_GU 는 비법정 4구 — 도구가 이 명단을 재사용한다", () => {
    expect([...HWASEONG_BARE_GU].sort()).toEqual(["동탄구", "만세구", "병점구", "효행구"]);
  });
});

// 세션605: 수집기(collect-air-quality)가 쓰고 아침 브리핑이 읽는 한 쌍 — 한쪽만 바뀌면 조용히 사라진다.
describe("infra 행 없음 마커 — formatInfraRowMissing ↔ parseInfraRowMissing (세션605)", () => {
  it("마커 상수와 형식", () => {
    expect(INFRA_ROW_MISSING_MARKER).toBe("INFRA_ROW_MISSING=");
    expect(formatInfraRowMissing(3)).toBe("INFRA_ROW_MISSING=3");
  });

  it("왕복 — format 한 값을 parse 가 그대로 읽는다", () => {
    for (const n of [1, 2, 37, 651]) expect(parseInfraRowMissing(formatInfraRowMissing(n))).toBe(n);
  });

  it("다른 사유와 ` | ` 로 이어 붙어도 찾는다(앞·뒤 모두)", () => {
    expect(parseInfraRowMissing("fetch failed | INFRA_ROW_MISSING=4")).toBe(4);
    expect(parseInfraRowMissing("INFRA_ROW_MISSING=5 | ANNUAL_PURGED=2")).toBe(5);
  });

  it("앞 조각이 형식 불량이면 다음 조각을 본다 (세션605 보완)", () => {
    expect(parseInfraRowMissing("INFRA_ROW_MISSING=x | INFRA_ROW_MISSING=3")).toBe(3);
    expect(parseInfraRowMissing("INFRA_ROW_MISSING=0 | INFRA_ROW_MISSING=4")).toBe(4);
  });

  it("없음·형식 불량·0 이하는 null", () => {
    expect(parseInfraRowMissing(null)).toBeNull();
    expect(parseInfraRowMissing(undefined)).toBeNull();
    expect(parseInfraRowMissing("")).toBeNull();
    expect(parseInfraRowMissing("WARN_STEPS: a")).toBeNull();
    expect(parseInfraRowMissing("INFRA_ROW_MISSING=")).toBeNull();
    expect(parseInfraRowMissing("INFRA_ROW_MISSING=abc")).toBeNull();
    expect(parseInfraRowMissing("INFRA_ROW_MISSING=3x")).toBeNull();
    expect(parseInfraRowMissing("INFRA_ROW_MISSING=-1")).toBeNull();
    expect(parseInfraRowMissing("INFRA_ROW_MISSING=0")).toBeNull();
    expect(parseInfraRowMissing("XINFRA_ROW_MISSING=3")).toBeNull();
  });
});

// ── 세션676 PR-C — 쓰기 전용 함수는 옛 동작 그대로(👤 D1·D5) · 쌍둥이 꼬리 떼기 ──
//   원표 apartments.builder 에 쓰는 글자(seed·naver-presale·collect-data)는 PR-C 의 새 별칭·꼬리 규칙을 따르지 않는다.
//   아래 8종 = 지금 원표 3,440행에서 새 resolveBuilder 가 다른 글자를 낼 원문 전부(세션676 실측 probe-raw-builder.log).
describe("resolveBuilderForWrite — 세션676 직전 동작 잠금(원표 쓰기)", () => {
  const FROZEN = [
    ["계룡건설산업(주)", "계룡건설산업(주)"],
    ["(주)한화건설부문", "(주)한화건설부문"],
    ["(주)포스코건설", "(주)포스코건설"],
    ["(주)한화", "(주)한화"],
    ["현대건설개포컨소시엄", "현대건설개포컨소시엄"],
    ["디비이엔씨(주) 외 1", "디비이엔씨(주) 외 1"],
    ["아이파크현대산업개발(주)", "아이파크현대산업개발(주)"],
    ["(주) 한화", "(주) 한화"],
  ];
  it("8종 원문이 옛 글자 그대로", () => {
    for (const [raw, want] of FROZEN) expect(resolveBuilderForWrite(raw), raw).toBe(want);
  });
  it("같은 8종을 화면 쪽 resolveBuilder 는 새 규칙으로 판정한다(두 함수가 실제로 갈린다)", () => {
    for (const [raw] of FROZEN) expect(resolveBuilder(raw), raw).not.toBe(resolveBuilderForWrite(raw));
  });
  it("옛 별칭·정규화 동작은 그대로(지에스건설·법인격 변형·미등록·빈 값)", () => {
    expect(resolveBuilderForWrite("지에스건설")).toBe("GS건설");
    expect(resolveBuilderForWrite("주식회사 대우건설")).toBe("대우건설");
    expect(resolveBuilderForWrite("  무명건설 ")).toBe("무명건설");
    expect(resolveBuilderForWrite(null)).toBe("기타");
    expect(resolveBuilderForWrite("")).toBe("기타");
  });
  it("수집기 세 곳은 쓰기 함수를 쓴다(화면 함수로 되돌리면 빨강)", () => {
    const strip = (/** @type {string} */ p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");
    expect(strip("./collect-applyhome-seed.mjs")).toMatch(/builder:\s*resolveBuilderForWrite\(item\.BSNS_MBY_NM/);
    expect(strip("./naver-presale.mjs")).toMatch(/\?\s*resolveBuilderForWrite\(complex\.cmpy_nm\.trim\(\)\)/);
    expect(strip("../collect-data.mjs")).toMatch(/resolveBuilderForWrite as resolveBuilder,/);
  });
});

describe("쌍둥이 꼬리 떼기 — brands.ts 와 같다 (세션676)", () => {
  const TAILS = ["현대건설 외 2", "(주)금강주택 외 2", "현대건설(주) 외 6개사", "금호건설(주) 외 3사", "한양산업개발 외1",
    "지에스건설(주) 등", "현대건설 주식회사 컨소시엄", "계룡건설 컨소시엄", "제일건설 주식회사 외 1개업체", "컨소시엄", " 등", "가나 외 건설",
    // 세션677: 숫자 없는 「 외」(👤 D8) · 꼬리 여러 마디 · 숫자 세 자리 · 운영 실제 이름 반례(검사관 B 🟠1)
    "GS건설 외", "가나건설 외", "GS건설 외 1개사 컨소시엄", "가나건설 컨소시엄 등", "가나건설 외 1234", "가나건설 외 999",
    "두류야외음악당지역주택조합", "호원초등학교주변지구 주택재개발정비사업조합", "대현청실 외2 가로주택정비사업조합"];
  it("stripBuilderTail · resolveBuilder 가 양쪽 같은 답", () => {
    for (const t of TAILS) {
      expect(stripBuilderTail(t), t).toBe(brandsStripBuilderTail(t));
      expect(resolveBuilder(t), t).toBe(brandsResolveBuilder(t));
    }
  });
  it("운영 실제 이름은 안 잘리고 · 「외」·여러 마디는 떼고 · 「외 1234」는 그대로 (세션677)", () => {
    for (const r of ["두류야외음악당지역주택조합", "호원초등학교주변지구 주택재개발정비사업조합", "대현청실 외2 가로주택정비사업조합"])
      expect(stripBuilderTail(r), r).toBe(r);
    expect(stripBuilderTail("가나건설 외")).toBe("가나건설");
    expect(resolveBuilder("GS건설 외 1개사 컨소시엄")).toBe("GS건설");
    expect(stripBuilderTail("가나건설 외 1234")).toBe("가나건설 외 1234");
  });
});
