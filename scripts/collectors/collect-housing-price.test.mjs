// @ts-check
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolveRegion, parseGu, unitPriceManwon, aggregateBySggu, parseCsvLine, rowFromFields, resolveTargetYear, assertHeaders, main } from "./collect-housing-price.mjs";
import { getSupabase, recordCollectorRun } from "./_shared.mjs";

vi.mock("./_shared.mjs", async (importOriginal) => ({
  .../** @type {Record<string, unknown>} */ (await importOriginal()),
  loadEnv: vi.fn(), log: vi.fn(), logError: vi.fn(), getSupabase: vi.fn(), recordCollectorRun: vi.fn(),
}));
vi.mock("./_datago-file.mjs", async (importOriginal) => ({
  .../** @type {Record<string, unknown>} */ (await importOriginal()),
  resolveLatestFile: vi.fn(async () => ({ atchFileId: "FILE_T", fileDetailSn: "1", name: "시험 판" })),
}));

// --- resolveRegion ---
describe("resolveRegion", () => {
  it("정식명 → 약칭 매핑 (서울특별시 → 서울)", () => {
    expect(resolveRegion("서울특별시")).toBe("서울");
    expect(resolveRegion("경기도")).toBe("경기");
    expect(resolveRegion("세종특별자치시")).toBe("세종");
  });

  it("약칭 그대로 통과", () => {
    expect(resolveRegion("서울")).toBe("서울");
    expect(resolveRegion("부산")).toBe("부산");
  });

  it("부분 매칭 (포함 관계)", () => {
    expect(resolveRegion("서울시")).toBe("서울");
  });

  it("null/undefined 입력 → null", () => {
    expect(resolveRegion(null)).toBeNull();
    expect(resolveRegion(undefined)).toBeNull();
    expect(resolveRegion("")).toBeNull();
  });

  it("매칭 불가 → null", () => {
    expect(resolveRegion("외계행성특별시")).toBeNull();
  });
});

// --- parseGu ---
describe("parseGu", () => {
  it("일반 시도 + 시군구 → {region, gu}", () => {
    expect(parseGu("서울특별시", "종로구")).toEqual({ region: "서울", gu: "종로구" });
    expect(parseGu("경기도", "수원시")).toEqual({ region: "경기", gu: "수원시" });
  });

  it("세종 특수 처리 (시군구 무시, gu='세종시')", () => {
    expect(parseGu("세종특별자치시", "")).toEqual({ region: "세종", gu: "세종시" });
    expect(parseGu("세종특별자치시", "임의값")).toEqual({ region: "세종", gu: "세종시" });
  });

  it("region 매칭 실패 → null", () => {
    expect(parseGu("외계행성특별시", "종로구")).toBeNull();
  });

  it("시군구 빈 값 + 세종 외 → null", () => {
    expect(parseGu("서울특별시", "")).toBeNull();
  });
});

// --- unitPriceManwon (한글 키: 공시가격/전용면적) ---
describe("unitPriceManwon", () => {
  it("정상 케이스: 공시가격(원) / 전용면적(㎡) / 10000 = 만원/㎡", () => {
    // 5억원 단지 / 85㎡ → 588.23 만원/㎡
    const result = unitPriceManwon({ "공시가격": "500000000", "전용면적": "85" });
    expect(result).toBeCloseTo(588.23, 1);
  });

  it("작은 단지 케이스", () => {
    // 1억원 / 50㎡ → 200 만원/㎡
    const result = unitPriceManwon({ "공시가격": "100000000", "전용면적": "50" });
    expect(result).toBe(200);
  });

  it("공시가격 0 → null", () => {
    expect(unitPriceManwon({ "공시가격": "0", "전용면적": "85" })).toBeNull();
  });

  it("전용면적 0 또는 음수 → null", () => {
    expect(unitPriceManwon({ "공시가격": "500000000", "전용면적": "0" })).toBeNull();
    expect(unitPriceManwon({ "공시가격": "500000000", "전용면적": "-1" })).toBeNull();
  });

  it("필드 누락 → null", () => {
    expect(unitPriceManwon({})).toBeNull();
    expect(unitPriceManwon({ "공시가격": "500000000" })).toBeNull();
    expect(unitPriceManwon({ "전용면적": "85" })).toBeNull();
  });

  it("숫자 파싱 불가 → null", () => {
    expect(unitPriceManwon({ "공시가격": "abc", "전용면적": "85" })).toBeNull();
  });
});

// --- aggregateBySggu (한글 키: 시도/시군구/공시가격/전용면적) ---
describe("aggregateBySggu", () => {
  it("시군구별 평균 집계", () => {
    const rows = [
      { "시도": "서울특별시", "시군구": "종로구", "공시가격": "500000000", "전용면적": "85" }, // 588.23
      { "시도": "서울특별시", "시군구": "종로구", "공시가격": "600000000", "전용면적": "85" }, // 705.88
      { "시도": "경기도", "시군구": "수원시", "공시가격": "400000000", "전용면적": "100" },    // 400
    ];
    const result = aggregateBySggu(rows);

    const jongno = result.get("서울|종로구");
    expect(jongno).toBeDefined();
    expect(jongno?.avgUnitPrice).toBeCloseTo((588.235 + 705.882) / 2, 1);
    expect(jongno?.sampleCount).toBe(2);

    const suwon = result.get("경기|수원시");
    expect(suwon?.avgUnitPrice).toBe(400);
    expect(suwon?.sampleCount).toBe(1);
  });

  it("parseGu 실패 항목 스킵", () => {
    const rows = [
      { "시도": "외계행성", "시군구": "X", "공시가격": "500000000", "전용면적": "85" },
      { "시도": "서울특별시", "시군구": "종로구", "공시가격": "500000000", "전용면적": "85" },
    ];
    const result = aggregateBySggu(rows);
    expect(result.size).toBe(1);
    expect(result.has("서울|종로구")).toBe(true);
  });

  it("unitPriceManwon null 항목 스킵", () => {
    const rows = [
      { "시도": "서울특별시", "시군구": "종로구", "공시가격": "0", "전용면적": "85" },         // null
      { "시도": "서울특별시", "시군구": "종로구", "공시가격": "500000000", "전용면적": "85" },   // 588.23
    ];
    const result = aggregateBySggu(rows);
    expect(result.get("서울|종로구")?.sampleCount).toBe(1);
  });

  it("빈 입력 → 빈 Map", () => {
    expect(aggregateBySggu([]).size).toBe(0);
  });

  it("세종 특수 케이스", () => {
    const rows = [
      { "시도": "세종특별자치시", "시군구": "", "공시가격": "400000000", "전용면적": "85" },
    ];
    const result = aggregateBySggu(rows);
    expect(result.get("세종|세종시")).toBeDefined();
    expect(result.get("세종|세종시")?.avgUnitPrice).toBeCloseTo(470.59, 1);
  });
});

// --- parseCsvLine (세션 247 W6-C v2 신규) ---
describe("parseCsvLine", () => {
  it("따옴표로 둘러싼 21 컬럼 정상 분해 (따옴표 strip)", () => {
    const line = `"2025","1","1111010100","서울특별시 종로구 자하문로36길 16-14","서울특별시","종로구","","청운동","0","1","0","","청운벽산빌리지","1","111","187.49","926000000","3","1","1","1002135465"`;
    const fields = parseCsvLine(line);
    expect(fields.length).toBe(21);
    expect(fields[4]).toBe("서울특별시");
    expect(fields[5]).toBe("종로구");
    expect(fields[16]).toBe("926000000");
  });

  it("따옴표 없는 라인 (단순 콤마 분해)", () => {
    expect(parseCsvLine("a,b,c")).toEqual(["a", "b", "c"]);
  });

  it("이스케이프된 따옴표 처리", () => {
    const line = `"단지""특수","123"`;
    const fields = parseCsvLine(line);
    expect(fields.length).toBe(2);
    expect(fields[0]).toBe(`단지"특수`);
    expect(fields[1]).toBe("123");
  });
});

// --- rowFromFields (세션 247 W6-C v2 신규) ---
describe("rowFromFields", () => {
  it("headers 와 fields zip", () => {
    const obj = rowFromFields(["시도", "시군구", "공시가격"], ["서울", "종로구", "500000000"]);
    expect(obj).toEqual({ "시도": "서울", "시군구": "종로구", "공시가격": "500000000" });
  });

  it("fields 부족 시 빈 문자열", () => {
    const obj = rowFromFields(["a", "b", "c"], ["1", "2"]);
    expect(obj).toEqual({ "a": "1", "b": "2", "c": "" });
  });
});

// ── 기준연도 · 낡은 파일 가드 (세션 504) ─────────────────────────
//
// 사고 1 — 연도가 1년 밀려 찍혔다. 원본은 "2025.1.1. 기준" 공시가격인데 옛 코드가
// `new Date().getFullYear()` 를 써서 2026년에 돌리면 recorded_at 이 2026-01-01 이 된다.
// 내년 1월에 또 돌면 같은 데이터가 2027-01-01 로 찍혀 시계열이 통째로 어긋난다.
//
// 사고 2 — atchFileId 가 코드에 박혀 있어 새 판이 올라와도 조용히 옛 파일을 받았다. 지금은 매번 포털에서
// 알아내지만(`_datago-file.mjs`), 포털이 옛 판을 주는 경우는 이 가드가 막는다(기준연도 2년 이상 뒤처짐).
describe("resolveTargetYear — CSV 가 말하는 연도를 쓰고, 낡은 파일은 막는다", () => {
  it("CSV 기준연도를 그대로 채택한다 (현재 연도가 아니라)", () => {
    expect(resolveTargetYear(2025, 2026)).toBe(2025);
  });

  it("같은 해 파일도 정상", () => {
    expect(resolveTargetYear(2026, 2026)).toBe(2026);
  });

  it("2년 이상 뒤처지면 실패 — atchFileId 가 낡아 옛 파일을 받는 신호", () => {
    expect(() => resolveTargetYear(2025, 2027)).toThrow(/atchFileId/);
  });

  it("미래 연도는 파싱 오류로 보고 실패", () => {
    expect(() => resolveTargetYear(2028, 2026)).toThrow(/미래/);
  });

  it("기준연도를 못 읽으면 던진다(현재 연도로 어림하지 않는다)", () => {
    expect(() => resolveTargetYear(null, 2026)).toThrow(/읽지 못/);
  });
});

// 위 순수함수 테스트만으로는 **호출부가 옛날로 되돌아가는 것**을 못 잡는다
// (함수는 멀쩡한데 main 이 다시 `new Date().getFullYear()` 를 쓰면 연도는 또 밀린다).
// ⚠️ 좌변까지 고정 — 부분 문자열만 찾으면 선언부·주석에도 걸려 껍데기가 된다
//    (.claude/rules/meta/guards-must-be-mutation-tested.md §"소스 grep 가드").
describe("collect-housing-price — 기준연도 배선이 main 에 박혀 있다", () => {
  const src = readFileSync("scripts/collectors/collect-housing-price.mjs", "utf-8");

  it("스트리밍 루프에서 CSV 기준연도를 잡는다", () => {
    expect(src).toMatch(/let csvBaseYear = null;/);
    expect(src).toMatch(/const y = Number\(String\(row\["기준연도"\] \?\? ""\)\.trim\(\)\);/);
  });

  it("recorded_at 을 CSV 기준연도로 만든다 (현재 연도 직접 사용 아님)", () => {
    expect(src).toMatch(/const targetYear = resolveTargetYear\(csvBaseYear, new Date\(\)\.getFullYear\(\)\);/);
  });
});

describe("collect-housing-price — 지금 올라와 있는 판을 받는다", () => {
  const code = readFileSync("scripts/collectors/collect-housing-price.mjs", "utf-8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("알아낸 파일 번호가 받기 주소까지 이어진다", () => {
    expect(code).toMatch(/const PUBLIC_DATA_PK = "3073746";/);
    expect(code).toMatch(/const file = await resolveLatestFile\(PUBLIC_DATA_PK\);/);
    expect(code).toMatch(/of streamRows\(fileDownloadUrl\(file\)\)\)/);
    expect(code).toMatch(/await fetch\(url, \{/);
  });

  it("박아 둔 파일 번호가 없다(못 알아냈을 때 돌아갈 옛 번호도 없다)", () => {
    expect(code).not.toMatch(/FILE_\d+/);
  });
});

describe("assertHeaders — 칸 이름이 바뀐 새 판은 첫 줄에서 멈춘다", () => {
  // 2026-01-01 판 CSV 첫 줄 그대로
  const REAL = "기준연도,기준월,법정동코드,도로명주소,시도,시군구,읍면,동리,특수지코드,본번,부번,특수지명,단지명,동명,호명,전용면적,공시가격,단지코드,동코드,호코드,건축물대장PK".split(",");

  it("실제 헤더는 통과", () => {
    expect(() => assertHeaders(REAL)).not.toThrow();
  });

  it.each(["기준연도", "시도", "시군구", "전용면적", "공시가격"])("%s 칸이 없으면 던진다", (name) => {
    expect(() => assertHeaders(REAL.filter(h => h !== name))).toThrow(new RegExp(name));
  });

  it("스트리밍이 첫 줄에서 부른다", () => {
    const src = readFileSync("scripts/collectors/collect-housing-price.mjs", "utf-8");
    expect(src).toMatch(/headers = fields\.map\([^\n]+\r?\n\s+assertHeaders\(headers\);/);
  });
});

// ── 받은 파일 → 저장까지 실제로 돌린다 (바깥 호출·DB 는 가짜) ─────────────────
/**
 * 압축 안 한(stored) zip. 이름·크기만 있으면 unzipper 가 읽는다.
 * @param {Array<[string, string]>} files
 */
function makeZip(files) {
  /** @type {Buffer[]} */ const locals = [];
  /** @type {Buffer[]} */ const centrals = [];
  let offset = 0;
  for (const [name, text] of files) {
    const n = Buffer.from(name), d = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(d.length, 18); local.writeUInt32LE(d.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(d.length, 20); central.writeUInt32LE(d.length, 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, d); centrals.push(central, n);
    offset += 30 + n.length + d.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

describe("main — 이상한 판은 저장 0, 정상 판은 그대로 저장", () => {
  const YEAR = String(new Date().getFullYear());
  /**
   * 시군구 count 곳 · 1행씩. 기본 단가 = 146,200,000원 / 85㎡ = 172만원/㎡ (2026년 판 중앙값).
   * @param {number} count
   * @param {{ price?: string, year?: (i: number) => string }} [o]
   */
  const csv = (count, { price = "146200000", year = () => YEAR } = {}) =>
    ['"기준연도","시도","시군구","전용면적","공시가격"',
      ...Array.from({ length: count }, (_, i) => `"${year(i)}","서울특별시","시험${i}구","85","${price}"`)].join("\r\n");

  /** @type {Array<Record<string, any>>} */
  let writes = [];
  /** @param {Array<[string, string]>} files @param {string[]} [args] */
  const run = (files, args = []) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(makeZip(files))));
    vi.spyOn(process, "argv", "get").mockReturnValue(["node", "x", ...args]);
    return main();
  };
  beforeEach(() => {
    writes = [];
    vi.mocked(recordCollectorRun).mockClear();
    vi.mocked(getSupabase).mockReturnValue(/** @type {any} */ ({
      from: () => ({
        update: (/** @type {any} */ v) => {
          /** @type {Record<string, any>} */ const w = { ...v };
          const q = { eq: (/** @type {string} */ k, /** @type {string} */ x) => { w[k] = x; return q; }, select: async () => { writes.push(w); return { data: [{ id: 1 }], error: null }; } };
          return q;
        },
      }),
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("정상 252곳은 252건 저장하고 성공으로 남긴다", async () => {
    await run([["d.csv", csv(252)]]);
    expect(writes).toHaveLength(252);
    expect(writes[0]).toEqual({ housing_price: 172, region: "서울", gu: "시험0구", recorded_at: `${YEAR}-01-01` });
    expect(recordCollectorRun).toHaveBeenCalledWith("housing-price", expect.objectContaining({ ok: 252, fail: 0 }));
  });

  it("압축 안에 작은 샘플 CSV 가 앞에 있어도 큰 CSV 를 고른다", async () => {
    await run([["sample.csv", csv(210, { price: "85000000" })], ["d.csv", csv(252)]]);
    expect(writes).toHaveLength(252);
    expect(writes[0].housing_price).toBe(172);
  });

  it.each(/** @type {Array<[string, string, RegExp]>} */ ([
    ["기준연도를 못 읽음", csv(252, { year: () => `${YEAR}년` }), /기준연도를 읽지 못/],
    ["기준연도 2종", csv(252, { year: i => (i < 251 ? YEAR : String(Number(YEAR) - 1)) }), /기준연도가 여러 가지/],
    ["시군구 199곳", csv(199), /199곳뿐/],
    ["머리줄만", csv(0), /기준연도를 읽지 못/],
    ["쉼표 든 금액", csv(252, { price: "146,200,000" }), /중앙값/],
    ["천원 단위", csv(252, { price: "146200" }), /중앙값/],
    ["중앙값 2000 초과", csv(252, { price: "1700850000" }), /중앙값/],
  ]))("%s → 던지고 저장 0 · 성공 기록 0", async (_name, text, message) => {
    await expect(run([["d.csv", text]])).rejects.toThrow(message);
    expect(writes).toHaveLength(0);
    expect(recordCollectorRun).not.toHaveBeenCalled();
  });

  it("선 바로 안쪽(200곳 · 중앙값 50)은 저장한다", async () => {
    await run([["d.csv", csv(200, { price: "42500000" })]]);
    expect(writes).toHaveLength(200);
  });

  it("미리보기는 숫자를 찍은 뒤 같은 검사에 걸리고, 정상 판이면 저장 없이 끝난다", async () => {
    const print = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(run([["d.csv", csv(199)]], ["--dry-run"])).rejects.toThrow(/199곳뿐/);
    expect(print.mock.calls.flat().join("\n")).toContain("172 만원/㎡");
    await run([["d.csv", csv(252)]], ["--dry-run"]);
    expect(writes).toHaveLength(0);
  });
});

it("실패하면 exit 1 로 끝난다(러너가 이 값으로 알린다)", () => {
  // 안내 페이지가 점검 화면인 상황 — 첫 호출에서 던져 바깥 호출도 저장도 없다.
  const stub = `data:text/javascript,${encodeURIComponent('globalThis.fetch = async () => new Response("<html>점검 중</html>");')}`;
  const r = spawnSync(process.execPath, ["--import", stub, "scripts/collectors/collect-housing-price.mjs", "--dry-run"], { encoding: "utf8" });
  expect(r.stderr + r.stdout).toMatch(/publicDataDetailPk/);
  expect(r.status).toBe(1);
}, 60_000);
