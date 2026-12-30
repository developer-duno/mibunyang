// @ts-check
/**
 * sync-naver-complex.mjs 테스트 — 네이버 단지 동기화 순수 함수 검증
 *
 * 대상: matchApartments, median, parseFloor, buildSpatialGrid, findNearbyComplexes
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

// _shared.mjs 모킹 — stringSimilarity는 실제 구현 사용
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return {
    ...orig,
    loadEnv: vi.fn(),
    getSupabase: vi.fn(),
    getMibuyangSupabase: vi.fn(),
    recordCollectorRun: vi.fn(),
    log: vi.fn(),
    logError: vi.fn(),
    sleep: vi.fn(), // 다시 읽기 전 기다림 — 시험은 실제로 기다리지 않는다
    stringSimilarity: orig.stringSimilarity,
  };
});

// 네이버 매물 수집 스위치 — 이 파일의 기존 시험은 전부 「켜짐」(옛 동작)에서 돈다. 꺼짐은 끝의 전용 묶음만.
const naverLand = vi.hoisted(() => ({ on: true }));
vi.mock("./_naver-land.mjs", () => ({ get NAVER_LAND_ENABLED() { return naverLand.on; } }));

const { matchApartments, median, parseFloor, buildSpatialGrid, findNearbyComplexes, fetchAllPages, flushUpdates, main, distanceM, withinMatchRange, MATCH_MAX_M, prepareAptNames, isNoAnswer, readWithRetry,
  isStatementTimeout, cpxCharCounts, WRITE_STOP_MIN_MS } = await import("./sync-naver-complex.mjs");
const { getMibuyangSupabase, recordCollectorRun, log, logError, sleep, stringSimilarity } = /** @type {any} */ (await import("./_shared.mjs"));

// ── 팩토리 ───────────────────────────────────────────────────
/**
 * @param {string} complexNo @param {string} name
 * @param {number|null} [lat] @param {number|null} [lng]
 */
function makeComplex(complexNo, name, lat = null, lng = null) {
  return /** @type {any} */ ({ complex_no: complexNo, complex_name: name, latitude: lat, longitude: lng });
}

/**
 * @param {string} id @param {string} name
 * @param {number|null} [lat] @param {number|null} [lng]
 */
function makeApt(id, name, lat = null, lng = null) {
  return /** @type {any} */ ({ id, name, lat, lng });
}

// ── median ────────────────────────────────────────────────────
describe("median (sync-naver-complex)", () => {
  it("빈 배열 → 0 (trade-stats와 다름)", () => {
    expect(median([])).toBe(0);
  });

  it("단일 요소 → 그대로", () => {
    expect(median([42])).toBe(42);
  });

  it("홀수 개 → 중앙값", () => {
    expect(median([5, 1, 3])).toBe(3);
  });

  it("짝수 개 → 두 중앙값 평균 (반올림)", () => {
    expect(median([10, 20, 30, 40])).toBe(25);
  });

  it("원본 배열 미변경", () => {
    const arr = [3, 1, 2];
    median(arr);
    expect(arr).toEqual([3, 1, 2]);
  });
});

// ── parseFloor ────────────────────────────────────────────────
describe("parseFloor", () => {
  it("'3/15' → 3 (슬래시 앞 파싱)", () => {
    expect(parseFloor("3/15")).toBe(3);
  });

  it("null/undefined → null", () => {
    expect(parseFloor(null)).toBeNull();
    expect(parseFloor(undefined)).toBeNull();
  });

  it("빈 문자열 → null", () => {
    expect(parseFloor("")).toBeNull();
  });

  it("한국어 '저' → 3", () => {
    expect(parseFloor("저")).toBe(3);
  });

  it("한국어 '중' → 8", () => {
    expect(parseFloor("중")).toBe(8);
  });

  it("한국어 '고' → 20", () => {
    expect(parseFloor("고")).toBe(20);
  });

  it("숫자 0 → null (0층 무효)", () => {
    expect(parseFloor("0")).toBeNull();
  });

  it("음수 → null", () => {
    expect(parseFloor("-1")).toBeNull();
  });

  it("200 이상 → null (범위 초과)", () => {
    expect(parseFloor("200")).toBeNull();
    expect(parseFloor("999")).toBeNull();
  });

  it("199 → 199 (유효 범위)", () => {
    expect(parseFloor("199")).toBe(199);
  });

  it("숫자 타입 입력 → String 변환 후 파싱", () => {
    expect(parseFloor(/** @type {any} */ (10))).toBe(10);
  });
});

// ── matchApartments ───────────────────────────────────────────
describe("matchApartments", () => {
  it("complexLinksMap에 매핑 있음 → 해당 아파트 반환", () => {
    const cpx = makeComplex("C001", "래미안");
    const apts = [makeApt("A1", "래미안", 37.5, 127.0), makeApt("A2", "힐스테이트", 37.5, 127.0)];
    const linksMap = new Map([["C001", ["A1"]]]);

    const result = matchApartments(cpx, apts, linksMap);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("A1");
  });

  it("complexLinksMap에 매핑 없음 → 이름 유사도로 폴백", () => {
    const cpx = makeComplex("C001", "래미안아파트");
    const apts = [
      makeApt("A1", "래미안아파트", 37.5, 127.0),
      makeApt("A2", "힐스테이트아파트", 37.5, 127.0),
    ];
    const linksMap = new Map();

    const result = matchApartments(cpx, apts, linksMap);
    expect(result.length).toBeGreaterThanOrEqual(1);
    expect(result.some(a => a.id === "A1")).toBe(true);
  });

  it("매칭 결과 없음 → 빈 배열", () => {
    const cpx = makeComplex("C001", "완전다른이름");
    const apts = [makeApt("A1", "래미안아파트", 37.5, 127.0)];
    const linksMap = new Map();

    const result = matchApartments(cpx, apts, linksMap);
    expect(result).toEqual([]);
  });

  it("단지명 괄호 제거 후 매칭", () => {
    const cpx = makeComplex("C001", "래미안(1단지)");
    const apts = [makeApt("A1", "래미안", 37.5, 127.0)];
    const linksMap = new Map();

    // 괄호 제거 후 "래미안"으로 매칭
    const result = matchApartments(cpx, apts, linksMap);
    expect(result.length).toBeGreaterThanOrEqual(1);
  });

  it("linksMap 매핑이 빈 배열이면 이름 매칭으로 폴백", () => {
    const cpx = makeComplex("C001", "래미안아파트");
    const apts = [makeApt("A1", "래미안아파트", 37.5, 127.0)];
    const linksMap = new Map([["C001", []]]);

    const result = matchApartments(cpx, apts, linksMap);
    // nearbyIds가 빈 배열이므로 matched.length === 0 → 이름 매칭 폴백
    expect(result.length).toBeGreaterThanOrEqual(1);
  });
});

// ── 앞거르개 = 결과 불변 (세션555 속도 개선) ─────────────────────
// 앞거르개(길이·글자 겹침 위 한계)는 느린 LCS 를 덜 부르려는 것뿐이라, 쌍을 전부 LCS 로 푼 옛 구현과
// 짝·순서·중복까지 같아야 한다. 아래 `matchAllPairs` 는 옛 구현 원형 — 새 코드에 맞춰 고치지 않는다.
describe("matchApartments 앞거르개 — 옛 전수 비교와 결과 동일", () => {
  /** @param {any} cpx @param {any[]} aptList @param {Map<string, string[]>} linksMap */
  function matchAllPairs(cpx, aptList, linksMap) {
    const nearbyIds = linksMap.get(cpx.complex_no) || [];
    let matched = [];
    if (nearbyIds.length > 0) matched = aptList.filter((a) => nearbyIds.includes(a.id));
    if (matched.length === 0) {
      const cpxName = (cpx.complex_name || "").replace(/\([^)]*\)/g, "").trim();
      for (const apt of aptList) {
        if (stringSimilarity(cpxName, apt.name) >= 0.6) matched.push(apt);
      }
    }
    return matched;
  }

  /**
   * 두 구현의 짝을 [단지 번호, 아파트 id 들] 로 펴서 돌려준다. 새 구현은 main 처럼 다듬은 이름을 한 번만 만든다.
   * @param {(string | null | undefined)[]} cpxNames @param {(string | null | undefined)[]} aptNames
   */
  function bothWays(cpxNames, aptNames) {
    const cpxs = cpxNames.map((n, i) => makeComplex(`C${i}`, /** @type {any} */ (n)));
    const apts = aptNames.map((n, i) => makeApt(`A${i}`, /** @type {any} */ (n)));
    const links = new Map([["C0", ["A1", "A0"]], ["C1", ["없는아이디"]]]);
    const prepared = prepareAptNames(apts);
    return {
      old: cpxs.map((c) => [c.complex_no, matchAllPairs(c, apts, links).map((a) => a.id)]),
      now: cpxs.map((c) => [c.complex_no, matchApartments(c, apts, links, prepared).map((a) => a.id)]),
    };
  }
  const pairCount = (/** @type {any[][]} */ r) => r.reduce((n, [, ids]) => n + ids.length, 0);

  it("고정 씨앗 무작위 이름 600×400쌍 → 짝·순서 완전 동일", () => {
    // mulberry32 — 매 실행 같은 이름(Math.random 금지: 실패를 재현할 수 없다)
    let seed = 555;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (/** @type {string[]} */ arr) => arr[Math.floor(rnd() * arr.length)];
    const PARTS = ["래미안", "힐스테이트", "푸르지오", "자이", "더샵", "롯데캐슬", "아이파크", "센트럴", "파크", "시티",
      "1차", "2차", "3단지", "송도", "동탄", "역", "아파트", "가", "나", "다", "가나", "다가", "Ⅲ", " ", "(주상복합)", "(1단지)"];
    const name = () => Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(PARTS)).join("");
    const { old, now } = bothWays(Array.from({ length: 600 }, name), Array.from({ length: 400 }, name));
    expect(now).toEqual(old);
    // 헛통과 방지 — 짝이 실제로 많이 생기고, 안 생기는 쌍도 충분히 있다
    expect(pairCount(old)).toBeGreaterThan(5000);
    expect(pairCount(old)).toBeLessThan(120000);
  });

  it("괄호·공백·같은 이름·빈 이름·null·한 글자·이모지·결합 문자·문턱 경계 → 완전 동일", () => {
    const NAMES = [
      "래미안(1단지)", "래미안", " 래 미 안 ", "래미안", "", null, undefined, "   ", "(주)", "(열린괄호", "가", "나", "가가", "가가가나",
      "🏠타워", "🏠", "🏡타워", "\u1100\u1161", "가\u0301", "e\u0301co", "éco", "ECO", "eco",
      "래미안아파트일", "안미래", "래미안래미안", "가나다라마바사", "사바마라다나가", "가나다", "가\u00a0나\u3000다",
    ];
    const { old, now } = bothWays(NAMES, NAMES);
    expect(now).toEqual(old);
    expect(pairCount(old)).toBeGreaterThan(NAMES.length);
  });

  it("유사도가 정확히 0.6 인 짝도 남는다(길이 한계·글자 한계가 둘 다 문턱과 같은 값)", () => {
    const { old, now } = bothWays(["채움", "채움", "래미안"], ["래미안아파트일"]); // 2×3/(3+7) = 0.6
    expect(stringSimilarity("래미안", "래미안아파트일")).toBe(0.6);
    expect(now[2]).toEqual(["C2", ["A0"]]);
    expect(now).toEqual(old);
  });

  it("같은 단지를 65,536번 넘게 불러도 짝이 처음과 같고, 부를 때마다 글자 판이 0 으로 돌아온다(#933 변이 M2)", () => {
    // 글자 판(Uint16)을 되돌리지 않으면 처음엔 느려지기만 하다가 65,536번째에 개수가 0 으로 넘어가 진짜 짝을 버린다.
    const apts = [makeApt("A0", "래미안파크")];
    const prepared = prepareAptNames(apts);
    const cpx = makeComplex("C0", "래미안 파크(1단지)");
    const links = new Map();
    expect(matchApartments(cpx, apts, links, prepared).map((a) => a.id)).toEqual(["A0"]);
    expect(cpxCharCounts.every((v) => v === 0)).toBe(true);
    let lostAt = 0;
    for (let i = 2; i <= 65_537 && lostAt === 0; i++) {
      if (matchApartments(cpx, apts, links, prepared).length !== 1) lostAt = i;
    }
    expect(lostAt).toBe(0);
    expect(cpxCharCounts.every((v) => v === 0)).toBe(true);
  });

  it("main 은 다듬은 이름을 반복 밖에서 한 번 만들어 넘기고, Phase 3 은 단지를 처음부터 훑지 않는다", () => {
    // 결과는 같고 느려지기만 하는 회귀라 결과 단언으로는 못 잡는다 → 배선을 글자로 고정.
    const src = readFileSync(fileURLToPath(new URL("./sync-naver-complex.mjs", import.meta.url)), "utf8");
    expect(src).toMatch(/const aptNames = prepareAptNames\(apartments\);\s+for \(const cpx of complexes\) \{\s+const matched = matchApartments\(cpx, apartments, complexLinksMap, aptNames\);/);
    expect(src).not.toMatch(/= complexes\.find\(/);
  });
});

// ── buildSpatialGrid ──────────────────────────────────────────
describe("buildSpatialGrid", () => {
  it("좌표 있는 단지 → 그리드 셀에 배치", () => {
    const complexes = [makeComplex("C1", "A", 37.5, 127.0)];
    const { grid, cellSize } = buildSpatialGrid(complexes);
    expect(cellSize).toBe(0.02);
    expect(Object.keys(grid).length).toBe(1);
  });

  it("좌표 없는 단지 → 스킵", () => {
    const complexes = [makeComplex("C1", "A", null, null)];
    const { grid } = buildSpatialGrid(complexes);
    expect(Object.keys(grid).length).toBe(0);
  });

  it("같은 셀에 여러 단지 배치", () => {
    // 0.02도 셀 = ~2km, 같은 셀 내 근접 좌표
    const complexes = [
      makeComplex("C1", "A", 37.500, 127.000),
      makeComplex("C2", "B", 37.501, 127.001),
    ];
    const { grid } = buildSpatialGrid(complexes);
    // 같은 셀에 2개
    const cells = Object.values(grid);
    const totalItems = cells.reduce((sum, arr) => sum + arr.length, 0);
    expect(totalItems).toBe(2);
  });

  it("커스텀 cellSize", () => {
    const complexes = [makeComplex("C1", "A", 37.5, 127.0)];
    const { cellSize } = buildSpatialGrid(complexes, 0.05);
    expect(cellSize).toBe(0.05);
  });
});

// ── findNearbyComplexes ───────────────────────────────────────
describe("findNearbyComplexes", () => {
  it("반경 내 단지 반환", () => {
    // 서울 강남역 근처 (~300m 거리)
    const complexes = [
      makeComplex("C1", "A", 37.4979, 127.0276),
      makeComplex("C2", "B", 37.4990, 127.0280),
    ];
    const spatialGrid = buildSpatialGrid(complexes);
    const apt = makeApt("A1", "test", 37.4985, 127.0278);

    const result = findNearbyComplexes(apt, spatialGrid, 2);
    expect(result).toContain("C1");
    expect(result).toContain("C2");
  });

  it("반경 외 단지 제외", () => {
    // ~50km 떨어진 좌표
    const complexes = [makeComplex("C1", "A", 38.0, 127.0)];
    const spatialGrid = buildSpatialGrid(complexes);
    const apt = makeApt("A1", "test", 37.5, 127.0);

    const result = findNearbyComplexes(apt, spatialGrid, 2);
    expect(result).toEqual([]);
  });

  it("apt에 좌표 없음 → 빈 배열", () => {
    const complexes = [makeComplex("C1", "A", 37.5, 127.0)];
    const spatialGrid = buildSpatialGrid(complexes);
    const apt = makeApt("A1", "test", null, null);

    const result = findNearbyComplexes(apt, spatialGrid);
    expect(result).toEqual([]);
  });

  it("빈 그리드 → 빈 배열", () => {
    const spatialGrid = buildSpatialGrid([]);
    const apt = makeApt("A1", "test", 37.5, 127.0);

    const result = findNearbyComplexes(apt, spatialGrid);
    expect(result).toEqual([]);
  });

  it("같은 좌표 → 거리 0, 반드시 포함", () => {
    const complexes = [makeComplex("C1", "A", 37.5, 127.0)];
    const spatialGrid = buildSpatialGrid(complexes);
    const apt = makeApt("A1", "test", 37.5, 127.0);

    const result = findNearbyComplexes(apt, spatialGrid, 0.001);
    expect(result).toContain("C1");
  });
});

// ── distanceM (세션536 — findNearbyComplexes 인라인 haversine 추출) ──────
describe("distanceM", () => {
  it("같은 좌표 → 0m", () => {
    expect(distanceM(37.5, 127.0, 37.5, 127.0)).toBe(0);
  });

  it("대칭 — distanceM(a,b) === distanceM(b,a)", () => {
    const d1 = distanceM(37.5, 127.0, 37.6, 127.1);
    const d2 = distanceM(37.6, 127.1, 37.5, 127.0);
    expect(d1).toBe(d2);
  });

  it("순수 위도 오프셋 100m → 약 100m (오차 1mm 이내)", () => {
    // dLat = (100 / 6371000) * (180 / PI) 도 — 경도 변화 0 이면 haversine 이 R*dLat(rad) 로 닫힌형
    const dLatFor100m = (100 / 6371000) * (180 / Math.PI);
    const dist = distanceM(37.5, 127.0, 37.5 + dLatFor100m, 127.0);
    expect(dist).toBeCloseTo(100, 5);
  });

  it("서울-부산(약 325km) 규모 — 범위 검증(과대/과소 계산 방지)", () => {
    const dist = distanceM(37.5665, 126.978, 35.1796, 129.0756);
    expect(dist).toBeGreaterThan(320000);
    expect(dist).toBeLessThan(330000);
  });
});

// ── withinMatchRange / MATCH_MAX_M (세션536 — Phase 1 재오염 방지 거리 게이트) ──
// 라이브 실측: matchApartments(이름 유사도 0.6, 거리 무제한)의 짝 92.07%가 500m 밖
// (짝 거리 중앙값 85km). 500m 를 채택 근거로 삼은 임계 — 뮤테이션에 경쟁 후보(300m/1000m)도 포함.
describe("withinMatchRange / MATCH_MAX_M", () => {
  it("MATCH_MAX_M = 500 (실측 근거 고정값)", () => {
    expect(MATCH_MAX_M).toBe(500);
  });

  const dLatForM = (/** @type {number} */ m) => (m / 6371000) * (180 / Math.PI);

  it("499m — 게이트 통과(true)", () => {
    const apt = makeApt("A1", "apt", 37.5, 127.0);
    const cpx = makeComplex("C1", "cpx", 37.5 + dLatForM(499), 127.0);
    expect(withinMatchRange(apt, cpx)).toBe(true);
  });

  it("정확히 500m — 경계 포함(<=, true)", () => {
    const apt = makeApt("A1", "apt", 37.5, 127.0);
    const cpx = makeComplex("C1", "cpx", 37.5 + dLatForM(500), 127.0);
    expect(withinMatchRange(apt, cpx)).toBe(true);
  });

  it("501m — 게이트 차단(false)", () => {
    const apt = makeApt("A1", "apt", 37.5, 127.0);
    const cpx = makeComplex("C1", "cpx", 37.5 + dLatForM(501), 127.0);
    expect(withinMatchRange(apt, cpx)).toBe(false);
  });

  it("먼 거리(서울-부산 규모) — 차단(false)", () => {
    const apt = makeApt("A1", "apt", 37.5665, 126.978);
    const cpx = makeComplex("C1", "cpx", 35.1796, 129.0756);
    expect(withinMatchRange(apt, cpx)).toBe(false);
  });

  it("apt.lat null — fail-close(false), 거리 무관", () => {
    const apt = makeApt("A1", "apt", null, 127.0);
    const cpx = makeComplex("C1", "cpx", 37.5, 127.0); // 같은 좌표라도
    expect(withinMatchRange(apt, cpx)).toBe(false);
  });

  it("apt.lng null — fail-close(false)", () => {
    const apt = makeApt("A1", "apt", 37.5, null);
    const cpx = makeComplex("C1", "cpx", 37.5, 127.0);
    expect(withinMatchRange(apt, cpx)).toBe(false);
  });

  it("cpx.latitude null — fail-close(false)", () => {
    const apt = makeApt("A1", "apt", 37.5, 127.0);
    const cpx = /** @type {any} */ ({ complex_no: "C1", complex_name: "cpx", latitude: null, longitude: 127.0 });
    expect(withinMatchRange(apt, cpx)).toBe(false);
  });

  it("cpx.longitude null — fail-close(false)", () => {
    const apt = makeApt("A1", "apt", 37.5, 127.0);
    const cpx = /** @type {any} */ ({ complex_no: "C1", complex_name: "cpx", latitude: 37.5, longitude: null });
    expect(withinMatchRange(apt, cpx)).toBe(false);
  });
});

// ── fetchAllPages (고유키 커서 페이징 회귀 가드, 세션534) ──────────
// 옛 구현은 무정렬 OFFSET(.range) 반복이라 큰 표에서 행이 새고 중복됐다
// (라이브 실측: articles 같은 offset 2회 조회 교집합 0/100).
// 아래 fake 는 .range 를 아예 제공하지 않으므로, OFFSET 으로 되돌리면 TypeError 로 빨강.
/**
 * 체인 가능한 fake Supabase 빌더 — 커서 페이징(order/limit/lt/gt) 전용.
 *
 * allRows 를 order 방향으로 정렬 → lt/gt 커서 필터 → limit 슬라이스 → select 컬럼으로 투영.
 * "select 에 keyCol 누락" 시나리오는 투영에서 그 키가 빠지는 것으로 자연스럽게 재현된다
 * (정렬 자체는 원본 행으로 하므로 fake 가 먼저 죽지 않는다).
 *
 * @param {any[]} allRows
 * @param {{ errorOnCall?: number; errorMsg?: string; nullDataOnCall?: number }} [opts]  nullDataOnCall = 오류도 data 도 없는 200 을 돌려줄 회차
 */
function makeFakeSb(allRows, opts = {}) {
  /** @type {Array<{ table: string; cols: string[] | null; orderCol: string | null; ascending: boolean; op: string | null; cursorCol: string | null; cursor: any; limit: number }>} */
  const calls = [];
  let callIdx = 0;
  /** @type {any} */
  let st = null;

  const settle = () => {
    callIdx++;
    calls.push({ ...st });
    if (!st.orderCol) {
      // 무정렬 조회 = 이 룰이 막으려는 그 결함. fake 가 조용히 통과시키면 가드가 껍데기가 된다.
      throw new Error("fake sb: .order() 없이 조회 — 무정렬 페이징 회귀");
    }
    if (opts.errorOnCall === callIdx) {
      return Promise.resolve({ data: null, error: { message: opts.errorMsg ?? "fake error" } });
    }
    if (opts.nullDataOnCall === callIdx) return Promise.resolve({ data: null, error: null });
    const col = st.orderCol;
    const sign = st.ascending ? 1 : -1;
    let rows = allRows.slice().sort((a, b) => (a[col] === b[col] ? 0 : (a[col] < b[col] ? -1 : 1) * sign));
    if (st.op === "gt") rows = rows.filter((r) => r[st.cursorCol] > st.cursor);
    else if (st.op === "lt") rows = rows.filter((r) => r[st.cursorCol] < st.cursor);
    rows = rows.slice(0, st.limit);
    const data = st.cols
      ? rows.map((r) => Object.fromEntries(st.cols.filter((/** @type {string} */ c) => c in r).map((/** @type {string} */ c) => [c, r[c]])))
      : rows;
    return Promise.resolve({ data, error: null });
  };

  // .limit() 이후에도 .lt/.gt 를 붙일 수 있어야 하므로 thenable 로 지연 평가.
  const terminal = () => ({
    /** @param {string} col @param {any} v */
    lt(col, v) { st.op = "lt"; st.cursorCol = col; st.cursor = v; return terminal(); },
    /** @param {string} col @param {any} v */
    gt(col, v) { st.op = "gt"; st.cursorCol = col; st.cursor = v; return terminal(); },
    /** @param {any} res @param {any} rej */
    then(res, rej) { return settle().then(res, rej); },
  });

  const chain = {
    /** @param {string} table */
    from(table) {
      st = { table, cols: null, orderCol: null, ascending: true, op: null, cursorCol: null, cursor: null, limit: Infinity };
      return chain;
    },
    /** @param {string} cols */
    select(cols) { st.cols = typeof cols === "string" ? cols.split(",").map((c) => c.trim()) : null; return chain; },
    eq() { return chain; },
    not() { return chain; },
    abortSignal() { return chain; },
    /** @param {string} col @param {{ ascending?: boolean }} [o] */
    order(col, o) { st.orderCol = col; st.ascending = o?.ascending !== false; return chain; },
    /** @param {number} n */
    limit(n) { st.limit = n; return terminal(); },
  };
  return { sb: chain, calls };
}

describe("fetchAllPages — 고유키 커서 페이징", () => {
  /** @param {number} n */
  const mkRows = (n) => Array.from({ length: n }, (_, i) => ({ id: i, v: `v${i}` }));

  it("2500행 오름차순 → 3회 호출·전량 2500행·중복 0", async () => {
    const { sb, calls } = makeFakeSb(mkRows(2500));
    const result = await fetchAllPages((s) => s.from("t").select("id, v"), sb, { keyCol: "id" });
    expect(result.error).toBeNull();
    expect(result.rows.length).toBe(2500);
    // 무정렬 OFFSET 으로 회귀하면 같은 행을 다시 받아 Set 크기가 작아진다.
    expect(new Set(result.rows.map((r) => r.id)).size).toBe(2500);
    expect(calls.length).toBe(3);
    // 매 호출에 order 가 붙어야 한다 — 이게 빠지면 표본이 흔들린다.
    expect(calls.every((c) => c.orderCol === "id" && c.ascending === true)).toBe(true);
  });

  it("desc: true → ascending:false + lt 커서 사용", async () => {
    const { sb, calls } = makeFakeSb(mkRows(2500));
    const result = await fetchAllPages((s) => s.from("t").select("id, v"), sb, { keyCol: "id", desc: true });
    expect(result.rows.length).toBe(2500);
    expect(calls.every((c) => c.ascending === false)).toBe(true);
    expect(calls[0].op).toBeNull();                      // 1페이지는 커서 없음
    expect(calls.slice(1).every((c) => c.op === "lt")).toBe(true);
    expect(result.rows[0].id).toBe(2499);                 // 내림차순 첫 행
  });

  it("커서 값이 각 페이지 마지막 행의 keyCol", async () => {
    const { sb, calls } = makeFakeSb(mkRows(2500));
    await fetchAllPages((s) => s.from("t").select("id, v"), sb, { keyCol: "id" });
    expect(calls[1].cursorCol).toBe("id");
    expect(calls[1].cursor).toBe(999);   // 1페이지 마지막 행
    expect(calls[2].cursor).toBe(1999);  // 2페이지 마지막 행
  });

  it("중간 페이지 error → { rows: 누적분, error } (fail-open 회귀 가드)", async () => {
    const { sb } = makeFakeSb(mkRows(2500), { errorOnCall: 2, errorMsg: "조회 실패" });
    const result = await fetchAllPages((s) => s.from("t").select("id, v"), sb, { keyCol: "id" });
    expect(result.error).toBe("조회 실패");     // throw 로 바뀌면 이 단언에 도달 못 해 빨강
    expect(result.rows.length).toBe(1000);
  });

  it("오류 없이 data 도 없는 200(빈 본문) → 「다 읽음」이 아니라 error · 누적분은 돌려준다(#933 🟡5)", async () => {
    const { sb, calls } = makeFakeSb(mkRows(2500), { nullDataOnCall: 2 });
    const result = await fetchAllPages((s) => s.from("t").select("id, v"), sb, { keyCol: "id" });
    expect(result.error).toBe("fetchAllPages: 응답에 data 없음(오류 없는 빈 본문)");
    expect(result.rows.length).toBe(1000);
    expect(calls.length).toBe(2); // 같은 쪽을 다시 읽지 않는다 — 다시 읽기는 응답 없음·DB 시간 초과만
  });

  it("빈 테이블(0행) → { rows: [], error: null }", async () => {
    const { sb, calls } = makeFakeSb([]);
    const result = await fetchAllPages((s) => s.from("t").select("id"), sb, { keyCol: "id" });
    expect(result.rows).toEqual([]);
    expect(result.error).toBeNull();
    expect(calls.length).toBe(1);
  });

  it("정확히 page 배수(2000행) → 마지막 빈 페이지 후 정상 종료", async () => {
    const { sb, calls } = makeFakeSb(mkRows(2000));
    const result = await fetchAllPages((s) => s.from("t").select("id, v"), sb, { keyCol: "id" });
    expect(result.rows.length).toBe(2000);
    expect(new Set(result.rows.map((r) => r.id)).size).toBe(2000);
    expect(calls.length).toBe(3); // 2페이지 가득 → 3번째 빈 페이지 확인 후 종료
  });

  it("커스텀 page 크기 적용", async () => {
    const { sb, calls } = makeFakeSb(mkRows(250));
    const result = await fetchAllPages((s) => s.from("t").select("id, v"), sb, { keyCol: "id", page: 100 });
    expect(result.rows.length).toBe(250);
    expect(calls.map((c) => c.limit)).toEqual([100, 100, 100]);
  });

  it("가득 찬 페이지 끝의 null 키 → error 반환 (무한루프 가드, 적대검증 F1)", async () => {
    // 가드가 없으면 cursor=null → 다음 회차가 커서 없이 같은 페이지를 다시 받아 무한루프(테스트 타임아웃).
    // fake 의 desc 정렬은 null 을 맨 뒤로 보낸다(JS 비교) — 999행 + null 1행 = 정확히 가득 찬 1000행.
    const rows = [...Array.from({ length: 999 }, (_, i) => ({ id: i + 1, v: i })), { id: null, v: "x" }];
    const { sb } = makeFakeSb(rows);
    const result = await fetchAllPages((s) => s.from("t").select("id, v"), sb, { keyCol: "id", desc: true });
    expect(result.error).toContain("커서 진행 불가");
    expect(result.rows.length).toBe(1000); // fail-open: 누적분은 돌려준다
  });

  it("select 에 keyCol 누락 → error 반환 (throw 아님)", async () => {
    // select 가 article_no 를 안 담으면 커서를 못 만들어 조용히 1페이지만 받고 끝난다.
    const rows = Array.from({ length: 2500 }, (_, i) => ({ article_no: String(1000000 + i), v: i }));
    const { sb } = makeFakeSb(rows);
    const result = await fetchAllPages(
      (s) => s.from("articles").select("v"), // ← article_no 누락
      sb,
      { keyCol: "article_no" },
    );
    expect(result.error).toContain("keyCol 'article_no' 누락");
    expect(result.rows).toEqual([]); // 잘린 1페이지를 전량인 척 돌려주지 않는다
  });
});

// ── fetchAllPages 호출처 배선 가드 (소스 grep, 세션534) ──────────────────
// 순수 함수 테스트로는 "어느 표를 어느 키·어느 방향으로 훑는가" 를 못 잡는다.
// 정규식은 좌변(구조분해 변수명)까지 고정해 함수 선언부·주석에 걸리지 않게 한다
// (.claude/rules/meta/guards-must-be-mutation-tested.md §소스 grep).
describe("fetchAllPages 호출처 배선 가드", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./sync-naver-complex.mjs", import.meta.url)),
    "utf8",
  );
  /** @param {RegExp} re */
  const block = (re) => {
    const m = src.match(re);
    expect(m?.[1]).toBeTruthy();
    return m?.[1] ?? "";
  };

  it("articles 통합 조회 = article_no 내림차순 커서", () => {
    const b = block(/const \{ rows: allArticles, error: artFetchErr \} = await fetchAllPages\(([\s\S]{0,900}?)\);/);
    expect(b).toContain('.from("articles")');
    // select "리터럴" 에 커서 키가 있어야 한다 — 바깥 keyCol 옵션 줄에도 article_no 가 있어
    // 느슨한 toContain("article_no") 는 select 에서 빼도 초록(뮤테이션 M4 실증) → 리터럴 고정.
    expect(b).toContain('"article_no, complex_no');
    expect(b).toContain('keyCol: "article_no"');
    expect(b).toContain("desc: true");          // 활성 매물이 최신 쪽에 몰려 있다(§2)
    expect(b).toContain('.eq("is_active", true)');
  });

  it("heating 조회는 생 쿼리가 아니라 fetchAllPages 경유 (not 필터 유지)", () => {
    const b = block(/const \{ rows: heatingRows, error: hErr \} = await fetchAllPages\(([\s\S]{0,900}?)\);/);
    expect(b).toContain('.from("articles")');
    expect(b).toContain('.not("heating_type", "is", null)');
    expect(b).toContain('"article_no, complex_no, heating_type"'); // select 리터럴 고정 (M4 답습)
    expect(b).toContain('keyCol: "article_no"');
    expect(b).toContain("desc: true");
  });

  it("complex_price_history 조회 = id 오름차순 커서", () => {
    const b = block(/const \{ rows: priceRows, error: prErr \} = await fetchAllPages\(([\s\S]{0,900}?)\);/);
    expect(b).toContain('.from("complex_price_history")');
    expect(b).toContain('.select("id,');        // select 에 커서 키 포함
    expect(b).toContain('keyCol: "id"');
  });

  it("fetchAllPages 가 무정렬 .range() 로 되돌아가지 않음", () => {
    const m = src.match(/export async function fetchAllPages\([\s\S]{0,1600}?\n\}/); // 세션556 빈 본문 검사로 몸통이 1,200자를 넘음
    expect(m).toBeTruthy();
    expect(m?.[0]).toContain(".order(keyCol");
    expect(m?.[0]).not.toContain(".range(");
  });
});

// ── articles 통합 fetch 컬럼 가드 (세션 356) ──────────────────────
// 4 Phase(area/trade_type/floor/maintenance)가 공유하는 단일 fetch 의 select 에
// 각 Phase 요구 컬럼이 빠짐없이 포함됐는지 검증. 미래에 Phase 가 새 컬럼을 쓰면서
// 통합 select 갱신을 깜박하면 silent 로 그 필드 집계가 비는 사고 차단.
describe("articles 통합 fetch 컬럼 가드", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./sync-naver-complex.mjs", import.meta.url)),
    "utf8",
  );
  // 통합 fetch select 문자열 추출 (allArticles 선언 라인 인근)
  const m = src.match(/allArticles[\s\S]*?\.select\(\s*"([^"]+)"/);
  const cols = (m?.[1] ?? "").split(",").map((c) => c.trim());

  const REQUIRED = [
    "complex_no",            // 모든 Phase 그룹핑 키
    "area1_m2", "area2_m2",  // Phase 1 전용률
    "direction",             // Phase 1 일조 + Phase 4 방향
    "building_name",         // Phase 1 조망
    "trade_type_name",       // Phase 2 매물수
    "floor_info",            // Phase 3b 평균층수
    "numeric_maintenance_cost", // Phase 4 관리비
  ];

  it("통합 select 가 추출됨", () => {
    expect(cols.length).toBeGreaterThan(0);
  });

  it.each(REQUIRED)("통합 select 에 %s 컬럼 포함", (col) => {
    expect(cols).toContain(col);
  });

  it("articles 별도 fetch 는 heating 1곳만 (Phase 2/3b/4 별도 fetch 제거 확인)", () => {
    // heating fetch + 통합 fetch = articles 직접 .from("articles") 2곳
    const fromArticles = (src.match(/\.from\("articles"\)/g) ?? []).length;
    expect(fromArticles).toBe(2);
  });
});

// ── complexes 무정렬 페이징 → 고유키(complex_no) 커서 회귀 가드 (세션534) ──────
// complexes 는 id 컬럼이 없어 고유키 = complex_no. 무정렬 OFFSET 으로 훑으면 6.4만행
// 3페이지 경계에서 행이 샌다(unordered-pagination-loses-rows.md §1). 커서(keyCol="complex_no")가
// 되돌아가지 않게 소스에서 직접 검사. 세션555: selectAll → fetchAllPages(한 쪽 60초 제한·다시 읽기).
describe("complexes 고유키(complex_no) 커서 페이징 가드", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./sync-naver-complex.mjs", import.meta.url)),
    "utf8",
  );

  it("complexes 조회는 fetchAllPages(..., { keyCol: \"complex_no\" }) 커서", () => {
    // 호출부를 앵커로 keyCol 캡처 — keyCol 제거·변경 시 red (뮤테이션 대상).
    const m = src.match(
      /= await fetchAllPages\(\s*\(s\) => s\.from\("complexes"\)[^;]*?,\s*sbMibunyang,\s*\{ keyCol: "([^"]+)" \}/,
    );
    expect(m?.[1]).toBe("complex_no");
  });

  it("complexes 에 무정렬 .range() 오프셋 루프가 남아있지 않음", () => {
    // .from("complexes") 직후 .range( 가 붙으면 옛 offset 페이징이 되살아난 것.
    expect(/\.from\("complexes"\)[\s\S]{0,400}?\.range\(/.test(src)).toBe(false);
  });
});

// ── apartments 조회 3곳(첫 조회·aptsForUnsold·aptsForNaver) id 커서 회귀 가드 (세션534) ──
// 무정렬 OFFSET 으로 되돌아가면 3페이지 경계에서 행이 샌다(§1). 세션555: 손제작 고리(중간 실패 시
// 읽은 데까지만 씀) → fetchAllPages + 실패하면 throw.
describe("apartments 조회 id 커서 페이징 가드", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./sync-naver-complex.mjs", import.meta.url)),
    "utf8",
  );

  it("apartments 조회에 무정렬 .range() 오프셋 루프가 남아있지 않음", () => {
    // .from("apartments") 직후 .range( 가 붙으면 옛 offset 페이징이 되살아난 것.
    expect(/\.from\("apartments"\)[\s\S]{0,400}?\.range\(/.test(src)).toBe(false);
  });

  it("apartments 조회 3곳이 전부 fetchAllPages 의 id 커서로 훑는다", () => {
    const reads = src.match(/\.from\("apartments"\)\.select\(/g) ?? [];
    const cursored = src.match(/= await fetchAllPages\(\s*\(s\) => s\.from\("apartments"\)\.select\("id, [^"]*"\),\s*sbMibunyang,\s*\{ keyCol: "id" \},?\s*\)/g) ?? [];
    expect(reads).toHaveLength(3);
    expect(cursored).toHaveLength(3);
  });
});

// ── 진짜 supabase-js 로 「응답 없음」 만들기 (세션555) ─────────────
/** 시간이 이미 다 된 신호를 준다 — 60초를 실제로 기다리지 않는다. */
const timedOutSignals = () => vi.spyOn(AbortSignal, "timeout").mockImplementation(() =>
  AbortSignal.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")));
/** 아래 가짜 fetch 가 slow 주소를 받은 횟수. */
let slowCalls = 0;
/** 가짜는 fetch 뿐: 주소에 stuck 이 있으면 신호가 끊길 때까지 답이 없고, slow 는 DB 시간 초과, 나머지는 바로 답한다. */
const realClient = () => /** @type {any} */ (createClient("http://localhost:1", "test-key", {
  auth: { autoRefreshToken: false, persistSession: false },
  global: {
    fetch: /** @type {any} */ ((/** @type {unknown} */ url, /** @type {RequestInit} */ init) => {
      // slow = DB 가 8초에 끊은 조회 — PostgREST 가 실제로 돌려주는 꼴(500 + code 57014)
      if (String(url).includes("slow")) {
        slowCalls++;
        return Promise.resolve(new Response(JSON.stringify({ code: "57014", details: null, hint: null, message: "canceling statement due to statement timeout" }), { status: 500, headers: { "Content-Type": "application/json" } }));
      }
      if (!String(url).includes("stuck")) return Promise.resolve(new Response("[]", { status: 200 }));
      return new Promise((_, reject) => {
        const sig = /** @type {AbortSignal} */ (init.signal);
        if (sig.aborted) reject(sig.reason);
        else sig.addEventListener("abort", () => reject(sig.reason));
      });
    }),
  },
}));
const TIMEOUT = { message: "TimeoutError: The operation was aborted due to timeout" };
const DB_ERROR = { message: "canceling statement due to statement timeout" };
/** 다시 읽어도 같은 DB 오류(칸 없음) — 다시 읽지 않는다. */
const SQL_ERROR = { message: "column articles.nope does not exist", code: "42703" };

// ── 읽기 한 쪽 60초 제한 + 다시 읽기 (세션555) ─────────────────────
describe("readWithRetry — 응답이 안 왔을 때만 다시 읽는다", () => {
  beforeEach(() => { sleep.mockClear(); });
  /** @param {any[]} answers */
  const reader = (answers) => {
    let n = 0;
    const query = vi.fn(async (/** @type {AbortSignal} */ _signal) => answers[Math.min(n++, answers.length - 1)]);
    return query;
  };

  it("시간 초과 뒤 두 번째에 성공 → 그 결과 · 2초 한 번만 쉼 · 시도마다 새 60초 신호", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      const q = reader([{ data: null, error: TIMEOUT }, { data: [1], error: null }]);
      expect(await readWithRetry(q)).toEqual({ data: [1], error: null });
      expect(q).toHaveBeenCalledTimes(2);
      expect(q.mock.calls[0][0]).not.toBe(q.mock.calls[1][0]);
      expect(spy.mock.calls).toEqual([[60_000], [60_000]]);
      expect(sleep.mock.calls).toEqual([[2_000]]);
    } finally { spy.mockRestore(); }
  });

  it("세 번 다 응답 없음 → 3번에서 멈추고 마지막 오류를 돌려준다(2초·5초)", async () => {
    const q = reader([{ data: null, error: { message: "TypeError: fetch failed" } }]);
    expect(await readWithRetry(q)).toEqual({ data: null, error: { message: "TypeError: fetch failed" } });
    expect(q).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[2_000], [5_000]]);
  });

  it("DB 시간 초과(statement timeout)도 같은 쪽을 다시 읽는다 — 메시지만·코드만 와도 · 로그는 「DB 시간 초과」", async () => {
    log.mockClear();
    const q = reader([{ data: null, error: DB_ERROR }, { data: null, error: { message: "x", code: "57014" } }, { data: [1], error: null }]);
    expect(await readWithRetry(q)).toEqual({ data: [1], error: null });
    expect(q).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[2_000], [5_000]]);
    expect(log.mock.calls.map((/** @type {any[]} */ c) => c[1])).toEqual([
      "  읽기 DB 시간 초과(1번째) — 2초 뒤 다시: canceling statement due to statement timeout",
      "  읽기 DB 시간 초과(2번째) — 5초 뒤 다시: x",
    ]);
  });

  it("DB 시간 초과가 세 번 이어지면 3번에서 멈추고 그 오류를 돌려준다", async () => {
    const q = reader([{ data: null, error: DB_ERROR }]);
    expect((await readWithRetry(q)).error).toEqual(DB_ERROR);
    expect(q).toHaveBeenCalledTimes(3);
  });

  it("그 밖의 DB 오류(칸 없음·문법)는 다시 읽지 않는다", async () => {
    const q = reader([{ data: null, error: SQL_ERROR }]);
    expect((await readWithRetry(q)).error).toEqual(SQL_ERROR);
    expect(q).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(isStatementTimeout(SQL_ERROR)).toBe(false);
    expect(isNoAnswer(DB_ERROR)).toBe(false); // 쓰기 연속 셈의 뜻은 그대로 — DB 시간 초과는 「응답 없음」이 아니다
  });

  it("실제 supabase-js 가 돌려주는 DB 시간 초과(500 + 57014)를 알아보고 세 번 읽는다", async () => {
    slowCalls = 0;
    const sb = realClient();
    const res = await readWithRetry((signal) => sb.from("slow").select("id").abortSignal(signal));
    expect(isStatementTimeout(res.error)).toBe(true);
    expect(res.error?.code).toBe("57014");
    expect(slowCalls).toBe(3);
  });

  it("실제 supabase-js 의 시간 초과가 「응답 없음」으로 판정된다(글자 꼴이 바뀌면 빨강)", async () => {
    const spy = timedOutSignals();
    try {
      const sb = realClient();
      const { rows, error } = await fetchAllPages((s) => s.from("stuck").select("id"), sb, { keyCol: "id" });
      expect(rows).toEqual([]);
      expect(isNoAnswer({ message: error ?? "" })).toBe(true);
      expect(spy).toHaveBeenCalledTimes(3);
    } finally { spy.mockRestore(); }
  });

  it("fetchAllPages 는 끊긴 그 페이지만 다시 읽는다 — 전량·중복 0", async () => {
    const { sb, calls } = makeFakeSb(Array.from({ length: 2500 }, (_, i) => ({ id: i })), { errorOnCall: 2, errorMsg: TIMEOUT.message });
    const { rows, error } = await fetchAllPages((s) => s.from("t").select("id"), sb, { keyCol: "id" });
    expect(error).toBeNull();
    expect(rows.map((r) => r.id)).toEqual(Array.from({ length: 2500 }, (_, i) => i));
    expect(calls.map((c) => c.cursor)).toEqual([null, 999, 999, 1999]);
  });
});

/**
 * 어느 시험 단지와도 안 이어지는 활성 매물 1건 — 활성 매물이 통째로 0건이면 회차가 멈추므로(그집얼마 세션574),
 * 「이 단지엔 매물이 없다」를 보는 시험은 빈 표 대신 이 행을 넣는다.
 */
const UNRELATED_ARTICLE = {
  article_no: "0-OTHER", complex_no: "CX-OTHER", area1_m2: null, area2_m2: null, direction: null, building_name: null,
  trade_type_name: null, floor_info: null, numeric_maintenance_cost: null, last_seen_at: null,
};

// ── 반만 읽고 쓰지 않기 — 실전 경로(main()) (세션555) ────────────────
// 2026-12-14 회차가 아파트 재조회 자리에서 응답 없이 멈췄다. 제한만 걸면 읽은 데까지로 계산해 적은 값을 쓰므로,
// 끝내 못 읽으면 회차를 실패로 끝내고 그 자리 뒤의 쓰기는 0 이어야 한다.
describe("main() — 끝내 못 읽으면 쓰지 않고 회차 실패", () => {
  beforeEach(() => { sleep.mockClear(); recordCollectorRun.mockClear(); getMibuyangSupabase.mockReset(); });

  /**
   * 조회마다 상태를 따로 든 가짜 DB. @param {(q: any, nth: number) => any} [override] 돌려주면 그 조회의 답이 된다(nth = 같은 이름 조회의 몇 번째)
   * @param {(q: any, nth: number) => any} [writeAnswer] 돌려주면 그 쓰기의 답이 된다(nth = 몇 번째 쓰기)
   */
  function makeDb(override = () => undefined, writeAnswer = () => undefined) {
    /** @type {any[]} */
    const reads = [];
    /** @type {any[]} */
    const writes = [];
    /** @type {Record<string, number>} */
    const seen = {};
    const apt = {
      id: "A1", name: "롯데캐슬", lat: 37.5, lng: 127.0, completion: "202001", floor_area_ratio: null, heating: null,
      units: 10, naver_sell_count: null, naver_jeonse_count: null, naver_wolse_count: null,
    };
    const cpx = { complex_no: "C1", complex_name: "롯데캐슬", latitude: 37.5, longitude: 127.0, floor_area_ratio: 250, use_approve_ymd: "20010101" };
    /** 매물 1,200건 — 한 쪽이 1,000건이라 두 쪽에 걸친다. @param {number} i */
    const art = (i) => ({
      article_no: String(9000 - i), complex_no: "C1", trade_type_name: "매매", heating_type: "개별난방",
      direction: "남향", floor_info: "3/15", numeric_maintenance_cost: 100000, last_seen_at: "2026-10-01T03:00:00+00:00",
    });
    const arts = Array.from({ length: 1200 }, (_, i) => art(i));
    /** @param {any} q */
    const nameOf = (q) => {
      if (q.table === "articles") return q.cols.includes("heating_type") ? "heating" : "articles";
      if (q.table === "apartments") return q.cols.includes("units") ? "재조회-매물수" : q.cols.includes("naver_fetched_at") ? "재조회-naver" : "apartments";
      return q.table;
    };
    /** @param {any} q */
    const answer = (q) => {
      if (q.row) { writes.push(q); return writeAnswer(q, writes.length) ?? { error: null }; }
      const name = nameOf(q);
      q.name = name;
      reads.push(q);
      seen[name] = (seen[name] ?? 0) + 1;
      const o = override(q, seen[name]);
      if (o) return o;
      if (name === "complexes") return { data: [cpx], error: null };
      if (q.table === "articles") return { data: arts.filter((a) => q.cursor == null || a.article_no < q.cursor).slice(0, 1000), error: null };
      if (q.table === "apartments") return { data: [apt], error: null };
      if (name === "complex_price_history") return { data: [{ id: 1, complex_no: "C1", trade_type: "A1", price_avg: 50000 }], error: null };
      return { data: null, error: { message: "relation does not exist" } };
    };
    const from = (/** @type {string} */ table) => {
      /** @type {any} */
      const q = { table, cols: "", cursor: null, row: null, signal: null };
      /** @type {any} */
      const b = {
        select: (/** @type {string} */ c) => { q.cols = c; return b; },
        update: (/** @type {any} */ r) => { q.row = r; return b; },
        abortSignal: (/** @type {AbortSignal} */ x) => { q.signal = x; return b; },
        gt: (/** @type {string} */ _c, /** @type {any} */ v) => { q.cursor = v; return b; },
        lt: (/** @type {string} */ _c, /** @type {any} */ v) => { q.cursor = v; return b; },
        eq: () => b, not: () => b, order: () => b, limit: () => b, range: () => b,
        then: (/** @type {any} */ ok, /** @type {any} */ no) => Promise.resolve().then(() => answer(q)).then(ok, no),
      };
      return b;
    };
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ ({ from }));
    return { reads, writes, merged: () => Object.assign({}, ...writes.map((w) => w.row)), count: (/** @type {string} */ n) => seen[n] ?? 0 };
  }
  const FAIL = { data: null, error: TIMEOUT };
  const run = () => main({ now: new Date("2026-10-04T23:00:00Z") });

  it("대조군: 다 읽히면 네 Phase 가 다 쓰고, 읽기·쓰기 전부에 시간 제한 신호가 붙는다", async () => {
    const db = makeDb();
    await run();
    expect(db.merged()).toMatchObject({
      floor_area_ratio: 250, heating: "개별난방", naver_sell_count: 1200, naver_nearby_median: 50000, avg_maintenance_cost: 100000,
    });
    expect(new Set(db.reads.map((q) => q.name))).toEqual(
      new Set(["complexes", "heating", "complex_links", "apartments", "articles", "재조회-매물수", "complex_price_history", "재조회-naver"]));
    for (const q of [...db.reads, ...db.writes]) expect(q.signal, q.name).toBeInstanceOf(AbortSignal);
    // 그집얼마 세션574: 매물 확인 시각 재료 — 이 칸들을 안 읽으면 날짜가 전부 비워진다(가짜 DB 는 select 를 안 거른다)
    const cols = (/** @type {string} */ n) => db.reads.find((q) => q.name === n).cols;
    expect(cols("articles")).toMatch(/\blast_seen_at\b/);
    expect(cols("재조회-매물수")).toMatch(/\bnaver_fetched_at\b/);
  });

  it("매물 둘째 쪽이 한 번 끊겨도 다시 읽어 매물 수가 온전하다", async () => {
    const db = makeDb((q, nth) => (q.name === "articles" && nth === 2 ? FAIL : undefined));
    await run();
    expect(db.merged().naver_sell_count).toBe(1200);
    expect(sleep.mock.calls).toEqual([[2_000]]);
  });

  it.each([
    ["complexes", []],
    ["apartments", []],
    ["articles", []],
    ["재조회-매물수", ["floor_area_ratio"]],
    ["complex_price_history", ["floor_area_ratio", "naver_sell_count"]],
    ["재조회-naver", ["floor_area_ratio", "naver_sell_count"]],
  ])("%s 를 세 번 다 못 읽으면 throw + failure 기록 + 그 뒤 쓰기 0", async (name, written) => {
    const db = makeDb((q) => (q.name === name ? FAIL : undefined));
    await expect(run()).rejects.toThrow(/조회 실패: TimeoutError/);
    expect(db.count(name)).toBe(3);
    const row = db.merged();
    const keys = ["floor_area_ratio", "naver_sell_count", "naver_nearby_median", "avg_maintenance_cost"];
    expect(keys.filter((k) => k in row)).toEqual(written);
    expect(recordCollectorRun).toHaveBeenCalledWith("sync-naver", expect.objectContaining({ status: "failure" }));
  });

  it.each([
    ["complexes", "complexes 조회 실패: 0건"],
    ["articles", "articles 통합 조회 실패: 활성 매물 0건"],
  ])("%s 가 오류 없이 0건으로 읽히면 throw + failure 기록 + 쓰기 0 (전 단지 확인 시각을 지우지 않는다 — 그집얼마 세션574)", async (name, message) => {
    const db = makeDb((q) => (q.name === name ? { data: [], error: null } : undefined));
    await expect(run()).rejects.toThrow(message);
    expect(db.writes).toEqual([]);
    expect(recordCollectorRun).toHaveBeenCalledWith("sync-naver", expect.objectContaining({ status: "failure", errorMessage: message }));
  });

  it("매물 수집이 꺼져 있어도 매물 조회가 오류면 throw + failure 기록 + 쓰기 0 (0건은 넘어가도 오류는 안 넘어간다)", async () => {
    const db = makeDb((q) => (q.name === "articles" ? { data: null, error: SQL_ERROR } : undefined));
    naverLand.on = false;
    try { await expect(run()).rejects.toThrow("articles 통합 조회 실패: column articles.nope"); } finally { naverLand.on = true; }
    expect(db.writes).toEqual([]);
    expect(recordCollectorRun).toHaveBeenCalledWith("sync-naver", expect.objectContaining({ status: "failure" }));
  });

  it("매물 첫 쪽만 읽고 둘째 쪽에서 DB 오류(칸 없음) → 다시 읽지 않고 throw · 1,000건으로 계산한 값을 쓰지 않는다", async () => {
    const db = makeDb((q) => (q.name === "articles" && q.cursor != null ? { data: null, error: SQL_ERROR } : undefined));
    await expect(run()).rejects.toThrow("articles 통합 조회 실패: column articles.nope");
    expect(db.count("articles")).toBe(2);
    expect(sleep).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });

  it("매물 둘째 쪽이 DB 시간 초과(8초)로 한 번 끊겨도 다시 읽어 회차가 끝까지 간다(#933 🟡1)", async () => {
    const db = makeDb((q, nth) => (q.name === "articles" && nth === 2 ? { data: null, error: { ...DB_ERROR, code: "57014" } } : undefined));
    await run();
    expect(db.count("articles")).toBe(3);
    expect(db.merged()).toMatchObject({ naver_sell_count: 1200, avg_maintenance_cost: 100000 });
    expect(sleep.mock.calls).toEqual([[2_000]]);
    expect(recordCollectorRun).toHaveBeenCalledWith("sync-naver", expect.objectContaining({ status: "success" }));
  });

  describe("바로 끊기는 쓰기는 멈추지 않되 회차 끝에 경고(WARN_STEPS)를 남긴다(세션556 적대 🟡1)", () => {
    const apts40 = Array.from({ length: 40 }, (_, i) => ({
      id: `A${String(i).padStart(2, "0")}`, name: "롯데캐슬", lat: 37.5, lng: 127.0, completion: "202001", floor_area_ratio: null, heating: null,
    }));
    /**
     * Phase 1 쓰기(floor_area_ratio 를 쓰는 것)만 okCount 건 뒤부터 즉시 실패 — 실제 시계라 60초가 안 돼 멈추지 않는다.
     * @param {number} okCount @param {{ message: string; code?: string }} [err] 기본 = 응답 없음(시간 초과)
     */
    const phase1CutAfter = (okCount, err = TIMEOUT) => {
      let n = 0;
      return (/** @type {any} */ q) => ("floor_area_ratio" in q.row && ++n > okCount ? { error: err } : undefined);
    };
    const lastRec = () => recordCollectorRun.mock.calls.at(-1)?.[1];

    it("40건 중 5건 뒤 35건이 바로 끊김 → 끝까지 가고 success + WARN_STEPS: Phase1 쓰기 응답 없음 35건", async () => {
      makeDb((q) => (q.name === "apartments" ? { data: apts40, error: null } : undefined), phase1CutAfter(5));
      await run();
      expect(lastRec()).toMatchObject({ status: "success", errorMessage: "WARN_STEPS: Phase1 쓰기 응답 없음 35건" });
      const { extractWarnRuns } = await import("../monitor-briefing.mjs");
      expect(extractWarnRuns([{ collector: "sync-naver", status: "success", error_message: lastRec().errorMessage }]))
        .toEqual([{ collector: "sync-naver", steps: ["Phase1 쓰기 응답 없음 35건"] }]);
    });

    it("반대 방향: 응답 없음 29건이면 경고 없음(errorMessage null)", async () => {
      makeDb((q) => (q.name === "apartments" ? { data: apts40, error: null } : undefined), phase1CutAfter(11));
      await run();
      expect(lastRec()).toMatchObject({ status: "success", errorMessage: null });
    });

    it("경계: 응답 없음이 정확히 30건이면 경고(30 이상)", async () => {
      makeDb((q) => (q.name === "apartments" ? { data: apts40, error: null } : undefined), phase1CutAfter(10));
      await run();
      expect(lastRec()).toMatchObject({ status: "success", errorMessage: "WARN_STEPS: Phase1 쓰기 응답 없음 30건" });
    });

    it("DB 가 답한 오류(500)는 응답 없음이 아니라 몇 건이어도 경고에 안 센다", async () => {
      // Phase 1 은 40건 전부 DB 답 오류, 나머지 Phase 는 성공 — 성공이 있어서 「성공 0 이면 WARN 안 씀」 조건에 가려지지 않는다
      makeDb((q) => (q.name === "apartments" ? { data: apts40, error: null } : undefined), phase1CutAfter(0, { message: "internal server error", code: "XX000" }));
      await run();
      expect(lastRec()).toMatchObject({ status: "success", fail: 40, errorMessage: null });
      expect(lastRec().ok).toBeGreaterThan(0);
    });

    it("두 Phase 가 각각 30건 넘게 끊기면 쉼표로 이어 두 단계 — 브리핑이 둘로 읽는다", async () => {
      let p1 = 0, p4 = 0;
      makeDb((q) => (q.name === "apartments" ? { data: apts40, error: null } : undefined), (/** @type {any} */ q) => {
        if ("floor_area_ratio" in q.row) return ++p1 > 5 ? { error: TIMEOUT } : undefined;
        if ("primary_direction" in q.row) return ++p4 > 5 ? { error: TIMEOUT } : undefined;
        return undefined;
      });
      await run();
      expect(lastRec()).toMatchObject({ status: "success", errorMessage: "WARN_STEPS: Phase1 쓰기 응답 없음 35건,Phase4 쓰기 응답 없음 35건" });
      const { extractWarnRuns } = await import("../monitor-briefing.mjs");
      expect(extractWarnRuns([{ collector: "sync-naver", status: "success", error_message: lastRec().errorMessage }])[0].steps).toHaveLength(2);
    });

    it("경계: 회차 성공이 정확히 1건이면 WARN 을 남긴다 · 감시 ② 0건(성공 0 일 때만 WARN 을 안 씀)", async () => {
      makeDb((q) => (q.name === "apartments" ? { data: apts40, error: null } : undefined), (_q, nth) => (nth <= 1 ? undefined : { error: TIMEOUT }));
      await run();
      const rec = lastRec();
      expect(rec).toMatchObject({ status: "success", ok: 1 });
      expect(rec.errorMessage).toMatch(/^WARN_STEPS: Phase1 쓰기 응답 없음 39건,/);
      const { checkEmptyRuns } = await import("../monitor-collectors.mjs");
      expect(checkEmptyRuns([{ collector: "sync-naver", status: rec.status, ok_count: rec.ok, skip_count: rec.skip, fail_count: rec.fail, error_message: rec.errorMessage }])).toEqual([]);
    });

    it("쓰기가 전부 바로 끊겨 성공 0 이면 WARN 을 안 쓴다 — 감시 ② 「처리 0건」이 그대로 운다(재검사 🟠1)", async () => {
      makeDb((q) => (q.name === "apartments" ? { data: apts40, error: null } : undefined), () => ({ error: TIMEOUT }));
      await run();
      const rec = lastRec();
      expect(rec).toMatchObject({ status: "success", ok: 0, skip: 0, errorMessage: null });
      expect(rec.fail).toBeGreaterThanOrEqual(80);
      const { checkEmptyRuns } = await import("../monitor-collectors.mjs");
      const row = { collector: "sync-naver", status: rec.status, ok_count: rec.ok, skip_count: rec.skip, fail_count: rec.fail, error_message: rec.errorMessage };
      expect(checkEmptyRuns([row])).toHaveLength(1);
    });
  });

  it("쓰기가 멈춘 회차도 그때까지 쓴 성공·실패 수를 회차 기록에 남긴다(#933 🟡3)", async () => {
    // 아파트 40곳이 한 단지에 짝지어져 Phase 1 이 40건을 쓴다 — 앞 5건만 성공, 나머지는 응답 없음.
    const apts = Array.from({ length: 40 }, (_, i) => ({
      id: `A${String(i).padStart(2, "0")}`, name: "롯데캐슬", lat: 37.5, lng: 127.0, completion: "202001", floor_area_ratio: null, heating: null,
    }));
    const db = makeDb((q) => (q.name === "apartments" ? { data: apts, error: null } : undefined), (_q, nth) => (nth <= 5 ? undefined : { error: TIMEOUT }));
    let t = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (t += 30_000)); // 부를 때마다 30초 — 실제로 안 기다린다
    try {
      const msg = await run().then(() => "안 멈춤", (/** @type {Error} */ e) => e.message);
      const m = /쓰기 중단\(성공 (\d+) · 실패 (\d+) · 안 함 (\d+)\)/.exec(msg);
      expect(m, msg).not.toBeNull();
      const [ok, fail] = [Number(m?.[1]), Number(m?.[2])];
      expect(ok).toBe(5);
      expect(fail).toBeGreaterThanOrEqual(30);
      expect(db.writes).toHaveLength(ok + fail);
      expect(recordCollectorRun).toHaveBeenCalledWith("sync-naver", expect.objectContaining({ status: "failure", ok, fail }));
    } finally { clock.mockRestore(); }
  });

  it("난방을 반만 읽으면 그 회차 난방은 통째로 안 쓰고 나머지는 계속한다", async () => {
    const db = makeDb((q) => (q.name === "heating" && q.cursor != null ? { data: null, error: DB_ERROR } : undefined));
    await run();
    expect(db.merged()).not.toHaveProperty("heating");
    expect(db.merged()).toMatchObject({ floor_area_ratio: 250, naver_sell_count: 1200 });
    expect(recordCollectorRun).toHaveBeenCalledWith("sync-naver", expect.objectContaining({ status: "success" }));
  });

  it("complex_links 를 끝내 못 읽어도 이름 짝짓기로 계속한다", async () => {
    const db = makeDb((q) => (q.name === "complex_links" ? FAIL : undefined));
    await run();
    expect(db.count("complex_links")).toBe(3);
    expect(db.merged()).toMatchObject({ floor_area_ratio: 250, naver_sell_count: 1200 });
  });
});

// ── 응답 없는 쓰기가 줄줄이면 멈춘다 (세션555) ─────────────────────
describe("flushUpdates — 연속 30건 응답 없음 + 첫 실패부터 60초면 중단", () => {
  beforeEach(() => { logError.mockClear(); });
  /**
   * @param {(n: number) => ({ message: string } | null)} errorAt n = 몇 번째 쓰기(1부터)
   * @param {number} [total]
   * @param {(n: number) => number} [clockAt] 지금까지 n건을 시작했을 때의 시각(ms) — 기본 한 건에 3초
   */
  const run = (errorAt, total = 300, clockAt = (n) => n * 3_000) => {
    let n = 0;
    const sb = /** @type {any} */ ({
      from: () => ({ update: () => ({ eq: () => ({ abortSignal: () => Promise.resolve({ error: errorAt(++n) }) }) }) }),
    });
    const updates = Array.from({ length: total }, (_, i) => ({ id: `u${i}`, name: `U${i}`, row: {} }));
    return { done: flushUpdates(sb, updates, "naver", { nowMs: () => clockAt(n) }), started: () => n };
  };
  /** @param {Promise<any>} p */
  const caught = (p) => p.then(() => null, (/** @type {Error & { partial?: any }} */ e) => e);

  it("멈춤 시간 조건 = 60초", () => {
    expect(WRITE_STOP_MIN_MS).toBe(60_000);
  });

  it("30건 연속 → throw · 떠 있던 것 말고는 더 시작하지 않는다 · 성공/실패/안 한 수를 적고 Error 에도 싣는다", async () => {
    const r = run((n) => (n <= 5 ? null : TIMEOUT));
    const e = await caught(r.done);
    expect(r.started()).toBeGreaterThanOrEqual(35);
    expect(r.started()).toBeLessThanOrEqual(44); // 35건째에 멈춤 + 같이 떠 있던 9건
    const failed = r.started() - 5;
    expect(e?.message).toBe(`naver UPDATE 응답 없음 연속 30건 이상 · 60초 넘게 — 쓰기 중단(성공 5 · 실패 ${failed} · 안 함 ${300 - r.started()})`);
    expect(e?.partial).toEqual({ ok: 5, fail: failed });
    expect(logError).toHaveBeenCalledTimes(failed);
  });

  it("바로(0.1초) 실패하는 끊김은 30건을 넘어도 60초가 안 되면 멈추지 않는다(#933 🟡2)", async () => {
    expect(await run((n) => (n <= 5 ? null : TIMEOUT), 300, (n) => n * 100).done).toEqual({ ok: 5, fail: 295 });
  });

  it("성공이 끼면 연속과 함께 첫 실패 시각도 새로 — 옛 실패 시각으로 60초를 재지 않는다", async () => {
    // 1건 실패 → 99건 성공(1초씩, 100초) → 200건 바로 실패(0.1초씩, 20초). 새 연속은 20초라 안 멈춘다.
    const clockAt = (/** @type {number} */ n) => (n <= 100 ? n * 1_000 : 100_000 + (n - 100) * 100);
    expect(await run((n) => (n === 1 || n > 100 ? TIMEOUT : null), 300, clockAt).done).toEqual({ ok: 99, fail: 201 });
  });

  it("연속은 200건 묶음 경계를 넘어 이어진다 — 앞 묶음 끝 15건 + 다음 묶음 첫 15건 = 30 → 멈춤", async () => {
    const e = await caught(run((n) => (n > 185 && n <= 215 ? TIMEOUT : null), 400).done);
    expect(e?.message).toMatch(/^naver UPDATE 응답 없음 연속 30건 이상/);
    expect(e?.partial.fail).toBe(30);
    expect(e?.partial.ok).toBeLessThan(370); // 멈춘 뒤 나머지는 시작하지 않았다
  });

  it("29건 연속 뒤 성공이 끼면 계속 쓴다", async () => {
    const r = run((n) => (n % 30 === 0 ? null : { message: "TypeError: fetch failed" }));
    expect(await r.done).toEqual({ ok: 10, fail: 290 });
  });

  it("DB 가 답한 오류는 몇 건이 이어져도 멈추지 않고, 응답 없음의 연속도 끊는다", async () => {
    expect(await run(() => DB_ERROR).done).toEqual({ ok: 0, fail: 300 });
    expect(await run((n) => (n % 30 === 0 ? DB_ERROR : TIMEOUT)).done).toEqual({ ok: 0, fail: 300 });
  });

  it("멈추기로 한 뒤 떠 있던 쓰기가 늦게 성공해도 이어 쓰지 않는다", async () => {
    /** @type {Array<(r: { error: { message: string } | null }) => void>} */
    const inFlight = [];
    let started = 0;
    const sb = /** @type {any} */ ({
      from: () => ({ update: () => ({ eq: () => ({ abortSignal: () => new Promise((res) => { started++; inFlight.push(res); }) }) }) }),
    });
    const updates = Array.from({ length: 300 }, (_, i) => ({ id: `u${i}`, name: `U${i}`, row: {} }));
    let t = 0; // 한 건이 60초 매달리다 끊기는 꼴 — 답 하나마다 3초씩 흐른다
    const done = flushUpdates(sb, updates, "", { nowMs: () => t }).then(() => "안 멈춤", (/** @type {Error} */ e) => e.message);
    const settle = () => new Promise((r) => setImmediate(r)); // 줄 서 있던 다음 쓰기가 자리를 채울 틈
    await settle();
    for (let i = 0; i < 30; i++) { t += 3_000; inFlight.shift()?.({ error: TIMEOUT }); await settle(); }
    expect(inFlight).toHaveLength(9); // 30번째가 끝난 자리는 안 채워졌고, 먼저 떠난 9건은 아직 답이 없다
    while (inFlight.length > 0) { inFlight.shift()?.({ error: null }); await settle(); }
    expect(await done).toBe("UPDATE 응답 없음 연속 30건 이상 · 60초 넘게 — 쓰기 중단(성공 9 · 실패 30 · 안 함 261)");
    expect(started).toBe(39);
  });
});

// ── flushUpdates 반환 형태 (collector_runs fail 집계용, 세션 373) ──────
describe("flushUpdates {ok, fail} 반환", () => {
  it("빈 배열 → { ok: 0, fail: 0 }", async () => {
    expect(await flushUpdates(/** @type {any} */ ({}), [], "")).toEqual({ ok: 0, fail: 0 });
  });

  it("성공·실패 섞임 → ok·fail 비대칭 정확 집계 (ok≠fail, 스왑 버그 차단)", async () => {
    // 3건 중 2건 성공·1건 실패 → ok=2, fail=1 (대칭이면 ok↔fail 스왑 버그 못 잡음)
    let call = 0;
    const sb = /** @type {any} */ ({
      from: () => ({
        update: () => ({
          eq: () => {
            call++;
            const error = call === 2 ? { message: "boom" } : null;
            return { abortSignal: () => Promise.resolve({ error }) };
          },
        }),
      }),
    });
    const updates = [
      /** @type {any} */ ({ id: "a", name: "A", row: {} }),
      /** @type {any} */ ({ id: "b", name: "B", row: {} }),
      /** @type {any} */ ({ id: "c", name: "C", row: {} }),
    ];
    expect(await flushUpdates(sb, updates, "test")).toEqual({ ok: 2, fail: 1 });
  });

  it("응답이 안 오는 쓰기는 시간 제한 뒤 fail 로 세고 나머지는 계속 쓴다 (실제 supabase-js · 던지지 않음)", async () => {
    logError.mockClear();
    const spy = timedOutSignals();
    try {
      const updates = ["a", "stuck", "c"].map((id) => ({ id, name: `이름-${id}`, row: { x: 1 } }));
      expect(await flushUpdates(realClient(), updates, "naver")).toEqual({ ok: 2, fail: 1 });
    } finally { spy.mockRestore(); }
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError.mock.calls[0][1]).toMatch(/이름-stuck naver UPDATE 실패: TimeoutError/);
  });

  it("한 건마다 60초 신호를 쓰기가 시작될 때 만든다 (줄 서는 시간은 제한에 안 들어감)", async () => {
    const spy = vi.spyOn(AbortSignal, "timeout");
    try {
      /** @type {Array<() => void>} */
      const release = [];
      const sb = /** @type {any} */ ({
        from: () => ({ update: () => ({ eq: () => ({
          abortSignal: () => new Promise((resolve) => release.push(() => resolve({ error: null }))),
        }) }) }),
      });
      const updates = Array.from({ length: 15 }, (_, i) => ({ id: `u${i}`, name: `U${i}`, row: {} }));
      const done = flushUpdates(sb, updates, "");
      await vi.waitFor(() => expect(release).toHaveLength(10));
      expect(spy).toHaveBeenCalledTimes(10); // 동시 10건 — 기다리는 5건의 시계는 아직 안 간다
      expect(spy).toHaveBeenCalledWith(60_000);
      release.splice(0).forEach((f) => f());
      await vi.waitFor(() => expect(release).toHaveLength(5));
      release.splice(0).forEach((f) => f());
      expect(await done).toEqual({ ok: 15, fail: 0 });
      expect(spy).toHaveBeenCalledTimes(15);
    } finally {
      spy.mockRestore();
    }
  });
});

// ── main() collector_runs 기록 (텔레그램 감시 편입, 세션 373) ──────
describe("main() recordCollectorRun 편입", () => {
  beforeEach(() => {
    recordCollectorRun.mockClear();
    getMibuyangSupabase.mockReset();
  });

  it("complexes 조회 실패 → throw + status=failure 기록", async () => {
    // 첫 supabase 호출(complexes fetchAllPages 커서)에서 에러 반환 → throw.
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ ({
      from: () => ({
        select: () => ({
          abortSignal: () => ({
            order: () => ({
              limit: () => Promise.resolve({ data: null, error: { message: "boom" } }),
            }),
          }),
        }),
      }),
    }));

    await expect(main()).rejects.toThrow("complexes 조회 실패: boom");
    expect(recordCollectorRun).toHaveBeenCalledWith(
      "sync-naver",
      expect.objectContaining({ status: "failure", errorMessage: "complexes 조회 실패: boom" }),
    );
  });

  it("정상 종료(쓸 것 없음) → status=success / ok=0 / fail=0 기록", async () => {
    // 단지·매물은 서로 안 이어지는 1건씩(0건이면 회차가 멈춘다 — 그집얼마 세션574), 나머지 표는 빈 배열 → 4 Phase 전부 통과, throw 없음.
    // 페이지 읽기는 전부 fetchAllPages 커서 경로(세션555 — 시간 제한·다시 읽기 때문에 selectAll 을 안 쓴다).
    // → .not() 도 체인 가능해야 한다(뒤에 .order().limit() 이 붙는다).
    const emptyResult = { data: [], error: null };
    /** @type {Record<string, any[]>} */
    const firstPage = { complexes: [{ complex_no: "C1", complex_name: "아무단지" }], articles: [UNRELATED_ARTICLE] };
    const chainOf = (/** @type {string} */ table) => {
      /** @type {any} */
      const chain = {
        select: () => chain,
        eq: () => chain,
        not: () => chain,
        abortSignal: () => chain,
        range: () => Promise.resolve(emptyResult),
        order: () => chain,
        limit: () => Promise.resolve({ data: firstPage[table] ?? [], error: null }),
        gt: () => Promise.resolve(emptyResult),
        lt: () => Promise.resolve(emptyResult),
      };
      return chain;
    };
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ ({ from: chainOf }));

    await main();
    expect(recordCollectorRun).toHaveBeenCalledWith(
      "sync-naver",
      expect.objectContaining({ status: "success", ok: 0, fail: 0, skip: 0 }),
    );
  });
});

// ── Phase 1 거리 게이트 — 실전 경로(main()) 회귀 가드 (세션536) ──────────
// withinMatchRange 를 직접 호출하는 단위 테스트만으로는 "Phase 1 루프가 실제로 그 반환값을
// 써서 skip 하는가"를 증명 못한다([[guards-must-be-mutation-tested]] §"테스트가 실제 경로를
// 지나는가" — sanitize 가 값을 눌러 단위테스트만 green 이던 세션508/512 재발 패턴과 같은 함정).
// 그래서 main() 을 실제로 실행해 "가까운 단지 값은 채워지고 먼 단지 값은 안 채워진다"를
// apartments.update() 호출 자체로 검증한다.
describe("Phase 1 거리 게이트 — 실전 경로(main()) 회귀 가드", () => {
  beforeEach(() => {
    recordCollectorRun.mockClear();
    getMibuyangSupabase.mockReset();
  });

  /**
   * 테이블별로 라우팅하는 fake Supabase. complexes/apartments 는 지정한 행을 그대로 돌려주고
   * (selectAll 커서는 1페이지 미만이면 그 즉시 종료하므로 order/limit 인자는 무시해도 무방),
   * articles 는 무관한 1건(0건이면 회차가 멈춘다), 그 외(complex_price_history 등)는 빈 배열 — Phase 2~4 가 자연히 무동작(집계가
   * 비어 write 0건)이 되어 Phase 1 만 격리해서 본다. complex_links 는 range() 에서 error 를
   * 반환해 이름 유사도 폴백을 유도한다(이 레포 DB 의 실제 상태와 동일 — complex_links 미존재).
   *
   * ⚠️ update()/eq() 는 동시성(BATCH 슬라이스 + semaphore) 아래서도 안전 — .from()→.update()→
   * .eq() 세 호출이 그 사이 await 없이 한 번에(동기적으로) 실행되고 .eq() 안에서 즉시
   * updateCalls 에 적재 후 pendingUpdate 를 리셋하므로, 여러 update 가 번갈아 스케줄돼도
   * 서로의 pendingUpdate 를 훔쳐볼 틈이 없다.
   * @param {{ complexes: any[]; apartments: any[] }} data
   */
  function makeGateSb({ complexes, apartments }) {
    /** @type {Array<{ id: string; row: Record<string, unknown> }>} */
    const updateCalls = [];
    /** @type {string | null} */
    let table = null;
    /** @type {Record<string, unknown> | null} */
    let pendingUpdate = null;

    /** @param {string | null} t */
    const rowsFor = (t) => {
      if (t === "complexes") return complexes;
      if (t === "apartments") return apartments;
      if (t === "articles") return [UNRELATED_ARTICLE];
      return []; // complex_price_history 등 — 이 테스트에선 전부 무관(Phase2~4 무동작 유도)
    };

    const chain = {
      /** @param {string} t */
      from(t) { table = t; pendingUpdate = null; return chain; },
      select() { return chain; },
      /** @param {string} col @param {unknown} v */
      eq(col, v) {
        if (pendingUpdate != null) {
          updateCalls.push({ id: /** @type {string} */ (v), row: pendingUpdate });
          pendingUpdate = null;
          return { abortSignal: () => Promise.resolve({ error: null }) };
        }
        return chain;
      },
      not() { return chain; },
      abortSignal() { return chain; },
      order() { return chain; },
      limit() { return Promise.resolve({ data: rowsFor(table), error: null }); },
      range() { return Promise.resolve({ data: [], error: { message: "complex_links 없음(테스트 폴백 유도)" } }); },
      gt() { return Promise.resolve({ data: [], error: null }); },
      lt() { return Promise.resolve({ data: [], error: null }); },
      /** @param {Record<string, unknown>} row */
      update(row) { pendingUpdate = row; return chain; },
    };
    return { sb: chain, updateCalls };
  }

  it("500m 이내 단지 값은 채우고, 500m 밖 동명이 아닌 단지 값은 건너뛴다", async () => {
    // 청계산 짝 — 같은 좌표(거리 0m) → 게이트 통과 → floor_area_ratio 채움
    const cpxNear = /** @type {any} */ ({
      complex_no: "CX-NEAR", complex_name: "청계산아이파크1차",
      floor_area_ratio: 250, total_parking_count: null, total_household_count: null,
      high_floor: null, has_pool: null, use_approve_ymd: null,
      latitude: 37.5, longitude: 127.0,
      heat_fuel_type: null, corridor_type: null, building_coverage_ratio: null,
    });
    const aptNear = /** @type {any} */ ({
      id: "apt-near", name: "청계산아이파크1차", lat: 37.5, lng: 127.0,
      floor_area_ratio: null, parking_ratio: null, max_floor: null, has_pool: null,
      heating: null, exclusive_ratio: null, quake_design: null, view: null, sunlight: null,
      heat_fuel: null, corridor_type: null, building_coverage_ratio: null,
    });

    // 해운대 짝 — 아파트는 청계산과 같은 좌표에 있는데(=55km+ 떨어진 단지와 이름만 일치) 값이
    // 저장돼 있던 옛 사고를 그대로 재현: 거리 게이트가 없으면 999가 채워진다.
    const cpxFar = /** @type {any} */ ({
      complex_no: "CX-FAR", complex_name: "해운대엘시티더샵",
      floor_area_ratio: 999, total_parking_count: null, total_household_count: null,
      high_floor: null, has_pool: null, use_approve_ymd: null,
      latitude: 38.0, longitude: 127.0, // aptFar 와 직선거리 약 55.5km
      heat_fuel_type: null, corridor_type: null, building_coverage_ratio: null,
    });
    const aptFar = /** @type {any} */ ({
      id: "apt-far", name: "해운대엘시티더샵", lat: 37.5, lng: 127.0,
      floor_area_ratio: null, parking_ratio: null, max_floor: null, has_pool: null,
      heating: null, exclusive_ratio: null, quake_design: null, view: null, sunlight: null,
      heat_fuel: null, corridor_type: null, building_coverage_ratio: null,
    });

    const { sb, updateCalls } = makeGateSb({
      complexes: [cpxNear, cpxFar],
      apartments: [aptNear, aptFar],
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));

    await main();

    // 근접 단지 → 채워짐
    const nearUpdate = updateCalls.find((u) => u.id === "apt-near");
    expect(nearUpdate).toBeDefined();
    expect(nearUpdate?.row.floor_area_ratio).toBe(250);

    // 원거리 단지(이름은 매칭됐지만 55km+ 떨어짐) → update 자체가 호출되지 않음
    const farUpdate = updateCalls.find((u) => u.id === "apt-far");
    expect(farUpdate).toBeUndefined();
  });

  // ── 0 = "미수집" sentinel (세션537) ─────────────────────────────────
  // 화면 `nPos`(v > 0 이라야 표시)와 점수 `_noFar`(=== 0 을 "모름")는 이미 0 을 미수집으로
  // 취급하는데 채움 가드만 `== null` 이라 0 이 박히면 영영 안 채워졌다(실측 292곳).
  // ⚠️ 뮤테이션 대상 — 대상 조건과 **출처 조건** 둘 다. 대상만 넓히고 출처를 `!= null` 로
  //    두면 0 을 0 으로 덮는 쓰기가 남는다(complexes 에 0 이 7,535건).
  it("apt 값이 0 이면 다시 채우고, 출처가 0 이면 채우지 않으며, 양수는 건드리지 않는다", async () => {
    const at = { lat: 37.5, lng: 127.0 };
    /** @param {string} no @param {string} name @param {Record<string, unknown>} f */
    const cpx = (no, name, f) => /** @type {any} */ ({
      complex_no: no, complex_name: name, latitude: at.lat, longitude: at.lng,
      floor_area_ratio: null, building_coverage_ratio: null, high_floor: null,
      total_parking_count: null, total_household_count: null, has_pool: null,
      use_approve_ymd: null, heat_fuel_type: null, corridor_type: null, ...f,
    });
    /** @param {string} id @param {string} name @param {Record<string, unknown>} f */
    const apt = (id, name, f) => /** @type {any} */ ({
      id, name, lat: at.lat, lng: at.lng,
      floor_area_ratio: null, building_coverage_ratio: null, max_floor: null,
      parking_ratio: null, has_pool: null, heating: null, exclusive_ratio: null,
      quake_design: null, view: null, sunlight: null, heat_fuel: null, corridor_type: null, ...f,
    });

    const { sb, updateCalls } = makeGateSb({
      complexes: [
        cpx("CX-Z", "제로단지", { floor_area_ratio: 260, building_coverage_ratio: 45, high_floor: 20 }),
        cpx("CX-SRC0", "출처영단지", { floor_area_ratio: 0, building_coverage_ratio: 0, high_floor: 0 }),
        cpx("CX-KEEP", "보존단지", { floor_area_ratio: 999, building_coverage_ratio: 88, high_floor: 77 }),
      ],
      apartments: [
        // ① 저장값이 0 = 미수집 → 채워져야 한다
        apt("apt-zero", "제로단지", { floor_area_ratio: 0, building_coverage_ratio: 0, max_floor: 0 }),
        // ② 출처가 0 → 채우면 안 된다(0 을 0 으로 덮는 쓰기)
        apt("apt-src0", "출처영단지", { floor_area_ratio: 0, building_coverage_ratio: 0, max_floor: 0 }),
        // ③ 저장값이 양수 → 건드리면 안 된다(기존 값 불변)
        apt("apt-keep", "보존단지", { floor_area_ratio: 250, building_coverage_ratio: 40, max_floor: 15 }),
      ],
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));

    await main();

    // ① 0 이던 세 필드가 전부 채워진다
    const zero = updateCalls.find((u) => u.id === "apt-zero");
    expect(zero).toBeDefined();
    expect(zero?.row.floor_area_ratio).toBe(260);
    expect(zero?.row.building_coverage_ratio).toBe(45);
    expect(zero?.row.max_floor).toBe(20);

    // ② 출처가 0 이면 그 필드는 쓰지 않는다
    const src0 = updateCalls.find((u) => u.id === "apt-src0");
    expect(src0?.row.floor_area_ratio).toBeUndefined();
    expect(src0?.row.building_coverage_ratio).toBeUndefined();
    expect(src0?.row.max_floor).toBeUndefined();

    // ③ 양수 저장값은 덮지 않는다 — 999 로 덮이면 세션536 이 지운 오염이 되살아난다
    const keep = updateCalls.find((u) => u.id === "apt-keep");
    expect(keep?.row.floor_area_ratio).toBeUndefined();
    expect(keep?.row.building_coverage_ratio).toBeUndefined();
    expect(keep?.row.max_floor).toBeUndefined();
  });

  // ── 주차비율 반올림-0 화석화 차단 (세션539 B-3) ─────────────────────
  // ⚠️ parkingRatio 는 0 이 sentinel 아니다(D-1 — regionalStats.ts:57~58 "0도 가능",
  // ZERO_MEANS_MISSING 에 없음) — 여기서 막는 건 "0 이 불가능하다"는 뜻이 아니라, 주차
  // 1대/300세대처럼 **반올림하면 0.0이 되는 계산값**이 저장돼 읽기 가드(`== null`)가 다시는
  // 그 행을 건드리지 않는 자가 화석화만 막는다. 위 floor_area_ratio(:416, 세션538)가 이미
  // 받은 `>0` 게이트를 여기도 같은 형태로 맞춘다.
  it("주차 1대/300세대(반올림 0) 는 저장하지 않고, 정상 계산값·기존 값은 그대로 동작한다", async () => {
    const at = { lat: 37.5, lng: 127.0 };
    /** @param {string} no @param {string} name @param {Record<string, unknown>} f */
    const cpx = (no, name, f) => /** @type {any} */ ({
      complex_no: no, complex_name: name, latitude: at.lat, longitude: at.lng,
      floor_area_ratio: null, building_coverage_ratio: null, high_floor: null,
      total_parking_count: null, total_household_count: null, has_pool: null,
      use_approve_ymd: null, heat_fuel_type: null, corridor_type: null, ...f,
    });
    /** @param {string} id @param {string} name @param {Record<string, unknown>} f */
    const apt = (id, name, f) => /** @type {any} */ ({
      id, name, lat: at.lat, lng: at.lng,
      floor_area_ratio: null, building_coverage_ratio: null, max_floor: null,
      parking_ratio: null, has_pool: null, heating: null, exclusive_ratio: null,
      quake_design: null, view: null, sunlight: null, heat_fuel: null, corridor_type: null, ...f,
    });

    const { sb, updateCalls } = makeGateSb({
      complexes: [
        // 1/300*100 = 0.333... → Math.round → 0 (실측 사례와 동일한 반올림-0)
        cpx("CX-ROUND0", "반올림영단지", { total_parking_count: 1, total_household_count: 300 }),
        // 정상 계산값 — 1/2*100 = 50
        cpx("CX-NORMAL", "정상단지", { total_parking_count: 1, total_household_count: 2 }),
      ],
      apartments: [
        // ① 계산 결과가 반올림-0 → row.parking_ratio 자체가 미기입(0이 아니라 undefined)
        apt("apt-round0", "반올림영단지", {}),
        // ② 계산 결과가 양수 → 그대로 기입
        apt("apt-normal", "정상단지", {}),
      ],
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));

    await main();

    const round0 = updateCalls.find((u) => u.id === "apt-round0");
    // update 자체가 안 불릴 수도(다른 필드가 전부 null→null 이라 write 스킵), 불려도
    // parking_ratio 키가 없어야 한다 — 두 경우 모두 "0 이 저장되지 않았다"를 보장한다.
    expect(round0?.row.parking_ratio).toBeUndefined();

    const normal = updateCalls.find((u) => u.id === "apt-normal");
    expect(normal).toBeDefined();
    // Math.round((1/2)*100)/100 = 0.5 (세대당 주차 대수 비율 — 퍼센트 아님)
    expect(normal?.row.parking_ratio).toBe(0.5);
  });
});

// ── 전용률 유입 게이트 + 미분양률 클램프 — 실전 경로(main()) 회귀 가드 (세션538) ──
// isPlausibleExclRatio/canUseComplexForExclRatio/clampUnsoldRate 를 직접 호출하는 단위
// 테스트만으로는 Phase 1/2 루프가 실제로 그 반환값을 써서 skip 하는가를 증명 못한다
// ([[guards-must-be-mutation-tested]] §"테스트가 실제 경로를 지나는가" — 위 0-sentinel
// 가드와 동일 취지). main() 을 실행해 apartments.update() 호출 자체로 검증한다.
describe("전용률 유입 게이트 + 미분양률 클램프 — 실전 경로(main()) 회귀 가드", () => {
  beforeEach(() => {
    recordCollectorRun.mockClear();
    getMibuyangSupabase.mockReset();
  });

  /**
   * makeGateSb(위 "Phase 1 거리 게이트" 절) 확장판 — articles 테이블도 라우팅한다.
   * 전용률 재료(area1_m2/area2_m2)·미분양 재료(trade_type_name)가 전부 articles 통합
   * fetch·heating fetch 둘 다 이 배열을 그대로 받는다(fetchAllPages 가 select 컬럼을
   * 구분하지 않고 테이블명으로만 라우팅되므로 무관).
   * @param {{ complexes: any[]; apartments: any[]; articles?: any[] }} data
   */
  function makeExclSb({ complexes, apartments, articles = [UNRELATED_ARTICLE] }) {
    /** @type {Array<{ id: string; row: Record<string, unknown> }>} */
    const updateCalls = [];
    /** @type {string | null} */
    let table = null;
    /** @type {Record<string, unknown> | null} */
    let pendingUpdate = null;

    /** @param {string | null} t */
    const rowsFor = (t) => {
      if (t === "complexes") return complexes;
      if (t === "apartments") return apartments;
      if (t === "articles") return articles;
      return [];
    };

    const chain = {
      /** @param {string} t */
      from(t) { table = t; pendingUpdate = null; return chain; },
      select() { return chain; },
      /** @param {string} col @param {unknown} v */
      eq(col, v) {
        if (pendingUpdate != null) {
          updateCalls.push({ id: /** @type {string} */ (v), row: pendingUpdate });
          pendingUpdate = null;
          return { abortSignal: () => Promise.resolve({ error: null }) };
        }
        return chain;
      },
      not() { return chain; },
      abortSignal() { return chain; },
      order() { return chain; },
      limit() { return Promise.resolve({ data: rowsFor(table), error: null }); },
      range() { return Promise.resolve({ data: [], error: { message: "complex_links 없음(테스트 폴백 유도)" } }); },
      gt() { return Promise.resolve({ data: [], error: null }); },
      lt() { return Promise.resolve({ data: [], error: null }); },
      /** @param {Record<string, unknown>} row */
      update(row) { pendingUpdate = row; return chain; },
    };
    return { sb: chain, updateCalls };
  }

  const at = { lat: 37.5, lng: 127.0 };
  /** @param {string} no @param {string} name @param {Record<string, unknown>} f */
  const cpx = (no, name, f = {}) => /** @type {any} */ ({
    complex_no: no, complex_name: name, latitude: at.lat, longitude: at.lng,
    floor_area_ratio: null, building_coverage_ratio: null, high_floor: null,
    total_parking_count: null, total_household_count: null, has_pool: null,
    use_approve_ymd: null, heat_fuel_type: null, corridor_type: null,
    real_estate_type_name: null, ...f,
  });
  /** @param {string} id @param {string} name @param {Record<string, unknown>} f */
  const apt = (id, name, f = {}) => /** @type {any} */ ({
    id, name, lat: at.lat, lng: at.lng,
    floor_area_ratio: null, building_coverage_ratio: null, max_floor: null,
    parking_ratio: null, has_pool: null, heating: null, exclusive_ratio: null,
    quake_design: null, view: null, sunlight: null, heat_fuel: null, corridor_type: null,
    units: null, unsold: null, unsold_rate: null,
    naver_sell_count: null, naver_jeonse_count: null, naver_wolse_count: null, ...f,
  });
  /** 전용률 재료용 매물 — area1_m2=공급, area2_m2=전용. @param {string} complexNo @param {number} exclusiveArea @param {number} supplyArea */
  const areaArticles = (complexNo, exclusiveArea, supplyArea) => Array.from({ length: 3 }, (_, i) => ({
    article_no: `${complexNo}-A${i}`, complex_no: complexNo,
    area1_m2: supplyArea, area2_m2: exclusiveArea,
    direction: null, building_name: null, trade_type_name: null, floor_info: null,
    numeric_maintenance_cost: null,
  }));
  /** 미분양 재료용 매매 매물 N건. @param {string} complexNo @param {number} count */
  const sellArticles = (complexNo, count) => Array.from({ length: count }, (_, i) => ({
    article_no: `${complexNo}-S${i}`, complex_no: complexNo,
    area1_m2: null, area2_m2: null, direction: null, building_name: null,
    trade_type_name: "매매", floor_info: null, numeric_maintenance_cost: null,
  }));

  /** 한 apt id 로 온 모든 update row 를 병합(Phase 1/2 가 각각 별도 update 를 호출하므로). */
  const mergedRowFor = (/** @type {Array<{ id: string; row: Record<string, unknown> }>} */ updateCalls, /** @type {string} */ id) =>
    Object.assign({}, .../** @type {any[]} */ (updateCalls.filter((u) => u.id === id).map((u) => u.row)));

  it("(a) 오피스텔 complex 는 값이 유효 범위(75%)여도 전용률을 안 쓴다", async () => {
    const { sb, updateCalls } = makeExclSb({
      complexes: [cpx("CX-A", "오피스텔단지", { real_estate_type_name: "오피스텔" })],
      apartments: [apt("apt-a", "오피스텔단지")],
      articles: areaArticles("CX-A", 75, 100),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main();
    expect(mergedRowFor(updateCalls, "apt-a").exclusive_ratio).toBeUndefined();
  });

  it("(b) 재건축 complex 는 값이 유효 범위(75%)여도 전용률을 안 쓴다", async () => {
    const { sb, updateCalls } = makeExclSb({
      complexes: [cpx("CX-B", "재건축단지", { real_estate_type_name: "재건축" })],
      apartments: [apt("apt-b", "재건축단지")],
      articles: areaArticles("CX-B", 75, 100),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main();
    expect(mergedRowFor(updateCalls, "apt-b").exclusive_ratio).toBeUndefined();
  });

  it("(c) 아파트라도 계산값이 타당 범위(90) 초과면 안 쓴다", async () => {
    const { sb, updateCalls } = makeExclSb({
      complexes: [cpx("CX-C", "아파트씨단지", { real_estate_type_name: "아파트" })],
      apartments: [apt("apt-c", "아파트씨단지")],
      articles: areaArticles("CX-C", 95, 100), // 95% — 상한(90) 초과
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main();
    expect(mergedRowFor(updateCalls, "apt-c").exclusive_ratio).toBeUndefined();
  });

  it("(d) 아파트 + 타당 범위(75%) → 전용률을 쓴다", async () => {
    const { sb, updateCalls } = makeExclSb({
      complexes: [cpx("CX-D", "아파트디단지", { real_estate_type_name: "아파트" })],
      apartments: [apt("apt-d", "아파트디단지")],
      articles: areaArticles("CX-D", 75, 100),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main();
    expect(mergedRowFor(updateCalls, "apt-d").exclusive_ratio).toBe(75);
  });

  it("(e) 기존 값이 0(sentinel)이면 채움 대상이 된다", async () => {
    const { sb, updateCalls } = makeExclSb({
      complexes: [cpx("CX-E", "아파트이단지", { real_estate_type_name: "아파트" })],
      apartments: [apt("apt-e", "아파트이단지", { exclusive_ratio: 0 })],
      articles: areaArticles("CX-E", 75, 100),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main();
    expect(mergedRowFor(updateCalls, "apt-e").exclusive_ratio).toBe(75);
  });

  it("(f) 매물 수를 미분양으로 기록하지 않는다 (세션559 — 옛 동작 복원 시 red)", async () => {
    // 옛 코드: `row.unsold = cnt.sell` — 세대수 10 인데 매물 15건이면 미분양 15(150%)로 기록했다.
    // 그 결과 실측 1,157곳(58%)의 unsold 가 naver_sell_count 와 같았고 81곳은 세대수를 넘었다
    // (세종더샵예미지 L4블록: 1세대인데 18). 매물은 매일 갈리는 "오늘의 매대"지 미분양이 아니다.
    //
    // 이제 미분양은 공식 통계만 채운다: 청약홈(단지별 실측) > KOSIS 시군구 비례배분.
    // 매물 수 자체는 `naver_sell_count` 로 계속 저장한다 — 정직한 이름이라 화면 참고값으로 쓸모 있다.
    const { sb, updateCalls } = makeExclSb({
      complexes: [cpx("CX-F", "아파트에프단지", { real_estate_type_name: "아파트" })],
      apartments: [apt("apt-f", "아파트에프단지", { units: 10, exclusive_ratio: 75 })],
      articles: sellArticles("CX-F", 15),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main();
    const row = mergedRowFor(updateCalls, "apt-f");
    expect("unsold" in row).toBe(false);
    expect("unsold_rate" in row).toBe(false);
    // 매물 수는 그대로 기록한다(이 필드까지 죽이면 화면 참고값이 사라진다)
    expect(row.naver_sell_count).toBe(15);
  });

  it("세대수 이내라도 미분양으로 기록하지 않는다 (대조군 — 조건부로 남아 있지 않은지)", async () => {
    // 세대수 20 · 매물 5건 = 25% 는 옛 코드가 "정상값"으로 그대로 쓰던 경로다.
    // 경계를 넘는 경우만 막고 이 경로를 남겨 두면 1,090곳이 계속 매물 기반으로 채점된다.
    const { sb, updateCalls } = makeExclSb({
      complexes: [cpx("CX-G", "아파트지단지", { real_estate_type_name: "아파트" })],
      apartments: [apt("apt-g", "아파트지단지", { units: 20, exclusive_ratio: 75 })],
      articles: sellArticles("CX-G", 5),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main();
    const row = mergedRowFor(updateCalls, "apt-g");
    expect("unsold" in row).toBe(false);
    expect("unsold_rate" in row).toBe(false);
    expect(row.naver_sell_count).toBe(5);
  });
});

// ── 세션589 N1·N2·V6 — 실전 경로(main()) 회귀 가드 ─────────────────────
// 옛 Phase 4: 이름 유사도 0.6(전국·거리 없음) 짝마다 관리비·향을 **무조건** 덮어썼다(짝이 여럿이면 번호 순 마지막).
// 옛 Phase 1: 500m 만 보고 형제 블록(넥스티엘Ⅲ←Ⅰ)·다른 차수(레이크송도5차←4차) 값으로 빈칸을 채웠다.
describe("세션589 짝 짓기 게이트 — Phase 1(N2)·Phase 4(N1·V6) 실전 경로", () => {
  /** 2026-10-05 08:00 KST — 이번 달 2026-10 */
  const NOW = new Date("2026-10-04T23:00:00Z");
  beforeEach(() => {
    recordCollectorRun.mockClear();
    getMibuyangSupabase.mockReset();
  });

  /** @param {{ complexes: any[]; apartments: any[]; articles?: any[] }} data */
  function makeSb({ complexes, apartments, articles = [UNRELATED_ARTICLE] }) {
    /** @type {Array<{ id: string; row: Record<string, unknown> }>} */
    const updateCalls = [];
    /** @type {string | null} */
    let table = null;
    /** @type {Record<string, unknown> | null} */
    let pendingUpdate = null;
    /** @param {string | null} t */
    const rowsFor = (t) => (t === "complexes" ? complexes : t === "apartments" ? apartments : t === "articles" ? articles : []);
    const chain = {
      /** @param {string} t */
      from(t) { table = t; pendingUpdate = null; return chain; },
      select() { return chain; },
      /** @param {string} col @param {unknown} v */
      eq(col, v) {
        if (pendingUpdate != null) {
          updateCalls.push({ id: /** @type {string} */ (v), row: pendingUpdate });
          pendingUpdate = null;
          return { abortSignal: () => Promise.resolve({ error: null }) };
        }
        return chain;
      },
      not() { return chain; },
      abortSignal() { return chain; },
      order() { return chain; },
      limit() { return Promise.resolve({ data: rowsFor(table), error: null }); },
      range() { return Promise.resolve({ data: [], error: { message: "complex_links 없음(테스트 폴백 유도)" } }); },
      gt() { return Promise.resolve({ data: [], error: null }); },
      lt() { return Promise.resolve({ data: [], error: null }); },
      /** @param {Record<string, unknown>} row */
      update(row) { pendingUpdate = row; return chain; },
    };
    return { sb: chain, updateCalls };
  }

  /** 위도 0.001도 ≈ 111m. @param {string} no @param {string} name @param {number} dLat @param {Record<string, unknown>} [f] */
  const cpx = (no, name, dLat, f = {}) => /** @type {any} */ ({
    complex_no: no, complex_name: name, latitude: 37.5 + dLat, longitude: 127.0,
    floor_area_ratio: null, building_coverage_ratio: null, high_floor: null,
    total_parking_count: null, total_household_count: null, has_pool: null,
    use_approve_ymd: null, heat_fuel_type: null, corridor_type: null, real_estate_type_name: "아파트", ...f,
  });
  /** @param {string} id @param {string} name @param {string | null} completion */
  const apt = (id, name, completion) => /** @type {any} */ ({
    id, name, lat: 37.5, lng: 127.0, completion,
    floor_area_ratio: null, building_coverage_ratio: null, max_floor: null,
    parking_ratio: null, has_pool: null, heating: null, exclusive_ratio: null,
    quake_design: null, view: null, sunlight: null, heat_fuel: null, corridor_type: null,
    units: null, unsold: null, unsold_rate: null,
    naver_sell_count: null, naver_jeonse_count: null, naver_wolse_count: null,
  });
  /** 관리비·향 매물 3건. @param {string} complexNo @param {number} cost @param {string} dir @param {string | null} [seen] 마지막으로 본 때 */
  const listing = (complexNo, cost, dir, seen = "2026-10-01T03:00:00+00:00") => Array.from({ length: 3 }, (_, i) => ({
    article_no: `${complexNo}-M${i}`, complex_no: complexNo, area1_m2: null, area2_m2: null,
    direction: dir, building_name: null, trade_type_name: null, floor_info: null, numeric_maintenance_cost: cost,
    last_seen_at: seen,
  }));
  const merged = (/** @type {Array<{ id: string; row: Record<string, unknown> }>} */ calls, /** @type {string} */ id) =>
    Object.assign({}, .../** @type {any[]} */ (calls.filter((u) => u.id === id).map((u) => u.row)));

  it("형제 블록 넥스티엘Ⅲ ← Ⅰ: 같은 자리여도 건물 칸(N2)·관리비·향(N1)을 안 쓴다", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-1", "검단신도시롯데캐슬넥스티엘Ⅰ", 0.001, { floor_area_ratio: 250 })],
      apartments: [apt("apt-3", "검단신도시롯데캐슬넥스티엘Ⅲ", "202301")],
      articles: listing("CX-1", 24, "남향"),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    const row = merged(updateCalls, "apt-3");
    expect(row.floor_area_ratio).toBeUndefined();
    expect(row.avg_maintenance_cost).toBeUndefined();
    expect(row.primary_direction).toBeUndefined();
  });

  it("다른 차수 레이크송도5차 ← 4차: 관리비·향을 안 쓴다", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-4", "힐스테이트레이크송도4차", 0.001)],
      apartments: [apt("apt-5", "힐스테이트 레이크 송도 5차", "202301")],
      articles: listing("CX-4", 22, "남동향"),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    expect(merged(updateCalls, "apt-5").avg_maintenance_cost).toBeUndefined();
    expect(merged(updateCalls, "apt-5").primary_direction).toBeUndefined();
  });

  it("자기 단지가 500m 안 둘이면 가장 가까운 단지 값 하나만 — 번호 순 마지막이 아니다", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-A-near", "트리풀시티레이크포레", 0.001), cpx("CX-Z-far", "트리풀시티레이크포레", 0.003)],
      apartments: [apt("apt-t", "트리풀시티 레이크포레(갑천3BL)", "202207")],
      articles: [...listing("CX-A-near", 30, "남향"), ...listing("CX-Z-far", 99, "북향")],
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    const p4 = updateCalls.filter((u) => u.id === "apt-t" && "avg_maintenance_cost" in u.row);
    expect(p4).toHaveLength(1);
    expect(p4[0].row.avg_maintenance_cost).toBe(30);
    expect(p4[0].row.primary_direction).toBe("남향");
  });

  it("V6 — 입주 전 단지는 자기 단지라도 관리비는 안 쓰고 향만 쓴다", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-P", "김포북변우미린파크리브", 0.0003, { real_estate_type_name: "아파트분양권" })],
      apartments: [apt("apt-p", "김포북변우미린파크리브", "202712")],
      articles: listing("CX-P", 10, "남향"),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    const row = merged(updateCalls, "apt-p");
    expect(row.avg_maintenance_cost).toBeUndefined();
    expect(row.primary_direction).toBe("남향");
  });

  // 세션718 — 옛 코드는 「회차를 도는 지금」만 봐서, 입주 전에 본 매물의 짐작값이 달이 바뀌면 평균에 들어갔다.
  /** 완공월·매물·회차 시각을 주고 그 단지에 쓴 값을 받는다. @param {string} completion @param {any[]} articles @param {string} now */
  const maintRow = async (completion, articles, now) => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-own", "평촌롯데캐슬", 0.001)], apartments: [apt("apt-m", "평촌롯데캐슬", completion)], articles,
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: new Date(now) });
    return merged(updateCalls, "apt-m");
  };
  const FEB_RUN = "2027-02-01T08:00:00+09:00";

  it("V6 — 관리비 평균은 입주 뒤에 본 매물만, 향은 전부로 정한다", async () => {
    const row = await maintRow("202612", [
      ...listing("CX-own", 25, "남향", "2026-12-16T03:00:00+00:00"),
      ...listing("CX-own", 19, "북향", "2027-01-08T03:00:00+00:00").slice(0, 1),
    ], FEB_RUN);
    expect(row.avg_maintenance_cost).toBe(19);
    expect(row.primary_direction).toBe("남향");
  });

  it.each([
    ["입주 전에 본 매물뿐", "202612", "2026-12-16T03:00:00+00:00", FEB_RUN],
    ["본 때가 빈칸", "202612", null, FEB_RUN],
    ["본 때 글자가 깨짐", "202612", "2027-0x-08", FEB_RUN],
    ["본 때가 미래로 틀림(지금은 입주 전)", "202612", "2027-01-08T03:00:00+00:00", "2026-12-20T08:00:00+09:00"],
    ["입주 전달 마지막 순간(12-31 23:59 KST)", "202612", "2026-12-31T14:59:00+00:00", FEB_RUN],
  ])("V6 — %s이면 관리비는 안 쓰고(지우지도 않고) 향만 쓴다", async (_label, completion, seen, now) => {
    const row = await maintRow(completion, listing("CX-own", 25, "남향", seen), now);
    expect("avg_maintenance_cost" in row).toBe(false);
    expect(row.primary_direction).toBe("남향");
  });

  it("V6 — 완공 다음 달이 된 순간(01-01 00:00 KST)에 본 매물부터 센다", async () => {
    const row = await maintRow("202612", listing("CX-own", 25, "남향", "2026-12-31T15:00:00+00:00"), FEB_RUN);
    expect(row.avg_maintenance_cost).toBe(25);
  });

  it("V6 — 두 아파트가 한 네이버 단지를 나눠 써도 입주 전 쪽 때문에 입주한 쪽이 관리비를 잃지 않는다", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-own", "평촌롯데캐슬", 0.001)],
      apartments: [apt("apt-new", "평촌롯데캐슬", "202612"), apt("apt-old", "평촌롯데캐슬", "202001")],
      articles: listing("CX-own", 25, "남향", "2026-12-16T03:00:00+00:00"),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: new Date(FEB_RUN) });
    expect("avg_maintenance_cost" in merged(updateCalls, "apt-new")).toBe(false);
    expect(merged(updateCalls, "apt-old").avg_maintenance_cost).toBe(25);
  });

  it("500m 밖·이름 0.75 미달이면 아무것도 쓰지 않는다(기존 값을 지우는 쓰기도 없다)", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [
        cpx("CX-far", "더샵오포센트리체", 0.006), // ≈ 667m
        cpx("CX-sim", "동탄역예미지시그너스(주상복합)", 0.0005), // 정리 이름 0.64
      ],
      apartments: [apt("apt-o", "더샵오포센트리체", "202412"), apt("apt-y", "화성동탄2지구 C7블록 예미지시그너스", "202411")],
      articles: [...listing("CX-far", 25, "남향"), ...listing("CX-sim", 33, "남향")],
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    for (const id of ["apt-o", "apt-y"]) {
      const row = merged(updateCalls, id);
      expect("avg_maintenance_cost" in row).toBe(false);
      expect("primary_direction" in row).toBe(false);
    }
  });

  // ── Phase 2 매물 수(F7 — 세션589 후속) ─────────────────────────────
  // 옛 Phase 2: 이름 0.6(전국·거리 없음) 짝마다 매물 수를 **무조건** 써서 짝이 여럿이면 마지막 단지가 이겼다
  // (라이브 1,343곳 중 400곳이 엉뚱한 단지 값 — 메인 실측). 이제 Phase 4 와 같은 N1 게이트.
  /** 매매 N · 전세 M 매물. @param {string} complexNo @param {number} sell @param {number} [jeonse] */
  const sells = (complexNo, sell, jeonse = 0) => [
    ...Array.from({ length: sell }, (_, i) => ({ article_no: `${complexNo}-S${i}`, complex_no: complexNo, area1_m2: null, area2_m2: null,
      direction: null, building_name: null, trade_type_name: "매매", floor_info: null, numeric_maintenance_cost: null })),
    ...Array.from({ length: jeonse }, (_, i) => ({ article_no: `${complexNo}-J${i}`, complex_no: complexNo, area1_m2: null, area2_m2: null,
      direction: null, building_name: null, trade_type_name: "전세", floor_info: null, numeric_maintenance_cost: null })),
  ];
  const sellWrites = (/** @type {Array<{ id: string; row: Record<string, unknown> }>} */ calls, /** @type {string} */ id) =>
    calls.filter((u) => u.id === id && ("naver_sell_count" in u.row || "naver_jeonse_count" in u.row || "naver_wolse_count" in u.row));

  it("Phase 2 ① 16km 밖 동명 단지의 매물 수는 붙지 않는다", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-16km", "평촌롯데캐슬", 0.144)], // ≈ 16km
      apartments: [apt("apt-r", "평촌롯데캐슬", "201906")],
      articles: sells("CX-16km", 9, 4),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    expect(sellWrites(updateCalls, "apt-r")).toEqual([]);
  });

  it("Phase 2 ② 500m 안·이름 통과 단지의 매물 수는 붙는다", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-own", "평촌롯데캐슬", 0.001)],
      apartments: [apt("apt-r", "평촌롯데캐슬", "201906")],
      articles: sells("CX-own", 9, 4),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    const w = sellWrites(updateCalls, "apt-r");
    expect(w).toHaveLength(1);
    expect(w[0].row).toMatchObject({ naver_sell_count: 9, naver_jeonse_count: 4 });
  });

  // 2026-12-26: 매물 수집이 꺼지면 매물 수·확인 시각만 멈추고, 단지정보·시세·관리비/방향은 계속 채운다.
  it("매물 수집 꺼짐 — 매물 수·확인 시각은 안 쓰고 단지정보(1)·주변 통계(3)·방향(4)은 켜짐과 똑같이 쓴다", async () => {
    const runWith = async (/** @type {boolean} */ on) => {
      const { sb, updateCalls } = makeSb({
        complexes: [cpx("CX-own", "평촌롯데캐슬", 0.001, { floor_area_ratio: 250, use_approve_ymd: "20190601" })],
        apartments: [{ ...apt("apt-r", "평촌롯데캐슬", "201906"), naver_fetched_at: null }],
        articles: [...sells("CX-own", 9, 4), ...listing("CX-own", 30, "남향")].map((a) => ({ ...a, last_seen_at: "2026-12-21T00:00:00Z" })),
      });
      getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
      naverLand.on = on;
      try { await main({ now: NOW }); } finally { naverLand.on = true; }
      const { updated_at: _at, ...row } = merged(updateCalls, "apt-r");
      return row;
    };
    const { naver_sell_count, naver_jeonse_count, naver_fetched_at, ...rest } = await runWith(true);
    expect({ naver_sell_count, naver_jeonse_count, naver_fetched_at }).toEqual({ naver_sell_count: 9, naver_jeonse_count: 4, naver_fetched_at: "2026-12-21T00:00:00Z" });
    expect(rest).toMatchObject({ floor_area_ratio: 250, naver_build_year: 2019, naver_nearby_count: 1, avg_maintenance_cost: 30, primary_direction: "남향" });
    expect(await runWith(false)).toEqual(rest);
  });

  it("매물 수집 꺼짐 + 활성 매물 0건 — 멈추지 않고 단지정보를 채운다(켜짐이면 회차 실패)", async () => {
    const data = {
      complexes: [cpx("CX-own", "평촌롯데캐슬", 0.001, { floor_area_ratio: 250 })],
      apartments: [apt("apt-r", "평촌롯데캐슬", "201906")],
      articles: [],
    };
    const on = makeSb(data);
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (on.sb));
    await expect(main({ now: NOW })).rejects.toThrow("활성 매물 0건");
    expect(on.updateCalls).toEqual([]);

    const off = makeSb(data);
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (off.sb));
    naverLand.on = false;
    try { await main({ now: NOW }); } finally { naverLand.on = true; }
    expect(merged(off.updateCalls, "apt-r").floor_area_ratio).toBe(250);
    expect(recordCollectorRun.mock.calls.at(-1)[1]).toMatchObject({ status: "success", fail: 0 });
  });

  it("Phase 2 ③ 통과 단지가 둘이면 가까운 쪽 — 마지막 단지가 아니다", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-A-near", "트리풀시티레이크포레", 0.001), cpx("CX-Z-far", "트리풀시티레이크포레", 0.003)],
      apartments: [apt("apt-t", "트리풀시티 레이크포레(갑천3BL)", "202207")],
      articles: [...sells("CX-A-near", 3), ...sells("CX-Z-far", 11)],
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    const w = sellWrites(updateCalls, "apt-t");
    expect(w).toHaveLength(1);
    expect(w[0].row.naver_sell_count).toBe(3);
  });

  it("Phase 3 — 같은 단지 번호가 둘이면 먼저 나온 행의 사용승인연도를 쓴다(옛 find 와 같은 뜻)", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [
        cpx("C-DUP", "아무단지", 0, { use_approve_ymd: "20010101" }),
        cpx("C-DUP", "아무단지", 0, { use_approve_ymd: "20190101" }),
      ],
      apartments: [apt("apt-y", "전혀다른이름", null)],
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    const row = merged(updateCalls, "apt-y");
    expect(row.naver_nearby_count).toBe(2);
    expect(row.naver_build_year).toBe(2001);
  });

  it("각 Phase 의 시작·쓰기 시작·완료 로그 끝에 지난 초가 붙는다(끊긴 회차의 자리 찾기)", async () => {
    log.mockClear();
    const { sb } = makeSb({
      complexes: [cpx("C1", "롯데캐슬", 0, { use_approve_ymd: "20010101" })],
      apartments: [apt("apt-l", "롯데캐슬", null)],
      articles: listing("C1", 100000, "남향"),
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    const lines = log.mock.calls.map((/** @type {string[]} */ c) => c[1].trim());
    for (const n of [1, 2, 3, 4]) {
      for (const head of [`── Phase ${n}: `, `Phase ${n} 쓰기 시작: `, `Phase ${n} 완료: `]) {
        const line = lines.find((/** @type {string} */ l) => l.replace(/^=== /, "").startsWith(head));
        expect(line, head).toMatch(/ \(\+\d+\.\d{1}s\)$/);
      }
    }
  });

  it("Phase 2 ④ 통과 없음(형제 블록·500m 밖)이면 매물 수 쓰기 0 — 기존 값 그대로", async () => {
    const { sb, updateCalls } = makeSb({
      complexes: [cpx("CX-1", "검단신도시롯데캐슬넥스티엘Ⅰ", 0.001), cpx("CX-far", "검단신도시롯데캐슬넥스티엘Ⅲ", 0.006)],
      apartments: [{ ...apt("apt-3", "검단신도시롯데캐슬넥스티엘Ⅲ", "202301"), naver_sell_count: 7, naver_jeonse_count: 2 }],
      articles: [...sells("CX-1", 20, 5), ...sells("CX-far", 30)],
    });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    expect(sellWrites(updateCalls, "apt-3")).toEqual([]);
  });

  // ── 매물 확인 시각(그집얼마 세션574) ─────────────────────────────
  // naver_fetched_at = 고른 단지 활성 매물의 last_seen_at 최댓값. 옛 Phase 3 은 작업 시각을 적어, 수집이 멈춘 뒤에도
  // 화면에 매일 오늘 날짜가 찍혔다(사장님 결정 2026-12-24 「가」).
  /** 매매 매물 — last_seen_at 을 하나씩 준다. @param {string} no @param {Array<string | null>} seen */
  const seenSells = (no, seen) => sells(no, seen.length).map((a, i) => ({ ...a, last_seen_at: seen[i] }));
  const dateWrites = (/** @type {Array<{ id: string; row: Record<string, unknown> }>} */ calls, /** @type {string} */ id) =>
    calls.filter((u) => u.id === id && "naver_fetched_at" in u.row).map((u) => u.row.naver_fetched_at);
  /** @param {any[]} complexes @param {any[]} apartments @param {any[]} articles */
  const runDates = async (complexes, apartments, articles) => {
    const { sb, updateCalls } = makeSb({ complexes, apartments, articles });
    getMibuyangSupabase.mockReturnValue(/** @type {any} */ (sb));
    await main({ now: NOW });
    return updateCalls;
  };
  const D01 = "2026-12-01T03:00:00.123456+00:00";
  const D10 = "2026-12-10T03:00:00+00:00";
  const D14 = "2026-12-14T03:00:00.5+00:00";

  it("확인 시각 ① 고른 단지 매물 last_seen_at 의 최댓값(첫 행도 끝 행도 아님 · 빈칸은 건너뜀) — 더 늦은 남의 단지 것은 안 쓴다", async () => {
    const calls = await runDates(
      [cpx("CX-own", "평촌롯데캐슬", 0.001, { use_approve_ymd: "20190101" }), cpx("CX-far", "평촌롯데캐슬", 0.004)],
      [{ ...apt("apt-r", "평촌롯데캐슬", "201906"), naver_fetched_at: "2026-12-24T19:00:00+00:00" }],
      [...seenSells("CX-own", [D01, D14, null, D10]), ...seenSells("CX-far", ["2026-12-20T03:00:00+00:00"])],
    );
    // Phase 3 도 이 아파트를 쓰지만(건축연도) 날짜는 Phase 2 의 한 번뿐이다
    expect(merged(calls, "apt-r").naver_build_year).toBe(2019);
    expect(dateWrites(calls, "apt-r")).toEqual([D14]);
  });

  it("확인 시각 ② 매물 수가 그대로여도 날짜가 다르면 쓰고, 같은 시각이면(표기만 달라도) 안 쓴다", async () => {
    const same = { ...apt("apt-r", "평촌롯데캐슬", "201906"), naver_sell_count: 2, naver_jeonse_count: 0, naver_wolse_count: 0 };
    const changed = await runDates([cpx("CX-own", "평촌롯데캐슬", 0.001)], [{ ...same, naver_fetched_at: D10 }], seenSells("CX-own", [D14, D01]));
    expect(dateWrites(changed, "apt-r")).toEqual([D14]);
    expect(sellWrites(changed, "apt-r")).toEqual([]);
    const equal = await runDates([cpx("CX-own", "평촌롯데캐슬", 0.001)], [{ ...same, naver_fetched_at: "2026-12-14T03:00:00.500Z" }], seenSells("CX-own", [D14, D01]));
    expect(dateWrites(equal, "apt-r")).toEqual([]);
  });

  it.each([
    ["후보는 있으나 통과 없음(500m 밖)", [cpx("CX-far", "평촌롯데캐슬", 0.006)], seenSells("CX-far", [D14])],
    ["후보 자체가 없음(이름이 전혀 다름)", [cpx("CX-x", "전혀다른이름", 0.001)], seenSells("CX-x", [D14])],
    ["고른 단지의 활성 매물이 0건", [cpx("CX-own", "평촌롯데캐슬", 0.001)], [UNRELATED_ARTICLE]],
    ["고른 단지 매물에 확인 시각이 하나도 없음", [cpx("CX-own", "평촌롯데캐슬", 0.001)], seenSells("CX-own", [null])],
  ])("확인 시각 ③ %s → null 로 비우고, 이미 null 이면 안 쓴다", async (_label, complexes, articles) => {
    const old = { ...apt("apt-r", "평촌롯데캐슬", "201906"), naver_sell_count: 1, naver_jeonse_count: 0, naver_wolse_count: 0 };
    const calls = await runDates(complexes, [{ ...old, naver_fetched_at: "2026-12-24T19:00:00+00:00" }], articles);
    expect(dateWrites(calls, "apt-r")).toEqual([null]);
    expect(sellWrites(calls, "apt-r"), "매물 수 칸은 지우지 않는다").toEqual([]);
    expect(dateWrites(await runDates(complexes, [{ ...old, naver_fetched_at: null }], articles), "apt-r")).toEqual([]);
  });

  it.each([
    ["전세", { naver_jeonse_count: 3 }],
    ["월세", { naver_wolse_count: 3 }],
  ])("확인 시각 ④ %s 매물만 있는 단지도 그 매물의 마지막 확인 시각을 쓴다", async (trade, count) => {
    const only = seenSells("CX-own", [D01, D14, D10]).map((a) => ({ ...a, trade_type_name: trade }));
    const calls = await runDates([cpx("CX-own", "평촌롯데캐슬", 0.001)], [apt("apt-r", "평촌롯데캐슬", "201906")], only);
    expect(dateWrites(calls, "apt-r")).toEqual([D14]);
    const written = sellWrites(calls, "apt-r").map((u) => u.row);
    expect(written).toEqual([expect.objectContaining(count)]);
    expect(written[0]).not.toHaveProperty("naver_sell_count");
  });

  it("Phase 3 — 주변 단지 수만 있으면 여전히 건너뛰고, 다른 값이 하나라도 있으면 쓰되 작업 시각은 안 적는다", async () => {
    const only = await runDates([cpx("C-A", "아무단지", 0.001)], [apt("apt-y", "전혀다른이름", null)], [UNRELATED_ARTICLE]);
    expect(only.filter((u) => u.id === "apt-y")).toEqual([]);
    const more = await runDates([cpx("C-A", "아무단지", 0.001, { use_approve_ymd: "20010101" })], [apt("apt-y", "전혀다른이름", null)], [UNRELATED_ARTICLE]);
    const row = merged(more, "apt-y");
    expect(row).toMatchObject({ naver_nearby_count: 1, naver_build_year: 2001 });
    expect(row).not.toHaveProperty("naver_fetched_at");
  });
});
