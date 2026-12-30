// @vitest-environment node
// @ts-check
/**
 * transport-tago.mjs 테스트 — 지하철역명/노선 추출, IC/KTX 필터, 증분 수집 로직
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

// 상한·만점 기준은 **소스에서 직접 읽는다**. 여기에 숫자를 적어두면 상수만 바꿔도 테스트가
// 따라오지 않아 "둘이 어긋난 채 초록불"이 된다. 정규식은 줄 시작·끝을 고정해 주석줄(`//`로
// 시작)에 걸리지 않게 한다 — [[guards-must-be-mutation-tested]] §"소스 grep 가드" 답습.
const COLLECTOR_SRC = readFileSync(new URL("./transport-tago.mjs", import.meta.url), "utf8");
const TIERS_SRC = readFileSync(
  new URL("../../src/constants/scoringTiers.ts", import.meta.url),
  "utf8"
);
const BUS_UNIQUE_CAP_EXPECTED = Number(
  COLLECTOR_SRC.match(/^const BUS_UNIQUE_CAP = (\d+);$/m)?.[1]
);
const FULL_BUS_ROUTES_EXPECTED = Number(
  TIERS_SRC.match(/^export const FULL_BUS_ROUTES = (\d+);$/m)?.[1]
);

// EUC-KR 로 인코딩된 CSV 원문(정류장번호,정류장명,위도,경도,정보수집일,모바일단축번호,도시코드,
// 도시명,관리도시명\nADB1,stop,36.1,128.1,2025-10-31,1,37040,city,BIS\n) 을 base64 로 고정한
// 픽스처. Node 내장 TextDecoder("euc-kr") 는 EUC-KR 디코딩을 문제없이 처리하므로(세션497
// 라이브 실측 — 19.8MB 전량 정상 디코딩), 인코딩 전용 패키지(iconv-lite 등)를 프로젝트
// 의존성으로 추가하지 않고 이 리터럴 하나로 실제 EUC-KR 왕복을 검증한다.
const EUC_KR_CSV_B64 = "waS3+cDlufjIoyzBpLf5wOW47SzAp7W1LLDmtbUswaS6uLz2wf3Azyy48LnZwM+03MPgufjIoyy1tb3DxNq15Sy1tb3DuO0ssPy4rrW1vcO47QpBREIxLHN0b3AsMzYuMSwxMjguMSwyMDI1LTEwLTMxLDEsMzcwNDAsY2l0eSxCSVMK";
const EUC_KR_CSV_HEADER_ONLY_B64 = "waS3+cDlufjIoyzBpLf5wOW47SzAp7W1LLDmtbUswaS6uLz2wf3Azyy48LnZwM+03MPgufjIoyy1tb3DxNq15Sy1tb3DuO0ssPy4rrW1vcO47Qo=";

vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return {
    ...orig,
    loadEnv: vi.fn(),
    getSupabase: vi.fn(),
    log: vi.fn(),
    logError: vi.fn(),
    fetchWithRetry: vi.fn(),
    sleep: vi.fn(),
    recordCollectorRun: vi.fn(), // 그집얼마 세션552: main 을 돌리는 시험용(실제 DB 기록 0)
  };
});

// KAKAO_KEY 는 모듈 상수라 불러오기 전에 넣는다 — main 이 열쇠 없음으로 끝나지 않게(그집얼마 세션552)
process.env.KAKAO_KEY = "test-key";

const {
  main, extractSubwayName, extractSubwayLines, isValidStation, isValidIC, buildTransportRow,
  fetchCollectedApartmentIds, fetchTransportRows, orderTargets, findStale, countChanges, REFRESH_DAYS, REFRESH_LIMIT, REFRESH_STOP_MIN, GONE_SAVE_LIMIT, findHighFailureRates,
  parseBusStopsCsv, buildBusStopGrid, matchNearbyBusStops, fillBusStopHoles,
  downloadBusStopsCsv, loadBusStopGrid,
  RADIUS, KAKAO_MAX_RADIUS_M, FILTER_FIX_AT, searchKakaoUntilMatch,
} = await import("./transport-tago.mjs");
const { fetchWithRetry, getSupabase, recordCollectorRun, log, logError } = /** @type {Record<"fetchWithRetry" | "getSupabase" | "recordCollectorRun" | "log" | "logError", import("vitest").Mock>} */ (
  /** @type {unknown} */ (await import("./_shared.mjs"))
);

/** @param {unknown} body @param {boolean} [ok] */
function mockJsonResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) };
}

// ── 팩토리 함수 ────────────────────────────────────────────────

/** Kakao 검색 결과 객체 생성 */
function makeSubwayDoc(overrides = {}) {
  return {
    place_name: "강남역 2호선",
    category_name: "교통,지하철,수도권 2호선",
    distance: "500",
    ...overrides,
  };
}

// ── 테스트 ─────────────────────────────────────────────────────

describe('extractSubwayName — 지하철역명 추출', () => {
  it('정상 역명 추출: "강남역 2호선" → "강남역"', () => {
    expect(extractSubwayName({ place_name: "강남역 2호선" })).toBe("강남역");
  });

  it('역명만 있는 경우: "서울역" → "서울역"', () => {
    expect(extractSubwayName({ place_name: "서울역" })).toBe("서울역");
  });

  it('역 없는 이름: "강남터미널" → "강남터미널" (전체 반환)', () => {
    expect(extractSubwayName({ place_name: "강남터미널" })).toBe("강남터미널");
  });

  it('null 입력 → null', () => {
    expect(extractSubwayName(/** @type {any} */ (null))).toBeNull();
  });

  it('undefined 입력 → null', () => {
    expect(extractSubwayName(undefined)).toBeNull();
  });

  it('빈 place_name → 빈 문자열', () => {
    expect(extractSubwayName({ place_name: "" })).toBe("");
  });
});

describe('extractSubwayLines — 지하철 노선 추출', () => {
  it('카테고리에서 노선 추출: "2호선"', () => {
    const subways = [makeSubwayDoc()];
    expect(extractSubwayLines(subways, "강남역")).toBe("2호선");
  });

  it('복수 노선 추출: "2호선,신분당선"', () => {
    const subways = [
      makeSubwayDoc({ category_name: "교통,지하철,수도권 2호선" }),
      makeSubwayDoc({ place_name: "강남역 신분당선", category_name: "교통,지하철,신분당선" }),
    ];
    const result = extractSubwayLines(subways, "강남역");
    expect(result).toContain("2호선");
    expect(result).toContain("신분당선");
  });

  it('매칭 역명 없으면 null', () => {
    const subways = [makeSubwayDoc({ place_name: "역삼역 2호선" })];
    expect(extractSubwayLines(subways, "강남역")).toBeNull();
  });

  it('stationName null → null', () => {
    expect(extractSubwayLines([makeSubwayDoc()], null)).toBeNull();
  });

  it('빈 배열 → null', () => {
    expect(extractSubwayLines([], "강남역")).toBeNull();
  });

  it('한글 노선명: "경의중앙선"', () => {
    const subways = [makeSubwayDoc({
      place_name: "서울역 경의중앙선",
      category_name: "교통,지하철,경의중앙선",
    })];
    expect(extractSubwayLines(subways, "서울역")).toBe("경의중앙선");
  });
});

/**
 * 세션 497: 이름 기반 판정을 카테고리 기반으로 교체했다. 아래 false 케이스는 전부 **실제로
 * DB 에 잘못 저장되던 시설**이다(전 단지 대조: IC 75.3% 오답 · KTX 1.4% 오답). 이름 규칙으로
 * 되돌리면 이 케이스들이 red 가 된다.
 */
describe('isValidStation — KTX 정차역은 카테고리로만 판정', () => {
  it('KTX,SRT정차역 → true', () => {
    expect(isValidStation({
      place_name: "대전역",
      category_name: "교통,수송 > 기차,철도 > 기차역 > KTX,SRT정차역",
    })).toBe(true);
  });

  it('KTX정차역 → true', () => {
    expect(isValidStation({
      place_name: "상봉역",
      category_name: "교통,수송 > 기차,철도 > 기차역 > KTX정차역",
    })).toBe(true);
  });

  it('공백이 없는 카테고리 표기도 통과 (정규화)', () => {
    expect(isValidStation({ place_name: "부산역", category_name: "기차역>KTX,SRT정차역" })).toBe(true);
  });

  it('지하철역은 이름이 "역"으로 끝나도 false — 지하철은 SW8 로 따로 재므로 중복 계상 차단', () => {
    expect(isValidStation({
      place_name: "강남역",
      category_name: "교통,수송 > 지하철,전철 > 수도권2호선",
    })).toBe(false);
  });

  it('KTX 미정차 일반 기차역 → false (ktx_dist 는 고속철도 접근성이다)', () => {
    expect(isValidStation({
      place_name: "화본역",
      category_name: "교통,수송 > 기차,철도 > 기차역",
    })).toBe(false);
  });

  it('실제 오염 사례 — 렌터카 픽업존이 "…KTX역" 이름을 달고 통과하던 것 → false', () => {
    expect(isValidStation({
      place_name: "롯데렌터카 픽업존 부전KTX역",
      category_name: "교통,수송 > 자동차 > 렌터카 > 롯데렌터카 G car",
    })).toBe(false);
  });

  it('실제 오염 사례 — 은행 지점 → false', () => {
    expect(isValidStation({
      place_name: "KB국민은행 KTX광명역",
      category_name: "금융,보험 > 금융서비스 > 은행 > KB국민은행",
    })).toBe(false);
  });

  it('빈 값 → false', () => {
    expect(isValidStation({ place_name: "", category_name: "" })).toBe(false);
  });
});

describe('isValidIC — 고속도로 IC 는 카테고리로만 판정', () => {
  it('도로시설 > IC > 고속도로IC → true (실측 4,234회로 최다)', () => {
    expect(isValidIC({
      place_name: "중랑IC",
      category_name: "교통,수송 > 도로시설 > IC > 고속도로IC",
    })).toBe(true);
  });

  it('도로시설 > IC → true (실측 657회)', () => {
    expect(isValidIC({
      place_name: "월릉IC",
      category_name: "교통,수송 > 도로시설 > IC",
    })).toBe(true);
  });

  it('공백이 없는 카테고리 표기도 통과 (정규화)', () => {
    expect(isValidIC({ place_name: "송도IC", category_name: "도로시설>IC>고속도로IC" })).toBe(true);
  });

  it('실제 오염 사례 — 편의점 → false', () => {
    expect(isValidIC({
      place_name: "CU 평택어연IC점",
      category_name: "가정,생활 > 편의점 > CU",
    })).toBe(false);
  });

  it('실제 오염 사례 — 한식당(나들목) → false', () => {
    expect(isValidIC({ place_name: "나들목식당", category_name: "음식점 > 한식" })).toBe(false);
  });

  it('실제 오염 사례 — 타이어 가게 → false', () => {
    expect(isValidIC({
      place_name: "타이어월드 용인IC점",
      category_name: "교통,수송 > 자동차 > 자동차부품",
    })).toBe(false);
  });

  it('실제 오염 사례 — IC 육교/교량은 IC 가 아니다 → false', () => {
    expect(isValidIC({
      place_name: "가락IC육교",
      category_name: "교통,수송 > 도로시설 > 교량,다리",
    })).toBe(false);
  });

  it('실제 오염 사례 — IC 교차로도 IC 가 아니다 → false', () => {
    expect(isValidIC({
      place_name: "송탄IC교차로",
      category_name: "교통,수송 > 도로시설 > 교차로",
    })).toBe(false);
  });

  it('실제 오염 사례 — "아이씨" 로 읽히는 IT 회사 → false', () => {
    expect(isValidIC({
      place_name: "아이씨엔아이티",
      category_name: "서비스,산업 > 인터넷,IT > 소프트웨어",
    })).toBe(false);
  });

  it('카테고리 없이 이름만 IC → false (옛 이름 규칙이면 true 였다)', () => {
    expect(isValidIC({ place_name: "판교IC" })).toBe(false);
  });

  it('빈 값 → false', () => {
    expect(isValidIC({ place_name: "", category_name: "" })).toBe(false);
  });
});

// 세션98: buildTransportRow — 수집 실패(null)와 실제 0건([]) 구분
describe('buildTransportRow — TAGO 수집 실패/성공 신호 분리', () => {
  const baseInput = { apartmentId: "ah-1", subways: [], validICs: [], validKTX: [] };

  it('busStops=null (수집 실패): bus_routes/bus_stop_names 둘 다 null', () => {
    const row = buildTransportRow({ ...baseInput, busStops: null });
    expect(row.bus_routes).toBeNull();
    expect(row.bus_stop_names).toBeNull();
  });

  it('busStops=[] (성공·0건): bus_routes=0, bus_stop_names=null', () => {
    const row = buildTransportRow({ ...baseInput, busStops: [] });
    expect(row.bus_routes).toBe(0);
    expect(row.bus_stop_names).toBeNull();
  });

  it('busStops=[A,B] (성공·N건): bus_routes=2, bus_stop_names="A,B"', () => {
    const row = buildTransportRow({ ...baseInput, busStops: [{ nodenm: "A" }, { nodenm: "B" }] });
    expect(row.bus_routes).toBe(2);
    expect(row.bus_stop_names).toBe("A,B");
  });

  it('busStops=[A,A,B] (중복 제거): bus_routes=2', () => {
    const row = buildTransportRow({ ...baseInput, busStops: [{ nodenm: "A" }, { nodenm: "A" }, { nodenm: "B" }] });
    expect(row.bus_routes).toBe(2);
    expect(row.bus_stop_names).toBe("A,B");
  });

  it('busStops=[{nodenm:""},{nodenm:null}] (빈/null nodenm 필터): bus_routes=0', () => {
    const row = buildTransportRow({ ...baseInput, busStops: [{ nodenm: "" }, { nodenm: /** @type {any} */ (null) }] });
    expect(row.bus_routes).toBe(0);
    expect(row.bus_stop_names).toBeNull();
  });

  it('apartment_id + 다른 필드 통합: subway/IC/KTX 와 동시 조립', () => {
    const row = buildTransportRow({
      apartmentId: "ah-99",
      subways: [{ place_name: "강남역", distance: "350", category_name: "교통,지하철,2호선" }],
      busStops: null,
      validICs: [{ distance: "5500" }],
      validKTX: [{ distance: "12000" }],
    });
    expect(row.apartment_id).toBe("ah-99");
    expect(row.subway_dist).toBe(350);
    expect(row.subway_name).toBe("강남역");
    expect(row.bus_routes).toBeNull();
    expect(row.bus_stop_names).toBeNull();
    expect(row.ic_dist).toBe(5.5);
    expect(row.ktx_dist).toBe(12);
    expect(row.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

// ── fetchCollectedApartmentIds — PostgREST 1000행 상한 회귀 가드 (세션 490) ──
/**
 * `selectAll` 의 **커서 모드**만 흉내내는 응답기 (세션544).
 *
 * 커서 경로: `queryFn(sb).order(key,{ascending:true}).limit(1000)` → 2페이지부터 `.gt(key, cursor)`.
 * ⚠️ **`.range` 를 일부러 두지 않는다.** 호출이 무정렬 OFFSET 으로 되돌아가면
 * `range is not a function` 으로 시끄럽게 깨진다 — 조용히 통과하면 2,900행 표에서 행이 새도
 * 아무도 모른다 (`unordered-pagination-loses-rows.md`, `collect-data.test.mjs` 선례).
 *
 * PostgREST 처럼 **한 응답에 최대 `cap` 행**만 돌려준다(max_rows). 이 상한이 있어야
 * "한 번에 다 받는다고 착각한 코드로 되돌리면 깨진다"를 실제로 검증할 수 있다.
 * @param {Record<string, unknown>[]} rows
 * @param {number} [cap]
 */
function cursorRespond(rows, cap = 1000) {
  const KEY = "apartment_id";
  const k = (/** @type {Record<string, unknown>} */ r) => String(r[KEY]);
  const sorted = [...rows].sort((a, b) => (k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0));
  /** @param {unknown} cursor */
  const page = (cursor) => {
    const rest = cursor == null ? sorted : sorted.filter((r) => k(r) > String(cursor));
    return { data: rest.slice(0, cap), error: null };
  };
  /** @type {{ orders: any[][], limits: number[], gts: any[][] }} */
  const calls = { orders: [], limits: [], gts: [] };
  const obj = {
    calls,
    /** @param {string} key @param {any} opts */
    order: (key, opts) => {
      calls.orders.push([key, opts]);
      return {
        /** @param {number} n */
        limit: (n) => {
          calls.limits.push(n);
          const size = Math.min(n, cap);
          return {
            /** @param {string} key2 @param {unknown} cursor */
            gt: (key2, cursor) => {
              calls.gts.push([key2, cursor]);
              const p = page(cursor);
              return Promise.resolve({ data: p.data.slice(0, size), error: null });
            },
            /** @param {any} res @param {any} rej */
            then: (res, rej) => Promise.resolve({ data: page(null).data.slice(0, size), error: null }).then(res, rej),
          };
        },
      };
    },
  };
  return obj;
}

/**
 * PostgREST 를 흉내내는 가짜 Supabase (`.select().not().gte()` → 커서 응답).
 * @param {number} totalRows
 * @param {number} [cap]
 */
function makeCappedSb(totalRows, cap = 1000) {
  const all = Array.from({ length: totalRows }, (_, i) => ({ apartment_id: `ap-${i}` }));
  const chain = cursorRespond(all, cap);
  const withGte = { ...chain, gte: () => chain };
  return { from: () => ({ select: () => ({ not: () => withGte }) }), _calls: chain.calls };
}

describe("fetchCollectedApartmentIds — 1000행 상한 넘어 전량 조회", () => {
  it("1500건: 1000 에서 잘리지 않고 전량 반환 (옛 .limit(10000) 이면 1000 에서 멈춤)", async () => {
    const sb = makeCappedSb(1500);
    const done = await fetchCollectedApartmentIds(sb);
    expect(done.size).toBe(1500);
    expect(done.has("ap-1499")).toBe(true);
    // ★ 세션544 — 고유키(apartment_id) 커서로 훑는다(transport 는 apartment_id 가 PK).
    //   무정렬 OFFSET 으로 되돌아가면 위 가짜가 `range is not a function` 으로 깨진다.
    expect(sb._calls.orders).toEqual([
      ["apartment_id", { ascending: true }],
      ["apartment_id", { ascending: true }],
    ]);
    expect(sb._calls.limits).toEqual([1000, 1000]);
    expect(sb._calls.gts.map(([key]) => key)).toEqual(["apartment_id"]);
  });

  it("2170건(운영 규모): 전량 반환", async () => {
    const done = await fetchCollectedApartmentIds(makeCappedSb(2170));
    expect(done.size).toBe(2170);
  });

  it("정확히 1000건(경계): 무한루프 없이 1000 반환", async () => {
    const done = await fetchCollectedApartmentIds(makeCappedSb(1000));
    expect(done.size).toBe(1000);
  });

  it("0건: 빈 Set", async () => {
    const done = await fetchCollectedApartmentIds(makeCappedSb(0));
    expect(done.size).toBe(0);
  });

  it("빈 apartment_id 는 제외", async () => {
    const chain = cursorRespond([{ apartment_id: "ap-1" }, { apartment_id: "" }]);
    const sb = { from: () => ({ select: () => ({ not: () => ({ ...chain, gte: () => chain }) }) }) };
    const done = await fetchCollectedApartmentIds(sb);
    expect(done.size).toBe(1);
    expect(done.has("ap-1")).toBe(true);
  });

  // ★ 세션546 M1 — 커서 키 검사가 `data.length < PAGE` **앞**으로 옮겨졌다.
  // 그래서 첫 페이지가 1,000행 미만이어도 마지막 행에 키가 없으면 그 자리에서 죽는다.
  // 실제 `transport.apartment_id` 는 PK 라 값이 빠질 수 없다 — 이 경로가 열리는 건
  // **select 에서 키를 빼먹었을 때**뿐이고, 그때 조용히 도는 대신 진단 가능하게 죽는 게 맞다.
  // (옛 판본은 여기서 아무 일도 없이 통과해, 그 표가 1,001행이 되는 날 처음 죽었다.)
  it("★ 커서 키가 빠진 행이 마지막이면 즉시 throw — select 누락을 첫 페이지에서 잡는다", async () => {
    const chain = cursorRespond([{ apartment_id: "ap-1" }, {}]); // String({}) = "undefined" 라 마지막
    const sb = { from: () => ({ select: () => ({ not: () => ({ ...chain, gte: () => chain }) }) }) };
    await expect(fetchCollectedApartmentIds(sb)).rejects.toThrow(/apartment_id 컬럼이 select에 없음/);
  });
});

// ── 완료 판정 기준 = bus_routes (세션 496, subway_name 아님) ──
describe("fetchCollectedApartmentIds — 완료 판정 기준 = bus_routes IS NOT NULL", () => {
  /**
   * 실제 PostgREST `.not(field, "is", null)` 동작을 흉내낸다: 넘겨받은 field 값 기준으로
   * null 인 행을 걸러낸 뒤에만 응답한다. field 인자가 "subway_name" 으로 되돌아가면(회귀)
   * 아래 (a)~(c) 케이스가 잘못된 집합을 돌려줘 즉시 잡힌다 — 뮤테이션 검증용.
   * @param {Record<string, unknown>[]} rows
   */
  function makeFilteringSb(rows) {
    /** @type {string[]} */
    const notCalls = [];
    /** @type {[string, string][]} */
    const gteCalls = [];
    const sb = {
      from: () => ({
        select: () => ({
          /** @param {string} field */
          not: (field) => {
            notCalls.push(field);
            const filtered = rows.filter((r) => r[field] != null);
            /** @param {Record<string, unknown>[]} rs */
            const respond = (rs) => cursorRespond(rs);
            return {
              ...respond(filtered),
              // 세션 497 백필 커트라인: updated_at >= FILTER_FIX_AT 인 행만 "완료"
              /** @param {string} col @param {string} cutoff */
              gte: (col, cutoff) => {
                gteCalls.push([col, cutoff]);
                return respond(
                  filtered.filter((r) => r[col] == null || String(r[col]) >= cutoff),
                );
              },
            };
          },
        }),
      }),
    };
    return { sb, notCalls, gteCalls };
  }

  const rows = [
    { apartment_id: "ap-rural-no-subway", subway_name: null, bus_routes: 3 },   // (c) 지방: 지하철 없어도 버스 성공
    { apartment_id: "ap-zero-bus", subway_name: "강남역", bus_routes: 0 },       // (b) 버스 성공·0건
    { apartment_id: "ap-bus-fail", subway_name: "강남역", bus_routes: null },    // (a) 지하철 성공, 버스만 실패(동결 사례)
  ];

  it("필터 기준 필드는 bus_routes 다 (subway_name 이면 회귀)", async () => {
    const { sb, notCalls } = makeFilteringSb(rows);
    await fetchCollectedApartmentIds(sb);
    expect(notCalls).toEqual(["bus_routes"]);
  });

  it("(a) 지하철은 있어도 bus_routes null(TAGO 실패)인 행은 완료 집합에서 빠진다 — 동결 해소", async () => {
    const { sb } = makeFilteringSb(rows);
    const done = await fetchCollectedApartmentIds(sb);
    expect(done.has("ap-bus-fail")).toBe(false);
  });

  it("(b) bus_routes=0 (성공·0건) 인 행은 완료 집합에 포함된다", async () => {
    const { sb } = makeFilteringSb(rows);
    const done = await fetchCollectedApartmentIds(sb);
    expect(done.has("ap-zero-bus")).toBe(true);
  });

  it("(c) subway_name 이 null 이어도 bus_routes 가 있으면 완료 집합에 포함된다 — 지방 단지 헛돌이 해소", async () => {
    const { sb } = makeFilteringSb(rows);
    const done = await fetchCollectedApartmentIds(sb);
    expect(done.has("ap-rural-no-subway")).toBe(true);
  });

  it("옛 기준(subway_name)이었다면 정반대 결과가 나왔을 것 — 세 사례 전부 뒤집힘 확인", () => {
    // 회귀 방지 문서화: 옛 `.not("subway_name","is",null)` 기준이면
    // ap-rural-no-subway 는 매일 헛돌이(제외돼야 하는데 포함 안 됨), ap-bus-fail 은 동결(포함돼야 하는데 됨).
    const oldCriterionDone = new Set(
      rows.filter((r) => r.subway_name != null).map((r) => r.apartment_id),
    );
    expect(oldCriterionDone.has("ap-rural-no-subway")).toBe(false); // 옛 기준: 헛돌이(미완료로 계속 잡힘)
    expect(oldCriterionDone.has("ap-bus-fail")).toBe(true);         // 옛 기준: 동결(완료로 오판)
  });

  // ── 세션 497: 오염 필터로 수집된 행을 다시 수집하게 하는 백필 커트라인 ──
  //
  // 이 가드가 없으면 필터를 고쳐도 이미 값이 박힌 단지가 완료로 남아, 30일 다시 받기(회차당 500곳) 차례가 올 때까지 틀린 값이 남는다.
  const backfillRows = [
    { apartment_id: "ap-old", bus_routes: 3, updated_at: "2026-08-01T00:00:00.000Z" }, // 커트라인 이전 = 오염
    { apartment_id: "ap-new", bus_routes: 3, updated_at: "2026-08-07T05:00:00.000Z" }, // 커트라인 이후 = 정상
  ];

  it("커트라인 이전에 수집된 행은 완료로 안 친다 — 오염값이 재수집 대상이 된다", async () => {
    const { sb } = makeFilteringSb(backfillRows);
    const done = await fetchCollectedApartmentIds(sb);
    expect(done.has("ap-old")).toBe(false);
  });

  it("커트라인 이후에 수집된 행은 완료로 친다 — 백필 끝난 단지를 또 돌지 않는다", async () => {
    const { sb } = makeFilteringSb(backfillRows);
    const done = await fetchCollectedApartmentIds(sb);
    expect(done.has("ap-new")).toBe(true);
  });

  it("커트라인은 updated_at 컬럼에 FILTER_FIX_AT 값으로 건다", async () => {
    const { sb, gteCalls } = makeFilteringSb(backfillRows);
    await fetchCollectedApartmentIds(sb);
    expect(gteCalls).toEqual([["updated_at", FILTER_FIX_AT]]);
  });

  it("FILTER_FIX_AT 은 ISO8601 UTC 문자열 — PostgREST 비교가 문자열 사전순이라 형식이 어긋나면 조용히 오작동", () => {
    expect(FILTER_FIX_AT).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

/**
 * 세션 497 회귀 가드 — 검색 반경은 "API 가 받아주는 상한" 과 "점수가 필요로 하는 하한" 사이에
 * 있어야 한다. 위를 넘기면 매 호출 400 으로 조용히 전멸하고(이번 사고), 아래로 내려가면
 * 점수에 쓰이는 거리를 놓쳐 센티널 99 가 늘어난다. 양쪽을 다 잠근다.
 *
 * 기대값은 일부러 상수를 다시 참조하지 않고 숫자를 직접 적는다 — 소스의 상수로 비교하면
 * 그 상수까지 같이 바뀔 때 테스트가 저 혼자 따라가서 아무것도 못 잡는다.
 */
describe("RADIUS — Kakao 반경 상한(20000m)과 점수 유효구간 사이", () => {
  it("KAKAO_MAX_RADIUS_M 은 공식 문서상 상한 20000m (developers.kakao.com/docs/ko/local/dev-guide)", () => {
    expect(KAKAO_MAX_RADIUS_M).toBe(20000);
  });

  it("모든 반경이 20000m 이하 — 넘으면 Kakao 가 400 ValidationError 로 거절한다", () => {
    const over = Object.entries(RADIUS).filter(([, m]) => m > 20000);
    expect(over).toEqual([]);
  });

  it("IC 반경은 10000m 이상 — scoreLocation IC_DIST_TIERS 가 10km 까지 점수를 준다", () => {
    expect(RADIUS.IC).toBeGreaterThanOrEqual(10000);
  });

  it("KTX 반경은 15000m 이상 — scoreLocation KTX_DIST_TIERS 가 15km 까지 점수를 준다", () => {
    expect(RADIUS.KTX).toBeGreaterThanOrEqual(15000);
  });
});


// ── orderTargets — 신규 단지 우선 정렬 (세션 496) ──
describe("orderTargets — 신규(행 없음) 우선, 재시도(bus_routes null) 뒤로", () => {
  it("신규가 항상 재시도보다 앞에 온다", () => {
    const withCoords = [{ id: "retry-1" }, { id: "new-1" }, { id: "retry-2" }, { id: "new-2" }];
    const doneSet = new Set(); // 아무도 완료 아님
    const existingSet = new Set(["retry-1", "retry-2"]); // 이 둘만 행이 이미 있음(재시도 대상)
    const { targets, newCount, retryCount } = orderTargets(withCoords, doneSet, existingSet);
    expect(newCount).toBe(2);
    expect(retryCount).toBe(2);
    expect(targets.map((t) => t.id)).toEqual(["new-1", "new-2", "retry-1", "retry-2"]);
  });

  it("완료(doneSet) 는 신규·재시도 어느 쪽에도 안 들어간다", () => {
    const withCoords = [{ id: "done-1" }, { id: "new-1" }, { id: "retry-1" }];
    const doneSet = new Set(["done-1"]);
    const existingSet = new Set(["done-1", "retry-1"]);
    const { targets, newCount, retryCount } = orderTargets(withCoords, doneSet, existingSet);
    expect(newCount).toBe(1);
    expect(retryCount).toBe(1);
    expect(targets.map((t) => t.id)).toEqual(["new-1", "retry-1"]);
  });

  it("전부 신규(existingSet 빈 집합)면 원래 순서 그대로", () => {
    const withCoords = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const { targets, newCount, retryCount } = orderTargets(withCoords, new Set(), new Set());
    expect(newCount).toBe(3);
    expect(retryCount).toBe(0);
    expect(targets.map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("전부 완료면 빈 배열", () => {
    const withCoords = [{ id: "a" }, { id: "b" }];
    const doneSet = new Set(["a", "b"]);
    const existingSet = new Set(["a", "b"]);
    const { targets, newCount, retryCount } = orderTargets(withCoords, doneSet, existingSet);
    expect(targets).toEqual([]);
    expect(newCount).toBe(0);
    expect(retryCount).toBe(0);
  });
});

// ── fetchTransportRows — transport 행 존재 여부(성공 무관) + 저장 시각·옛 값 ──
describe("fetchTransportRows", () => {
  it("bus_routes 값과 무관하게 행이 있으면 포함", async () => {
    const chain = cursorRespond([{ apartment_id: "ap-1", ktx_dist: 3 }, { apartment_id: "ap-2" }]);
    const sb = { from: () => ({ select: () => chain }) };
    const existing = await fetchTransportRows(sb);
    expect(existing.size).toBe(2);
    expect(existing.get("ap-1")?.ktx_dist).toBe(3);
    expect(existing.has("ap-2")).toBe(true);
    // ★ 세션544 — 고유키(apartment_id) 커서. 무정렬 OFFSET 이면 `.range` 부재로 TypeError.
    expect(chain.calls.orders).toEqual([["apartment_id", { ascending: true }]]);
  });

  it("1000행이 넘어도 전량(커서로 다음 장)", async () => {
    const chain = cursorRespond(Array.from({ length: 1500 }, (_, i) => ({ apartment_id: `ap-${i}` })));
    expect((await fetchTransportRows({ from: () => ({ select: () => chain }) })).size).toBe(1500);
    expect(chain.calls.gts).toHaveLength(1);
  });

  it("행이 없으면 빈 Map", async () => {
    const chain = cursorRespond([]);
    const sb = { from: () => ({ select: () => chain }) };
    const existing = await fetchTransportRows(sb);
    expect(existing.size).toBe(0);
  });
});

// ── findStale·countChanges — 저장한 지 오래된 단지 다시 받기 (그집얼마 세션553) ──
describe("findStale — 저장한 지 30일 넘은 완료 행을 오래된 순으로", () => {
  const NOW = Date.parse("2026-12-13T00:00:00.000Z");
  /** @param {number} ms 지금보다 이만큼 전에 저장 */
  const old = (ms) => ({ apartment_id: "", updated_at: new Date(NOW - ms).toISOString(), subway_dist: 1, ic_dist: 1, ktx_dist: 1, bus_routes: 1 });
  const DAY = 86400000;
  /** @param {Record<string, number>} ages id → 저장 뒤 지난 ms @param {string[]} [done] */
  const ids = (ages, done = Object.keys(ages)) =>
    findStale(Object.keys(ages).map((id) => ({ id })), new Set(done), new Map(Object.entries(ages).map(([id, ms]) => [id, old(ms)])), NOW).map((a) => a.id);

  it("상수 = 30일 · 500곳 · 60분 · 없음으로 바뀐 20곳", () => {
    expect([REFRESH_DAYS, REFRESH_LIMIT, REFRESH_STOP_MIN, GONE_SAVE_LIMIT]).toEqual([30, 500, 60, 20]);
  });

  it("경계 — 30일에서 1ms 라도 넘으면 대상, 딱 30일·그 안은 아님", () => {
    expect(ids({ over: 30 * DAY + 1, exact: 30 * DAY, under: 30 * DAY - 1 })).toEqual(["over"]);
  });

  it("오래된 순 · 시각이 같으면 id 순", () => {
    expect(ids({ b: 40 * DAY, d: 31 * DAY, c: 90 * DAY, a: 40 * DAY })).toEqual(["c", "a", "b", "d"]);
  });

  it("미완료(재시도 몫)·좌표 없는 단지·그 사이 지워진 행은 안 고른다", () => {
    expect(ids({ done: 90 * DAY, retry: 90 * DAY }, ["done", "no-coords"])).toEqual(["done"]);
    expect(findStale([{ id: "gone" }], new Set(["gone"]), new Map(), NOW)).toEqual([]);
  });

  it("PostgREST 시각 꼴(마이크로초·+00:00)도 읽는다", () => {
    const row = { ...old(0), updated_at: "2026-08-07T05:00:00.123456+00:00" };
    expect(findStale([{ id: "a" }], new Set(["a"]), new Map([["a", row]]), NOW)).toHaveLength(1);
  });
});

describe("countChanges — 바뀐 수 세기", () => {
  const same = { subway_dist: 500, ic_dist: 1.2, ktx_dist: 3.4, bus_routes: 4 };
  /** @param {Partial<typeof same>} before @param {Partial<Record<keyof typeof same, any>>} after */
  const diff = (before, after) => {
    const c = { subway: 0, ic: 0, ktx: 0, gone: 0 };
    countChanges(c, { apartment_id: "a", updated_at: "", ...same, ...before }, { ...same, ...after });
    return c;
  };
  it("같으면 0 · 종류마다 따로 센다", () => {
    expect(diff({}, {})).toEqual({ subway: 0, ic: 0, ktx: 0, gone: 0 });
    expect(diff({}, { subway_dist: 400 })).toEqual({ subway: 1, ic: 0, ktx: 0, gone: 0 });
    expect(diff({}, { ic_dist: 1.1 })).toEqual({ subway: 0, ic: 1, ktx: 0, gone: 0 });
    expect(diff({}, { ktx_dist: 3.3 })).toEqual({ subway: 0, ic: 0, ktx: 1, gone: 0 });
  });
  it("있던 것이 없음(9999·99)으로 = gone · 없던 것이 생김·계속 없음은 gone 아님", () => {
    expect(diff({}, { subway_dist: 9999 })).toEqual({ subway: 1, ic: 0, ktx: 0, gone: 1 });
    expect(diff({}, { ic_dist: 99 })).toEqual({ subway: 0, ic: 1, ktx: 0, gone: 1 });
    expect(diff({}, { ktx_dist: 99 })).toEqual({ subway: 0, ic: 0, ktx: 1, gone: 1 });
    expect(diff({ subway_dist: 9999, ic_dist: 99, ktx_dist: 99 }, {})).toEqual({ subway: 1, ic: 1, ktx: 1, gone: 0 });
    expect(diff({ subway_dist: 9999, ktx_dist: 99 }, { subway_dist: 9999, ktx_dist: 99 })).toEqual({ subway: 0, ic: 0, ktx: 0, gone: 0 });
  });
  it("버스는 1 이상 → 0 만 gone · 줄기만 함·계속 0·못 받음(null)은 아님", () => {
    expect(diff({ bus_routes: 1 }, { bus_routes: 0 }).gone).toBe(1);
    expect(diff({}, { bus_routes: 3 }).gone).toBe(0);
    expect(diff({ bus_routes: 0 }, { bus_routes: 0 }).gone).toBe(0);
    expect(diff({}, { bus_routes: null }).gone).toBe(0);
  });
});

// ── findHighFailureRates — 실패율 경고 임계 (세션 496, 8-06 TAGO 100% 장애 관측성) ──
describe("findHighFailureRates — 신호별 실패율 50% 초과 경고", () => {
  it("버스만 100% 실패면 버스만 경고 (8-06 TAGO 100%·Kakao 91.6% 성공 재현)", () => {
    const result = findHighFailureRates({ subway: 1, bus: 10, ic: 0, ktx: 0 }, 10);
    expect(result.map((r) => r.label)).toEqual(["버스(정류장파일)"]);
    expect(result[0].rate).toBe(1);
  });

  it("정확히 50% 는 경고 안 함 (임계는 초과만)", () => {
    const result = findHighFailureRates({ subway: 5, bus: 0, ic: 0, ktx: 0 }, 10);
    expect(result).toEqual([]);
  });

  it("51% 는 경고함", () => {
    const result = findHighFailureRates({ subway: 51, bus: 0, ic: 0, ktx: 0 }, 100);
    expect(result.map((r) => r.label)).toEqual(["지하철"]);
  });

  it("attempted=0 이면 빈 배열 (0으로 나누기 방지)", () => {
    expect(findHighFailureRates({ subway: 0, bus: 0, ic: 0, ktx: 0 }, 0)).toEqual([]);
  });

  it("전부 정상(실패 0)이면 빈 배열", () => {
    expect(findHighFailureRates({ subway: 0, bus: 0, ic: 0, ktx: 0 }, 100)).toEqual([]);
  });

  it("여러 신호가 동시에 임계를 넘으면 전부 반환", () => {
    const result = findHighFailureRates({ subway: 60, bus: 90, ic: 0, ktx: 0 }, 100);
    expect(result.map((r) => r.label).sort()).toEqual(["버스(정류장파일)", "지하철"].sort());
  });
});

// ── parseBusStopsCsv — 세션497: TAGO 실시간 API → data.go.kr 정적 파일 전환 ──
describe("parseBusStopsCsv — EUC-KR CSV 파싱", () => {
  it("정상 행 파싱: name/lat/lng/city 추출", () => {
    const csv = "정류장번호,정류장명,위도,경도,정보수집일,모바일단축번호,도시코드,도시명,관리도시명\n"
      + "ADB1,test stop,36.458658,128.891228,2025-10-31,1,37040,city,BIS\n";
    const stops = parseBusStopsCsv(csv);
    expect(stops).toEqual([{ name: "test stop", lat: 36.458658, lng: 128.891228, city: "city" }]);
  });

  it("위도/경도가 숫자가 아닌 행은 제외", () => {
    const csv = "정류장번호,정류장명,위도,경도,정보수집일,모바일단축번호,도시코드,도시명,관리도시명\n"
      + "ADB1,bad row,NaN,128.891228,2025-10-31,1,37040,city,BIS\n"
      + "ADB2,good row,36.1,128.1,2025-10-31,1,37040,city,BIS\n";
    const stops = parseBusStopsCsv(csv);
    expect(stops).toEqual([{ name: "good row", lat: 36.1, lng: 128.1, city: "city" }]);
  });

  it("정류장명이 빈 값이면 제외", () => {
    const csv = "정류장번호,정류장명,위도,경도,정보수집일,모바일단축번호,도시코드,도시명,관리도시명\n"
      + "ADB1,,36.1,128.1,2025-10-31,1,37040,city,BIS\n";
    const stops = parseBusStopsCsv(csv);
    expect(stops).toEqual([]);
  });

  it("행 0건(헤더만) → 빈 배열", () => {
    const csv = "정류장번호,정류장명,위도,경도,정보수집일,모바일단축번호,도시코드,도시명,관리도시명\n";
    expect(parseBusStopsCsv(csv)).toEqual([]);
  });

  it("정류장명에 콤마가 있어도(따옴표 인용) 올바르게 분리 — naive split(',') 함정 회귀 가드", () => {
    const csv = "정류장번호,정류장명,위도,경도,정보수집일,모바일단축번호,도시코드,도시명,관리도시명\n"
      + 'ADB1,"역A,역B",36.1,128.1,2025-10-31,1,37040,city,BIS\n';
    const stops = parseBusStopsCsv(csv);
    expect(stops).toEqual([{ name: "역A,역B", lat: 36.1, lng: 128.1, city: "city" }]);
  });
});

describe("buildBusStopGrid — 위경도 그리드 인덱스", () => {
  it("정류장을 셀 단위로 버킷팅한다", () => {
    const stops = [{ name: "A", lat: 37.5, lng: 127.0 }, { name: "B", lat: 37.5, lng: 127.0 }];
    const grid = buildBusStopGrid(stops);
    expect(grid.size).toBe(1);
    expect([...grid.values()][0]).toHaveLength(2);
  });

  it("멀리 떨어진 정류장은 다른 셀에 들어간다", () => {
    const stops = [{ name: "A", lat: 37.5, lng: 127.0 }, { name: "B", lat: 35.0, lng: 129.0 }];
    const grid = buildBusStopGrid(stops);
    expect(grid.size).toBe(2);
  });
});

describe("BUS_UNIQUE_CAP ↔ FULL_BUS_ROUTES 동기화 (세션498)", () => {
  it("두 상수를 소스에서 실제로 읽어냈다 (정규식이 죽으면 아래 비교가 무의미해진다)", () => {
    expect(Number.isFinite(BUS_UNIQUE_CAP_EXPECTED)).toBe(true);
    expect(Number.isFinite(FULL_BUS_ROUTES_EXPECTED)).toBe(true);
  });

  // 수집 상한이 만점 기준보다 낮으면 **어떤 단지도 만점을 받을 수 없다**(옛 상태: 상한 15 →
  // dedup 후 항상 15 미만 → 15버킷 0곳). 높으면 초과분을 저장만 하고 점수엔 못 쓴다.
  it("수집 상한 == 만점 기준 — 한쪽만 바꾸면 여기서 걸린다", () => {
    expect(BUS_UNIQUE_CAP_EXPECTED).toBe(FULL_BUS_ROUTES_EXPECTED);
  });
});

describe("matchNearbyBusStops — 반경500m·거리순·이름 dedup 先·고유 상한 後 (세션498)", () => {
  it("반경(500m) 밖 정류장은 제외한다", () => {
    // 위도 1도 ≈ 111km → 0.01도 ≈ 1.11km, 훨씬 밖
    const stops = [{ name: "far", lat: 37.51, lng: 127.0 }];
    const grid = buildBusStopGrid(stops);
    expect(matchNearbyBusStops(grid, 37.5, 127.0)).toEqual([]);
  });

  it("반경 내 정류장은 거리순으로 정렬돼 반환된다", () => {
    const stops = [
      { name: "near", lat: 37.5005, lng: 127.0 },   // 더 가까움
      { name: "mid", lat: 37.501, lng: 127.0 },
    ];
    const grid = buildBusStopGrid(stops);
    const result = matchNearbyBusStops(grid, 37.5, 127.0);
    expect(result.map((r) => r.nodenm)).toEqual(["near", "mid"]);
  });

  it("같은 이름 중복 행은 가장 가까운 하나만 남긴다 (국가 파일의 방향별 중복 등재 흡수)", () => {
    const stops = [
      { name: "역A", lat: 37.5001, lng: 127.0 },
      { name: "역A", lat: 37.5002, lng: 127.0 },
    ];
    const grid = buildBusStopGrid(stops);
    const result = matchNearbyBusStops(grid, 37.5, 127.0);
    expect(result).toHaveLength(1);
    expect(result[0].nodenm).toBe("역A");
  });

  it("고유 정류장이 상한을 넘으면 가까운 순으로 상한까지만", () => {
    const stops = Array.from({ length: BUS_UNIQUE_CAP_EXPECTED + 6 }, (_, i) => ({
      name: `stop-${i}`,
      lat: 37.5 + i * 0.0001, // i가 클수록 멀어짐
      lng: 127.0,
    }));
    const grid = buildBusStopGrid(stops);
    const result = matchNearbyBusStops(grid, 37.5, 127.0);
    expect(result).toHaveLength(BUS_UNIQUE_CAP_EXPECTED);
    expect(result.map((r) => r.nodenm)).toEqual(
      stops.slice(0, BUS_UNIQUE_CAP_EXPECTED).map((s) => s.name)
    );
  });

  // ★ 이번 결함의 정확한 회귀 가드 (세션498).
  // 옛 구현은 dedup 전에 상한을 걸어서, 중복 등재가 촘촘한 도심에서 상한 칸이 같은 정류장의
  // 중복 행으로 채워져 고유 정류장 수가 과소 계상됐다(전 단지 실측 55%가 평균 2.54개 손실).
  // 아래는 "고유 10개 × 각 3중복 = 30행" — 옛 순서면 20행 자른 뒤 dedup 해서 7개 아래로
  // 떨어지고, 올바른 순서면 고유 10개가 그대로 나온다.
  it("중복 행이 상한 칸을 먹지 않는다 (dedup 先 — cap 先 회귀 차단)", () => {
    const stops = [];
    for (let i = 0; i < 10; i++) {
      for (let dup = 0; dup < 3; dup++) {
        stops.push({ name: `정류장-${i}`, lat: 37.5 + (i * 3 + dup) * 0.00005, lng: 127.0 });
      }
    }
    expect(stops).toHaveLength(30); // 상한(20)보다 많은 원시 행
    const grid = buildBusStopGrid(stops);
    const result = matchNearbyBusStops(grid, 37.5, 127.0);
    expect(result).toHaveLength(10); // 고유 개수 그대로
    expect(new Set(result.map((r) => r.nodenm)).size).toBe(10);
  });

  it("반경 내 정류장이 0건이면 빈 배열(성공·0건 — null 과 구분)", () => {
    const grid = buildBusStopGrid([]);
    expect(matchNearbyBusStops(grid, 37.5, 127.0)).toEqual([]);
  });
});

describe("downloadBusStopsCsv — 빈 응답은 실패로 취급", () => {
  it("정상 다운로드: Buffer 반환", async () => {
    const bytes = new TextEncoder().encode("a,b\n1,2\n").buffer;
    fetchWithRetry.mockResolvedValueOnce({ ok: true, arrayBuffer: async () => bytes });
    const buf = await downloadBusStopsCsv({ atchFileId: "FILE_X", fileDetailSn: "1" });
    expect(buf.length).toBeGreaterThan(0);
  });

  it("빈 응답(0 bytes)이면 throw", async () => {
    fetchWithRetry.mockResolvedValueOnce({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) });
    await expect(downloadBusStopsCsv({ atchFileId: "FILE_X", fileDetailSn: "1" })).rejects.toThrow();
  });
});

describe("fillBusStopHoles — 새 판에서 통째로 빠진 시군과 뭉텅이로 빠진 칸만 기준 판으로 메운다", () => {
  /** 한 줄로 200m 남짓 간격의 정류장 n곳(서로 50m 밖). @param {string} city @param {number} lat @param {number} n @param {string} [tag] */
  const line = (city, lat, n, tag = "") => Array.from({ length: n }, (_, i) => ({ name: `${city}${tag}${i}`, lat: lat + i * 0.002, lng: 127, city }));
  const names = (/** @type {{ name: string }[]} */ stops) => stops.map((s) => s.name);

  it("빠진 시군은 기준 판 정류장이 돌아오고, 조금 준 시군은 새 판 그대로다", () => {
    const hong = line("홍성군", 36.6, 10), buc = line("부천시", 37.5, 10);
    const { stops, holes, cells, cellStops } = fillBusStopHoles([...hong.slice(0, 1), ...buc.slice(0, 6)], [...hong, ...buc]);
    expect(holes).toEqual([{ city: "홍성군", before: 10, near: 1 }]);
    expect({ cells, cellStops }).toEqual({ cells: 0, cellStops: 0 }); // 통째로 빠진 시군은 칸 수에 안 센다
    expect(stops).toHaveLength(17); // 새 판 7 + 홍성 10 — 칸으로 또 메워 두 번 들어가지 않는다
    expect(new Set(names(stops))).toEqual(new Set([...names(hong), ...names(buc.slice(0, 6))]));
  });

  it("딱 절반 남았으면 새 판을 따르고, 절반 아래면 메운다", () => {
    const old = line("가", 36, 10);
    expect(fillBusStopHoles(old.slice(0, 5), old).holes).toEqual([]);
    expect(fillBusStopHoles(old.slice(0, 4), old).holes).toEqual([{ city: "가", before: 10, near: 4 }]);
  });

  it("도시·정류장 이름이 바뀌어도 자리가 같으면 구멍이 아니다(전남·광주 통합 개칭)", () => {
    const latest = line("전남광주통합특별시 광주", 35.1, 10, "새");
    expect(fillBusStopHoles(latest, line("광주광역시", 35.1, 10))).toEqual({ stops: latest, holes: [], back: [], cells: 0, cellStops: 0 });
  });

  it("곁 = 50m — 44m 옮긴 것은 남은 것, 67m 는 빠진 것(격자 셀이 갈려도)", () => {
    const old = [{ name: "a", lat: 36.0999, lng: 127, city: "가" }]; // 셀 경계(36.10) 바로 아래
    expect(fillBusStopHoles([{ ...old[0], lat: 36.1003 }], old).holes).toEqual([]);
    expect(fillBusStopHoles([{ ...old[0], lat: 36.1005 }], old).holes).toHaveLength(1);
    const east = [{ name: "a", lat: 36.105, lng: 126.9999, city: "가" }]; // 경도 쪽 셀 경계(127.00) 바로 서쪽
    expect(fillBusStopHoles([{ ...east[0], lng: 127.0002 }], east).holes).toEqual([]);
  });

  it("도시명이 빈 정류장도 한 묶음으로 세어 빠졌으면 메운다", () => {
    const old = [...line("", 36, 4, "빈칸"), ...line("가", 37, 4)];
    const { stops, holes } = fillBusStopHoles(old.slice(4), old);
    expect(holes).toEqual([{ city: "", before: 4, near: 0 }]);
    expect(names(stops)).toContain("빈칸0");
  });

  it("알던 구멍이 새 판에 돌아오면 back 에 담는다 — 기준 판에 없는 시군은 안 센다", () => {
    const old = [...line("충청남도 홍성군", 36.6, 4), ...line("충청남도 예산군", 36.7, 4)];
    expect(fillBusStopHoles(old.slice(0, 4), old)).toMatchObject({ holes: [{ city: "충청남도 예산군" }], back: ["충청남도 홍성군"] });
  });

  // 0.02도 칸 하나에 정류장 9곳(36.001 ~ 36.017). 칸마다 lat 을 0.02 씩 옮긴다.
  const cell = (/** @type {number} */ k, n = 9, lng = 127.001, city = "큰시") => Array.from({ length: n }, (_, i) => ({ name: `${city}-${k}-${lng}-${i}`, lat: 36.001 + k * 0.02 + i * 0.002, lng, city }));

  it("시군의 일부만 뭉텅이로 빠지면 그 칸만 메운다 — 조금 준 칸은 새 판을 따른다", () => {
    const [a, b, c] = [cell(0), cell(1), cell(2)];
    const latest = [...b, ...c.slice(0, 6)];
    const r = fillBusStopHoles(latest, [...a, ...b, ...c]);
    expect(r).toEqual({ stops: [...latest, ...a], holes: [], back: [], cells: 1, cellStops: 9 });
  });

  it("칸도 딱 절반 남았으면 새 판을 따르고, 절반 아래면 메운다", () => {
    const [a, b] = [cell(0, 8), cell(1)];
    expect(fillBusStopHoles([...a.slice(0, 4), ...b], [...a, ...b])).toMatchObject({ cells: 0 });
    expect(fillBusStopHoles([...a.slice(0, 3), ...b], [...a, ...b])).toMatchObject({ cells: 1, cellStops: 8 });
  });

  it("정류장이 두 곳뿐인 칸은 다 없어져도 새 판을 따르고, 세 곳부터 메운다", () => {
    const b = cell(1);
    expect(fillBusStopHoles(b, [...cell(0, 2), ...b])).toMatchObject({ holes: [], cells: 0 });
    expect(fillBusStopHoles(b, [...cell(0, 3), ...b])).toMatchObject({ holes: [], cells: 1, cellStops: 3 });
  });

  it("칸은 동서로도 갈린다 — 같은 위도의 옆 칸이 멀쩡해도 빠진 칸은 메운다", () => {
    const [gone, kept] = [cell(0, 5, 127.001), cell(0, 9, 127.021)];
    expect(fillBusStopHoles(kept, [...gone, ...kept])).toMatchObject({ holes: [], cells: 1, cellStops: 5 });
  });

  it("칸의 크기는 0.02도 — 옆 칸 정류장과 섞어 세지 않는다", () => {
    const [gone, kept] = [cell(0, 9), cell(1, 9)]; // 0.04도였다면 18곳 중 9곳 = 절반이라 안 메운다
    expect(fillBusStopHoles(kept, [...gone, ...kept])).toMatchObject({ cells: 1, cellStops: 9 });
    const wide = Array.from({ length: 4 }, (_, i) => ({ name: `w${i}`, lat: 36.004 + i * 0.004, lng: 127.001, city: "큰시" })); // 0.01도로 쪼개면 2곳씩이라 안 메운다
    expect(fillBusStopHoles(kept, [...wide, ...kept])).toMatchObject({ cells: 1, cellStops: 4 });
  });

  it("통째로 빠진 시군과 한 칸을 나눠 쓰는 옆 시군의 정류장도 메우되, 칸 수엔 그 시군 밖 것만 센다", () => {
    const [hole, side, rest] = [cell(0, 9, 127.001, "빠진군"), cell(0, 2, 127.006, "옆시"), cell(1, 9, 127.001, "옆시")];
    const r = fillBusStopHoles(rest, [...hole, ...side, ...rest]);
    expect(r).toMatchObject({ holes: [{ city: "빠진군" }], cells: 1, cellStops: 2 });
    expect(r.stops).toHaveLength(9 + 9 + 2);
  });

  it("새 판에만 있는 시군은 그대로 둔다", () => {
    const latest = line("새도시", 36, 3);
    expect(fillBusStopHoles([...latest, ...line("가", 37, 3)], line("가", 37, 3))).toMatchObject({ holes: [] });
  });
});

// 2026-12-27 에 받은 /data/15067528/fileData.do 와 selectFileDataDownload.do 응답에서 옮긴 글자.
const LATEST_UDDI = "uddi:ed6af349-4869-4c9a-82e1-82ecc32c686e";
const BASELINE_UDDI = "uddi:f74b9799-9db1-4754-a5d0-b66e2ae705f3";
const LATEST_FILE = "FILE_000000007759750";
const BASELINE_FILE = "FILE_000000003558143";
/** 알던 구멍 네 시군의 EUC-KR 바이트(Node 엔 EUC-KR 인코더가 없다). @type {Record<string, string>} */
const CITY_B64 = {
  "강원특별자치도 속초시": "sK2/+MavurDA2sShtbUgvNPDyr3D", "강원특별자치도 양양군": "sK2/+MavurDA2sShtbUgvue+57G6",
  "충청남도 예산군": "w+bDu7OytbUgv7m76rG6", "충청남도 홍성군": "w+bDu7OytbUgyKu8urG6",
};
const KNOWN_HOLES = Object.keys(CITY_B64);
/** @typedef {[name: string, lat: number, lng: number, city: string]} BusRow */
/** 정류장 CSV 바이트 — 머리줄과 알던 네 시군은 실제 EUC-KR, 나머지는 ASCII. @param {BusRow[]} rows */
const busCsv = (rows) => new Uint8Array(Buffer.concat([
  Buffer.from(EUC_KR_CSV_HEADER_ONLY_B64, "base64"),
  ...rows.flatMap(([n, a, o, c], i) => [Buffer.from(`ID${i},${n},${a},${o},2026-11-09,1,1,`), Buffer.from(CITY_B64[c] ?? c, CITY_B64[c] ? "base64" : "utf8"), Buffer.from(",BIS\n")]),
])).buffer;
/** 시험 단지에서 먼 곳의 정류장 n곳 — 두 판에 같이 넣어 「반쪽 판」 막음(기준 판의 90%)에 안 걸리게 한다. @param {number} n @returns {BusRow[]} */
const far = (n) => Array.from({ length: n }, (_, i) => [`far${i}`, 33, 124 + i * 0.002, "Fcity"]);
/**
 * data.go.kr 흉내 — 안내 페이지 → 번호 묻기 → 받기. 번호를 물은 식별자에 맞는 판을 준다.
 * @param {string} u
 * @param {any} options
 * @param {{ latest: ArrayBuffer, baseline: ArrayBuffer, down?: "page" | "latestRef" | "baselineRef" | "latestFile" | "baselineFile", baselineFile?: string, latestEd?: string, baselineEd?: string, why?: string }} p
 *   down = 연결이 안 되는 자리(why = 그 오류 글) · latestEd·baselineEd = 판 이름 끝의 날짜
 */
function portal(u, options, { latest, baseline, down, baselineFile = BASELINE_FILE, latestEd = "20261109", baselineEd = "20251031", why = "fetch failed" }) {
  const url = new URL(u);
  const fail = (/** @type {string} */ at) => { if (down === at) throw new TypeError(why); };
  if (url.pathname === "/data/15067528/fileData.do") {
    fail("page");
    return { ok: true, text: async () => `<input type="hidden" id="publicDataDetailPk" name="publicDataDetailPk" value="${LATEST_UDDI}" />` };
  }
  if (url.pathname.endsWith("selectFileDataDownload.do")) {
    const isLatest = options.body.get("publicDataDetailPk") === LATEST_UDDI;
    if (!isLatest && options.body.get("publicDataDetailPk") !== BASELINE_UDDI) throw new Error("모르는 식별자");
    fail(isLatest ? "latestRef" : "baselineRef");
    return mockJsonResponse({ status: true, atchFileId: isLatest ? LATEST_FILE : baselineFile, fileDetailSn: "1", dataSetFileDetailInfo: { publicDataPk: "15067528", dataNm: `국토교통부_전국 버스정류장 위치정보_${isLatest ? latestEd : baselineEd}` } });
  }
  const isLatest = url.searchParams.get("atchFileId") === LATEST_FILE;
  fail(isLatest ? "latestFile" : "baselineFile");
  return { ok: true, arrayBuffer: async () => (isLatest ? latest : baseline) };
}

describe("loadBusStopGrid — 지금 판을 받고 구멍만 기준 판으로 · 실패 시 null(전량 재시도 유도)", () => {
  const BASE = busCsv([["oldA", 36.1, 128.1, "Acity"], ["oldB", 37.1, 127.1, "Bcity"], ...far(20)]);
  const LATEST = busCsv([["newA", 36.1, 128.1, "Acity2"], ...far(20)]); // A 는 이름이 바뀌었고 B 는 통째로 빠짐
  /** @param {Partial<Parameters<typeof portal>[2]>} [over] */
  const loadAll = (over = {}) => {
    fetchWithRetry.mockImplementation(async (/** @type {string} */ u, /** @type {any} */ o) => portal(u, o, { latest: LATEST, baseline: BASE, ...over }));
    return loadBusStopGrid();
  };
  /** @param {Parameters<typeof loadAll>[0]} [over] */
  const load = async (over) => (await loadAll(over)).grid;
  beforeEach(() => { fetchWithRetry.mockReset(); log.mockClear(); logError.mockClear(); });
  afterEach(() => { fetchWithRetry.mockReset(); });

  it("값은 지금 판에서 읽고, 빠진 시군만 기준 판으로 메우고, 메운 곳을 경고로 남긴다", async () => {
    const grid = /** @type {Map<string, any>} */ (await load());
    expect(matchNearbyBusStops(grid, 36.1, 128.1)).toEqual([{ nodenm: "newA" }]);
    expect(matchNearbyBusStops(grid, 37.1, 127.1)).toEqual([{ nodenm: "oldB" }]);
    expect(logError.mock.calls.map((c) => c[1])).toEqual(["⚠️ 버스정류장 지금 판에 「Bcity」 가 통째로 빠짐 — 기준 판 1곳 중 0곳만 남아 기준 판 정류장으로 메움"]);
    expect(log.mock.calls.some((c) => String(c[1]).includes("위치정보_20261109"))).toBe(true);
  });

  it("빠진 시군이 없으면 경고도 기준 판 정류장도 없다", async () => {
    const grid = /** @type {Map<string, any>} */ (await load({ latest: busCsv([["newA", 36.1, 128.1, "Acity"], ["newB", 37.1, 127.1, "Bcity"], ...far(20)]) }));
    expect(matchNearbyBusStops(grid, 37.1, 127.1)).toEqual([{ nodenm: "newB" }]);
    expect(logError).not.toHaveBeenCalled();
  });

  it("지금 판 식별자는 안내 페이지에서, 기준 판은 박힌 식별자로 묻는다 — 파일 번호는 박지 않는다", async () => {
    await load();
    const asked = fetchWithRetry.mock.calls.filter(([u]) => u.endsWith("selectFileDataDownload.do")).map(([, o]) => [o.body.get("publicDataPk"), o.body.get("publicDataDetailPk"), o.body.get("atchFileId")]);
    expect(asked).toEqual([["15067528", LATEST_UDDI, ""], ["15067528", BASELINE_UDDI, ""]]);
  });

  for (const down of /** @type {const} */ (["page", "latestRef", "baselineRef", "latestFile", "baselineFile"])) {
    it(`${down} 를 못 받으면 null — 구멍을 모른 채 한 판만으로 진행하지 않는다`, async () => {
      expect(await load({ down })).toBeNull();
    });
  }

  for (const which of /** @type {const} */ (["latest", "baseline"])) {
    it(`${which} 파싱 결과 0건(헤더만) → null (silent 0-stop 그리드 방지)`, async () => {
      expect(await load({ [which]: busCsv([]) })).toBeNull();
    });
  }

  it("포털이 옛 식별자에도 지금 판을 주면(같은 파일 번호) null — 구멍이 안 보인다", async () => {
    expect(await load({ baselineFile: LATEST_FILE })).toBeNull();
    expect(logError.mock.calls[0][1]).toContain("같은 파일");
  });

  for (const [why, ed] of /** @type {const} */ ([
    ["번호는 달라도 같은 판", { baselineEd: "20261109" }],
    ["지금 판이 기준 판보다 옛 판", { latestEd: "20241031" }],
    ["지금 판 날짜를 모름", { latestEd: "" }],
    ["기준 판 날짜를 모름", { baselineEd: "" }],
  ])) {
    it(`${why} → null · 큰 파일은 받지도 않는다`, async () => {
      const { grid, note } = await loadAll(ed);
      expect(grid).toBeNull();
      expect(note).toContain("새 판이 아님");
      expect(fetchWithRetry.mock.calls.filter(([u]) => u.includes("fileDownload.do"))).toEqual([]);
    });
  }

  // 반쪽 파일 — 실제 판처럼 시군이 뭉쳐 이어진 꼴(시군 8곳 × 100)
  const FULL = Array.from({ length: 800 }, (_, i) => /** @type {BusRow} */ ([`s${i}`, 34 + Math.floor(i / 100) * 0.5 + (i % 100) * 0.002, 127, `C${Math.floor(i / 100)}`]));
  for (const [n, ok] of /** @type {const} */ ([[400, false], [640, false], [719, false], [720, true], [800, true]])) {
    it(`지금 판이 앞 ${n}/800 줄뿐이면 ${ok ? "쓴다" : "반쪽으로 보고 null"}`, async () => {
      const { grid, note } = await loadAll({ latest: busCsv(FULL.slice(0, n)), baseline: busCsv(FULL) });
      expect(grid !== null).toBe(ok);
      if (!ok) expect(note).toBe(`지금 판이 반쪽인 듯 — 정류장 ${n}곳(기준 판 800곳)`);
    });
  }

  it("통째로 빠진 시군 10곳까지는 메우고 11곳이면 null — 정류장 수가 넉넉해도", async () => {
    /** @type {BusRow[]} */
    const small = Array.from({ length: 11 }, (_, i) => [`t${i}`, 35 + i * 0.1, 128, `T${i}`]);
    const baseline = busCsv([...small, ...far(200)]);
    expect((await loadAll({ latest: busCsv([small[0], ...far(200)]), baseline })).grid).not.toBeNull();
    expect(await loadAll({ latest: busCsv(far(200)), baseline })).toEqual({ grid: null, note: "지금 판이 깨진 듯 — 통째로 빠진 시군 11곳" });
  });

  it("시군 일부에서 뭉텅이로 빠진 정류장은 600곳까지 메우고 601곳이면 null", async () => {
    // 빠진 것이 전체의 10% 를 안 넘게(반쪽 막음에 안 걸리게) 같은 시군의 멀쩡한 정류장을 넉넉히 둔다
    const gone = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => /** @type {BusRow} */ ([`g${i}`, 35.001, 128.001, "Fcity"]));
    const latest = busCsv(far(5500));
    const ok = await loadAll({ latest, baseline: busCsv([...gone(600), ...far(5500)]) });
    expect(ok.note).toBeNull();
    expect(matchNearbyBusStops(/** @type {Map<string, any>} */ (ok.grid), 35.001, 128.001)).toHaveLength(20);
    expect(log.mock.calls.map((c) => c[1])).toContain("버스정류장 시군 일부에서 빠진 1칸 600곳도 기준 판 정류장으로 메움");
    expect(await loadAll({ latest, baseline: busCsv([...gone(601), ...far(5500)]) })).toEqual({ grid: null, note: "지금 판이 깨진 듯 — 시군 일부에서 뭉텅이로 빠진 정류장 601곳(1칸)" });
  });

  it("메운 시군이 알던 넷 그대로면 남길 말이 없고, 달라지면 무엇이 빠지고 돌아왔는지 남긴다", async () => {
    const four = KNOWN_HOLES.map((c, i) => /** @type {BusRow} */ ([`k${i}`, 36 + i * 0.1, 128, c]));
    const baseline = busCsv([...four, ["b", 37.1, 127.1, "Bcity"], ...far(100)]);
    /** @type {BusRow} */
    const b = ["b", 37.1, 127.1, "Bcity"];
    expect((await loadAll({ latest: busCsv([b, ...far(100)]), baseline })).note).toBeNull();
    expect((await loadAll({ latest: busCsv([four[3], ...far(100)]), baseline })).note).toBe("버스정류장 메운 시군이 달라짐 — 새로 빠짐 Bcity · 돌아옴 충청남도 홍성군");
  });

  it("실제 EUC-KR 바이트(한글 머리줄) 왕복", async () => {
    const raw = new Uint8Array(Buffer.from(EUC_KR_CSV_B64, "base64")).buffer;
    expect((await load({ latest: raw, baseline: raw }))?.size).toBe(1);
  });
});
/**
 * 세션 497: 키워드 검색은 size=15 가 상한이라, 이름만 비슷한 잡음(편의점·주유소·다리)이 앞자리를
 * 채우면 정작 찾으려는 시설이 1페이지 밖으로 밀린다. 표본 실측 = 1페이지만 보면 IC 3.0%·
 * KTX 4.8% 를 놓친다. 페이지 순회가 조용히 1페이지로 되돌아가도 아무 신호가 없으므로 가드한다.
 */
describe("searchKakaoUntilMatch — 잡음에 밀린 시설을 페이지 넘겨 회수", () => {
  /** @param {object[][]} pages 페이지별 documents. is_end 는 마지막 페이지에서 true. */
  function mockPages(pages) {
    /** @type {number[]} */
    const calls = [];
    vi.mocked(fetchWithRetry).mockImplementation(async (url) => {
      const p = Number(new URL(String(url)).searchParams.get("page") || 1);
      calls.push(p);
      const docs = pages[p - 1] ?? [];
      return /** @type {any} */ ({
        json: async () => ({ documents: docs, meta: { is_end: p >= pages.length } }),
      });
    });
    return calls;
  }

  const IC = { category_name: "교통,수송 > 도로시설 > IC > 고속도로IC", place_name: "월릉IC", distance: "1200" };
  const JUNK = { category_name: "가정,생활 > 편의점 > CU", place_name: "CU 월릉IC점", distance: "300" };

  // 이 블록은 공용 fetchWithRetry 목에 구현을 심으므로, 뒤따르는 테스트로 새지 않게
  // 앞뒤로 모두 초기화한다(호출 기록까지 지워야 뒤 테스트의 mock.calls[0] 이 오염되지 않는다).
  beforeEach(() => vi.mocked(fetchWithRetry).mockReset());
  afterEach(() => vi.mocked(fetchWithRetry).mockReset());

  it("1페이지가 전부 잡음이면 2페이지에서 찾아 반환한다", async () => {
    const calls = mockPages([[JUNK, JUNK], [JUNK, IC]]);
    const hits = await searchKakaoUntilMatch(37.5, 127.0, "IC 나들목", 20000, isValidIC);
    expect(hits).toHaveLength(1);
    expect(hits[0].place_name).toBe("월릉IC");
    expect(calls).toEqual([1, 2]);
  });

  it("1페이지에서 찾으면 더 안 넘긴다 (불필요한 호출 0)", async () => {
    const calls = mockPages([[IC, JUNK], [IC]]);
    const hits = await searchKakaoUntilMatch(37.5, 127.0, "IC 나들목", 20000, isValidIC);
    expect(hits).toHaveLength(1);
    expect(calls).toEqual([1]);
  });

  it("is_end 를 만나면 조기 종료한다 — 없는 페이지를 계속 두드리지 않는다", async () => {
    const calls = mockPages([[JUNK]]);
    const hits = await searchKakaoUntilMatch(37.5, 127.0, "IC 나들목", 20000, isValidIC);
    expect(hits).toEqual([]);
    expect(calls).toEqual([1]);
  });

  it("3페이지까지 뒤져도 없으면 빈 배열 (20km 안에 실재 안 함)", async () => {
    const calls = mockPages([[JUNK], [JUNK], [JUNK], [IC]]);
    const hits = await searchKakaoUntilMatch(37.5, 127.0, "IC 나들목", 20000, isValidIC);
    expect(hits).toEqual([]);
    expect(calls).toEqual([1, 2, 3]); // SEARCH_MAX_PAGES=3 — 4페이지의 IC 는 일부러 안 본다
  });

  it("빈 페이지를 만나면 조기 종료한다", async () => {
    const calls = mockPages([[], [IC]]);
    const hits = await searchKakaoUntilMatch(37.5, 127.0, "IC 나들목", 20000, isValidIC);
    expect(hits).toEqual([]);
    expect(calls).toEqual([1]);
  });
});

// 세션534 — apartments 무정렬 페이징 → 고유키(id) 커서 회귀 가드.
// 무정렬 OFFSET 은 apartments 3페이지 경계에서 행을 잃는다(unordered-pagination-loses-rows.md).
// selectAll 호출에 keyCol="id" 가 빠지면 조용히 offset 모드로 되돌아가므로 호출부를 소스에서 잠근다.
describe("apartments 페이징 — 고유키 커서 회귀 가드 (세션534)", () => {
  it("apartments 는 selectAll(..., sb, \"id\") 커서로 훑는다", () => {
    expect(COLLECTOR_SRC.includes('s.from("apartments")')).toBe(true);
    expect(COLLECTOR_SRC).toMatch(
      /selectAll\(\(s\) => s\.from\("apartments"\)\.select\([^)]*\), sb, "id"\)/,
    );
  });
  it("apartments 를 무정렬 .range() 손제작 루프로 훑지 않는다", () => {
    expect(COLLECTOR_SRC).not.toMatch(/from\("apartments"\)\.select\([^)]*\)\.range\(/);
  });
});

// ── 그집얼마 세션552: 카카오를 못 받은 단지는 저장하지 않는다 — main 을 가짜 DB·가짜 카카오로 끝까지 돌린다 ──────────
// 사건 2026-12-11: 카카오에 연결이 안 된 회차가 5곳을 지하철 9999m · IC·KTX 99km 로 저장하고 「성공 5」로 끝났다.
describe("main — 카카오 받기 실패 (그집얼마 세션552)", () => {
  /** @typedef {"ok" | "zero" | "conn" | "http" | "broken"} Reply 응답: 찾음 · 정상 0건 · 연결 실패 · 429·5xx 재시도 소진 · 200 인데 모양 깨짐 */
  /** @typedef {"subway" | "ic" | "ktx"} Kind */
  const DOCS = {
    subway: { place_name: "강남역 2호선", category_name: "교통,수송 > 지하철,전철 > 수도권2호선", distance: "500" },
    ic: { place_name: "월릉IC", category_name: "교통,수송 > 도로시설 > IC > 고속도로IC", distance: "1200" },
    ktx: { place_name: "수서역 SRT", category_name: "교통,수송 > 기차,철도 > 기차역 > KTX,SRT정차역", distance: "3400" },
  };
  const originalArgv = process.argv;
  /** @type {import("vitest").MockInstance} */ let exitSpy;
  beforeEach(() => {
    process.argv = ["node", "transport"];
    recordCollectorRun.mockReset();
    exitSpy = vi.spyOn(process, "exit").mockImplementation(/** @type {any} */ (() => undefined));
  });
  afterEach(() => { vi.useRealTimers(); exitSpy.mockRestore(); fetchWithRetry.mockReset(); process.argv = originalArgv; });

  /** 가짜 DB — transport 표를 실제처럼 들고 있어 이어서 또 돌릴 수 있다. @param {number} n @param {Record<string, any>[]} [rows] */
  function makeDb(n, rows = [], /** @type {(id: string) => { error: { message: string } } | null} */ transportFail = () => null) {
    const apts = Array.from({ length: n }, (_, i) => ({ id: `ap-${i + 1}`, name: /** @type {string | null} */ (`단지${i + 1}`), lat: i + 1, lng: 127 }));
    const transport = new Map(rows.map((r) => [r.apartment_id, r]));
    /** @type {string[]} */
    const upserts = [];
    const sb = {
      from: (/** @type {string} */ table) => ({
        select: (/** @type {string} */ cols) => {
          if (table === "apartments") return { order: () => ({ limit: async () => ({ data: apts, error: null }) }) };
          const all = [...transport.values()];
          const keep = cols.split(",").map((c) => c.trim()); // 진짜처럼 고른 칸만 돌려준다
          const respond = (/** @type {Record<string, any>[]} */ rs) => cursorRespond(rs.map((r) => Object.fromEntries(keep.map((c) => [c, r[c]]))));
          return {
            ...respond(all),
            not: (/** @type {string} */ f) => ({
              gte: (/** @type {string} */ c, /** @type {string} */ cut) => respond(all.filter((r) => r[f] != null && r[c] >= cut)),
            }),
          };
        },
        upsert: async (/** @type {Record<string, any>[]} */ [row]) => {
          const bad = table === "transport" ? transportFail(row.apartment_id) : null;
          if (bad) return bad;
          upserts.push(`${table}:${row.apartment_id}`);
          if (table === "transport") transport.set(row.apartment_id, row);
          return { error: null };
        },
      }),
    };
    return { sb, apts, transport, upserts };
  }

  /**
   * 가짜 시계로 main 을 한 번 돌린다.
   * @param {ReturnType<typeof makeDb>} db
   * @param {(i: number, kind: Kind, t: number) => Reply} reply 단지 순번(lat)·종류·시각(시작 뒤 ms)별 카카오 응답
   * @param {{ busFile?: boolean, bus?: Partial<Parameters<typeof portal>[2]>, failMs?: number, brokenBody?: unknown, brokenMs?: number, now?: string, args?: string[] }} [opts]
   *   failMs = 연결 실패 한 번이 끝나기까지(사고 꼴 36.5초 · 즉시 거절 5초) — 그 사이 돌아왔으면 성공으로 끝난다
   *   bus = 정류장 파일 두 판 바꾸기(portal) · brokenMs = 깨진 응답 하나가 오기까지 · now = 회차 시작 시각(없으면 지금) · args = 명령 인자
   */
  async function run(db, reply, { busFile = true, bus = {}, failMs = 36_500, brokenBody = {}, brokenMs = 0, now, args = [] } = {}) {
    vi.useFakeTimers();
    if (now) vi.setSystemTime(now);
    process.argv = ["node", "transport", ...args];
    log.mockClear();
    const t0 = Date.now();
    getSupabase.mockReturnValue(db.sb);
    /** @type {string[]} */
    const calls = [];
    /** @type {Set<string | undefined>} 카카오 요청마다 붙은 열쇠 머리글 */
    const auths = new Set();
    fetchWithRetry.mockImplementation(async (/** @type {string} */ u, /** @type {any} */ options) => {
      const url = new URL(u);
      if (url.hostname === "www.data.go.kr") {
        if (!busFile) throw new TypeError("fetch failed");
        const file = new Uint8Array(Buffer.from(EUC_KR_CSV_B64, "base64")).buffer;
        return portal(u, options, { latest: file, baseline: file, ...bus });
      }
      const q = url.searchParams.get("query");
      const kind = q === null ? "subway" : q === "KTX역" ? "ktx" : "ic";
      const i = Number(url.searchParams.get("y"));
      calls.push(`${i}:${kind}`);
      auths.add(options?.headers?.Authorization);
      let r = reply(i, kind, Date.now() - t0);
      if (r === "conn") {
        await new Promise((done) => setTimeout(done, failMs));
        r = reply(i, kind, Date.now() - t0);
        if (r === "conn") throw new TypeError("fetch failed");
      }
      if (r === "broken") {
        await new Promise((done) => setTimeout(done, brokenMs));
        return mockJsonResponse(brokenBody);
      }
      if (r === "http") throw new Error("fetchWithRetry: 3회 재시도 소진");
      return mockJsonResponse({ documents: r === "zero" ? [] : [DOCS[kind]], meta: { is_end: true } });
    });
    db.upserts.length = 0;
    recordCollectorRun.mockClear();
    exitSpy.mockClear();
    const done = main();
    await vi.runAllTimersAsync();
    await done;
    expect(recordCollectorRun).toHaveBeenCalledTimes(1);
    expect(recordCollectorRun.mock.calls[0][0]).toBe("transport-tago");
    return { calls, auths: [...auths], apts: new Set(calls.map((c) => c.split(":")[0])).size, result: recordCollectorRun.mock.calls[0][1], sec: (Date.now() - t0) / 1000 };
  }

  for (const bad of /** @type {Kind[]} */ (["subway", "ic", "ktx"])) {
    it(`${bad} 하나만 못 받아도(재시도 소진) 저장 0 · fail 1 · exit 1 — 나머지 두 종류는 그대로 부른다`, async () => {
      const db = makeDb(1);
      const { calls, result } = await run(db, (_, kind) => (kind === bad ? "http" : "ok"));
      expect(db.upserts).toEqual([]);
      expect(result).toMatchObject({ status: "failure", ok: 0, fail: 1, skip: 0 });
      expect(calls).toEqual(["1:subway", "1:ic", "1:ktx"]);
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  }

  for (const [what, brokenBody] of /** @type {[string, unknown][]} */ ([
    ["오류 봉투(documents 없음)", { errorType: "RequestThrottled", message: "API limit has been exceeded." }],
    ["documents 가 배열이 아님", { documents: {}, meta: { is_end: true } }],
    ["meta 없음", { documents: [] }],
    ["null", null],
  ])) {
    for (const bad of /** @type {Kind[]} */ (["subway", "ic", "ktx"])) {
      it(`200 인데 모양이 깨진 응답 — ${what} · ${bad} → 0건으로 저장하지 않고 fail 1`, async () => {
        const db = makeDb(1);
        const { result } = await run(db, (_, kind) => (kind === bad ? "broken" : "ok"), { brokenBody });
        expect(db.upserts).toEqual([]);
        expect(result).toMatchObject({ status: "failure", ok: 0, fail: 1 });
      });
    }
  }

  it("셋 다 정상 응답 · 0건(제주·섬)이면 9999·99·99 로 저장하고 success", async () => {
    const db = makeDb(1);
    const { result } = await run(db, () => "zero");
    expect(db.transport.get("ap-1")).toMatchObject({ subway_dist: 9999, subway_name: null, ic_dist: 99, ktx_dist: 99, bus_routes: 0 });
    expect(result).toMatchObject({ status: "success", ok: 1, fail: 0 });
    expect(result.errorMessage).toBeNull();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it("못 받은 회차는 옛 값·옛 시계를 안 건드리고, 다음 회차가 셋 다 다시 골라 채운다 — 새 단지·버스 빈칸·옛 기준", async () => {
    const retry = { apartment_id: "ap-2", subway_dist: 700, ic_dist: 2, ktx_dist: 5, bus_routes: null, updated_at: "2026-12-01T00:00:00.000Z" };
    const old = { apartment_id: "ap-3", subway_dist: 800, ic_dist: 3, ktx_dist: 6, bus_routes: 4, updated_at: "2026-08-01T00:00:00.000Z" };
    const db = makeDb(3, [{ ...retry }, { ...old }]);

    const first = await run(db, () => "conn");
    expect(first.result).toMatchObject({ status: "failure", ok: 0, fail: 3 });
    expect([...db.transport.values()]).toEqual([retry, old]);

    const second = await run(db, () => "ok");
    expect(second.calls.filter((c) => c.endsWith("subway"))).toEqual(["1:subway", "2:subway", "3:subway"]); // 새 단지 먼저
    expect(second.result).toMatchObject({ status: "success", ok: 3, fail: 0, skip: 0 });
    for (const id of ["ap-1", "ap-2", "ap-3"]) {
      expect(db.transport.get(id)).toMatchObject({ subway_dist: 500, ic_dist: 1.2, ktx_dist: 3.4, bus_routes: 0 });
    }

    const third = await run(db, () => "ok");
    expect(third.calls).toEqual([]);
    expect(third.result).toMatchObject({ status: "success", ok: 0, skip: 3 });
  });

  it("사고 꼴(한 곳 36.5초) 카카오 연결 실패 단지 5곳 연속이면 182.5초에 멈춘다 — 단지마다 첫 호출 1번만 · failure + 사유 · exit 1", async () => {
    const db = makeDb(8);
    const { calls, result, sec } = await run(db, () => "conn");
    expect(sec).toBe(182.5);
    expect(calls).toEqual(["1:subway", "2:subway", "3:subway", "4:subway", "5:subway"]);
    expect(db.upserts).toEqual([]);
    expect(result).toMatchObject({ status: "failure", ok: 0, fail: 5, skip: 0 });
    expect(result.errorMessage).toBe("KAKAO_CONN_BREAKER 카카오 연결 실패 연속 5곳 — 남은 3곳 안 함 (fetch failed)");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  for (const [outage, fail] of [[12, 2], [40, 7]]) {
    it(`즉시 거절(한 곳 5초)로 ${outage}초 끊겼다 돌아오면 안 멈추고, 못 받은 ${fail}곳만 저장 안 한다`, async () => {
      const db = makeDb(20);
      const { apts, result } = await run(db, (_, __, t) => (t < outage * 1000 ? "conn" : "ok"), { failMs: 5000 });
      expect(apts).toBe(20);
      expect([...db.transport.keys()]).toEqual(Array.from({ length: 20 - fail }, (_, k) => `ap-${fail + k + 1}`));
      expect(result).toMatchObject({ ok: 20 - fail, fail });
      expect(result.errorMessage).not.toContain("KAKAO_CONN_BREAKER"); // 40초 = 7연속 — 문턱 5 는 넘긴다, 60초 조건만 막는다
    });
  }

  for (const how of ["오류로 돌려줌", "던짐"]) {
    it(`DB 저장 실패(${how})는 차단기에 안 센다 — DB 1 + 카카오 4 는 5 가 아니다`, async () => {
      const db = makeDb(8, [], (id) => {
        if (id !== "ap-1") return null;
        if (how === "던짐") throw new TypeError("fetch failed");
        return { error: { message: "fetch failed" } };
      });
      const { apts, result } = await run(db, (i) => (i >= 2 && i <= 5 ? "conn" : "ok"));
      expect(apts).toBe(8);
      expect(result).toMatchObject({ ok: 3, fail: 5 });
      expect(result.errorMessage).toBe("fetch failed — 실패 단지 단지1 · 단지2 · 단지3 외 2곳");
    });
  }

  it("중간에 다 받은 단지가 있으면 0 부터 다시 센다 · IC 에서 연결이 끊기면 KTX 는 안 부른다", async () => {
    const db = makeDb(9);
    const { calls, apts, result } = await run(db, (i, kind) => (i !== 5 && kind === "ic" ? "conn" : "ok"));
    expect(apts).toBe(9);
    expect(calls.filter((c) => c.endsWith("ktx"))).toEqual(["5:ktx"]);
    expect(db.upserts).toEqual(["infra:ap-5", "transport:ap-5"]);
    expect(result).toMatchObject({ ok: 1, fail: 8 });
    expect(result.errorMessage).not.toContain("KAKAO_CONN_BREAKER");
  });

  it("429·5xx 재시도 소진은 저장만 안 하고 차단기엔 안 세진다 — 8곳 다 부른다", async () => {
    const db = makeDb(8);
    const { apts, result } = await run(db, () => "http");
    expect(apts).toBe(8);
    expect(db.upserts).toEqual([]);
    expect(result).toMatchObject({ fail: 8 });
    expect(result.errorMessage).not.toContain("KAKAO_CONN_BREAKER");
  });

  it("깨진 응답이 8곳 · 60초 넘게 이어져도 차단기엔 안 세진다 — 8곳 다 부른다 (그집얼마 세션553)", async () => {
    const db = makeDb(8);
    const { apts, result, sec } = await run(db, () => "broken", { brokenMs: 5000 });
    expect(sec).toBe(120); // 한 곳 3번 × 5초
    expect(apts).toBe(8);
    expect(db.upserts).toEqual([]);
    expect(result).toMatchObject({ fail: 8 });
    expect(result.errorMessage).toBe("카카오 응답 모양 깨짐 (KTX역): meta·documents 없음 — — 실패 단지 단지1 · 단지2 · 단지3 외 5곳");
  });

  it("카카오 요청마다(지하철·IC·KTX) 열쇠 머리글이 붙는다 (그집얼마 세션553)", async () => {
    const { calls, auths } = await run(makeDb(1), () => "ok");
    expect(calls).toHaveLength(3);
    expect(auths).toEqual(["KakaoAK test-key"]);
  });

  // 그집얼마 세션553: 알림에 「성공 4 · 실패 1」만 보이던 것 — 어느 단지가 왜 실패했는지 회차 기록에 남긴다.
  it("1곳만 실패하면 사유 글 = 오류 글 + 그 단지 이름 · 이름이 없거나 빈 글자면 id", async () => {
    const one = await run(makeDb(5), (i) => (i === 4 ? "http" : "ok"));
    expect(one.result).toMatchObject({ ok: 4, fail: 1 });
    expect(one.result.errorMessage).toBe("fetchWithRetry: 3회 재시도 소진 — 실패 단지 단지4");
    for (const name of [null, ""]) {
      const db = makeDb(1);
      db.apts[0].name = name;
      expect((await run(db, () => "http")).result.errorMessage).toMatch(/ — 실패 단지 ap-1$/);
    }
  });

  it("카카오 실패와 DB 저장 실패가 섞이면 이름은 둘 다 · 오류 글은 마지막 것(줄바꿈은 빈칸 하나 · 앞 40자) · 3곳까지는 「외」 없음", async () => {
    const db = makeDb(4, [], (id) => (id === "ap-3" ? { error: { message: `저장\r\n  거절 ${"가".repeat(200)}` } } : null));
    const { result } = await run(db, (i) => (i <= 2 ? "http" : "ok"));
    expect(result).toMatchObject({ ok: 1, fail: 3 });
    expect(result.errorMessage).toBe(`저장 거절 ${"가".repeat(34)} — 실패 단지 단지1 · 단지2 · 단지3`);
  });

  it("4곳 실패면 「외 1곳」 · 실패한 단지마다 이름과 오류가 로그에 한 줄씩 남는다", async () => {
    logError.mockClear();
    const { result } = await run(makeDb(5), (i) => (i <= 4 ? "http" : "ok"));
    expect(result.errorMessage).toBe("fetchWithRetry: 3회 재시도 소진 — 실패 단지 단지1 · 단지2 · 단지3 외 1곳");
    const lines = logError.mock.calls.map((c) => c[1]).filter((l) => l.startsWith("단지"));
    expect(lines).toEqual([1, 2, 3, 4].map((i) => `단지${i}: fetchWithRetry: 3회 재시도 소진`));
  });

  it("이름 12자 3곳 + 긴 오류여도 앞 80자(감시 ⑬ 이 보여 주는 만큼)에 오류 머리와 첫 단지 이름이 다 있다", async () => {
    const db = makeDb(3);
    db.apts.forEach((a, i) => { a.name = `가나다라마바사아자차카${i + 1}`; });
    const { result } = await run(db, () => "broken");
    const seen = result.errorMessage.slice(0, 80);
    expect(seen).toContain("카카오 응답 모양 깨짐 (KTX역)");
    expect(seen).toContain("가나다라마바사아자차카1");
  });

  it("버스 파일만 못 받은 회차는 지금처럼 bus_routes 빈칸으로 저장하고, 다음 회차가 다시 고른다", async () => {
    const db = makeDb(1);
    const { result } = await run(db, () => "ok", { busFile: false });
    expect(db.transport.get("ap-1")).toMatchObject({ subway_dist: 500, ic_dist: 1.2, ktx_dist: 3.4, bus_routes: null });
    expect(result).toMatchObject({ status: "success", ok: 1, fail: 0 });
    const next = await run(db, () => "ok");
    expect(next.apts).toBe(1);
    expect(db.transport.get("ap-1")?.bus_routes).toBe(0);
  });

  // ── 저장한 지 30일 넘은 단지 다시 받기 (그집얼마 세션553) ──
  // 한 번 받은 단지를 다시 안 봐서, 그 뒤 생긴 역이 빠져 있었다(기장역 옆 단지 KTX 16.4km).
  const NOW = "2026-12-13T00:00:00.000Z";
  /** 저장해 둔 완료 행. @param {number} i 단지 순번 @param {number} days 며칠 전에 저장 @param {Record<string, unknown>} [over] */
  const saved = (i, days, over = {}) => ({
    apartment_id: `ap-${i}`, subway_dist: 800, subway_name: "옛역", ic_dist: 3, ktx_dist: 16.4, bus_routes: 0, bus_stop_names: null, // 가짜 정류장 파일엔 이 단지들 곁 정류장이 없다
    updated_at: new Date(Date.parse(NOW) - days * 86400000).toISOString(), ...over,
  });
  /** 지하철을 부른 순서 = 단지를 처리한 순서. @param {string[]} calls */
  const order = (calls) => calls.filter((c) => c.endsWith("subway")).map((c) => Number(c.split(":")[0]));
  const logged = () => log.mock.calls.map((c) => String(c[1]));

  it("신규 → 재시도 → 오래된 순으로 다시 받고, 30일 안 행은 skip · 다음 회차는 안 고른다", async () => {
    const db = makeDb(6, [saved(1, 31), saved(2, 5), saved(3, 100), saved(4, 120, { bus_routes: null }), saved(5, 30)]);
    const { calls, result } = await run(db, () => "ok", { now: NOW });
    expect(order(calls)).toEqual([6, 4, 3, 1]);
    expect(db.transport.get("ap-3")).toMatchObject({ subway_dist: 500, ic_dist: 1.2, ktx_dist: 3.4, bus_routes: 0, updated_at: NOW });
    expect(db.transport.get("ap-2")).toEqual(saved(2, 5));
    expect(result).toMatchObject({ status: "success", ok: 4, fail: 0, skip: 2 });
    expect(logged()).toContain("다시 받기 2 · 다음 회차로 넘김 0");

    const next = await run(db, () => "ok", { now: NOW });
    expect(next.calls).toEqual([]);
    expect(next.result).toMatchObject({ status: "success", ok: 0, skip: 6 });
    expect(logged()).toContain("다시 받기 0 · 다음 회차로 넘김 0");
    expect(logged().filter((l) => l.startsWith("다시 받아"))).toEqual([]);
  });

  it("501곳이면 오래된 500곳만 하고 1곳은 다음 회차 맨 앞 — 신규·재시도는 상한에 안 든다", async () => {
    // ap-1 이 가장 최근(31일), ap-501 이 가장 오래됨(31.5일) · ap-502 재시도 · ap-503 신규
    const db = makeDb(503, [...Array.from({ length: 501 }, (_, k) => saved(k + 1, 31 + k / 1000)), saved(502, 1, { bus_routes: null })]);
    const { calls, result } = await run(db, () => "ok", { now: NOW });
    expect(order(calls).slice(0, 4)).toEqual([503, 502, 501, 500]);
    expect(order(calls)).toHaveLength(502);
    expect(db.transport.get("ap-1")).toEqual(saved(1, 31));
    expect(result).toMatchObject({ ok: 502, skip: 1 });
    expect(logged()).toContain("다시 받기 500 · 다음 회차로 넘김 1");
    expect(order((await run(db, () => "ok", { now: NOW })).calls)).toEqual([1]);
  });

  it("좌표 없는 단지는 오래돼도 안 고른다", async () => {
    const db = makeDb(2, [saved(1, 90), saved(2, 90)]);
    db.apts[0].lat = 0;
    expect(order((await run(db, () => "ok", { now: NOW })).calls)).toEqual([2]);
  });

  it("버스 파일을 못 받은 회차는 다시 받기를 쉰다 — 값 있는 행에 쓰기 0 · 신규·재시도는 그대로", async () => {
    const db = makeDb(3, [saved(1, 90), saved(2, 90, { bus_routes: null })]);
    const { calls, result } = await run(db, () => "ok", { now: NOW, busFile: false });
    expect(order(calls)).toEqual([3, 2]);
    expect(db.transport.get("ap-1")).toEqual(saved(1, 90));
    expect(result).toMatchObject({ status: "success", ok: 2, skip: 1 });
    expect(logged()).toContain("다시 받기 0 · 다음 회차로 넘김 1");
    expect(result.errorMessage).toBe("WARN_STEPS: 버스 정류장 파일을 못 받아 다시 받기 1곳을 쉼(fetch failed)");
  });

  // 새 판 20261109 에 홍성·예산·양양이 통째로 빠져 있었다 — 그대로 쓰면 그 시군 단지가 「정류장 0개」가 되고, 20곳을 넘으면 회차가 막힌다
  it("새 판에서 통째로 빠진 시군 21곳은 옛 개수를 지키고 저장된다 · 빠지지 않은 시군은 새 판을 따라 준다", async () => {
    const hole = Array.from({ length: 21 }, (_, i) => /** @type {[string, number, number, string]} */ ([`h${i}`, i + 1, 127, "충청남도 홍성군"]));
    const kept = /** @type {[string, number, number, string][]} */ ([["k1", 22, 127, "Kcity"], ["k2", 22.003, 127, "Kcity"]]);
    const db = makeDb(22, [...staleRows(21, { bus_routes: 1 }), saved(22, 90, { bus_routes: 2 })]);
    const { result } = await run(db, () => "ok", { now: NOW, bus: { latest: busCsv([...kept.slice(0, 1), ...far(300)]), baseline: busCsv([...hole, ...kept, ...far(300)]) } });
    expect(result).toMatchObject({ status: "success", ok: 22, fail: 0, errorMessage: null });
    expect(db.transport.get("ap-1")).toMatchObject({ bus_routes: 1, bus_stop_names: "h0", updated_at: NOW });
    expect(db.transport.get("ap-22")).toMatchObject({ bus_routes: 1, bus_stop_names: "k1" });
  });

  it("알던 넷이 아닌 시군이 빠지면 값은 메우고 성공으로 끝내되 아침 브리핑이 읽는 경고를 남긴다", async () => {
    const db = makeDb(1, [saved(1, 90, { bus_routes: 1 })]);
    const { result } = await run(db, () => "ok", { now: NOW, bus: { latest: busCsv(far(100)), baseline: busCsv([["n", 1, 127, "Ncity"], ...far(100)]) } });
    expect(db.transport.get("ap-1")).toMatchObject({ bus_routes: 1, updated_at: NOW });
    expect(result).toMatchObject({ status: "success", ok: 1, errorMessage: "WARN_STEPS: 버스정류장 메운 시군이 달라짐 — 새로 빠짐 Ncity" });
  });

  for (const part of [0.5, 0.8]) {
    it(`지금 판이 앞 ${part * 100}% 만 올라온 회차 — 다시 받기 저장 0 · 신규는 bus_routes 빈칸`, async () => {
      const rows = Array.from({ length: 40 }, (_, i) => /** @type {BusRow} */ ([`p${i}`, i + 1, 127, `P${i}`]));
      const db = makeDb(41, Array.from({ length: 40 }, (_, i) => saved(i + 1, 90, { bus_routes: 1 })));
      const { result } = await run(db, () => "ok", { now: NOW, bus: { latest: busCsv(rows.slice(0, 40 * part)), baseline: busCsv(rows) } });
      expect(db.upserts).toEqual(["infra:ap-41", "transport:ap-41"]);
      expect(db.transport.get("ap-41")).toMatchObject({ bus_routes: null });
      expect(db.transport.get("ap-40")).toEqual(saved(40, 90, { bus_routes: 1 }));
      expect(result.errorMessage).toBe(`WARN_STEPS: 버스 정류장 파일을 못 받아 다시 받기 40곳을 쉼(지금 판이 반쪽인 듯 — 정류장 ${40 * part}곳(기준 판 40곳))`);
    });
  }

  it("못 받은 까닭에 쉼표·HTML 이 섞여도 브리핑 한 단계로 남고 텔레그램이 거절할 글자가 없다", async () => {
    const db = makeDb(1, [saved(1, 90)]);
    const { result } = await run(db, () => "ok", { now: NOW, bus: { down: "page", why: "<html>점검, 중\n& 끝" } });
    expect(result.errorMessage).toBe("WARN_STEPS: 버스 정류장 파일을 못 받아 다시 받기 1곳을 쉼( html 점검 중 끝)");
  });

  it("--force 인데 버스 파일을 못 받으면 카카오도 안 부르고 저장 0 · 실패로 이유를 남긴다", async () => {
    const db = makeDb(2, [saved(1, 5, { bus_routes: 3 })]);
    const { calls, result } = await run(db, () => "ok", { now: NOW, args: ["--force"], busFile: false });
    expect(calls).toEqual([]);
    expect(db.upserts).toEqual([]);
    expect(db.transport.get("ap-1")).toEqual(saved(1, 5, { bus_routes: 3 }));
    expect(result).toMatchObject({ status: "failure", ok: 0, errorMessage: "버스 정류장 파일을 못 받아 --force 를 시작하지 않음(fetch failed)" });
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("비교 기준 판만 못 받아도 다시 받기를 쉰다 — 값 있는 행에 쓰기 0", async () => {
    const db = makeDb(1, [saved(1, 90, { bus_routes: 1 })]);
    const { result } = await run(db, () => "ok", { now: NOW, bus: { down: "baselineFile" } });
    expect(db.upserts).toEqual([]);
    expect(result.errorMessage).toBe("WARN_STEPS: 버스 정류장 파일을 못 받아 다시 받기 1곳을 쉼(fetch failed)");
  });

  it("버스 파일 때문에 쉰 사유 — 실패가 있으면 그쪽이 먼저 · 쉴 단지가 없었으면 안 적는다", async () => {
    const failed = await run(makeDb(2, [saved(1, 90)]), () => "http", { now: NOW, busFile: false });
    expect(failed.result.errorMessage).toBe("fetchWithRetry: 3회 재시도 소진 — 실패 단지 단지2");
    const none = await run(makeDb(2, [saved(1, 5)]), () => "ok", { now: NOW, busFile: false });
    expect(none.result).toMatchObject({ status: "success", errorMessage: null });
  });

  it("다시 받다가 카카오를 못 받으면 옛 값·옛 시계 그대로 · 바뀐 수에도 안 들고 · 다음 회차가 다시 고른다", async () => {
    const db = makeDb(2, [saved(1, 90), saved(2, 80)]);
    const { result } = await run(db, (i, kind) => (i === 1 && kind === "ktx" ? "http" : "ok"), { now: NOW });
    expect(db.transport.get("ap-1")).toEqual(saved(1, 90));
    expect(result).toMatchObject({ status: "failure", ok: 1, fail: 1, skip: 0 });
    expect(logged()).toContain("다시 받아 값이 바뀐 곳: 지하철 1 · IC 1 · KTX 1 · 있던 것이 없음으로 0");
    expect(order((await run(db, () => "ok", { now: NOW })).calls)).toEqual([1]);
  });

  it("끝에 바뀐 수 한 줄 — 다시 받은 단지만 센다(신규·재시도·저장 실패는 빼고)", async () => {
    const asNew = { subway_dist: 500, ic_dist: 1.2, ktx_dist: 3.4 };
    const db = makeDb(6, [
      saved(1, 90, { ...asNew }),                         // 그대로
      saved(2, 90, { ...asNew, ktx_dist: 16.4 }),         // KTX 만 바뀜
      saved(3, 90, { ...asNew, subway_dist: 800 }),       // 새 값이 0건 → 셋 다 없음
      saved(4, 90, { bus_routes: null }),                 // 재시도 — 안 센다
      saved(5, 90),                                       // 저장 실패 — 안 센다
    ], (id) => (id === "ap-5" ? { error: { message: "저장 거절" } } : null));
    await run(db, (i) => (i === 3 ? "zero" : "ok"), { now: NOW });
    expect(logged()).toContain("다시 받아 값이 바뀐 곳: 지하철 1 · IC 1 · KTX 2 · 있던 것이 없음으로 3");
  });

  it("--dry-run 은 저장 0 이고 바뀔 수를 미리 센다", async () => {
    const db = makeDb(1, [saved(1, 90)]);
    await run(db, () => "ok", { now: NOW, args: ["--dry-run"] });
    expect(db.upserts).toEqual([]);
    expect(logged()).toContain("다시 받아 값이 바뀐 곳: 지하철 1 · IC 1 · KTX 1 · 있던 것이 없음으로 0");
  });

  it("--force 는 지금 그대로 — 단지 순서대로 전부, 다시 받기 줄 없음", async () => {
    const db = makeDb(3, [saved(1, 1), saved(2, 90)]);
    const { calls, result } = await run(db, () => "ok", { now: NOW, args: ["--force"] });
    expect(order(calls)).toEqual([1, 2, 3]);
    expect(result).toMatchObject({ ok: 3, skip: 0 });
    expect(logged().filter((l) => l.startsWith("다시 받"))).toEqual([]);
  });

  // 있던 것이 「없음」이 된 단지는 모아 뒀다가 20곳 이하일 때만 저장 — 카카오 분류·버스 파일 모양이 바뀌면 정상 응답 0건으로 옛 값을 다 덮는다
  /** 다시 받을 단지 n곳. @param {number} n @param {Record<string, unknown>} [over] */
  const staleRows = (n, over) => Array.from({ length: n }, (_, k) => saved(k + 1, 90, over));
  const BLOCKED = (/** @type {number} */ n) => `TRANSPORT_GONE 있던 역·정류장이 없음으로 바뀐 단지 ${n}곳 — 저장 안 함(카카오·버스 자료 모양이 바뀐 듯)`;

  it("없음으로 바뀐 단지 딱 20곳 → 회차 끝에 저장하고 성공 · 멀쩡한 단지는 바로 저장", async () => {
    const db = makeDb(21, staleRows(21));
    const { result } = await run(db, (i) => (i === 21 ? "ok" : "zero"), { now: NOW });
    expect(db.upserts.slice(0, 2)).toEqual(["infra:ap-21", "transport:ap-21"]);
    expect(db.upserts).toHaveLength(42);
    expect(db.transport.get("ap-1")).toMatchObject({ subway_dist: 9999, ic_dist: 99, ktx_dist: 99, updated_at: NOW });
    expect(result).toMatchObject({ status: "success", ok: 21, fail: 0, errorMessage: null });
    expect(logged()).toContain("다시 받아 값이 바뀐 곳: 지하철 21 · IC 21 · KTX 21 · 있던 것이 없음으로 60");
  });

  it("21곳이면 그 21곳은 하나도 저장 안 하고 실패로 센다 · 멀쩡한 단지는 저장 · 다음 회차가 다시 고른다", async () => {
    const db = makeDb(22, staleRows(22));
    const { result } = await run(db, (i, kind) => (i !== 22 && kind === "ktx" ? "zero" : "ok"), { now: NOW });
    expect(db.upserts).toEqual(["infra:ap-22", "transport:ap-22"]);
    expect(db.transport.get("ap-1")).toEqual(saved(1, 90));
    expect(result).toMatchObject({ status: "failure", ok: 1, fail: 21, skip: 0, errorMessage: BLOCKED(21) });
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(logged()).toContain("단지1: 있던 것이 없음으로 — KTX (회차 끝에 저장 판단)");
    expect((await run(db, () => "ok", { now: NOW })).result).toMatchObject({ status: "success", ok: 21, skip: 1 });
  });

  it("버스만 없어져도 센다 — 1 이상이던 21곳이 0 이 되면 저장 안 함", async () => {
    const db = makeDb(21, staleRows(21, { bus_routes: 4 }));
    const { result } = await run(db, () => "ok", { now: NOW });
    expect(db.upserts).toEqual([]);
    expect(result).toMatchObject({ ok: 0, fail: 21, errorMessage: BLOCKED(21) });
  });

  it("신규·재시도·--force 는 없음이 21곳 넘어도 바로 저장", async () => {
    const db = makeDb(44, staleRows(22, { bus_routes: null })); // 재시도 22 + 신규 22
    expect((await run(db, () => "zero", { now: NOW })).result).toMatchObject({ status: "success", ok: 44, fail: 0 });
    const forced = makeDb(22, staleRows(22));
    expect((await run(forced, () => "zero", { now: NOW, args: ["--force"] })).result).toMatchObject({ status: "success", ok: 22, fail: 0 });
    expect(forced.transport.get("ap-1")).toMatchObject({ subway_dist: 9999 });
  });

  for (const how of ["오류로 돌려줌", "던짐"]) {
    it(`모아 둔 단지의 저장 실패(${how})도 그 단지만 실패 · 이름이 남고 나머지는 저장`, async () => {
      const db = makeDb(3, staleRows(3), (id) => {
        if (id !== "ap-2") return null;
        if (how === "던짐") throw new Error("저장 거절");
        return { error: { message: "저장 거절" } };
      });
      const { result } = await run(db, () => "zero", { now: NOW });
      expect(result).toMatchObject({ ok: 2, fail: 1, errorMessage: "저장 거절 — 실패 단지 단지2" });
      expect(db.transport.get("ap-3")).toMatchObject({ subway_dist: 9999 });
    });
  }

  it("--dry-run 은 없음이 된 단지도 저장 0 · 수만 센다", async () => {
    const db = makeDb(2, staleRows(2));
    const { result } = await run(db, () => "zero", { now: NOW, args: ["--dry-run"] });
    expect(db.upserts).toEqual([]);
    expect(result).toMatchObject({ ok: 2, fail: 0 });
  });

  // 도중에 멈추는 네 가지(중단 신호·예산·차단기·60분)가 다시 받는 단지에도 걸리는가
  for (const [zero, want] of /** @type {const} */ ([[3, { ok: 3, fail: 0 }], [21, { ok: 0, fail: 21 }]])) {
    it(`다시 받다가 중단 신호 → 다음 단지 전에 멈춘다 · 모아 둔 ${zero}곳은 같은 잣대`, async () => {
      const db = makeDb(30, staleRows(30));
      let seen = 0;
      const { calls, result } = await run(db, (_, kind) => {
        if (kind === "ktx" && ++seen === zero) process.emit("SIGTERM");
        return "zero";
      }, { now: NOW });
      expect(order(calls)).toHaveLength(zero);
      expect(result).toMatchObject({ status: "partial", ...want });
      expect(db.upserts).toHaveLength(want.ok * 2);
    });
  }

  /** 카카오 한 번에 5분 걸려 성공 = 단지당 15분(failMs 와 짝). */
  const slowOk = () => { let n = 0; return () => /** @type {Reply} */ (n++ % 2 === 0 ? "conn" : "ok"); };
  const FIVE_MIN = 5 * 60_000;

  it("다시 받기는 시작 60분 뒤 멈춘다(정각 포함) — 남은 곳은 옛 값 그대로 · 성공", async () => {
    const db = makeDb(6, staleRows(6));
    const { calls, result } = await run(db, slowOk(), { now: NOW, failMs: FIVE_MIN });
    expect(order(calls)).toEqual([1, 2, 3, 4]);
    expect(db.transport.get("ap-5")).toEqual(saved(5, 90));
    expect(result).toMatchObject({ status: "success", ok: 4, fail: 0, errorMessage: null });
    expect(logged()).toContain("시작 60분이 지나 다시 받기를 멈춤 — 남은 2곳은 다음 회차");
  });

  it("60분은 신규·재시도엔 안 걸린다 — 6곳 90분 다 하고, 다시 받기만 0곳", async () => {
    const db = makeDb(7, [saved(1, 90), ...[2, 3, 4].map((i) => saved(i, 90, { bus_routes: null }))]);
    const { calls, result } = await run(db, slowOk(), { now: NOW, failMs: FIVE_MIN });
    expect(order(calls)).toEqual([5, 6, 7, 2, 3, 4]);
    expect(result).toMatchObject({ status: "success", ok: 6, fail: 0 });
  });

  it("예산(--budget-min)은 다시 받는 단지에도 걸린다 — 30분이면 2곳", async () => {
    const { calls, result } = await run(makeDb(6, staleRows(6)), slowOk(), { now: NOW, failMs: FIVE_MIN, args: ["--budget-min=30"] });
    expect(order(calls)).toEqual([1, 2]);
    expect(result).toMatchObject({ ok: 2 });
    expect(logged().some((l) => l.startsWith("[budget] 30분"))).toBe(true);
  });

  it("차단기도 걸린다 — 다시 받는 단지 5곳 연속 연결 실패면 멈춤 · 모아 둔 21곳 사유도 함께 남는다", async () => {
    const plain = await run(makeDb(8, staleRows(8)), () => "conn", { now: NOW });
    expect(order(plain.calls)).toHaveLength(5);
    expect(plain.result.errorMessage).toBe("KAKAO_CONN_BREAKER 카카오 연결 실패 연속 5곳 — 남은 3곳 안 함 (fetch failed)");

    // id 순 = 글자 순이라 처리 순서로 센다
    let n = 0;
    const both = await run(makeDb(30, staleRows(30)), (_, kind) => { if (kind === "subway") n++; return n > 21 ? "conn" : "zero"; }, { now: NOW });
    expect(both.result).toMatchObject({ ok: 0, fail: 26 });
    expect(both.result.errorMessage).toBe(`KAKAO_CONN_BREAKER 카카오 연결 실패 연속 5곳 — 남은 4곳 안 함 (fetch failed) | ${BLOCKED(21)}`);
  });

  it("다시 받는 단지가 실패해도 사유에 그 단지 이름이 남는다", async () => {
    const { result } = await run(makeDb(3, staleRows(3)), (i) => (i === 2 ? "http" : "ok"), { now: NOW });
    expect(result).toMatchObject({ ok: 2, fail: 1, errorMessage: "fetchWithRetry: 3회 재시도 소진 — 실패 단지 단지2" });
  });
});
