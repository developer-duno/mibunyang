// @ts-check
/**
 * calc-school-walk.mjs 테스트 — 초등학교 도보시간 순수 함수 검증
 *
 * 대상: findNearestElemSchool, calcWalkingMinutes, nearestElemFromKakaoDocs, planWalkUpdates
 *
 * 세션566: 무정렬 페이징 → selectAll 커서 정정 + 1km 안에 초등학교가 없는 단지를 카카오로
 * 재탐색하는 로직 추가. planWalkUpdates 가 "이미 계산 가능(direct)" vs "재탐색 필요
 * (needLookup)" 를 정확히 가르는지가 이 정정의 핵심이라 뮤테이션 대상이다.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, afterEach } from "vitest";

// _shared.mjs 모킹
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return {
    ...orig,
    loadEnv: vi.fn(),
    getSupabase: vi.fn(),
    log: vi.fn(),
    logError: vi.fn(),
    selectAll: vi.fn(),
    fetchWithRetry: vi.fn(),
    sleep: vi.fn(() => Promise.resolve()),
    recordCollectorRun: vi.fn(), // 그집얼마 세션553: main 을 돌리는 시험용(실제 DB 기록 0)
    createReporter: vi.fn(() => ({
      success: vi.fn(), fail: vi.fn(), skip: vi.fn(), interrupted: vi.fn(() => false),
      summary: vi.fn(() => ({ elapsed: "0.0", ok: 0, fail: 0, skip: 0, total: 0 })),
    })),
  };
});

const {
  findNearestElemSchool,
  calcWalkingMinutes,
  nearestElemFromKakaoDocs,
  planWalkUpdates,
  diffWalkUpdates,
  recordUnchangedSkips,
  lookupErrorFailCount,
  isSchoolPlace,
  SCHOOL_WALK_BONUS_MIRROR,
  SCHOOL_WALK_FAR_ADJ_MIRROR,
} = await import("./calc-school-walk.mjs");

// 소스를 직접 읽어 두 수집기가 정말 공유 모듈을 쓰는지 확인한다(세션567).
const COLLECTOR_SRC = readFileSync(new URL("./calc-school-walk.mjs", import.meta.url), "utf-8");

// ── findNearestElemSchool ─────────────────────────────────────
describe("findNearestElemSchool", () => {
  it("초등학교 1개 → 해당 거리 반환", () => {
    expect(findNearestElemSchool([{ type: "초", distance: 300 }])).toBe(300);
  });

  it("초등학교 여러 개 → 최소 거리", () => {
    const schools = [
      { type: "초", distance: 500 },
      { type: "초", distance: 200 },
      { type: "초", distance: 800 },
    ];
    expect(findNearestElemSchool(schools)).toBe(200);
  });

  it("초등학교 없음 (중/고만) → null", () => {
    const schools = [
      { type: "중", distance: 300 },
      { type: "고", distance: 500 },
    ];
    expect(findNearestElemSchool(schools)).toBeNull();
  });

  it("빈 배열 → null", () => {
    expect(findNearestElemSchool([])).toBeNull();
  });

  it("null 입력 → null", () => {
    expect(findNearestElemSchool(null)).toBeNull();
  });

  it("distance 0인 초등학교 → 무시", () => {
    const schools = [{ type: "초", distance: 0 }, { type: "초", distance: 400 }];
    expect(findNearestElemSchool(schools)).toBe(400);
  });

  it("중학교/고등학교 섞여도 초등학교만 선택 (type mutation 방지)", () => {
    const schools = [
      { type: "중", distance: 100 },  // 더 가깝지만 무시
      { type: "초", distance: 300 },  // 선택됨
      { type: "고", distance: 50 },   // 더 가깝지만 무시
    ];
    expect(findNearestElemSchool(schools)).toBe(300);
  });

  it("여러 초등학교 중 최소 거리 검증 (Math.min mutation 방지)", () => {
    const schools = [
      { type: "초", distance: 500 },
      { type: "초", distance: 200 },
      { type: "초", distance: 800 },
    ];
    const result = findNearestElemSchool(schools);
    expect(result).toBe(200);
    expect(result).not.toBe(800); // Math.max mutation 감지
  });
});

// ── calcWalkingMinutes ────────────────────────────────────────
describe("calcWalkingMinutes", () => {
  it("350m / 70(m/분) → 5분 (올림)", () => {
    expect(calcWalkingMinutes(350)).toBe(5); // 350/70 = 5.0
  });

  it("400m / 70(m/분) → 6분 (올림)", () => {
    expect(calcWalkingMinutes(400)).toBe(6); // 400/70 = 5.71 → ceil = 6
  });

  it("distance 0 → null", () => {
    expect(calcWalkingMinutes(0)).toBeNull();
  });

  it("distance null → null", () => {
    expect(calcWalkingMinutes(null)).toBeNull();
  });

  it("커스텀 속도 80m/분", () => {
    expect(calcWalkingMinutes(320, 80)).toBe(4); // 320/80 = 4.0
  });

  it("2,000m 초과 거리도 정확히 올림 계산 (16~20분·20분초과 티어가 실제로 나오는지)", () => {
    expect(calcWalkingMinutes(1200)).toBe(18); // 1200/70 = 17.14 → 18분 (16~20분 구간, -5)
    expect(calcWalkingMinutes(1600)).toBe(23); // 1600/70 = 22.86 → 23분 (20분초과 구간, -10)
  });
});

// ── nearestElemFromKakaoDocs ──────────────────────────────────
describe("nearestElemFromKakaoDocs", () => {
  it("초등학교 POI 1개 → 그 거리", () => {
    const docs = [{ place_name: "서울초등학교", distance: "850" }];
    expect(nearestElemFromKakaoDocs(docs)).toBe(850);
  });

  it("여러 후보 중 최소 거리 (진짜 학교만)", () => {
    const docs = [
      { place_name: "먼초등학교", distance: "1800" },
      { place_name: "가까운초등학교", distance: "1200" },
    ];
    expect(nearestElemFromKakaoDocs(docs)).toBe(1200);
  });

  it("비학교 POI(정류장) 섞여도 필터링 — isSchoolPlace 게이트가 살아 있는지", () => {
    const docs = [
      { place_name: "행복초등학교앞 정류장", distance: "100" }, // 더 가깝지만 학교 아님
      { place_name: "행복초등학교", distance: "900" },
    ];
    expect(nearestElemFromKakaoDocs(docs)).toBe(900);
  });

  it("병설유치원 섞여도 필터링", () => {
    const docs = [
      { place_name: "인천봉수초등학교 병설유치원", distance: "50" },
      { place_name: "인천봉수초등학교", distance: "700" },
    ];
    expect(nearestElemFromKakaoDocs(docs)).toBe(700);
  });

  it("학교 POI가 전혀 없으면 null", () => {
    const docs = [
      { place_name: "행복초등학교앞 정류장", distance: "100" },
      { place_name: "정약용체육관", distance: "200" },
    ];
    expect(nearestElemFromKakaoDocs(docs)).toBeNull();
  });

  it("빈 배열/undefined → null", () => {
    expect(nearestElemFromKakaoDocs([])).toBeNull();
    expect(nearestElemFromKakaoDocs(/** @type {any} */ (undefined))).toBeNull();
  });

  // 세션567 — 카카오 keyword.json "초등학교" 라이브 실측(2026-09-23) 그대로. 오션포레
  // (ah-2026910156)는 1km 안에 등재 초등학교가 없어 needLookup 이었는데, 5km 재탐색에서
  // 옛 이름 화이트리스트는 "…금산분교장"이 "학교"로 안 끝나 버렸다(49분 → 실제로는 1,980m).
  it("오션포레 실측 — 금산분교장 포함시 1,980m(29분), 제외시 더 먼 학교로 밀림", () => {
    const docs = [
      { place_name: "인천영종초등학교 금산분교장", category_name: "교육,학문 > 학교 > 초등학교", distance: "1980" },
      { place_name: "인천영종초등학교 금산분교장 교무실", category_name: "교육,학문 > 학교부속시설", distance: "1985" },
      { place_name: "먼초등학교", category_name: "교육,학문 > 학교 > 초등학교", distance: "3430" },
    ];
    expect(nearestElemFromKakaoDocs(docs)).toBe(1980);
    expect(calcWalkingMinutes(nearestElemFromKakaoDocs(docs) ?? 0)).toBe(29); // ceil(1980/70)=29
  });

  it("개교 예정 학교는 더 가까워도 제외된다", () => {
    const docs = [
      { place_name: "미단초중학교 (2028년 3월 예정)", category_name: "교육,학문 > 학교 > 초등학교", distance: "500" },
      { place_name: "정상초등학교", category_name: "교육,학문 > 학교 > 초등학교", distance: "2000" },
    ];
    expect(nearestElemFromKakaoDocs(docs)).toBe(2000);
  });
});

// ── planWalkUpdates ───────────────────────────────────────────
describe("planWalkUpdates", () => {
  it("nearby_schools 에 초등학교가 있으면 direct 로 분류 (needLookup 아님)", () => {
    const apartments = [{ id: "a1", lat: 37.5, lng: 127.0 }];
    const schoolsById = new Map([["a1", [{ type: "초", distance: 300 }]]]);
    const { direct, needLookup } = planWalkUpdates({ apartments, schoolsById });
    expect(direct).toEqual([{ id: "a1", walkMin: 5, minDist: 300 }]);
    expect(needLookup).toEqual([]);
  });

  it("nearby_schools 에 중/고만 있으면 needLookup 으로 분류 (direct 아님) — 핵심 뮤테이션 표적", () => {
    const apartments = [{ id: "a2", lat: 37.5, lng: 127.0 }];
    const schoolsById = new Map([["a2", [{ type: "중", distance: 300 }, { type: "고", distance: 500 }]]]);
    const { direct, needLookup } = planWalkUpdates({ apartments, schoolsById });
    expect(direct).toEqual([]);
    expect(needLookup).toEqual([{ id: "a2", lat: 37.5, lng: 127.0 }]);
  });

  it("nearby_schools 가 빈 배열이면 needLookup 으로 분류", () => {
    const apartments = [{ id: "a3", lat: 37.5, lng: 127.0 }];
    const schoolsById = new Map([["a3", []]]);
    const { direct, needLookup } = planWalkUpdates({ apartments, schoolsById });
    expect(direct).toEqual([]);
    expect(needLookup).toEqual([{ id: "a3", lat: 37.5, lng: 127.0 }]);
  });

  it("schools 행 자체가 없는 단지(Map 에 키 없음)도 needLookup", () => {
    const apartments = [{ id: "a4", lat: 37.5, lng: 127.0 }];
    const schoolsById = new Map();
    const { direct, needLookup } = planWalkUpdates({ apartments, schoolsById });
    expect(direct).toEqual([]);
    expect(needLookup).toEqual([{ id: "a4", lat: 37.5, lng: 127.0 }]);
  });

  it("좌표가 없으면 direct 도 needLookup 도 아니다 (조회 수단이 없음)", () => {
    const apartments = [{ id: "a5", lat: null, lng: null }];
    const schoolsById = new Map();
    const { direct, needLookup } = planWalkUpdates({ apartments, schoolsById });
    expect(direct).toEqual([]);
    expect(needLookup).toEqual([]);
  });

  it("여러 단지 혼합 — direct/needLookup 이 각각 정확히 갈린다", () => {
    const apartments = [
      { id: "d1", lat: 37.1, lng: 127.1 },
      { id: "n1", lat: 37.2, lng: 127.2 },
      { id: "skip1", lat: null, lng: null },
    ];
    const schoolsById = new Map([
      ["d1", [{ type: "초", distance: 200 }]],
      ["n1", [{ type: "중", distance: 100 }]],
    ]);
    const { direct, needLookup } = planWalkUpdates({ apartments, schoolsById });
    expect(direct.map(d => d.id)).toEqual(["d1"]);
    expect(needLookup.map(n => n.id)).toEqual(["n1"]);
  });

  // 세션567 — coord_shared(좌표 불명, 세션560)인 단지는 direct/needLookup 어느 쪽으로도
  // 안 가고 clear 로 빠져야 한다. 가짜 좌표로 카카오를 조회하면 안 된다(사장님 결정).
  describe("coord_shared 단지는 clear 로 분류된다 (세션567)", () => {
    it("nearby_schools 에 초등학교가 있어도 coord_shared 면 direct 아닌 clear", () => {
      const apartments = [{ id: "cs1", lat: 37.1, lng: 127.1, coord_shared: true }];
      const schoolsById = new Map([["cs1", [{ type: "초", distance: 200 }]]]);
      const { direct, needLookup, clear } = planWalkUpdates({ apartments, schoolsById });
      expect(direct).toEqual([]);
      expect(needLookup).toEqual([]);
      expect(clear).toEqual([{ id: "cs1" }]);
    });

    it("좌표가 있어도 coord_shared 면 카카오 재탐색(needLookup) 대상이 아니다", () => {
      const apartments = [{ id: "cs2", lat: 37.1, lng: 127.1, coord_shared: true }];
      const schoolsById = new Map();
      const { needLookup, clear } = planWalkUpdates({ apartments, schoolsById });
      expect(needLookup).toEqual([]);
      expect(clear).toEqual([{ id: "cs2" }]);
    });

    it("coord_shared: false 또는 null 또는 미설정 — 평소대로 direct/needLookup", () => {
      const apartments = [
        { id: "a", lat: 37.1, lng: 127.1, coord_shared: false },
        { id: "b", lat: 37.1, lng: 127.1, coord_shared: null },
        { id: "c", lat: 37.1, lng: 127.1 },
      ];
      const schoolsById = new Map([
        ["a", [{ type: "초", distance: 200 }]],
        ["b", [{ type: "초", distance: 200 }]],
        ["c", [{ type: "초", distance: 200 }]],
      ]);
      const { direct, clear } = planWalkUpdates({ apartments, schoolsById });
      expect(direct.map(d => d.id).sort()).toEqual(["a", "b", "c"]);
      expect(clear).toEqual([]);
    });

    it("혼합 — direct/needLookup/clear 세 그룹이 동시에 정확히 갈린다", () => {
      const apartments = [
        { id: "d1", lat: 37.1, lng: 127.1 },
        { id: "n1", lat: 37.2, lng: 127.2 },
        { id: "cs1", lat: 37.3, lng: 127.3, coord_shared: true },
      ];
      const schoolsById = new Map([
        ["d1", [{ type: "초", distance: 200 }]],
        ["n1", [{ type: "중", distance: 100 }]],
        ["cs1", [{ type: "초", distance: 200 }]], // 있어도 clear 가 우선
      ]);
      const { direct, needLookup, clear } = planWalkUpdates({ apartments, schoolsById });
      expect(direct.map(d => d.id)).toEqual(["d1"]);
      expect(needLookup.map(n => n.id)).toEqual(["n1"]);
      expect(clear.map(c => c.id)).toEqual(["cs1"]);
    });
  });
});

// ── 세션595 S2a: 안 바뀐 행은 skip 으로 기록 ─────────────────────────────
// 옛 판은 바뀐 행만 rpt.success 로 세서, 전수 재계산 결과가 전부 DB 와 같으면 ok 0·skip 0 →
// 감시 ② "데이터 0건" 오탐(10/05). 이제 안 바뀐 계산 행 + 이미 null 인 좌표불명 행을 skip 으로 센다.
describe("안 바뀐 행은 skip 으로 기록한다 (세션595 S2a)", () => {
  const fakeRpt = () => ({ skip: vi.fn(), success: vi.fn() });
  /** @param {number} n */
  const computed = (n) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, walkMin: 5, minDist: 300 }));

  it("전부 같은 값 → rpt.skip(n) · UPDATE 0건(dry-run success 수 = 0)", () => {
    const allComputed = computed(4);
    const curById = new Map(allComputed.map((u) => [u.id, /** @type {number|null} */ (5)]));
    const { updates, clearUpdates } = diffWalkUpdates(curById, allComputed, []);
    const rpt = fakeRpt();
    const r = recordUnchangedSkips(rpt, { allComputed, updates, clear: [], clearUpdates });
    expect(rpt.skip).toHaveBeenCalledTimes(1);
    expect(rpt.skip).toHaveBeenCalledWith(4);
    expect(rpt.success).not.toHaveBeenCalled();
    expect(updates.length + clearUpdates.length).toBe(0); // main 의 dry-run 분기가 success 로 넘기는 수
    expect(r).toEqual({ unchanged: 4, clearSkipped: 0 });
  });

  it("한 건만 다름 → skip n−1 · UPDATE 1건(success 1)", () => {
    const allComputed = computed(4);
    /** @type {Map<string, number|null>} */
    const curById = new Map(allComputed.map((u) => [u.id, 5]));
    curById.set("a2", 9); // DB 값이 다르다 → UPDATE 대상
    const { updates, clearUpdates } = diffWalkUpdates(curById, allComputed, []);
    const rpt = fakeRpt();
    recordUnchangedSkips(rpt, { allComputed, updates, clear: [], clearUpdates });
    expect(updates.map((u) => u.id)).toEqual(["a2"]);
    expect(rpt.skip).toHaveBeenCalledWith(3);
    expect(updates.length + clearUpdates.length).toBe(1);
  });

  it("좌표불명 중 이미 null 인 행도 skip 에 더한다 · null 이 아닌 행은 비움 대상", () => {
    /** @type {Map<string, number|null>} */
    const curById = new Map([["c1", null], ["c2", 7]]);
    const clear = [{ id: "c1" }, { id: "c2" }];
    const { updates, clearUpdates } = diffWalkUpdates(curById, [], clear);
    const rpt = fakeRpt();
    const r = recordUnchangedSkips(rpt, { allComputed: [], updates, clear, clearUpdates });
    expect(clearUpdates).toEqual([{ id: "c2" }]);
    expect(rpt.skip).toHaveBeenCalledWith(1);
    expect(r).toEqual({ unchanged: 0, clearSkipped: 1 });
  });

  it("모두 바뀌었으면 skip 을 부르지 않는다 (0 을 기록하지 않음)", () => {
    const allComputed = computed(2);
    const { updates, clearUpdates } = diffWalkUpdates(new Map(), allComputed, []);
    const rpt = fakeRpt();
    recordUnchangedSkips(rpt, { allComputed, updates, clear: [], clearUpdates });
    expect(rpt.skip).not.toHaveBeenCalled();
  });

  // 배선 — main 이 이 함수를 실제로 부르는가(함수만 옳고 호출이 빠지면 위 시험은 초록이다).
  //   좌변까지 고정해 export 선언부에 걸리지 않게 한다(guards-must-be-mutation-tested 세션491).
  it("main 이 diffWalkUpdates → recordUnchangedSkips 를 분기 전에 부른다", () => {
    const body = COLLECTOR_SRC.slice(COLLECTOR_SRC.indexOf("async function main()"));
    expect(body).toMatch(/const \{ updates, clearUpdates \} = diffWalkUpdates\(curById, allComputed, clear\);/);
    expect(body).toMatch(/const \{ unchanged, clearSkipped \} = recordUnchangedSkips\(rpt, \{/);
    expect(body.indexOf("recordUnchangedSkips(rpt")).toBeLessThan(body.indexOf("if (dryRun) {"));
  });
});

// ── 세션598: 카카오 재탐색 오류를 비율 기준으로 실패로 센다 ──────────────
// 옛 판은 catch 에서 lookupNone++ 라 카카오가 전부 실패해도 success. 이제 시도 중 오류가 절반 이상이면 fail.
describe("카카오 재탐색 오류 — 절반 이상이면 실패로 센다 (세션598)", () => {
  it("시도 10 · 오류 5(경계, 정확히 절반) → fail 5", () => {
    expect(lookupErrorFailCount({ found: 3, none: 2, err: 5 })).toBe(5);
  });

  it("시도 10 · 오류 4(절반 미만) → fail 0 (로그만)", () => {
    expect(lookupErrorFailCount({ found: 4, none: 2, err: 4 })).toBe(0);
  });

  it("시도 0 → fail 0", () => {
    expect(lookupErrorFailCount({ found: 0, none: 0, err: 0 })).toBe(0);
  });

  it("시도 1 · 오류 1 → fail 1", () => {
    expect(lookupErrorFailCount({ found: 0, none: 0, err: 1 })).toBe(1);
  });

  // 배선 — 함수만 옳고 main 이 안 부르면 위 시험은 초록이다. 좌변까지 고정(guards-must-be-mutation-tested 세션491).
  it("main 이 catch 에서 lookupErr 를 따로 세고, 판정 결과를 rpt.fail 로 넘긴다", () => {
    const body = COLLECTOR_SRC.slice(COLLECTOR_SRC.indexOf("async function main()"));
    expect(body).toMatch(/lookupErr\+\+;/);
    expect(body).toMatch(
      /const lookupFailN = stopped \? Math\.max\(lookupErr, 1\) : lookupErrorFailCount\(\{ found: lookupFound, none: lookupNone, err: lookupErr \}\);\s*if \(lookupFailN > 0\) rpt\.fail\(lookupFailN\);/,
    );
  });

  // 검사관 M1(세션598): catch 가 lookupNone 도 같이 올리면 시도 수가 부풀어 기준선이 밀린다(10중 5 오류 → fail 0).
  it("catch 블록은 lookupNone 을 올리지 않는다", () => {
    const start = COLLECTOR_SRC.indexOf("카카오 조회 실패");
    const end = COLLECTOR_SRC.indexOf("await sleep(LOOKUP_SLEEP_MS)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const catchBlock = COLLECTOR_SRC.slice(start, end);
    expect(catchBlock).toContain("lookupErr++");
    expect(catchBlock).not.toContain("lookupNone++");
  });
});

// ── 세션566: dry-run 은 KAKAO_KEY 부재로 exit 1 하지 않는다 ──────────────
// main() 은 Supabase/Kakao 를 실제로 호출해 무거운 mocking 없이는 단위테스트가 어렵다
// (guards-must-be-mutation-tested.md "테스트가 그 코드가 실제로 지나는 경로를 지나는가").
// 대신 소스를 직접 grep 해 exit 조건에 `!dryRun` 게이트가 실제로 배선돼 있는지 확인한다.
// ⚠️ 좌변(`if (result.fail > 0`)까지 고정 — 부분 문자열만 찾으면 선언부·주석에 걸려
// 껍데기가 된다(guards-must-be-mutation-tested.md 세션491 사고 답습).
describe("dry-run 은 KAKAO_KEY 부재만으로 exit 1 하지 않는다 (세션566)", () => {
  const src = readFileSync(new URL("./calc-school-walk.mjs", import.meta.url), "utf-8");

  it("exit 조건이 dryRun 을 실제로 검사한다", () => {
    expect(src).toMatch(
      /if \(result\.fail > 0 \|\| \(!dryRun && partialNoKey\)\) process\.exit\(1\);/,
    );
  });

  it("dry-run 안내 로그가 실제로 찍힌다", () => {
    expect(src).toMatch(/if \(dryRun && partialNoKey\) \{/);
    expect(src).toMatch(/KAKAO_KEY 없음 — 재탐색 \$\{needLookup\.length\}곳은 미리보기에서 빠졌다/);
  });
});

// ── 세션566: 거울 사본 동기화 가드 (schools-neis.test.mjs 관례 답습) ──────────
// 점수표(.ts)는 이 수집기가 import 할 수 없어 여전히 복제한다.
describe("거울 사본 동기화 (calc-school-walk ↔ scoringTiers.ts)", () => {
  it("가산점 표 거울이 한 칸도 어긋나지 않는다", async () => {
    const { SCHOOL_WALK_BONUS, SCHOOL_WALK_FAR_ADJ } = await import("@/constants/scoringTiers");
    expect(SCHOOL_WALK_BONUS_MIRROR).toEqual(SCHOOL_WALK_BONUS.map((t) => ({ max: t.max, score: t.score })));
    expect(SCHOOL_WALK_FAR_ADJ_MIRROR).toBe(SCHOOL_WALK_FAR_ADJ);
  });
});

// ── 세션567: 학교명 판정은 이제 복제본이 아니라 공유 모듈 `_school-place.mjs` 를 쓴다.
// "거울이 어긋나지 않는다"를 값 대조로 재확인할 필요가 없어졌고(같은 함수이므로 항상 같다),
// 대신 **소스에 로컬 복제본이 부활하지 않았는지**를 grep 으로 지킨다
// ([[guards-must-be-mutation-tested]] "소스 grep 가드는 좌변까지 고정" — 선언문 형태로 고정해
// 주석·부분 문자열에 걸리는 껍데기를 피한다).
describe("학교명 판정 — 공유 모듈만 쓰고 로컬 복제본이 없다 (세션567)", () => {
  it("calc-school-walk.mjs 는 ./_school-place.mjs 를 import 한다", () => {
    expect(COLLECTOR_SRC).toMatch(
      /import \{ isSchoolPlace, isElementarySchoolDoc \} from "\.\/_school-place\.mjs";/,
    );
  });

  it("calc-school-walk.mjs 안에 로컬 SCHOOL_SUFFIX_RE 선언이 없다 (사본 부활 방지)", () => {
    expect(COLLECTOR_SRC).not.toMatch(/const\s+SCHOOL_SUFFIX_RE\s*=/);
  });

  it("schools-neis.mjs 도 ./_school-place.mjs 를 import 하고 로컬 선언이 없다", () => {
    const neisSrc = readFileSync(new URL("./schools-neis.mjs", import.meta.url), "utf-8");
    expect(neisSrc).toMatch(/import \{[^}]*isSchoolPlace[^}]*isElementarySchoolDoc[^}]*\} from "\.\/_school-place\.mjs";/);
    expect(neisSrc).not.toMatch(/const\s+SCHOOL_SUFFIX_RE\s*=/);
  });
});

// ── 그집얼마 세션553: 카카오 연결 차단기 — main 을 가짜 DB·가짜 카카오로 끝까지 돌린다 ──────────
// 사건 run 49054151299(2026-12-13): 231곳을 한 곳 약 37초씩 헛기다리다 잡 한도 60분에 잘려 직접 계산 몫도 저장 못 했다.
describe("카카오 연결 차단기 — main (그집얼마 세션553)", () => {
  const originalArgv = process.argv;
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); process.argv = originalArgv; });

  /**
   * 재탐색 단지 n 곳(lat = 순번 · 지금 값 12분) + 직접 계산 7곳(350m = 5분 · 그중 2곳은 이미 5분) + 좌표불명 2곳(8분 · 이미 빈칸)을 가짜 시계로 돌린다.
   * @param {number} n
   * @param {(i: number, t: number) => "ok" | "zero" | "conn" | "busy" | "broken"} state 그 단지·그 시각(시작 뒤 ms)의 카카오
   *   ok = 1,400m(20분) · zero = 정상 0건 · conn = 연결 실패 · busy = 429·5xx 재시도 소진 · broken = 200 인데 모양 깨짐
   * @param {{ failMs?: number, okMs?: number, dryRun?: boolean, key?: string }} [opts] failMs = 한 곳이 실패로 끝나기까지(사고 꼴 36.5초 · 즉시 거절 5초) · okMs = 답(ok·zero·broken)이 오기까지(기본 0)
   */
  async function run(n, state, { failMs = 36_500, okMs = 0, dryRun = false, key = "test-key" } = {}) {
    if (dryRun) process.argv = [...originalArgv, "--dry-run"];
    vi.stubEnv("KAKAO_KEY", key); // 모듈 상수라 불러오기 전에
    vi.resetModules();
    const mod = await import("./calc-school-walk.mjs");
    const shared = await import("./_shared.mjs");
    const actual = /** @type {typeof import("./_shared.mjs")} */ (await vi.importActual("./_shared.mjs"));
    vi.mocked(shared.createReporter).mockImplementation(actual.createReporter);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(/** @type {any} */ (() => undefined));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const pad = (/** @type {string} */ p, /** @type {number} */ i) => `${p}${String(i + 1).padStart(3, "0")}`;
    const direct = Array.from({ length: 7 }, (_, i) => ({ id: pad("d", i), lat: 37, lng: 127, naver_school_walk_min: i < 2 ? 5 : 9, coord_shared: false }));
    const lookup = Array.from({ length: n }, (_, i) => ({ id: pad("k", i), lat: i + 1, lng: 127, naver_school_walk_min: 12, coord_shared: false }));
    const clear = [8, null].map((v, i) => ({ id: pad("c", i), lat: 37, lng: 127, naver_school_walk_min: v, coord_shared: true }));
    vi.mocked(shared.selectAll).mockImplementation(/** @type {any} */ (async (/** @type {(s: any) => string} */ q) => {
      const table = q({ from: (/** @type {string} */ t) => ({ select: () => t }) });
      return table === "schools"
        ? direct.map((a) => ({ apartment_id: a.id, nearby_schools: [{ type: "초", distance: 350 }] }))
        : [...lookup, ...direct, ...clear];
    }));
    /** @type {Record<string, number | null>} */
    const saved = {};
    vi.mocked(shared.getSupabase).mockReturnValue(/** @type {any} */ ({
      from: () => ({ update: (/** @type {{ naver_school_walk_min: number | null }} */ v) => ({ eq: async (/** @type {string} */ _c, /** @type {string} */ id) => { saved[id] = v.naver_school_walk_min; return { error: null }; } }) }),
    }));
    vi.useFakeTimers();
    const t0 = Date.now();
    const at = () => Date.now() - t0;
    /** @type {number[]} */
    const called = [];
    vi.mocked(shared.fetchWithRetry).mockImplementation(/** @type {any} */ (async (/** @type {string} */ url) => {
      const i = Number(new URL(url).searchParams.get("y"));
      called.push(i);
      const st = state(i, at());
      if (st === "conn" || st === "busy") {
        await new Promise((r) => setTimeout(r, failMs));
        throw st === "conn" ? new TypeError("fetch failed") : new Error("fetchWithRetry: 3회 재시도 소진");
      }
      if (okMs > 0) await new Promise((r) => setTimeout(r, okMs));
      const documents = st === "ok" ? [{ place_name: `시험${i}초등학교`, category_name: "교육,학문 > 학교 > 초등학교", distance: "1400" }] : [];
      return { json: async () => (st === "broken" ? { errorType: "x" } : { documents, meta: { is_end: true } }) };
    }));
    const done = mod.main();
    await vi.runAllTimersAsync();
    await done;
    const rec = vi.mocked(shared.recordCollectorRun);
    expect(rec).toHaveBeenCalledTimes(1);
    return {
      called: called.length, saved, result: rec.mock.calls[0][1], exitSpy, sec: at() / 1000,
      lookupSaved: Object.keys(saved).filter((id) => id.startsWith("k")).length,
    };
  }
  /** 카카오가 필요 없는 저장 — 바뀐 직접 계산 5곳 + 좌표불명 비움 1곳 */
  const DIRECT_SAVED = { d003: 5, d004: 5, d005: 5, d006: 5, d007: 5, c001: null };

  it("사고 꼴(한 곳 36.5초) 5연속 → 182.5초에 재탐색만 멈춤 · 직접 계산은 저장 · 재탐색 단지는 옛 값 · failure + 사유 · exit 1", async () => {
    const { called, saved, result, exitSpy, sec } = await run(8, () => "conn");
    expect(called).toBe(5);
    expect(sec).toBe(182.5);
    expect(saved).toEqual(DIRECT_SAVED);
    expect(result).toMatchObject({ status: "failure", ok: 6, fail: 5, skip: 3 }); // 안 한 3곳은 어느 칸에도 없다(skip 3 = 안 바뀐 2 + 이미 빈칸 1)
    expect(result.errorMessage).toBe("KAKAO_CONN_BREAKER 카카오 연결 실패 연속 5곳 — 남은 3곳 안 함 (fetch failed)");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("앞에서 많이 성공한 뒤 걸려도(오류 5/27 — 절반 규칙이면 0) 실패로 끝난다 · 찾은 곳은 저장", async () => {
    const { called, lookupSaved, saved, result, exitSpy } = await run(31, (i) => (i <= 20 ? "ok" : i <= 22 ? "zero" : "conn"));
    expect(called).toBe(27);
    expect(lookupSaved).toBe(20);
    expect(saved).toMatchObject({ ...DIRECT_SAVED, k001: 20 });
    expect(result).toMatchObject({ status: "failure", ok: 26, fail: 5 });
    expect(result.errorMessage).toContain("KAKAO_CONN_BREAKER 카카오 연결 실패 연속 5곳 — 남은 4곳 안 함");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("즉시 거절(한 곳 5초)로 40초 끊겼다 돌아오면 — 8연속이어도 60초 미만이라 끝까지 가고 성공", async () => {
    const { called, lookupSaved, result, exitSpy } = await run(30, (_, t) => (t < 40_000 ? "conn" : "ok"), { failMs: 5000 });
    expect(called).toBe(30);
    expect(lookupSaved).toBe(22);
    expect(result).toMatchObject({ status: "success", fail: 0 }); // 8/30 — 옛 절반 규칙 그대로
    expect(result.errorMessage).toBeNull();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  for (const back of /** @type {const} */ (["ok", "zero"])) {
    it(`4연속 뒤 카카오가 답하면(${back}) 0 부터 다시 센다 — 안 걸린다`, async () => {
      const { called, result } = await run(9, (i) => (i === 5 ? back : "conn"));
      expect(called).toBe(9);
      expect(result).toMatchObject({ status: "failure", fail: 8 }); // 절반 규칙으로 실패(한 번만 센다)
      expect(result.errorMessage).toBeNull();
    });
  }

  it("429·5xx 재시도 소진은 세지 않는다 — 8곳 다 부르고 사유 글 없음", async () => {
    const { called, result } = await run(8, () => "busy");
    expect(called).toBe(8);
    expect(result).toMatchObject({ status: "failure", fail: 8 });
    expect(result.errorMessage).toBeNull();
  });

  // 그집얼마 세션554(PR #930 검사 🟡1): 연결 아닌 오류는 세지도, 0 으로 되돌리지도 않는다(_shared createConnectionBreaker 의 의도).
  for (const other of /** @type {const} */ (["broken", "busy"])) {
    it(`연결 실패 2 → 연결 아닌 오류(${other}) → 연결 실패 3 이면 연속 5곳으로 걸린다 — 끼어든 오류가 0 으로 되돌리지 않는다`, async () => {
      const { called, result } = await run(8, (i) => (i === 3 ? other : i <= 6 ? "conn" : "ok"));
      expect(called).toBe(6); // 되돌리면 3연속에서 멈추지 않고 7·8번(ok)까지 부른다
      expect(result).toMatchObject({ status: "failure", fail: 6 });
      expect(result.errorMessage).toBe("KAKAO_CONN_BREAKER 카카오 연결 실패 연속 5곳 — 남은 2곳 안 함 (fetch failed)");
    });
  }

  // 그집얼마 세션554(PR #930 검사 🟡2): 429·5xx 만 계속 오면 차단기가 안 걸린다 → 재탐색 고리 전체 시간 상한 30분.
  it("앞 60곳 성공 뒤 429·5xx 만 와 30분을 넘으면 — 그 자리에서 멈춤 · 직접 계산·찾은 곳은 저장 · 오류가 절반 미만이어도 실패 + 사유 · exit 1", async () => {
    const { called, lookupSaved, saved, result, exitSpy, sec } = await run(120, (i) => (i <= 60 ? "ok" : "busy"));
    expect(called).toBe(110); // 실패 50곳 × 36.5초 = 1,825초 > 1,800초 (49곳까지는 1,788.5초라 한 곳 더 부른다)
    expect(sec).toBe(1825);
    expect(lookupSaved).toBe(60);
    expect(saved).toMatchObject({ ...DIRECT_SAVED, k001: 20 });
    expect(result).toMatchObject({ status: "failure", ok: 66, fail: 50, skip: 3 }); // 안 한 10곳은 어느 칸에도 없다
    expect(result.errorMessage).toBe("카카오 재탐색 시간 상한 30분 넘음 — 남은 10곳 안 함 (오류 50곳)");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it("같은 꼴이라도 29분 48.5초(실패 49곳)면 상한 안 — 끝까지 부르고 평소대로(오류 49/109 — 절반 미만이라 성공)", async () => {
    const { called, lookupSaved, result, exitSpy, sec } = await run(109, (i) => (i <= 60 ? "ok" : "busy"));
    expect(called).toBe(109);
    expect(sec).toBe(1788.5);
    expect(lookupSaved).toBe(60);
    expect(result).toMatchObject({ status: "success", fail: 0 });
    expect(result.errorMessage).toBeNull();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  // 그집얼마 세션554(PR #931 검사 🟡1): 오류 없이 느리기만 해도 상한에 걸리면 실패로 남아야 감시(① — exit 1)가 본다.
  it("오류 0곳 · 한 곳 29초씩 느린 성공 → 63곳 뒤 상한에 멈춤 · 찾은 63곳 저장 · 오류 0곳이어도 실패 1 + 사유 · exit 1", async () => {
    const { called, lookupSaved, result, exitSpy, sec } = await run(80, () => "ok", { okMs: 29_000 });
    expect(called).toBe(63); // 쉬는 시간은 시험에서 0 — 62곳 × 29초 = 1,798초(상한 안) · 63곳 = 1,827초 → 64번째 머리에서 멈춤
    expect(sec).toBe(1827);
    expect(lookupSaved).toBe(63);
    expect(result).toMatchObject({ status: "failure", fail: 1 });
    expect(result.errorMessage).toBe("카카오 재탐색 시간 상한 30분 넘음 — 남은 17곳 안 함 (오류 0곳)");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  // 그집얼마 세션554(PR #931 검사 🟡2): 마지막 단지가 상한을 넘기며 끝나면 남은 곳이 없으니 멈춘 것이 아니다(비교는 고리 머리에서).
  it("경계 — 마지막 63번째가 상한을 넘기며 끝나면 남은 0곳 · 성공 · 사유 글 없음", async () => {
    const { called, lookupSaved, result, exitSpy } = await run(63, () => "ok", { okMs: 29_000 });
    expect(called).toBe(63);
    expect(lookupSaved).toBe(63);
    expect(result).toMatchObject({ status: "success", fail: 0 });
    expect(result.errorMessage).toBeNull();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it("200 인데 모양이 깨진 응답은 「학교 없음」이 아니라 오류로 센다", async () => {
    const { result } = await run(3, () => "broken");
    expect(result).toMatchObject({ status: "failure", ok: 6, fail: 3 });
    expect(result.errorMessage).toBeNull(); // 응답이 왔으니 연결 실패가 아니다
  });

  it("정상 0건은 오류가 아니다 — 성공 · 그 단지는 옛 값", async () => {
    const { lookupSaved, result } = await run(3, () => "zero");
    expect(result).toMatchObject({ status: "success", ok: 6, fail: 0 });
    expect(lookupSaved).toBe(0);
  });

  it("KAKAO_KEY 없음 — 카카오 0번 · 직접 계산 저장 · exit 1(dry-run 은 exit 없음) 그대로", async () => {
    const live = await run(8, () => "conn", { key: "" });
    expect(live.called).toBe(0);
    expect(live.saved).toEqual(DIRECT_SAVED);
    expect(live.result).toMatchObject({ status: "success", ok: 6, fail: 0 });
    expect(live.result.errorMessage).toBeNull();
    expect(live.exitSpy).toHaveBeenCalledWith(1);
  });

  it("dry-run — 저장 0 · 바뀔 수만 세고 exit 없음 · 열쇠가 없어도 exit 없음", async () => {
    const { called, saved, result, exitSpy } = await run(4, () => "ok", { dryRun: true });
    expect(called).toBe(4);
    expect(saved).toEqual({});
    expect(result).toMatchObject({ status: "success", ok: 10, fail: 0 });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it("dry-run + KAKAO_KEY 없음 — exit 없음", async () => {
    const { called, exitSpy } = await run(4, () => "ok", { dryRun: true, key: "" });
    expect(called).toBe(0);
    expect(exitSpy).not.toHaveBeenCalled();
  });
});
