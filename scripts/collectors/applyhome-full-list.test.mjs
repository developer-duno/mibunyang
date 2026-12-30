// @ts-check
/**
 * 청약홈 전수 목록 받기 — 덜 받은 채 success 로 끝나지 않는지(그집얼마 세션570).
 * 씨앗·상세·경쟁률·잔여세대 네 수집기의 진짜 받기 함수를 가짜 fetch 로 돌린다(외부 호출 0).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return { ...orig, loadEnv: vi.fn(), log: vi.fn(), logError: vi.fn() };
});

const { fetchRemndrList } = await import("./collect-applyhome-seed.mjs");
const detail = await import("./collect-applyhome-detail.mjs");
const rate = await import("./collect-applyhome.mjs");
const remndr = await import("./collect-applyhome-remndr.mjs");

/** @type {string[]} 부른 page 번호 */
let pages = [];
/**
 * 쪽마다 정한 본문을 200 으로 준다. 정한 쪽을 넘겨 부르면 터진다.
 * @param {unknown[]} bodies
 */
const serve = (...bodies) => vi.stubGlobal("fetch", async (/** @type {string} */ u) => {
  const page = new URL(u).searchParams.get("page") ?? "";
  pages.push(page);
  if (Number(page) > bodies.length) throw new Error(`정하지 않은 ${page}쪽을 불렀다`);
  return new Response(JSON.stringify(bodies[Number(page) - 1]));
});
/**
 * @param {number} n
 * @param {number} [from]
 */
const list = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ HOUSE_MANAGE_NO: from + i }));

beforeEach(() => { pages = []; });
afterEach(() => { vi.unstubAllGlobals(); });

describe.each([
  ["씨앗", () => fetchRemndrList()],
  ["상세·평형", () => detail.fetchAllPages("getAPTLttotPblancMdl")],
  ["경쟁률", () => rate.fetchAllPages()],
  ["잔여세대 평형·취소후재공급", () => remndr.fetchAllPages("https://odcloud.test", "getRemndrLttotPblancMdl", { interrupted: () => false })],
])("%s 목록 받기", (_name, fetchAll) => {
  it("정상 두 쪽 → 예전과 같이 차례대로 전부", async () => {
    serve({ data: list(1000), totalCount: 1787 }, { data: list(787, 1000), totalCount: 1787 });
    expect(await fetchAll()).toEqual(list(1787));
    expect(pages).toEqual(["1", "2"]);
  });

  it("꼭 1000건이면 한 쪽에서 끝난다(빈 둘째 쪽을 부르지 않는다)", async () => {
    serve({ data: list(1000), totalCount: 1000 });
    expect(await fetchAll()).toHaveLength(1000);
    expect(pages).toEqual(["1"]);
  });

  it("★ 200 + 0건 / 전체 0 → 던진다 (12-23 00:17 회차)", async () => {
    serve({ data: [], totalCount: 0 });
    await expect(fetchAll()).rejects.toThrow("받은 0건 / 전체 0건");
  });

  it.each([["빈", 0], ["덜 찬", 300]])("★ 둘째 쪽이 %s 채 끝나면 던진다", async (_n, n) => {
    serve({ data: list(1000), totalCount: 1787 }, { data: list(n, 1000), totalCount: 1787 });
    await expect(fetchAll()).rejects.toThrow(`받은 ${1000 + n}건 / 전체 1787건`);
  });

  it.each([
    ["data 없음(오류 본문)", { code: -401, msg: "x" }],
    ["data 가 목록이 아님", { data: {}, totalCount: 5 }],
    ["본문이 null", null],
  ])("★ %s → 던진다", async (_n, body) => {
    serve(body);
    await expect(fetchAll()).rejects.toThrow("data 목록이 없음");
  });

  it("★ 전체 수가 없으면 다 받았는지 모른다 → 던진다", async () => {
    serve({ data: list(5) });
    await expect(fetchAll()).rejects.toThrow("받은 5건 / 전체 undefined건");
  });
});
