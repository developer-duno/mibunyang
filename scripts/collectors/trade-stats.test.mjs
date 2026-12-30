// @ts-check
/**
 * trade-stats.mjs 테스트 — 거래 통계 순수 함수 검증
 *
 * 대상: median, monthsAgo, groupByArea
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

// _shared.mjs 모킹 — 외부 호출 차단
vi.mock("./_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return {
    ...orig,
    loadEnv: vi.fn(),
    getSupabase: vi.fn(),
    getMibuyangSupabase: vi.fn(),
    log: vi.fn(),
    logError: vi.fn(),
    recordCollectorRun: vi.fn(),
  };
});

const { median, monthsAgo, groupByArea, statsKey, fetchAll, buildLatestPriceMap } = await import("./trade-stats.mjs");
const { REGION_MAP } = await import("./_shared.mjs");

// ── 팩토리 ───────────────────────────────────────────────────
/** 거래 데이터 팩토리
 * @param {number} area
 * @param {number} price
 */
function makeTrade(area, price) {
  return { area, price };
}

// ── median ────────────────────────────────────────────────────
describe("median", () => {
  it("빈 배열 → null", () => {
    expect(median([])).toBeNull();
  });

  it("단일 요소 → 그대로 반환", () => {
    expect(median([42])).toBe(42);
  });

  it("홀수 개 → 중앙값", () => {
    // [1, 3, 5] → 정렬 후 중앙 = 3
    expect(median([5, 1, 3])).toBe(3);
  });

  it("짝수 개 → 두 중앙값의 평균 (반올림)", () => {
    // [10, 20, 30, 40] → (20+30)/2 = 25
    expect(median([40, 10, 30, 20])).toBe(25);
  });

  it("짝수 개 홀수 합 → 반올림", () => {
    // [1, 2] → (1+2)/2 = 1.5 → Math.round = 2
    expect(median([1, 2])).toBe(2);
  });

  it("중복값 처리", () => {
    // [5, 5, 5] → 5
    expect(median([5, 5, 5])).toBe(5);
  });

  it("원본 배열을 변경하지 않음 (정렬 안전성)", () => {
    const arr = [3, 1, 2];
    median(arr);
    expect(arr).toEqual([3, 1, 2]);
  });

  it("음수값 포함", () => {
    // [-10, -5, 0, 5, 10] → 0
    expect(median([-10, 10, 0, -5, 5])).toBe(0);
  });
});

// ── monthsAgo ─────────────────────────────────────────────────
describe("monthsAgo", () => {
  it("0개월 전 → 오늘 날짜 (YYYY-MM-DD)", () => {
    const result = monthsAgo(0);
    // ISO 날짜 형식 확인
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const today = new Date().toISOString().slice(0, 10);
    expect(result).toBe(today);
  });

  it("12개월 전 → 약 1년 전", () => {
    const result = monthsAgo(12);
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const d = new Date();
    d.setMonth(d.getMonth() - 12);
    expect(result).toBe(d.toISOString().slice(0, 10));
  });

  it("6개월 전 → 정확한 월 계산", () => {
    const result = monthsAgo(6);
    const d = new Date();
    d.setMonth(d.getMonth() - 6);
    expect(result).toBe(d.toISOString().slice(0, 10));
  });

  it("반환값 길이 10 (YYYY-MM-DD)", () => {
    expect(monthsAgo(3).length).toBe(10);
  });
});

// ── groupByArea ───────────────────────────────────────────────
describe("groupByArea", () => {
  it("빈 배열 → 빈 배열", () => {
    expect(groupByArea([])).toEqual([]);
  });

  it("단일 거래 → 하나의 버킷 (min=avg=max)", () => {
    const result = groupByArea([makeTrade(84, 50000)]);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      area: 85,  // Math.round(84/5)*5 = 85
      min: 50000,
      avg: 50000,
      max: 50000,
      count: 1,
    });
  });

  it("같은 면적 버킷 → 통계 계산 정확성", () => {
    const trades = [
      makeTrade(83, 40000),  // bucket 85
      makeTrade(84, 50000),  // bucket 85
      makeTrade(86, 60000),  // bucket 85
    ];
    const result = groupByArea(trades);
    expect(result).toHaveLength(1);
    expect(result[0].area).toBe(85);
    expect(result[0].min).toBe(40000);
    expect(result[0].max).toBe(60000);
    expect(result[0].avg).toBe(50000); // (40000+50000+60000)/3
    expect(result[0].count).toBe(3);
  });

  it("다른 면적 버킷 → 면적 오름차순 정렬", () => {
    const trades = [
      makeTrade(110, 80000), // bucket 110
      makeTrade(60, 30000),  // bucket 60
      makeTrade(84, 50000),  // bucket 85
    ];
    const result = groupByArea(trades);
    expect(result).toHaveLength(3);
    // 면적 오름차순
    expect(result[0].area).toBe(60);
    expect(result[1].area).toBe(85);
    expect(result[2].area).toBe(110);
  });

  it("버킷 경계값 (면적 정확히 5의 배수)", () => {
    const result = groupByArea([makeTrade(85, 50000)]);
    expect(result[0].area).toBe(85); // Math.round(85/5)*5 = 85
  });

  it("면적 0 → 버킷 0", () => {
    const result = groupByArea([makeTrade(0, 10000)]);
    expect(result[0].area).toBe(0);
  });

  it("평균값 반올림 (Math.round)", () => {
    // (10001 + 10002) / 2 = 10001.5 → Math.round = 10002
    const trades = [makeTrade(84, 10001), makeTrade(84, 10002)];
    const result = groupByArea(trades);
    expect(result[0].avg).toBe(10002);
  });

  it("여러 버킷 + 여러 거래 → 각 버킷별 독립 통계", () => {
    const trades = [
      makeTrade(58, 20000), // bucket 60
      makeTrade(59, 30000), // bucket 60
      makeTrade(83, 50000), // bucket 85
      makeTrade(84, 60000), // bucket 85
      makeTrade(112, 90000), // bucket 110
    ];
    const result = groupByArea(trades);
    expect(result).toHaveLength(3);

    // bucket 60
    expect(result[0]).toEqual({
      area: 60, min: 20000, avg: 25000, max: 30000, count: 2,
    });
    // bucket 85
    expect(result[1]).toEqual({
      area: 85, min: 50000, avg: 55000, max: 60000, count: 2,
    });
    // bucket 110
    expect(result[2]).toEqual({
      area: 110, min: 90000, avg: 90000, max: 90000, count: 1,
    });
  });
});

// ── statsKey ─────────────────────────────────────────────────
// 세종 단지(gu=null 40건 + "행정중심복합도시" 1건)를 한 버킷으로 통합하기 위한
// 키 헬퍼. 비세종은 기존 리터럴 `region:gu` 와 bit 단위 동일해야 함.
describe("statsKey", () => {
  it("세종 + null → '세종:' (세종 단일 버킷)", () => {
    expect(statsKey("세종", null)).toBe("세종:");
  });

  it("세종 + 임의 gu 값 → '세종:' (세종은 gu 무시)", () => {
    expect(statsKey("세종", "행정중심복합도시")).toBe("세종:");
    expect(statsKey("세종", "세종시")).toBe("세종:");
  });

  it("비세종 region + gu → 'region:gu' (기존 리터럴과 동일)", () => {
    expect(statsKey("경기", "성남시 분당구")).toBe("경기:성남시 분당구");
    expect(statsKey("서울", "강남구")).toBe("서울:강남구");
  });

  it("비세종 region + null gu → null (엄격 차단)", () => {
    expect(statsKey("경기", null)).toBeNull();
    expect(statsKey("서울", "")).toBeNull();
  });

  it("region 없음 → null", () => {
    expect(statsKey(null, "강남구")).toBeNull();
    expect(statsKey("", "강남구")).toBeNull();
  });
});

// ── complexGuMap region 정규화 (세션389 회귀 가드) ──────────────
// complexes.sido 는 정식명("대전광역시")인데 apartments/trades.region 은 약칭("대전").
// main() 의 complexGuMap 빌드는 REGION_MAP 으로 sido 를 정규화한 뒤 statsKey 를 만든다.
// 정규화 없이는 비세종 단지가 전부 아파트 키와 불일치 → nearbyBuildYear 가 세종만 채워졌던 버그.
describe("complexes.sido REGION_MAP 정규화", () => {
  // main() L220 과 동일한 정규화 로직
  /** @param {string} sido */
  const normSido = (sido) =>
    REGION_MAP[sido] ?? (sido === "세종특별자치시" ? "세종" : sido);

  it("정식명 → 약칭 정규화 (REGION_MAP)", () => {
    expect(normSido("대전광역시")).toBe("대전");
    expect(normSido("경기도")).toBe("경기");
    expect(normSido("강원도")).toBe("강원");
    expect(normSido("서울특별시")).toBe("서울");
  });

  it("세종특별자치시 → 세종 (특수 처리 보존)", () => {
    expect(normSido("세종특별자치시")).toBe("세종");
  });

  it("정규화된 region 으로 만든 statsKey 가 아파트 키(약칭)와 일치", () => {
    // 단지(정식명) vs 아파트(약칭) — 정규화 후 키가 같아야 매칭됨
    const complexKey = statsKey(normSido("대전광역시"), "유성구");
    const aptKey = statsKey("대전", "유성구");
    expect(complexKey).toBe(aptKey);
    expect(complexKey).toBe("대전:유성구");
  });

  it("정규화 없이는 키 불일치 (버그 재현 — 회귀 방지)", () => {
    const unnormalizedKey = statsKey("대전광역시", "유성구");
    const aptKey = statsKey("대전", "유성구");
    expect(unnormalizedKey).not.toBe(aptKey);
  });
});

// ── fetchAll 페이징 (세션513) ────────────────────────────────
//
// 사고: 옛 구현은 `.range(from, from+999)` 만 썼다. Postgres 는 ORDER BY 가 없으면 행 순서를
// 보장하지 않아, **같은 오프셋으로 같은 쿼리를 두 번 던졌더니 교집합이 0** 이었다(trades 79.5만행
// 라이브 실측). 그 결과 구 단위 6개월 거래량이 원본의 8% 수준으로 저장되고 있었다
// (화성시 실제 479 → 저장 38). 고유키 커서로 바꾼 뒤 1,380 = COUNT 정확 일치·중복 0 을 확인했다.
//
// 이 가드는 **쿼리를 어떻게 만드는지**를 잠근다 — 순수 함수가 아니라 배선이라 mock 으로 본다.
describe("fetchAll — 고유키 커서 페이징", () => {
  /**
   * PostgREST 쿼리 빌더 mock. 호출된 메서드를 순서대로 기록한다.
   * @param {Array<Array<Record<string, any>>>} pages 페이지별 반환 행
   */
  function makeClient(pages) {
    /** @type {Array<{ method: string, args: any[] }>} */
    const calls = [];
    let page = 0;
    const builder = {
      /** @param {string} c @param {any} o */
      order(c, o) {
        calls.push({ method: "order", args: [c, o] });
        return builder;
      },
      /** @param {number} n */
      limit(n) {
        calls.push({ method: "limit", args: [n] });
        return builder;
      },
      /** @param {string} c @param {any} v */
      eq(c, v) {
        calls.push({ method: "eq", args: [c, v] });
        return builder;
      },
      /** @param {string} c @param {any} v */
      gt(c, v) {
        calls.push({ method: "gt", args: [c, v] });
        return builder;
      },
      /** @param {string} c @param {any} v */
      lt(c, v) {
        calls.push({ method: "lt", args: [c, v] });
        return builder;
      },
      /** @param {string} c @param {any} v */
      gte(c, v) {
        calls.push({ method: "gte", args: [c, v] });
        return builder;
      },
      /** @param {string} c @param {any} v */
      is(c, v) {
        calls.push({ method: "is", args: [c, v] });
        return builder;
      },
      /** @param {any} r */
      then(r) {
        return Promise.resolve({ data: pages[page++] ?? [], error: null }).then(r);
      },
    };
    const client = {
      /** @param {string} t */
      from(t) {
        calls.push({ method: "from", args: [t] });
        return {
          /** @param {string} s */
          select(s) {
            calls.push({ method: "select", args: [s] });
            return builder;
          },
        };
      },
    };
    return { client, calls };
  }

  /** @param {number} n @param {number} start */
  const rows = (n, start = 0) => Array.from({ length: n }, (_, i) => ({ id: start + i + 1, v: "x" }));

  it("정렬 없이 페이징하지 않는다 — 매 페이지 order(고유키)", async () => {
    const { client, calls } = makeClient([rows(1000), rows(3, 1000)]);
    await fetchAll("trades", "region,gu", {}, /** @type {any} */ (client));
    const orders = calls.filter((c) => c.method === "order");
    expect(orders.length).toBe(2); // 2페이지 = order 2회
    expect(orders[0].args[0]).toBe("id");
    expect(orders[0].args[1]).toEqual({ ascending: true });
    // `.range()` 는 더 이상 쓰지 않는다(불안정 페이징의 원인)
    expect(calls.some((c) => c.method === "range")).toBe(false);
  });

  it("2페이지부터 커서(gt 마지막 키)로 이어받는다 — 오프셋을 안 쓴다", async () => {
    const { client, calls } = makeClient([rows(1000), rows(2, 1000)]);
    await fetchAll("trades", "region,gu", {}, /** @type {any} */ (client));
    const gts = calls.filter((c) => c.method === "gt");
    expect(gts.length).toBe(1); // 1페이지엔 커서 없음, 2페이지에만
    expect(gts[0].args).toEqual(["id", 1000]); // 1페이지 마지막 id
  });

  it("키가 select 에 없으면 앞에 붙인다 — 커서를 못 만들면 페이징이 죽는다", async () => {
    const { client, calls } = makeClient([rows(2)]);
    await fetchAll("trades", "region,gu", {}, /** @type {any} */ (client));
    expect(calls.find((c) => c.method === "select")?.args[0]).toBe("id,region,gu");
  });

  it("키가 이미 select 에 있으면 중복해 붙이지 않는다", async () => {
    const { client, calls } = makeClient([rows(2)]);
    await fetchAll("trades", "id,region", {}, /** @type {any} */ (client));
    expect(calls.find((c) => c.method === "select")?.args[0]).toBe("id,region");
  });

  it("내림차순 옵션은 order(desc)+lt 커서 — articles 는 이쪽이어야 산다", async () => {
    // articles 는 활성 매물이 최신(큰 article_no)에 몰려 있어 오름차순이면 죽은 행 100만 개를
    // 먼저 훑다가 서버 statement timeout 으로 죽는다(라이브 실측).
    const { client, calls } = makeClient([
      [{ article_no: "300", v: "x" }],
      [],
    ]);
    await fetchAll("articles", "complex_no", { is_active: true }, /** @type {any} */ (client), [], "article_no", true);
    const order = calls.find((c) => c.method === "order");
    expect(order?.args).toEqual(["article_no", { ascending: false }]);
  });

  it("모든 페이지의 행을 합쳐 돌려준다", async () => {
    const { client } = makeClient([rows(1000), rows(1000, 1000), rows(7, 2000)]);
    const out = await fetchAll("trades", "region", {}, /** @type {any} */ (client));
    expect(out.length).toBe(2007);
  });
});

// 세션534 (A4) — buildLatestPriceMap 이 화면 VIEW latest_prices 규칙(비분양 우선 + 최신)을 미러하는지.
// 옛 코드는 recorded_at 최신만 봐서 presale 최신 행이 seed 를 이겼다 → PSR·괴리도가 화면과 다른 값에서 계산.
// 뮤테이션 ① 비교자를 recorded_at 단독으로 되돌림 → 첫 케이스 red
// 뮤테이션 ② rank 부호 반전(presale 우선) → 첫 케이스 red
describe("buildLatestPriceMap — VIEW latest_prices 규칙 미러 (A4)", () => {
  it("presale 최신 + seed 옛 → seed 채택 (price·area 둘 다 seed 값)", () => {
    const m = buildLatestPriceMap([
      { apartment_id: "a", house_type: "presale_min", price: 90000, area: 84, recorded_at: "2026-08-01" },
      { apartment_id: "a", house_type: "apt_59", price: 50000, area: 59, recorded_at: "2026-01-01" },
    ]);
    expect(m.get("a")?.price).toBe(50000);
    expect(m.get("a")?.area).toBe(59);
  });

  it("둘 다 비분양 → recorded_at 최신 채택 (기존 동작 보존)", () => {
    const m = buildLatestPriceMap([
      { apartment_id: "a", house_type: "apt_59", price: 50000, area: 59, recorded_at: "2026-01-01" },
      { apartment_id: "a", house_type: "apt_84", price: 70000, area: 84, recorded_at: "2026-08-01" },
    ]);
    expect(m.get("a")?.price).toBe(70000);
  });

  it("house_type null 두 행 → recorded_at 최신 (rank 동일 0)", () => {
    const m = buildLatestPriceMap([
      { apartment_id: "a", house_type: null, price: 50000, area: 59, recorded_at: "2026-08-01" },
      { apartment_id: "a", house_type: null, price: 40000, area: 49, recorded_at: "2026-01-01" },
    ]);
    expect(m.get("a")?.price).toBe(50000);
  });

  it("price<=0 행은 스킵된다 (오염 방어 유지)", () => {
    const m = buildLatestPriceMap([
      { apartment_id: "a", house_type: "apt_59", price: 0, area: 59, recorded_at: "2026-08-01" },
      { apartment_id: "a", house_type: "apt_84", price: 60000, area: 84, recorded_at: "2026-01-01" },
    ]);
    expect(m.get("a")?.price).toBe(60000);
  });

  // 배선 가드 — main() 이 실제로 buildLatestPriceMap 을 호출하는지. 좌변 고정으로 선언부/주석 오매칭 방지
  // (guards-must-be-mutation-tested §소스 grep). main() 을 옛 인라인 new Map() 으로 되돌리면 red.
  it("main() 이 buildLatestPriceMap 을 실제 호출한다 (배선 가드)", () => {
    const src = readFileSync(new URL("./trade-stats.mjs", import.meta.url), "utf8");
    expect(src.includes("buildLatestPriceMap")).toBe(true); // 겨누는 식별자 존재 먼저 확인
    expect(src).toMatch(/const\s+latestPriceMap\s*=\s*buildLatestPriceMap\(/);
  });

  // 세션609 라 · 사장님 결정 ③ · 설계서 §4-3 — psr 는 계산하지 않고 늘 null 로 쓴다(PSR 축은 세션607 다) 에서 삭제).
  //   main() 은 DB 를 통째로 읽는 함수라 단위로 못 돌린다 → 소스에서 좌변을 고정해 본다(주석은 걷어낸다).
  //   계산식(㎡당 비율)이 되살아나거나 psr 에 다른 값을 넣으면 red.
  it("psr 는 항상 null — 계산식이 없고 결과 행에 null 로 실린다 (세션609 라)", () => {
    const code = readFileSync(new URL("./trade-stats.mjs", import.meta.url), "utf8")
      .split(/\r?\n/)
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    expect(code).toMatch(/const\s+psr\s*=\s*null\s*;/); // 양성 앵커 — 선언이 있다
    expect(code).not.toMatch(/\bpsr\s*=\s*(?!null\b)[^=\s]/); // null 말고 다른 값을 넣는 자리가 없다
    expect(code).not.toMatch(/aptPricePerM2|nearbyPerM2/); // 옛 ㎡당 비율 계산 재료
    expect(code).toMatch(/^\s+psr,\s*$/m); // 결과 행에는 칸이 그대로 실린다(칸 삭제는 정리 PR)
    // 요약 로그·미리보기 출력에서도 PSR 토막이 빠졌다
    expect(code).not.toMatch(/withPsr|PSR \$\{/);
  });
});

// 세션539 B-2: main() 의 Promise.all 안 6개 조회 중 articles(:233, 세션513 사고 후 추가) 만
// logError 를 갖고 있었다 — 나머지 5개(trades·regions·complexes·complex_price_history·
// cancelledTrades)는 조회가 죽어도 조용히 []로 넘어가 워크플로는 success 로 남는다. 심각도는
// low(recentTrades6m 은 :464 `|| null` 이라 0건이 "미수집" null 로 가지 거짓 0건이 되지 않는다)
// — 그래도 로그 공백은 남아 monitor outage 감지가 못 잡는다. .catch() 마다 logError 호출을
// 소스에서 직접 확인한다(실행 경로를 mock 으로 통째로 재현하기보다 배선 확인이 더 정확 —
// [[guards-must-be-mutation-tested]] §소스 grep).
describe("Promise.all 조회 실패 로깅 — articles 뿐 아니라 5곳 전부 (세션539 B-2)", () => {
  const src = readFileSync(new URL("./trade-stats.mjs", import.meta.url), "utf8");

  it("겨누는 조회 5개가 실제로 소스에 있다 (판별 전 존재 확인 · articles 는 세션648 에 뺐다)", () => {
    expect(src.includes('fetchAll("trades",')).toBe(true);
    expect(src.includes('fetchAll("regions",')).toBe(true);
    expect(src.includes('fetchAll("complexes",')).toBe(true);
    expect(src.includes('fetchAll("complex_price_history",')).toBe(true);
    expect(src.includes("fetchCancelledTrades(")).toBe(true);
  });

  it("trades 조회 실패 시 logError 를 호출한다 (없으면 red)", () => {
    expect(src).toMatch(/fetchAll\("trades",[\s\S]{0,300}?\.catch\([\s\S]{0,600}?logError\("load", `trades 조회 실패/);
  });

  it("regions 조회 실패 시 logError 를 호출한다 (없으면 red)", () => {
    expect(src).toMatch(/fetchAll\("regions",[\s\S]{0,150}?\.catch\([\s\S]{0,200}?logError\("load", `regions 조회 실패/);
  });

  it("complexes 조회 실패 시 logError 를 호출한다 (없으면 red)", () => {
    expect(src).toMatch(/fetchAll\("complexes",[\s\S]{0,250}?\.catch\([\s\S]{0,200}?logError\("load", `complexes 조회 실패/);
  });

  it("complex_price_history 조회 실패 시 logError 를 호출한다 (없으면 red)", () => {
    expect(src).toMatch(/fetchAll\("complex_price_history",[\s\S]{0,500}?\.catch\([\s\S]{0,300}?logError\("load", `complex_price_history 조회 실패/);
  });

  it("cancelledTrades 조회 실패 시 logError 를 호출한다 (없으면 red)", () => {
    expect(src).toMatch(/fetchCancelledTrades\(sbMibunyang, cutoff6mYM\)[\s\S]{0,150}?\.catch\([\s\S]{0,200}?logError\("load", `cancelledTrades 조회 실패/);
  });
});

const { splitUpsertRows: splitUpsertRows_648, OLD_STAT_KEYS: OLD_STAT_KEYS_648 } = await import("./trade-stats.mjs");

// 세션648 사장님 결정 "나) 매물 폴백 없애기" — 매물(articles) 전수 조회가 정기 회차마다 statement timeout 이라
// 폴백이 늘 0건이었다. 같은 날 "구 전세가율은 그만 만들기" — 구 안 모든 집의 전세 중위 ÷ 매매 중위는 다른 집끼리
// 나눈 값이라 뜻이 없다(화면·점수는 complex_jeonse_rate 만). 칸은 명시적 null 로 쓴다(빼면 지난 값이 굳는다).
describe("매물 폴백 폐지 · 구 전세가율 폐지 (세션648)", () => {
  const code = readFileSync(new URL("./trade-stats.mjs", import.meta.url), "utf8")
    .split(/\r?\n/)
    .map((l) => l.replace(/\/\/.*$/, ""))
    .join("\n");

  it("articles 조회·매물 묶음·매물 출처가 코드에 없다", () => {
    expect(code).not.toMatch(/fetchAll\("articles"/);
    expect(code).not.toMatch(/naverByGu|naverArticles|fromArticles/);
    expect(code).not.toMatch(/medianSource\s*=\s*"articles"/);
    expect(code).toMatch(/medianSource\s*=\s*"history"/); // 양성 앵커 — 시세이력 단계는 남는다
  });

  it("jeonseRate 는 null 상수 하나뿐이고 결과 행에 그 null 을 싣는다(계산·대체값이 되살아나면 red)", () => {
    expect(code).toMatch(/const jeonseRate = null;/);
    expect(code.match(/\bjeonseRate\s*=(?!=)/g) ?? []).toEqual(["jeonseRate ="]); // 다른 대입 0
    expect(code).not.toMatch(/naver_jeonse_rate|jeonseMedian|jeonse12m/); // 계산 재료·대체값 0
    expect(code).toMatch(/^\s+jeonse_rate: jeonseRate,\s*$/m); // 칸은 upsert 에서 빼지 않는다 — 명시적 null
  });

  it("jeonse_rate 는 옛 칸 목록에 남는다 — 옛 칸이 하나라도 있는 행은 jeonse_rate:null 을 실어 지난 값을 지운다", () => {
    expect(OLD_STAT_KEYS_648).toContain("jeonse_rate");
    const { full, scopeOnly } = splitUpsertRows_648([
      { apartment_id: "a", _medianSource: "trades", nearby_median: 50000, jeonse_rate: null, pir: 7, psr: null, recent_trades_6m: 3, cancel_ratio_6m: null, updated_at: "t" },
    ]);
    expect(scopeOnly).toEqual([]);
    expect(full[0]).toHaveProperty("jeonse_rate", null);
  });

  // 검사관 적대 m4a — 구 값을 지우며 같은 단지 값(complex_jeonse_rate)까지 결과 행에서 null 로 덮으면 화면·점수의
  // 전세가율이 통째로 빈다. 결과 행은 scope.cols 펼침으로만 그 칸을 받는다.
  it("결과 행은 complex_jeonse_rate 를 직접 대입하지 않고 scope.cols 펼침으로만 받는다", () => {
    const m = code.match(/results\.push\(\{([\s\S]*?)\n\s*\}\);/);
    expect(m, "results.push({ … }) 블록을 못 찾음").not.toBeNull();
    const body = /** @type {RegExpMatchArray} */ (m)[1];
    expect(body).toMatch(/^\s+jeonse_rate: jeonseRate,\s*$/m); // 양성 앵커 — 같은 블록을 잡았다
    expect(body).toMatch(/^\s+\.\.\.\(scope \? scope\.cols : \{\}\),\s*$/m);
    expect(body).not.toMatch(/\bcomplex_jeonse_rate\s*:/);
  });

  // 세션 578 — 재료 조회가 계약일(deal_day)을 안 읽으면 모든 거래가 그 달 1일이 되고, 빠진 달 목록을 안 넘기면
  // 덜 받은 시군구가 「신고된 거래 없음」으로 나간다. 둘 다 에러 없이 틀린다.
  it("같은 동 6개월 매매의 재료 — 거래 조회에 deal_day·umd_nm·umd_cd · 계산에 droppedKeys 를 넘긴다", () => {
    const cols = code.match(/fetchTradeDealsWindow\(sbMibunyang, \{ fromMonth: cutoff12mYM, cols: "([^"]+)" \}\)/)?.[1]?.split(",");
    expect(cols).toEqual(expect.arrayContaining(["deal_month", "deal_day", "umd_nm", "umd_cd", "sgg_cd", "cancel_date"]));
    expect(code).toMatch(/\.\.\.scopeIndex, droppedKeys: scopeDeals\?\.droppedKeys \?\? \[\], now: scopeNow \}/);
  });
});

// ── 세션590 새 칸 배선(보완 F3·F4·F11) ─────────────────────────────────────
const { scopeSkipReasonOf, scopeWarnMarker, scopeForApt, skipStatRow, splitUpsertRows, upsertTradeStats, SCOPE_COLS, OLD_STAT_KEYS } = await import("./trade-stats.mjs");

describe("새 칸 배선 — 건너뜀 이유 · 경고 마커(F4)", () => {
  it("조회 실패 · 거래 0행(deals_0) · 연결 조회 실패 · 연결 0 이면 건너뛴다 — 정상이면 null", () => {
    expect(scopeSkipReasonOf(null, [{}])).toBe("trade_deals 조회 실패");
    expect(scopeSkipReasonOf({ rows: [] }, [{}])).toBe("deals_0");
    expect(scopeSkipReasonOf({ rows: [{}] }, null)).toBe("연결 표 조회 실패");
    expect(scopeSkipReasonOf({ rows: [{}] }, [])).toBe("연결 표 active 0줄");
    expect(scopeSkipReasonOf({ rows: [{}] }, [{}])).toBe(null);
  });
  it("마커 — 건너뜀이면 scope_skipped · 완성 batch 없는 열쇠가 있으면 scope_dropped_keys=N · 둘 다 없으면 null", () => {
    expect(scopeWarnMarker("deals_0", 3)).toBe("WARN_STEPS: scope_skipped");
    expect(scopeWarnMarker(null, 3)).toBe("WARN_STEPS: scope_dropped_keys=3");
    expect(scopeWarnMarker(null, 0)).toBe(null);
  });
});

describe("새 칸 배선 — 건너뛰는 회차 · 건너뜀 AND(F11)", () => {
  it("건너뛰는 회차엔 새 칸을 계산하지 않는다(계산 함수 0회) · 정상 회차엔 1회", () => {
    let calls = 0;
    const compute = () => { calls++; return { cols: {}, diag: null }; };
    expect(scopeForApt("연결 표 active 0줄", compute)).toBe(null);
    expect(calls).toBe(0);
    expect(scopeForApt(null, compute)).toEqual({ cols: {}, diag: null });
    expect(calls).toBe(1);
  });
  it("옛 여섯 값이 전부 null 이고 새 칸도 비었을 때만 건너뜀(AND) — 하나라도 있으면 남긴다", () => {
    const allNull = { a: null, b: null, c: null, d: null, e: null, f: null };
    const emptyCols = { cmp_scope: "none", dong_fact: null, complex_table: [], complex_jeonse_table: [], complex_jeonse_rate: null };
    expect(skipStatRow(allNull, /** @type {any} */ (emptyCols))).toBe(true);
    expect(skipStatRow(allNull, null)).toBe(true);
    expect(skipStatRow({ ...allNull, c: 12.3 }, /** @type {any} */ (emptyCols))).toBe(false);
    expect(skipStatRow(allNull, /** @type {any} */ ({ ...emptyCols, cmp_scope: "dong_peer" }))).toBe(false);
  });
});

describe("새 칸 배선 — 옛 칸이 전부 빈 행은 옛 칸 키 없이 따로 upsert(F3)", () => {
  const oldRow = { apartment_id: "A", _medianSource: "trades", nearby_median: 50000, jeonse_rate: null, pir: 7, psr: null, recent_trades_6m: 3, cancel_ratio_6m: null, price_by_area: [], updated_at: "t", cmp_scope: "complex", dong_fact: null };
  const scopeOnlyRow = { apartment_id: "B", _medianSource: null, nearby_median: null, jeonse_rate: null, pir: null, psr: null, recent_trades_6m: null, cancel_ratio_6m: null, price_by_area: [], rent_by_area: [], updated_at: "t", cmp_scope: "dong_peer", cmp_fair_price: 40000, dong_fact: { n: 3 } };
  it("splitUpsertRows — 옛 칸 있는 행은 그대로(_medianSource 만 뺌) · 옛 칸 전부 null 행은 apartment_id·새 칸·updated_at 만", () => {
    const { full, scopeOnly } = splitUpsertRows([oldRow, scopeOnlyRow]);
    expect(full.map((r) => r.apartment_id)).toEqual(["A"]);
    expect("_medianSource" in full[0]).toBe(false);
    expect(Object.keys(scopeOnly[0]).sort()).toEqual(["apartment_id", "cmp_fair_price", "cmp_scope", "dong_fact", "updated_at"]);
    for (const k of OLD_STAT_KEYS) expect(k in scopeOnly[0]).toBe(false);
    expect(SCOPE_COLS.length).toBe(19);
    expect(SCOPE_COLS).toContain("dong_sale_6m"); // 세션 578 — 같은 동 최근 6개월 매매 건수
    expect(SCOPE_COLS).toContain("complex_area"); // 세션650 — 그집얼마 전세율 라벨의 평수
    // 세션661 실거래 범위 4칸 — 빠지면 계산은 되는데 upsert 에 안 실려 화면이 옛 모양으로 남는다
    for (const k of ["cmp_min", "cmp_max", "complex_jeonse_min", "complex_jeonse_max"]) expect(SCOPE_COLS).toContain(k);
    const areaOnly = splitUpsertRows([{ ...scopeOnlyRow, complex_area: 84.9967 }]).scopeOnly[0];
    expect(areaOnly.complex_area).toBe(84.9967); // 새 칸만 줄기에도 실린다
  });
  it("G5 OLD_STAT_KEYS = 건너뜀 판정(skipStatRow 에 넘기는 옛 여섯 값)의 결과 칸과 같은 집합 — 여섯 중 하나만 값이 있어도 옛 줄기(full)로 간다", () => {
    const SIX = ["nearby_median", "jeonse_rate", "pir", "psr", "recent_trades_6m", "cancel_ratio_6m"];
    expect([...OLD_STAT_KEYS].sort()).toEqual([...SIX].sort());
    for (const k of SIX) {
      const { full, scopeOnly } = splitUpsertRows([{ ...scopeOnlyRow, [k]: 1 }]);
      expect([k, full.length, scopeOnly.length]).toEqual([k, 1, 0]);
    }
  });
  it("upsertTradeStats — 두 줄기를 다른 배치로 보낸다(한 배치 안 키 집합이 같다)", async () => {
    /** @type {Array<Array<Record<string, any>>>} */
    const batches = [];
    const sb = { from: () => ({ upsert: (/** @type {any[]} */ b) => { batches.push(b); return Promise.resolve({ error: null }); } }) };
    const n = await upsertTradeStats(sb, [oldRow, scopeOnlyRow, { ...scopeOnlyRow, apartment_id: "C" }]);
    expect(n).toBe(3);
    expect(batches.map((b) => b.map((r) => r.apartment_id))).toEqual([["A"], ["B", "C"]]);
    for (const b of batches) {
      const keys = b.map((r) => Object.keys(r).sort().join(","));
      expect(new Set(keys).size).toBe(1);
    }
    expect("nearby_median" in batches[1][0]).toBe(false);
  });
});

// ── 세션619 PR-E — DSR 대출액을 화면과 같은 규정(calcLTV·zoneOf)으로 ─────────────────
// 사장님 결정 2026-10-05 세션592 "규정대로 다시 계산". 옛 식은 집값 × 0.7 고정이라 규제지역(40%·뚜껑)과
// 수도권 6억 한도를 몰랐다. 값(만원)은 src/constants/regulations.ts 의 규정에서 손으로 계산했다.
const { calcDsr40pass, dsrTransitionKind, summarizeDsrTransitions, DSR_TRANSITION_KINDS } = await import("./trade-stats.mjs");

/** 30년 원리금균등 · 금리 4% — 연 상환액(만원). 시험 쪽 독립 계산(구현 식을 가져다 쓰지 않는다). */
const annualPay = (/** @type {number} */ loan) => {
  const r = 0.04 / 12;
  const f = Math.pow(1 + r, 360);
  return ((loan * r * f) / (f - 1)) * 12;
};

describe("calcDsr40pass — 대출액은 화면 규정과 같다 (세션619 PR-E)", () => {
  it("비규제 지방 5억 → 70% = 3.5억", () => {
    expect(calcDsr40pass({ price: 50000, pir: 10, is_regulated: false, region: "부산", gu: "해운대구" }).loan).toBe(35000);
  });
  it("비규제 경기 10억 → 70% = 7억이지만 수도권 6억 뚜껑", () => {
    const r = calcDsr40pass({ price: 100000, pir: 10, is_regulated: false, region: "경기", gu: "평택시" });
    expect(r.zone).toBe("normal");
    expect(r.loan).toBe(60000);
  });
  it("규제 서울 20억 → 40% = 8억이 15억 초과 4억 뚜껑", () => {
    const r = calcDsr40pass({ price: 200000, pir: 30, is_regulated: true, region: "서울", gu: "강남구" });
    expect(r.zone).toBe("overheated");
    expect(r.loan).toBe(40000);
  });
  it("비규제 수도권 시가별 한도 — 인천 21.39억 → 4억 · 경기 30억 → 2억 (세션706)", () => {
    expect(calcDsr40pass({ price: 213900, pir: 30, is_regulated: false, region: "인천", gu: "연수구" }).loan).toBe(40000);
    expect(calcDsr40pass({ price: 300000, pir: 30, is_regulated: false, region: "경기", gu: "평택시" }).loan).toBe(20000);
  });
  it("지방 비규제 15억 → 한도 없이 70% = 10.5억", () => {
    expect(calcDsr40pass({ price: 150000, pir: 10, is_regulated: false, region: "부산", gu: "해운대구" }).loan).toBe(105000);
  });
  it("규제 30억 → 25억 초과 2억 뚜껑", () => {
    expect(calcDsr40pass({ price: 300000, pir: 30, is_regulated: true, region: "서울", gu: "강남구" }).loan).toBe(20000);
  });
  it("is_regulated 가 비면 이름으로 — 서울 강남구는 규제", () => {
    const r = calcDsr40pass({ price: 200000, pir: 30, is_regulated: null, region: "서울", gu: "강남구" });
    expect(r.zone).toBe("overheated");
    expect(r.loan).toBe(40000);
    // 칸이 아예 없어도(undefined) 같은 길
    expect(calcDsr40pass({ price: 200000, pir: 30, region: "서울", gu: "강남구" }).zone).toBe("overheated");
  });
  it("is_regulated 가 참/거짓이면 이름보다 먼저 — 서울 강남구라도 false 면 비규제(10억: 70% → 수도권 6억 · 규제였으면 4억)", () => {
    const r = calcDsr40pass({ price: 100000, pir: 30, is_regulated: false, region: "서울", gu: "강남구" });
    expect(r.zone).toBe("normal");
    expect(r.loan).toBe(60000);
    // 20억이면 비규제 수도권도 10·15 시가별 한도 15억 초과 4억(세션706 — 10·15 FAQ "수도권·규제지역내 … 차등화")
    expect(calcDsr40pass({ price: 200000, pir: 30, is_regulated: false, region: "서울", gu: "강남구" }).loan).toBe(40000);
  });
  it("통과 판정 = (연 상환액 ÷ 연소득) ≤ 40% — 규제 서울 20억·PIR 30 은 이제 통과(옛 70% 식이면 미통과)", () => {
    const r = calcDsr40pass({ price: 200000, pir: 30, is_regulated: true, region: "서울", gu: "강남구" });
    const income = 200000 / 30;
    expect((annualPay(40000) / income) * 100).toBeLessThan(40); // 새 대출액 4억 → 약 34%
    expect((annualPay(200000 * 0.7) / income) * 100).toBeGreaterThan(40); // 옛 14억 → 약 120%
    expect(r.dsr40pass).toBe(true);
  });
  it("지방 비규제 5억·PIR 10 — 3.5억 대출이면 약 40.1% 라 미통과(경계 바로 위)", () => {
    const r = calcDsr40pass({ price: 50000, pir: 10, is_regulated: false, region: "부산", gu: "해운대구" });
    expect((annualPay(35000) / 5000) * 100).toBeGreaterThan(40);
    expect(r.dsr40pass).toBe(false);
  });
  it("PIR 이나 집값이 없으면 null(쓰지 않는다)", () => {
    expect(calcDsr40pass({ price: 50000, pir: null, region: "부산", gu: "해운대구" })).toEqual({ zone: "normal", loan: null, dsr40pass: null });
    expect(calcDsr40pass({ price: null, pir: 10, region: "부산", gu: "해운대구" }).dsr40pass).toBeNull();
    expect(calcDsr40pass({ price: 0, pir: 10, region: "부산", gu: "해운대구" }).dsr40pass).toBeNull();
    expect(calcDsr40pass({ price: 50000, pir: 0, region: "부산", gu: "해운대구" }).dsr40pass).toBeNull();
  });
});

describe("DSR 전이 집계 — 미리보기 명단 (세션619 PR-E)", () => {
  it("지금 DB 값 → 새 값을 다섯 종류로 가른다", () => {
    expect(dsrTransitionKind(true, false)).toBe("true_to_false");
    expect(dsrTransitionKind(false, true)).toBe("false_to_true");
    expect(dsrTransitionKind(null, true)).toBe("null_to_value");
    expect(dsrTransitionKind(undefined, false)).toBe("null_to_value");
    expect(dsrTransitionKind(true, null)).toBe("value_to_null");
    expect(dsrTransitionKind(true, true)).toBe("same");
    expect(dsrTransitionKind(null, null)).toBe("same");
    expect(dsrTransitionKind(undefined, null)).toBe("same");
  });
  it("개수 요약 — 종류마다 세고, 없는 종류는 0", () => {
    const rows = [
      { dsr_old: true, dsr_new: false },
      { dsr_old: true, dsr_new: false },
      { dsr_old: false, dsr_new: true },
      { dsr_old: null, dsr_new: true },
      { dsr_old: true, dsr_new: null },
      { dsr_old: false, dsr_new: false },
      { dsr_old: null, dsr_new: null },
    ];
    expect(summarizeDsrTransitions(rows)).toEqual({ true_to_false: 2, false_to_true: 1, null_to_value: 1, value_to_null: 1, same: 2 });
    expect(summarizeDsrTransitions([])).toEqual(Object.fromEntries(DSR_TRANSITION_KINDS.map((k) => [k, 0])));
  });

  // main() 은 DB 를 통째로 읽어 단위로 못 돌린다 → 배선을 소스에서 본다(주석은 걷어낸다).
  it("배선 — 조회 칸·계산 호출·--out 의 dsr 명단·쓰기 경로", () => {
    const code = readFileSync(new URL("./trade-stats.mjs", import.meta.url), "utf8")
      .split(/\r?\n/)
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    expect(code).toMatch(/fetchAll\("apartments", "[^"]*\bis_regulated\b[^"]*\bdsr40pass\b[^"]*"/);
    expect(code).toMatch(/const\s+dsr40pass\s*=\s*dsrCalc\.dsr40pass\s*;/);
    expect(code).toMatch(/calcDsr40pass\(\{\s*price:\s*aptPrice,\s*pir,\s*is_regulated:\s*apt\.is_regulated,\s*region:\s*apt\.region,\s*gu:\s*apt\.gu\s*\}\)/);
    expect(code).toMatch(/dsr:\s*\{\s*counts:\s*dsrCounts,\s*rows:\s*dsrRows\s*\}/);
    expect(code).toMatch(/from\("apartments"\)\.update\(\{\s*dsr40pass\s*\}\)\.eq\("id",\s*id\)/); // 쓰기 경로 그대로
    // 새 값이 있거나, 새 값은 빈칸인데 DB 에 옛 값이 있으면 쓴다(= null 로 비움, 사장님 결정 세션620) · 원래 빈칸이던 곳은 안 쓴다
    expect(code).toMatch(/if\s*\(\s*dsr40pass\s*!=\s*null\s*\|\|\s*apt\.dsr40pass\s*!=\s*null\s*\)\s*\{\s*dsrUpdates\.push\(\{\s*id:\s*apt\.id,\s*dsr40pass\s*\}\)/);
    // 쓰기 명단은 skipStatRow 건너뛰기보다 앞에서 쌓는다 — 뒤면 통계가 빈 행(옹진 국민임대 2곳)이 미리보기엔 있고 쓰기엔 빠진다(검사관 세션620)
    const pushAt = code.indexOf("dsrUpdates.push(");
    const skipAt = code.search(/if\s*\(\s*skipStatRow\(/);
    expect(pushAt).toBeGreaterThan(-1);
    expect(skipAt).toBeGreaterThan(-1);
    expect(pushAt).toBeLessThan(skipAt);
    expect(code).not.toMatch(/loanAmount\s*=\s*aptPrice\s*\*\s*0\.7/); // 옛 고정 70% 식이 되살아나지 않는다
  });
});
