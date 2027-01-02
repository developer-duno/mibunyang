// @ts-check
/**
 * collect-applyhome-seed.mjs 단위 테스트 (세션 466)
 * 대상: mapRow / filterCandidates / findDuplicate / dedupeWithinBatch / geocodeAddr
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";
import {
  mapRow, filterCandidates, findDuplicate, dedupeWithinBatch, geocodeAddr, parseAddress,
} from "./collect-applyhome-seed.mjs";
import { VALID_REGIONS, stringSimilarity } from "./_shared.mjs";
import { normName } from "./collect-applyhome-detail.mjs";

/** @param {Record<string, unknown>} overrides */
function makeRaw(overrides = {}) {
  return {
    HOUSE_MANAGE_NO: "2026910168",
    HOUSE_NM: "해운대 마티안 디 에디션",
    HSSPLY_ADRES: "부산광역시 해운대구 중동 1615번지 일원",
    TOT_SUPLY_HSHLDCO: "26",
    RCRIT_PBLANC_DE: "2026-07-01",
    SUBSCRPT_AREA_CODE: "200",
    SUBSCRPT_AREA_CODE_NM: "부산광역시",
    BSNS_MBY_NM: "지에스건설(주)",
    MVN_PREARNGE_YM: "202811",
    PBLANC_URL: "https://www.applyhome.co.kr/x",
    HOUSE_SECD_NM: "무순위",
    ...overrides,
  };
}

// ── mapRow ─────────────────────────────────────────────────
describe("mapRow", () => {
  it("정상 행 → ah-* INSERT 행 (주소 파싱 + 회차분 unsold · 세대수·률 빈칸 — 세션656)", () => {
    const apt = /** @type {any} */ (mapRow(makeRaw()));
    expect(apt.id).toBe("ah-2026910168");
    expect(apt.name).toBe("해운대 마티안 디 에디션");
    expect(apt.region).toBe("부산");
    expect(apt.gu).toBe("해운대구");
    expect(apt.dong).toBe("중동");
    expect(apt.address).toContain("해운대구");
    // 회차분(26)은 미분양 수로만 — 단지 세대수가 아니다. 옛 값(units 26 · rate 100)이면 빨강(세션656 사장님 결정)
    expect(apt.units).toBe(null);
    expect(apt.unsold).toBe(26);
    expect(apt.unsold_rate).toBe(null);
    expect(apt.announcement_url).toBe("https://www.applyhome.co.kr/x");
    expect(apt.unit_source).toBe("applyhome");
    expect(apt.lat).toBe(null);
    expect(apt._recruitDate).toBe("2026-07-01");
    expect(apt.unsold_source).toBe("applyhome"); // 세션568 — unsold 값이 있으면 출처를 표시
    expect(apt.unsold_as_of).toBe("2026-07-01"); // 세션569 C6 — 값을 만든 공고의 공고일
  });

  it("unsold 가 null(TOT_SUPLY_HSHLDCO 0/누락)이면 unsold_source 도 null (세션568)", () => {
    const apt = /** @type {any} */ (mapRow(makeRaw({ TOT_SUPLY_HSHLDCO: null })));
    expect(apt.unsold).toBe(null);
    expect(apt.unsold_source).toBe(null);
    expect(apt.unsold_as_of).toBe(null); // 값이 없으면 공고일도 남기지 않는다(세션569)
  });

  it("공고일 형식이 어긋나면 unsold_as_of 는 null — 값·출처는 그대로 (세션569 C6)", () => {
    const apt = /** @type {any} */ (mapRow(makeRaw({ RCRIT_PBLANC_DE: "20260701" })));
    expect(apt.unsold).toBe(26);
    expect(apt.unsold_source).toBe("applyhome");
    expect(apt.unsold_as_of).toBe(null);
  });

  it("주소 파싱 실패 시 SUBSCRPT_AREA_CODE_NM 폴백", () => {
    const apt = /** @type {any} */ (mapRow(makeRaw({ HSSPLY_ADRES: null })));
    expect(apt.region).toBe("부산");
    expect(apt.address).toBe(null);
  });

  it("지역명 폴백도 없으면 SUBSCRPT_AREA_CODE 코드 폴백", () => {
    const apt = /** @type {any} */ (mapRow(makeRaw({ HSSPLY_ADRES: null, SUBSCRPT_AREA_CODE_NM: null, SUBSCRPT_AREA_CODE: "600" })));
    expect(apt.region).toBe("울산");
  });

  it("region 도출 전부 실패 → null (NOT NULL 위반 사전 차단)", () => {
    expect(mapRow(makeRaw({ HSSPLY_ADRES: "이상한 주소", SUBSCRPT_AREA_CODE_NM: null, SUBSCRPT_AREA_CODE: null }))).toBe(null);
  });

  it("HOUSE_MANAGE_NO 또는 HOUSE_NM 없으면 null", () => {
    expect(mapRow(makeRaw({ HOUSE_MANAGE_NO: "" }))).toBe(null);
    expect(mapRow(makeRaw({ HOUSE_NM: "" }))).toBe(null);
  });

  it("TOT_SUPLY_HSHLDCO 0/누락 → units null, unsold null, rate null (unit_source 는 seed 표시 그대로)", () => {
    const apt = /** @type {any} */ (mapRow(makeRaw({ TOT_SUPLY_HSHLDCO: null })));
    expect(apt.units).toBe(null);
    expect(apt.unit_source).toBe("applyhome");
    expect(apt.unsold).toBe(null);
    expect(apt.unsold_rate).toBe(null);
  });
});

describe("parseAddress", () => {
  it("시도 정식명 → 약칭, gu/dong 규칙", () => {
    expect(parseAddress("경기도 남양주시 오남읍 양지리")).toEqual({ region: "경기", gu: "남양주시", dong: "오남읍" });
  });
  it("gu 자리가 번지 등 비정상 → gu/dong null", () => {
    const r = parseAddress("서울특별시 123-4번지");
    expect(r.region).toBe("서울");
    expect(r.gu).toBe(null);
    expect(r.dong).toBe(null);
  });
});

// ── filterCandidates ───────────────────────────────────────
describe("filterCandidates", () => {
  const SINCE = "2026-03-14";

  it("로스터 부재 + 공고일 >= since 만 통과 (경계일 포함)", () => {
    const rows = [
      makeRaw({ HOUSE_MANAGE_NO: "1", RCRIT_PBLANC_DE: "2026-03-14" }), // 경계 포함
      makeRaw({ HOUSE_MANAGE_NO: "2", RCRIT_PBLANC_DE: "2026-03-13" }), // 이전 제외
      makeRaw({ HOUSE_MANAGE_NO: "3", RCRIT_PBLANC_DE: "2026-07-01" }), // 로스터 존재 제외
    ];
    const { candidates, skippedExisting, skippedOld } = filterCandidates(rows, new Set(["ah-3"]), SINCE);
    expect(candidates.map((r) => String(r.HOUSE_MANAGE_NO))).toEqual(["1"]);
    expect(skippedExisting).toBe(1);
    expect(skippedOld).toBe(1);
  });

  it("같은 HOUSE_MANAGE_NO 중복 행은 1회만", () => {
    const rows = [makeRaw({ HOUSE_MANAGE_NO: "9" }), makeRaw({ HOUSE_MANAGE_NO: "9" })];
    const { candidates } = filterCandidates(rows, new Set(), SINCE);
    expect(candidates.length).toBe(1);
  });

  it("공고일 필드 없는 행은 skip 카운트", () => {
    const rows = [makeRaw({ HOUSE_MANAGE_NO: "1", RCRIT_PBLANC_DE: null }), makeRaw({ HOUSE_MANAGE_NO: "2" })];
    const { candidates, skippedNoDate } = filterCandidates(rows, new Set(), SINCE);
    expect(candidates.length).toBe(1);
    expect(skippedNoDate).toBe(1);
  });

  it("공고일 파싱 실패 50% 초과 → throw (API 형식 변경 가드)", () => {
    const rows = [
      makeRaw({ HOUSE_MANAGE_NO: "1", RCRIT_PBLANC_DE: "20260701" }),
      makeRaw({ HOUSE_MANAGE_NO: "2", RCRIT_PBLANC_DE: null }),
      makeRaw({ HOUSE_MANAGE_NO: "3" }),
    ];
    expect(() => filterCandidates(rows, new Set(), SINCE)).toThrow(/날짜 형식 변경/);
  });
});

// ── findDuplicate (좌표 정밀 판정 게이트) ──────────────────
describe("findDuplicate", () => {
  /** @param {Record<string, unknown>} o */
  const cand = (o = {}) => /** @type {any} */ ({
    id: "ah-1", name: "청계 노르웨이숲", region: "서울", gu: "중구", dong: null,
    address: "서울특별시 중구", lat: 37.5695, lng: 127.0204, units: 10, unsold: 10,
    unsold_rate: 100, builder: null, completion: null, announcement_url: null,
    unit_source: "applyhome", _recruitDate: "2026-07-01", ...o,
  });
  const existing = [
    { id: "ap-100", name: "청계노르웨이숲", region: "서울", lat: 37.5697, lng: 127.0206 }, // 동일 단지 (수십 m)
    { id: "ap-200", name: "완전다른이름아파트", region: "서울", lat: 37.5, lng: 127.0 },
  ];

  it("이름 유사 + 500m 이내 → skip (같은 아파트)", () => {
    const v = findDuplicate(cand(), existing);
    expect(v.action).toBe("skip");
    expect(/** @type {any} */ (v).matchedId).toBe("ap-100");
  });

  it("이름 유사해도 500m 초과 → insert (동명 이단지)", () => {
    const v = findDuplicate(cand({ lat: 37.62, lng: 127.10 }), existing); // 수 km 밖
    expect(v.action).toBe("insert");
  });

  it("이름 유사도 미달 → insert", () => {
    const v = findDuplicate(cand({ name: "전혀상관없는단지명칭" }), existing);
    expect(v.action).toBe("insert");
  });

  // 세션543 B-4: 후보 좌표가 없어도 **이름이 사실상 같고(≥0.95) 블록·차수가 안 어긋나며
  // 기존 단지에 좌표가 있으면** 중복으로 본다. 그 전엔 매주 같은 10건이 보류로 반복됐다.
  it("★ 후보 좌표 없음 + sim 1.0 + 블록·차수 일관 + 기존 좌표 O → skip (by=name)", () => {
    const v = /** @type {any} */ (findDuplicate(cand({ lat: null, lng: null }), existing));
    expect(v.action).toBe("skip");
    expect(v.by).toBe("name");
    expect(v.matchedId).toBe("ap-100");
    expect(v.dist).toBe(null);
  });

  it("★ 블록 충돌이면 이름이 sim 1.00 이어도 defer — normName 이 괄호를 통째로 지운다", () => {
    // normName("…(AB23BL)") === normName("…(AB22BL)") → sim 1.00. 유사도만 보면 별개 단지를
    // 영영 못 넣는다. phaseConsistent 가 괄호 안 숫자로 그 구멍을 막는다.
    const v = findDuplicate(
      cand({ name: "더샵 검단레이크파크(AB23BL)", lat: null, lng: null }),
      [{ id: "ap-300", name: "더샵 검단레이크파크(AB22BL)", region: "서울", lat: 37.5, lng: 127.0 }],
    );
    expect(v.action).toBe("defer");
  });

  // 세션543 H1(리뷰 실증): PHASE_RE 는 **숫자만** 캡처해서 글자 접두만 다른 별개 단지가
  // 게이트에 안 보였다 — (AB23BL)↔(AA23BL)·(AA19BL)↔(AB19BL) 가 전부 skip by=name sim 1.000.
  // blockConflict(글자+숫자를 한 토큰으로)가 그 자리를 막는다.
  it("★ 글자만 다른 블록((AB23BL)↔(AA23BL))도 defer — 숫자 게이트로는 안 보이던 구멍", () => {
    for (const [a, b] of [
      ["더샵 검단레이크파크(AB23BL)", "더샵 검단레이크파크(AA23BL)"],
      ["더샵 검단레이크파크(AA19BL)", "더샵 검단레이크파크(AB19BL)"],
    ]) {
      const v = findDuplicate(
        cand({ name: a, lat: null, lng: null }),
        [{ id: "ap-320", name: b, region: "서울", lat: 37.5, lng: 127.0 }],
      );
      expect(v, `${a} vs ${b}`).toMatchObject({ action: "defer" });
    }
  });

  it("★ (C3블록)↔(D3블록) 도 defer — 로스터 실재 220m 별개 단지(수원 엘리프 한신더휴)", () => {
    // 괄호 안이라 normName 이 통째로 지운다 → sim 1.000. 숫자는 둘 다 3 이라 phaseConsistent 는 ok.
    const v = findDuplicate(
      cand({ name: "엘리프 한신더휴(C3블록)", lat: null, lng: null }),
      [{ id: "ap-321", name: "엘리프 한신더휴(D3블록)", region: "서울", lat: 37.5, lng: 127.0 }],
    );
    expect(v.action).toBe("defer");
  });

  it("★ sim 동점이면 블록·차수가 안 어긋나는 기존 행을 고른다 (조회 순서 무관)", () => {
    // 동점(1.00) 후보가 둘이면 `sim > bestSim` 만으로는 **DB 조회 순서**가 판정을 정한다
    // (실증: [AB22, AB23] 순 → defer / 반대 순 → skip). 순서로 결과가 갈리면 안 된다.
    const ab22 = { id: "ap-330", name: "더샵 검단레이크파크(AB22BL)", region: "서울", lat: 37.5, lng: 127.0 };
    const ab23 = { id: "ap-331", name: "더샵 검단레이크파크(AB23BL)", region: "서울", lat: 37.5, lng: 127.0 };
    for (const rows of [[ab22, ab23], [ab23, ab22]]) {
      const v = /** @type {any} */ (findDuplicate(
        cand({ name: "더샵 검단레이크파크(AB23BL)", lat: null, lng: null }), rows,
      ));
      expect(v.action, `순서 ${rows.map((r) => r.id).join(",")}`).toBe("skip");
      expect(v.by).toBe("name");
      expect(v.matchedId).toBe("ap-331");
    }
  });

  it("★ 차수 충돌((3차)↔(2차))도 defer — 공고 회차일 수 있어도 안전 쪽", () => {
    const v = findDuplicate(
      cand({ name: "평택 A-55 모아엘가(3차)", lat: null, lng: null }),
      [{ id: "ap-301", name: "평택 A-55 모아엘가(2차)", region: "서울", lat: 37.5, lng: 127.0 }],
    );
    expect(v.action).toBe("defer");
  });

  it("★ sim 0.875(호반써밋 풍무Ⅱ) — 후보 선정은 되지만 0.95 문턱 미달 → defer", () => {
    const v = findDuplicate(
      cand({ name: "호반써밋 풍무Ⅱ", lat: null, lng: null }),
      [{ id: "ap-302", name: "호반써밋김포풍무Ⅱ(오)", region: "서울", lat: 37.5, lng: 127.0 }],
    );
    expect(v.action).toBe("defer");
  });

  it("★ 기존 단지에 좌표가 없으면 이름·차수가 만족해도 defer (좌표 없는 행에 얹지 않는다)", () => {
    const v = findDuplicate(
      cand({ lat: null, lng: null }),
      [{ id: "ah-9", name: "청계노르웨이숲", region: "서울", lat: null, lng: null }],
    );
    expect(v.action).toBe("defer");
  });

  // 문턱 경계 — 실측 유사도가 정확히 0.95 / 0.9487 인 문자열 쌍.
  // stringSimilarity = 2·LCS/(len_a+len_b) 이므로 20자 2개에서 1글자만 다르면 2·19/40 = 0.95,
  // 39자 2개에서 2글자가 다르면 2·37/78 = 0.9487(2026-09-09 실측).
  const SEED = "가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허고노도로모보소오조초코";
  it("★ 경계: sim 정확히 0.95 → skip", () => {
    const base = SEED.slice(0, 20);
    const v = /** @type {any} */ (findDuplicate(
      cand({ name: base, lat: null, lng: null }),
      [{ id: "ap-400", name: `${base.slice(0, 19)}힣`, region: "서울", lat: 37.5, lng: 127.0 }],
    ));
    expect(v.sim).toBe(0.95);
    expect(v.action).toBe("skip");
    expect(v.by).toBe("name");
  });

  it("★ 경계: sim 0.9487 (0.95 바로 아래) → defer", () => {
    const base = SEED.slice(0, 39);
    const v = /** @type {any} */ (findDuplicate(
      cand({ name: base, lat: null, lng: null }),
      [{ id: "ap-401", name: `${base.slice(0, 37)}힣힢`, region: "서울", lat: 37.5, lng: 127.0 }],
    ));
    expect(v.sim).toBeCloseTo(0.9487, 4);
    expect(v.sim).toBeLessThan(0.95);
    expect(v.action).toBe("defer");
  });

  it("좌표 기반 skip 은 by=coord (두 경로 구분 회귀)", () => {
    const v = /** @type {any} */ (findDuplicate(cand(), existing));
    expect(v.action).toBe("skip");
    expect(v.by).toBe("coord");
    expect(v.dist).not.toBe(null);
  });

  it("이름 유사해도 region 불일치 → insert (동명이지역 게이트)", () => {
    const v = findDuplicate(cand({ region: "부산" }), existing);
    expect(v.action).toBe("insert");
  });

  it("기존 행 좌표 없음 → defer", () => {
    const v = findDuplicate(cand(), [{ id: "ah-9", name: "청계노르웨이숲", region: "서울", lat: null, lng: null }]);
    expect(v.action).toBe("defer");
  });
});

// ── dedupeWithinBatch ──────────────────────────────────────
describe("dedupeWithinBatch", () => {
  /** @param {Record<string, unknown>} o */
  const cand = (o = {}) => /** @type {any} */ ({
    id: "ah-1", name: "같은단지 아파트", region: "경기", gu: null, dong: null,
    address: null, lat: 37.28, lng: 127.03, units: 5, unsold: 5, unsold_rate: 100,
    builder: null, completion: null, announcement_url: null,
    unit_source: "applyhome", _recruitDate: "2026-05-01", ...o,
  });

  it("신규끼리 같은 단지(이름 유사 + 근접) → 공고일 최신 1건만 유지", () => {
    const { kept, dropped } = dedupeWithinBatch([
      cand({ id: "ah-1", _recruitDate: "2026-05-01" }),
      cand({ id: "ah-2", _recruitDate: "2026-06-20" }),
    ]);
    expect(kept.map((c) => c.id)).toEqual(["ah-2"]);
    expect(dropped.length).toBe(1);
    expect(dropped[0].keptId).toBe("ah-2");
  });

  it("다른 단지끼리는 전부 유지", () => {
    const { kept, dropped } = dedupeWithinBatch([
      cand({ id: "ah-1", name: "가나다 아파트" }),
      cand({ id: "ah-2", name: "전혀다른 단지명", lat: 35.1, lng: 129.0 }),
    ]);
    expect(kept.length).toBe(2);
    expect(dropped.length).toBe(0);
  });
});

// ── geocodeAddr (search 주입) ──────────────────────────────
describe("geocodeAddr", () => {
  it("주소 검색 1차 성공", async () => {
    const search = async () => ({ lat: 37.5, lng: 127.0 });
    expect(await geocodeAddr("서울 중구 신당동 1", search)).toEqual({ lat: 37.5, lng: 127.0 });
  });

  it("1차 실패 → '일원' 꼬리 제거 재시도", async () => {
    /** @type {string[]} */
    const queries = [];
    const search = async (/** @type {string} */ q) => {
      queries.push(q);
      return q === "부산광역시 해운대구 중동 1615번지" ? { lat: 35.16, lng: 129.16 } : null;
    };
    const r = await geocodeAddr("부산광역시 해운대구 중동 1615번지 일원", search);
    expect(r).toEqual({ lat: 35.16, lng: 129.16 });
    expect(queries.length).toBe(2);
  });

  it("★ 주소 검색 전부 실패 → null, 호출은 주소검색 2회뿐 (키워드는 여기서 안 부른다 — 세션541)", async () => {
    // 청약홈 공급주소는 블록식("…덕은도시개발구역 A4블록")이 흔한데 그걸 키워드로 던지면
    // 지역명이 지배해 **다른 단지**(DMC자이더리버) 좌표가 1위로 잡혔다. 키워드는
    // `geocodeApartmentByName` 이 단지명으로 게이트를 걸어 따로 한다.
    // 옛 코드는 여기서 3번째 호출(키워드 폴백)이 있었다 — 호출 수가 2 를 넘으면 그게 되살아난 것.
    /** @type {string[]} */
    const queries = [];
    const search = async (/** @type {string} */ q) => { queries.push(q); return null; };
    expect(await geocodeAddr("경북 어딘가 123 일원", search)).toBe(null);
    expect(queries).toEqual(["경북 어딘가 123 일원", "경북 어딘가 123"]);
  });

  it("주소 null → null (검색 호출 0)", async () => {
    const search = async () => { throw new Error("호출되면 안 됨"); };
    expect(await geocodeAddr(null, search)).toBe(null);
  });
});

// ── 카카오 주소검색 받기 (기본 search = kakaoSearch · 그집얼마 세션570) ──
// 2026-12-21 회차: 두 시도 모두 후보 195건의 첫 호출부터 10초를 넘겨 씨앗이 exit 1 → 경쟁률 단계까지 건너뛰었다.
describe("geocodeAddr 기본 받기 — 한 번 튕김은 버티고, 끝내 안 되면 던진다", () => {
  const ADDR = "부산광역시 해운대구 중동 1615번지";
  const HIT = { documents: [{ address_type: "REGION_ADDR", address_name: "부산 해운대구 중동 1615", y: "35.16", x: "129.16" }] };
  const timeout = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");
  /** @type {Array<RequestInit | undefined>} */
  let calls = [];

  /**
   * 가짜 fetch — 차례대로 답하고, 다 쓰면 마지막 답을 되풀이한다. Error 면 던진다.
   * @param {Array<Error | number | object>} replies 숫자 = 그 상태 코드의 빈 응답 · Response = 그 복사본 · 그 밖의 객체 = 200 JSON
   */
  function stubFetch(replies) {
    vi.stubGlobal("fetch", async (/** @type {string} */ _url, /** @type {RequestInit} */ init) => {
      const r = replies[Math.min(calls.length, replies.length - 1)];
      calls.push(init);
      if (r instanceof Error) throw r;
      if (r instanceof Response) return r.clone();
      return typeof r === "number" ? new Response("", { status: r }) : new Response(JSON.stringify(r));
    });
  }

  /** 가짜 시계를 끝까지 돌려 결과(값 또는 「던짐: 문구」)를 얻는다 — 실제 기다림 0. */
  async function run() {
    const done = geocodeAddr(ADDR).catch((/** @type {Error} */ e) => `던짐: ${e.message}`);
    await vi.runAllTimersAsync();
    return done;
  }

  beforeEach(() => { calls = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("★ 시간 초과 한 번 → 다시 받아 좌표를 준다", async () => {
    stubFetch([timeout(), HIT]);
    expect(await run()).toEqual({ lat: 35.16, lng: 129.16 });
    expect(calls.length).toBe(2);
  });

  it("★ 503 한 번 → 다시 받아 좌표를 준다 (옛 코드는 곧바로 null)", async () => {
    stubFetch([503, HIT]);
    expect(await run()).toEqual({ lat: 35.16, lng: 129.16 });
  });

  it("★ 시도마다 새 제한 시간을 쓴다 — 끊긴 신호를 재시도끼리 나눠 쓰면 다음 시도가 바로 죽는다", async () => {
    stubFetch([timeout(), HIT]);
    await run();
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(calls[1]?.signal).not.toBe(calls[0]?.signal);
  });

  it("★ 끝내 응답이 없으면 null 로 접지 않고 던진다 — 접으면 좌표 없는 단지가 들어간다", async () => {
    stubFetch([timeout()]);
    expect(await run()).toBe("던짐: The operation was aborted due to timeout");
    expect(calls.length).toBe(3);
  });

  it.each([429, 500, 502, 503])("★ %i 이 재시도 뒤에도 남으면 던진다", async (status) => {
    stubFetch([status]);
    expect(await run()).toMatch(/^던짐: /);
  });

  it.each([
    ["404", 404, "HTTP 404"],
    ["400 + 코드 없음", 400, "HTTP 400"],
    ["400 + code -1(카카오 내부 오류)", new Response(JSON.stringify({ code: -1 }), { status: 400 }), "HTTP 400"],
    ["400 + code -7(점검)", new Response(JSON.stringify({ code: -7 }), { status: 400 }), "HTTP 400"],
    ["200 인데 documents 가 없음", {}, "응답에 documents 배열이 없음"],
    ["200 인데 documents 가 배열이 아님", { documents: null }, "응답에 documents 배열이 없음"],
  ])("★ %s 은 못 찾음이 아니다 → 던진다", async (_name, reply, msg) => {
    stubFetch([reply]);
    expect(await run()).toBe(`던짐: ${msg}`);
  });

  it("200 + 빈 documents 만 진짜 못 찾음이다 → null", async () => {
    stubFetch([{ documents: [] }]);
    expect(await run()).toBe(null);
  });

  it.each([401, 403])("★ %i(열쇠·권한)은 못 찾음이 아니다 → 던진다", async (status) => {
    stubFetch([status]);
    expect(await run()).toBe(`던짐: 카카오 주소검색 거절 (HTTP ${status}) — 열쇠·권한 확인`);
  });

  it("★ 400 + 본문 code -10(한도 초과)은 못 찾음이 아니다 → 던진다", async () => {
    stubFetch([new Response(JSON.stringify({ code: -10, msg: "API limit has been exceeded." }), { status: 400 })]);
    expect(await run()).toBe("던짐: 카카오 주소검색 한도 초과 (code -10)");
  });

  it.each([
    ["503 으로 바뀌면", 503, "던짐: HTTP 503 (400 본문 확인 중)"],
    ["429 로 바뀌면", 429, "던짐: HTTP 429 (400 본문 확인 중)"],
    ["401 로 바뀌면", 401, "던짐: HTTP 401 (400 본문 확인 중)"],
    ["시간 초과면", timeout(), "던짐: The operation was aborted due to timeout"],
  ])("★ 400 의 본문을 보러 다시 받은 답이 %s 못 찾음으로 접지 않고 던진다", async (_name, again, msg) => {
    stubFetch([400, 400, 400, again]);
    expect(await run()).toBe(msg);
    expect(calls.length).toBe(4); // 둘째 주소로 넘어가지 않았다
  });

  it("400 이어도 다른 code(-2 잘못된 인자)는 null", async () => {
    stubFetch([new Response(JSON.stringify({ code: -2, msg: "query parameter required" }), { status: 400 })]);
    expect(await run()).toBe(null);
  });
});

// ── 워크플로 — 씨앗이 실패해도 경쟁률은 돈다 (그집얼마 세션570 → 세션585 에 씨앗을 맥미니 러너로 옮겨 아예 갈라짐) ──
//   씨앗의 시간 한도 7분은 러너 표의 timeoutMin 으로 옮겨 갔다(kosis-local-runner.test.mjs 「강제 시간 상한 칸」).
describe("collect-applyhome.yml 단계 조건", () => {
  const YML = readFileSync(fileURLToPath(new URL("../../.github/workflows/collect-applyhome.yml", import.meta.url)), "utf8")
    .split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
  const steps = YML.split(/\n {6}- /).slice(1);
  const at = (/** @type {string} */ text) => steps.findIndex((s) => s.includes(text));
  const rate = at("collect-applyhome.mjs"), notices = at("collect-applyhome-notices.mjs");

  // 세션723 — 옛 단언은 「경쟁률에 if 없음」이었다. 바로 앞에 실패해도 되는 단계(추가 모집 공고)가 생겨,
  //   그 단계가 실패해도 돌되 설치·열쇠 확인이 실패하면 안 도는 식을 글자까지 못 박는다.
  it("★ 씨앗 단계가 없고, 경쟁률은 설치·열쇠 확인만 성공하면 앞 단계 실패와 상관없이 돈다", () => {
    expect(at("collect-applyhome-seed")).toBe(-1);
    expect(rate).toBe(steps.length - 1);
    expect(steps[rate]).toContain("node scripts/collectors/collect-applyhome.mjs $FLAGS");
    expect(/^ {8}if: (.+)$/m.exec(steps[rate])?.[1]).toBe("${{ !cancelled() && steps.install.outcome == 'success' && steps.secrets.outcome == 'success' }}");
    expect(steps[at("npm ci")]).toMatch(/^ {8}id: install$/m);
    expect(steps[at("Validate secrets")]).toMatch(/^ {8}id: secrets$/m);
  });

  it("★ 추가 모집 공고 단계는 경쟁률 바로 앞에서 매일 쓴다 — 쓰기 인자는 그 단계에만 있다", () => {
    expect(notices).toBe(rate - 1);
    expect(steps[notices]).toContain("node scripts/collectors/collect-applyhome-notices.mjs $FLAGS || {");
    expect(steps[rate]).not.toContain("--apply");
    expect(steps.filter((s) => s.includes("--apply"))).toEqual([steps[notices]]);
    expect(steps[notices]).toContain("::warning::"); // 회차가 초록이라 이 주석이 없으면 실패가 묻힌다
    expect(steps[notices]).toMatch(/^ {12}exit 1$/m);
  });

  // 글자 대조로는 정규식 끝 `$` 하나가 빠져도 초록이라, 그 단계의 셸 글을 가짜 node 로 실제로 돌린다(틀 = scripts/collect-schools-inputs.test.mjs)
  const RAW = readFileSync(fileURLToPath(new URL("../../.github/workflows/collect-applyhome.yml", import.meta.url)), "utf8").replace(/\r\n/g, "\n");
  const doc = /** @type {any} */ (yaml.load(RAW, { schema: yaml.FAILSAFE_SCHEMA }));
  const noticeStep = doc.jobs.collect.steps.find((/** @type {any} */ s) => s.id === "notices");
  /** @param {{ dryRun?: string; acceptGone?: string; nodeExit?: number }} input */
  const runNotices = ({ dryRun = "", acceptGone = "", nodeExit = 0 }) => {
    const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", `node() { echo "NODE_ARGS:$*"; return ${nodeExit}; }\n${noticeStep.run}`], {
      cwd: tmpdir(), encoding: "utf8", // 레포 밖 · 비밀값 없는 환경 — 가짜 node 를 건너뛰어도 진짜 수집기가 안 돈다
      env: { PATH: process.env.PATH ?? "", SYSTEMROOT: process.env.SYSTEMROOT ?? "", DRY_RUN: dryRun, ACCEPT_GONE: acceptGone },
    });
    if (r.error) throw r.error;
    return { status: r.status, out: r.stdout + r.stderr, node: r.stdout.split(/\r?\n/).filter((l) => l.startsWith("NODE_ARGS:")) };
  };

  it("★ 공고 단계의 손 입력 둘은 환경 변수로만 받는다 — 셸 글에 바로 끼우지 않는다", () => {
    expect(noticeStep.env).toMatchObject({ DRY_RUN: "${{ github.event.inputs.dry_run }}", ACCEPT_GONE: "${{ github.event.inputs.accept_gone }}" });
    expect(noticeStep.run).not.toContain("${{");
    expect(Object.keys(doc.on.workflow_dispatch.inputs)).toEqual(["dry_run", "accept_gone"]);
    expect(doc.on.workflow_dispatch.inputs.accept_gone.default).toBe("");
  });

  it("★ 손 입력 dry_run 은 체크박스이고 기본은 꺼짐 — 글자 칸이면 `True` 를 치고 미리보기로 여긴다", () => {
    const { dry_run } = /** @type {any} */ (yaml.load(RAW)).on.workflow_dispatch.inputs; // 따옴표 친 'false' 는 글자라 여기서 갈린다
    expect(dry_run).toMatchObject({ type: "boolean", default: false });
  });

  it.each([
    ["예약 회차(입력 없음)", {}, "--apply"],
    ["손 실행 기본값", { dryRun: "false" }, "--apply"],
    ["손 미리보기", { dryRun: "true" }, "--dry-run"],
    ["승인 수 4", { dryRun: "false", acceptGone: "4" }, "--apply --accept-gone=4"],
    ["승인 수 120", { acceptGone: "120" }, "--apply --accept-gone=120"],
    ["미리보기에 승인 수가 같이 옴", { dryRun: "true", acceptGone: "4" }, "--dry-run"],
  ])("★ 공고 단계 — %s → 수집기 인자 %j %s", (_n, input, flags) => {
    const r = runNotices(input);
    expect(r.status, r.out).toBe(0);
    expect(r.node).toEqual([`NODE_ARGS:scripts/collectors/collect-applyhome-notices.mjs ${flags}`]);
    expect(r.out).toContain(`추가 모집 공고 수집 인자: ${flags}`);
  });

  it.each([["4; echo PWNED"], ["4\n--dry-run"], ["$(echo PWNED)"], ["4 5"], ["x4"], ["0"], ["-4"], ["04"], ["네"], [" "]])("★ 공고 단계 — 승인 수가 %j 면 수집기를 부르지 않고 실패한다", (acceptGone) => {
    const r = runNotices({ dryRun: "false", acceptGone });
    expect(r.status).toBe(1);
    expect(r.node).toEqual([]);
    expect(r.out).not.toContain("PWNED");
    expect(r.out).toContain("::error::accept_gone 형식 오류");
  });

  it.each([
    ...["TRUE", "True", "1", "yes", "true ", " true", "ture", "no", "FALSE", " ", "true\nfalse"].map((v) => [v, ""]),
    ["True", "4"],
  ])("★ 공고 단계 — dry_run 이 %j(승인 수 %j)면 수집기를 부르지 않고 실패한다", (dryRun, acceptGone) => {
    const r = runNotices({ dryRun, acceptGone });
    expect(r.status).toBe(1);
    expect(r.node).toEqual([]);
    expect(r.out).toContain("::error::dry_run 형식 오류 — true 나 false 만. 추가 모집 공고는 쓰지 않았습니다");
  });

  it("★ 공고 단계 — 수집기가 실패하면 주석을 남기고 그 단계도 실패로 끝난다", () => {
    const r = runNotices({ nodeExit: 1 });
    expect(r.status).toBe(1);
    expect(r.out).toContain("::warning::추가 모집 공고 수집이 실패했습니다");
  });

  it("★ npm ci·비밀값 확인은 경쟁률보다 앞이고 조건이 없다 · 경쟁률이 안 쓰는 카카오 열쇠로 막지 않는다", () => {
    const before = [at("npm ci"), at("Validate secrets")];
    for (const i of before) {
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(rate);
      expect(steps[i]).not.toMatch(/^ {8}if:/m);
    }
    expect(steps[before[1]]).toContain('[ -z "$MOLIT_KEY" ]');
    expect(YML).not.toContain("KAKAO_KEY");
  });

  it("★ 잡 한도가 준비 1분 + 공고 단계 한도 + 경쟁률 7분보다 넉넉하다(평소 경쟁률 4~6분)", () => {
    const job = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(YML)?.[1]), step = Number(/^ {8}timeout-minutes: (\d+)$/m.exec(steps[notices])?.[1]);
    expect(step).toBeGreaterThan(0);
    expect(job).toBeGreaterThanOrEqual(1 + step + 7);
  });

  it("★ 경쟁률 실패를 가리지 않는다 — continue-on-error 는 추가 모집 공고 단계 한 곳뿐", () => {
    expect(YML.match(/continue-on-error/g)).toHaveLength(1);
    expect(steps[notices]).toMatch(/^ {8}continue-on-error: true$/m);
  });
});

// ── 키워드 배선 가드 (세션541) ─────────────────────────────
/**
 * ⚠️ 주석을 걷어낸 사본에 돌린다 — 주석 처리된 옛 코드가 가드를 속이지 못하게
 * (`guards-must-be-mutation-tested.md`). 줄 주석은 **줄머리만** 지운다(코드 안 `https://…`
 * URL 이 잘려 검사 범위가 조용히 깎이는 것을 막는다).
 */
const SRC = readFileSync(fileURLToPath(new URL("./collect-applyhome-seed.mjs", import.meta.url)), "utf8")
  .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, " ")
  .replace(/(?<!\*)\/\*[\s\S]*?\*\//g, " ")
  .replace(/^[ \t]*\/\/.*$/gm, " ");

const OLD_KEYWORD_FALLBACK = 'search(trimmed || addr, "keyword")';

// ── apartments 명단 페이징 배선 가드 (세션543 W2) ──
/**
 * ⚠️ 주석을 걷어낸 사본에 돌린다 — `guards-must-be-mutation-tested.md`.
 * 줄 주석은 **줄머리만** 지운다(코드 안 URL 이 잘려 검사 범위가 조용히 깎이는 것을 막는다).
 */
const PAGING_SRC = readFileSync(fileURLToPath(new URL("./collect-applyhome-seed.mjs", import.meta.url)), "utf8")
  .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, " ")
  .replace(/(?<!\*)\/\*[\s\S]*?\*\//g, " ")
  .replace(/^[ \t]*\/\/.*$/gm, " ");

describe("apartments 명단 페이징 — 고유키 커서 (세션543 W2)", () => {
  it("검사 대상이 주석 제거 후에도 남아 있다 (스트리퍼 자체 점검)", () => {
    expect(PAGING_SRC).toContain("selectAll");
    expect(PAGING_SRC).toContain('.from("apartments")');
  });

  it("★ selectAll 호출이 keyCol \"id\" 를 넘긴다 — 없으면 무정렬 OFFSET 이라 큰 표에서 행이 샌다", () => {
    // `selectAll(fn, sb)` 는 ORDER BY 없는 `.range()` 경로다(`_shared.mjs`).
    // apartments 는 2,600행+ 이라 페이지마다 다른 표본이 와서 **에러 없이** 행을 잃는다
    // (`unordered-pagination-loses-rows.md`).
    expect(PAGING_SRC).toMatch(/select\("id, name, region, lat, lng"\),\s*sb,[\s\S]{0,400}?"id",/);
  });

  it("★ select 에 그 키가 실제로 들어 있다 — 없으면 selectAll 이 커서를 못 만들어 throw 한다", () => {
    expect(PAGING_SRC).toContain('select("id, name, region, lat, lng")');
  });
});

describe("지오코딩 배선 — 주소는 주소검색, 키워드는 게이트 통과분만", () => {
  it("검사 대상이 주석 제거 후에도 남아 있다", () => {
    expect(SRC).toContain("geocodeApartmentByName");
    expect(SRC).toContain("_kakao-poi.mjs");
  });

  // ⚠️ import 검사를 정규식 리터럴로 쓰면 `audit-declared-deps` 가 이스케이프를 패키지 이름으로
  //    오검출한다(실측 exit 1). 상대경로 문자열은 그 감사가 건너뛴다.
  it("★ 단지명 키워드는 공유 게이트를 거친다", () => {
    expect(SRC).toContain('from "./_kakao-poi.mjs"');
    expect(SRC).toMatch(/const byName = await geocodeApartmentByName\(/);
  });

  // 세션541: geocode-missing 쪽 뮤테이션(M-E)에서 `gu` 를 빼도 초록이었던 사각을 여기서도 막는다 —
  // gu 가 빠지면 시군구 게이트 없이 시도만 남는다. 인자 형태를 고정한다.
  it("★ 호출부가 단지명·시도·시군구를 셋 다 넘긴다", () => {
    expect(SRC).toMatch(/geocodeApartmentByName\(\s*\{ name: cand\.name, sido: cand\.region, gu: cand\.gu \}/);
  });

  // 세션548 에는 `?? []` 로 접어 옛 동작(실패 = 못 찾음, 좌표 없이 등록)을 지켰다. 그집얼마 세션570 에 뒤집었다 —
  // 이름검색만 막힌 날 전부 좌표 없이 등록되고 success 였다. 동작 시험은 collect-applyhome-seed-main.test.mjs.
  it("★ 이름검색 받기 실패를 `?? []` 로 접지 않는다 (그집얼마 세션570)", () => {
    expect(SRC).toContain("{ fetchDocs: kakaoNameDocs }");
    expect(SRC).not.toMatch(/await fetchKakaoKeywordDocs\([^\n]*\?\? \[\]/);
  });

  it("★ geocodeAddr 의 무검증 키워드 폴백이 부활하지 않았다", () => {
    expect(SRC).not.toContain(OLD_KEYWORD_FALLBACK);
  });

  // 세션541 2차: 주소검색 1위도 그냥 받으면 안 된다. 청약홈 공급주소는 지번 없는 표기가
  // 흔한데, 그런 질의에 카카오는 `address_type: REGION`(동/구 **중심점**)을 준다 —
  // geocode-missing 에서 없앤 자리표시와 같은 것이다. 정밀도 검사가 빠지면 red.
  it("★ 주소검색 1위를 그대로 받지 않는다 — isPreciseGeocode 로 중심점을 거른다", () => {
    expect(SRC).toMatch(/isPreciseGeocode\(doc, query\)/);
  });

  // 키워드는 반드시 `_kakao-poi.mjs` 게이트를 거친다 — 이 파일이 keyword.json 을 직접 부르면
  // 게이트를 우회하는 무검증 1위 채택이 되살아난 것이다(철자를 바꿔도 걸린다).
  it("★ 키워드(keyword.json)를 직접 부르지 않는다", () => {
    expect(SRC).not.toContain("keyword.json");
  });
});

// ── 전남광주통합특별시 (2026-07-01) — 세션545 ─────────────────
// 09-14 월요일 실모드 첫 회차부터 청약홈이 시도명을 새 이름으로 줄 수 있다.
// 그때 AREA_CODE 폴백 없이도 맞게 붙는지 잠근다.
describe("parseAddress — 통합 시도 분할 (세션545)", () => {
  it("전남광주통합특별시 순천시 서면 → {전남, 순천시, 서면}", () => {
    expect(parseAddress("전남광주통합특별시 순천시 서면")).toEqual({
      region: "전남", gu: "순천시", dong: "서면",
    });
  });

  it("전남광주통합특별시 북구 월출동 → 광주", () => {
    expect(parseAddress("전남광주통합특별시 북구 월출동").region).toBe("광주");
  });

  it("기존 시도명은 회귀 없음", () => {
    expect(parseAddress("전라남도 여수시 학동").region).toBe("전남");
    expect(parseAddress("경기도 광주시 양벌동").region).toBe("경기");
  });

  // ⚠️ **폴백을 꺼뜨리지 않는 것**이 이 테스트의 목적이다.
  //    청약홈 공급주소의 둘째 토큰은 시군구가 아닐 때가 잦다("첨단3지구"·"A7블록").
  //    분할 헬퍼가 그런 토큰을 "전남" 으로 흘려보내면 region 이 **유효값처럼 보여서**
  //    아래 mapRow 의 AREA_CODE_REGION 폴백(L130 `!VALID_REGIONS.includes(region)`)이
  //    아예 발동하지 않는다 → 광주 단지가 전남으로 조용히 적재된다.
  it("시군구가 아닌 둘째 토큰 → region 이 유효값이 아니어야 AREA_CODE 폴백이 산다", () => {
    const parsed = parseAddress("전남광주통합특별시 첨단3지구 A7블록");
    expect(VALID_REGIONS).not.toContain(parsed.region);
  });

  it("그 주소도 mapRow 는 SUBSCRPT_AREA_CODE 폴백으로 광주를 맞춘다", () => {
    const row = mapRow(
      makeRaw({
        HSSPLY_ADRES: "전남광주통합특별시 첨단3지구 A7블록",
        SUBSCRPT_AREA_CODE_NM: null,
        SUBSCRPT_AREA_CODE: "의미없음",
      }),
    );
    // AREA_CODE 도 못 알아보면 null 반환(=skip) — 조용한 오라벨보다 낫다.
    expect(row).toBeNull();

    const ok = mapRow(
      makeRaw({
        HSSPLY_ADRES: "전남광주통합특별시 첨단3지구 A7블록",
        SUBSCRPT_AREA_CODE_NM: "광주광역시",
      }),
    );
    expect(ok?.region).toBe("광주");
  });
});

// ── 괄호 안 시군구 · "…지구" 토큰 — 세션585 ─────────────────────
// 운영 실측(2026-10-01): ah-2026910248 "제일풍경채 첨단3지구(A6BL)" 가 gu "첨단3지구"·
// dong "A6블록(전남광주통합특별시" 로 적재됐다. 청약홈 공급주소가 사업지구 이름으로 시작하고
// 진짜 주소를 괄호 안에 둔 꼴이라 둘째 토큰 "첨단3지구" 가 isValidGu(…구)를 통과했다.
describe("parseAddress — 괄호 안 시군구·지구 토큰 (세션585)", () => {
  const A6_ADDR = "광주연구개발특구 첨단3지구 A6블록(전남광주통합특별시 북구 월출동) ";

  it("① 첫 토큰이 시도가 아니면 시도로 시작하는 괄호 안 주소로 판정한다", () => {
    expect(parseAddress(A6_ADDR)).toEqual({ region: "광주", gu: "북구", dong: "월출동" });
  });

  it("② \"…지구\" 둘째 토큰은 시군구가 아니다 → gu·dong null (region 판정은 그대로)", () => {
    const r = parseAddress("전남광주통합특별시 첨단3지구 A7블록");
    expect(r.gu).toBe(null);
    expect(r.dong).toBe(null);
    expect(VALID_REGIONS).not.toContain(r.region);
    expect(parseAddress("경기도 남양주시 오남읍 양지리")).toEqual({ region: "경기", gu: "남양주시", dong: "오남읍" });
  });

  it("③ mapRow 도 괄호 안 주소로 region·gu·dong 을 맞춘다", () => {
    const row = mapRow(makeRaw({ HSSPLY_ADRES: A6_ADDR, SUBSCRPT_AREA_CODE_NM: "광주광역시" }));
    expect(row?.region).toBe("광주");
    expect(row?.gu).toBe("북구");
    expect(row?.dong).toBe("월출동");
  });

  // ⚠️ 이 단언은 **현재 판정을 그대로 잠근다** — 파서를 고쳐도 같은 단지의 네이버 행(ap-6028551)과
  //    중복으로 잡히지 않는다. findDuplicate 는 gu 를 안 보고 이름 유사도(normName)만 보는데,
  //    normName 이 괄호를 통째로 지워 "제일풍경채첨단3지구"(10자) vs "제일풍경채첨단3지구A6BL"(14자) =
  //    2·10/24 ≈ 0.833 < MATCH_SIM_MIN(0.85) 이라 후보에도 못 든다 → insert.
  it("④ 같은 단지의 네이버 행(ap-6028551)과의 중복 판정 — 현재 insert (sim 0.833 < 0.85)", () => {
    const cand = /** @type {any} */ (mapRow(makeRaw({
      HOUSE_MANAGE_NO: "2026910248",
      HOUSE_NM: "제일풍경채 첨단3지구(A6BL)",
      HSSPLY_ADRES: A6_ADDR,
      SUBSCRPT_AREA_CODE_NM: "광주광역시",
      MVN_PREARNGE_YM: "202908",
    })));
    const existing = [{
      id: "ap-6028551", name: "제일풍경채첨단3지구A6BL", region: "광주",
      lat: 35.2442779, lng: 126.8647858,
    }];
    expect(stringSimilarity(normName(cand.name), normName(existing[0].name))).toBeCloseTo(0.833, 3);
    expect(findDuplicate(cand, existing)).toEqual({ action: "insert" });
  });
});

// ── parseAddress 추가 케이스 — 세션586 (PR #660 검사관 지적: 아래 3동작을 지키는 시험 부재) ───
describe("parseAddress — 추가 케이스 (세션586)", () => {
  it("T1 괄호가 여러 개면 시도로 시작하는 첫 괄호를 고른다(앞 괄호 \"(일반분양)\" 은 건너뜀)", () => {
    expect(parseAddress("OO지구 A1블록(일반분양)(경기도 화성시 오산동)")).toEqual({
      region: "경기", gu: "화성시", dong: "오산동",
    });
  });

  it("T2 \"…공구\" 낱말은 시군구로 받지 않는다", () => {
    const r = parseAddress("경기도 3공구 A1블록");
    expect(r.gu).toBe(null);
    expect(r.dong).toBe(null);
  });

  it("T3 \"…지구\" 로 끝나도 시군구 표(GU_LAWD_MAP)에 있는 이름은 살린다", () => {
    expect(parseAddress("경기도 수지구 풍덕천동")).toEqual({
      region: "경기", gu: "수지구", dong: "풍덕천동",
    });
  });
});
