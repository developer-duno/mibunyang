// @ts-check
/**
 * 지역 허브 정적 장 시험 (세션669 PR-S2 · 결정 26·27·30·31·34·36·37).
 *
 * 허브는 단지 1,678장을 홈 한 장에만 매달지 않게 하는 중간 장이다. 이 시험이 막는 것:
 *  - 앱(`src/lib/regionPath.ts`)과 정적 장의 주소가 어긋남(공백·한글) → canonical 과 앱 진입이 다른 주소
 *  - 값 표기가 화면 함수와 어긋남(사본 drift) → 봇과 사람이 다른 글을 봄
 *  - 1~2곳 구 허브가 색인됨 · 시도 아닌 지역 값으로 허브가 생김 · 폴더로 못 쓰는 이름
 */
import { describe, it, expect } from "vitest";
import {
  SIDO_LIST,
  HUB_NOINDEX_MAX,
  regionHubPath,
  fmtPriceNode,
  fmtMoveInNode,
  hubAptLine,
  hubUnsoldText,
  hubUnitsText,
  hubAptOrder,
  sidoStatLine,
  guStatLine,
  buildRegionPages,
  buildSitemaps,
  buildHomeSkeleton,
} from "./postbuild-prerender.mjs";
import { VALID_REGIONS } from "./collectors/_shared.mjs";
import { SIDO_LIST as APP_SIDO_LIST, buildRegionPath, parseRegionPath } from "../src/lib/regionPath.ts";
import { fmtPrice, fmtMoveIn } from "../src/lib/format.ts";
import { FIELD_META } from "../src/constants/fieldMeta.ts";

const ORIGIN = "https://xn--hg3bi2ac4o1ig57cnoa.com";
const TEMPLATE = [
  `<!DOCTYPE html><html lang="ko"><head>`,
  `<meta name="description" content="홈 설명" />`,
  `<meta property="og:title" content="홈" />`,
  `<meta property="og:description" content="홈 설명" />`,
  `<meta property="og:url" content="${ORIGIN}/" />`,
  `<meta name="twitter:title" content="홈" />`,
  `<meta name="twitter:description" content="홈 설명" />`,
  `<link rel="canonical" href="${ORIGIN}/" />`,
  `<title>홈</title>`,
  `</head><body><div id="root" class="notranslate"></div></body></html>`,
].join("\n");

/** @param {string} html @param {string} needle */
const countOf = (html, needle) => html.split(needle).length - 1;

/**
 * @param {string} id @param {Record<string, any>} [o]
 * @returns {Record<string, any>}
 */
const apt = (id, o = {}) => ({
  id,
  name: `단지${id}`,
  region: "서울",
  gu: "구로구",
  price: 50000,
  units: 100,
  unsold: 5,
  completion: "202701",
  nearbyMedian: 1,
  hospital: 1,
  housingSupplyLevel: 93.9,
  popGrowth: -0.4,
  fertilityRate: 0.725,
  ...o,
});

const LIST = [
  // 구로구 3곳 — 미분양 남음 2 (0 하나)
  apt("g1", { name: "나단지", units: 300, unsold: 3 }),
  apt("g2", { name: "가단지", units: 300, unsold: 9 }),
  apt("g3", { name: "완판단지", units: 900, unsold: 0 }),
  // 강서구 2곳 — 얇은 단지(주변 시세·병원·분양가 중 둘 이상 빔) 포함해도 2곳 → noindex
  apt("k1", { gu: "강서구", fertilityRate: 0.6 }),
  apt("k2", { gu: "강서구", nearbyMedian: null, hospital: null, price: null }),
  // 중구 1곳 → noindex
  apt("j1", { gu: "중구", unsold: null }),
  // 경기 "수원시 권선구" 3곳 — 공백 든 이름 · 얇은 단지 하나 포함해도 3곳이면 색인
  apt("w1", { region: "경기", gu: "수원시 권선구", housingSupplyLevel: 99, popGrowth: 0.3 }),
  apt("w2", { region: "경기", gu: "수원시 권선구", housingSupplyLevel: 99, popGrowth: 0.3, nearbyMedian: null, hospital: null }),
  apt("w3", { region: "경기", gu: "수원시 권선구", housingSupplyLevel: 99, popGrowth: 0.3 }),
  // 세종 — 구 빈 행 2곳(시도 허브에 단지 줄로)
  apt("s1", { region: "세종", gu: "", housingSupplyLevel: 100, popGrowth: 1.2 }),
  apt("s2", { region: "세종", gu: null, housingSupplyLevel: 100, popGrowth: 1.2, unsold: 0 }),
  // 시도 아닌 지역 값(옛 사본 실례 "안심뉴타운")·폴더로 못 쓰는 구 이름
  apt("x1", { region: "안심뉴타운", gu: "어딘가" }),
  apt("x2", { gu: "a/b" }),
  apt("x3", { gu: "..", region: "경기" }),
  // id·name 없음
  { id: "", name: "이름만", region: "서울", gu: "구로구" },
];

const R = buildRegionPages(TEMPLATE, LIST);
/** @param {string} seg */
const page = (seg) => R.pages.find((p) => p.segments.join("/") === seg);

describe("시도 17종 — 정본·앱·정적이 같은 목록", () => {
  it("정적 SIDO_LIST = _shared VALID_REGIONS = 앱 SIDO_LIST (순서까지)", () => {
    expect(SIDO_LIST).toEqual([...VALID_REGIONS]);
    expect(SIDO_LIST).toEqual([...APP_SIDO_LIST]);
    expect(SIDO_LIST).toHaveLength(17);
  });
});

describe("주소 짝 — 정적 regionHubPath 와 앱 buildRegionPath 가 같은 문자열", () => {
  const cases = /** @type {Array<[string, string | null]>} */ ([
    ["서울", null],
    ["서울", "구로구"],
    ["경기", "수원시 권선구"],
    ["세종", null],
    ["경남", "창원시 마산합포구"],
  ]);
  it.each(cases)("%s / %s", (sido, gu) => {
    expect(regionHubPath(sido, gu)).toBe(buildRegionPath(sido, gu));
    expect(parseRegionPath(regionHubPath(sido, gu))).toEqual({ region: sido, gu });
  });
  it("공백은 %20, 한글은 퍼센트 인코딩", () => {
    expect(regionHubPath("경기", "수원시 권선구")).toBe(
      "/region/%EA%B2%BD%EA%B8%B0/%EC%88%98%EC%9B%90%EC%8B%9C%20%EA%B6%8C%EC%84%A0%EA%B5%AC",
    );
  });
});

describe("값 표기 = 화면 함수와 같은 결과 (사본 drift 막기)", () => {
  it.each([24675, 10000, 5000, 90870, 123456, 0, -1, null, undefined])("분양가 %s", (v) => {
    expect(fmtPriceNode(v)).toBe(fmtPrice(/** @type {any} */ (v)));
  });
  it("24675 → '2억 4,675만'", () => {
    expect(fmtPriceNode(24675)).toBe("2억 4,675만");
  });
  it.each(/** @type {Array<[any, any]>} */ ([
    ["202701", null],
    ["2029 미", "2029 미정"],
    ["2029 미", null],
    [null, "2026-09"],
    [null, null],
    ["", "  "],
  ]))("입주 %s / %s", (c, m) => {
    expect(fmtMoveInNode(c, m)).toBe(fmtMoveIn(c, m));
  });
  it("수를 알면 화면 상세(FIELD_META unsold)와 같은 말, 0·모름은 빈 글자", () => {
    const fmt = /** @type {(v: any) => string} */ (FIELD_META.unsold.fmt);
    expect(hubUnsoldText(1234)).toBe(`미분양 ${fmt(1234)}`);
    expect(hubUnsoldText(null)).toBe("");
    expect(hubUnsoldText(0)).toBe("");
  });
  it.each(/** @type {Array<[any, any]>} */ ([
    [983, 29],
    [null, 3],
    [1, 0],
    [15, 47],
    [1200, null],
  ]))("총 세대 %s (미분양 %s) = FIELD_META units", (u, s) => {
    const fmt = /** @type {(v: any, a: any) => string} */ (FIELD_META.units.fmt);
    expect(hubUnitsText(u, s)).toBe(fmt(u, { unsold: s }));
  });
});

describe("구 허브 — 그 구 단지 전부, 제목·순서·링크", () => {
  const p = /** @type {NonNullable<ReturnType<typeof page>>} */ (page("서울/구로구"));
  it("폴더 = 원문 이름, 장이 있다", () => {
    expect(p).toBeTruthy();
    expect(p.segments).toEqual(["서울", "구로구"]);
  });
  it("h1·title = 결정 34 꼴 + 시도(결정 38) (미분양 0 단지도 센다)", () => {
    expect(p.html).toContain("<h1>서울 구로구 분양·미분양 아파트 3곳 (미분양 기록 2곳)</h1>");
    expect(p.html).toContain("<title>서울 구로구 분양·미분양 아파트 3곳 (미분양 기록 2곳) | 미분양 비교</title>");
    expect(p.html).toContain('<meta property="og:title" content="서울 구로구 분양·미분양 아파트 3곳 (미분양 기록 2곳) | 미분양 비교" />');
    expect(p.html).toContain('<meta name="twitter:title" content="서울 구로구 분양·미분양 아파트 3곳 (미분양 기록 2곳) | 미분양 비교" />');
    expect(p.html).toContain('<meta name="description" content="서울 구로구 분양·미분양 아파트 3곳 (미분양 기록 2곳) — ');
    expect(countOf(p.html, "<h1>")).toBe(1);
  });
  it("미분양 기록이 0곳이면 제목에서 괄호를 뺀다(세션719)", () => {
    const html = /** @type {any} */ (page("서울/중구")).html;
    expect(html).toContain("<h1>서울 중구 분양·미분양 아파트 1곳</h1>");
    expect(html).toContain("<title>서울 중구 분양·미분양 아파트 1곳 | 미분양 비교</title>");
    expect(html).not.toContain("미분양 기록");
  });
  it("설명 글은 본문에 없는 「미분양 세대」를 약속하지 않는다(세션719) — 구·시도 전 장", () => {
    const desc = (/** @type {string} */ html) => /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(desc(p.html)).toMatch(/단지별 분양가·입주 시기\.$/);
    expect(desc(/** @type {any} */ (page("세종")).html)).toMatch(/단지별 분양가·입주 시기\.$/);
    for (const x of R.pages) expect(desc(x.html), x.path).not.toMatch(/미분양 세대/);
  });
  it("공식 합계 줄은 곳 이름·값·달을 상세와 같은 글로 적고, 있는 장만 설명 글이 그 수를 약속한다(세션719)", () => {
    const desc = (/** @type {string} */ html) => /<meta name="description" content="([^"]*)"/.exec(html)?.[1] ?? "";
    /** @param {Record<string, any>} over */
    const bake = (over) => {
      const suwon = { region: "경기", gu: "수원시 권선구", guUnsoldPlace: "수원시", guUnsold: 14, guUnsoldMonth: "202610", sidoUnsold: 13001 };
      const pages = buildRegionPages(TEMPLATE, [
        apt("a1", { ...suwon, ...over }),
        apt("a2", { ...suwon, unsold: null, ...over }),
        // 구 합계만 모르는 곳 — 시도 합계는 있다
        apt("a3", { region: "경기", gu: "과천시", guUnsold: null, guUnsoldPlace: null, guUnsoldMonth: null, sidoUnsold: 13001, ...over }),
        apt("a4", { region: "세종", gu: null, guUnsoldPlace: "세종시", guUnsold: 43, guUnsoldMonth: "202610", sidoUnsold: 43, ...over }),
      ]).pages;
      return (/** @type {string} */ seg) => pages.find((x) => x.segments.join("/") === seg)?.html ?? "";
    };
    const h = bake({});
    expect(h("경기/수원시 권선구")).toContain("<p>수원시 전체 미분양 14세대 · 국토교통부 2026년 10월</p><ul>");
    expect(desc(h("경기/수원시 권선구"))).toMatch(/ 단지별 분양가·입주 시기와 공식 미분양 세대수\.$/);
    expect(h("경기")).toContain("<p>경기 전체 미분양 13,001세대 · 국토교통부 2026년 10월</p><h2>시군구</h2>");
    // 시군구만 늘어놓는 시도 장에는 분양가가 없다 — 설명 글은 그대로
    expect(desc(h("경기"))).toMatch(/ 시군구별 단지 수와 목록\.$/);
    expect(h("세종")).toContain("<p>세종 전체 미분양 43세대 · 국토교통부 2026년 10월</p><h2>세종 단지</h2>");
    expect(desc(h("세종"))).toMatch(/ 단지별 분양가·입주 시기와 공식 미분양 세대수\.$/);
    expect(h("경기/과천시")).not.toContain("전체 미분양");
    expect(desc(h("경기/과천시"))).toMatch(/ 단지별 분양가·입주 시기\.$/);

    const noMonth = bake({ guUnsoldMonth: null });
    expect(noMonth("경기/수원시 권선구")).toContain("<p>수원시 전체 미분양 14세대 · 국토교통부</p>");
    expect(noMonth("경기")).toContain("<p>경기 전체 미분양 13,001세대 · 국토교통부</p>");

    const zero = bake({ guUnsold: 0, guUnsoldPlace: "수원시" });
    expect(zero("경기/수원시 권선구")).toContain("<p>수원시 전체 미분양 0세대 · 국토교통부 2026년 10월</p>");
  });
  it("canonical·og:url = 인코딩된 절대 주소", () => {
    const url = `${ORIGIN}/region/%EC%84%9C%EC%9A%B8/%EA%B5%AC%EB%A1%9C%EA%B5%AC`;
    expect(p.html).toContain(`<link rel="canonical" href="${url}" />`);
    expect(p.html).toContain(`<meta property="og:url" content="${url}" />`);
    expect(countOf(p.html, 'rel="canonical"')).toBe(1);
  });
  it("빵부스러기 전국 › 서울(시도 허브) › 구로구 + 줄 끝 링크 둘", () => {
    expect(p.html).toContain('<a href="/">전국</a> › <a href="/region/%EC%84%9C%EC%9A%B8">서울</a> › 구로구');
    expect(p.html).toContain('<a href="/region/%EC%84%9C%EC%9A%B8">서울 전체 보기 ›</a>');
    expect(p.html).toContain('<a href="/">전국 목록으로 ›</a>');
  });
  it("순서 = 미분양 남은 단지 먼저 → 총 세대수 많은 순 → 이름순", () => {
    const order = [...p.html.matchAll(/<a href="\/apt\/([^"]+)">/g)].map((m) => m[1]);
    expect(order).toEqual(["g2", "g1", "g3"]); // 가단지·나단지(같은 300세대 → 이름순) → 완판단지(900세대여도 뒤)
  });
  it("단지 줄 = /apt 링크 + 분양가 + 미분양/총 + 입주, 0 이면 미분양 조각 없이 총 세대만", () => {
    expect(p.html).toContain('<li><a href="/apt/g2">가단지</a> · 분양가 5억 · 미분양 9세대 / 총 300세대 · 입주 2027년 01월</li>');
    expect(p.html).toMatch(/완판단지<\/a> · 분양가 [^·]+ · 총 900세대 · 입주 /);
    expect(p.html).not.toContain("분양 완료");
  });
  it("점수·등급 0 (결정 27)", () => {
    expect(p.html).not.toMatch(/점수|등급/);
  });
  it("통계 한 줄 — 시도 두 값 + 그 구 합계출산율(화면 RegionStats·FIELD_META 와 같은 말)", () => {
    expect(p.html).toContain("<p>서울 주택보급률 93.9% · 서울 인구 증감 -0.4% · 구로구 합계출산율 0.725명</p>");
  });
  it("출산율이 구 안에서 갈리면(강서구) 그 칸만 뺀다", () => {
    expect(/** @type {any} */ (page("서울/강서구")).html).toContain("<p>서울 주택보급률 93.9% · 서울 인구 증감 -0.4%</p>");
  });
  it("시도 허브에는 출산율을 싣지 않는다", () => {
    expect(/** @type {any} */ (page("서울")).html).not.toContain("합계출산율");
  });
  it("BreadcrumbList JSON-LD 하나, 파싱 가능", () => {
    const m = /<script type="application\/ld\+json">([^<]*)<\/script>/.exec(p.html);
    expect(m).toBeTruthy();
    const ld = JSON.parse(/** @type {RegExpExecArray} */ (m)[1]);
    expect(ld["@type"]).toBe("BreadcrumbList");
    expect(ld.itemListElement.map((/** @type {any} */ x) => [x.position, x.name])).toEqual([
      [1, "전국"],
      [2, "서울"],
      [3, "구로구"],
    ]);
    expect(ld.itemListElement[2].item).toBe(`${ORIGIN}/region/%EC%84%9C%EC%9A%B8/%EA%B5%AC%EB%A1%9C%EA%B5%AC`);
  });
  it("3곳 구 허브는 robots 메타 0개", () => {
    expect(countOf(p.html, 'name="robots"')).toBe(0);
    expect(p.noindex).toBe(false);
  });
});

describe("1~2곳 구 허브 = noindex,follow + 사이트맵 제외 (결정 31) · 시도 허브는 늘 색인", () => {
  it("기준값은 2", () => {
    expect(HUB_NOINDEX_MAX).toBe(2);
  });
  it("2곳(얇은 단지 포함해 2곳) 구 허브 → noindex 1개, </head> 앞", () => {
    const p = /** @type {any} */ (page("서울/강서구"));
    expect(p.noindex).toBe(true);
    expect(countOf(p.html, '<meta name="robots" content="noindex,follow" />')).toBe(1);
    expect(p.html.indexOf('name="robots"')).toBeLessThan(p.html.indexOf("</head>"));
  });
  it("1곳 구 허브 → noindex", () => {
    expect(/** @type {any} */ (page("서울/중구")).noindex).toBe(true);
  });
  it("3곳(얇은 단지 1곳 포함) 구 허브 → 색인", () => {
    expect(/** @type {any} */ (page("경기/수원시 권선구")).noindex).toBe(false);
  });
  it("시도 허브는 단지가 적어도 noindex 아님", () => {
    const sejong = /** @type {any} */ (page("세종"));
    expect(sejong.noindex).toBe(false);
    expect(countOf(sejong.html, 'name="robots"')).toBe(0);
  });
  it("사이트맵 = 시도 0.7 + 색인 구 0.6 만 (noindex 구 없음) · lastmod 없음", () => {
    const locs = R.sitemapEntries.map((e) => e.loc);
    expect(locs).toContain(`${ORIGIN}/region/%EC%84%9C%EC%9A%B8`);
    expect(locs).toContain(`${ORIGIN}/region/%EC%84%9C%EC%9A%B8/%EA%B5%AC%EB%A1%9C%EA%B5%AC`);
    expect(locs).not.toContain(`${ORIGIN}/region/%EC%84%9C%EC%9A%B8/%EA%B0%95%EC%84%9C%EA%B5%AC`);
    expect(locs).not.toContain(`${ORIGIN}/region/%EC%84%9C%EC%9A%B8/%EC%A4%91%EA%B5%AC`);
    for (const p of R.pages) {
      const inMap = locs.includes(`${ORIGIN}${p.path}`);
      expect(inMap).toBe(!p.noindex);
    }
    expect(R.sitemapEntries.filter((e) => e.pri === "0.7")).toHaveLength(3);
    // 허브는 sitemap-regions.xml 묶음에만(그집얼마 세션 550)
    const maps = buildSitemaps(["a1"], R.sitemapEntries);
    const xml = /** @type {{ xml: string }} */ (maps.find((m) => m.file === "sitemap-regions.xml")).xml;
    expect(xml).toContain(`<loc>${ORIGIN}/region/%EC%84%9C%EC%9A%B8</loc><priority>0.7</priority>`);
    expect(xml).not.toContain("lastmod");
    expect(countOf(xml, "<url>")).toBe(R.sitemapEntries.length);
    expect(maps.reduce((n, m) => n + countOf(m.xml, "<url>"), 0)).toBe(2 + R.sitemapEntries.length + 1);
    for (const m of maps) if (m.file !== "sitemap-regions.xml") expect(m.xml).not.toContain("/region/");
  });
});

describe("허브 CollectionPage·ItemList JSON-LD (그집얼마 세션 550) — 본문 목록 링크와 같은 줄·같은 순서", () => {
  /** @param {string} html @returns {any[]} */
  const ldsOf = (html) =>
    [...html.matchAll(/<script type="application\/ld\+json">([^<]*)<\/script>/g)].map((m) => JSON.parse(m[1]));
  /** @param {string} s */
  const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  /** 본문(#root ~ </main>)의 <ul> 안 링크만 — 경로 줄·「전체 보기」·「전국 목록으로」는 빼고 @param {string} html */
  const listLinksOf = (html) => {
    const root = html.slice(html.indexOf('<div id="root"'), html.indexOf("</main>"));
    return [...root.matchAll(/<ul>(.*?)<\/ul>/g)].flatMap((u) =>
      [...u[1].matchAll(/<a href="([^"]+)">([^<]*)<\/a>/g)].map((m) => ({ url: `${ORIGIN}${unesc(m[1])}`, name: unesc(m[2]) })),
    );
  };

  it("모든 허브(구·시도·noindex 구 포함): 스크립트 2개 = BreadcrumbList 다음 CollectionPage, 둘 다 파싱", () => {
    expect(R.pages.length).toBeGreaterThan(5);
    for (const p of R.pages) {
      const lds = ldsOf(p.html);
      expect(lds.map((x) => x["@type"])).toEqual(["BreadcrumbList", "CollectionPage"]);
    }
  });
  it("ItemList 줄 = 본문 목록 링크 줄 그대로(주소·이름·순서) · position 1부터 · numberOfItems = 줄 수", () => {
    for (const p of R.pages) {
      const col = ldsOf(p.html)[1];
      const list = col.mainEntity;
      expect(list["@type"]).toBe("ItemList");
      const want = listLinksOf(p.html);
      expect(want.length).toBeGreaterThan(0);
      expect(list.itemListElement.map((/** @type {any} */ x) => ({ url: x.url, name: x.name }))).toEqual(want);
      expect(list.itemListElement.map((/** @type {any} */ x) => x.position)).toEqual(want.map((_, i) => i + 1));
      expect(list.itemListElement.every((/** @type {any} */ x) => x["@type"] === "ListItem")).toBe(true);
      expect(list.numberOfItems).toBe(want.length);
    }
  });
  it("구 허브 = 단지 줄(화면 순서 g2·g1·g3) · 시도 허브 = 시군구 허브 줄 → 구 빈 단지 줄", () => {
    const gu = ldsOf(/** @type {any} */ (page("서울/구로구")).html)[1].mainEntity.itemListElement;
    expect(gu.map((/** @type {any} */ x) => x.url)).toEqual(["g2", "g1", "g3"].map((id) => `${ORIGIN}/apt/${id}`));
    expect(gu.map((/** @type {any} */ x) => x.name)).toEqual(["가단지", "나단지", "완판단지"]);
    const seoul = ldsOf(/** @type {any} */ (page("서울")).html)[1].mainEntity.itemListElement;
    expect(seoul.map((/** @type {any} */ x) => x.name)).toEqual(["구로구", "강서구", "중구", "단지x2"]);
    expect(seoul[0].url).toBe(`${ORIGIN}/region/%EC%84%9C%EC%9A%B8/%EA%B5%AC%EB%A1%9C%EA%B5%AC`);
    const sejong = ldsOf(/** @type {any} */ (page("세종")).html)[1].mainEntity.itemListElement;
    expect(sejong.every((/** @type {any} */ x) => x.url.startsWith(`${ORIGIN}/apt/`))).toBe(true);
  });
  it("CollectionPage 이름 = h1 글자 · url = canonical · 화면에 없는 값(가격·평점·점수) 0", () => {
    for (const p of R.pages) {
      const col = ldsOf(p.html)[1];
      const h1 = /<h1>([^<]*)<\/h1>/.exec(p.html);
      expect(col.name).toBe(unesc(/** @type {RegExpExecArray} */ (h1)[1]));
      expect(p.html).toContain(`<link rel="canonical" href="${col.url}" />`);
      const s = JSON.stringify(col);
      expect(s).not.toMatch(/price|rating|offers|review|점수|등급/i);
      // 키 허용 목록 — 윗단·목록·모든 줄(첫 줄만 보면 뒤 줄에 붙은 값은 못 잡는다)
      expect(Object.keys(col).sort()).toEqual(["@context", "@type", "mainEntity", "name", "url"]);
      expect(Object.keys(col.mainEntity).sort()).toEqual(["@type", "itemListElement", "numberOfItems"]);
      for (const it of col.mainEntity.itemListElement) expect(Object.keys(it).sort()).toEqual(["@type", "name", "position", "url"]);
    }
  });
  it("단지 이름에 </script>·& 가 있어도 스크립트가 안 끊기고 파싱된다", () => {
    const r = buildRegionPages(TEMPLATE, [apt("z1", { name: "</script><b>&단지" }), apt("z2"), apt("z3")]);
    const p = /** @type {any} */ (r.pages.find((x) => x.segments.join("/") === "서울/구로구"));
    expect(p.html).not.toContain("</script><b>");
    const names = ldsOf(p.html)[1].mainEntity.itemListElement.map((/** @type {any} */ x) => x.name);
    expect(names).toContain("</script><b>&단지");
  });
});

describe("이름 방어 — 공백·한글·시도 아닌 값·폴더로 못 쓰는 이름·0곳 시도", () => {
  it("공백 든 구 이름: 폴더는 원문, canonical 은 %20", () => {
    const p = /** @type {any} */ (page("경기/수원시 권선구"));
    expect(p.segments).toEqual(["경기", "수원시 권선구"]);
    expect(p.html).toContain(`href="${ORIGIN}/region/%EA%B2%BD%EA%B8%B0/%EC%88%98%EC%9B%90%EC%8B%9C%20%EA%B6%8C%EC%84%A0%EA%B5%AC"`);
  });
  it("시도 아닌 지역 값(안심뉴타운)은 허브를 안 만들고 센다", () => {
    expect(R.pages.some((p) => p.segments[0] === "안심뉴타운")).toBe(false);
    expect(R.skipped.notSido).toBe(1);
  });
  it("'/'·'..' 든 구 이름은 구 허브만 안 만든다 — 그 단지는 시도 허브에 단지 줄로(보완 F4)", () => {
    expect(R.skipped.badName).toBe(2);
    expect(R.pages.some((p) => p.segments.some((s) => s.includes("/") || s.includes("..")))).toBe(false);
    expect(/** @type {any} */ (page("서울")).html).toContain('<li><a href="/apt/x2">');
    expect(/** @type {any} */ (page("경기")).html).toContain('<li><a href="/apt/x3">');
    expect(/** @type {any} */ (page("경기")).html).toContain("<h1>경기 분양·미분양 아파트 4곳 (미분양 기록 4곳)</h1>");
    expect(R.pages.filter((p) => p.html.includes("/apt/x2"))).toHaveLength(1);
  });
  it("단지 0곳 시도(부산)는 허브가 없다 · 시도 허브는 있는 시도만", () => {
    expect(page("부산")).toBeUndefined();
    expect(R.pages.filter((p) => p.segments.length === 1).map((p) => p.segments[0])).toEqual(["서울", "세종", "경기"]);
  });
  it("id·name 없는 행은 세지 않는다", () => {
    expect(/** @type {any} */ (page("서울/구로구")).html).toContain("3곳");
  });
});

describe("시도 허브 (결정 36) — 구 목록 + 단지 수, 구 빈 단지는 단지 줄로", () => {
  it("서울: h1 은 시도 전체 수, 구 목록은 단지 수 많은 순 → 이름순", () => {
    const p = /** @type {any} */ (page("서울"));
    expect(p.html).toContain("<h1>서울 분양·미분양 아파트 7곳 (미분양 기록 5곳)</h1>"); // 폴더로 못 쓰는 구(x2)도 센다(F4)
    const gus = [...p.html.matchAll(/<li><a href="\/region\/[^"]+">([^<]+)<\/a> (\d+)곳 \(미분양 기록 (\d+)곳\)<\/li>/g)].map(
      (m) => `${m[1]}:${m[2]}:${m[3]}`,
    );
    expect(gus).toEqual(["구로구:3:2", "강서구:2:2", "중구:1:0"]);
    expect(p.html).toContain('<a href="/region/%EC%84%9C%EC%9A%B8/%EA%B5%AC%EB%A1%9C%EA%B5%AC">구로구</a>');
    // 단지 줄은 구 허브 몫(중복 없음) — 시도 허브엔 폴더로 못 쓰는 구의 단지(x2)만
    expect(countOf(p.html, '<li><a href="/apt/')).toBe(1);
  });
  it("세종(구 빈 행): 구 목록 없이 단지 줄 2개, 빵부스러기 전국 › 세종", () => {
    const p = /** @type {any} */ (page("세종"));
    expect(p.html).toContain("<h1>세종 분양·미분양 아파트 2곳 (미분양 기록 1곳)</h1>");
    expect(p.html).not.toContain("<h2>시군구</h2>");
    expect(countOf(p.html, '<li><a href="/apt/')).toBe(2);
    expect(p.html).toContain('<a href="/">전국</a> › 세종');
  });
});

describe("시도 통계 한 줄 — 시도 안에서 값이 하나일 때만", () => {
  it("값이 갈리면 그 칸을 뺀다(시도 단위가 아니라는 뜻)", () => {
    const line = sidoStatLine("서울", [apt("a", { popGrowth: -0.4 }), apt("b", { popGrowth: 0.1 })]);
    expect(line).toBe("서울 주택보급률 93.9%");
  });
  it("둘 다 없으면 빈 문자열 → 허브에 통계 줄 없음", () => {
    expect(sidoStatLine("서울", [apt("a", { popGrowth: null, housingSupplyLevel: null })])).toBe("");
  });
  it("양수 인구 증감은 + 를 붙인다(화면과 같게)", () => {
    expect(sidoStatLine("경기", [apt("a", { popGrowth: 0.3, housingSupplyLevel: null })])).toBe("경기 인구 증감 +0.3%");
  });
});

describe("guStatLine — 구 합계출산율, 구 안에서 값 하나일 때만 (보완 F3)", () => {
  it("같으면 '{구} 합계출산율 {v}명'", () => {
    expect(guStatLine("구로구", [apt("a"), apt("b")])).toBe("구로구 합계출산율 0.725명");
  });
  it("갈리면·전부 없으면 빈 문자열", () => {
    expect(guStatLine("구로구", [apt("a"), apt("b", { fertilityRate: 0.8 })])).toBe("");
    expect(guStatLine("구로구", [apt("a", { fertilityRate: null })])).toBe("");
  });
});

describe("hubAptOrder 경계", () => {
  it("미분양 모름(null)은 남음 아님으로, 세대 모름은 뒤로", () => {
    const xs = [apt("a", { unsold: null, units: 10 }), apt("b", { unsold: 1, units: null }), apt("c", { unsold: 1, units: 5 })];
    expect([...xs].sort(hubAptOrder).map((x) => x.id)).toEqual(["c", "b", "a"]);
  });
});

// 세션689 PR-3(👤 Q8 · 설계서 govlist §6) — 명단 등재·수 비공개도 「미분양 기록」으로 센다 · 글자는 화면 상세와 같다
describe("허브 — 명단 등재·수 비공개 (세션689)", () => {
  const HID = { region: "대구", gu: "달서구", unsold: null, unsoldRate: null, unsoldSource: "govlist", unsoldListedHidden: true, unsoldListedAsOf: "2026-09-30" };
  it("단지 줄 글자 = 「미분양 비공개 (대구시 2026년 9월말 명단)」 = 「미분양 」 + 화면 상세(FIELD_META unsold)", () => {
    const fmt = /** @type {(v: any, a: any) => string} */ (FIELD_META.unsold.fmt);
    expect(hubUnsoldText(null, HID)).toBe("미분양 비공개 (대구시 2026년 9월말 명단)");
    expect(hubUnsoldText(null, HID)).toBe(`미분양 ${fmt(null, HID)}`);
    // 명단 출처 0 은 「분양 완료」가 아니라 미등재 사실
    const z = { ...HID, unsold: 0, unsoldListedHidden: false };
    expect(hubUnsoldText(0, z)).toBe(`미분양 ${fmt(0, z)}`);
    expect(hubUnsoldText(0, z)).toBe("미분양 0 (대구시 2026-09 명단 미등재)");
  });
  it("청약홈 수는 「추가 모집 …」 한 줄(단지 줄까지) · 명단 수는 「미분양 …」 · 청약홈 0 은 빈 글자", () => {
    const a = { id: "ah-1", name: "가", unsold: 187, unsoldSource: "applyhome", unsoldNoticeAsOf: "2026-09-22", units: 638 };
    expect(hubUnsoldText(187, a)).toBe("추가 모집 187세대 · 청약홈 2026년 9월 공고");
    expect(hubAptLine(a)).toContain(" · 추가 모집 187세대 · 청약홈 2026년 9월 공고 / 총 638세대 · ");
    expect(hubUnsoldText(0, { ...a, unsold: 0 })).toBe("");
    expect(hubAptLine({ ...a, unsold: 0 })).toContain(" · 총 638세대 · ");
    expect(hubUnsoldText(25, { unsoldSource: "govlist" })).toBe("미분양 25세대");
  });
  it("칸이 없거나 false 면 지금 그대로(남음·0·모름)", () => {
    for (const a of [undefined, {}, { unsoldListedHidden: false, unsoldSource: "kosis" }]) {
      expect(hubUnsoldText(1234, a)).toBe("미분양 1,234세대");
      expect(hubUnsoldText(0, a)).toBe("");
      expect(hubUnsoldText(null, a)).toBe("");
    }
  });
  it("정렬·제목 수 — 비공개 단지는 「기록」 쪽(모름보다 앞) · 제목 「미분양 기록」에 센다", () => {
    const xs = [apt("a", { unsold: null, units: 900 }), apt("h", { ...HID, units: 10 }), apt("b", { unsold: 0, units: 500 })];
    expect([...xs].sort(hubAptOrder).map((x) => x.id)).toEqual(["h", "a", "b"]);
    const L = [
      apt("d1", { ...HID, name: "두류단지", units: 433 }),
      apt("d2", { region: "대구", gu: "달서구", name: "모름단지", unsold: null }),
      apt("d3", { region: "대구", gu: "달서구", name: "남음단지", unsold: 4 }),
    ];
    const p = buildRegionPages(TEMPLATE, L).pages.find((q) => q.segments.join("/") === "대구/달서구");
    expect(p?.html).toContain("<h1>대구 달서구 분양·미분양 아파트 3곳 (미분양 기록 2곳)</h1>");
    expect(p?.html).toContain("미분양 비공개 (대구시 2026년 9월말 명단)");
    expect(p?.html).not.toContain("미분양 —"); // 모르면 조각째 뺀다(세션719)
    expect(p?.html).toMatch(/모름단지<\/a>[^<]* · 총 |모름단지<\/a>[^<]*총 /);
  });
});

// 세션719 — 첫 목록과 같은 판정(근거 칸)으로 세고 줄 세운다. 근거가 있어도 수를 모르면 줄에 미분양 글자가 없다.
describe("허브 — 근거 칸 (세션719)", () => {
  it("근거가 있는 단지를 먼저 세우고 제목 수에 센다", () => {
    const L = [
      apt("r1", { region: "대구", gu: "중구", units: 900, unsold: null, unsoldRecord: null }),
      apt("r2", { region: "대구", gu: "중구", units: 100, unsold: null, unsoldRecord: "naver" }),
      apt("r3", { region: "대구", gu: "중구", units: 200, unsold: 4, unsoldRecord: "fact" }),
    ];
    expect([...L].sort(hubAptOrder).map((x) => x.id)).toEqual(["r3", "r2", "r1"]);
    const p = buildRegionPages(TEMPLATE, L).pages.find((q) => q.segments.join("/") === "대구/중구");
    expect(p?.html).toContain("<h1>대구 중구 분양·미분양 아파트 3곳 (미분양 기록 2곳)</h1>");
  });
});

describe("허브 장 틀 검사 — 단지 장과 같은 방식", () => {
  it("템플릿에 robots 메타가 있으면 throw", () => {
    const bad = TEMPLATE.replace("</head>", '<meta name="robots" content="all" /></head>');
    expect(() => buildRegionPages(bad, LIST)).toThrow(/robots/);
  });
  it("</head> 가 둘이면 throw", () => {
    const bad = TEMPLATE.replace("</head>", "</head></head>");
    expect(() => buildRegionPages(bad, LIST)).toThrow(/<\/head>/);
  });
});

describe("홈 골격 지역 제목 = 시도 허브 링크 (결정 37)", () => {
  it("17종만 링크, 밖 값·기타는 링크 없음, href 는 앱 buildRegionPath 와 같다", () => {
    const h = buildHomeSkeleton(/** @type {any[]} */ ([
      { id: "1", name: "a", region: "서울" },
      { id: "2", name: "b", region: "안심뉴타운" },
      { id: "3", name: "c", region: "" },
    ]));
    expect(h).toContain(`<h3><a href="${buildRegionPath("서울")}">서울</a> (1곳)</h3>`);
    expect(h).toContain("<h3>안심뉴타운 (1곳)</h3>");
    expect(h).toContain("<h3>기타 (1곳)</h3>");
  });
});
