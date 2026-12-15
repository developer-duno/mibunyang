// @ts-check
/**
 * naver-presale.mjs 테스트 — 분양정보 수집기 핵심 함수 검증
 *
 * 검증 대상:
 * - parsePresalePrice: 원→만원 변환, null/빈값 안전성
 * - sanitizeImageUrl: URL 화이트리스트 검증
 * - parsePresaleAddress: 주소→region/gu/dong 분리
 * - toPresaleRow: API 응답→DB 행 변환
 * - matchPresaleToApt: 4단계 매칭 로직
 */
import { describe, it, expect, afterEach } from "vitest";
import { vi } from "vitest";

// tryPythonJwt 시험이 진짜 python3·네이버 호출로 매달리는 것을 막는다(세션581 기록, 세션582
// 처방) — execFileSync 만 갈아끼우고 나머지 child_process 내보내기는 원본 그대로 유지.
vi.mock("child_process", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return { ...orig, execFileSync: vi.fn() };
});

import { execFileSync } from "child_process";
import {
  parsePresalePrice,
  sanitizeImageUrl,
  parsePresaleAddress,
  toPresaleRow,
  matchPresaleToApt,
  tryPythonJwt,
  extractPresaleFields,
  buildNewApartment,
  toPresalePriceRow,
  pickScaleArea,
  dedupUpdateRows,
  parsePresaleCompletion,
  isCompletionYm,
  buildCortarQueries,
  describeComplexFailure,
  formatFailedComplexList,
  sameDistrict,
} from "./naver-presale.mjs";
import { readFileSync } from "node:fs";

/**
 * 소스 grep 가드용 주석 제거.
 *
 * ⚠️ **줄머리 고정이 핵심이다.** 옛 판본은 `/\*[\s\S]*?\*\//g` 로 아무 데서나 블록 주석을
 * 찾았는데, 이 수집기의 `HEADERS` 에는 `"Accept": "application/json, text/plain, *\/*"` 가 있어
 * 그 안의 `/*` 가 가짜 주석 시작으로 읽혔다. 그 뒤 첫 `*\/`(다음 JSDoc 닫기)까지 **1,857자·
 * 34줄이 통째로 지워져** CLI 인자 선언부 전체가 검사 대상에서 사라져 있었다(세션531 발견).
 * 그 구간을 겨누는 가드는 무엇을 넣어도 통과한다 — 껍데기 가드가 되는 자리다.
 *
 * JSDoc·블록 주석은 언제나 줄머리(들여쓰기 허용)에서 시작하고, 문자열 안 `*\/*` 는 그렇지 않다.
 * @param {string} code
 */
function stripComments(code) {
  return code.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, " ").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

// ── 테스트 팩토리 ─────────────────────────────────────────────

/**
 * 네이버 complex API 응답 팩토리
 * @param {Record<string, any>} [overrides]
 */
function createComplexResponse(overrides = {}) {
  return /** @type {any} */ ({
    build_dtl_cd: 6025041,
    supp_cd: 9033181,
    build_nm: "테스트아파트",
    bubdong_code: "1144012000",
    address: "서울시 마포구 서교동 372-8",
    min_price: 461000000,
    max_price: 499000000,
    supp_bclass: "G",
    bclass_nm: "아파트",
    supp_proc_step_nm: "분양중",
    supp_sclass: "민간분양",
    house_supp_cnt: 200,
    total_house_cnt: 300,
    recruit_date: "2026-03-01",
    pyper_price: 64847283,
    preview_image: "//naver-file.ebunyang.co.kr/img/test.jpg",
    xpos: "126.9124477",
    ypos: "37.5482353",
    schdl_info: { schdl_cd: "101" },
    ...overrides,
  });
}

/**
 * 리스트 API 응답 항목 팩토리
 * @param {Record<string, any>} [overrides]
 */
function createListItem(overrides = {}) {
  return /** @type {any} */ ({
    preSaleComplexNumber: 6025041,
    announcementPreSaleSequence: 9033181,
    preSaleComplexName: "테스트아파트",
    preSaleStageCode: "C12",
    scheduleName: "입주자모집공고",
    dateInfo: "2026-03-01",
    ...overrides,
  });
}

/**
 * 기존 아파트 레코드 팩토리
 * @param {Record<string, any>} [overrides]
 */
function createApartment(overrides = {}) {
  return /** @type {any} */ ({
    id: "ah-100",
    name: "테스트아파트",
    region: "서울",
    gu: "마포구",
    dong: "서교동",
    lat: 37.548,
    lng: 126.912,
    bjd_code: "1144012000",
    naver_presale_no: null,
    units: 300,
    builder: "현대건설",
    max_floor: 25,
    completion: "202611",
    ...overrides,
  });
}

// ── parsePresalePrice ─────────────────────────────────────────

describe("parsePresalePrice", () => {
  // 정상: 원→만원 변환 (461000000원 → 46100만원)
  it("원 단위를 만원으로 정확히 변환한다", () => {
    expect(parsePresalePrice(461000000)).toBe(46100);
  });

  // 정상: 0원은 0만원
  it("0원은 0을 반환한다", () => {
    expect(parsePresalePrice(0)).toBe(0);
  });

  // null 입력
  it("null 입력 시 null을 반환한다", () => {
    expect(parsePresalePrice(null)).toBeNull();
  });

  // undefined 입력
  it("undefined 입력 시 null을 반환한다", () => {
    expect(parsePresalePrice(undefined)).toBeNull();
  });

  // 문자열 숫자도 처리
  it("문자열 숫자를 정수로 변환한다", () => {
    expect(parsePresalePrice("500000000")).toBe(50000);
  });

  // 잘못된 형식
  it("숫자가 아닌 문자열은 null을 반환한다", () => {
    expect(parsePresalePrice("abc")).toBeNull();
  });
});

// ── toPresalePriceRow ─────────────────────────────────────────

describe("toPresalePriceRow", () => {
  // 정상: min_price → 만원 변환, house_type="presale_min"
  it("정상 분양가를 prices 행으로 변환한다", () => {
    const row = toPresalePriceRow({ min_price: 461000000 }, "apt-1");
    expect(row).toMatchObject({
      apartment_id: "apt-1",
      price: 46100,
      house_type: "presale_min",
      area: null,
    });
  });

  // 핵심 버그 케이스: min_price=0 → null 반환
  it("min_price=0이면 null을 반환한다 (오염 방지)", () => {
    expect(toPresalePriceRow({ min_price: 0 }, "apt-1")).toBeNull();
  });

  // min_price=null → null 반환
  it("min_price=null이면 null을 반환한다", () => {
    expect(toPresalePriceRow({ min_price: null }, "apt-1")).toBeNull();
  });

  // apartmentId 빈값 → null 반환
  it("apartmentId가 빈 문자열이면 null을 반환한다", () => {
    expect(toPresalePriceRow({ min_price: 500000000 }, "")).toBeNull();
  });
});

// ── sanitizeImageUrl ──────────────────────────────────────────

describe("sanitizeImageUrl", () => {
  // 정상: // 프로토콜 없는 naver 이미지 URL
  it("프로토콜 없는 naver 이미지 URL에 https: 추가한다", () => {
    const url = "//naver-file.ebunyang.co.kr/img/test.jpg";
    expect(sanitizeImageUrl(url)).toBe("https://naver-file.ebunyang.co.kr/img/test.jpg");
  });

  // 정상: pstatic.net 도메인
  it("pstatic.net 서브도메인을 허용한다", () => {
    const url = "https://landthumb-phinf.pstatic.net/img.jpg";
    expect(sanitizeImageUrl(url)).toBe(url);
  });

  // 위험: 허용되지 않은 도메인
  it("허용 외 도메인은 null을 반환한다", () => {
    expect(sanitizeImageUrl("https://evil.com/malware.js")).toBeNull();
  });

  // null/빈값
  it("null 입력 시 null을 반환한다", () => {
    expect(sanitizeImageUrl(null)).toBeNull();
  });

  it("빈 문자열은 null을 반환한다", () => {
    expect(sanitizeImageUrl("")).toBeNull();
  });
});

// ── parsePresaleAddress ───────────────────────────────────────

describe("parsePresaleAddress", () => {
  // 정상: "서울시 마포구 서교동 372-8" 파싱
  it("서울시 마포구 서교동을 정확히 분리한다", () => {
    const result = parsePresaleAddress("서울시 마포구 서교동 372-8");
    expect(result?.region).toBe("서울");
    expect(result?.gu).toBe("마포구");
    expect(result?.dong).toBe("서교동");
  });

  // 정상: 도 단위 주소
  it("경기도 성남시 분당구를 파싱한다", () => {
    const result = parsePresaleAddress("경기도 성남시 분당구 야탑동");
    expect(result?.region).toBe("경기");
    expect(result?.gu).toBe("분당구");
  });

  // null 입력
  it("null 입력 시 모두 null을 반환한다", () => {
    const result = parsePresaleAddress(null);
    expect(result?.region).toBeNull();
    expect(result?.gu).toBeNull();
    expect(result?.dong).toBeNull();
  });

  // 빈 문자열
  it("빈 문자열은 모두 null을 반환한다", () => {
    const result = parsePresaleAddress("");
    expect(result?.region).toBeNull();
  });
});

// ── toPresaleRow ──────────────────────────────────────────────

describe("toPresaleRow", () => {
  // 정상: 전체 필드 변환
  it("complex+detail+list 데이터를 DB 행으로 변환한다", () => {
    const complex = createComplexResponse();
    const detail = { dong_cnt: 3, parking_cnt: 150, inquiry_tel: "1661-4919", features: "역세권" };
    const list = createListItem();

    const row = toPresaleRow(complex, detail, list);

    expect(row.presale_min_price).toBe(46100);
    expect(row.presale_max_price).toBe(49900);
    expect(row.presale_pp).toBe(6485);
    expect(row.presale_type).toBe("민간분양");
    expect(row.presale_stage).toBe("분양중");
    expect(row.presale_stage_code).toBe("C12");
    expect(row.presale_buildings).toBe(3);
    expect(row.presale_parking).toBe(150);
    expect(row.presale_inquiry).toBe("1661-4919");
    expect(row.presale_features).toBe("역세권");
    expect(row.presale_housing_type).toBe("아파트");
    expect(row.naver_presale_no).toBe("6025041");
    expect(row.naver_presale_seq).toBe("9033181");
    expect(row._enrich.lat).toBeCloseTo(37.548, 2);
    expect(row._enrich.units).toBe(300);
  });

  // detail이 null인 경우 — complex 데이터만으로 부분 변환
  it("detail null 시 complex 데이터만으로 변환한다", () => {
    const complex = createComplexResponse();
    const row = toPresaleRow(complex, null, createListItem());

    expect(row.presale_min_price).toBe(46100);
    expect(row.presale_buildings).toBeNull();
    expect(row.presale_inquiry).toBeNull();
    expect(row.presale_housing_type).toBe("아파트");
  });
});

// ── tryPythonJwt ─────────────────────────────────────────────

describe("tryPythonJwt", () => {
  // ⚠️ execFileSync 는 위 vi.mock 으로 가짜다 — 실제 python3·네이버 호출 0(세션582).
  const mockExecFileSync = /** @type {import('vitest').Mock} */ (execFileSync);

  afterEach(() => {
    mockExecFileSync.mockReset();
  });

  it("stdout이 eyJ로 시작하면 trim된 토큰을 반환한다", () => {
    mockExecFileSync.mockReturnValue("eyJabc.def\n");
    expect(tryPythonJwt()).toBe("eyJabc.def");
    expect(mockExecFileSync).toHaveBeenCalledTimes(1);
    // 첫 인자가 "python3" 인지 — 현재 동작 고정(세션582 지시서 항목 1)
    expect(mockExecFileSync.mock.calls[0][0]).toBe("python3");
  });

  it("stdout이 eyJ로 시작하지 않으면 null을 반환한다", () => {
    mockExecFileSync.mockReturnValue("oops");
    expect(tryPythonJwt()).toBeNull();
  });

  it("ENOENT 에러(Python 미설치) 시 null을 반환하고 예외를 던지지 않는다", () => {
    mockExecFileSync.mockImplementation(() => {
      const err = /** @type {NodeJS.ErrnoException} */ (new Error("not found"));
      err.code = "ENOENT";
      throw err;
    });
    expect(() => tryPythonJwt()).not.toThrow();
    expect(tryPythonJwt()).toBeNull();
  });

  it("기타 에러(예: ETIMEDOUT) 시 null을 반환하고 예외를 던지지 않는다", () => {
    mockExecFileSync.mockImplementation(() => {
      const err = /** @type {NodeJS.ErrnoException} */ (new Error("timed out"));
      err.code = "ETIMEDOUT";
      throw err;
    });
    expect(() => tryPythonJwt()).not.toThrow();
    expect(tryPythonJwt()).toBeNull();
  });
});

// ── matchPresaleToApt ─────────────────────────────────────────

describe("matchPresaleToApt", () => {
  // 1순위: naver_presale_no 완전 일치
  it("naver_presale_no가 일치하면 매칭한다", () => {
    const row = toPresaleRow(createComplexResponse(), null, createListItem());
    row._name = "테스트아파트";
    const apts = [createApartment({ naver_presale_no: "6025041" })];

    const result = matchPresaleToApt(row, apts);
    expect(result).not.toBeNull();
    expect(result?.apartment.id).toBe("ah-100");
    expect(result?.confidence).toBe(1.0);
  });

  // 2순위: bjd_code + 이름 유사도
  it("bjd_code 일치 + 이름 유사도 >= 0.5이면 매칭한다", () => {
    const row = toPresaleRow(createComplexResponse(), null, createListItem());
    row._name = "테스트아파트";
    // 세션581: "테스트아파트 1단지"(정리 유사도 0.80·짧은 쪽 6자)는 이름 게이트가 막는다 → 괄호 표기로
    const apts = [createApartment({ bjd_code: "1144012000", name: "테스트아파트(1단지)" })];

    const result = matchPresaleToApt(row, apts);
    expect(result).not.toBeNull();
  });

  // 매칭 실패: 이름이 완전히 다름
  it("이름 유사도가 낮으면 매칭 실패한다", () => {
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "가나다라마바사" }),
      null,
      createListItem()
    );
    row._name = "가나다라마바사";
    const apts = [createApartment({
      bjd_code: "9999999999",
      name: "완전다른아파트",
      lat: 35.0,
      lng: 129.0,
      naver_presale_no: null,
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).toBeNull();
  });

  // 3순위: 좌표 근접 + 이름 유사도
  it("좌표 500m 이내 + 이름 유사도 >= 0.4이면 매칭한다", () => {
    const row = toPresaleRow(createComplexResponse(), null, createListItem());
    row._name = "테스트아파트";
    // bjd_code 다르지만 좌표 근접
    const apts = [createApartment({
      bjd_code: "9999999999",
      lat: 37.5485,
      lng: 126.9125,
      naver_presale_no: null,
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).not.toBeNull();
  });

  // 4순위: 동일 region + 이름 유사도 >= 0.7
  it("동일 region + 이름 유사도 >= 0.7이면 4순위로 매칭한다", () => {
    const row = toPresaleRow(createComplexResponse(), null, createListItem());
    row._name = "테스트아파트";
    const apts = [createApartment({
      bjd_code: "9999999999",
      region: "서울",
      name: "테스트아파트(2단지)", // 세션581: 이름 게이트 통과 꼴(원 유사도 0.71 ≥ 0.7)
      lat: 35.0,
      lng: 129.0,
      naver_presale_no: null,
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).not.toBeNull();
    expect(result?.tier).toBe(4);
  });
});

// ── matchPresaleToApt 경계값 ────────────────────────────────

describe("matchPresaleToApt 경계값", () => {
  // Tier 2 임계값 정확히 0.5: "가나다라" vs "가나다라(가상의부속명)" → LCS=4, sim=8/16=0.5
  // 세션581: 옛 "가나마바"(0.5)는 이름 게이트(정리 유사도 0.85)가 막는다 — 괄호 부속은 정리하면 같은 이름이라 통과
  it("Tier 2 유사도 정확히 0.5이면 매칭 성공한다", () => {
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "가나다라", bubdong_code: "1111010100" }),
      null, createListItem()
    );
    row._name = "가나다라";
    row._enrich = /** @type {any} */ ({ lat: 37.5, lng: 126.9, bjd_code: "1111010100", address: "부산광역시 해운대구 우동 1" });
    const apts = [createApartment({
      bjd_code: "1111010100", name: "가나다라(가상의부속명)",
      naver_presale_no: null, lat: 35.0, lng: 129.0, region: "부산", gu: "해운대구",
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).not.toBeNull();
    expect(result?.tier).toBe(2);
    expect(result?.confidence).toBe(0.5);
  });

  // Tier 2 임계값 미달: "가나다라" vs "가나마바사" → LCS=2, sim=4/9=0.444
  it("Tier 2 유사도 0.5 미만이면 매칭 실패한다", () => {
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "가나다라", bubdong_code: "1111010100" }),
      null, createListItem()
    );
    row._name = "가나다라";
    row._enrich = /** @type {any} */ ({ lat: 35.0, lng: 129.0, bjd_code: "1111010100", address: "제주특별자치도 제주시 연동 1" });
    const apts = [createApartment({
      bjd_code: "1111010100", name: "가나마바사",
      naver_presale_no: null, lat: 33.0, lng: 127.0, region: "제주", gu: "제주시",
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).toBeNull();
  });

  // Tier 3 임계값 정확히 0.4 + 거리 500m 이내
  // "가나다라마" vs "가나다라마(가상의부속명칭이길게붙은예)" → LCS=5, sim=10/25=0.4
  // (세션581: 옛 "가나바사아"(0.4)는 이름 게이트가 막는다 — 괄호 부속은 정리하면 같은 이름이라 통과)
  // 위도 차이 = 450/111000 ≈ 0.00405 → 거리 ≈ 450m (500m 이내)
  it("Tier 3 유사도 0.4 + 거리 500m 이내이면 매칭 성공한다", () => {
    const baseLat = 37.5;
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "가나다라마", bubdong_code: "9999999999" }),
      null, createListItem()
    );
    row._name = "가나다라마";
    row._enrich = /** @type {any} */ ({ lat: baseLat, lng: 126.9, bjd_code: "9999999999", address: "제주특별자치도 제주시 연동 1" });
    const apts = [createApartment({
      bjd_code: "8888888888", name: "가나다라마(가상의부속명칭이길게붙은예)",
      naver_presale_no: null, lat: baseLat + 450 / 111000, lng: 126.9, region: "제주", gu: "제주시",
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).not.toBeNull();
    expect(result?.tier).toBe(3);
    expect(result?.confidence).toBe(0.4);
  });

  // Tier 3 거리 초과 (600m) → 매칭 실패
  it("Tier 3 거리 600m이면 매칭 실패한다", () => {
    const baseLat = 37.5;
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "가나다라마", bubdong_code: "9999999999" }),
      null, createListItem()
    );
    row._name = "가나다라마";
    row._enrich = /** @type {any} */ ({ lat: baseLat, lng: 126.9, bjd_code: "9999999999", address: "제주특별자치도 제주시 연동 1" });
    const apts = [createApartment({
      bjd_code: "8888888888", name: "가나바사아",
      naver_presale_no: null, lat: baseLat + 600 / 111000, lng: 126.9, region: "제주", gu: "제주시",
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).toBeNull();
  });

  // Tier 4 임계값 정확히 0.7: "가나다라마바사" vs "가나다라마바사(아자차카)" → LCS=7, sim=14/20=0.7
  // (세션581: 옛 "가나다라마바사아자차"↔"…카타파"(0.7)는 이름 게이트가 막는다 — 괄호 부속은 정리하면 같은 이름이라 통과)
  it("Tier 4 유사도 정확히 0.7이면 매칭 성공한다", () => {
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "가나다라마바사", address: "서울시 강남구 역삼동 1" }),
      null, createListItem()
    );
    row._name = "가나다라마바사";
    row._enrich = /** @type {any} */ ({ lat: 35.0, lng: 129.0, bjd_code: "9999999999", address: "서울시 강남구 역삼동 1" });
    const apts = [createApartment({
      bjd_code: "8888888888", name: "가나다라마바사(아자차카)",
      naver_presale_no: null, lat: 33.0, lng: 127.0, region: "서울", gu: "강남구",
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).not.toBeNull();
    expect(result?.tier).toBe(4);
    expect(result?.confidence).toBe(0.7);
  });

  // Tier 4 임계값 미달: "ABCDEFGHIJ" vs "ABCDEFXYZW" → LCS=6, sim=12/20=0.6
  it("Tier 4 유사도 0.6이면 매칭 실패한다", () => {
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "ABCDEFGHIJ", address: "서울시 강남구 역삼동 1" }),
      null, createListItem()
    );
    row._name = "ABCDEFGHIJ";
    row._enrich = /** @type {any} */ ({ lat: 35.0, lng: 129.0, bjd_code: "9999999999", address: "서울시 강남구 역삼동 1" });
    const apts = [createApartment({
      bjd_code: "8888888888", name: "ABCDEFXYZW",
      naver_presale_no: null, lat: 33.0, lng: 127.0, region: "서울", gu: "강남구",
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).toBeNull();
  });

  // Tier 1 우선순위: presaleNo 일치 apt vs bjd+완전동일 이름 apt → Tier 1 선택
  it("Tier 1이 존재하면 Tier 2~4보다 우선한다", () => {
    const row = toPresaleRow(createComplexResponse(), null, createListItem());
    row._name = "테스트아파트";
    const aptTier1 = createApartment({
      id: "tier1-apt", naver_presale_no: "6025041",
      name: "완전다른이름", bjd_code: "9999999999",
    });
    const aptTier2 = createApartment({
      id: "tier2-apt", naver_presale_no: null,
      name: "테스트아파트", bjd_code: "1144012000",
    });

    const result = matchPresaleToApt(row, [aptTier2, aptTier1]);
    expect(result?.apartment.id).toBe("tier1-apt");
    expect(result?.tier).toBe(1);
    expect(result?.confidence).toBe(1.0);
  });

  // 다중 후보 Tier 2: 3개 후보 중 최고 유사도 선택
  it("Tier 2에서 다중 후보 중 최고 유사도를 선택한다", () => {
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "래미안원베일리", bubdong_code: "1165010100" }),
      null, createListItem()
    );
    row._name = "래미안원베일리";
    row._enrich = /** @type {any} */ ({ lat: 35.0, lng: 129.0, bjd_code: "1165010100", address: "서울시 마포구 서교동 1" });
    const apts = [
      createApartment({ id: "low", bjd_code: "1165010100", name: "래미안", naver_presale_no: null }),
      createApartment({ id: "best", bjd_code: "1165010100", name: "래미안원베일리1차", naver_presale_no: null }),
      createApartment({ id: "mid", bjd_code: "1165010100", name: "래미안파크스위트", naver_presale_no: null }),
    ];

    const result = matchPresaleToApt(row, apts);
    expect(result).not.toBeNull();
    expect(result?.apartment.id).toBe("best");
    expect(result?.tier).toBe(2);
  });
});

// ── matchPresaleToApt null/비정상 입력 ──────────────────────

describe("matchPresaleToApt null/비정상 입력", () => {
  // _name="" → stringSimilarity("", x) = 0 → 모든 tier 실패
  it("_name이 빈 문자열이면 매칭 실패한다", () => {
    const row = toPresaleRow(createComplexResponse(), null, createListItem());
    row._name = "";
    row._enrich = /** @type {any} */ ({ lat: 37.548, lng: 126.912, bjd_code: "1144012000", address: "서울시 마포구 서교동" });
    const apts = [createApartment({
      bjd_code: "1144012000", region: "서울",
      lat: 37.5485, lng: 126.9125, naver_presale_no: null,
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).toBeNull();
  });

  // lat=NaN → Tier 3 if(lat && lng) 가드에서 걸림
  it("lat이 NaN이면 Tier 3을 건너뛴다", () => {
    const row = toPresaleRow(
      createComplexResponse({ build_nm: "가나다라마바사" }),
      null, createListItem()
    );
    row._name = "가나다라마바사";
    row._enrich = /** @type {any} */ ({ lat: NaN, lng: 126.9, bjd_code: "9999999999", address: "제주특별자치도 제주시 연동 1" });
    const apts = [createApartment({
      bjd_code: "8888888888", name: "완전다른이름",
      lat: 37.548, lng: 126.912, naver_presale_no: null, region: "제주", gu: "제주시",
    })];

    const result = matchPresaleToApt(row, apts);
    expect(result).toBeNull();
  });
});

// ── matchPresaleToApt 시군구 게이트 (세션578) ─────────────────
// 오염 사고: 2~4순위가 브랜드 낱말 유사도만으로 다른 시군구 단지에 붙었다
// (음성아이파크 ← 서울원아이파크 88km · "양주역중흥S-클래스" ↔ 여수 "중흥S-클래스우미린" 343km).

/**
 * 게이트 시험용 분양 행 — 번호는 어느 단지와도 안 겹친다(1순위 배제).
 * @param {{ name: string; address: string | null; lat?: number | null; lng?: number | null; bjd?: string | null }} p
 */
function gateRow(p) {
  const row = toPresaleRow(createComplexResponse({ build_nm: p.name }), null, createListItem());
  row._name = p.name;
  row._enrich = /** @type {any} */ ({
    lat: p.lat ?? null, lng: p.lng ?? null, bjd_code: p.bjd ?? null, address: p.address,
  });
  return row;
}

describe("matchPresaleToApt 시군구 게이트 (세션578)", () => {
  it("(a) 4순위 — 같은 시도·다른 시군구·유사도 1.0 이어도 null", () => {
    const row = gateRow({ name: "중흥S-클래스", address: "경기도 양주시 옥정동 1" });
    const apts = [createApartment({
      id: "far", name: "중흥S-클래스", region: "경기", gu: "수원시 권선구",
      bjd_code: "4111111111", lat: 37.26, lng: 127.02,
    })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("(b) 2순위 — 같은 bjd_code 여도 단지 시군구가 다르면 null", () => {
    const row = gateRow({ name: "테스트아파트", address: "서울시 마포구 서교동 1", bjd: "1144012000" });
    const apts = [createApartment({ id: "bjd-other-gu", gu: "강남구", bjd_code: "1144012000", lat: 33.0, lng: 127.0 })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("(c) 3순위 — 500m 안이어도 다른 시군구면 null", () => {
    const row = gateRow({ name: "테스트아파트", address: "서울시 마포구 서교동 1", lat: 37.5, lng: 126.9, bjd: "1144012000" });
    const apts = [createApartment({
      id: "near-other-gu", gu: "서대문구", bjd_code: "1141011000", lat: 37.5 + 300 / 111000, lng: 126.9,
    })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("(d-2) 같은 시도·같은 시군구 — 2순위 매칭 유지", () => {
    const row = gateRow({ name: "테스트아파트", address: "서울시 마포구 서교동 1", bjd: "1144012000" });
    const apts = [createApartment({ id: "same-gu", bjd_code: "1144012000", lat: 33.0, lng: 127.0 })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("same-gu");
    expect(r?.tier).toBe(2);
  });

  // 세션578 검사관A 🟡1: byBjd 색인이 있는데 그 법정동 키가 없으면 `?? apartments` 로
  // 전체 단지가 후보가 되던 결함(2026-03-29 5d258341 부터) — 색인에 없는 법정동은 2순위를
  // 건너뛰어야 한다(이름 유사도만으로 다른 법정동 단지에 붙지 않는다).
  it("(d-2b) byBjd 색인에 분양의 법정동 키가 없으면 2순위를 건너뛴다(전체 단지로 폴백 금지)", () => {
    const row = gateRow({ name: "테스트아파트", address: "서울시 마포구 서교동 1", bjd: "1144099999" });
    const apts = [createApartment({
      id: "other-bjd", name: "테스트아파트", bjd_code: "1144012000", lat: 33.0, lng: 127.0,
    })];
    /** @type {Map<string, any[]>} */
    const byBjd = new Map();
    for (const a of apts) {
      if (!byBjd.has(a.bjd_code)) byBjd.set(a.bjd_code, []);
      byBjd.get(a.bjd_code)?.push(a);
    }
    const indexes = /** @type {any} */ ({ byPresaleNo: new Map(), byBjd });
    const r = matchPresaleToApt(row, apts, indexes);
    // 이 픽스처는 같은 시도·시군구라 4순위(이름 유사도)로는 매칭된다 — 그게 정답이다.
    // 검증 대상은 "2순위로 붙지 않는다"이지 "아예 안 붙는다"가 아니다(지시서 기대값: null 또는 tier>=3).
    expect(r?.tier).not.toBe(2);
    expect(r?.tier).toBeGreaterThanOrEqual(3);
  });

  it("(d-2c) byBjd 색인에 분양의 법정동 키가 있으면 기존대로 2순위 매칭(색인 경로 회귀 확인)", () => {
    const row = gateRow({ name: "테스트아파트", address: "서울시 마포구 서교동 1", bjd: "1144012000" });
    const apts = [createApartment({ id: "same-gu-indexed", bjd_code: "1144012000", lat: 33.0, lng: 127.0 })];
    /** @type {Map<string, any[]>} */
    const byBjd = new Map();
    for (const a of apts) {
      if (!byBjd.has(a.bjd_code)) byBjd.set(a.bjd_code, []);
      byBjd.get(a.bjd_code)?.push(a);
    }
    const indexes = /** @type {any} */ ({ byPresaleNo: new Map(), byBjd });
    const r = matchPresaleToApt(row, apts, indexes);
    expect(r?.apartment.id).toBe("same-gu-indexed");
    expect(r?.tier).toBe(2);
  });

  it("(d-3) 같은 시도·같은 시군구 — 3순위 매칭 유지", () => {
    const row = gateRow({ name: "테스트아파트", address: "서울시 마포구 서교동 1", lat: 37.5, lng: 126.9, bjd: "1144012000" });
    const apts = [createApartment({ id: "same-gu-near", bjd_code: "1141011000", lat: 37.5 + 300 / 111000, lng: 126.9 })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("same-gu-near");
    expect(r?.tier).toBe(3);
  });

  it("(d-4) 두 낱말 시군구 — 단지 gu '용인시 처인구' + 주소 '경기도 용인시 처인구 …' → 4순위 매칭", () => {
    const row = gateRow({ name: "용인모현자이", address: "경기도 용인시 처인구 모현읍 1" });
    const apts = [createApartment({
      id: "cheoin", name: "용인모현자이", region: "경기", gu: "용인시 처인구",
      bjd_code: "4146125000", lat: 33.0, lng: 127.0,
    })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("cheoin");
    expect(r?.tier).toBe(4);
  });

  it("(d-4b) 한 낱말 시(청약홈 출처 '청주시') ↔ 주소 '청주시 서원구' — 4순위 매칭", () => {
    const row = gateRow({ name: "청주푸르지오씨엘리체", address: "충청북도 청주시 서원구 모충동 1" });
    const apts = [createApartment({
      id: "cheongju", name: "청주푸르지오씨엘리체", region: "충북", gu: "청주시",
      bjd_code: "4311111111", lat: 33.0, lng: 127.0,
    })];
    expect(matchPresaleToApt(row, apts)?.apartment.id).toBe("cheongju");
  });

  it("(e) 세종 — 단지 gu null · 주소 '세종특별자치시 …' → 매칭", () => {
    const row = gateRow({ name: "세종한솔자이", address: "세종특별자치시 한솔동 1" });
    const apts = [createApartment({
      id: "sejong", name: "세종한솔자이", region: "세종", gu: null,
      bjd_code: "3611011111", lat: 33.0, lng: 127.0,
    })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("sejong");
    expect(r?.tier).toBe(4);
  });

  it("(f) 주소 없음 — 같은 bjd·좌표 근접·같은 이름이어도 2~4순위를 건너뛰고 null", () => {
    const row = gateRow({ name: "테스트아파트", address: null, lat: 37.548, lng: 126.912, bjd: "1144012000" });
    const apts = [createApartment({ id: "would-match" })];
    const stats = { gateBlocked: 0 };
    expect(matchPresaleToApt(row, apts, undefined, stats)).toBeNull();
    expect(stats.gateBlocked).toBe(1);
  });

  // 세션582: 옛 판본은 후보 id 가 "ap-6026677"(음성아이파크 — 남의 번호 6027751 을 쥔 실제 오염 행)이라
  //   그 오염을 tier 1 정답으로 못 박고 있었다. ap-* 는 이제 자기 번호만 받으므로(세션582 describe),
  //   "지역이 달라도 1순위" 라는 이 시험의 뜻은 ah-* 행으로 지킨다.
  //   ah 행이 쥔 남의 번호는 수집기가 아니라 `cleanup-presale-links.mjs` 가 끊는다 — 이 시험은 1순위가 지역을 안 본다는 뜻만 고정.
  // 세션679: 옛 (g) 는 "1순위 번호 일치는 지역이 달라도 매칭"을 정답으로 못 박고 있었다 — 그 길이 김포 공고로 광양 단지를
  //   매일 덮은 결함(세션675 대조)이다. 이제 번호 주인이 아닌 ah-* 행은 확실히 다른 시군구면 1순위로 안 붙는다.
  //   (번호 주인 ap-<번호> 는 그대로 지역 무관 — 아래 「1순위 시군구 게이트 (세션679)」 묶음)
  it("(g) 1순위 번호 일치라도 번호 주인이 아닌 ah-* 행이 다른 시도면 매칭하지 않는다(세션679)", () => {
    const row = gateRow({ name: "서울원아이파크", address: "서울특별시 노원구 월계동 1" });
    row.naver_presale_no = "6027751";
    const apts = [createApartment({
      id: "ah-2024000777", name: "음성아이파크", region: "충북", gu: "음성군", naver_presale_no: "6027751",
    })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("(h) 게이트차단 카운터 — (a) 에서 1 이상, 정당한 매칭(다른 후보 없음)에서는 0", () => {
    const blockedRow = gateRow({ name: "중흥S-클래스", address: "경기도 양주시 옥정동 1" });
    const farApt = createApartment({
      id: "far", name: "중흥S-클래스", region: "경기", gu: "수원시 권선구",
      bjd_code: "4111111111", lat: 37.26, lng: 127.02,
    });
    const stats = { gateBlocked: 0 };
    expect(matchPresaleToApt(blockedRow, [farApt], undefined, stats)).toBeNull();
    expect(stats.gateBlocked).toBeGreaterThanOrEqual(1);

    const okRow = gateRow({ name: "테스트아파트", address: "서울시 마포구 서교동 1", bjd: "1144012000" });
    const okStats = { gateBlocked: 0 };
    expect(matchPresaleToApt(okRow, [createApartment({ id: "same-gu", lat: 33.0, lng: 127.0 })], undefined, okStats)?.tier).toBe(2);
    expect(okStats.gateBlocked).toBe(0);
  });

  it("(h-2) 게이트가 다른 시군구 후보를 버리고 같은 시군구 후보를 고른다", () => {
    const row = gateRow({ name: "중흥S-클래스", address: "경기도 양주시 옥정동 1" });
    const apts = [
      createApartment({ id: "far", name: "중흥S-클래스", region: "경기", gu: "수원시 권선구", bjd_code: "1", lat: 33.0, lng: 127.0 }),
      // 세션581: 옛 "양주역중흥S-클래스"(정리 유사도 0.82·7자)는 이름 게이트가 막는다 → 괄호 표기(원 유사도 0.78 < 먼 후보 1.0 은 그대로)
      createApartment({ id: "near", name: "중흥S-클래스(양주)", region: "경기", gu: "양주시", bjd_code: "2", lat: 33.0, lng: 127.0 }),
    ];
    const stats = { gateBlocked: 0 };
    expect(matchPresaleToApt(row, apts, undefined, stats)?.apartment.id).toBe("near");
    expect(stats.gateBlocked).toBe(1);
  });

  it("[매칭] 로그 줄에 게이트차단 수를 싣고, main 이 카운터를 넘긴다(소스 확인)", () => {
    const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
    expect(src).toMatch(/matchPresaleToApt\(row, apts, aptIndexes, matchStats\)/);
    expect(src).toMatch(/게이트차단=\$\{matchStats\.gateBlocked\}/);
  });
});

// ── matchPresaleToApt 1순위 시군구 게이트 (세션679) ─────────────────
// 오염 사고(세션675 네이버 대조): 김포 「고촌센트럴자이」 공고(주소 "경기도 김포시 고촌읍")가 번호 일치(1순위)로
// 광양 `ah-2022930016` 「광양센트럴자이」(전남 광양시, 306km)의 「특징」 칸을 매일 다시 썼다.
// 기대값 출처 = 세션675 탐침 캐시 probe_naver_119.json 의 그 행(네이버 address·build_point "김포신곡6지구 A3BL").
describe("matchPresaleToApt 1순위 시군구 게이트 (세션679)", () => {
  const GOCHON_NO = "6020897";
  /** @param {string | null} address */
  const gochonRow = (address) => {
    const row = gateRow({ name: "고촌센트럴자이", address });
    row.naver_presale_no = GOCHON_NO;
    return row;
  };
  const gwangyang = () => createApartment({
    id: "ah-2022930016", name: "광양센트럴자이", region: "전남", gu: "광양시",
    bjd_code: "4623010100", lat: 34.939, lng: 127.678, naver_presale_no: GOCHON_NO,
  });

  it("음성 — 번호가 같아도 다른 시도·시군구 행(김포 공고 → 광양 단지)은 1순위로 안 붙고, 다른 후보도 없으면 null", () => {
    const stats = { gateBlocked: 0, tier1Blocked: 0 };
    expect(matchPresaleToApt(gochonRow("경기도 김포시 고촌읍"), [gwangyang()], undefined, stats)).toBeNull();
    expect(stats.tier1Blocked).toBe(1);
  });

  it("음성 — 색인(byPresaleNo)을 넘겨도 같다", () => {
    const apts = [gwangyang()];
    const indexes = /** @type {any} */ ({
      byPresaleNo: new Map([[GOCHON_NO, apts[0]]]), byBjd: new Map(), byId: new Map([[apts[0].id, apts[0]]]),
    });
    expect(matchPresaleToApt(gochonRow("경기도 김포시 고촌읍"), apts, indexes)).toBeNull();
  });

  it("음성 — 같은 시도·다른 시군구(김포 공고 → 경기 양주 행)도 거른다", () => {
    const apt = createApartment({ id: "ah-yangju", name: "고촌센트럴자이", region: "경기", gu: "양주시", naver_presale_no: GOCHON_NO });
    expect(matchPresaleToApt(gochonRow("경기도 김포시 고촌읍"), [apt])).toBeNull();
  });

  it("음성 — 시군구 이름이 같아도 시도가 다르면(부산 중구 공고 → 서울 중구 행) 거른다", () => {
    const row = gateRow({ name: "중구아파트", address: "부산광역시 중구 중앙동" });
    row.naver_presale_no = GOCHON_NO;
    const apt = createApartment({ id: "ah-seoul-junggu", region: "서울", gu: "중구", naver_presale_no: GOCHON_NO });
    expect(matchPresaleToApt(row, [apt])).toBeNull();
  });

  it("거른 뒤 같은 시군구의 정답 후보가 있으면 그쪽(2~4순위)으로 간다", () => {
    const right = createApartment({ id: "ah-gimpo", name: "고촌센트럴자이", region: "경기", gu: "김포시", bjd_code: "4157025300", lat: 37.59, lng: 126.76 });
    const r = matchPresaleToApt(gochonRow("경기도 김포시 고촌읍"), [gwangyang(), right]);
    expect(r?.apartment.id).toBe("ah-gimpo");
    expect(r?.tier).toBeGreaterThan(1);
  });

  it("같은 번호의 행이 둘이면 시군구가 맞는 쪽을 1순위로", () => {
    const right = createApartment({ id: "ah-gimpo", name: "다른이름", region: "경기", gu: "김포시", naver_presale_no: GOCHON_NO });
    const stats = { gateBlocked: 0, tier1Blocked: 0 };
    const r = matchPresaleToApt(gochonRow("경기도 김포시 고촌읍"), [gwangyang(), right], undefined, stats);
    expect(r?.apartment.id).toBe("ah-gimpo");
    expect(r?.tier).toBe(1);
    expect(stats.tier1Blocked).toBe(0);
  });

  it("양성 — 같은 시군구면 1순위 그대로(일반구 표기 차이 '수원시' ↔ '수원시 영통구' 포함)", () => {
    const row = gateRow({ name: "광교아파트", address: "경기도 수원시 영통구 이의동" });
    row.naver_presale_no = GOCHON_NO;
    const apt = createApartment({ id: "ah-suwon", name: "전혀다른이름", region: "경기", gu: "수원시", naver_presale_no: GOCHON_NO });
    const stats = { gateBlocked: 0, tier1Blocked: 0 };
    const r = matchPresaleToApt(row, [apt], undefined, stats);
    expect(r?.apartment.id).toBe("ah-suwon");
    expect(r?.tier).toBe(1);
    expect(stats.tier1Blocked).toBe(0);
  });

  // 세션679 검사관: 행 쪽 gu 가 비정본 표기여도(별칭표 src/data/sigungu-aliases.json 의 forms) 정본 분양 주소와 같은 구면 유지
  it("양성 — 행 gu 가 비정본(「영통구」·「고양덕양구」)이고 분양 주소가 정본이면 1순위 그대로", () => {
    const suwon = gateRow({ name: "광교아파트", address: "경기도 수원시 영통구 이의동" });
    suwon.naver_presale_no = GOCHON_NO;
    const a1 = createApartment({ id: "ah-yeongtong", name: "전혀다른이름", region: "경기", gu: "영통구", naver_presale_no: GOCHON_NO });
    expect(matchPresaleToApt(suwon, [a1])?.apartment.id).toBe("ah-yeongtong");
    const goyang = gateRow({ name: "덕양아파트", address: "경기도 고양시 덕양구 행신동" });
    goyang.naver_presale_no = GOCHON_NO;
    const a2 = createApartment({ id: "ah-deogyang", name: "전혀다른이름", region: "경기", gu: "고양덕양구", naver_presale_no: GOCHON_NO });
    const stats = { gateBlocked: 0, tier1Blocked: 0 };
    expect(matchPresaleToApt(goyang, [a2], undefined, stats)?.apartment.id).toBe("ah-deogyang");
    expect(stats.tier1Blocked).toBe(0);
  });

  it("시군구를 모르면 옛 링크 유지 — 분양 주소 없음 / 행의 gu 빈칸 / 행의 region 빈칸", () => {
    expect(matchPresaleToApt(gochonRow(null), [gwangyang()])?.tier).toBe(1);
    const noGu = createApartment({ id: "ah-nogu", region: "경기", gu: null, naver_presale_no: GOCHON_NO });
    expect(matchPresaleToApt(gochonRow("경기도 김포시 고촌읍"), [noGu])?.apartment.id).toBe("ah-nogu");
    const noRegion = createApartment({ id: "ah-noregion", region: null, gu: "광양시", naver_presale_no: GOCHON_NO });
    expect(matchPresaleToApt(gochonRow("경기도 김포시 고촌읍"), [noRegion])?.apartment.id).toBe("ah-noregion");
  });

  it("세종은 시도만 맞으면 통과 · 번호 주인(ap-<번호>)은 다른 시군구여도 그대로", () => {
    const sejongRow = gateRow({ name: "세종아파트", address: "세종특별자치시 산울동" });
    sejongRow.naver_presale_no = GOCHON_NO;
    const sj = createApartment({ id: "ah-sejong", region: "세종", gu: null, naver_presale_no: GOCHON_NO });
    expect(matchPresaleToApt(sejongRow, [sj])?.tier).toBe(1);
    const owner = createApartment({ id: `ap-${GOCHON_NO}`, region: "전남", gu: "광양시", naver_presale_no: GOCHON_NO });
    expect(matchPresaleToApt(gochonRow("경기도 김포시 고촌읍"), [owner])?.apartment.id).toBe(`ap-${GOCHON_NO}`);
  });

  it("[매칭] 로그 줄에 번호일치시군구차단 수(소스 확인)", () => {
    const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
    expect(src).toMatch(/번호일치시군구차단=\$\{matchStats\.tier1Blocked\}/);
  });
});

/**
 * 세션579 후보 게이트 시험용 분양 행 — gateRow 와 같고 공고 유형(supp_sclass → presale_type)만 고를 수 있다.
 * 번호(6025041)는 어느 후보와도 안 겹친다(1순위 배제). sclass 를 안 주면 팩토리 기본 "민간분양".
 * @param {{ name: string; address: string | null; lat?: number | null; lng?: number | null; bjd?: string | null; sclass?: string }} p
 */
function gate579Row(p) {
  const complex = createComplexResponse({ build_nm: p.name, ...(p.sclass ? { supp_sclass: p.sclass } : {}) });
  const row = toPresaleRow(complex, null, createListItem());
  row._name = p.name;
  row._enrich = /** @type {any} */ ({
    lat: p.lat ?? null, lng: p.lng ?? null, bjd_code: p.bjd ?? null, address: p.address,
  });
  return row;
}

describe("matchPresaleToApt 후보 게이트 (세션579)", () => {
  const BANPO = "서울특별시 서초구 반포동 1";
  const BANPO_BJD = "1165010700";
  const EUNPYEONG = "서울특별시 은평구 수색동 1";
  const EP_BJD = "1138011000";

  it("1. 2순위 — 후보가 ap-* 뿐(같은 bjd·같은 시군구·유사도 0.92) → null", () => {
    const row = gate579Row({ name: "오티에르반포", address: BANPO, bjd: BANPO_BJD });
    const apts = [createApartment({
      id: "ap-6027478", name: "오티에르반포1", region: "서울", gu: "서초구", bjd_code: BANPO_BJD, lat: 33.0, lng: 127.0,
    })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("2. 2순위 — ap-* 쪽 유사도가 더 높아도 ah-* 를 고른다(tier 2)", () => {
    const row = gate579Row({ name: "오티에르반포", address: BANPO, bjd: BANPO_BJD });
    const apts = [
      createApartment({ id: "ap-6027478", name: "오티에르반포", region: "서울", gu: "서초구", bjd_code: BANPO_BJD, lat: 33.0, lng: 127.0 }),
      createApartment({ id: "ah-2024000001", name: "오티에르반포2", region: "서울", gu: "서초구", bjd_code: BANPO_BJD, lat: 33.0, lng: 127.0 }),
    ];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("ah-2024000001");
    expect(r?.tier).toBe(2);
  });

  it("3. 3순위 — 500m 안 ap-* → null", () => {
    const row = gate579Row({ name: "테스트아파트", address: "서울시 마포구 서교동 1", lat: 37.5, lng: 126.9 });
    const apts = [createApartment({ id: "ap-6020001", lat: 37.5 + 300 / 111000, lng: 126.9 })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("4. 4순위 — 같은 region·같은 시군구 유사도 1.0 ap-* → null", () => {
    const row = gate579Row({ name: "테스트아파트", address: "서울시 마포구 서교동 1" });
    const apts = [createApartment({ id: "ap-6020002", lat: 33.0, lng: 127.0 })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("5. 1순위 — ap-* 행의 naver_presale_no 와 번호 일치 → 그대로 tier 1(무변경)", () => {
    const row = gate579Row({ name: "오티에르반포 장기전세", address: BANPO, bjd: BANPO_BJD, sclass: "시프트(장기전세)" });
    const apts = [createApartment({
      id: "ap-6025041", name: "전혀다른이름", region: "서울", gu: "서초구", naver_presale_no: row.naver_presale_no,
    })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("ap-6025041");
    expect(r?.tier).toBe(1);
  });

  it("6. G2 — 임대 공고(행복주택) → 이름에 임대 낱말 없는 ah-* 후보 → null", () => {
    const row = gate579Row({ name: "DMC센트럴자이 행복주택", address: EUNPYEONG, bjd: EP_BJD, sclass: "행복주택" });
    expect(row.presale_type).toBe("행복주택");
    const apts = [createApartment({
      id: "ah-2024930045", name: "DMC센트럴자이", region: "서울", gu: "은평구", bjd_code: EP_BJD, lat: 33.0, lng: 127.0,
    })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("7. G2 — 임대 공고 → 이름 '…행복주택' ah-* 후보 → tier 2 매칭", () => {
    const row = gate579Row({ name: "DMC센트럴자이 행복주택", address: EUNPYEONG, bjd: EP_BJD, sclass: "행복주택" });
    const apts = [createApartment({
      id: "ah-2024930046", name: "DMC센트럴자이 행복주택", region: "서울", gu: "은평구", bjd_code: EP_BJD, lat: 33.0, lng: 127.0,
    })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("ah-2024930046");
    expect(r?.tier).toBe(2);
  });

  it("8. G2 — 분양 공고(민간분양) → 이름 '…국민임대' ah-* 후보 → null", () => {
    const row = gate579Row({ name: "은평뉴타운", address: EUNPYEONG, bjd: EP_BJD });
    expect(row.presale_type).toBe("민간분양");
    const apts = [createApartment({
      id: "ah-2024000002", name: "은평뉴타운 국민임대", region: "서울", gu: "은평구", bjd_code: EP_BJD, lat: 33.0, lng: 127.0,
    })];
    expect(matchPresaleToApt(row, apts)).toBeNull();
  });

  it("9. G2 — 분양 공고 → 보통 이름 ah-* 후보 → 매칭 유지(회귀)", () => {
    const row = gate579Row({ name: "은평뉴타운", address: EUNPYEONG, bjd: EP_BJD });
    const apts = [createApartment({
      id: "ah-2024000003", name: "은평뉴타운", region: "서울", gu: "은평구", bjd_code: EP_BJD, lat: 33.0, lng: 127.0,
    })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("ah-2024000003");
    expect(r?.tier).toBe(2);
  });

  it("10. stats — ap 제외면 apSkipped 1, 임대 불일치면 leaseMismatch 1, 둘 다 gateBlocked 0", () => {
    const apRow = gate579Row({ name: "오티에르반포", address: BANPO, bjd: BANPO_BJD });
    const apApts = [createApartment({
      id: "ap-6027478", name: "오티에르반포1", region: "서울", gu: "서초구", bjd_code: BANPO_BJD, lat: 33.0, lng: 127.0,
    })];
    const s1 = { gateBlocked: 0, apSkipped: 0, leaseMismatch: 0 };
    expect(matchPresaleToApt(apRow, apApts, undefined, s1)).toBeNull();
    expect(s1).toEqual({ gateBlocked: 0, apSkipped: 1, leaseMismatch: 0 });

    const leaseRow = gate579Row({ name: "DMC센트럴자이 행복주택", address: EUNPYEONG, bjd: EP_BJD, sclass: "행복주택" });
    const leaseApts = [createApartment({
      id: "ah-2024930045", name: "DMC센트럴자이", region: "서울", gu: "은평구", bjd_code: EP_BJD, lat: 33.0, lng: 127.0,
    })];
    const s2 = { gateBlocked: 0, apSkipped: 0, leaseMismatch: 0 };
    expect(matchPresaleToApt(leaseRow, leaseApts, undefined, s2)).toBeNull();
    expect(s2).toEqual({ gateBlocked: 0, apSkipped: 0, leaseMismatch: 1 });
  });

  it("11. G2×G4 — 청년안심주택 공고(민간임대시행자임의) → 이름 '…청년안심주택' ah-* 후보 → 매칭", () => {
    const row = gate579Row({
      name: "홍대크리원 청년안심주택", address: "서울특별시 마포구 서교동 1", bjd: "1144012000", sclass: "민간임대시행자임의",
    });
    const apts = [createApartment({ id: "ah-2024000004", name: "홍대크리원 청년안심주택", lat: 33.0, lng: 127.0 })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("ah-2024000004");
    expect(r?.tier).toBe(2);
  });

  it("[매칭] 로그 줄에 ap제외·임대불일치·id복원 수를 싣고, main 카운터·인덱스가 그 칸을 갖는다(소스 확인)", () => {
    const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
    // 세션581 에 phaseConflict·nameWeak·blocked 칸이 뒤에 붙었다 — 여기서는 세션579 칸만 본다(전체는 세션581 describe).
    expect(src).toMatch(/const matchStats = \{ gateBlocked: 0, apSkipped: 0, leaseMismatch: 0, idHealed: 0,/);
    expect(src).toMatch(/ap제외=\$\{matchStats\.apSkipped\} 임대불일치=\$\{matchStats\.leaseMismatch\} id복원=\$\{matchStats\.idHealed\}/);
    expect(src).toMatch(/const aptIndexes = \{ byPresaleNo, byBjd, byId \}/);
    expect(src).toMatch(/if \(a\.id\) byId\.set\(a\.id, a\)/);
  });

  // ── 보완(세션579 20:5x) — H1 id 주인 1순위 · H2 공고 이름 임대 판정 · H3 후보 유형 무시 · H4 게이트 순서 ──

  /**
   * 번호를 고른 1순위 시험용 행.
   * @param {string} no
   */
  const noRow = (no) => {
    const row = gate579Row({ name: "아무이름", address: BANPO, bjd: BANPO_BJD });
    row.naver_presale_no = no;
    return row;
  };
  /**
   * 인덱스 모양을 main 과 같게 만든다.
   * @param {any[]} apts
   */
  const idx = (apts) => ({
    byPresaleNo: new Map(apts.filter((a) => a.naver_presale_no).map((a) => [a.naver_presale_no, a])),
    byBjd: new Map(),
    byId: new Map(apts.map((a) => [a.id, a])),
  });

  it("12. H1① — ap-7000007 이 필드에 7000099 를 쥐고 있어도 공고 7000007 → ap-7000007 tier 1", () => {
    const apts = [createApartment({ id: "ap-7000007", name: "딴이름", naver_presale_no: "7000099" })];
    const r = matchPresaleToApt(noRow("7000007"), apts, idx(apts));
    expect(r?.apartment.id).toBe("ap-7000007");
    expect(r?.tier).toBe(1);
    expect(r?.confidence).toBe(1.0);
  });

  it("13. H1② — 공고 7000099 → 필드 보유 행(ap-7000007)보다 id 주인 ap-7000099 가 먼저", () => {
    const apts = [
      createApartment({ id: "ap-7000007", name: "딴이름", naver_presale_no: "7000099" }),
      createApartment({ id: "ap-7000099", name: "딴이름2", naver_presale_no: null }),
    ];
    expect(matchPresaleToApt(noRow("7000099"), apts, idx(apts))?.apartment.id).toBe("ap-7000099");
  });

  it("14. H1③ — ap-<번호> 행이 없으면 번호 필드 조회로(회귀)", () => {
    // 세션679: 행 시군구를 noRow 주소(서초구)에 맞춘다 — 이 시험은 번호 조회 경로를 보고, 1순위 시군구 게이트는 따로 시험한다
    const apts = [createApartment({ id: "ah-2024000010", name: "딴이름", gu: "서초구", naver_presale_no: "7000123" })];
    const r = matchPresaleToApt(noRow("7000123"), apts, idx(apts));
    expect(r?.apartment.id).toBe("ah-2024000010");
    expect(r?.tier).toBe(1);
  });

  it("15. H1④ — 인덱스 없이(apartments 만) 호출해도 id 주인을 찾는다", () => {
    const apts = [
      createApartment({ id: "ap-7000007", name: "딴이름", naver_presale_no: "7000099" }),
      createApartment({ id: "ap-7000099", name: "딴이름2", naver_presale_no: null }),
    ];
    expect(matchPresaleToApt(noRow("7000099"), apts)?.apartment.id).toBe("ap-7000099");
  });

  it("16. H1-b — idHealed 는 id 주인의 필드가 공고 번호와 다를 때만 1", () => {
    const healed = [createApartment({ id: "ap-7000007", name: "딴이름", naver_presale_no: "7000099" })];
    const s1 = { gateBlocked: 0, apSkipped: 0, leaseMismatch: 0, idHealed: 0 };
    expect(matchPresaleToApt(noRow("7000007"), healed, idx(healed), s1)?.tier).toBe(1);
    expect(s1.idHealed).toBe(1);

    const same = [createApartment({ id: "ap-7000007", name: "딴이름", naver_presale_no: "7000007" })];
    const s2 = { gateBlocked: 0, apSkipped: 0, leaseMismatch: 0, idHealed: 0 };
    expect(matchPresaleToApt(noRow("7000007"), same, idx(same), s2)?.tier).toBe(1);
    expect(s2.idHealed).toBe(0);
  });

  // ── 세션582 — ap-* 행은 자기 번호(ap-<공고 번호>)만 1순위로 받는다(BACKLOG A-13 🟢1) ──
  //   세션582 실측: ap-* 1,514 중 남의 번호를 쥔 행 57, 그중 주인 ap-<번호> 행이 없는 것 0 — 지금 결과가 바뀌는 행은 0.
  it("22. 세션582① — 공고 7777 · 필드에 7777 을 쥔 ap-1111 만 → tier 1 아님(남의 공고로 덮지 않는다)", () => {
    const apts = [createApartment({ id: "ap-1111", name: "딴이름", naver_presale_no: "7777" })];
    expect(matchPresaleToApt(noRow("7777"), apts, idx(apts))?.tier).not.toBe(1);
    expect(matchPresaleToApt(noRow("7777"), apts)?.tier).not.toBe(1); // 인덱스 없는 선형 탐색 길도
  });

  it("23. 세션582② — 필드에 7777 을 쥔 ah-1 → 지금처럼 tier 1", () => {
    const apts = [createApartment({ id: "ah-1", name: "딴이름", gu: "서초구", naver_presale_no: "7777" })];
    const r = matchPresaleToApt(noRow("7777"), apts, idx(apts));
    expect(r?.apartment.id).toBe("ah-1");
    expect(r?.tier).toBe(1);
  });

  it("24. 세션582③ — ap-7777(id 주인)이 있으면 필드에 7777 을 쥔 ap-1111 이 있어도 ap-7777 tier 1", () => {
    const apts = [
      createApartment({ id: "ap-1111", name: "딴이름", naver_presale_no: "7777" }),
      createApartment({ id: "ap-7777", name: "딴이름2", naver_presale_no: null }),
    ];
    const r = matchPresaleToApt(noRow("7777"), apts, idx(apts));
    expect(r?.apartment.id).toBe("ap-7777");
    expect(r?.tier).toBe(1);
  });

  it("25. 세션582④ — 같은 번호를 ah-1 과 ap-1111 이 함께 쥐고 주인 ap-7777 없음 → 색인·선형 둘 다 ah-1 tier 1(중복 카드 방지)", () => {
    const apts = [
      createApartment({ id: "ah-1", name: "딴이름", gu: "서초구", naver_presale_no: "7777" }),
      createApartment({ id: "ap-1111", name: "딴이름2", naver_presale_no: "7777" }),
    ];
    const ix = idx(apts);
    expect(ix.byPresaleNo.get("7777")?.id).toBe("ap-1111"); // 전제: 색인은 마지막 행(ap-1111)이 이긴다
    const r = matchPresaleToApt(noRow("7777"), apts, ix);
    expect(r?.apartment.id).toBe("ah-1");
    expect(r?.tier).toBe(1);
    const lin = matchPresaleToApt(noRow("7777"), apts); // 선형 경로
    expect(lin?.apartment.id).toBe("ah-1");
    expect(lin?.tier).toBe(1);
    const rev = [apts[1], apts[0]]; // 선형 경로에서 ap-1111 이 먼저 걸리는 순서
    const linRev = matchPresaleToApt(noRow("7777"), rev);
    expect(linRev?.apartment.id).toBe("ah-1");
    expect(linRev?.tier).toBe(1);
  });

  const NOWON = "서울특별시 노원구 월계동 1";
  const NW_BJD = "1135010200";

  it("17. H2⑤ — 유형 민간분양·이름 '…재개발임대' 공고 → 보통 이름 ah 후보만 → null(leaseMismatch 1)", () => {
    const row = gate579Row({ name: "노원롯데캐슬시그니처 재개발임대", address: NOWON, bjd: NW_BJD });
    expect(row.presale_type).toBe("민간분양");
    const apts = [createApartment({
      id: "ah-2024000011", name: "노원롯데캐슬시그니처", region: "서울", gu: "노원구", bjd_code: NW_BJD, lat: 33.0, lng: 127.0,
    })];
    const s = { gateBlocked: 0, apSkipped: 0, leaseMismatch: 0 };
    expect(matchPresaleToApt(row, apts, undefined, s)).toBeNull();
    expect(s.leaseMismatch).toBe(1);
  });

  it("18. H2⑥ — 같은 공고 → 임대 이름 ah(1.00)와 보통 이름 ah(0.80)가 함께면 임대 이름 ah", () => {
    const row = gate579Row({ name: "노원롯데캐슬시그니처 재개발임대", address: NOWON, bjd: NW_BJD });
    const apts = [
      createApartment({ id: "ah-2024000011", name: "노원롯데캐슬시그니처", region: "서울", gu: "노원구", bjd_code: NW_BJD, lat: 33.0, lng: 127.0 }),
      createApartment({ id: "ah-2024000012", name: "노원롯데캐슬시그니처 재개발임대", region: "서울", gu: "노원구", bjd_code: NW_BJD, lat: 33.0, lng: 127.0 }),
    ];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("ah-2024000012");
    expect(r?.tier).toBe(2);
  });

  it("19. H2⑦ — 유형 null·이름 '…행복주택' 공고 → 임대 이름 ah 행 매칭", () => {
    const row = gate579Row({ name: "DMC센트럴자이 행복주택", address: EUNPYEONG, bjd: EP_BJD });
    row.presale_type = null;
    const apts = [createApartment({
      id: "ah-2024930046", name: "DMC센트럴자이 행복주택", region: "서울", gu: "은평구", bjd_code: EP_BJD, lat: 33.0, lng: 127.0,
    })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("ah-2024930046");
    expect(r?.tier).toBe(2);
  });

  it("20. H3⑧ — 분양 공고 → 이름은 보통·presale_type '행복주택'인 ah 후보 → tier 2(후보 유형은 보지 않는다)", () => {
    const row = gate579Row({ name: "은평뉴타운", address: EUNPYEONG, bjd: EP_BJD });
    const apts = [createApartment({
      id: "ah-2024000013", name: "은평뉴타운", presale_type: "행복주택",
      region: "서울", gu: "은평구", bjd_code: EP_BJD, lat: 33.0, lng: 127.0,
    })];
    const r = matchPresaleToApt(row, apts);
    expect(r?.apartment.id).toBe("ah-2024000013");
    expect(r?.tier).toBe(2);
  });

  it("21. H4⑨ — 다른 시군구 ap-* 후보만 → null · gateBlocked 1 · apSkipped 0(시군구 게이트가 먼저)", () => {
    const row = gate579Row({ name: "오티에르반포", address: BANPO, bjd: BANPO_BJD });
    const apts = [createApartment({
      id: "ap-6027478", name: "오티에르반포", region: "서울", gu: "강남구", bjd_code: BANPO_BJD, lat: 33.0, lng: 127.0,
    })];
    const s = { gateBlocked: 0, apSkipped: 0, leaseMismatch: 0 };
    expect(matchPresaleToApt(row, apts, undefined, s)).toBeNull();
    expect(s.gateBlocked).toBe(1);
    expect(s.apSkipped).toBe(0);
  });
});

// ── 세션581 이름·차수 게이트 ────────────────────────────────────────────────
// 캐시 257건 흉내에서 ah-* 후보에 2·3순위 오답 7건(곤지암·화성비봉 B1→B2·순천·제기동역·에코델타·센트리폴 3BL→1BL·A6→A7).
// 예시 쌍은 전부 그 흉내(pairs17_signals.log)와 지시서 표 그대로다. 후보는 ah-*·같은 시군구.
// ⚠️ 원 유사도가 2순위 기준(0.5) 미만인 쌍(화성비봉 0.49·곤지암제일풍경채 0.40·제기동역 0.47·순천 0.45)은
//    2순위로는 게이트까지 오지 못하므로 3순위(좌표 500m 안, 기준 0.4) 경로로 시험한다 — 실전도 3순위였다.
describe("matchPresaleToApt 이름·차수 게이트 (세션581)", () => {
  const MAPO = "서울특별시 마포구 서교동 1";
  const MAPO_BJD = "1144012000";

  /**
   * 2순위 경로 — 같은 법정동, 분양 행에 좌표 없음.
   * @param {string} presaleName @param {string} candName
   */
  const tier2 = (presaleName, candName) => ({
    row: gate579Row({ name: presaleName, address: MAPO, bjd: MAPO_BJD }),
    apts: [createApartment({ id: "ah-2025000001", name: candName, bjd_code: MAPO_BJD, lat: 33.0, lng: 127.0 })],
  });
  /**
   * 3순위 경로 — 분양 행에 법정동 없음, 후보는 300m 안.
   * @param {string} presaleName @param {string} candName
   */
  const tier3 = (presaleName, candName) => ({
    row: gate579Row({ name: presaleName, address: MAPO, lat: 37.5, lng: 126.9 }),
    apts: [createApartment({ id: "ah-2025000002", name: candName, bjd_code: "1144099999", lat: 37.5 + 300 / 111000, lng: 126.9 })],
  });
  const newStats = () => /** @type {any} */ ({
    gateBlocked: 0, apSkipped: 0, leaseMismatch: 0, idHealed: 0, phaseConflict: 0, nameWeak: 0, blocked: null,
  });

  // ── 통과(게이트가 막으면 안 되는 쌍) ──
  it.each([
    ["관저푸르지오센트럴파크2단지", "관저 푸르지오 센트럴파크 2단지(무순위 1차)"], // 차수 교집합 {2}
    ["테스트아파트 1차", "테스트아파트(무순위 3차)"],                             // 회차를 떼면 한쪽만 차수 → one-sided
    ["곤지암역센트럴아이파크", "곤지암역 센트럴 아이파크(임의공급 1차)"],         // 정리 이름 1.00
    ["남울산노르웨이숲", "남울산 노르웨이숲(조합원 취소분)"],                      // 1.00
    ["신천역에피트", "신천역 에피트(2차)"],                                        // 1.00(6자라 부분문자열 구제는 없음)
    ["여주역자이헤리티지", "여주역자이 헤리티지(임의공급1차)"],                    // 1.00
  ])("통과 — %s ↔ %s (2순위, 게이트 카운터 0)", (p, c) => {
    const { row, apts } = tier2(p, c);
    const s = newStats();
    const r = matchPresaleToApt(row, apts, undefined, s);
    expect(r?.apartment.id).toBe("ah-2025000001");
    expect(r?.tier).toBe(2);
    expect(s.phaseConflict).toBe(0);
    expect(s.nameWeak).toBe(0);
    expect(s.blocked).toBeNull();
  });

  it("통과 — 부분문자열 구제: 정리 유사도 0.81 < 0.85 여도 짧은 쪽 11자가 긴 쪽 안에 있으면 통과", () => {
    const { row, apts } = tier2("등촌역한울에이치밸리움", "등촌역한울에이치밸리움1차아파트");
    const s = newStats();
    expect(matchPresaleToApt(row, apts, undefined, s)?.apartment.id).toBe("ah-2025000001");
    expect(s.nameWeak).toBe(0);
  });

  it("부분문자열 길이 경계 — 공백 제거 정확히 8자면 통과(구제), 7자면 차단", () => {
    // 둘 다 정리 유사도 <0.85(0.842·0.824). 8자는 짧은 쪽이 길이 8 이상이라 구제, 7자는 구제 없음.
    const pass = tier2("가나다라마바사아", "가나다라마바사아자차카"); // 8자, 긴 쪽에 통째로 포함
    const passStats = newStats();
    expect(matchPresaleToApt(pass.row, pass.apts, undefined, passStats)?.apartment.id).toBe("ah-2025000001");
    expect(passStats.nameWeak).toBe(0);

    const block = tier2("가나다라마바사", "가나다라마바사자차카"); // 7자, 긴 쪽에 통째로 포함되지만 구제 안 됨
    const blockStats = newStats();
    expect(matchPresaleToApt(block.row, block.apts, undefined, blockStats)).toBeNull();
    expect(blockStats.nameWeak).toBe(1);
  });

  it("4순위 경로 — G-A 차수충돌·G-B 이름약함 둘 다 차단", () => {
    // 4순위: 분양 행에 bjd·좌표 없음, 후보는 같은 시도·시군구(inDistrict), 원 유사도 >= 0.7(MATCH_THRESHOLD_REGION).
    const rowA = gate579Row({ name: "가나다라마바사아2단지", address: MAPO });
    const aptsA = [createApartment({ id: "ah-2025000040", name: "가나다라마바사아1단지", region: "서울", gu: "마포구" })];
    const sA = newStats();
    expect(matchPresaleToApt(rowA, aptsA, undefined, sA)).toBeNull();
    expect(sA.phaseConflict).toBe(1);
    expect(sA.blocked?.tier).toBe(4);
    expect(sA.blocked?.reason).toBe("차수충돌");

    const rowB = gate579Row({ name: "가나다라마바사아", address: MAPO });
    const aptsB = [createApartment({ id: "ah-2025000041", name: "가나다라마사자차카", region: "서울", gu: "마포구" })];
    const sB = newStats();
    expect(matchPresaleToApt(rowB, aptsB, undefined, sB)).toBeNull();
    expect(sB.nameWeak).toBe(1);
    expect(sB.blocked?.tier).toBe(4);
    expect(sB.blocked?.reason).toBe("이름약함");
  });

  // ── 거부 G-A 차수·블록 충돌 ──
  it.each([
    ["래미안센트리폴3BL", "래미안 센트리폴(1BL)", 2],                                   // 3 ↔ 1
    ["제일풍경채첨단3지구A6BL", "호반써밋 첨단3지구(A7BL)", 2],                          // A6 ↔ A7(괄호 속)
    ["화성비봉지구B1블록금성백조예미지2차", "화성비봉 공공주택지구 B2블록 호반써밋", 3], // B1 ↔ B2
  ])("거부(차수충돌) — %s ↔ %s", (p, c, tier) => {
    const { row, apts } = tier === 2 ? tier2(p, c) : tier3(p, c);
    const s = newStats();
    expect(matchPresaleToApt(row, apts, undefined, s)).toBeNull();
    expect(s.phaseConflict).toBe(1);
    expect(s.nameWeak).toBe(0);
    expect(s.blocked?.reason).toBe("차수충돌");
    expect(s.blocked?.name).toBe(c);
    expect(s.blocked?.tier).toBe(tier);
  });

  // ── 거부 G-B 이름 약함 ──
  it.each([
    ["둔산엘리프더센트럴", "둔산 더샵 엘리프", 2],                // 0.63
    ["힐스테이트광주곤지암역", "곤지암역 제일풍경채", 3],         // 0.40
    ["이안센트럴제기동역", "제기동역 아이파크", 3],               // 0.47
    ["순천한양립스파크포레", "순천 한양수자인 디에스티지", 3],    // 0.45
    ["에코델타시티아테라", "에코델타시티 7블록 호반써밋", 2],     // 0.55
    ["힐스테이트", "힐스테이트 초월역 2BL", 2],                   // 부분문자열이지만 짧은 쪽 5자 < 8 → 0.63
  ])("거부(이름약함) — %s ↔ %s", (p, c, tier) => {
    const { row, apts } = tier === 2 ? tier2(p, c) : tier3(p, c);
    const s = newStats();
    expect(matchPresaleToApt(row, apts, undefined, s)).toBeNull();
    expect(s.nameWeak).toBe(1);
    expect(s.phaseConflict).toBe(0);
    expect(s.blocked?.reason).toBe("이름약함");
    expect(s.blocked?.name).toBe(c);
    expect(s.blocked?.tier).toBe(tier);
  });

  it("blocked.sim 은 원 이름 유사도(게이트 앞 판정값)", () => {
    const { row, apts } = tier2("둔산엘리프더센트럴", "둔산 더샵 엘리프");
    const s = newStats();
    matchPresaleToApt(row, apts, undefined, s);
    expect(s.blocked?.sim).toBeCloseTo(0.625, 3);
  });

  it("blocked 는 원 유사도 최고 1건(G-B 차단 후보 3개, 원 유사도가 서로 다름)", () => {
    // 세 후보 전부 이름약함으로 막힌다(정리 유사도 <0.85, 부분문자열 구제 없음, 원 유사도는 0.75/0.625/0.5로 상이).
    const row = gate579Row({ name: "가나다라마바사아", address: MAPO, bjd: MAPO_BJD });
    const apts = [
      createApartment({ id: "ah-2025000030", name: "가나다라자차카타", bjd_code: MAPO_BJD, lat: 33.0, lng: 127.0 }), // 0.50
      createApartment({ id: "ah-2025000031", name: "가나다라마바자차", bjd_code: MAPO_BJD, lat: 33.0, lng: 127.0 }), // 0.75(최고)
      createApartment({ id: "ah-2025000032", name: "가나다라마자차카", bjd_code: MAPO_BJD, lat: 33.0, lng: 127.0 }), // 0.625
    ];
    const s = newStats();
    const r = matchPresaleToApt(row, apts, undefined, s);
    expect(r).toBeNull();
    expect(s.nameWeak).toBe(1);
    expect(s.blocked?.reason).toBe("이름약함");
    expect(s.blocked?.name).toBe("가나다라마바자차");
    expect(s.blocked?.sim).toBeCloseTo(0.75, 3);
  });

  it("게이트가 유사도 더 높은 후보(차수 충돌)를 버리고 다른 정상 후보를 고른다", () => {
    const row = gate579Row({ name: "관저푸르지오센트럴파크2단지", address: MAPO, bjd: MAPO_BJD });
    const apts = [
      createApartment({ id: "ah-2025000010", name: "관저 푸르지오 센트럴파크 1단지", bjd_code: MAPO_BJD, lat: 33.0, lng: 127.0 }),       // 0.92, 1단지
      createApartment({ id: "ah-2025000011", name: "관저 푸르지오 센트럴파크 2단지 아파트", bjd_code: MAPO_BJD, lat: 33.0, lng: 127.0 }), // 0.90, 2단지
    ];
    const s = newStats();
    const r = matchPresaleToApt(row, apts, undefined, s);
    expect(r?.apartment.id).toBe("ah-2025000011");
    expect(r?.tier).toBe(2);
    expect(s.phaseConflict).toBe(1);
    expect(s.blocked?.name).toBe("관저 푸르지오 센트럴파크 1단지");
    expect(s.blocked?.sim).toBeGreaterThan(0.9);
  });

  it("blocked 는 호출마다 null 로 다시 시작한다(앞 공고의 차단이 다음 공고 로그로 새지 않는다)", () => {
    const s = newStats();
    const bad = tier2("둔산엘리프더센트럴", "둔산 더샵 엘리프");
    matchPresaleToApt(bad.row, bad.apts, undefined, s);
    expect(s.blocked).not.toBeNull();
    const ok = tier2("남울산노르웨이숲", "남울산 노르웨이숲(조합원 취소분)");
    expect(matchPresaleToApt(ok.row, ok.apts, undefined, s)?.tier).toBe(2);
    expect(s.blocked).toBeNull();
    expect(s.nameWeak).toBe(1); // 누적 카운터는 그대로
  });

  it("1순위(번호 일치)는 게이트를 거치지 않는다(무변경)", () => {
    const row = gate579Row({ name: "래미안센트리폴3BL", address: MAPO, bjd: MAPO_BJD });
    const apts = [createApartment({ id: "ah-2025000020", name: "래미안 센트리폴(1BL)", naver_presale_no: row.naver_presale_no })];
    const s = newStats();
    expect(matchPresaleToApt(row, apts, undefined, s)?.tier).toBe(1);
    expect(s.phaseConflict).toBe(0);
  });

  it("[매칭] 로그 줄·matchStats 초기값·이름 게이트 차단 로그(소스 확인)", () => {
    const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
    expect(src).toMatch(
      /const matchStats = \{ gateBlocked: 0, apSkipped: 0, leaseMismatch: 0, idHealed: 0, phaseConflict: 0, nameWeak: 0, tier1Blocked: 0, blocked: null \}/,
    );
    expect(src).toMatch(/id복원=\$\{matchStats\.idHealed\} 차수충돌=\$\{matchStats\.phaseConflict\} 이름약함=\$\{matchStats\.nameWeak\} 번호일치시군구차단=\$\{matchStats\.tier1Blocked\}`\)/);
    expect(src).toMatch(
      /const match = matchPresaleToApt\(row, apts, aptIndexes, matchStats\);\s*if \(matchStats\.blocked\) \{\s*const b = matchStats\.blocked;\s*const outcome = match \? `tier\$\{match\.tier\} \$\{match\.apartment\.id\}` : "매칭없음";\s*log\(PHASE, `  ⚠ 이름 게이트 차단: \$\{row\._name\} → \$\{b\.name\} \(tier=\$\{b\.tier\} sim=\$\{b\.sim\.toFixed\(2\)\} 이유=\$\{b\.reason\}\) 결과=\$\{outcome\}`\);/,
    );
  });
});

describe("sameDistrict — 게이트·정리 도구 공용 시군구 판정 (세션578)", () => {
  it("한 낱말 시 ↔ 두 낱말 '시 구' — 첫 낱말 일치면 참", () => {
    expect(sameDistrict("충북", "청주시", "청주시 서원구")).toBe(true);
  });
  it("둘 다 두 낱말 — 전체가 달라야 거짓", () => {
    expect(sameDistrict("경기", "수원시 권선구", "수원시 영통구")).toBe(false);
    expect(sameDistrict("경기", "용인시 처인구", "용인시  처인구")).toBe(true);
  });
  it("세종은 gu 가 없어도 참", () => {
    expect(sameDistrict("세종", null, null)).toBe(true);
  });
  it("한쪽이 비면 거짓", () => {
    expect(sameDistrict("서울", "강남구", null)).toBe(false);
    expect(sameDistrict("서울", "", "강남구")).toBe(false);
  });
  it("같은 한 낱말 구는 참, 다른 구는 거짓", () => {
    expect(sameDistrict("대구", "남구", "남구")).toBe(true);
    expect(sameDistrict("대구", "남구", "북구")).toBe(false);
  });
});

// ── parsePresaleAddress 특수 주소 ────────────────────────────

describe("parsePresaleAddress 특수 주소", () => {
  // 세종특별자치시
  it("세종특별자치시를 정확히 파싱한다", () => {
    const result = parsePresaleAddress("세종특별자치시 어진동 123");
    expect(result?.region).toBe("세종");
  });

  // 제주특별자치도
  it("제주특별자치도를 정확히 파싱한다", () => {
    const result = parsePresaleAddress("제주특별자치도 제주시 연동 456");
    expect(result?.region).toBe("제주");
  });
});

// ── parsePresaleAddress — "…지구" 는 시군구가 아니다 (세션578 검사관) ──
// 옛 코드는 주소의 아무 토큰 중 "구"로 끝나는 첫 것을 gu 로 잡아 사업지구 이름이 시군구가 됐고,
// 시군구 게이트가 그 가짜 gu 로 정당한 매칭을 끊었다. 후보는 시도 뒤 두 토큰, "지구" 제외.

describe("parsePresaleAddress — 사업지구 이름을 시군구로 읽지 않는다 (세션578)", () => {
  it("고덕국제화계획지구 → gu 평택시", () => {
    expect(parsePresaleAddress("경기도 평택시 고덕국제화계획지구 A-49블록")).toEqual({ region: "경기", gu: "평택시", dong: null });
  });
  it("탕정지구 → gu 아산시 · dong 탕정면(기존 판정 그대로)", () => {
    expect(parsePresaleAddress("충청남도 아산시 탕정면 탕정지구 2-A1블록")).toEqual({ region: "충남", gu: "아산시", dong: "탕정면" });
  });
  it("운정3지구 → gu 파주시", () => {
    expect(parsePresaleAddress("경기도 파주시 운정3지구 A23블록")).toEqual({ region: "경기", gu: "파주시", dong: null });
  });
  it("일광지구 → gu 기장군 · dong 일광면(기존 판정 그대로)", () => {
    expect(parsePresaleAddress("부산광역시 기장군 일광면 일광지구 B5블록")).toEqual({ region: "부산", gu: "기장군", dong: "일광면" });
  });
  it("시 바로 뒤 \"N공구\" 는 시군구가 아니다 → gu 평택시", () => {
    expect(parsePresaleAddress("경기도 평택시 1공구 A블록")).toEqual({ region: "경기", gu: "평택시", dong: null });
  });
  it("구 뒤의 공구는 그대로 두고 구가 이긴다(연수구 송도동 6공구 → 연수구)", () => {
    expect(parsePresaleAddress("인천광역시 연수구 송도동 6공구").gu).toBe("연수구");
  });
  it("진짜 구인 \"수지구\"(…지구)는 시군구 표에 있어 구로 읽힌다(용인시 수지구)", () => {
    const r = parsePresaleAddress("경기도 용인시 수지구 풍덕천동 1");
    expect(r).toEqual({ region: "경기", gu: "수지구", dong: "풍덕천동" });
  });
  it("표에 없는 사업지구는 여전히 제외된다(고덕국제화계획지구 → 평택시)", () => {
    expect(parsePresaleAddress("경기도 평택시 고덕국제화계획지구 A-49블록").gu).toBe("평택시");
  });
  it("시 다음 일반구는 그대로 구가 이긴다(성남시 분당구 → 분당구)", () => {
    expect(parsePresaleAddress("경기도 성남시 분당구 야탑동").gu).toBe("분당구");
  });
  it("게이트: 사업지구 주소의 분양이 같은 시(평택시) 단지에 매칭된다", () => {
    const row = toPresaleRow(createComplexResponse({ build_nm: "고덕자이센트로" }), null, createListItem());
    row._name = "고덕자이센트로";
    row._enrich = /** @type {any} */ ({ lat: null, lng: null, bjd_code: null, address: "경기도 평택시 고덕국제화계획지구 A-49블록" });
    const apts = [createApartment({ id: "pt", name: "고덕자이센트로", region: "경기", gu: "평택시", bjd_code: "1", lat: 33.0, lng: 127.0 })];
    expect(matchPresaleToApt(row, apts)?.apartment.id).toBe("pt");
  });
});

// ── toPresaleRow 충돌 필드 우선순위 ──────────────────────────

describe("toPresaleRow 필드 충돌", () => {
  // complex와 detail 모두 dong_cnt 값이 있을 때 complex 우선
  it("complex↔detail 충돌 시 complex 값을 우선한다", () => {
    const complex = createComplexResponse({ dong_cnt: 5, parking_cnt: 200 });
    const detail = { dong_cnt: 3, parking_cnt: 150, inquiry_tel: "02-1234-5678" };
    const row = toPresaleRow(complex, detail, createListItem());

    // complex 우선 (presale_buildings = complex.dong_cnt ?? detail.dong_cnt)
    expect(row.presale_buildings).toBe(5);
    expect(row.presale_parking).toBe(200);
    // detail fallback (complex에 sell_office_phone 없으면 detail.inquiry_tel)
    expect(row.presale_inquiry).toBe("02-1234-5678");
  });
});

// ── extractPresaleFields ─────────────────────────────────────

describe("extractPresaleFields", () => {
  // presale_* 및 naver_presale_* 필드만 추출하고 _enrich/_name 제외
  it("presale/naver_presale 필드 21개만 추출하고 메타데이터를 제외한다", () => {
    const row = toPresaleRow(createComplexResponse(), null, createListItem());
    row._name = "테스트아파트";
    const picked = extractPresaleFields(row);

    // presale_* + naver_presale_* 키만 존재
    const keys = Object.keys(picked);
    expect(keys.every(k => k.startsWith("presale_") || k.startsWith("naver_presale"))).toBe(true);
    // _enrich, _name 미포함
    expect(picked._enrich).toBeUndefined();
    expect(picked._name).toBeUndefined();
    // 최소 19개 presale 필드 + 2 naver_presale
    expect(keys.length).toBeGreaterThanOrEqual(19);
  });
});

// ── buildNewApartment ────────────────────────────────────────

describe("buildNewApartment", () => {
  // ID 형식 검증: ap-{presaleNo}
  it("ID가 ap-{presaleNo} 형식이다", () => {
    const complex = createComplexResponse();
    const row = toPresaleRow(complex, null, createListItem());
    row._name = complex.build_nm;
    const apt = buildNewApartment(row, complex, "서울");

    expect(apt.id).toBe("ap-6025041");
    expect(apt.id).toMatch(/^ap-\d+$/);
  });

  // unit_source = "naver_presale"
  it("unit_source가 naver_presale이다", () => {
    const complex = createComplexResponse();
    const row = toPresaleRow(complex, null, createListItem());
    row._name = complex.build_nm;
    const apt = buildNewApartment(row, complex, "서울");

    expect(apt.unit_source).toBe("naver_presale");
    expect(apt.name).toBe("테스트아파트");
    expect(apt.units).toBe(300);
  });

  // 세션582: 기존 세종 42행이 전부 gu=null — 새 행도 맞춘다. 주소 표기는 네이버 실측("세종시 세종시 합강동").
  it("세종 주소 → gu 는 null, 비세종 주소 → gu 는 그대로 채워진다 (세션582)", () => {
    const sj = createComplexResponse({ address: "세종시 세종시 합강동", build_nm: "세종5-1양우내안애아스펜" });
    const sjRow = toPresaleRow(sj, null, createListItem());
    sjRow._name = sj.build_nm;
    const sjApt = buildNewApartment(sjRow, sj, null);
    expect(sjApt.region).toBe("세종");
    expect(sjApt.gu).toBeNull();

    const seoul = createComplexResponse();
    const seoulRow = toPresaleRow(seoul, null, createListItem());
    seoulRow._name = seoul.build_nm;
    expect(buildNewApartment(seoulRow, seoul, "서울").gu).toBe("마포구");
  });
});

// ── dedupUpdateRows (세션 495) ────────────────────────────────
describe("dedupUpdateRows — 공고 N건 → 단지 M건", () => {
  it("같은 아파트에 붙은 여러 공고를 한 행으로 합친다", () => {
    const rows = dedupUpdateRows([
      { id: "ap-1", presale_stage: "1차" },
      { id: "ap-2", presale_stage: "1차" },
      { id: "ap-1", presale_stage: "2차" },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.id)).toEqual(["ap-1", "ap-2"]);
  });

  it("마지막 공고 값이 이긴다 (순차 UPDATE 의 최종 상태와 동일)", () => {
    const rows = dedupUpdateRows([
      { id: "ap-1", presale_stage: "1차", presale_pp: 1000 },
      { id: "ap-1", presale_stage: "2차", presale_pp: 2000 },
    ]);
    expect(rows[0].presale_stage).toBe("2차");
    expect(rows[0].presale_pp).toBe(2000);
  });

  it("앞 공고만 채운 enrichment 는 살아남는다 (필드 단위 병합 — 통째 교체면 사라짐)", () => {
    const rows = dedupUpdateRows([
      { id: "ap-1", presale_stage: "1차", units: 300, builder: "GS건설" },
      { id: "ap-1", presale_stage: "2차" },
    ]);
    expect(rows[0].units).toBe(300);
    expect(rows[0].builder).toBe("GS건설");
    expect(rows[0].presale_stage).toBe("2차");
  });

  it("중복이 없으면 입력을 그대로 돌려준다", () => {
    const input = [{ id: "ap-1" }, { id: "ap-2" }, { id: "ap-3" }];
    expect(dedupUpdateRows(input)).toHaveLength(3);
  });

  it("빈 입력은 빈 배열", () => {
    expect(dedupUpdateRows([])).toEqual([]);
  });
});

describe("main 이 dedup 한 목록으로 UPDATE 하고 공고/단지를 나눠 찍는다 (세션 495)", () => {
  // main() 은 export 되지 않아 배선을 소스로 확인한다.
  // ⚠️ 좌변 고정 + 주석 제거 사본 — 선언부·주석 매칭 함정 차단.
  const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));

  it("dedupUpdateRows 결과를 변수로 받는다", () => {
    expect(src).toMatch(/const\s+dedupedUpdates\s*=\s*dedupUpdateRows\(\s*updateRows\s*\)/);
  });

  it("UPDATE 루프가 dedup 한 목록을 돈다 (원본 updateRows 를 돌면 단지당 여러 번 쏨)", () => {
    expect(src).toMatch(/for\s*\(\s*const\s+row\s+of\s+dedupedUpdates\s*\)/);
  });

  it("로그에 공고 수와 단지 수가 둘 다 찍힌다", () => {
    expect(src).toMatch(/공고\s*\$\{updateRows\.length\}건\s*\/\s*단지\s*\$\{dedupedUpdates\.length\}건/);
  });
});

describe("parsePresaleCompletion — 잘린 completion 재발 차단 (세션530)", () => {
  // ⚠️ 뮤테이션 대상: 아래 세 방어선을 하나씩 지우면 각각 red 여야 한다.
  //    ① 정규식을 옛 `replace(/[-./]/g,"").slice(0,6)` 로 되돌리기
  //    ② 월 범위(1~12) 검사 제거   ③ 연 범위(1900~2100) 검사 제거
  it("정상 꼴은 YYYYMM 으로 정규화", () => {
    expect(parsePresaleCompletion("2026.06")).toBe("202606");
    expect(parsePresaleCompletion("2026-06")).toBe("202606");
    expect(parsePresaleCompletion("202606")).toBe("202606");
    expect(parsePresaleCompletion("2029-12")).toBe("202912");
  });

  it("앞뒤 공백·회차 접두사가 붙어도 날짜만 뽑는다", () => {
    expect(parsePresaleCompletion("  2026.06  ")).toBe("202606");
    // 옛 코드는 "[1회]2026.06" → "[1회]20" 으로 잘라 저장했다
    expect(parsePresaleCompletion("[1회]2026.06")).toBe("202606");
  });

  it("월을 알 수 없으면 자르지 않고 null — 옛 코드가 '2030 미' 를 만든 자리", () => {
    expect(parsePresaleCompletion("2030 미정")).toBeNull();
    expect(parsePresaleCompletion("2029 미정")).toBeNull();
    expect(parsePresaleCompletion("2031 미정")).toBeNull();
    expect(parsePresaleCompletion("미정")).toBeNull();
  });

  it("월 범위(01~12) 밖은 null", () => {
    expect(parsePresaleCompletion("202600")).toBeNull();
    expect(parsePresaleCompletion("202613")).toBeNull();
    expect(parsePresaleCompletion("202699")).toBeNull();
  });

  it("연 범위(1900~2100) 밖은 null", () => {
    expect(parsePresaleCompletion("189912")).toBeNull();
    expect(parsePresaleCompletion("210101")).toBeNull();
  });

  it("빈값·비문자열은 null", () => {
    expect(parsePresaleCompletion(null)).toBeNull();
    expect(parsePresaleCompletion(undefined)).toBeNull();
    expect(parsePresaleCompletion("")).toBeNull();
    expect(parsePresaleCompletion(202606)).toBeNull();
  });
});

describe("isCompletionYm — completion 규약 판정", () => {
  it("YYYYMM 만 참", () => {
    expect(isCompletionYm("202501")).toBe(true);
    expect(isCompletionYm("189912")).toBe(true); // 규약 판정이지 값 검증이 아니다
  });
  it("규약을 어긴 값·비문자열은 거짓 (동결 해제 판정의 근거)", () => {
    expect(isCompletionYm("2030 미")).toBe(false);
    expect(isCompletionYm("[1회]20")).toBe(false);
    expect(isCompletionYm("미정")).toBe(false);
    expect(isCompletionYm("2025-06-01")).toBe(false);
    expect(isCompletionYm("2025061")).toBe(false);
    expect(isCompletionYm(null)).toBe(false);
    expect(isCompletionYm(202501)).toBe(false);
  });
});

describe("completion 은 규약을 어긴 값도 갱신 대상 — 동결 해제 배선 (세션530)", () => {
  // main()·toPresaleRow 안 배선이라 소스로 확인한다.
  // ⚠️ 좌변 고정 + 주석 제거 사본 — 선언부·주석 매칭 함정 차단.
  const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));

  it("enrich.completion 은 검증 파서를 거쳐 만들어진다 (옛 slice(0,6) 금지)", () => {
    expect(src).toMatch(/completion:\s*parsePresaleCompletion\(\s*complex\?\.mvi_date\s*\)/);
    expect(src).not.toMatch(/mvi_date\.replace\([^)]*\)\.slice\(\s*0\s*,\s*6\s*\)/);
  });

  it("기존 값이 규약을 어기면 갱신한다 (NULL 일 때만 갱신하던 동결 해제)", () => {
    expect(src).toMatch(
      /if\s*\(\s*!isCompletionYm\(\s*match\.apartment\.completion\s*\)\s*&&\s*enrich\.completion\s*\)\s*update\.completion\s*=/,
    );
    // 옛 조건이 남아 있으면 잘린 값이 다시 영구 동결된다
    expect(src).not.toMatch(/if\s*\(\s*!match\.apartment\.completion\s*&&\s*enrich\.completion\s*\)/);
  });

  it("정상 YYYYMM 은 건드리지 않는다 (무조건 덮어쓰기가 아님)", () => {
    // 조건 없이 대입하면 presale_move_in 과 어긋난 236건까지 통째로 덮인다
    expect(src).not.toMatch(/^\s*update\.completion\s*=\s*enrich\.completion;\s*$/m);
  });
});

// ── pickScaleArea + 면적 배선 (세션531) ─────────────────────────
//
// 왜 이 가드가 필요한가: `presale_min` 가격 행의 `area` 가 null 이면 그 단지는 평형별 실거래
// 버킷 경로를 못 타고 "구 전체 거래 중위 총액"과 비교되는 폴백으로 떨어진다. 그러면 괴리도가
// "비싼가"가 아니라 **"큰가"** 를 잰다(대조 실험: 면적↔괴리도 상관 버킷 −0.097 vs 폴백 −0.699).
describe("pickScaleArea — 최저 분양가 주택형의 전용면적", () => {
  /** @param {number} area @param {number} price @param {number} supp */
  const T = (area, price, supp) => ({ use_area_size: area, supp_price: price, supp_size: supp });

  it("가장 싼 주택형의 전용·공급 면적을 고른다", () => {
    // ⚠️ 면적 오름차순이 아니라 **분양가** 오름차순이어야 한다. 저장되는 price 가 min_price 라
    //    면적도 같은 주택형 것이어야 짝이 맞는다.
    const got = pickScaleArea([T(84.9, 500000000, 112.3), T(59.9, 380000000, 79.1), T(74.8, 440000000, 101.0)]);
    expect(got).toEqual({ area: 59.9, supplyArea: 79.1 });
  });

  it("면적이 더 작아도 더 비싸면 고르지 않는다 (면적 최소 아님)", () => {
    const got = pickScaleArea([T(49.5, 600000000, 66.0), T(84.9, 300000000, 112.3)]);
    expect(got?.area).toBe(84.9);
  });

  it("상식 범위 밖 전용면적은 버린다 (계약면적 오입력 차단)", () => {
    // 실제 응답에 276.55·291.13 처럼 계약면적으로 보이는 값이 섞여 온다.
    const got = pickScaleArea([T(276.55, 100000000, 300), T(84.9, 500000000, 112.3)]);
    expect(got?.area).toBe(84.9);
  });

  it("분양가가 없는 행은 후보에서 뺀다 (임대·보증금형)", () => {
    const got = pickScaleArea([T(59.9, 0, 79.1), T(84.9, 500000000, 112.3)]);
    expect(got?.area).toBe(84.9);
  });

  it("쓸 수 있는 행이 없으면 null — 지어내지 않는다", () => {
    expect(pickScaleArea([])).toBeNull();
    expect(pickScaleArea(null)).toBeNull();
    expect(pickScaleArea(undefined)).toBeNull();
    expect(pickScaleArea([T(0, 500000000, 0), T(9999, 400000000, 0)])).toBeNull();
    // 배열 안에 객체가 아닌 값이 섞여 와도 죽지 않는다 (런타임 강건성 — 시그니처 밖 입력이라 cast)
    expect(pickScaleArea(/** @type {any} */ ([null, "x", 3]))).toBeNull();
  });

  it("공급면적이 없으면 supplyArea 만 null (전용은 살린다)", () => {
    expect(pickScaleArea([T(59.9, 380000000, 0)])).toEqual({ area: 59.9, supplyArea: null });
  });
});

describe("toPresalePriceRow — 면적 전달", () => {
  it("areaInfo 를 주면 area·supply_area 에 담는다", () => {
    const row = toPresalePriceRow({ min_price: 461000000 }, "apt-1", { area: 59.9, supplyArea: 79.1 });
    expect(row).toMatchObject({ price: 46100, area: 59.9, supply_area: 79.1 });
  });

  it("areaInfo 를 안 주면 옛 동작 그대로 null (호출처 점진 이전 가능)", () => {
    const row = toPresalePriceRow({ min_price: 461000000 }, "apt-1");
    expect(row).toMatchObject({ area: null, supply_area: null });
  });
});

describe("면적 배선 — main() 안이라 소스로 확인 (세션531)", () => {
  // ⚠️ 좌변 고정 + 주석 제거 사본 — 선언부·주석 매칭 함정 차단
  //    (.claude/rules/meta/guards-must-be-mutation-tested.md §"소스 grep 가드").
  const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));

  it("가격 행을 만드는 두 자리 모두 면적을 넘긴다", () => {
    // 한 자리만 넘기면 신규 단지(또는 기존 단지)만 면적을 얻어 절반이 남는다.
    const calls = src.match(/toPresalePriceRow\(\s*complexData\s*,\s*[A-Za-z.]+\s*,\s*areaInfo\s*\)/g) ?? [];
    expect(calls.length).toBe(2);
    // 인자 2개짜리 옛 호출이 남아 있으면 그 자리는 면적을 잃는다
    expect(src).not.toMatch(/toPresalePriceRow\(\s*complexData\s*,\s*[A-Za-z.]+\s*\)/);
  });

  it("이월표를 고유키 커서로 훑는다 (무정렬 range 금지)", () => {
    // prices 는 7,886행 — 무정렬 .range() 반복은 에러 없이 행을 잃는다
    expect(src).toMatch(/from\("prices"\)[\s\S]{0,160}?\.order\(\s*"id"\s*,\s*\{\s*ascending:\s*true\s*\}\s*\)/);
  });

  it("면적을 못 구하면 옛 값을 이월한다 (새 행이 옛 행을 덮지 않게)", () => {
    // latest_prices 는 presale_% 중 recorded_at 이 가장 늦은 행을 고른다. 이월이 없으면
    // 면적 없는 오늘 행이 어제의 면적 있는 행을 덮어 화면에서 면적이 사라진다.
    expect(src).toMatch(/return\s+picked\s*\?\?\s*knownArea\.get\(\s*aptId\s*\)\s*\?\?\s*null/);
  });

  it("이미 아는 단지는 요청을 건너뛴다 (--refresh-area 면 예외)", () => {
    expect(src).toMatch(/if\s*\(\s*!refreshArea\s*\)/);
    expect(src).toMatch(/const\s+refreshArea\s*=\s*args\.includes\(\s*"--refresh-area"\s*\)/);
  });

  it("scale 엔드포인트를 부른다", () => {
    expect(src).toMatch(/presalePost\(\s*"\/api\/complex\/scale"/);
  });
});

// ── 전남광주통합특별시 (2026-07-01) — 세션545 ─────────────────
//
// ⚠️ 회귀 가드의 핵심은 **경기 광주시**다. 옛 코드는 `address.includes(full)` 로 주소 전체를
// 훑었고 `REGION_MAP` 키에 약칭("광주")이 있어서 `"경기도 광주시 양벌동"` 이 광주광역시로
// 붙었다(실측 5곳). 시도는 **첫 토큰**이 결정한다.
describe("parsePresaleAddress — 통합 시도 · 경기 광주시 (세션545)", () => {
  it("경기도 광주시 양벌동 → 경기 (오라벨 회귀 가드)", () => {
    const r = parsePresaleAddress("경기도 광주시 양벌동");
    expect(r.region).toBe("경기");
    expect(r.gu).toBe("광주시");
  });

  it("경기도 광주시 태전동 → 경기", () => {
    expect(parsePresaleAddress("경기도 광주시 태전동").region).toBe("경기");
  });

  it("전남광주통합특별시 순천시 서면 선평리 → 전남", () => {
    const r = parsePresaleAddress("전남광주통합특별시 순천시 서면 선평리");
    expect(r.region).toBe("전남");
    expect(r.gu).toBe("순천시");
  });

  it("전남광주통합특별시 북구 월출동 → 광주", () => {
    const r = parsePresaleAddress("전남광주통합특별시 북구 월출동");
    expect(r.region).toBe("광주");
    expect(r.gu).toBe("북구");
  });

  it("광주광역시 서구 화정동 → 광주 (기존 표기 회귀 없음)", () => {
    expect(parsePresaleAddress("광주광역시 서구 화정동").region).toBe("광주");
  });

  it("전라남도 여수시 → 전남 (기존 표기 회귀 없음)", () => {
    expect(parsePresaleAddress("전라남도 여수시 학동").region).toBe("전남");
  });
});

describe("buildCortarQueries — 같은 cortarNo 는 한 번만 (세션545)", () => {
  it("광주·전남이 한 항목으로 접히고 region 은 null (시도만으론 못 가른다)", () => {
    const qs = buildCortarQueries(["광주", "전남"]);
    expect(qs).toHaveLength(1);
    expect(qs[0].cortarNo).toBe("1200000000");
    expect(qs[0].region).toBeNull();
    expect(qs[0].regions.sort()).toEqual(["광주", "전남"]);
  });

  it("코드를 혼자 쓰는 지역은 region 이 남는다", () => {
    const qs = buildCortarQueries(["서울"]);
    expect(qs).toEqual([{ cortarNo: "1100000000", region: "서울", regions: ["서울"] }]);
  });

  it("전 지역을 돌면 17개가 아니라 16번 조회한다 (중복 1건 접힘)", () => {
    const src = readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8");
    const block = src.match(/const REGION_CORTAR = \{([\s\S]*?)\};/);
    expect(block).toBeTruthy();
    const body = block?.[1] ?? "";
    // 광주·전남이 같은 코드를 쓰는지 소스에서 직접 확인 (표를 테스트에 복사하지 않는다)
    expect(body).toMatch(/"광주": "1200000000"/);
    expect(body).toMatch(/"전남": "1200000000"/);
    const regions = [...body.matchAll(/"([가-힣]+)":/g)].map((m) => m[1]);
    expect(regions).toHaveLength(17);
    expect(buildCortarQueries(regions)).toHaveLength(16);
  });

  it("알 수 없는 지역은 조용히 빠진다", () => {
    expect(buildCortarQueries(["없는지역"])).toEqual([]);
  });

  // ⚠️ 공유 판정은 **요청 목록이 아니라 표 전체**로 한다. 한쪽만 요청해도 그 코드는 여전히
  //    두 지역이 쓰는 코드라, region 을 남기면 그 코드가 실어 온 반대편 단지가
  //    `buildNewApartment` 의 `region ?? regionFallback` 폴백으로 통째로 오라벨된다.
  it("★ --region=광주 처럼 한쪽만 돌려도 공유 코드면 region 은 null", () => {
    expect(buildCortarQueries(["광주"])).toEqual([
      { cortarNo: "1200000000", region: null, regions: ["광주"] },
    ]);
    expect(buildCortarQueries(["전남"])).toEqual([
      { cortarNo: "1200000000", region: null, regions: ["전남"] },
    ]);
  });

  it("단독 코드는 한쪽만 돌려도 region 이 남는다 (회귀 가드)", () => {
    expect(buildCortarQueries(["서울"])).toEqual([
      { cortarNo: "1100000000", region: "서울", regions: ["서울"] },
    ]);
  });

  // 세션582 실측(2026-09-27): 네이버 분양 목록 3611000000(행안부 인구 API 코드) = 0건 · 3600000000 = 7건
  //   (양성 대조 제주 5000000000 = 10건). naver-collect.py:83 도 "3600000000".
  it("★ 세종은 3600000000 (세션582 — 3611000000 은 행안부 코드라 분양 목록 0건)", () => {
    expect(buildCortarQueries(["세종"])).toEqual([
      { cortarNo: "3600000000", region: "세종", regions: ["세종"] },
    ]);
  });
});

// ── 목록 밖 임대 모양 유형 경고 (세션582, BACKLOG A-13 🟢) ──────
// 세션582 실측: DB presale_type 13종 중 LEASE_PRESALE_TYPES 밖 임대 모양 0종·0행 — "공공임대20년" 은 목록에 없는 가상의 새 유형.
// (옛 예시 "공공임대10년" 은 2026-12-14 회차에 실제로 나타나 12-15 목록에 들어갔다 — 예시는 아직 없는 이름으로.)
import { isUnlistedLeaseLikeType } from "./naver-presale.mjs";

describe("isUnlistedLeaseLikeType — 목록 밖 임대 모양 유형 (세션582)", () => {
  it("목록 밖 + 임대 낱말 → true", () => {
    expect(isUnlistedLeaseLikeType("공공임대20년")).toBe(true);
  });
  it("공공임대10년은 이제 목록 안 → false (2026-12-15 추가)", () => {
    expect(isUnlistedLeaseLikeType("공공임대10년")).toBe(false);
  });
  it("목록 안(국민임대) → false — 이미 임대로 분류된다", () => {
    expect(isUnlistedLeaseLikeType("국민임대")).toBe(false);
  });
  it("분양 유형(민간분양) → false", () => {
    expect(isUnlistedLeaseLikeType("민간분양")).toBe(false);
  });
  it("null·빈 문자열 → false", () => {
    expect(isUnlistedLeaseLikeType(null)).toBe(false);
    expect(isUnlistedLeaseLikeType("")).toBe(false);
  });
  it("main 이 회차당 한 번만 경고한다(소스 배선)", () => {
    const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
    expect(src).toContain("warnedLeaseTypes");
    expect(src).toMatch(/isUnlistedLeaseLikeType\(sclass\) && !warnedLeaseTypes\.has\(sclass\)/);
    expect(src).toMatch(/warnedLeaseTypes\.add\(sclass\)/);
  });
});

// ── region NOT NULL 가드 (세션545 라운드2) ────────────────────
//
// 공유 cortarNo 항목은 `_region` 이 null 이라, 주소가 없거나 안 읽히면 신규 행의 region 이
// null 로 나온다. `apartments.region` 은 NOT NULL 이므로 그 한 행이 배치(최대 500건) upsert 를
// 실패시키고, `upsertBatch` 는 429 가 아닌 오류면 그 배치를 한 행씩 다시 시도한다(세션582 원문 확인) —
// 멀쩡한 행은 살지만 500행을 하나씩 다시 보내고 오류 로그가 남는다. 그래서 미리 접는다.
describe("신규 생성 — region null 행은 배치에 넣지 않는다 (세션545)", () => {
  it("주소를 못 읽고 폴백도 null 이면 buildNewApartment 의 region 이 null 이다 (가드가 필요한 이유)", () => {
    const row = {
      naver_presale_no: "9999",
      _enrich: { lat: null, lng: null, builder: null, completion: null, bjd_code: null },
    };
    const apt = buildNewApartment(
      /** @type {any} */ (row),
      /** @type {any} */ ({ address: null, build_nm: "주소없는단지" }),
      null,
    );
    expect(apt.region).toBeNull();
  });

  it("★ main 이 그 행을 insertRows 에 넣지 않고 카운트한다 (소스 배선)", () => {
    const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
    // 검사 대상이 주석 제거 후에도 남아 있는지 먼저 확인 (스트리퍼 자체 점검)
    expect(src).toContain("regionUnresolved");
    expect(src).toContain("insertRows.push(newApt)");
    // 가드가 push 앞에 있고, 바로 다음 줄에서 카운트한다
    expect(src).toMatch(/if \(!?\w+\.region\b[^\n]*\r?\n[^\n]*regionUnresolved/);
    // 카운트가 요약 로그에 실린다 (조용히 사라지지 않는다)
    expect(src).toMatch(/\[매칭\][^\n]*regionUnresolved/);
  });

  it("★ --region 필터가 주소로 가른 지역과 대조해 건너뛴다 (소스 배선)", () => {
    const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
    expect(src).toContain("regionFiltered");
    expect(src).toMatch(/if \(regionFilter\) \{[\s\S]{0,400}?parsePresaleAddress\(/);
    expect(src).toMatch(/!==\s*regionFilter[^\n]*\r?\n[^\n]*regionFiltered/);
    expect(src).toMatch(/\[매칭\][^\n]*regionFiltered/);
    // ★ 못 가른 항목(null)까지 거르면 --region 모드에서 기존 단지 갱신이 통째로 사라진다(2차 리뷰 NEW-2).
    //   조건에 `resolvedRegion != null` 이 함께 있어야 한다 — 빼면 red.
    expect(src).toMatch(/resolvedRegion != null && resolvedRegion !== regionFilter/);
  });
});

// ── 기존 아파트 로드 전량 (세션545 FIX 9) ──────────────────────
//
// 옛 `.range(0, 9999)` 단발 조회는 PostgREST max-rows 에 1,000행에서 잘려(2026-09-10 실측
// "기존 아파트 1000건 로드" / 실제 3,044곳) 나머지 2,000여 곳이 매칭 후보에서 빠졌다 —
// 이미 있는 ah-* 옆에 ap-* 가 새로 생기는 중복 통로. 고유키(id) 커서 전량 조회로 고정한다.
describe("기존 아파트 로드 — selectAll(id 커서) 전량 (세션545)", () => {
  const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
  it("단발 .range(0, 9999) 가 남아 있지 않다", () => {
    expect(src).not.toMatch(/\.range\(0,\s*9999\)/);
  });
  it("apartments 로드가 selectAll(…, sb, \"id\") 로 배선돼 있다", () => {
    expect(src).toMatch(
      /apts = [\s\S]{0,200}?selectAll\(\s*\(s\) => s\.from\("apartments"\)[\s\S]{0,400}?,\s*sb,\s*"id",?\s*\)/,
    );
  });
});

describe("describeComplexFailure — 실패 단지 로그 (세션571)", () => {
  it("이름 있음 → no·seq·단지 이름", () => {
    expect(describeComplexFailure(12345, 2, { preSaleComplexName: "남악 오룡 시티" })).toBe(
      "단지 상세 응답 없음 — no=12345 seq=2 남악 오룡 시티",
    );
  });

  it("이름 없음 → '(이름 없음)'", () => {
    expect(describeComplexFailure("9", "1", {})).toBe("단지 상세 응답 없음 — no=9 seq=1 (이름 없음)");
    expect(describeComplexFailure("9", "1", null)).toBe("단지 상세 응답 없음 — no=9 seq=1 (이름 없음)");
  });

  it("소스 가드 — 실패 분기에서 [실패] 로그가 reporter.fail() 앞 200자 안에 있고 [실패 명단] 줄이 있다", () => {
    const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
    const anchor = src.indexOf("if (!complexData?.build_nm) {");
    expect(anchor, "실패 분기를 못 찾음").toBeGreaterThan(-1);
    const failAt = src.indexOf("reporter.fail()", anchor);
    expect(failAt).toBeGreaterThan(anchor);
    const window = src.slice(Math.max(anchor, failAt - 200), failAt);
    expect(window).toContain("describeComplexFailure(");
    expect(window).toContain("[실패] ");
    expect(src).toContain("[실패 명단]");
  });
});

describe("formatFailedComplexList — [실패 명단] 로그 상한 20 (세션572 G3)", () => {
  it("0건 → 빈 문자열(호출자가 그 경우 로그를 안 찍는 기존 동작 유지)", () => {
    expect(formatFailedComplexList([])).toBe("");
  });

  it("20건 → 전부 표시 + '…' 없음", () => {
    const entries = Array.from({ length: 20 }, (_, i) => `단지${i}`);
    const got = formatFailedComplexList(entries);
    expect(got).toBe(`[실패 명단] 20건: ${entries.join(" / ")}`);
    expect(got).not.toContain("…");
  });

  it("21건 → 앞 20건만 + ', …' 로 끝남", () => {
    const entries = Array.from({ length: 21 }, (_, i) => `단지${i}`);
    const got = formatFailedComplexList(entries);
    const shown = entries.slice(0, 20);
    expect(got).toBe(`[실패 명단] 21건: ${shown.join(" / ")}, …`);
  });
});

import { unitsFollowUpdate, applyUnitsFollow } from "./naver-presale.mjs";
describe("unitsFollowUpdate — 번호 주인 행의 네이버 총세대수 따라가기(세션635)", () => {
  it("주인 행 + naver_presale 출처 + 값 다름 → 따라간다", () => {
    expect(unitsFollowUpdate({ id: "ap-1", naver_presale_no: "1", units: 486, unit_source: "naver_presale" }, 638)).toEqual({ units: 638, unit_source: "naver_presale" });
  });
  it("값이 같으면 null", () => {
    expect(unitsFollowUpdate({ id: "ap-1", naver_presale_no: "1", units: 638, unit_source: "naver_presale" }, 638)).toBeNull();
  });
  it("주인이 아닌 행(ah-·남의 번호)은 null — 사람이 옮겨 적은 값·국토부 값을 덮지 않는다", () => {
    expect(unitsFollowUpdate({ id: "ah-7", naver_presale_no: "1", units: 100, unit_source: "naver_presale" }, 638)).toBeNull();
    expect(unitsFollowUpdate({ id: "ap-1", naver_presale_no: "1", units: 100, unit_source: "molit" }, 638)).toBeNull();
  });
  it("네이버 값이 없거나 1 이하면 null", () => {
    expect(unitsFollowUpdate({ id: "ap-1", naver_presale_no: "1", units: 486, unit_source: "naver_presale" }, null)).toBeNull();
    expect(unitsFollowUpdate({ id: "ap-1", naver_presale_no: "1", units: 486, unit_source: "naver_presale" }, 1)).toBeNull();
  });
  it("applyUnitsFollow — 인자 없이(followOn=false) 후보면 update 에 units 가 없고 후보 줄만, --follow-units 면 units·unit_source 가 들어간다", () => {
    const apt = { id: "ap-1", naver_presale_no: "1", units: 486, unit_source: "naver_presale" };
    /** @type {Record<string, unknown>} */
    const off = { id: "ap-1" };
    expect(applyUnitsFollow(off, apt, 638, false)).toBe("ap-1 486→638");
    expect(off).toEqual({ id: "ap-1" });
    /** @type {Record<string, unknown>} */
    const on = { id: "ap-1" };
    expect(applyUnitsFollow(on, apt, 638, true)).toBe("ap-1 486→638");
    expect(on).toEqual({ id: "ap-1", units: 638, unit_source: "naver_presale" });
    expect(applyUnitsFollow({ id: "ap-1" }, { ...apt, units: 638 }, 638, true)).toBeNull();
  });
});

import { unitsFillUpdate } from "./naver-presale.mjs";
describe("unitsFillUpdate — 빈 세대수를 네이버 총세대수로 채울 때 미분양률·출처(세션657)", () => {
  it("청약홈 출처 행은 미분양률을 같은 식으로 다시 낸다(세종 꼴: 미분양 1 / 세대수 1000 → 0.1)", () => {
    expect(unitsFillUpdate({ units: null, unsold: 1, unsold_source: "applyhome" }, 1000))
      .toEqual({ units: 1000, unit_source: "naver_presale", unsold_rate: 0.1 });
    expect(unitsFillUpdate({ units: null, unsold: 5, unsold_source: "applyhome" }, 233)?.unsold_rate).toBe(2.1);
    // 반올림 경계 — fix-units-from-plan.mjs:94 와 같은 Math.round(floor 면 66.6)
    expect(unitsFillUpdate({ units: null, unsold: 2, unsold_source: "applyhome" }, 3)?.unsold_rate).toBe(66.7);
  });
  it("KOSIS 출처 행은 미분양률을 건드리지 않는다(동래 꼴)", () => {
    expect(unitsFillUpdate({ units: null, unsold: 8, unsold_source: "kosis" }, 110))
      .toEqual({ units: 110, unit_source: "naver_presale" });
  });
  it("미분양이 빈칸이면 률 칸을 넣지 않는다", () => {
    expect(unitsFillUpdate({ units: null, unsold: null, unsold_source: "applyhome" }, 300))
      .toEqual({ units: 300, unit_source: "naver_presale" });
  });
  it("100% 초과는 null(clampUnsoldRate)", () => {
    expect(unitsFillUpdate({ units: null, unsold: 5, unsold_source: "applyhome" }, 2)?.unsold_rate).toBeNull();
  });
  it("세대수가 이미 있거나 네이버 값이 없으면 채우지 않는다(옛 조건 그대로)", () => {
    expect(unitsFillUpdate({ units: 486, unsold: 1, unsold_source: "applyhome" }, 638)).toBeNull();
    expect(unitsFillUpdate({ units: null, unsold: 1, unsold_source: "applyhome" }, null)).toBeNull();
    expect(unitsFillUpdate({ units: 0, unsold: 1, unsold_source: "applyhome" }, 0)).toBeNull();
  });
});

describe("빈 세대수 채움 배선 — 조회 칸·본체 연결 (세션657 검사관 🟡1)", () => {
  const src = stripComments(readFileSync(new URL("./naver-presale.mjs", import.meta.url), "utf8"));
  it("apartments 조회에 unsold·unsold_source 가 있다(없으면 률이 조용히 안 생김)", () => {
    expect(src).toMatch(/s\.from\("apartments"\)\s*\.select\("[^"]*unsold, unsold_source[^"]*"\)/);
  });
  it("채움 결과를 update 에 통째로 넣는다", () => {
    expect(src).toMatch(/const fill = unitsFillUpdate\(match\.apartment, enrich\.units\);\s*if \(fill\) Object\.assign\(update, fill\);/);
  });
});
