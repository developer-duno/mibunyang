// @ts-check
/**
 * 어린이집 창구 전용 번호 · 주소로 구 확인 — 순수 함수 + 두 수집기 main 을 끝까지 돌린다(외부 호출·DB 쓰기 0).
 * 번호·건수·주소 꼴은 2026-12-26 창구 실측(021·030)과 2026-12-22 회차에 저장된 응답에서 가져왔다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({
  /** @type {Record<string, Array<[string, string]> | Error | string>} 번호 → [시설번호, 주소] · 오류 · 결과코드 */ answers: {},
  /** @type {string[]} */ asked: [],
  /** @type {any[]} */ regions: [],
  /** @type {Array<{ id: number, childcare: any }>} */ saved: [],
  /** @type {any[]} */ quota: [],
  /** @type {any[]} */ runs: [],
}));

vi.stubEnv("CHILDCARE_API_KEY", "test-key");
vi.stubEnv("CHILDCARE_BASIC_API_KEY", "test-key");
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  const update = (/** @type {any} */ v) => ({
    eq: (/** @type {string} */ _c, /** @type {number} */ id) => {
      h.saved.push({ id, childcare: v.childcare });
      const res = Promise.resolve({ error: null, status: 204 });
      return Object.assign(res, { abortSignal: () => res });
    },
  });
  const sb = { from: () => ({ update, insert: () => { throw new Error("새 행을 만들면 안 된다"); } }) };
  return {
    ...orig,
    loadEnv: () => {},
    getSupabase: () => sb,
    getMibuyangSupabase: () => sb,
    selectAll: async () => h.regions,
    sleep: async () => {},
    fetchWithRetry: async (/** @type {string} */ url) => {
      const code = /arcode=(\d+)/.exec(url)?.[1] ?? "";
      h.asked.push(code);
      const a = h.answers[code];
      if (a instanceof Error) throw a;
      if (!a || typeof a === "string") return new Response(`<response><resultCode>${a ?? "INFO-200"}</resultCode></response>`);
      return new Response(`<response>${a.map(([s, addr]) => `<item><stcode>${s}</stcode><crname>${s}</crname><craddr>${addr}</craddr><crcapat>10</crcapat><la>37.1</la><lo>127.1</lo><crtypename>가정</crtypename></item>`).join("")}</response>`);
    },
    recordApiQuota: async (/** @type {any[]} */ ...a) => { h.quota.push(a); },
    recordCollectorRun: async (/** @type {any[]} */ ...a) => { h.runs.push(a); },
  };
});

const { childcareArcode, childcareCityArcode, isExpectedZero, parseAddressGu, addressFit, assignByAddress } = await import("./_childcare-arcode.mjs");
const { GU_LAWD_MAP } = await import("./_shared.mjs");
const { listAllSgg, main: infoMain } = await import("./childcare-info.mjs");
const { resolveArcode, main: detailMain } = await import("./childcare-detail.mjs");

/** @param {string} gu */
const listed = (gu) => listAllSgg().filter((s) => s.gu === gu).map((s) => [s.region, s.arcode]);
/** @param {Array<[string, string]>} a */
const items = (a) => a.map(([stcode, craddr]) => ({ stcode, craddr }));

describe("창구 전용 번호 — 목록(021)과 상세(030)가 같은 번호로 묻는다", () => {
  it.each([
    ["경기", "여주시", "41730"],
    ["충남", "당진시", "44830"],
    ["충남", "천안시 서북구", "44132"],
    ["경북", "포항시 남구", "47110"],
    ["경북", "포항시 북구", "47110"],
    ["대구", "군위군", "27720"],
  ])("%s %s → %s", (region, gu, code) => {
    expect(listed(gu)).toEqual([[region, code]]);
    expect(resolveArcode(region, gu)).toBe(code);
  });

  it("★ 용인 기흥구 41462 · 수지구 41463 — 두 구를 바꿔 담지 않는다", () => {
    expect(listed("용인시 기흥구")).toEqual([["경기", "41462"]]);
    expect(listed("용인시 수지구")).toEqual([["경기", "41463"]]);
    expect(resolveArcode("경기", "용인시 기흥구")).toBe("41462");
    expect(resolveArcode("경기", "용인시 수지구")).toBe("41463");
  });

  it("공용 GU_LAWD_MAP 은 그대로다(실거래가 쓴다) · 나머지 시군구도 표준 코드 그대로", () => {
    expect(GU_LAWD_MAP["경기"]["여주시"]).toBe("41670");
    expect(GU_LAWD_MAP["충남"]["당진시"]).toBe("44270");
    expect(GU_LAWD_MAP["경기"]["용인시 기흥구"]).toBe("41463");
    expect(listed("천안시 동남구")).toEqual([["충남", "44131"]]);
    expect(childcareArcode("경기", "파주시")).toBeNull();
    expect(listAllSgg()).toHaveLength(Object.values(GU_LAWD_MAP).flatMap((m) => Object.keys(m)).length);
  });

  it("시 전체 번호 — 표에 시가 있는 구만", () => {
    expect(childcareCityArcode("경기", "수원시 권선구")).toBe("41110");
    expect(childcareCityArcode("경기", "수원시")).toBeNull();
    expect(childcareCityArcode("충남", "천안시 서북구")).toBeNull();
    expect(childcareCityArcode("경기", null)).toBeNull();
  });
});

describe("addressFit — 응답 주소가 물은 구의 것인가", () => {
  it("맞음 — 붙여 쓴 주소·옛 군 이름·구가 있는 시의 시 전체 행 포함", () => {
    expect(addressFit("용인시 수지구", "경기도 용인시 수지구 풍덕천로 1")).toBe("match");
    expect(addressFit("창원시 마산회원구", "경상남도 창원시마산회원구 내서읍 1")).toBe("match");
    expect(addressFit("여주시", "경기 여주군 여주읍 1")).toBe("match");
    expect(addressFit("용인시", "경기도 용인시 처인구 1")).toBe("match");
    expect(addressFit("군위군", "대구광역시 군위군 군위읍 1")).toBe("match");
    expect(addressFit("양구군", "강원특별자치도 양구군 양구읍 1")).toBe("match");
    expect(addressFit("구로구", "서울특별시 구로구 시흥대로 1")).toBe("match");
  });
  it("다른 곳", () => {
    expect(addressFit("용인시 기흥구", "경기도 용인시 수지구 풍덕천로 1")).toBe("other");
    expect(addressFit("고양시 덕양구", "경기도 파주시 1")).toBe("other");
    expect(addressFit("여주시", "경기도 이천시 부발읍 1")).toBe("other");
    expect(addressFit("남구", "대구광역시 북구 1")).toBe("other");
  });
  it("알 수 없음 — 빈 주소 · 구 이름 없음 · 세종", () => {
    expect(addressFit("성남시 분당구", "")).toBe("unknown");
    expect(addressFit("부천시 원미구", "경기도 부천시 부흥로 1")).toBe("unknown");
    expect(addressFit("세종시", "세종특별자치시 도움3로 160")).toBe("unknown");
    expect(parseAddressGu(null)).toEqual({ city: null, district: null });
  });
});

describe("isExpectedZero — 경고에서 빼는 0건", () => {
  it("증평·계룡·고양시·제주·없어진 인천 구만 참", () => {
    const zero = listAllSgg().filter((s) => isExpectedZero(s.region, s.gu)).map((s) => `${s.region} ${s.gu}`);
    expect(zero.sort()).toEqual(["경기 고양시", "인천 동구", "인천 서구", "인천 중구", "제주 서귀포시", "제주 제주시", "충남 계룡시", "충북 증평군"].sort());
  });
});

describe("assignByAddress — 한 시설은 구 하나에만", () => {
  /** @param {ReturnType<typeof assignByAddress>} rows */
  const view = (rows) => Object.fromEntries(rows.map((r) => [r.gu, r.items.map((i) => i.stcode)]));

  it("★ 포항: 한 번호가 두 구를 섞어 줘도 주소로 갈린다 · 구 이름 없는 시설은 어디에도 안 담고 센다", () => {
    const mixed = items([["N1", "경상북도 포항시 북구 흥해읍 1"], ["S1", "경상북도 포항시 남구 오천읍 1"], ["U1", "경상북도 포항시 1"]]);
    const rows = assignByAddress([
      { region: "경북", gu: "포항시 남구", arcode: "47110", items: mixed },
      { region: "경북", gu: "포항시 북구", arcode: "47110", items: mixed },
    ]);
    expect(view(rows)).toEqual({ "포항시 남구": ["S1"], "포항시 북구": ["N1"] });
    expect(rows.map((r) => [r.mismatched, r.unplaced])).toEqual([[0, 1], [0, 1]]);
  });

  it("★ 시 전체 번호에만 있는 시설을 주소대로 구에 더한다 — 겹침 0, 시 행은 그대로", () => {
    const rows = assignByAddress([
      { region: "경기", gu: "수원시", arcode: "41110", items: items([["C1", "경기도 수원시 권선구 1"], ["C2", "경기도 수원시 장안구 1"], ["D9", "경기도 수원시 장안구 2"], ["C3", "경기도 수원시 1"]]) },
      { region: "경기", gu: "수원시 장안구", arcode: "41111", items: items([["J1", "경기도 수원시 장안구 3"]]) },
      { region: "경기", gu: "수원시 권선구", arcode: "41113", items: items([["K1", "경기도 수원시 권선구 3"], ["D9", ""]]) },
    ]);
    // D9 는 권선구 제 번호가 준 것이라 권선구에만 — 시 응답의 장안구 주소로 또 들어가지 않는다
    expect(view(rows)).toEqual({ 수원시: ["C1", "C2", "D9", "C3"], "수원시 장안구": ["J1", "C2"], "수원시 권선구": ["K1", "D9", "C1"] });
    const perGu = rows.filter((r) => r.gu.includes(" ")).flatMap((r) => r.items.map((i) => i.stcode));
    expect(new Set(perGu).size).toBe(perGu.length);
  });

  it("두 구의 제 번호가 주소 없는 같은 시설을 주면 먼저 온 구에만 담는다", () => {
    const rows = assignByAddress([
      { region: "경기", gu: "부천시 원미구", arcode: "41192", items: items([["X1", ""]]) },
      { region: "경기", gu: "부천시 소사구", arcode: "41194", items: items([["X1", ""], ["X2", "경기도 부천시 소사구 1"]]) },
    ]);
    expect(view(rows)).toEqual({ "부천시 원미구": ["X1"], "부천시 소사구": ["X2"] });
  });

  it("★ 제 번호가 옆 구 자료를 주면 담지 않고 센다", () => {
    const [row] = assignByAddress([{ region: "경기", gu: "용인시 기흥구", arcode: "41463", items: items([["G1", "경기도 용인시 수지구 1"], ["G2", "경기도 용인시 수지구 2"]]) }]);
    expect(row).toMatchObject({ items: [], mismatched: 2 });
  });
});

describe("수집기 main 을 끝까지", () => {
  /** @type {string[]} */
  let logs = [];
  const row = (/** @type {number} */ id, /** @type {string} */ region, /** @type {string} */ gu, /** @type {string[]} */ st = []) => ({
    id, region, gu, recorded_at: "2026-12-01", childcare: st.length ? { count: st.length, facilities: st.map((s) => ({ stcode: s, crname: s })) } : null,
  });
  const savedCodes = () => Object.fromEntries(h.saved.map((s) => [s.id, s.childcare.facilities.map((/** @type {any} */ f) => f.stcode)]));
  const warns = () => logs.filter((l) => l.startsWith("[warn]")).join("\n");
  /** @type {any} */
  let exit;

  beforeEach(() => {
    h.answers = {}; h.asked = []; h.regions = []; h.saved = []; h.quota = []; h.runs = []; logs = [];
    exit = vi.spyOn(process, "exit").mockImplementation(/** @type {any} */ (() => undefined));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation((m) => { logs.push(String(m)); });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("★ 목록: 여주·포항·군위가 제 행에 저장되고, 같은 번호는 한 번만 부르며, 뜻밖의 0건만 경고한다", async () => {
    h.answers = {
      41730: [["Y1", "경기도 여주시 1"]],
      47110: [["N1", "경상북도 포항시 북구 1"], ["S1", "경상북도 포항시 남구 1"]],
      27720: [["W1", "대구광역시 군위군 군위읍 1"]],
      41463: [["J1", "경기도 용인시 수지구 1"]],
      41460: [["C9", "경기도 용인시 처인구 1"]],
    };
    h.regions = [row(1, "경기", "여주시"), row(2, "경북", "포항시 남구"), row(3, "경북", "포항시 북구"), row(4, "대구", "군위군"), row(5, "경기", "용인시 수지구"), row(6, "경기", "용인시 기흥구"), row(11, "경기", "용인시")];
    await infoMain();
    expect(savedCodes()).toEqual({ 1: ["Y1"], 2: ["S1"], 3: ["N1"], 4: ["W1"], 5: ["J1"], 11: ["C9"] });
    expect(h.asked.filter((c) => c === "47110")).toHaveLength(1);
    expect(h.asked).not.toContain("41670");
    expect(h.quota[0]).toEqual(["childcare-info", "CHILDCARE_API_KEY", h.asked.length]);
    expect(warns()).toContain("충남 당진시 (44830): 담을 것이 0건");
    expect(warns()).toContain("경기 용인시 기흥구 (41462): 담을 것이 0건");
    expect(warns()).not.toMatch(/여주시|증평군|계룡시|제주|인천 중구|경기 고양시 \(/);
    expect(exit).not.toHaveBeenCalled(); // 경고는 회차를 실패로 만들지 않는다
  });

  it("★ 목록: 창구가 옆 구 자료를 주면 저장하지 않고 경고한다", async () => {
    h.answers = { 41462: [["J1", "경기도 용인시 수지구 1"]] };
    h.regions = [row(6, "경기", "용인시 기흥구")];
    await infoMain();
    expect(h.saved).toEqual([]);
    expect(warns()).toContain("경기 용인시 기흥구 (41462): 주소가 다른 시군구인 1건 — 저장 안 함");
  });

  it("★ 목록: 시 전체 번호가 실패하면 그 시의 구는 저장하지 않는다(줄어든 목록으로 덮지 않음)", async () => {
    h.answers = { 41110: new Error("fetch failed"), 41113: [["K1", "경기도 수원시 권선구 1"]], 41730: [["Y1", "경기도 여주시 1"]] };
    h.regions = [row(1, "경기", "여주시"), row(7, "경기", "수원시 권선구", ["K1", "C1"])];
    await infoMain();
    expect(savedCodes()).toEqual({ 1: ["Y1"] });
    expect(warns()).toContain("경기 수원시 권선구 (41113): 시 전체 번호 호출 실패");
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("★ 목록: 구 번호가 0건이거나 옆 구 자료만 주면 시 전체 번호 몫만으로 옛 목록을 덮지 않는다", async () => {
    h.answers = {
      41110: [["C1", "경기도 수원시 권선구 1"], ["C2", "경기도 수원시 팔달구 1"], ["C3", "경기도 수원시 장안구 1"]],
      41115: [["J9", "경기도 수원시 장안구 9"]], // 팔달구 번호가 장안구 자료를 준다
      41111: [["J1", "경기도 수원시 장안구 2"]],
    };
    h.regions = [row(7, "경기", "수원시 권선구", ["K1", "K2"]), row(8, "경기", "수원시 팔달구", ["P1"]), row(9, "경기", "수원시 장안구", ["J1"]), row(11, "경기", "수원시")];
    await infoMain();
    expect(savedCodes()).toEqual({ 9: ["J1", "C3"], 11: ["C1", "C2", "C3"] });
    expect(warns()).toContain("경기 수원시 권선구 (41113): 담을 것이 0건");
    expect(warns()).toContain("경기 수원시 팔달구 (41115): 담을 것이 0건");
  });

  it.each([
    ["0건", undefined],
    ["주소에 구 이름 없음", /** @type {Array<[string, string]>} */ ([["C1", "경기도 수원시 1"], ["C2", ""]])],
  ])("★ 목록: 시 전체 번호 응답이 %s 이면 실패와 같게 그 시의 구를 저장하지 않는다", async (why, city) => {
    if (city) h.answers[41110] = city;
    h.answers[41113] = [["K1", "경기도 수원시 권선구 1"]];
    h.answers[41281] = [["D1", "경기도 고양시 덕양구 1"]]; // 고양시 번호는 원래 0건이라 그대로 저장한다
    h.regions = [row(7, "경기", "수원시 권선구", ["K1", "C1"]), row(10, "경기", "고양시 덕양구"), row(11, "경기", "수원시")];
    await infoMain();
    expect(savedCodes()).toEqual({ 10: ["D1"], ...(city ? { 11: ["C1", "C2"] } : {}) }); // 시 전체 행은 응답 그대로
    expect(warns()).toContain(`경기 수원시 권선구 (41113): 시 전체 번호 ${why}`);
  });

  it("★ 상세: 시 전체 번호만 실패하면 제 번호 상세는 저장하고 경고하며, 그 번호를 구마다 다시 부르지 않는다", async () => {
    // 여섯 구 — 시 번호 실패를 구의 실패로 세면 연속 5곳에서 회차가 멈춘다
    const gus = /** @type {const} */ ([["수원시 장안구", 41111, 41110], ["수원시 권선구", 41113, 41110], ["수원시 팔달구", 41115, 41110], ["수원시 영통구", 41117, 41110], ["안양시 만안구", 41171, 41170], ["안양시 동안구", 41173, 41170]]);
    gus.forEach(([gu, code, city], i) => {
      h.answers[code] = [[`G${i}`, `경기도 ${gu} 1`]];
      h.answers[city] = new Error("fetch failed");
      h.regions.push(row(i + 1, "경기", gu, [`G${i}`]));
    });
    await detailMain();
    expect(h.saved.map((s) => s.id).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    for (const s of h.saved) expect(s.childcare.facilities[0].la).toBe("37.1");
    expect(h.asked.filter((c) => c === "41110" || c === "41170").sort()).toEqual(["41110", "41170"]);
    expect(warns()).toMatch(/수원시 .*\(41110\).*fetch failed/);
    expect(h.runs[0][1]).toMatchObject({ status: "success", errorMessage: null });
    expect(exit).not.toHaveBeenCalled();
  });

  it("상세: 시 전체 행이 먼저 실패했으면 구에서 그 번호를 또 부르지 않는다", async () => {
    h.answers = { 41110: new Error("fetch failed"), 41113: [["K1", "경기도 수원시 권선구 1"]] };
    h.regions = [row(9, "경기", "수원시", ["C1"]), row(7, "경기", "수원시 권선구", ["K1"])];
    await detailMain();
    expect(h.asked).toEqual(["41110", "41113"]);
    expect(savedCodes()).toEqual({ 7: ["K1"] });
  });

  it.each([
    ["제 번호", { 41113: "INFO-300" }, ["41113"]],
    ["시 전체 번호", { 41113: [["K1", "경기도 수원시 권선구 1"]], 41110: "INFO-300" }, ["41113", "41110"]],
  ])("★ 상세: %s에서 한도 초과(INFO-300)가 오면 거기서 멈추고 failure", async (_where, answers, asked) => {
    h.answers = { ...(/** @type {any} */ (answers)), 41730: [["Y1", "경기도 여주시 1"]] };
    h.regions = [row(9, "경기", "수원시 권선구", ["K1"]), row(1, "경기", "여주시", ["Y1"])];
    await detailMain();
    expect(h.asked).toEqual(asked);
    expect(h.saved).toEqual([]);
    expect(h.runs[0][1]).toMatchObject({ status: "failure", errorMessage: expect.stringContaining("INFO-300") });
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("★ 상세: 시 전체 번호에서 온 시설에도 좌표가 붙고, 시 번호는 한 번만 부른다", async () => {
    h.answers = { 41110: [["C1", "경기도 수원시 권선구 1"], ["C2", "경기도 수원시 장안구 1"]], 41111: [["J1", "경기도 수원시 장안구 1"]], 41113: [["K1", "경기도 수원시 권선구 1"]] };
    h.regions = [row(7, "경기", "수원시 권선구", ["K1", "C1"]), row(8, "경기", "수원시 장안구", ["J1", "C2"]), row(9, "경기", "수원시", ["C1", "C2"])];
    await detailMain();
    expect(h.saved).toHaveLength(3);
    for (const s of h.saved) for (const f of s.childcare.facilities) expect(f.la, `${s.id} ${f.stcode}`).toBe("37.1");
    expect(savedCodes()[7]).toEqual(["K1", "C1"]); // 시설을 더하거나 빼지 않는다
    expect(h.asked.slice().sort()).toEqual(["41110", "41111", "41113"]);
    expect(h.quota[0]).toEqual(["childcare-detail", "CHILDCARE_BASIC_API_KEY", 3]);
  });

  it("상세: 한도 기록은 시군구 수가 아니라 실제 호출 수다", async () => {
    h.answers = { 41110: [["C1", "경기도 수원시 권선구 1"]], 41113: [["K1", "경기도 수원시 권선구 1"]] };
    h.regions = [row(7, "경기", "수원시 권선구", ["K1", "C1"])];
    await detailMain();
    expect(h.quota[0]).toEqual(["childcare-detail", "CHILDCARE_BASIC_API_KEY", 2]);
  });
});
