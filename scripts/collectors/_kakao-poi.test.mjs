// @ts-check
/**
 * `_kakao-poi.mjs` 게이트 가드 (세션541)
 *
 * 이 게이트가 헐거우면 **구청·다른 단지 좌표가 apartments 에 박힌다.** 그 뒤
 * `reverse-geocode.mjs` 가 지번·도로명까지 채워 가짜 주소로 세탁하므로, 나중에는 무엇이
 * 틀렸는지도 안 보인다(세션539~540: 314곳 발견 → 209곳 정정, 최대 131km).
 *
 * ⚠️ 여기 가드는 뮤테이션으로 red 를 확인했다(`guards-must-be-mutation-tested.md`).
 * 케이스를 더할 때도 "그 게이트를 되돌리면 red 인가"를 반드시 확인할 것 — 통과만 보면
 * 아무것도 안 지키는 껍데기가 남는다.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

// `sleep` 만 갈아끼운다(나머지 순수 함수는 원본 그대로) — "호출마다 쉬는가"를 시간이 아니라
// 호출 횟수로 재기 위해서. 시간으로 재면 윈도우에서 흔들린다.
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return { ...orig, sleep: vi.fn(async () => {}) };
});

import { sleep } from "./_shared.mjs";
import {
  cleanName,
  matchesRegion,
  pickKakaoCandidate,
  pickApartmentPoi,
  fetchKakaoKeywordDocs,
  geocodeApartmentByName,
  isPreciseGeocode,
  KAKAO_SUB_MIN_LEN,
  extractPhases,
  phaseConsistent,
  extractBlockTokens,
  blockConflict,
  stripRoundWords,
} from "./_kakao-poi.mjs";

/**
 * 카카오 keyword.json `documents` 한 건.
 * @param {string} name @param {string} addr @param {string} [cat]
 */
const doc = (name, addr, cat = "부동산 > 주거시설 > 아파트") => ({
  place_name: name,
  address_name: addr,
  category_name: cat,
  x: "127.0",
  y: "37.5",
});

// 유사도 실측(2026-09-05, `_shared.stringSimilarity`) — 케이스가 무엇을 시험하는지의 근거다.
//   "등촌역한울에이치밸리움" ↔ "등촌역한울에이치밸그으"      = 0.818  → 약함(부분문자열 아님)
//   "등촌역한울에이치밸리움" ↔ "등촌역한울에이치밸리움1차아파트" = 0.815 → 약하지만 부분문자열 = 강함
const sleepMock = /** @type {import("vitest").Mock} */ (/** @type {unknown} */ (sleep));

const WEAK = "등촌역한울에이치밸그으";
const STRONG_SUFFIX = "등촌역한울에이치밸리움1차아파트";
const NAME = "등촌역한울에이치밸리움";

describe("matchesRegion — 시도 + 시군구 토큰 일치", () => {
  it("시도 + 두 단어 시군구가 맞으면 통과", () => {
    expect(matchesRegion("경기 용인시 처인구 김량장동 286", "경기", "용인시 처인구")).toBe(true);
    expect(matchesRegion("경남 창원시 의창구 북면 감계리 227-1", "경남", "창원시 의창구")).toBe(true);
  });

  it("한 단어 시군구도 통과", () => {
    expect(matchesRegion("인천 연수구 송도동 22-12", "인천", "연수구")).toBe(true);
  });

  it("★ 부분문자열이 아니라 **정확 일치** — '동구' 가 '남동구' 에 걸리면 안 된다", () => {
    expect(matchesRegion("인천 남동구 논현동 1", "인천", "동구")).toBe(false);
  });

  it("gu 를 모르면 시도만 본다 (약칭으로 시작하면 정식명칭도 통과)", () => {
    expect(matchesRegion("강원특별자치도 원주시 단구동 1702", "강원", null)).toBe(true);
    expect(matchesRegion("세종특별자치시 한솔동 1", "세종", null)).toBe(true);
  });

  it("시도가 다르면 거부", () => {
    expect(matchesRegion("강원특별자치도 원주시 무실동 1", "경기", null)).toBe(false);
  });

  it("sido 를 모르면 판정 불가 → false", () => {
    expect(matchesRegion("경기 용인시 처인구 김량장동 286", null, "용인시 처인구")).toBe(false);
  });

  // 세션541 2차(null 안전성 리뷰): DB 의 gu 가 공백 문자열인 행이 전부 거부되고 있었다.
  // `" "` 는 "모른다"와 같은데, trim 없이 split 하면 토큰 하나로 쪼개져 무엇과도 안 맞는다.
  it("★ 공백만 든 gu 는 '모른다'와 같다 — 전부 거부하면 안 된다", () => {
    expect(matchesRegion("인천 연수구 송도동 22-12", "인천", "  ")).toBe(true);
    expect(matchesRegion("인천 연수구 송도동 22-12", "인천", "")).toBe(true);
    // 그래도 시도는 여전히 본다(게이트가 통째로 꺼지는 게 아님)
    expect(matchesRegion("인천 연수구 송도동 22-12", "경기", "  ")).toBe(false);
  });
});

// ── 통합 시도(전남광주통합특별시) — 첫 토큰이 두 지역 공용 (세션549) ──────────
//
// 아래 주소 문자열은 전부 **2026-09-20 라이브 카카오 실측값**이다(지어낸 예시 아님).
// 옛 `toks[0].startsWith(sido)` 는 이 이름에 대해 세 방향 다 틀렸다:
//   "…북구…" ↔ "광주" → false (광주 단지 **전부** 거부 — POI 가 있어도 null 이 나갔다)
//   "…서구…" ↔ "전남" → true  (서구는 광주인데 통과 — 반대 방향 오탐)
//   "…장성군…" ↔ "전남" → true (맞지만 **우연히** 접두가 "전남" 이라 맞은 것)
describe("matchesRegion — 통합 시도는 시군구로 가른다 (세션549)", () => {
  const GJ_BUKGU = "전남광주통합특별시 북구 월출동 813-6";
  const JN_JANGSEONG = "전남광주통합특별시 장성군 진원면 학림리 641-16";
  const GJ_SEOGU = "전남광주통합특별시 서구 마륵동 164-11";

  it("★ 광주 자치구 → 광주로 통과 (옛 startsWith 는 false 였다 — 광주 단지 전멸)", () => {
    expect(matchesRegion(GJ_BUKGU, "광주", "북구")).toBe(true);
    expect(matchesRegion(GJ_SEOGU, "광주", "서구")).toBe(true);
  });

  it("전남 군 → 전남으로 통과", () => {
    expect(matchesRegion(JN_JANGSEONG, "전남", "장성군")).toBe(true);
  });

  it("★ 광주 자치구를 전남이라 하면 거부 (옛 startsWith 는 true 였다 — 반대 방향 오탐)", () => {
    expect(matchesRegion(GJ_SEOGU, "전남", "서구")).toBe(false);
    expect(matchesRegion(GJ_BUKGU, "전남", "북구")).toBe(false);
  });

  it("전남 군을 광주라 하면 거부", () => {
    expect(matchesRegion(JN_JANGSEONG, "광주", "장성군")).toBe(false);
  });

  it("★ 둘째 토큰이 시군구가 아니면(지구·블록 표기) 양쪽 다 거부 — 모호하면 포기", () => {
    // 추측해서 한쪽에 붙이면 그 좌표가 apartments 에 박히고 reverse-geocode 가 세탁한다.
    const UNKNOWN = "전남광주통합특별시 첨단3지구 어딘가 1-2";
    expect(matchesRegion(UNKNOWN, "광주", null)).toBe(false);
    expect(matchesRegion(UNKNOWN, "전남", null)).toBe(false);
    expect(matchesRegion(UNKNOWN, "광주", "첨단3지구")).toBe(false);
    expect(matchesRegion(UNKNOWN, "전남", "첨단3지구")).toBe(false);
  });

  it("★ gu 를 몰라도 주소 자신의 둘째 토큰으로 가른다", () => {
    // 호출자의 gu 가 아니라 주소의 둘째 토큰을 보므로 gu=null 에서도 판정된다.
    expect(matchesRegion(GJ_BUKGU, "광주", null)).toBe(true);
    expect(matchesRegion(GJ_BUKGU, "전남", null)).toBe(false);
    expect(matchesRegion(JN_JANGSEONG, "전남", null)).toBe(true);
    expect(matchesRegion(JN_JANGSEONG, "광주", null)).toBe(false);
  });

  it("통합 이름 뒤에 토큰이 없으면 거부 (시도 단위 합계행은 못 가른다)", () => {
    expect(matchesRegion("전남광주통합특별시", "광주", null)).toBe(false);
    expect(matchesRegion("전남광주통합특별시", "전남", null)).toBe(false);
  });

  it("시군구 게이트는 통합 시도에서도 그대로 — 지역이 맞아도 gu 가 다르면 거부", () => {
    expect(matchesRegion(GJ_BUKGU, "광주", "서구")).toBe(false);
    // "동구" ⊂ "남동구" 식 부분문자열 금지도 유지
    expect(matchesRegion("전남광주통합특별시 광산구 신창동 1", "광주", "산구")).toBe(false);
  });

  it("평범한 시도는 옛 동작 그대로 — 통합 판정이 끼어들지 않는다", () => {
    // 이 케이스들이 red 면 통합 분기가 평범한 주소까지 먹은 것이다.
    expect(matchesRegion("경남 창원시 의창구 북면 감계리 227-1", "경남", "창원시 의창구")).toBe(true);
    expect(matchesRegion("강원특별자치도 원주시 단구동 1702", "강원", null)).toBe(true);
    expect(matchesRegion("세종특별자치시 한솔동 1", "세종", null)).toBe(true);
    expect(matchesRegion("인천 남동구 논현동 1", "인천", "동구")).toBe(false);
    // 옛 전남 표기(개편 전 주소가 남아 있어도 계속 통과해야 한다)
    expect(matchesRegion("전남 순천시 조례동 1", "전남", "순천시")).toBe(true);
    expect(matchesRegion("광주 북구 월출동 813-6", "광주", "북구")).toBe(true);
  });
});

describe("pickKakaoCandidate — gu 인자 확장", () => {
  it("gu 를 주면 시군구까지 일치해야 통과", () => {
    const docs = [doc(NAME, "인천 남동구 논현동 1")];
    expect(pickKakaoCandidate(NAME, docs, "인천", "동구")).toBe(null);
    expect(pickKakaoCandidate(NAME, docs, "인천", "남동구")).not.toBe(null);
  });

  it("gu 생략 시 옛 동작과 같다 (시도만 검사)", () => {
    const docs = [doc(NAME, "인천 남동구 논현동 1")];
    expect(pickKakaoCandidate(NAME, docs, "인천")).not.toBe(null);
    expect(pickKakaoCandidate(NAME, docs, "경기")).toBe(null);
  });

  it("★ 카테고리 게이트 — 모델하우스·중개업소는 제외", () => {
    expect(
      pickKakaoCandidate(NAME, [doc(NAME, "서울 강서구 등촌동 1", "부동산 > 아파트 > 모델하우스")], "서울"),
    ).toBe(null);
    expect(
      pickKakaoCandidate(NAME, [doc(NAME, "서울 강서구 등촌동 1", "부동산 > 중개업소")], "서울"),
    ).toBe(null);
    // 카테고리는 멀쩡한데 이름에만 들어가도 제외
    expect(
      pickKakaoCandidate(NAME, [doc(`${NAME} 견본주택`, "서울 강서구 등촌동 1")], "서울"),
    ).toBe(null);
  });

  // 세션541 2차(계약·null 리뷰): 좌표 유한수 검사를 **선별기 안**으로 옮겼다. 정정 도구는
  // 이 선별기를 직접 쓰고 `Number(doc.y)` 를 그대로 UPDATE 에 싣는다 — NaN 이 JSON null 로
  // 저장되면 **멀쩡한 좌표가 지워진다**. 검사가 pickApartmentPoi 에만 있으면 그 통로가 뚫린다.
  it("★ 좌표가 유한수가 아닌 문서는 후보에서 뺀다 (정정 도구가 NaN 을 UPDATE 하는 통로)", () => {
    const bad = { ...doc(NAME, "서울 강서구 등촌동 1"), x: "", y: "" };
    expect(pickKakaoCandidate(NAME, [bad], "서울")).toBe(null);
  });

  it("★ 좌표 없는 문서를 건너뛰고 그 다음 후보를 고른다", () => {
    const bad = { ...doc(NAME, "서울 강서구 등촌동 1"), x: null, y: null };
    const good = doc(NAME, "서울 강서구 등촌동 2");
    const got = pickKakaoCandidate(NAME, [bad, good], "서울");
    expect(got?.doc).toBe(good);
  });
});

describe("pickApartmentPoi — 자동 지오코딩 채택 규칙", () => {
  it("★ 구청이 1위여도 카테고리 게이트가 걸러내고 2위 진짜 단지를 채택한다", () => {
    const docs = [
      { ...doc("강서구청", "서울 강서구 화곡동 980", "공공기관 > 행정기관 > 구청"), x: "126.8", y: "37.55" },
      doc(NAME, "서울 강서구 등촌동 1"),
    ];
    const got = pickApartmentPoi(NAME, docs, { sido: "서울", gu: "강서구" });
    expect(got?.placeName).toBe(NAME);
    expect(got?.lat).toBe(37.5);
    expect(got?.lng).toBe(127.0);
  });

  it("★ 구청밖에 없으면 채택 안 함 (좌표를 모르는 게 낫다)", () => {
    const docs = [doc("강서구청", "서울 강서구 화곡동 980", "공공기관 > 행정기관 > 구청")];
    expect(pickApartmentPoi(NAME, docs, { sido: "서울", gu: "강서구" })).toBe(null);
  });

  it("★ 이름이 다르면 채택 안 함 (블록식 주소 → 남의 단지 사고 자리)", () => {
    const docs = [doc("DMC자이더리버아파트", "경기 고양시 덕양구 덕은동 1")];
    expect(
      pickApartmentPoi("덕은도시개발구역 A4블록", docs, { sido: "경기", gu: "고양시 덕양구" }),
    ).toBe(null);
  });

  it("★ 약함(0.7~0.85)은 gu 를 모르면 채택 안 함", () => {
    const docs = [doc(WEAK, "서울 강서구 등촌동 2")];
    expect(pickApartmentPoi(NAME, docs, { sido: "서울", gu: null })).toBe(null);
  });

  it("★ 같은 약함이라도 gu 게이트를 실제로 거쳤으면 채택", () => {
    const docs = [doc(WEAK, "서울 강서구 등촌동 2")];
    expect(pickApartmentPoi(NAME, docs, { sido: "서울", gu: "강서구" })?.placeName).toBe(WEAK);
  });

  it("★ 세종은 시도 = 시라 gu 없이도 약함 채택", () => {
    const docs = [doc(WEAK, "세종특별자치시 한솔동 1")];
    expect(pickApartmentPoi(NAME, docs, { sido: "세종", gu: null })?.placeName).toBe(WEAK);
  });

  it("강함(부분문자열 승격)은 gu 없이도 채택", () => {
    const docs = [doc(STRONG_SUFFIX, "서울 강서구 등촌동 1")];
    const got = pickApartmentPoi(NAME, docs, { sido: "서울", gu: null });
    expect(got?.placeName).toBe(STRONG_SUFFIX);
    expect(got?.strong).toBe(true);
    expect(got?.sim).toBeLessThan(0.85); // 0.85 문턱은 못 넘는데도 강함이다
  });

  it("★ 시도를 모르면 채택 안 함 (지역 게이트가 통째로 꺼지는 자리)", () => {
    // ⚠️ 이름을 **똑같이** 둬야 이 조항만 시험한다 — 이름이 다르면 유사도 하한이 먼저 잡아
    //    시도 검사를 지워도 초록이 된다(껍데기 가드).
    const docs = [doc(NAME, "강원특별자치도 원주시 무실동 1")];
    expect(pickApartmentPoi(NAME, docs, { sido: null, gu: null })).toBe(null);
  });

  it("★ 시도가 다르면 채택 안 함 (330km 오탐이 났던 자리)", () => {
    const docs = [doc(NAME, "강원특별자치도 원주시 무실동 1")];
    expect(pickApartmentPoi(NAME, docs, { sido: "경기", gu: null })).toBe(null);
  });

  it("좌표가 숫자가 아니면 채택 안 함 (NaN 이 DB 로 들어가는 것보다 null 이 낫다)", () => {
    const docs = [{ ...doc(NAME, "서울 강서구 등촌동 1"), x: "", y: "" }];
    expect(pickApartmentPoi(NAME, docs, { sido: "서울", gu: "강서구" })).toBe(null);
  });

  it("회차 수식어가 붙은 원본 이름도 안에서 정리해 비교한다", () => {
    const docs = [doc("검단신도시 파라곤 3차", "인천 서구 원당동 1")];
    const got = pickApartmentPoi("검단신도시 파라곤 무순위 3차", docs, { sido: "인천", gu: "서구" });
    expect(got?.placeName).toBe("검단신도시 파라곤 3차");
  });
});

describe("geocodeApartmentByName — 질의 순서와 tier", () => {
  /** @param {Record<string, any[]>} table 질의 → documents */
  function stub(table) {
    /** @type {string[]} */
    const queries = [];
    return {
      queries,
      fetchDocs: async (/** @type {string} */ q) => {
        queries.push(q);
        return table[q] ?? [];
      },
    };
  }

  it("★ 1차 질의는 `시도 시군구 단지명` — 채택되면 2·3차는 아예 안 부른다", async () => {
    const q1 = "경기 용인시 처인구 힐스테이트 몬테로이";
    const s = stub({ [q1]: [doc("힐스테이트 몬테로이", "경기 용인시 처인구 전대리 1")] });
    const got = await geocodeApartmentByName(
      { name: "힐스테이트 몬테로이", sido: "경기", gu: "용인시 처인구" },
      { fetchDocs: s.fetchDocs, sleepMs: 0 },
    );
    expect(got?.tier).toBe("region-name");
    expect(got?.placeName).toBe("힐스테이트 몬테로이");
    expect(s.queries).toEqual([q1]);
  });

  it("★ 1·2차 실패 → 블록 뗀 이름으로 3차, tier 는 short-name", async () => {
    const s = stub({ "힐스테이트 오룡": [doc("힐스테이트 오룡 아파트", "전남 무안군 삼향읍 남악리 1")] });
    const got = await geocodeApartmentByName(
      { name: "힐스테이트 오룡 42블록", sido: "전남", gu: "무안군" },
      { fetchDocs: s.fetchDocs, sleepMs: 0 },
    );
    expect(got?.tier).toBe("short-name");
    expect(s.queries).toEqual([
      "전남 무안군 힐스테이트 오룡 42블록",
      "힐스테이트 오룡 42블록",
      "힐스테이트 오룡",
    ]);
  });

  it("이름에 블록 표기가 없으면 3차는 아예 없다 (질의 2개)", async () => {
    const s = stub({});
    const got = await geocodeApartmentByName(
      { name: "힐스테이트 몬테로이", sido: "경기", gu: "용인시 처인구" },
      { fetchDocs: s.fetchDocs, sleepMs: 0 },
    );
    expect(got).toBe(null);
    expect(s.queries.length).toBe(2);
  });

  it("전부 게이트에 걸리면 null", async () => {
    const s = stub({
      "경기 용인시 처인구 힐스테이트 몬테로이": [
        doc("처인구청", "경기 용인시 처인구 김량장동 286", "공공기관 > 행정기관 > 구청"),
      ],
    });
    const got = await geocodeApartmentByName(
      { name: "힐스테이트 몬테로이", sido: "경기", gu: "용인시 처인구" },
      { fetchDocs: s.fetchDocs, sleepMs: 0 },
    );
    expect(got).toBe(null);
  });

  it("이름이 비면 질의 0", async () => {
    const s = stub({});
    expect(
      await geocodeApartmentByName({ name: "", sido: "경기", gu: "수원시" }, { fetchDocs: s.fetchDocs, sleepMs: 0 }),
    ).toBe(null);
    expect(s.queries.length).toBe(0);
  });

  // 세션541 2차(효율 리뷰): sido 를 모르면 `pickCleanPoi` 가 어차피 전부 거부하는데, 옛 코드는
  // 카카오를 2~3회 두드린 뒤 버렸다. geocode-missing 의 region null 행은 **매일** 다시 온다.
  it("★ sido 를 모르면 카카오를 아예 안 부른다 (호출 0)", async () => {
    const s = stub({ "힐스테이트 몬테로이": [doc("힐스테이트 몬테로이", "경기 용인시 처인구 전대리 1")] });
    expect(
      await geocodeApartmentByName({ name: "힐스테이트 몬테로이", sido: null, gu: null }, { fetchDocs: s.fetchDocs, sleepMs: 0 }),
    ).toBe(null);
    expect(s.queries.length).toBe(0);
  });

  // 옛 수집기는 키워드 호출 **하나마다** 100ms 잤다. `i > 0` 조건이 남아 있으면 첫 호출 뒤에는
  // 안 쉬어 페이스가 어긋난다(429 를 부르는 자리) — 호출 수만큼 자는지 센다.
  it("★ 카카오 호출마다 쉰다 — 첫 호출 뒤에도 (호출 수 = sleep 수)", async () => {
    sleepMock.mockClear();
    const s = stub({});
    await geocodeApartmentByName(
      { name: "힐스테이트 몬테로이", sido: "경기", gu: "용인시 처인구" },
      { fetchDocs: s.fetchDocs, sleepMs: 100 },
    );
    expect(s.queries.length).toBe(2);
    expect(sleepMock).toHaveBeenCalledTimes(2);
    expect(sleepMock).toHaveBeenCalledWith(100);
  });

  // 세션548: 받기 실패(null)는 "못 찾음(null 반환)"이 아니라 예외 — 호출자가 실패로 센다.
  it("★ fetchDocs 가 null(받기 실패)이면 던지고 남은 질의는 안 부른다", async () => {
    /** @type {string[]} */
    const queries = [];
    const fetchDocs = async (/** @type {string} */ q) => { queries.push(q); return null; };
    await expect(geocodeApartmentByName(
      { name: "힐스테이트 오룡 42블록", sido: "전남", gu: "무안군" },
      { fetchDocs, sleepMs: 0 },
    )).rejects.toThrow(/받기 실패/);
    expect(queries).toEqual(["전남 무안군 힐스테이트 오룡 42블록"]);
  });

  it("★ 2차에서 실패해도 던진다 (1차 0건 뒤 장애)", async () => {
    let n = 0;
    const fetchDocs = async () => (n++ === 0 ? [] : null);
    await expect(geocodeApartmentByName(
      { name: "힐스테이트 몬테로이", sido: "경기", gu: "용인시 처인구" },
      { fetchDocs, sleepMs: 0 },
    )).rejects.toThrow(/받기 실패/);
  });
});

describe("fetchKakaoKeywordDocs", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("★ size=15 로 부른다 (1위만 받으면 대표 장소가 그대로 채택된다)", async () => {
    /** @type {string[]} */
    const urls = [];
    vi.stubGlobal("fetch", async (/** @type {string} */ url) => {
      urls.push(url);
      return { ok: true, json: async () => ({ documents: [doc(NAME, "서울 강서구 등촌동 1")] }) };
    });
    const got = await fetchKakaoKeywordDocs("등촌역 한울", "k");
    expect(got?.length).toBe(1);
    expect(urls[0]).toContain("size=15");
    expect(urls[0]).toContain("keyword.json");
  });

  // 아래 두 케이스는 `retries: 1` — 기본 3 이면 `fetchWithRetry` 의 지수 백오프(1s·4s) 때문에
  // 테스트가 5초 넘게 잔다. 재시도 정책 자체는 `_shared.test.mjs` 가 지킨다.
  // 세션548: 실패 = null, 정상 0건 = []. 옛 코드는 실패도 [] 라 카카오 장애가 "미확정"으로 보였다.
  it("★ HTTP 비정상(429·403 등 재시도 소진)이면 null — 0건([])이 아니다", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 403, json: async () => ({ documents: [doc(NAME, "서울 강서구 등촌동 1")] }) }));
    expect(await fetchKakaoKeywordDocs("아무거나", "k", { retries: 1 })).toBeNull();
  });

  it("★ onFail 이 실패 오류를 그대로 받는다 — 401·403 은 「HTTP 401」 꼴, 연결 실패는 그 오류(반환은 여전히 null · 그집얼마 세션556)", async () => {
    /** @type {string[]} */
    const got = [];
    const onFail = (/** @type {unknown} */ e) => { got.push(e instanceof Error ? e.message : String(e)); };
    for (const status of [401, 403]) {
      vi.stubGlobal("fetch", async () => ({ ok: false, status, headers: new Headers(), json: async () => ({}) }));
      expect(await fetchKakaoKeywordDocs("q", "k", { retries: 1, onFail })).toBeNull();
    }
    vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
    expect(await fetchKakaoKeywordDocs("q", "k", { retries: 1, onFail })).toBeNull();
    // 429 소진 — Retry-After 1초(실제로 1초 쉰다 · retries 1 이라 한 번)
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 429, headers: new Headers({ "Retry-After": "1" }), json: async () => ({}) }));
    expect(await fetchKakaoKeywordDocs("q", "k", { retries: 1, onFail })).toBeNull();
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ documents: [] }) }));
    expect(await fetchKakaoKeywordDocs("q", "k", { onFail })).toEqual([]); // 정상 0건엔 안 부른다
    expect(got).toEqual(["HTTP 401", "HTTP 403", "fetch failed", "fetchWithRetry: 1회 재시도 소진"]);
  });

  it("★ (반대 방향) onFail 없이 부르는 기존 꼴은 그대로 — 401 이어도 던지지 않고 null · 로그 한 줄", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 401, headers: new Headers(), json: async () => ({}) }));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await fetchKakaoKeywordDocs("q", "k", { retries: 1 })).toBeNull();
      const lines = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("키워드 검색 실패"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("HTTP 401");
    } finally {
      spy.mockRestore();
    }
  });

  it("★ 예외(타임아웃 등)도 null", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("timeout"); });
    expect(await fetchKakaoKeywordDocs("아무거나", "k", { retries: 1 })).toBeNull();
  });

  it("★ 카카오가 정상으로 답한 0건(documents: [])은 [] — 실패와 갈린다", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ documents: [], meta: { total_count: 0 } }) }));
    expect(await fetchKakaoKeywordDocs("아무거나", "k")).toEqual([]);
  });

  it("★ 실패는 로그를 남긴다 — 조용한 [] 는 API 장애와 '게이트가 다 거른 0건'을 구분 못 한다", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("timeout"); });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await fetchKakaoKeywordDocs("등촌역 한울", "k", { retries: 1 });
      const lines = spy.mock.calls.map((c) => String(c[0]));
      expect(lines.some((l) => l.includes("키워드 검색 실패") && l.includes("등촌역 한울") && l.includes("timeout"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("★ documents 배열이 없는 200 응답(모양 이상)도 null", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ errorType: "X", message: "x" }) }));
    expect(await fetchKakaoKeywordDocs("아무거나", "k")).toBeNull();
  });

  // 카카오 size 허용 범위는 1~15. 밖으로 나가면 400 이 오고 그게 `[]` 로 뭉개져
  // "게이트가 다 거른 0건"과 구분되지 않는다 — 보내기 전에 잘라 넣는다.
  it("★ size 는 1~15 로 클램프한다 (범위 밖은 카카오가 400 을 준다)", async () => {
    /** @type {string[]} */
    const urls = [];
    vi.stubGlobal("fetch", async (/** @type {string} */ url) => {
      urls.push(url);
      return { ok: true, json: async () => ({ documents: [] }) };
    });
    await fetchKakaoKeywordDocs("q", "k", { size: 100 });
    await fetchKakaoKeywordDocs("q", "k", { size: 0 });
    await fetchKakaoKeywordDocs("q", "k", { size: -3 });
    await fetchKakaoKeywordDocs("q", "k", { size: 5 });
    expect(urls.map((u) => u.split("size=")[1])).toEqual(["15", "15", "1", "5"]);
  });
});

// ── isPreciseGeocode (정정 도구에서 이동 — 세션541 2차) ─────────
/**
 * 청약홈 seed 의 주소검색도 이 게이트를 쓴다. 도구 쪽 전수 가드는
 * `fix-placeholder-addresses.test.mjs` 에 그대로 있고, 여기선 **모듈에 살아 있고 핵심 판정이
 * 같은지**만 잠근다(REGION 거부 · REGION_ADDR 통과).
 */
describe("isPreciseGeocode — 공유 모듈로 이동", () => {
  it("★ REGION(동 중심점)은 거부 — '그 동 어딘가'는 그 단지가 아니다", () => {
    expect(
      isPreciseGeocode(
        { address_type: "REGION", address_name: "인천 미추홀구 학익동", road_address: null },
        "인천광역시 미추홀구 학익2동 123",
      ),
    ).toBe(false);
  });

  it("REGION_ADDR(지번)은 통과", () => {
    expect(
      isPreciseGeocode(
        { address_type: "REGION_ADDR", address_name: "인천 미추홀구 학익동 123", road_address: null },
        "인천광역시 미추홀구 학익동 123",
      ),
    ).toBe(true);
  });
});

// ── 세션542 v2.1 — 공용 게이트 구멍 3개 ─────────
// 세션541 dry-run 에서 파주 디에트르 센트럴(A36BL) 3곳이 5.3km 떨어진 자리(신촌동 1)로
// 잡혔다. 원인 셋이 코드 자리까지 확정돼 아래 세 describe 로 각각 잠근다.
// 실측 유사도(2026-09-05, `_shared.stringSimilarity`):
//   "파주 운정신도시 디에트르 센트럴" ↔ "산내마을5단지파주운정신도시디에트르센트럴아파트(A36BL)" = 0.622 (부분문자열)
//   "힐스테이트" ↔ 용인포레 0.588 / 더운정 0.625 / 현대 0.667 (전부 부분문자열 — 경기 안에서만 3건)
//   "래미안원베일리"(7자) ↔ "래미안원베일리주거복합단지제일아파트" = 0.560
//   "래미안원베일리1"(8자) ↔ "래미안원베일리1주거복합단지제일아파트" = 0.593

describe("isPreciseGeocode — 읍면동 토큰 없는 질의", () => {
  it("★ 지구 이름은 지번이 아니다 — 타입이 맞아도 거부 (세션541 5.3km 사고)", () => {
    expect(
      isPreciseGeocode(
        { address_type: "REGION_ADDR", address_name: "경기 파주시 신촌동 1", road_address: null },
        "경기도 파주시 파주운정1",
      ),
    ).toBe(false);
  });

  it("도로명 질의는 그 도로가 결과에 있으면 통과 (로스터 501건 중 371건이 이 꼴)", () => {
    expect(
      isPreciseGeocode(
        {
          address_type: "ROAD_ADDR",
          address_name: "경기 파주시 다율로 10",
          road_address: { address_name: "경기 파주시 다율로 10" },
        },
        "경기도 파주시 다율로 10",
      ),
    ).toBe(true);
  });

  it("붙여 쓴 도로명(오리로1165)도 토큰으로 잡는다", () => {
    expect(
      isPreciseGeocode(
        {
          address_type: "ROAD_ADDR",
          address_name: "서울 구로구 오류동 1",
          road_address: { address_name: "서울 구로구 오리로 1165" },
        },
        "서울특별시 구로구 오리로1165",
      ),
    ).toBe(true);
  });

  it("★ 도로명 질의인데 결과에 그 도로가 없으면 거부", () => {
    expect(
      isPreciseGeocode(
        { address_type: "REGION_ADDR", address_name: "경기 파주시 신촌동 1", road_address: null },
        "경기도 파주시 다율로 10",
      ),
    ).toBe(false);
  });

  it("★ 블록식 주소는 타입이 맞아도 거부 (지번도 도로명도 아니다 — 로스터 130건)", () => {
    expect(
      isPreciseGeocode(
        { address_type: "REGION_ADDR", address_name: "경기 김포시 풍무동 1", road_address: null },
        "김포 풍무역세권 B4블록",
      ),
    ).toBe(false);
  });

  it("회귀 — 동 토큰이 있는 질의는 옛 판정 그대로 (학익2동·칠성동2가)", () => {
    expect(
      isPreciseGeocode(
        { address_type: "REGION_ADDR", address_name: "인천 미추홀구 학익동 123", road_address: null },
        "인천광역시 미추홀구 학익2동 123",
      ),
    ).toBe(true);
    expect(
      isPreciseGeocode(
        { address_type: "REGION_ADDR", address_name: "대구 북구 칠성동2가 742", road_address: null },
        "대구광역시 북구 칠성동2가 742",
      ),
    ).toBe(true);
    expect(
      isPreciseGeocode(
        { address_type: "REGION_ADDR", address_name: "인천 미추홀구 주안동 1", road_address: null },
        "인천광역시 미추홀구 학익동 123",
      ),
    ).toBe(false);
  });
});

describe("pickKakaoCandidate — 부분문자열 구제(하한 앞)", () => {
  const PAJU_Q = "파주 운정신도시 디에트르 센트럴";
  const PAJU_POI = doc("산내마을5단지파주운정신도시디에트르센트럴아파트(A36BL)", "경기 파주시 목동동 916");
  /** 실측 2위 — 카테고리 게이트에 걸려 subCount 에 안 들어간다. */
  const PAJU_NOISE = doc("루나짱", "경기 파주시 목동동 916", "가정,생활 > 여가 > 취미용품점");
  /** 경기 시도 게이트 안에서만도 "힐스테이트" 가 부분문자열로 걸리는 3단지(실측). */
  const HILLSTATE = [
    doc("힐스테이트용인포레아파트", "경기 용인시 처인구 삼가동 447-15"),
    doc("힐스테이트더운정아파트", "경기 파주시 와동동 1471-2"),
    doc("현대힐스테이트아파트", "경기 수원시 영통구 매탄동 176"),
  ];

  it("★ 파주 실측 — sim 0.62 인 진짜 일치를 하한 앞에서 구제한다", () => {
    const got = pickKakaoCandidate(PAJU_Q, [PAJU_POI, PAJU_NOISE], "경기");
    expect(got).not.toBe(null);
    expect(got?.doc?.place_name).toBe("산내마을5단지파주운정신도시디에트르센트럴아파트(A36BL)");
    expect(got?.strong).toBe(true);
    // 하한(0.7) 밑이라는 것 자체가 "구제 경로를 탔다"는 증거다.
    expect(got?.sim ?? 1).toBeLessThan(0.7);
    expect(got?.sim ?? 0).toBeCloseTo(0.622, 2);
  });

  it("★ 브랜드만 질의(5자)는 구제하지 않는다 — 한 지역에 3단지가 걸린다", () => {
    expect(pickKakaoCandidate("힐스테이트", HILLSTATE, "경기")).toBe(null);
  });

  it("★ 유일하지 않으면 구제 없음 — 8자 이상이어도 두 단지에 걸리면 null", () => {
    const two = [
      doc("센트럴파크푸르지오써밋더클래스1단지아파트", "경기 수원시 영통구 매탄동 1"),
      doc("센트럴파크푸르지오써밋더클래스2단지아파트", "경기 수원시 영통구 매탄동 2"),
    ];
    expect(pickKakaoCandidate("센트럴파크푸르지오", two, "경기")).toBe(null);
    // 같은 질의라도 하나뿐이면 구제된다 — 막는 것은 "유일하지 않음"이지 이 질의가 아니다.
    const one = pickKakaoCandidate("센트럴파크푸르지오", [two[0]], "경기");
    expect(one?.strong).toBe(true);
    expect(one?.sim ?? 1).toBeLessThan(0.7);
  });

  it("★ 최소 길이 경계 — 7자는 구제 없음, 같은 조건 8자는 채택", () => {
    expect(KAKAO_SUB_MIN_LEN).toBe(8);
    const seven = [doc("래미안원베일리주거복합단지제일아파트", "서울 서초구 반포동 2")];
    expect(pickKakaoCandidate("래미안원베일리", seven, "서울")).toBe(null);

    const eight = [doc("래미안원베일리1주거복합단지제일아파트", "서울 서초구 반포동 2")];
    const got = pickKakaoCandidate("래미안원베일리1", eight, "서울");
    expect(got?.doc?.place_name).toBe("래미안원베일리1주거복합단지제일아파트");
    expect(got?.strong).toBe(true);
    expect(got?.sim ?? 1).toBeLessThan(0.7);
  });

  it("회귀 — sim ≥ 0.7 인 부분문자열 후보는 subCount 와 무관하게 강함", () => {
    // 같은 질의를 품은 doc 을 둘 넣어 subCount = 2 를 만든다. 구제 조건이 죽어도
    // 이 후보는 하한 위라 옛 경로 그대로 채택·강함이어야 한다.
    const docs = [doc(STRONG_SUFFIX, "서울 강서구 등촌동 1"), doc(`${NAME}2차아파트`, "서울 강서구 등촌동 2")];
    const got = pickKakaoCandidate(NAME, docs, "서울");
    expect(got?.strong).toBe(true);
    expect(got?.sim ?? 0).toBeGreaterThanOrEqual(0.7);
    expect(got?.sim ?? 1).toBeLessThan(0.85); // 0.85 문턱은 못 넘는데도 강함(부분문자열 승격)
  });

  it("회귀 — 구제 후보가 sim 높은 후보를 밀어내지 않는다 (best 규칙 불변)", () => {
    // 경쟁자는 부분문자열이 **아니어야** 한다 — 그래야 subCount 가 1로 남아 파주 후보가
    // 실제로 구제되고, 그 상태에서 둘 다 강함일 때 sim 높은 쪽이 이기는지를 시험한다.
    const rival = doc("파주운정신도시디에트르센트라", "경기 파주시 목동동 917"); // sim 0.929
    const got = pickKakaoCandidate(PAJU_Q, [PAJU_POI, rival], "경기");
    expect(got?.doc?.place_name).toBe("파주운정신도시디에트르센트라");
    expect(got?.sim ?? 0).toBeGreaterThan(0.85);
  });
});

describe("cleanName — 회차 글자 뒤 N차", () => {
  it("★ 회차 글자 바로 뒤의 N차는 공고 회차라 뗀다 (남으면 카카오 0건 — DB 260곳)", () => {
    expect(cleanName("파주운정신도시 디에트르 센트럴(A36BL) 무순위 3차")).toBe("파주운정신도시 디에트르 센트럴");
    expect(cleanName("평택지제역자이 무순위(사후) 1차")).toBe("평택지제역자이");
    expect(cleanName("검단신도시 파라곤 무순위 3차")).toBe("검단신도시 파라곤");
  });

  it("괄호 제거가 만든 이중 공백도 흡수한다", () => {
    expect(cleanName("파주 운정신도시 디에트르 센트럴(A36BL) 무순위(임의공급) 2차")).toBe(
      "파주 운정신도시 디에트르 센트럴",
    );
  });

  it("★ 단지 자체의 차수는 남는다 — 회차 글자 **앞**에 있으므로", () => {
    expect(cleanName("힐스테이트 2차 무순위")).toBe("힐스테이트 2차");
    expect(cleanName("동탄신도시 금강펜테리움 6차 센트럴파크(A59블럭) 무순위(1차)")).toBe(
      "동탄신도시 금강펜테리움 6차 센트럴파크",
    );
  });
});

// ── extractPhases / phaseConsistent (세션543: 정정 도구에서 이 공용 게이트로 옮겨왔다) ──
// 도구(`fix-placeholder-addresses.test.mjs`)가 재수출 경유로 이미 지키고 있지만, **원 위치에서도**
// 기본 계약을 못 박는다 — 도구 쪽 가드만 있으면 이 파일을 직접 고칠 때 아무도 안 잡는다.
describe("extractPhases / phaseConsistent — 차수·블록 게이트 (공용 게이트 이전분)", () => {
  it("차수·블록 숫자만 뽑는다 (없으면 빈 집합)", () => {
    expect([...extractPhases("힐스테이트 오룡 2단지")]).toEqual(["2"]);
    expect([...extractPhases("더샵 검단레이크파크(AB23BL)")]).toEqual(["23"]);
    expect([...extractPhases("검단 파라곤")]).toEqual([]);
  });

  it("교집합이 있으면 ok, 둘 다 있는데 안 겹치면 conflict", () => {
    expect(phaseConsistent("오룡 42블록", "오룡42BL")).toBe("ok");
    expect(phaseConsistent("더샵 검단레이크파크(AB23BL)", "더샵 검단레이크파크(AB22BL)")).toBe("conflict");
  });

  it("한쪽에만 차수가 있으면 one-sided, 둘 다 없으면 ok", () => {
    expect(phaseConsistent("힐스테이트 오룡 2단지", "힐스테이트오룡")).toBe("one-sided");
    expect(phaseConsistent("검단 파라곤", "검단파라곤")).toBe("ok");
  });
});

// ── extractBlockTokens / blockConflict (세션543 H1) ──────────────────────────
// `PHASE_RE` 는 **숫자만** 캡처한다. 그래서 `(AB23BL)`↔`(AA23BL)` 처럼 **글자만 다른** 별개
// 단지가 게이트에 안 보였다(리뷰 실증: sim 1.000 으로 통과). 여기서 글자+숫자를 한 토큰으로 묶어
// 그 구멍을 막는다. 청약홈 괄호 블록 표기 ah-* 52건 중 42건이 글자접두라 실전 빈도가 높다.
describe("extractBlockTokens / blockConflict — 글자 접두 블록 토큰 (세션543 H1)", () => {
  it("글자+숫자를 한 토큰으로 묶는다 (하이픈·BL/블록/블럭 표기 차이 흡수)", () => {
    expect([...extractBlockTokens("더샵 검단레이크파크(AB23BL)")]).toEqual(["AB23"]);
    expect([...extractBlockTokens("오산세교 A-13블록 호반써밋")]).toEqual(["A13"]);
    expect([...extractBlockTokens("A13BL")]).toEqual(["A13"]);   // 위와 같은 토큰
    expect([...extractBlockTokens("엘리프 한신더휴(C3블록)")]).toEqual(["C3"]);
    expect([...extractBlockTokens("a-03블럭")]).toEqual(["A3"]);  // 대문자화 + 선행 0 제거
  });

  it("글자 접두가 없으면(1BL) 토큰이 아니다 — 그 자리는 phaseConsistent 가 본다", () => {
    expect([...extractBlockTokens("엘리프 성성호수공원 1BL")]).toEqual([]);
    expect([...extractBlockTokens("검단 파라곤")]).toEqual([]);
    expect([...extractBlockTokens(null)]).toEqual([]);
  });

  it("g 플래그 정규식이지만 연속 호출에도 같은 결과 (lastIndex 누수 회귀)", () => {
    const once = [...extractBlockTokens("더샵 검단레이크파크(AB23BL)")];
    expect([...extractBlockTokens("더샵 검단레이크파크(AB23BL)")]).toEqual(once);
    expect(blockConflict("X(AB23BL)", "X(AA23BL)")).toBe(true);
    expect(blockConflict("X(AB23BL)", "X(AA23BL)")).toBe(true);
  });

  it("둘 다 토큰이 있는데 겹치지 않을 때만 충돌", () => {
    expect(blockConflict("더샵 검단레이크파크(AB23BL)", "더샵 검단레이크파크(AA23BL)")).toBe(true);
    expect(blockConflict("엘리프 한신더휴(C3블록)", "엘리프 한신더휴(D3블록)")).toBe(true);
    expect(blockConflict("오산세교 A-13블록 호반써밋", "오산세교 A13BL 호반써밋")).toBe(false);
    expect(blockConflict("X(AB23BL)", "X")).toBe(false);          // 한쪽만 있으면 판단 보류(false)
    expect(blockConflict("검단 파라곤", "검단파라곤")).toBe(false); // 둘 다 없음
  });
});

// ── stripRoundWords (세션581) — 분양 매칭 차수·블록 게이트의 전처리 ─────────────
// `cleanName` 은 괄호를 통째로 지워 `(A7BL)`·`(1BL)` 같은 블록 표기를 잃는다. 차수·블록 충돌을
// 보려면 **괄호는 남기고 회차 낱말만** 떼야 한다(회차 `2차` 가 남으면 단지 차수로 오인된다).
describe("stripRoundWords — 괄호는 남기고 회차 낱말만 뗀다 (세션581)", () => {
  it("회차 낱말 + 그 뒤 N차를 떼고 괄호 속 블록은 남긴다", () => {
    const s = stripRoundWords("래미안 센트리폴 무순위 2차 (1BL)");
    expect(s).toBe("래미안 센트리폴 (1BL)");
    expect([...extractPhases(s)]).toEqual(["1"]);          // 회차 2차는 사라지고 블록 1 만
    expect([...extractBlockTokens(stripRoundWords("호반써밋 첨단3지구(A7BL) 무순위 1차"))]).toEqual(["A7"]);
  });

  it("괄호 속 회차 낱말 뒤의 N차(공고 회차)도 뗀다 — 단지 차수로 남지 않는다", () => {
    const s = stripRoundWords("평택지제역자이 무순위(사후) 1차");
    expect([...extractPhases(s)]).toEqual([]);
    expect(s.replace(/[\s()]/g, "")).toBe("평택지제역자이");
  });

  it("회차 낱말이 없으면 그대로 — 괄호 속 단지 차수 `(2차)` 도 남는다", () => {
    expect(stripRoundWords("XX(2차)")).toBe("XX(2차)");
    expect([...extractPhases(stripRoundWords("XX(2차)"))]).toEqual(["2"]);
    expect(stripRoundWords(null)).toBe("");
  });
});
