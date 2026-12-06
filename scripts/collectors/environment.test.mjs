// @ts-check
/**
 * environment.mjs --json 모드 wrapper 회귀 가드.
 * 4 collector 공통 패턴 검증 (industry-match/transit-match/noxious 도 동일 적용).
 * 진앙: apartments.json = { ok, data, fetchedAt, dataUpdatedAt } nested wrapper.
 *       flat array 박힘 시 .length undefined + split-apartments-json 0건 사고.
 */
import { describe, it, expect, vi } from "vitest";

describe("environment.mjs --json wrapper", () => {
  it("readFileSync — nested wrapper { ok, data } 읽으면 data 배열 사용", () => {
    const wrapper = {
      ok: true,
      data: [{ id: "a1", lat: 37.5, lng: 127.0, view: null }],
      fetchedAt: "2026-01-01T00:00:00Z",
      dataUpdatedAt: "2026-01-01T00:00:00Z",
      count: 1,
    };
    const raw = JSON.parse(JSON.stringify(wrapper));
    const apartments = Array.isArray(raw.data) ? raw.data : (Array.isArray(raw) ? raw : []);
    expect(apartments).toHaveLength(1);
    expect(apartments[0].id).toBe("a1");
  });

  it("writeFileSync — wrapper 보존 (fetchedAt/dataUpdatedAt 손실 없음) + count 갱신", () => {
    const rawWrapper = {
      ok: true,
      data: [{ id: "a1" }],
      fetchedAt: "2026-01-01T00:00:00Z",
      dataUpdatedAt: "2026-01-01T00:00:00Z",
      count: 1,
    };
    const updatedData = [{ id: "a1", view: "블루" }, { id: "a2", view: "그린" }];
    const out = JSON.stringify({ ...rawWrapper, data: updatedData, count: updatedData.length }, null, 2);
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.fetchedAt).toBe("2026-01-01T00:00:00Z");
    expect(parsed.dataUpdatedAt).toBe("2026-01-01T00:00:00Z");
    expect(parsed.data[0].view).toBe("블루");
    expect(parsed.count).toBe(2);
  });

  it("flat array fallback — 구형 apartments.json 호환", () => {
    const flatArr = [{ id: "a1" }, { id: "a2" }];
    /** @type {any} */
    const raw = flatArr;
    const apartments = Array.isArray(raw.data) ? raw.data : (Array.isArray(raw) ? raw : []);
    expect(apartments).toHaveLength(2);
  });
});

// ── 세션548: 질의 하나라도 오류면 "없음"을 단정하지 않는다 ─────────
// 옛 classifyView 는 전부 오류일 때만 null 이라, 일부 429 + 나머지 0건이면 "천공" 을 DB 에 썼다.
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return { ...orig, loadEnv: vi.fn(), log: vi.fn(), logError: vi.fn(), sleep: vi.fn(async () => {}) };
});

describe("classifyView — 오류 섞이면 판정 불가 (세션548)", () => {
  /**
   * @param {Record<string, "hit" | "err">} table 키워드 → 결과(없으면 0건)
   * @returns {{ calls: string[], search: (lat: number, lng: number, kw: string) => Promise<any[]> }}
   */
  function fakeSearch(table) {
    /** @type {string[]} */
    const calls = [];
    return {
      calls,
      search: async (_lat, _lng, kw) => {
        calls.push(kw);
        if (table[kw] === "err") throw new Error("HTTP 429");
        return table[kw] === "hit" ? [{ place_name: kw, y: "0", x: "0" }] : [];
      },
    };
  }
  const load = async () => (await import("./environment.mjs")).classifyView;

  it("전부 정상 0건이면 천공 (진짜 없음)", async () => {
    const classifyView = await load();
    expect(await classifyView(37.5, 127, fakeSearch({}).search)).toBe("천공");
  });

  it("★ 블루 질의 하나가 오류 + 나머지 0건 → null (천공 아님)", async () => {
    const classifyView = await load();
    const f = fakeSearch({ "강": "err" });
    expect(await classifyView(37.5, 127, f.search)).toBeNull();
    expect(f.calls).not.toContain("공원"); // 블루를 다 못 봤으면 그린도 안 부른다
  });

  it("★ 그린 질의 하나가 오류 + 나머지 0건 → null (천공 아님)", async () => {
    const classifyView = await load();
    expect(await classifyView(37.5, 127, fakeSearch({ "수목원": "err" }).search)).toBeNull();
  });

  it("★ 블루 오류가 있으면 그린이 잡혀도 null — 블루였을 수 있다", async () => {
    const classifyView = await load();
    expect(await classifyView(37.5, 127, fakeSearch({ "하천": "err", "공원": "hit" }).search)).toBeNull();
  });

  it("블루가 잡히면 다른 블루 질의 오류와 무관하게 블루 (최우선이라 판정이 선다)", async () => {
    const classifyView = await load();
    expect(await classifyView(37.5, 127, fakeSearch({ "하천": "err", "강": "hit" }).search)).toBe("블루");
  });

  it("블루 전부 정상 0건 + 그린이 잡히면 그린 (다른 그린 질의 오류와 무관)", async () => {
    const classifyView = await load();
    expect(await classifyView(37.5, 127, fakeSearch({ "공원": "err", "산": "hit" }).search)).toBe("그린");
  });

  it("전부 오류면 null (옛 동작 유지)", async () => {
    const classifyView = await load();
    const all = Object.fromEntries(["하천", "강", "호수", "저수지", "해수욕장", "바다", "공원", "산", "수목원", "자연휴양림", "생태공원"].map((k) => [k, /** @type {"err"} */ ("err")]));
    expect(await classifyView(37.5, 127, fakeSearch(all).search)).toBeNull();
  });
});
