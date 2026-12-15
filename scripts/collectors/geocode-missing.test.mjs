// @ts-check
/**
 * geocode-missing.mjs 테스트 — 지오코딩 순수 함수 검증
 *
 * 대상: resolveRegionFromName, extractGu + 키워드 배선/집계 가드
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// _shared.mjs 모킹
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return {
    ...orig,
    loadEnv: vi.fn(),
    getSupabase: vi.fn(),
    log: vi.fn(),
    logError: vi.fn(),
    sleep: vi.fn(),
    recordCollectorRun: vi.fn(async () => {}),
    // 기본은 진짜 — 중단 시험(세션556)만 「몇 곳 뒤 중단」 가짜로 바꿔 끼운다
    setupGracefulShutdown: vi.fn((/** @type {any[]} */ ...a) => /** @type {any} */ (orig.setupGracefulShutdown)(...a)),
  };
});

// 카카오 받기만 가짜(세션548) — 게이트(geocodeApartmentByName·pickCleanPoi)는 진짜를 지난다.
vi.mock("./_kakao-poi.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return { ...orig, fetchKakaoKeywordDocs: vi.fn() };
});

// KAKAO_KEY 설정 — 모듈 로드 시 process.exit 방지
process.env.KAKAO_KEY = "test-key";

const { resolveRegionFromName, extractGu, main, FAIL_WARN_MAX, isKeyFailure } = await import("./geocode-missing.mjs");
const sharedMock = await import("./_shared.mjs");
const kakaoMock = await import("./_kakao-poi.mjs");

// ── resolveRegionFromName ─────────────────────────────────────
describe("resolveRegionFromName", () => {
  it("콤마 없는 region → 그대로 반환", () => {
    expect(resolveRegionFromName("서울", "래미안아파트")).toBe("서울");
  });

  it("콤마 있고 단지명에 매칭 → 매칭된 지역", () => {
    expect(resolveRegionFromName("서울,경기", "경기 래미안")).toBe("경기");
  });

  it("콤마 있고 단지명에 매칭 없음 → 첫 번째 후보", () => {
    expect(resolveRegionFromName("서울,경기", "래미안아파트")).toBe("서울");
  });

  it("null region → null", () => {
    expect(resolveRegionFromName(null, "래미안")).toBeNull();
  });

  it("빈 문자열 → 빈 문자열 (콤마 없음)", () => {
    expect(resolveRegionFromName("", "래미안")).toBe("");
  });

  it("공백 포함 콤마 분리 → trim 처리", () => {
    expect(resolveRegionFromName("서울 , 경기", "경기 래미안")).toBe("경기");
  });
});

// ── extractGu ─────────────────────────────────────────────────
describe("extractGu", () => {
  it("숫자로 시작하는 gu → 단지명에서 추출", () => {
    expect(extractGu("123-4", "수원시 래미안 아파트")).toBe("수원시");
  });

  it("'블록'으로 끝나는 gu → 단지명에서 추출", () => {
    expect(extractGu("A3블록", "안산시 래미안 아파트")).toBe("안산시");
  });

  it("'지구'로 끝나는 gu → 단지명에서 추출", () => {
    expect(extractGu("세교지구", "화성시 세교지구 아파트")).toBe("화성시");
  });

  it("정상 gu (구/군 이름) → null (추출 불필요)", () => {
    expect(extractGu("강남구", "래미안아파트")).toBeNull();
  });

  it("null gu → null", () => {
    expect(extractGu(null, "래미안아파트")).toBeNull();
  });

  it("단지명에서 시구군 패턴 못 찾음 → null", () => {
    expect(extractGu("123-4", "래미안아파트")).toBeNull();
  });
});

// ── 키워드 폴백 배선 가드 (세션541) ────────────────────────────
/**
 * 순수 함수 테스트로는 "무엇을 호출하는가"를 못 잡아 소스를 직접 읽는다.
 *
 * ⚠️ 주석을 걷어낸 사본에 돌린다 — 주석 처리된 옛 코드가 가드를 속이지 못하게
 * (`guards-must-be-mutation-tested.md` §"소스를 grep 하는 테스트"). 블록 주석은 두 단계로
 * 지운다: ① 줄머리 고정(문자열 안 `*` + `/*` 를 주석으로 오인하는 사고 차단) ② 줄 중간에서
 * `*` 뒤가 아닌 `/*` 만. 줄 주석은 **줄머리만** 지운다 — `//` 를 무조건 지우면 코드 안
 * `https://…` URL 까지 잘려 검사 범위가 조용히 깎인다.
 */
const SRC = readFileSync(fileURLToPath(new URL("./geocode-missing.mjs", import.meta.url)), "utf8")
  .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, " ")
  .replace(/(?<!\*)\/\*[\s\S]*?\*\//g, " ")
  .replace(/^[ \t]*\/\/.*$/gm, " ");

// 표현이 그대로 살아 있는 문자열이어야 검사가 의미를 갖는다(세션531·539 껍데기 가드 사고).
const OLD_FOURTH_TIER = 'geocode(`${region} ${gu}`)';

describe("키워드 폴백 배선 — 검증 없는 1위 채택으로 되돌아가지 않는다", () => {
  it("검사 대상이 주석 제거 후에도 남아 있다 (가드가 빈 문자열을 검사하지 않게)", () => {
    expect(SRC).toContain("geocodeApartmentByName");
    expect(SRC).toContain("_kakao-poi.mjs");
  });

  // ⚠️ 이 검사를 정규식 리터럴(/from "\.\/…"/)로 쓰면 `audit-declared-deps` 가 그 안의
  //    이스케이프를 패키지 이름으로 오검출한다(실측 exit 1). 상대경로 문자열이면 그 감사가
  //    "상대 경로는 선언 대상 아님"으로 건너뛴다.
  it("★ 공유 게이트 모듈을 import 한다", () => {
    expect(SRC).toContain('from "./_kakao-poi.mjs"');
  });

  it("★ 키워드 폴백은 geocodeApartmentByName 호출부 하나뿐", () => {
    expect(SRC).toMatch(/const byName = await geocodeApartmentByName\(/);
  });

  // 세션541 오케스트레이터 뮤테이션 M-E: `gu` 를 빼도(→ `gu: null`) 22건 전부 초록이었다.
  // gu 가 빠지면 시군구 게이트가 조용히 사라지고 시도만 남는다(55km 오탐이 났던 자리) — 인자 형태를 고정한다.
  //
  // ⚠️ 세션556 정정: 이 정규식이 `shortRegion(region)`(gu 없음)을 **정확히 고정**하고 있어
  //    **결함을 지키는 가드**가 돼 있었다. 통합 시도(`전남광주통합특별시`)는 시군구 없이는
  //    못 갈라 `shortRegion` 이 null 을 주고, `geocodeApartmentByName` 이 `!sido` 로 조기
  //    return 해 그 단지가 좌표를 영영 못 받는다. 이제 **양쪽 인자에 gu 가 가는지**를 본다.
  //    (같은 패턴: `INFRA_KAKAO_COLUMNS` 의 `toHaveLength(9)` 가 빠진 8컬럼을 고정하고 있었다 — #542)
  it("★ 호출부가 sido·gu 를 둘 다 넘긴다 (시군구 게이트가 조용히 빠지지 않게)", () => {
    expect(SRC).toMatch(/geocodeApartmentByName\(\s*\{ name: apt\.name, sido: shortRegion\(region, gu\), gu \}/);
  });

  // ⚠️ 뮤테이션 대상 — `shortRegion(region, gu)` 에서 `, gu` 를 지우면 red.
  //    위 단언과 겹쳐 보이지만 목적이 다르다: 위는 **객체 전체 형태**, 이건 **통합 시도 판정에
  //    필요한 인자**가 살아 있는지. 위 정규식만 있으면 `shortRegion` 안쪽이 바뀌어도 안 잡힌다.
  it("★ shortRegion 에 gu 를 넘긴다 — 통합 시도는 시군구로만 갈린다 (세션556)", () => {
    expect(SRC).toMatch(/shortRegion\(region,\s*gu\)/);
    expect(SRC).not.toMatch(/shortRegion\(region\)/);
  });

  it("★ 무검증 키워드 함수(geocodeKeyword)가 부활하지 않았다", () => {
    expect(SRC).not.toMatch(/function geocodeKeyword/);
  });

  it("★ 4차(시군구 중심점 주소검색)가 부활하지 않았다 — 자리표시 좌표 저장 금지", () => {
    expect(SRC).not.toContain(OLD_FOURTH_TIER);
  });

  // 세션541 2차: 1차(`region gu dong` 주소검색)도 없앴다. 지번 없는 질의라 카카오가 늘
  // `address_type: REGION`(동 중심점)을 준다 = 삭제한 4차와 같은 자리표시. 이 수집기가
  // 주소검색 엔드포인트를 **어떤 형태로든** 다시 부르면 red.
  it("★ 주소검색(address.json)을 아예 부르지 않는다 — 중심점은 자리표시다", () => {
    expect(SRC).not.toContain("address.json");
  });

  // 키워드는 반드시 `_kakao-poi.mjs` 의 게이트를 거친다. 이 파일이 keyword.json 을 직접
  // 부르면 그건 게이트를 우회하는 무검증 1위 채택이 되살아난 것 — 철자를 바꿔도 걸린다.
  it("★ 키워드(keyword.json)도 직접 부르지 않는다 — 게이트를 우회하는 통로 차단", () => {
    expect(SRC).not.toContain("keyword.json");
  });
});

// ── 집계 가드: 못 찾음은 실패가 아니다 (세션541 2차) ───────────
/**
 * 옛 코드는 못 찾은 단지를 `failed++` 로 세고 `failed > 0` 에서 `process.exit(1)` 했다.
 * 주소검색을 없앤 지금은 **null 이 정상 결과**라, 좌표 미상 단지가 하나만 남아도 매일
 * exit 1 이 되고 `collect-naver-listings.yml` 의 뒤 step(reverse-geocode·전용률…)이
 * 통째로 건너뛰어진다(그 step 에 `continue-on-error` 없음 — 실측).
 */
describe("미확정(notFound) 집계 — 실패로 새지 않는다", () => {
  it("★ 미확정은 collector_runs 의 skip 으로 기록한다", () => {
    expect(SRC).toMatch(/skip:\s*notFound/);
  });

  it("★ 게이트 통과 후보가 없으면 notFound 를 올린다 (failed 아님)", () => {
    expect(SRC).toMatch(/좌표 null 유지[\s\S]{0,80}notFound\+\+/);
  });

  // 세션555: 대상이 0 일 때 skip 까지 0 으로 두면 monitor ② 의 `ok===0 && skip===0` 에 걸려
  // 매일 거짓 경보가 나간다(실측: 엿새 연속). skip=1 이 "돌았고 할 일이 없었다" 를 표현한다.
  // 쌍둥이 `reverse-geocode.mjs` 에 같은 가드가 있다 — 한쪽만 고치면 다른 쪽이 계속 운다.
  it("★ 대상 0건 조기반환은 skip 을 1 로 남긴다 (monitor ② 거짓 경보 차단)", () => {
    expect(SRC).toMatch(/모든 단지에 좌표 있음[\s\S]{0,600}?ok:\s*0,\s*fail:\s*0,\s*skip:\s*1\b/);
  });

  it("★ notFound 를 failed 에 합산하지 않는다", () => {
    expect(SRC).not.toMatch(/failed\s*\+=\s*notFound/);
    expect(SRC).not.toMatch(/notFound\s*\+=\s*failed/);
  });
});

// ── 세션548: 카카오 받기 실패는 미확정이 아니라 실패 ─────────────
/**
 * 옛 코드는 카카오 장애·429 소진을 `[]` 로 받아 "게이트 통과 후보 없음 = 미확정(skip)" 으로 셌다 —
 * 전량 장애여도 failed 0 · status success · exit 0. region/gu 고침 update 오류도 결과를 안 봤다.
 * main() 을 가짜 Supabase·가짜 카카오 받기로 끝까지 돌려 집계·exit 를 잰다.
 */
describe("main 집계 — 받기 실패는 failed, 정상 0건은 미확정 (세션548)", () => {
  const OK_DOC = { place_name: "힐스테이트 몬테로이", address_name: "경기 용인시 처인구 전대리 1", category_name: "부동산 > 주거시설 > 아파트", x: "127.2", y: "37.2" };

  /** @param {Array<Record<string, any>>} apts @param {{ updateError?: (obj: Record<string, any>) => string | null }} [opt] */
  function fakeSb(apts, opt = {}) {
    /** @type {Array<Record<string, any>>} */
    const updates = [];
    const sb = {
      from: () => ({
        select: () => ({ or: async () => ({ data: apts, error: null }) }),
        update: (/** @type {Record<string, any>} */ obj) => ({
          eq: async () => {
            const msg = opt.updateError?.(obj) ?? null;
            if (!msg) updates.push(obj);
            return { error: msg ? { message: msg } : null };
          },
        }),
      }),
    };
    return { sb, updates };
  }

  const APT = { id: "a1", name: "힐스테이트 몬테로이", gu: "용인시 처인구", region: "경기" };

  async function run(/** @type {any} */ sb, /** @type {(q: string, opts?: any) => any} */ docsFor) {
    vi.mocked(sharedMock.getSupabase).mockReturnValue(sb);
    vi.mocked(sharedMock.recordCollectorRun).mockClear();
    const fetchMock = vi.mocked(kakaoMock.fetchKakaoKeywordDocs);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (q, _k, opts) => docsFor(q, opts));
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(/** @type {any} */ (() => undefined));
    const outSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await main();
      const rec = vi.mocked(sharedMock.recordCollectorRun).mock.calls.at(-1)?.[1];
      const warnings = outSpy.mock.calls.map((c) => String(c[0])).filter((s) => s.startsWith("::warning::"));
      return { rec, exitCodes: exitSpy.mock.calls.map((c) => c[0]), calls: fetchMock.mock.calls.length, warnings };
    } finally {
      exitSpy.mockRestore();
      outSpy.mockRestore();
    }
  }
  /** @param {number} n 같은 단지를 id 만 달리해 n곳 */
  const apts = (n) => Array.from({ length: n }, (_, i) => ({ ...APT, id: `a${i}`, name: `단지${i}` }));

  it("★ 카카오 받기 실패(null)가 6곳이면 failed 로 세고 status failure · exit 1 · 경고 줄 없음 — 좌표는 안 쓴다", async () => {
    const { sb, updates } = fakeSb(apts(6));
    const r = await run(sb, () => null);
    expect(r.rec).toMatchObject({ ok: 0, fail: 6, skip: 0, status: "failure" });
    expect(r.rec).not.toHaveProperty("errorMessage");
    expect(r.exitCodes).toEqual([1]);
    expect(r.warnings).toEqual([]);
    expect(updates).toEqual([]);
  });

  it("★ 실패 2곳(사장님 결정 2026-12-15) → status success + WARN_STEPS · GitHub 경고 한 줄(이름 포함) · exit 0", async () => {
    const { sb, updates } = fakeSb(apts(2));
    const r = await run(sb, () => null);
    expect(FAIL_WARN_MAX).toBe(5);
    expect(r.rec).toMatchObject({ ok: 0, fail: 2, skip: 0, status: "success", errorMessage: "WARN_STEPS: 좌표 받기 실패 2곳(단지0·단지1)" });
    expect(r.exitCodes).toEqual([]);
    expect(r.warnings).toEqual(["::warning::geocode-missing 좌표 받기 실패 2곳(단지0·단지1) — 5곳 이하라 멈추지 않음(다음 회차가 다시 함)"]);
    expect(updates).toEqual([]);
  });

  it("경계: 5곳 = 경고 · exit 0 / 6곳 = 실패 · exit 1", async () => {
    const five = await run(fakeSb(apts(5)).sb, () => null);
    expect([five.rec?.status, five.exitCodes, five.warnings.length]).toEqual(["success", [], 1]);
    const six = await run(fakeSb(apts(6)).sb, () => null);
    expect([six.rec?.status, six.exitCodes, six.warnings.length]).toEqual(["failure", [1], 0]);
  });

  // 👤 재결정(2026-12-15 14:4x): 열쇠·권한 오류(401·403)는 곳 수와 무관하게 빨강, 연결 실패·429 소진만 5곳 이하 노랑.
  // 받기 실패 흉내 = 진짜 fetchKakaoKeywordDocs 처럼 onFail 에 오류를 넘기고 null(오류 글 꼴은 _kakao-poi.test 가 실측).
  /** @param {(q: string) => Error} errFor */
  const failWith = (errFor) => (/** @type {string} */ q, /** @type {any} */ opts) => { opts?.onFail?.(errFor(q)); return null; };
  const HTTP401 = () => new Error("HTTP 401");
  const CONN = () => new TypeError("fetch failed");
  const SPENT429 = () => new Error("fetchWithRetry: 3회 재시도 소진");

  it.each([
    ["401 한 곳", 1, HTTP401, "failure", [1]],
    ["403 한 곳", 1, () => new Error("HTTP 403"), "failure", [1]],
    ["연결 실패 두 곳", 2, CONN, "success", []],
    ["429 소진 두 곳", 2, SPENT429, "success", []],
  ])("열쇠·권한만 빨강 — %s → %s", async (_n, count, errFor, status, exits) => {
    const r = await run(fakeSb(apts(count)).sb, failWith(errFor));
    expect(r.rec).toMatchObject({ fail: count, status });
    expect(r.exitCodes).toEqual(exits);
    expect(r.warnings).toHaveLength(status === "success" ? 1 : 0);
    if (status === "failure") expect(r.rec).not.toHaveProperty("errorMessage");
  });

  it("401 한 곳 + 연결 실패 한 곳 → 빨강(한 곳이라도 열쇠·권한이면)", async () => {
    const r = await run(fakeSb(apts(2)).sb, failWith((q) => (q.includes("단지0") ? HTTP401() : CONN())));
    expect(r.rec).toMatchObject({ fail: 2, status: "failure" });
    expect(r.exitCodes).toEqual([1]);
    expect(r.warnings).toEqual([]);
  });

  it("열쇠·권한 판정은 「HTTP 401」「HTTP 403」 글자만 — 다른 4xx·연결 실패·소진은 아니다", () => {
    expect([isKeyFailure(new Error("HTTP 401")), isKeyFailure(new Error("HTTP 403"))]).toEqual([true, true]);
    expect([new Error("HTTP 400"), new Error("HTTP 4010"), CONN(), SPENT429(), null].map(isKeyFailure)).toEqual([false, false, false, false, false]);
  });

  it("중단(SIGTERM) + 실패 2곳 → partial · exit 1 · 경고 없음(중단은 옛 규칙 그대로 · 검사 적대 🟡3)", async () => {
    const fetchMock = vi.mocked(kakaoMock.fetchKakaoKeywordDocs);
    // 두 곳을 시도한 뒤 중단 신호가 온 꼴 — 셋째 단지는 시작하지 않는다
    vi.mocked(sharedMock.setupGracefulShutdown).mockImplementationOnce(() => () => fetchMock.mock.calls.length >= 2);
    const r = await run(fakeSb(apts(3)).sb, failWith(CONN));
    expect(r.calls).toBe(2);
    expect(r.rec).toMatchObject({ fail: 2, status: "partial" });
    expect(r.rec).not.toHaveProperty("errorMessage");
    expect(r.exitCodes).toEqual([1]);
    expect(r.warnings).toEqual([]);
  });

  it("경고 줄은 아침 브리핑의 「경고 단계 완주」 길(extractWarnRuns)로 읽힌다 — 단계는 하나", async () => {
    const { extractWarnRuns } = await import("../monitor-briefing.mjs");
    const r = await run(fakeSb([{ ...APT, name: "가,나" }, { ...APT, id: "b", name: "다" }]).sb, () => null);
    expect(extractWarnRuns([{ collector: "geocode", status: r.rec?.status, error_message: r.rec?.errorMessage }]))
      .toEqual([{ collector: "geocode", steps: ["좌표 받기 실패 2곳(가 나·다)"] }]);
  });

  it("★ 카카오가 정상으로 0건([])을 주면 미확정(skip) · status success · exit 없음", async () => {
    const { sb, updates } = fakeSb([APT]);
    const r = await run(sb, () => []);
    expect(r.rec).toMatchObject({ ok: 0, fail: 0, skip: 1, status: "success" });
    expect(r.rec).not.toHaveProperty("errorMessage"); // 실패 0곳 = 지금처럼(경고 없음)
    expect(r.exitCodes).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(updates).toEqual([]);
  });

  it("게이트를 통과하면 좌표를 쓴다 (양성 대조)", async () => {
    const { sb, updates } = fakeSb([APT]);
    const r = await run(sb, (q) => (q === "경기 용인시 처인구 힐스테이트 몬테로이" ? [OK_DOC] : []));
    expect(r.rec).toMatchObject({ ok: 1, fail: 0, status: "success" });
    expect(updates).toEqual([{ lat: 37.2, lng: 127.2 }]);
  });

  it("★ region/gu 고침 update 가 오류면 failed 로 세고 그 단지는 카카오를 안 부른다(1곳이라 경고)", async () => {
    const apt = { id: "a3", name: "서울 래미안", gu: "강남구", region: "서울,경기" }; // region 콤마 → 고침 발생
    const { sb, updates } = fakeSb([apt], { updateError: (obj) => ("region" in obj ? "permission denied" : null) });
    const r = await run(sb, () => []);
    expect(r.rec).toMatchObject({ ok: 0, fail: 1, skip: 0, status: "success", errorMessage: "WARN_STEPS: 좌표 받기 실패 1곳(서울 래미안)" });
    expect(r.exitCodes).toEqual([]);
    expect(r.calls).toBe(0);
    expect(updates).toEqual([]);
  });
});
