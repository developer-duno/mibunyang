// @vitest-environment node
/**
 * collect-data.mjs 순수 함수 테스트
 * 대상: resolveBuilder, isValidGu, parseAddress, mapItem, getLawdCd (5개)
 * estimateCreditGrade는 dart-builders.test.mjs에 13케이스 기존재 → 제외
 *
 * NOTE: // @vitest-environment node 어노테이션 필수 — 이 어노테이션이 없으면
 *   vi.mock("fs") 가 collect-data.mjs 내부의 ESM static import writeFileSync 를
 *   가로채지 못해 supabaseOnlyMode 테스트가 실제 public/data/*.json 을 오염시킴.
 *   environmentMatchGlobs("node") 로는 불충분 — 파일 단위 어노테이션 필요.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

// writeFileSync 호이스트 스파이 — supabaseOnlyMode 테스트에서 실제 파일 오염 차단
// mockCreateClient — supabaseOnlyMode 테스트에서 per-test 설정 가능한 createClient 스파이
const { writeFileSpy, mockCreateClient } = vi.hoisted(() => ({
  writeFileSpy: vi.fn(),
  mockCreateClient: vi.fn(),
}));

// 모듈 초기화 부수효과 차단
vi.mock("@supabase/supabase-js", () => ({ createClient: mockCreateClient }));
vi.mock("./collectors/_shared.mjs", async (importOriginal) => {
  const orig = await importOriginal();
  return { ...orig, loadEnv: vi.fn() };
});
// fs.writeFileSync 스텁 — 실제 public/data/*.json 오염 차단 (supabaseOnlyMode 테스트 전용)
// @vitest-environment node 어노테이션이 있어야 collect-data.mjs ESM binding 에도 적용됨
vi.mock("fs", async () => {
  const real = /** @type {any} */ (await vi.importActual("fs"));
  return { ...real, writeFileSync: writeFileSpy };
});

const {
  resolveBuilder, isValidGu, parseAddress, mapItem, getLawdCd,
  AREA_CODE_REGION, BUILDER_ALIASES, VALID_REGIONS, GU_LAWD_MAP, REGION_LAWD_PREFIX,
  supabaseOnlyMode,
} = await import("./collect-data.mjs");

// ============================================================
// 팩토리 함수
// ============================================================

/** 청약홈 API 응답 항목 팩토리 */
function createApplyhomeItem(overrides = {}) {
  return {
    HOUSE_NM: "테스트아파트",
    HSSPLY_ADRES: "서울특별시 강남구 테헤란로 123",
    TOT_SUPLY_HSHLDCO: "500",
    REMNDR_HSHLDCO: "50",
    HOUSE_MANAGE_NO: "2024000001",
    SUBSCRPT_AREA_CODE: "100",
    SUBSCRPT_AREA_CODE_NM: "서울",
    CNSTRCT_ENTRPS_NM: "현대건설",
    BSNS_MBY_NM: null,
    MVN_PREARNGE_YM: "202612",
    HEAT_MTHD_NM: "지역난방",
    PRESNTN_DTLS_URL: "https://example.com",
    ...overrides,
  };
}

// ============================================================
// resolveBuilder — 건설사명 정규화 (8케이스)
// ============================================================
describe("resolveBuilder", () => {
  // BUILDER_ALIASES 매칭
  it("지에스건설 → GS건설", () => {
    expect(resolveBuilder("지에스건설")).toBe("GS건설");
  });

  it("GS건설(주) → GS건설", () => {
    expect(resolveBuilder("GS건설(주)")).toBe("GS건설");
  });

  it("삼성물산건설부문 → 삼성물산", () => {
    expect(resolveBuilder("삼성물산건설부문")).toBe("삼성물산");
  });

  it("에이치디씨현대산업개발 → HDC현대산업개발", () => {
    expect(resolveBuilder("에이치디씨현대산업개발")).toBe("HDC현대산업개발");
  });

  // 미등록 건설사
  it("미등록 건설사는 원문 그대로 반환", () => {
    expect(resolveBuilder("미래건설")).toBe("미래건설");
  });

  // null/빈값
  it("null → '기타'", () => {
    expect(resolveBuilder(null)).toBe("기타");
  });

  it("빈문자열 → '기타'", () => {
    expect(resolveBuilder("")).toBe("기타");
  });

  // trim
  it("앞뒤 공백이 있으면 trim 후 매칭", () => {
    expect(resolveBuilder("  지에스건설  ")).toBe("GS건설");
  });
});

// ============================================================
// isValidGu — 구/군/시/생활권 유효성 (10케이스)
// ============================================================
describe("isValidGu", () => {
  // 유효한 값
  it("'강남구' → truthy", () => {
    expect(isValidGu("강남구")).toBeTruthy();
  });

  it("'해운대구' → truthy", () => {
    expect(isValidGu("해운대구")).toBeTruthy();
  });

  it("'수원시' → truthy", () => {
    expect(isValidGu("수원시")).toBeTruthy();
  });

  it("'기장군' → truthy", () => {
    expect(isValidGu("기장군")).toBeTruthy();
  });

  it("'세종생활권' → truthy", () => {
    expect(isValidGu("세종생활권")).toBeTruthy();
  });

  // 무효한 값
  it("null → falsy", () => {
    expect(isValidGu(null)).toBeFalsy();
  });

  it("빈문자열 → falsy", () => {
    expect(isValidGu("")).toBeFalsy();
  });

  it("숫자 문자열 '123' → falsy (한글 없음)", () => {
    expect(isValidGu("123")).toBeFalsy();
  });

  it("접미사 없는 한글 '강남' → falsy", () => {
    expect(isValidGu("강남")).toBeFalsy();
  });

  // 경계값: 한글+접미사지만 비정상
  it("'테스트' → falsy (접미사 없음)", () => {
    expect(isValidGu("테스트")).toBeFalsy();
  });
});

// ============================================================
// parseAddress — 주소 파싱 (12케이스)
// ============================================================
describe("parseAddress", () => {
  // 정상 파싱
  it("서울특별시 강남구 테헤란로 → region:서울, gu:강남구, dong:테헤란로", () => {
    const r = parseAddress("서울특별시 강남구 테헤란로");
    expect(r.region).toBe("서울");
    expect(r.gu).toBe("강남구");
    expect(r.dong).toBe("테헤란로");
  });

  it("부산광역시 해운대구 우동 → region:부산, gu:해운대구, dong:우동", () => {
    const r = parseAddress("부산광역시 해운대구 우동");
    expect(r.region).toBe("부산");
    expect(r.gu).toBe("해운대구");
    expect(r.dong).toBe("우동");
  });

  // REGION_MAP 정규화
  it("경기도 수원시 영통구 → region:경기", () => {
    const r = parseAddress("경기도 수원시 영통구");
    expect(r.region).toBe("경기");
    expect(r.gu).toBe("수원시");
  });

  // 특별자치시/도 제거
  it("세종특별자치시 → region:세종", () => {
    const r = parseAddress("세종특별자치시");
    expect(r.region).toBe("세종");
  });

  it("제주특별자치도 제주시 → region:제주", () => {
    const r = parseAddress("제주특별자치도 제주시");
    expect(r.region).toBe("제주");
    expect(r.gu).toBe("제주시");
  });

  // gu 무효 시 gu=null, dong=null
  it("gu가 유효하지 않으면 gu=null, dong=null", () => {
    const r = parseAddress("서울특별시 123 테헤란로");
    expect(r.region).toBe("서울");
    expect(r.gu).toBeNull();
    expect(r.dong).toBeNull();
  });

  // null/undefined/빈값
  it("null → 모두 null", () => {
    const r = parseAddress(null);
    expect(r).toEqual({ region: null, gu: null, dong: null });
  });

  it("undefined → 모두 null", () => {
    const r = parseAddress(undefined);
    expect(r).toEqual({ region: null, gu: null, dong: null });
  });

  it("빈문자열 → 모두 null", () => {
    const r = parseAddress("");
    expect(r).toEqual({ region: null, gu: null, dong: null });
  });

  // 1개 토큰만
  it("1개 토큰만 있는 주소 → gu=null, dong=null", () => {
    const r = parseAddress("서울특별시");
    expect(r.region).toBe("서울");
    expect(r.gu).toBeNull();
  });

  // 다중 공백
  it("다중 공백은 정규식 split으로 정상 처리", () => {
    const r = parseAddress("서울특별시   강남구   역삼동");
    expect(r.region).toBe("서울");
    expect(r.gu).toBe("강남구");
    expect(r.dong).toBe("역삼동");
  });

  // dong 없는 2토큰 주소
  it("2토큰 주소 → dong=null", () => {
    const r = parseAddress("인천광역시 미추홀구");
    expect(r.region).toBe("인천");
    expect(r.gu).toBe("미추홀구");
    expect(r.dong).toBeNull();
  });
});

// 세션585 — seed parseAddress 와 같은 처방(괄호 안 시군구 · "…지구" 토큰 거부)
describe("parseAddress — 괄호 안 시군구·지구 토큰 (세션585)", () => {
  it("첫 토큰이 시도가 아니면 시도로 시작하는 괄호 안 주소로 판정한다", () => {
    expect(parseAddress("광주연구개발특구 첨단3지구 A6블록(전남광주통합특별시 북구 월출동) ")).toEqual({
      region: "광주", gu: "북구", dong: "월출동",
    });
  });

  it("\"…지구\" 둘째 토큰은 시군구가 아니다 → gu·dong null", () => {
    const r = parseAddress("전남광주통합특별시 첨단3지구 A7블록");
    expect(r.gu).toBeNull();
    expect(r.dong).toBeNull();
    expect(VALID_REGIONS).not.toContain(r.region);
  });
});

// parseAddress 추가 케이스 — 세션586 (PR #660 검사관 지적: 아래 3동작을 지키는 시험 부재)
describe("parseAddress — 추가 케이스 (세션586)", () => {
  it("T1 괄호가 여러 개면 시도로 시작하는 첫 괄호를 고른다(앞 괄호 \"(일반분양)\" 은 건너뜀)", () => {
    expect(parseAddress("OO지구 A1블록(일반분양)(경기도 화성시 오산동)")).toEqual({
      region: "경기", gu: "화성시", dong: "오산동",
    });
  });

  it("T2 \"…공구\" 낱말은 시군구로 받지 않는다", () => {
    const r = parseAddress("경기도 3공구 A1블록");
    expect(r.gu).toBeNull();
    expect(r.dong).toBeNull();
  });

  it("T3 \"…지구\" 로 끝나도 시군구 표(GU_LAWD_MAP)에 있는 이름은 살린다", () => {
    expect(parseAddress("경기도 수지구 풍덕천동")).toEqual({
      region: "경기", gu: "수지구", dong: "풍덕천동",
    });
  });
});

// ============================================================
// mapItem — 청약홈 응답 → 아파트 객체 변환 (15케이스)
// ============================================================
describe("mapItem", () => {
  // 정상 변환
  it("모든 필드가 올바르게 매핑된다", () => {
    const item = createApplyhomeItem();
    const apt = mapItem(item, 0, false);

    expect(apt.id).toBe("ah-2024000001");
    expect(apt.name).toBe("테스트아파트");
    expect(apt.region).toBe("서울");
    expect(apt.gu).toBe("강남구");
    expect(apt.units).toBe(500);
    expect(apt.unsold).toBe(50);
    expect(apt.builder).toBe("현대건설");
    expect(apt.completion).toBe("202612");
    expect(apt.heating).toBe("지역난방");
  });

  // id 생성
  it("HOUSE_MANAGE_NO 기반으로 id 생성", () => {
    const apt = mapItem(createApplyhomeItem({ HOUSE_MANAGE_NO: "9999" }), 0, false);
    expect(apt.id).toBe("ah-9999");
  });

  it("HOUSE_MANAGE_NO 없으면 인덱스 사용", () => {
    const apt = mapItem(createApplyhomeItem({ HOUSE_MANAGE_NO: "" }), 7, false);
    expect(apt.id).toBe("ah-7");
  });

  // name fallback
  it("HOUSE_NM 없으면 '아파트-{idx}' 생성", () => {
    const apt = mapItem(createApplyhomeItem({ HOUSE_NM: "" }), 3, false);
    expect(apt.name).toBe("아파트-3");
  });

  // region 폴백 경로 1: parseAddress 성공 (기본 케이스에서 이미 테스트)

  // region 폴백 경로 2: REGION_MAP[areaName]
  it("주소에서 region 추출 실패 → SUBSCRPT_AREA_CODE_NM으로 폴백", () => {
    const apt = mapItem(createApplyhomeItem({
      HSSPLY_ADRES: "",
      SUBSCRPT_AREA_CODE_NM: "경기도",
    }), 0, false);
    expect(apt.region).toBe("경기");
  });

  // region 폴백 경로 3: areaName 직접 사용
  // 세션545 적대검증: 옛 동작은 REGION_MAP 에 없는 areaName 을 **검증 없이 그대로** region 으로
  // 썼다. 그러면 통합 시도처럼 표준 17개 밖 이름이 오는 순간 그 행이 화면 지역 필터 어디에도
  // 안 잡힌다. 이제는 표준값이 아니면 쓰지 않고 지역코드 폴백(AREA_CODE_REGION)으로 내려간다.
  it("REGION_MAP·VALID_REGIONS 어디에도 없는 areaName 은 쓰지 않고 코드 폴백으로 내려간다", () => {
    const apt = mapItem(createApplyhomeItem({
      HSSPLY_ADRES: "",
      SUBSCRPT_AREA_CODE_NM: "미래특별시",
    }), 0, false);
    expect(apt.region).not.toBe("미래특별시");
    expect(apt.region).toBe("서울"); // SUBSCRPT_AREA_CODE "100" → AREA_CODE_REGION
  });

  // region 폴백 경로 4: AREA_CODE_REGION
  it("areaName도 없으면 AREA_CODE_REGION으로 폴백", () => {
    const apt = mapItem(createApplyhomeItem({
      HSSPLY_ADRES: "",
      SUBSCRPT_AREA_CODE_NM: "",
      SUBSCRPT_AREA_CODE: "200",
    }), 0, false);
    expect(apt.region).toBe("부산");
  });

  // units 파싱
  it("TOT_SUPLY_HSHLDCO 문자열을 정수로 파싱", () => {
    const apt = mapItem(createApplyhomeItem({ TOT_SUPLY_HSHLDCO: "1234" }), 0, false);
    expect(apt.units).toBe(1234);
  });

  it("TOT_SUPLY_HSHLDCO 없으면 0", () => {
    const apt = mapItem(createApplyhomeItem({ TOT_SUPLY_HSHLDCO: "" }), 0, false);
    expect(apt.units).toBe(0);
  });

  // unsoldRate 계산
  it("remndr > 0이면 unsoldRate 계산", () => {
    const apt = mapItem(createApplyhomeItem({
      TOT_SUPLY_HSHLDCO: "1000",
      REMNDR_HSHLDCO: "100",
    }), 0, false);
    expect(apt.unsold).toBe(100);
    expect(apt.unsoldRate).toBe(10.0);
  });

  it("remndr = 0이면 unsold=null, unsoldRate=null", () => {
    const apt = mapItem(createApplyhomeItem({ REMNDR_HSHLDCO: "0" }), 0, false);
    expect(apt.unsold).toBeNull();
    expect(apt.unsoldRate).toBeNull();
  });

  // 세션 445: 청약홈 회차 공급분(작은 units)이 분모로 들어가 100% 초과 폭발 → 무력화(null).
  //   용인 칸타빌 (임의공급 3차) 실측: units=3 unsold=39 → 1300% → null.
  it("회차 폭발값(>100%)은 unsoldRate=null 무력화 (unsold 수는 보존)", () => {
    const apt = mapItem(createApplyhomeItem({
      TOT_SUPLY_HSHLDCO: "3",
      REMNDR_HSHLDCO: "39",
    }), 0, false);
    expect(apt.unsold).toBe(39);   // unsold 수 자체는 보존 (미분양 단지 식별용)
    expect(apt.unsoldRate).toBeNull(); // 1300% → 무력화
  });

  it("정확히 100%는 유지 (전량 미분양 = 가능값)", () => {
    const apt = mapItem(createApplyhomeItem({
      TOT_SUPLY_HSHLDCO: "50",
      REMNDR_HSHLDCO: "50",
    }), 0, false);
    expect(apt.unsoldRate).toBe(100);
  });

  // builder fallback
  it("CNSTRCT_ENTRPS_NM 우선, BSNS_MBY_NM fallback", () => {
    const apt = mapItem(createApplyhomeItem({
      CNSTRCT_ENTRPS_NM: "",
      BSNS_MBY_NM: "호반건설",
    }), 0, false);
    expect(apt.builder).toBe("호반건설");
  });

  it("둘 다 없으면 '기타'", () => {
    const apt = mapItem(createApplyhomeItem({
      CNSTRCT_ENTRPS_NM: "",
      BSNS_MBY_NM: "",
    }), 0, false);
    expect(apt.builder).toBe("기타");
  });

  // 기본값
  it("기본값: area=84, price=null, lat/lng=null", () => {
    const apt = mapItem(createApplyhomeItem(), 0, false);
    expect(apt.area).toBe(84);
    expect(apt.price).toBeNull();
    expect(apt.lat).toBeNull();
    expect(apt.lng).toBeNull();
  });
});

// ============================================================
// getLawdCd — 법정동코드 매핑 (28케이스: 기본9 + 중복키 해소 검증19)
// ============================================================
describe("getLawdCd", () => {
  // 직접 매칭 — 고유 키
  it("강남구 → 11680 (고유 키 직접 매칭)", () => {
    expect(getLawdCd("서울", "강남구")).toBe("11680");
  });

  it("송파구 → 11710", () => {
    expect(getLawdCd("서울", "송파구")).toBe("11710");
  });

  it("해운대구 → 26350", () => {
    expect(getLawdCd("부산", "해운대구")).toBe("26350");
  });

  // 경기 시 매칭
  it("수원시 → 41110 (경기 시 직접 매칭)", () => {
    expect(getLawdCd("경기", "수원시")).toBe("41110");
  });

  it("성남시 → 41130", () => {
    expect(getLawdCd("경기", "성남시")).toBe("41130");
  });

  // shortGu 부분 매칭
  it("수원 (접미사 없음) → shortGu 부분 매칭으로 41110", () => {
    expect(getLawdCd("경기", "수원")).toBe("41110");
  });

  // REGION_LAWD_PREFIX 폴백
  it("미등록 gu → REGION_LAWD_PREFIX + '000'", () => {
    expect(getLawdCd("강원", "춘천동")).toBe("42000");
  });

  it("서울 미등록 gu → 11 + 000", () => {
    expect(getLawdCd("서울", "미래구")).toBe("11000");
  });

  // null/미등록 region
  it("미등록 region → null", () => {
    expect(getLawdCd("미래도", "미래구")).toBeNull();
  });

  // ── 중복 키 해소 검증 (중첩 구조 전환 후) ──
  // 중구 — 6개 지역
  it("서울 중구 → 11140", () => {
    expect(getLawdCd("서울", "중구")).toBe("11140");
  });
  it("부산 중구 → 26110", () => {
    expect(getLawdCd("부산", "중구")).toBe("26110");
  });
  // 2026-07-01 인천 개편(세션546): 중구·동구 → 제물포구·영종구. 옛 이름은 표에 **남아 있지만**
  // `RETIRED_GU` 가 코드를 막는다 — 지우면 전 지역 폴백이 서울 11140 을 조용히 준다.
  it("인천 중구 → null (은퇴 — 서울 11140 이 새어 나오면 안 된다)", () => {
    expect(getLawdCd("인천", "중구")).toBeNull();
  });
  it("대구 중구 → 27110", () => {
    expect(getLawdCd("대구", "중구")).toBe("27110");
  });
  it("대전 중구 → 30140", () => {
    expect(getLawdCd("대전", "중구")).toBe("30140");
  });
  it("울산 중구 → 31110", () => {
    expect(getLawdCd("울산", "중구")).toBe("31110");
  });

  // 동구 — 5개 지역
  it("부산 동구 → 26170", () => {
    expect(getLawdCd("부산", "동구")).toBe("26170");
  });
  // 인천 동구는 옛 표 값 자체가 틀렸다(28120, 실제 28140) — 거래가 한 번도 안 들어왔다.
  // 이제는 은퇴라 null 이고, 표의 값은 바로잡아 뒀다(`_shared.test.mjs` 앵커).
  it("인천 동구 → null (은퇴 — 부산 26170 이 새어 나오면 안 된다)", () => {
    expect(getLawdCd("인천", "동구")).toBeNull();
  });
  it("대구 동구 → 27140", () => {
    expect(getLawdCd("대구", "동구")).toBe("27140");
  });
  it("대전 동구 → 30110", () => {
    expect(getLawdCd("대전", "동구")).toBe("30110");
  });
  it("울산 동구 → 31170", () => {
    expect(getLawdCd("울산", "동구")).toBe("31170");
  });

  // 서구 — 4개 지역
  it("부산 서구 → 26140", () => {
    expect(getLawdCd("부산", "서구")).toBe("26140");
  });
  it("인천 서구 → null (은퇴 — 부산 26140 이 새어 나오면 안 된다)", () => {
    expect(getLawdCd("인천", "서구")).toBeNull();
  });

  // 개편으로 생긴 4구 — 동명이구가 아니므로 폴백 없이 바로 맞아야 한다.
  it("인천 새 4구 → 28125 / 28155 / 28275 / 28290", () => {
    expect(getLawdCd("인천", "제물포구")).toBe("28125");
    expect(getLawdCd("인천", "영종구")).toBe("28155");
    expect(getLawdCd("인천", "서해구")).toBe("28275");
    expect(getLawdCd("인천", "검단구")).toBe("28290");
  });
  it("대전 서구 → 30170", () => {
    expect(getLawdCd("대전", "서구")).toBe("30170");
  });

  // 남구/북구 — 대표 검증
  it("부산 남구 → 26290", () => {
    expect(getLawdCd("부산", "남구")).toBe("26290");
  });
  // 2026-07-01 전남광주통합특별시 통합으로 29170 → 12300 (세션545)
  it("광주 북구 → 12300", () => {
    expect(getLawdCd("광주", "북구")).toBe("12300");
  });

  // 강서구 — 서울/부산 구분
  it("서울 강서구 → 11500", () => {
    expect(getLawdCd("서울", "강서구")).toBe("11500");
  });
  it("부산 강서구 → 26440", () => {
    expect(getLawdCd("부산", "강서구")).toBe("26440");
  });

  // null 가드
  it("gu가 null이면 prefix 폴백", () => {
    expect(getLawdCd("서울", null)).toBe("11000");
  });
  it("gu가 undefined이면 prefix 폴백", () => {
    expect(getLawdCd("서울", undefined)).toBe("11000");
  });
});

// ============================================================
// 상수 검증 (5케이스)
// ============================================================
describe("상수 무결성", () => {
  it("VALID_REGIONS는 17개 시도", () => {
    expect(VALID_REGIONS).toHaveLength(17);
    expect(VALID_REGIONS).toContain("서울");
    expect(VALID_REGIONS).toContain("제주");
  });

  it("AREA_CODE_REGION의 키는 문자열 숫자", () => {
    expect(AREA_CODE_REGION["100"]).toBe("서울");
    expect(AREA_CODE_REGION["410"]).toBe("경기");
  });

  it("REGION_LAWD_PREFIX는 17개 시도 매핑", () => {
    expect(Object.keys(REGION_LAWD_PREFIX)).toHaveLength(17);
    expect(REGION_LAWD_PREFIX["서울"]).toBe("11");
    expect(REGION_LAWD_PREFIX["경기"]).toBe("41");
  });

  it("GU_LAWD_MAP은 17개 region 중첩 구조", () => {
    expect(Object.keys(GU_LAWD_MAP)).toHaveLength(17);
    expect(GU_LAWD_MAP["서울"]).toBeDefined();
    expect(GU_LAWD_MAP["서울"]["강남구"]).toBe("11680");
    expect(GU_LAWD_MAP["경남"]).toBeDefined();
    expect(GU_LAWD_MAP["제주"]["서귀포시"]).toBe("50130");
  });

  it("GU_LAWD_MAP 각 region의 코드는 5자리 문자열", () => {
    for (const [region, guMap] of Object.entries(GU_LAWD_MAP)) {
      for (const [gu, code] of Object.entries(guMap)) {
        expect(code).toMatch(/^\d{5}$/);
      }
    }
  });
});

// ============================================================
// supabaseOnlyMode (3케이스)
// ============================================================
/**
 * `apartments_flat` 가짜 클라이언트 — `selectAll` 의 **커서 모드**만 제공한다.
 *
 * 커서 모드 경로: `queryFn(sb).order(key,{ascending:true}).limit(1000)` → (2페이지부터) `.gt(key, cursor)`.
 *
 * ⚠️ **`.range` 를 일부러 두지 않는다.** 호출이 무정렬 OFFSET 으로 되돌아가면 `range is not a function`
 * 으로 시끄럽게 깨진다 — 조용히 통과하면 그날 화면 JSON 에서 단지가 사라져도 아무도 모른다
 * (`unordered-pagination-loses-rows.md` 세션535 답습).
 * 세션698: `apartments` 표(들어온 날짜 `id,created_at`)는 따로 받는다 — `aptRows` · 호출 기록 `aptCalls`·`aptSelects`.
 * 세션719: 미분양 사실 굽기가 읽는 세 표는 `facts` 로 — 기본값은 「0행이면 굽지 않는다」에 걸리지 않을 만큼의 한 행씩.
 * @param {Array<Record<string, any>>} rows
 * @param {Array<Record<string, any>>} [aptRows]
 * 행 수(`count: "exact", head: true`)는 가진 행 그대로 — `counts` 로 표마다 덮어쓴다(읽은 것이 모자란 상황).
 * @param {{ applyhome_events?: any[], regions?: any[], unsold_history?: any[] }} [facts]
 * @param {Record<string, number | null>} [counts]
 */
function makeFlatClient(rows, aptRows = [], facts = {}, counts = {}) {
  /** @type {Record<string, any[]>} */
  const factRows = {
    applyhome_events: [{ id: 1, apartment_id: "zz", house_manage_no: "2024900001", raw_response: [] }],
    regions: [
      { id: 1, region: "서울", gu: "강동구", regional_unsold: 185, recorded_at: "2026-12-05" },
      { id: 2, region: "서울", gu: null, regional_unsold: 796, recorded_at: "2026-12-05" },
    ],
    unsold_history: [],
    ...facts,
  };
  const PAGE = 1000;
  /**
   * @param {Array<Record<string, any>>} src
   * @param {{ orders: any[], limits: any[], gts: any[] }} calls
   * @param {number | null} [total]
   */
  const makeSelect = (src, calls, total = src.length) => {
    /** @param {string | null} afterId */
    const page = (afterId) => {
      const start = afterId == null ? 0 : src.findIndex((r) => r.id === afterId) + 1;
      return { data: src.slice(start, start + PAGE), error: null };
    };
    return vi.fn((/** @type {string} */ _cols, /** @type {any} */ opts) => opts?.head ? {
      gte(/** @type {string} */ col, /** @type {any} */ from) {
        countGtes.push([col, from]);
        return this;
      },
      then: (/** @type {any} */ res, /** @type {any} */ rej) => Promise.resolve({ data: null, count: total, error: null }).then(res, rej),
    } : ({
      /** 가짜는 거르지 않는다 — 어느 칸을 어디부터 달라고 했는지만 적는다 */
      gte(/** @type {string} */ col, /** @type {any} */ from) {
        gtes.push([col, from]);
        return this;
      },
      order: (/** @type {string} */ key, /** @type {any} */ opts) => {
        calls.orders.push([key, opts]);
        return {
          limit: (/** @type {number} */ n) => {
            calls.limits.push(n);
            return {
              gt: (/** @type {string} */ k, /** @type {any} */ cursor) => {
                calls.gts.push([k, cursor]);
                return Promise.resolve(page(cursor));
              },
              // 첫 페이지는 `.gt` 없이 그대로 await 된다 (thenable)
              then: (/** @type {any} */ res, /** @type {any} */ rej) => Promise.resolve(page(null)).then(res, rej),
            };
          },
        };
      },
    }));
  };
  /** @type {any[]} */
  const gtes = [];
  /** @type {any[]} */
  const countGtes = [];
  const calls = { orders: [], limits: [], gts: [] };
  const aptCalls = { orders: [], limits: [], gts: [] };
  const selectMock = makeSelect(rows, calls);
  const aptSelects = makeSelect(aptRows, aptCalls);
  const factSelects = Object.fromEntries(
    Object.entries(factRows).map(([t, r]) => [t, makeSelect(r, { orders: [], limits: [], gts: [] }, t in counts ? counts[t] : r.length)]),
  );
  const fromMock = vi.fn((/** @type {string} */ table) => ({
    select: table === "apartments" ? aptSelects : (factSelects[table] ?? selectMock),
  }));
  return { client: { from: fromMock }, fromMock, selectMock, calls, aptSelects, aptCalls, gtes, countGtes };
}

describe("supabaseOnlyMode", () => {
  beforeEach(() => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    writeFileSpy.mockReset();
    mockCreateClient.mockReset();
    vi.restoreAllMocks();
    // vi.resetModules() 제거 — @vitest-environment node + 상단 top-level import 로 대체.
    // vi.doMock + vi.resetModules 패턴은 fs mock 을 무력화시키므로 사용 금지.
  });

  it("SUPABASE_URL/ANON_KEY 없으면 process.exit(1)", async () => {
    // env 없으면 supabaseOnlyMode 은 process.exit(1) 즉시 호출
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit called");
    });
    await expect(supabaseOnlyMode()).rejects.toThrow("exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);
    // fs.writeFileSync 는 exit 이전에 도달하지 않음 — 방어적 확인
    expect(writeFileSpy).not.toHaveBeenCalled();
  });

  it("apartments_flat SELECT 결과로 4 JSON 파일 출력 + 외부 fetch 0회", async () => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";

    // global fetch mock — 호출되면 fail
    const fetchSpy = vi.fn(() => Promise.reject(new Error("fetch must not be called")));
    vi.stubGlobal("fetch", fetchSpy);

    // supabase client mock — apartments_flat 1565 rows (>= MIN_COUNT, 회귀 가드도 통과)
    const mockRows = Array.from({ length: 1565 }, (_, i) => ({
      id: `ah-${i}`,
      name: `테스트단지${i}`,
      region: "서울",
      count: 100,
      psr: 1.0,
      pir: 5.0,
      dataReliability: 80,
      priceByArea: { 84: 50000 },
      rentByArea: null,
      jeonseByArea: null,
      priceByFloor: null,
    }));

    // selectAll 이 호출하는 queryFn(client).order().limit()[.gt()] 커서 경로가 데이터 반환 (세션543 W2 — .range 없음)
    const flat = makeFlatClient(mockRows);
    const fromMock = flat.fromMock;
    mockCreateClient.mockReturnValue(flat.client);

    await supabaseOnlyMode();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fromMock).toHaveBeenCalledWith("apartments_flat");

    // ★ 세션543 W2 — 고유키 커서로 훑는다(무정렬 OFFSET 이면 위 가짜 클라이언트가 TypeError 를 낸다).
    //   1,565행이므로 1,000 + 565 = 2페이지. 두 번째 페이지는 첫 페이지 마지막 id 를 커서로 쓴다.
    expect(flat.calls.orders).toEqual([["id", { ascending: true }], ["id", { ascending: true }]]);
    expect(flat.calls.limits).toEqual([1000, 1000]);
    expect(flat.calls.gts).toEqual([["id", "ah-999"]]);

    // 19 파일 write 호출 확인 (apartments/list/meta 3 + 상세 버킷 16, 세션 468 → PR2 로 prices 제외)
    // (실제 디스크 쓰기 0회 — vi.mock("fs") 스파이가 가로챔)
    expect(writeFileSpy).toHaveBeenCalledTimes(19);
    const callPaths = writeFileSpy.mock.calls.map(c => c[0]);
    expect(callPaths.some(p => String(p).endsWith("apartments.json"))).toBe(true);
    expect(callPaths.some(p => String(p).endsWith("apartments-list.json"))).toBe(true);
    // PR2(세션 495) — 구 prices 파일은 더 이상 생성하지 않는다(가격배열은 상세 버킷이 싣는다).
    expect(callPaths.some(p => String(p).endsWith("apartments-prices.json"))).toBe(false);
    expect(callPaths.some(p => String(p).endsWith("meta.json"))).toBe(true);
    // 상세 버킷 16개 — 0·15 존재 + 총 16개
    expect(callPaths.some(p => String(p).endsWith("apartments-detail-16-0.json"))).toBe(true);
    expect(callPaths.some(p => String(p).endsWith("apartments-detail-16-15.json"))).toBe(true);
    expect(callPaths.filter(p => /apartments-detail-16-\d+\.json$/.test(String(p)))).toHaveLength(16);

    // meta.json write 의 body 검증 (JSON.stringify 결과에서 count + supabaseOnly 추출)
    const metaCall = writeFileSpy.mock.calls.find(c => String(c[0]).endsWith("meta.json"));
    const meta = JSON.parse(metaCall[1]);
    expect(meta.count).toBe(1565);
    expect(meta.phases.supabaseOnly).toEqual({ ok: true, count: 1565 });
  });

  it("세션698 A1: apartments 표 created_at 을 id 로 붙여 apartments.json·목록 행에 createdAt(ISO) — 상세 버킷엔 없음 · 짝 없으면 null", async () => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("fetch must not be called"))));

    const mockRows = Array.from({ length: 1565 }, (_, i) => ({ id: `ah-${i}`, name: `테스트단지${i}`, region: "서울", memberIds: [`ah-${i}`] }));
    // A12 묶음: 대표 ah-2(11/05) 의 구성원 zz-old 가 2026-06 → 묶음 생성일 = 2026-06(옛 단지) ·
    //   ah-3 의 구성원 zz-missing 은 apartments 에 행 없음 → 자기 날짜 · ah-4 는 memberIds 칸 없음 → 자기 날짜
    mockRows[2].memberIds = ["ah-2", "zz-old"];
    mockRows[3].memberIds = ["ah-3", "zz-missing"];
    // 적대 🟡: 구성원 날짜가 대표보다 늦으면 대표 날짜 그대로(대표 2026-06-01 · 구성원 zz-late 2026-11-05)
    mockRows[5].memberIds = ["ah-5", "zz-late"];
    delete (/** @type {any} */ (mockRows[4])).memberIds;
    // PostgREST 가 주는 꼴(마이크로초·+00:00) · ah-1564 는 apartments 에 행이 없다 · 목록에 없는 행 섞임
    const aptRows = [
      { id: "ah-0", created_at: "2026-11-05T03:12:34.123456+00:00" },
      ...Array.from({ length: 1563 }, (_, i) => ({ id: `ah-${i + 1}`, created_at: "2026-01-01T00:00:00+00:00" })),
      { id: "zz-extra", created_at: "2026-11-01T00:00:00+00:00" },
      { id: "zz-old", created_at: "2026-06-10T00:00:00+00:00" },
      { id: "zz-late", created_at: "2026-11-05T00:00:00+00:00" },
    ];
    aptRows[5] = { id: "ah-5", created_at: "2026-06-01T00:00:00+00:00" };
    aptRows[2] = { id: "ah-2", created_at: "2026-11-05T00:00:00+00:00" };
    aptRows[3] = { id: "ah-3", created_at: "2026-11-04T00:00:00+00:00" };
    const flat = makeFlatClient(mockRows, aptRows);
    mockCreateClient.mockReturnValue(flat.client);

    await supabaseOnlyMode();

    expect(flat.fromMock).toHaveBeenCalledWith("apartments");
    expect(flat.aptSelects).toHaveBeenCalledWith("id,created_at");
    // 고유키 커서(id) — 1,567행이라 2페이지 × 읽기 둘(들어온 날짜 · 청약홈 공고일)
    expect(flat.aptCalls.orders).toEqual(Array(4).fill(["id", { ascending: true }]));

    /** @param {string} suffix */
    const bodyOf = (suffix) => JSON.parse(writeFileSpy.mock.calls.find((c) => String(c[0]).endsWith(suffix))?.[1] ?? "null");
    for (const file of ["apartments.json", "apartments-list.json"]) {
      const data = bodyOf(file).data;
      expect(data.find((/** @type {any} */ r) => r.id === "ah-0").createdAt).toBe("2026-11-05T03:12:34.123Z");
      expect(data.find((/** @type {any} */ r) => r.id === "ah-1").createdAt).toBe("2026-01-01T00:00:00.000Z");
      expect(data.find((/** @type {any} */ r) => r.id === "ah-1564").createdAt).toBeNull();
      expect(data.some((/** @type {any} */ r) => r.id === "zz-extra")).toBe(false);
      // A12 — 묶음 구성원 중 가장 이른 날짜(대표 11/05 · 구성원 2026-06 → 2026-06)
      expect(data.find((/** @type {any} */ r) => r.id === "ah-2").createdAt).toBe("2026-06-10T00:00:00.000Z");
      expect(data.find((/** @type {any} */ r) => r.id === "ah-3").createdAt).toBe("2026-11-04T00:00:00.000Z");
      expect(data.find((/** @type {any} */ r) => r.id === "ah-4").createdAt).toBe("2026-01-01T00:00:00.000Z");
      expect(data.find((/** @type {any} */ r) => r.id === "ah-5").createdAt).toBe("2026-06-01T00:00:00.000Z");
    }
    const bucketCalls = writeFileSpy.mock.calls.filter((c) => /apartments-detail-16-\d+\.json$/.test(String(c[0])));
    expect(bucketCalls).toHaveLength(16);
    for (const c of bucketCalls) {
      for (const r of JSON.parse(c[1]).data) expect("createdAt" in r).toBe(false);
    }
  });

  // 세션719 — 추정은 지우고 근거·구 합계를 붙여 굽는다. 기준월은 추정이 남아 있을 때 이력 점과 맞대어 확인한다.
  it("세션719: 추정한 미분양은 비우고 구 공식 합계·기준월을 싣고, 청약홈 수는 그대로 둔다", async () => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";
    const mockRows = Array.from({ length: 1565 }, (_, i) => ({
      id: `ah-${i}`, name: `단지${i}`, region: "서울", gu: "강동구", unsold: 7, unsoldRate: 1.4, unsoldSource: "kosis",
    }));
    mockRows[1] = { ...mockRows[1], unsold: 72, unsoldRate: 5, unsoldSource: "applyhome" };
    const flat = makeFlatClient(mockRows, [], {
      unsold_history: mockRows.map((r) => ({ id: r.id, apartment_id: r.id, base_month: "202610", unsold_count: 7 })),
    });
    mockCreateClient.mockReturnValue(flat.client);

    await supabaseOnlyMode();

    const call = writeFileSpy.mock.calls.find((c) => String(c[0]).endsWith("apartments-list.json"));
    const list = JSON.parse(call[1]).data;
    expect(list[0]).toMatchObject({
      unsold: null, unsoldRate: null, unsoldSource: null, unsoldRecord: null,
      guUnsold: 185, guUnsoldPlace: "강동구", guUnsoldMonth: "202610", sidoUnsold: 796,
    });
    expect(list[1]).toMatchObject({ unsold: 72, unsoldRate: 5, unsoldSource: "applyhome", unsoldRecord: "fact" });
    expect(flat.gtes).toEqual([["base_month", expect.stringMatching(/^20\d{4}$/)], ["base_month", expect.stringMatching(/^20\d{4}$/)]]);
    expect(flat.countGtes).toEqual([flat.gtes[0]]); // 행 수도 같은 조건으로 센다
  });

  it.each([
    ["읽었으면 공고일을 싣고", null, "2026-09-22"],
    ["못 읽었으면 경고 한 줄 뒤 null 로", "error", null],
    ["이 읽기만 덜 왔으면 경고 한 줄 뒤 null 로", "partial", null],
  ])("청약홈 공고일을 %s 굽는다 — 목록에 남아 카드·상세까지 간다", async (_name, fail, expected) => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";
    const mockRows = Array.from({ length: 1565 }, (_, i) => ({
      id: `ah-${i}`, name: `단지${i}`, region: "서울", complexKey: `K${i}`, unsold: 187, unsoldSource: "applyhome",
    }));
    const aptRows = mockRows.map((r) => ({
      id: r.id, created_at: "2026-01-01T00:00:00+00:00", complex_key: r.complexKey,
      unsold_source: "applyhome", unsold: 187, unsold_as_of: "2026-09-22",
    }));
    const flat = makeFlatClient(mockRows, aptRows);
    if (fail) {
      const read = /** @type {any} */ (flat.aptSelects.getMockImplementation());
      flat.aptSelects.mockImplementation((cols, opts) => {
        if (!cols.includes("unsold_as_of")) return read(cols, opts);
        if (fail === "error") throw new Error("permission denied");
        // 앞 10행만 오고 끝 — 앞 읽기(created_at)는 1,565행을 다 받았다
        return { order: () => ({ limit: async () => ({ data: aptRows.slice(0, 10), error: null }) }) };
      });
    }
    mockCreateClient.mockReturnValue(flat.client);
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});

    await supabaseOnlyMode();

    const call = writeFileSpy.mock.calls.find((c) => String(c[0]).endsWith("apartments-list.json"));
    const list = JSON.parse(call[1]).data;
    expect(list).toHaveLength(1565);
    expect(list[0].unsold).toBe(187);
    expect(new Set(list.map((/** @type {any} */ r) => r.unsoldNoticeAsOf))).toEqual(new Set([expected]));
    expect(warns.mock.calls.flat().filter((m) => String(m).includes("공고일을 못 읽음"))).toHaveLength(fail ? 1 : 0);
  });

  it.each(["applyhome_events", "regions"])("세션719: %s 가 0행이면 아무 파일도 쓰지 않고 exit 1", async (table) => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";
    const mockRows = Array.from({ length: 1565 }, (_, i) => ({ id: `ah-${i}`, name: `단지${i}`, region: "서울" }));
    mockCreateClient.mockReturnValue(makeFlatClient(mockRows, [], { [table]: [] }).client);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit called");
    });
    await expect(supabaseOnlyMode()).rejects.toThrow("exit called");
    // 장수 가드(저장본보다 적음)의 exit(1) 이 먼저 찍힌다 — 마지막 호출이 이 멈춤이다
    expect(exitSpy).toHaveBeenLastCalledWith(1);
    expect(writeFileSpy).not.toHaveBeenCalled();
  });

  it.each(["applyhome_events", "regions", "unsold_history"])(
    "세션719: %s 를 일부만 읽었으면 표 이름과 두 수를 적고 exit 1 — 파일은 안 쓴다",
    async (table) => {
      process.env.SUPABASE_URL = "https://test.supabase.co";
      process.env.SUPABASE_ANON_KEY = "test-anon";
      const mockRows = Array.from({ length: 1565 }, (_, i) => ({ id: `ah-${i}`, name: `단지${i}`, region: "서울" }));
      const facts = { [table]: Array.from({ length: 3 }, (_, i) => ({ id: i + 1, region: "서울", gu: null, regional_unsold: 7, recorded_at: "2026-12-05", base_month: "202610" })) };
      mockCreateClient.mockReturnValue(makeFlatClient(mockRows, [], facts, { [table]: 4 }).client);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const logs = vi.spyOn(console, "log").mockImplementation(() => {});
      const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit called");
      });
      await expect(supabaseOnlyMode()).rejects.toThrow("exit called");
      expect(exitSpy).toHaveBeenLastCalledWith(1);
      expect([...errors.mock.calls, ...logs.mock.calls].flat().join("\n")).toContain(`${table} 3/4행`);
      expect(writeFileSpy).not.toHaveBeenCalled();
    },
  );

  it("세션719: 읽는 사이 행이 늘어 센 수보다 많이 읽었으면 그대로 굽는다", async () => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";
    const mockRows = Array.from({ length: 1565 }, (_, i) => ({ id: `ah-${i}`, name: `단지${i}`, region: "서울" }));
    mockCreateClient.mockReturnValue(makeFlatClient(mockRows, [], {}, { regions: 1 }).client);
    await supabaseOnlyMode();
    expect(writeFileSpy).toHaveBeenCalled();
  });

  it("세션719: 행 수를 못 세면 굽지 않는다", async () => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";
    const mockRows = Array.from({ length: 1565 }, (_, i) => ({ id: `ah-${i}`, name: `단지${i}`, region: "서울" }));
    mockCreateClient.mockReturnValue(makeFlatClient(mockRows, [], {}, { regions: null }).client);
    await expect(supabaseOnlyMode()).rejects.toThrow("regions 행 수 조회 실패");
    expect(writeFileSpy).not.toHaveBeenCalled();
  });

  it("count < 1000 이면 회귀 가드 fail (process.exit(1))", async () => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";

    const mockRows = Array.from({ length: 500 }, (_, i) => ({ id: `ah-${i}` }));
    mockCreateClient.mockReturnValue(makeFlatClient(mockRows).client);

    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit called");
    });

    await expect(supabaseOnlyMode()).rejects.toThrow("exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);
    // fs.writeFileSync 는 exit 이전에 도달하지 않음 — 방어적 확인
    expect(writeFileSpy).not.toHaveBeenCalled();
  });

  it("동적 임계값: 12% 초과 감소 시 회귀 가드 발동 (세션 311)", async () => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";

    // 시나리오: 이전 1424 → 신규 1224 (diff -200, 임계값 max(150, ceil(1224*0.12))=150 초과)
    const mockRows = Array.from({ length: 1224 }, (_, i) => ({ id: `ah-${i}` }));
    mockCreateClient.mockReturnValue(makeFlatClient(mockRows).client);

    // 실측 public/data/apartments.json (count=1424, git tracked) 가 existsSync=true 박힘 →
    // JSON.parse(real fs readFileSync) 박힘 → prevCount=1424, diff=-200 → 임계값 -150 초과 → exit(1)
    // process.exit 가 throw 박힘이라 catch 블록 박힘 → call.length 직접 검증 (rejects.toThrow 불가)
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit called");
    });

    await supabaseOnlyMode();
    expect(exitSpy).toHaveBeenCalledWith(1);
    // writeOutputs 도달 0 (catch 후 후속 흐름 진행 박힘이지만 mockRows 만 박힘 검증)
  });

  it("동적 임계값: 12% 이내 감소 시 통과 (세션 311)", async () => {
    process.env.SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_ANON_KEY = "test-anon";

    // 시나리오: 이전 1424 → 신규 1340 (-84, 5.9% < 12% → 통과)
    const mockRows = Array.from({ length: 1340 }, (_, i) => ({
      id: `ah-${i}`,
      priceByArea: null,
      rentByArea: null,
      jeonseByArea: null,
      priceByFloor: null,
    }));
    mockCreateClient.mockReturnValue(makeFlatClient(mockRows).client);

    // 19 JSON write 박힘 (3 + 상세 버킷 16, 회귀 가드 통과 → writeOutputs 도달, 세션 468 → PR2 로 prices 제외)
    await supabaseOnlyMode();
    expect(writeFileSpy).toHaveBeenCalledTimes(19);
  });
});

// ── region 폴백 검증 배선 (세션545 적대검증) ──────────────────
//
// 옛 코드는 `else if (areaName) region = areaName;` 로 청약홈 원문을 **검증 없이** 넣었다.
// REGION_MAP 에 없는 이름(통합 시도 등)이 오면 쓰레기 문자열이 region 이 되고 그 행은
// 17지역 필터 어디에도 안 잡힌다.
describe("mapItem region 폴백 — 표준값만 (세션545)", () => {
  it("검증 없는 원문 대입이 남아 있지 않다", () => {
    const src = readFileSync(new URL("./collect-data.mjs", import.meta.url), "utf8");
    // ⚠️ 줄머리 고정 — 바로 위 주석에 옛 코드 문장이 그대로 적혀 있어 앵커 없이는 주석에 걸린다.
    expect(src).not.toMatch(/^\s*else if \(areaName\) region = areaName;/m);
    expect(src).toMatch(/else if \(areaName && VALID_REGIONS\.includes\(areaName\)\) region = areaName;/);
  });
});
