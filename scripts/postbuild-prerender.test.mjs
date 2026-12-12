// @ts-check
/**
 * postbuild-prerender 순수 함수 테스트 (세션 504, 감사 단계 2-C).
 *
 * 배경 — 세션503 이 `/apt/{id}` 주소를 열었지만 검색에는 쓸모가 없었다. 라이브 실측(2026-08-08):
 *   1. `sitemap.xml` 에 URL 이 **2개**뿐이었다(홈·/upcoming). 단지 페이지는 구글이 **발견조차 못 함**.
 *      (세션503 인계문의 "sitemap 2,043개" 는 사실이 아니었다.)
 *   2. 모든 주소의 `canonical` 이 루트 고정 → 발견해도 **홈의 사본**으로 무시된다.
 *      JS 가 canonical 을 바꾸는 코드도 0건이었다(전수 grep).
 *   3. 프리렌더가 홈 골격 하나뿐 → JS 안 도는 봇(네이버 Yeti·카톡)에겐 전부 홈.
 *
 * 이 테스트는 그 셋이 되돌아오는 것을 막는다.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { esc, buildAptHtml, buildAptJsonLd, buildHomeSkeleton, buildUpcomingHtml, kstToday, upcomingItems, groupUpcomingStatic, buildSitemaps, buildSitemapIndex, SITEMAP_FILES, isThinApt, planThin, buildAptPages, SEO_THIN_CAP, seoThinRecord, isNewApt, SEO_NEW_DAYS } from "./postbuild-prerender.mjs";

/** index.html 의 관련 태그만 추린 최소 틀 (실제 파일과 같은 형태) */
const TEMPLATE = [
  `<!DOCTYPE html><html lang="ko"><head>`,
  `<meta name="description" content="전국 미분양 아파트를 6개 카테고리 41개 지표로 비교 분석" />`,
  `<meta property="og:title" content="미분양 비교 엔진 v3.0" />`,
  `<meta property="og:description" content="전국 미분양 아파트를 6개 카테고리 41개 지표로 비교 분석" />`,
  `<meta property="og:url" content="https://www.xn--hg3bi2ac4o1ig57cnoa.com/" />`,
  `<meta name="twitter:title" content="미분양 비교 엔진 v3.0" />`,
  `<meta name="twitter:description" content="전국 미분양 아파트를 6개 카테고리 41개 지표로 비교 분석" />`,
  `<link rel="canonical" href="https://www.xn--hg3bi2ac4o1ig57cnoa.com/" />`,
  `<title>미분양 비교 엔진 v3.0</title>`,
  `</head><body><div id="root" class="notranslate"></div></body></html>`,
].join("\n");

const APT = {
  id: "ah-2020910001",
  name: "강서　크라운팰리스（서울）",
  region: "서울",
  gu: "강서구",
  dong: "화곡6동",
  price: 24400,
  area: 20.11,
  builder: "강서크라운팰리스",
  units: 50,
  unsold: 7,
  subwayDist: 1173,
  subwayName: "우장산역",
  busRoutes: 18,
};

/** 상세 꾸러미 지도(세션672 — buildAptHtml·buildAptPages 필수 인자). 꾸러미 칸 없는 빈 행 = 목록 칸만으로 본문 */
/** @param {Array<Record<string, any>>} rows */
const D = (...rows) => new Map(rows.map((a) => [String(a.id), { id: a.id }]));

describe("esc — HTML 이스케이프", () => {
  it("꺾쇠·따옴표·앰퍼샌드를 막는다 (단지명에 섞여도 마크업이 깨지지 않게)", () => {
    expect(esc(`<b>"A"&B</b>`)).toBe("&lt;b&gt;&quot;A&quot;&amp;B&lt;/b&gt;");
  });

  it("null/undefined 는 빈 문자열", () => {
    expect(esc(null)).toBe("");
    expect(esc(undefined)).toBe("");
  });
});

describe("buildAptHtml — 단지마다 제 canonical·제목·본문", () => {
  const html = buildAptHtml(TEMPLATE, APT, { details: D(APT) });

  it("canonical 이 그 단지 주소다 (루트가 아니라)", () => {
    expect(html).toContain(
      `<link rel="canonical" href="https://www.xn--hg3bi2ac4o1ig57cnoa.com/apt/ah-2020910001" />`,
    );
    expect(html).not.toContain(`<link rel="canonical" href="https://www.xn--hg3bi2ac4o1ig57cnoa.com/" />`);
  });

  it("og:url 도 그 단지 주소다 (카톡·페북 공유)", () => {
    expect(html).toContain(`content="https://www.xn--hg3bi2ac4o1ig57cnoa.com/apt/ah-2020910001"`);
  });

  it("제목이 화면(DetailModal)이 만드는 것과 글자 그대로 같다", () => {
    // DetailModal.tsx:200 — `${name}${where ? ` (${where})` : ""} 분양가·미분양 | 미분양 비교`
    const expected = "강서　크라운팰리스（서울） (서울 강서구) 분양가·미분양 | 미분양 비교";
    expect(html).toContain(`<title>${expected}</title>`);
    expect(html).toContain(`<meta property="og:title" content="${expected}" />`);
  });

  it("h1 이 단지명 하나다 (홈 h1 과 겹쳐 2개가 되지 않게)", () => {
    const h1s = html.match(/<h1>/g) ?? [];
    expect(h1s).toHaveLength(1);
    expect(html).toContain("<h1>강서　크라운팰리스（서울）</h1>");
  });

  it("본문에 단지 정보가 실려 있다 (JS 안 도는 봇이 읽을 것)", () => {
    // 세션672: 화면(상세 창 머리글) 표기 — 옛 aptFacts 의 "24,400만원" 이 아니라 fmtPrice "2억 4,400만"
    expect(html).toContain("<li>분양가: 2억 4,400만 (전용 20.11㎡)</li>");
    expect(html).toContain("<li>시공사: 강서크라운팰리스</li>");
    expect(html).not.toMatch(/<div id="root"[^>]*>\s*<\/div>/); // 빈 root 가 남으면 안 된다
  });

  it("og:description 과 twitter:description 도 단지 요약 정보로 치환된다 (홈 문구가 아니라)", () => {
    expect(html).toContain(
      `<meta property="og:description" content="강서　크라운팰리스（서울） (서울 강서구) 분양가·미분양 정보.`,
    );
    expect(html).toContain(
      `<meta name="twitter:description" content="강서　크라운팰리스（서울） (서울 강서구) 분양가·미분양 정보.`,
    );
    expect(html).not.toContain(
      `<meta property="og:description" content="전국 미분양 아파트를 6개 카테고리 41개 지표로 비교 분석" />`,
    );
    expect(html).not.toContain(
      `<meta name="twitter:description" content="전국 미분양 아파트를 6개 카테고리 41개 지표로 비교 분석" />`,
    );
  });

  it("틀을 망가뜨리지 않는다 — 치환은 각 1곳뿐", () => {
    expect((html.match(/rel="canonical"/g) ?? [])).toHaveLength(1);
    expect((html.match(/<title>/g) ?? [])).toHaveLength(1);
  });
});

describe("buildUpcomingHtml — /upcoming 정적 페이지 프리렌더", () => {
  const html = buildUpcomingHtml(TEMPLATE);

  it("canonical 과 og:url 이 /upcoming 주소다", () => {
    expect(html).toContain(
      `<link rel="canonical" href="https://www.xn--hg3bi2ac4o1ig57cnoa.com/upcoming" />`,
    );
    expect(html).toContain(
      `<meta property="og:url" content="https://www.xn--hg3bi2ac4o1ig57cnoa.com/upcoming" />`,
    );
  });

  it("제목과 설명이 분양 예정 캘린더 안내로 치환된다", () => {
    expect(html).toContain("<title>분양 예정 아파트 캘린더·일정 | 전국 미분양 비교 엔진</title>");
    expect(html).toContain(
      `<meta property="og:title" content="분양 예정 아파트 캘린더·일정 | 전국 미분양 비교 엔진" />`,
    );
    expect(html).toContain(
      `<meta property="og:description" content="전국 분양 예정·청약 일정 및 분양 현황을 캘린더와 단지 목록으로 확인하고 비교 분석해 보세요." />`,
    );
  });

  it("본문에 분양 예정 안내 골격이 실려 있다", () => {
    expect(html).toContain("<h1>전국 분양 예정 아파트</h1>");
    expect(html).not.toMatch(/<div id="root"[^>]*>\s*<\/div>/);
  });

  it("목록을 안 주면 화면의 빈 목록 안내 한 줄(2u 세션 550)", () => {
    expect(html).toContain("<p>현재 분양 임박 단지가 없습니다.</p>");
    expect(html).not.toContain("/apt/");
  });
});

// 화면 목록과 같은 단지·묶음·글자인지는 src/utils/upcomingStatic.test.jsx 가 실제 /api/upcoming 처리기·UpcomingCardList 로 맞댄다.
// 여기서는 KST 날짜·골라 내기·HTML 모양만 본다.
describe("/upcoming 정적 단지 목록 (2u 세션 550)", () => {
  /** @param {string} id @param {string} stage @param {string | null} rd @param {Record<string, any>} [o] */
  const U = (id, stage, rd, o = {}) => ({ id, name: `단지${id}`, region: "서울", gu: "구로구", presaleStage: stage, presaleRecruitDate: rd, ...o });
  const T = "2026-12-10";

  it("kstToday = 한국 날짜 — UTC 15:00 부터 다음 날(빌드 PC 가 UTC 여도)", () => {
    expect(kstToday(new Date("2026-12-09T14:59:59Z"))).toBe("2026-12-09");
    expect(kstToday(new Date("2026-12-09T15:00:00Z"))).toBe("2026-12-10");
    expect(kstToday(new Date("2026-12-09T15:30:00Z"))).toBe("2026-12-10");
  });

  it("upcomingItems = 단계 셋만 · 분양계획의 지난 모집일(일자·월)만 뺌 · 분양계획→청약중→분양중 · 단계마다 id 오름차순", () => {
    const list = [
      U("ah-9", "분양중", "2026-01-01"),
      U("ap-3", "분양계획", "2026-12-09"),
      U("ap-2", "분양계획", "2026-12-10"),
      U("ah-10", "분양중", null),
      U("ap-1", "분양계획", "2026-11"),
      U("ap-4", "분양계획", "2026-12"),
      U("ap-5", "분양계획", "미정"),
      U("ah-1", "청약중", "2026-11-01"),
      U("ah-2", "분양완료", "2027-01-01"),
    ];
    expect(upcomingItems(list, T).map((a) => a.id)).toEqual(["ap-2", "ap-4", "ap-5", "ah-1", "ah-10", "ah-9"]);
  });

  it("묶음 = 임박(오늘~7일, 가까운 날 먼저) → 이번 달 이후 월 → 모집 시작(지난 모집, 최근 먼저) → 일정 미정 · 다른 해는 「YYYY년 N월」", () => {
    const items = [
      U("a", "분양중", "2026-12-17"),
      U("b", "분양중", "2025-08-03"),
      U("c", "분양중", "2027-02"),
      U("d", "분양중", "2026-12-18"),
      U("e", "분양중", "2026.12.10"),
      U("f", "분양중", "2026 하반기"),
      U("g", "분양중", "2026-12"),
      U("h", "분양중", "2026-11"),
      U("i", "분양중", "2026-12-09"),
      U("j", "분양중", "2026-11-03"),
    ];
    const g = groupUpcomingStatic(items, T);
    expect(g.map((x) => [x.label, x.items.map((a) => a.id)])).toEqual([
      ["🔥 청약 임박", ["e", "a"]],
      ["📆 12월 예정", ["d", "g"]],
      ["📆 2027년 2월 예정", ["c"]],
      ["🏠 모집 시작한 분양 중", ["i", "j", "h", "b"]],
      ["📋 일정 미정", ["f"]],
    ]);
  });

  it("줄 글자 = 칩·단계 배지·이름 링크·시도 구·모집일(점 구분 · 못 읽는 글자는 원문) — 이름은 escape", () => {
    const html = buildUpcomingHtml(TEMPLATE, [
      U("ap-1", "분양계획", "2026-12", { name: "가&나 <단지>" }),
      U("ah 2", "분양중", "2026-12-20", { gu: "" }),
      U("ah-3", "청약중", "2026 하반기"),
    ], T);
    expect(html).toContain("<h2>전체 3</h2>");
    expect(html).toContain(`<li>12월 예정 · 분양 예정 · <a href="/apt/ap-1">가&amp;나 &lt;단지&gt;</a> · 서울 구로구</li>`);
    expect(html).toContain(`<li>분양중 · <a href="/apt/ah%202">단지ah 2</a> · 서울 · 2026.12.20 모집</li>`);
    expect(html).toContain(`<li>청약중 · <a href="/apt/ah-3">단지ah-3</a> · 서울 구로구 · 2026 하반기 모집</li>`);
    expect(html).toContain("<h3>📆 12월 예정 2</h3>");
    expect(html).toContain("<h3>📋 일정 미정 1</h3>");
    expect(html).not.toContain("현재 분양 임박 단지가 없습니다");
  });
});

describe("buildSitemaps · buildSitemapIndex — 묶음 색인 + 세 묶음으로 단지를 구글이 발견할 수 있게(2u 세션 550)", () => {
  const O = "https://www.xn--hg3bi2ac4o1ig57cnoa.com";
  const hubs = [
    { loc: `${O}/region/%EC%84%9C%EC%9A%B8`, pri: "0.7" },
    { loc: `${O}/region/%EC%84%9C%EC%9A%B8/%EA%B5%AC%EB%A1%9C%EA%B5%AC`, pri: "0.6" },
  ];
  const maps = buildSitemaps(["ah-1", "ap-2", "ap 3"], hubs);
  const index = buildSitemapIndex(maps.map((m) => m.file));
  /** @param {string} f */
  const xmlOf = (f) => /** @type {{ xml: string }} */ (maps.find((m) => m.file === f)).xml;

  it("lastmod 를 쓰지 않는다 — 색인·묶음 모두 (실제 변경일을 모르므로 빌드 날짜를 넣지 않는다)", () => {
    expect(index).not.toContain("lastmod");
    for (const m of maps) expect(m.xml).not.toContain("lastmod");
  });

  it("묶음 = 고정 장 · 지역 허브 · 단지 순서, 파일 이름 고정", () => {
    expect(maps.map((m) => m.file)).toEqual(["sitemap-pages.xml", "sitemap-regions.xml", "sitemap-apts.xml"]);
    expect(Object.values(SITEMAP_FILES)).toEqual(maps.map((m) => m.file));
  });

  it("세 묶음 주소 합 = 옛 한 파일의 주소 그대로(홈·/upcoming·허브·단지 순) — 빠짐·더함·겹침 0", () => {
    const all = maps.flatMap((m) => locs(m.xml));
    expect(all).toEqual([`${O}/`, `${O}/upcoming`, hubs[0].loc, hubs[1].loc, `${O}/apt/ah-1`, `${O}/apt/ap-2`, `${O}/apt/ap%203`]);
    expect(new Set(all).size).toBe(all.length);
    expect(maps.map((m) => m.count)).toEqual([2, 2, 3]);
    for (const m of maps) expect(countOf(m.xml, "<url>")).toBe(m.count);
  });

  it("묶음마다 자기 몫만 — 고정 장 2 · 허브는 /region/ 만 · 단지는 /apt/ 만 · 우선순위 그대로", () => {
    expect(locs(xmlOf("sitemap-pages.xml"))).toEqual([`${O}/`, `${O}/upcoming`]);
    expect(xmlOf("sitemap-pages.xml")).toContain(`<loc>${O}/</loc><priority>1.0</priority>`);
    expect(xmlOf("sitemap-pages.xml")).toContain(`<loc>${O}/upcoming</loc><priority>0.8</priority>`);
    expect(locs(xmlOf("sitemap-regions.xml")).every((u) => u.startsWith(`${O}/region/`))).toBe(true);
    expect(xmlOf("sitemap-regions.xml")).toContain(`<loc>${hubs[0].loc}</loc><priority>0.7</priority>`);
    expect(locs(xmlOf("sitemap-apts.xml")).every((u) => u.startsWith(`${O}/apt/`))).toBe(true);
    expect(xmlOf("sitemap-apts.xml")).toContain(`<loc>${O}/apt/ah-1</loc><priority>0.6</priority>`);
  });

  it("색인 = sitemapindex · 묶음 파일마다 절대 주소 한 줄(같은 사이트·같은 폴더)", () => {
    expect(index.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(index).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(index.trimEnd().endsWith("</sitemapindex>")).toBe(true);
    expect(locs(index)).toEqual(maps.map((m) => `${O}/${m.file}`));
    expect(countOf(index, "<sitemap>")).toBe(3);
    expect(index).not.toContain("<urlset");
  });

  it("단지 주소가 buildAptHtml 의 canonical 과 정확히 같다", () => {
    // 다르면 구글이 "sitemap 과 canonical 이 어긋난다" 고 본다 (공식 문서 경고).
    const html = buildAptHtml(TEMPLATE, { ...APT, id: "ah-1" }, { details: D({ id: "ah-1" }) });
    const canonical = html.match(/rel="canonical" href="([^"]+)"/)?.[1];
    expect(canonical).toBeTruthy();
    expect(xmlOf("sitemap-apts.xml")).toContain(`<loc>${canonical}</loc>`);
  });

  it("묶음마다 유효한 XML 머리와 닫는 태그를 갖는다", () => {
    for (const m of maps) {
      expect(m.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
      expect(m.xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
      expect(m.xml.trimEnd().endsWith("</urlset>")).toBe(true);
    }
  });
});

describe("buildHomeSkeleton — 홈에서 지역별 단지로 건너갈 링크", () => {
  /** @param {string} region @param {number} n */
  const mk = (region, n, prefix = "p") =>
    Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${region || "none"}-${i + 1}`, name: `${region || "무지역"}단지${i + 1}`, region }));
  const list = [
    ...mk("서울", 10),
    ...mk("인천", 2),
    ...mk("경기", 2),
    ...mk("부산", 1),
    ...mk("", 1),
  ];
  list.push({ id: "x-1", name: "<b>위험</b>단지", region: "경기" });
  const html = buildHomeSkeleton(list);

  it("지역 이름도 esc 한다", () => {
    const h = buildHomeSkeleton([{ id: "r-1", name: "단지", region: "<r>" }]);
    expect(h).toContain("&lt;r&gt; (1곳)");
    expect(h).not.toContain("<r>");
  });

  it("기존 h1·소개·주요 기능을 유지하고 꼬리 JavaScript 안내는 없다(2u 세션 550)", () => {
    expect(html).toContain("<h1>전국 미분양 비교 엔진</h1>");
    expect(html).toContain("<h2>주요 기능</h2>");
    expect(html.startsWith('<div id="root" class="notranslate">')).toBe(true);
    expect(html).not.toContain("JavaScript");
    expect(html.endsWith("</ul></main></div>")).toBe(true);
  });

  it("분양 예정 링크가 있다", () => {
    expect(html).toContain('<h2>분양 예정</h2><p><a href="/upcoming">분양 예정 아파트 일정 보기</a></p>');
    expect(html).toContain("<h2>지역별 단지</h2>");
  });

  it("지역마다 묶고 지역 이름·곳 수를 적는다", () => {
    expect(html).toContain('<h3><a href="/region/%EC%84%9C%EC%9A%B8">서울</a> (10곳)</h3>');
    expect(html).toContain('<h3><a href="/region/%EA%B2%BD%EA%B8%B0">경기</a> (3곳)</h3>');
    expect(html).toContain("<h3>기타 (1곳)</h3>");
  });

  it("지역 순서 = 단지 수 많은 순, 같으면 이름순 (region 빈 단지는 '기타')", () => {
    const order = [...html.matchAll(/<h3>(?:<a [^>]*>)?([^ <]+)(?:<\/a>)? \(/g)].map((m) => m[1]);
    expect(order).toEqual(["서울", "경기", "인천", "기타", "부산"]);
  });

  it("지역마다 목록 순서대로 앞 8곳만 링크하고 나머지는 '외 N곳'(링크 아님)", () => {
    const seoul = html.split('<h3><a href="/region/%EC%84%9C%EC%9A%B8">서울</a> (10곳)</h3>')[1].split("<h3>")[0];
    expect((seoul.match(/<a href=/g) ?? [])).toHaveLength(8);
    expect(seoul).toContain('<a href="/apt/p-%EC%84%9C%EC%9A%B8-1">');
    expect(seoul).toContain("<li>외 2곳</li>");
    expect(seoul).not.toContain("서울단지9");
    expect(seoul.indexOf("서울단지1<")).toBeLessThan(seoul.indexOf("서울단지2<"));
    const busan = html.split('<h3><a href="/region/%EB%B6%80%EC%82%B0">부산</a> (1곳)</h3>')[1].split("<h3>")[0];
    expect(busan).not.toContain("외 ");
  });

  it("단지 이름은 이스케이프한다 (마크업이 깨지지 않게)", () => {
    expect(html).toContain("&lt;b&gt;위험&lt;/b&gt;단지");
    expect(html).not.toContain("<b>위험");
  });

  it("id/name 없는 항목은 건너뛴다", () => {
    const h = buildHomeSkeleton(/** @type {any[]} */ ([null, { id: "a" }, { name: "n" }, { id: "ok", name: "정상", region: "서울" }]));
    expect(h).toContain('<h3><a href="/region/%EC%84%9C%EC%9A%B8">서울</a> (1곳)</h3>');
    expect(h).not.toContain("기타");
  });
});

describe("buildAptHtml — JSON-LD", () => {
  /** @param {string} html */
  const ldOf = (html) => {
    const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(m).toBeTruthy();
    return JSON.parse(m ? m[1] : "null");
  };

  it("</head> 바로 앞에 JSON-LD 둘(단지 + 경로 줄 · 세션671), 첫째는 파싱 가능하고 화면 값만 담는다", () => {
    const html = buildAptHtml(TEMPLATE, APT, { details: D(APT) });
    expect((html.match(/application\/ld\+json/g) ?? [])).toHaveLength(2);
    expect(html).toMatch(/<\/script>\s*<\/head>/);
    const ld = ldOf(html);
    expect(ld["@context"]).toBe("https://schema.org");
    expect(ld["@type"]).toBe("ApartmentComplex");
    expect(ld.name).toBe(APT.name);
    expect(ld.url).toBe("https://www.xn--hg3bi2ac4o1ig57cnoa.com/apt/ah-2020910001");
    expect(ld.address).toEqual({
      "@type": "PostalAddress",
      addressCountry: "KR",
      addressRegion: "서울",
      addressLocality: "강서구",
      streetAddress: "화곡6동",
    });
    expect(ld.numberOfAccommodationUnits).toBe(50);
  });

  it("값이 없으면 키를 뺀다 (units 0·null, 주소 없음)", () => {
    const zero = ldOf(buildAptHtml(TEMPLATE, { ...APT, units: 0 }, { details: D(APT) }));
    expect("numberOfAccommodationUnits" in zero).toBe(false);
    const bare = ldOf(buildAptHtml(TEMPLATE, { id: "x", name: "이름만", region: null, gu: "", dong: "  ", units: null }, { details: D({ id: "x" }) }));
    expect("numberOfAccommodationUnits" in bare).toBe(false);
    expect("address" in bare).toBe(false);
    const partial = buildAptJsonLd({ id: "x", name: "n", region: "서울" }, "u");
    expect(JSON.parse(partial).address).toEqual({ "@type": "PostalAddress", addressCountry: "KR", addressRegion: "서울" });
  });

  it("이름에 </script> 가 들어 있어도 스크립트가 끊기지 않는다", () => {
    const html = buildAptHtml(TEMPLATE, { ...APT, name: 'A</script><img src=x onerror=alert(1)>' }, { details: D(APT) });
    const block = (html.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/) ?? [""])[0];
    expect(block.slice(block.indexOf(">") + 1, -"</script>".length)).not.toContain("<");
    expect(ldOf(html).name).toBe('A</script><img src=x onerror=alert(1)>');
    // 세션671: 경로 줄 BreadcrumbList 가 두 번째 스크립트 — 그 안에도 이름이 들어가지만 날것 < 는 없다
    expect((html.match(/<\/script>/g) ?? [])).toHaveLength(2);
    for (const b of html.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g) ?? []) {
      expect(b.slice(b.indexOf(">") + 1, -"</script>".length)).not.toContain("<");
    }
  });

  it("이름이 </script><script>alert(1)</script> 여도 블록 안에 <, >, & 가 날것으로 없고 JSON.parse 하면 원래 이름이 나온다", () => {
    const evil = "</script><script>alert(1)</script> & x" + String.fromCharCode(0x2028);
    const html = buildAptHtml(TEMPLATE, { ...APT, name: evil }, { details: D(APT) });
    const block = (html.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/) ?? [""])[0];
    const inner = block.slice(block.indexOf(">") + 1, -"</script>".length);
    expect(inner).not.toMatch(/[<>&\u2028\u2029]/);
    expect(inner).toContain("\\u003c/script\\u003e");
    expect((block.match(/<\/script/g) ?? [])).toHaveLength(1);
    expect(JSON.parse(inner).name).toBe(evil);
  });

  it("템플릿에 </head> 가 정확히 1개가 아니면 throw", () => {
    expect(() => buildAptHtml(TEMPLATE.replace("</head>", ""), APT, { details: D(APT) })).toThrow();
    expect(() => buildAptHtml(TEMPLATE + "</head>", APT, { details: D(APT) })).toThrow();
  });
});

// ── 얇은 단지 검색 제외 (세션668 PR-S1 · 결정 28·29·32) ─────────────────────
// 기대값 출처 = 운영 목록 사본(2026-10-26T18:13Z, 1,678행) 실측: [nearbyMedian, hospital, price] 빈칸 2개 이상 = 5곳.
// 그 5곳 모양(주변 시세·병원 비고 분양가만 있거나 셋 다 빔)을 본뜬 작은 픽스처 — 저장소 밖 파일은 쓰지 않는다.

/** @param {string} id @param {Record<string, any>} [o] */
const full = (id, o = {}) => ({ id, name: `단지${id}`, region: "경기", gu: "화성시", nearbyMedian: 1200, hospital: 3, price: 50000, ...o });
/** @param {string} id */
const thin = (id) => full(id, { nearbyMedian: null, hospital: null });
const NOINDEX = '<meta name="robots" content="noindex,follow" />';
/** @param {string} s @param {string} sub */
const countOf = (s, sub) => s.split(sub).length - 1;
/** @param {string} xml */
const locs = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

describe("isThinApt — 세 칸 중 빈칸 2개 이상", () => {
  it("빈칸 2개·3개 → true, 1개·0개 → false, 0 은 빈칸이 아니다", () => {
    expect(isThinApt({ nearbyMedian: null, hospital: null, price: 5 })).toBe(true);
    expect(isThinApt({ nearbyMedian: null, hospital: 0, price: null })).toBe(true);
    expect(isThinApt({ nearbyMedian: null, hospital: null, price: null })).toBe(true);
    expect(isThinApt({})).toBe(true); // 칸 자체가 없음(undefined) 도 빈칸
    expect(isThinApt({ nearbyMedian: null, hospital: 0, price: 5 })).toBe(false);
    expect(isThinApt({ nearbyMedian: 0, hospital: 0, price: 0 })).toBe(false);
    expect(isThinApt({ nearbyMedian: 1, hospital: 1, price: 1 })).toBe(false);
  });
});

describe("planThin — 안전선 15", () => {
  it("안전선 값은 15 (결정 32)", () => {
    expect(SEO_THIN_CAP).toBe(15);
  });
  it("얇은 5곳 → applied:true · 명단 그대로", () => {
    const list = [full("a1"), thin("t1"), thin("t2"), full("a2"), thin("t3"), thin("t4"), thin("t5")];
    expect(planThin(list)).toEqual({
      count: 5, ids: ["t1", "t2", "t3", "t4", "t5"], names: ["단지t1", "단지t2", "단지t3", "단지t4", "단지t5"], applied: true, cap: 15,
      newCount: 0, newDays: 30, // createdAt 칸 없음 = 옛 단지(세션698)
    });
  });
  it("경계: 15곳 → applied:true, 16곳 → applied:false(ids 는 기록용으로 그대로)", () => {
    const at15 = Array.from({ length: 15 }, (_, i) => thin(`t${i}`));
    expect(planThin(at15).applied).toBe(true);
    const at16 = Array.from({ length: 16 }, (_, i) => thin(`t${i}`));
    const p = planThin(at16);
    expect(p).toMatchObject({ count: 16, applied: false, cap: 15 });
    expect(p.ids).toHaveLength(16);
  });
  it("id·name 없는 행은 세지 않는다", () => {
    expect(planThin([{ ...thin("x"), name: "" }, { ...thin("y"), id: "" }, thin("z")]).ids).toEqual(["z"]);
  });
});

// ── 새 단지는 안전선 셈에서 뺀다 (👤 11/06 결정 · 세션698) ─────────────────────
// 기대값 출처 = 결정 원문(「새 단지는 상한 셈에서 뺌」 · 30일 추천) + 11/06 운영 실측(얇은 19곳 전부 created_at 10/29~11/05).
const NOW_1106 = new Date("2026-11-06T11:00:00Z");
/** @param {string} id @param {string | null} createdAt */
const thinAt = (id, createdAt) => ({ ...thin(id), createdAt });

describe("isNewApt — 들어온 지 30일 안", () => {
  it("기준 날수는 30 (👤 11/06)", () => {
    expect(SEO_NEW_DAYS).toBe(30);
  });
  it("11/05 생성 · now 11/06 → true", () => {
    expect(isNewApt({ createdAt: "2026-11-05T09:12:00.000Z" }, NOW_1106)).toBe(true);
  });
  it("10/01 생성 → false", () => {
    expect(isNewApt({ createdAt: "2026-10-01T00:00:00.000Z" }, NOW_1106)).toBe(false);
  });
  it("createdAt null·칸 없음 → false(옛 단지로 셈)", () => {
    expect(isNewApt({ createdAt: null }, NOW_1106)).toBe(false);
    expect(isNewApt({}, NOW_1106)).toBe(false);
  });
  it("깨진 문자열·빈 문자열 → false", () => {
    expect(isNewApt({ createdAt: "어제" }, NOW_1106)).toBe(false);
    expect(isNewApt({ createdAt: "" }, NOW_1106)).toBe(false);
  });
  it("경계: 29일 23시간 → true · 정확히 30일 → false · 31일 → false", () => {
    expect(isNewApt({ createdAt: "2026-10-07T12:00:00.000Z" }, NOW_1106)).toBe(true); // 29일 23시간 전
    expect(isNewApt({ createdAt: "2026-10-07T11:00:00.000Z" }, NOW_1106)).toBe(false); // 정확히 30일 전
    expect(isNewApt({ createdAt: "2026-10-06T11:00:00.000Z" }, NOW_1106)).toBe(false); // 31일 전
  });
  it("적대 🟡: 미래 createdAt(now+1일 — 시계 어긋남)은 true 로 고정(새 단지로 셈)", () => {
    expect(isNewApt({ createdAt: "2026-11-07T11:00:00.000Z" }, NOW_1106)).toBe(true);
  });
});

describe("planThin — 새 단지는 안전선 셈에서 빼고 명단에는 남긴다", () => {
  it("11/06 운영 꼴: 얇은 19곳 전부 새 단지 → count 19 · newCount 19 · applied true(명단 19 그대로)", () => {
    const list = [full("a1"), ...Array.from({ length: 19 }, (_, i) => thinAt(`n${i}`, "2026-11-05T03:00:00.000Z"))];
    const p = planThin(list, NOW_1106);
    expect(p).toMatchObject({ count: 19, newCount: 19, newDays: 30, applied: true, cap: 15 });
    expect(p.ids).toHaveLength(19);
  });
  it("옛 단지 16곳 → applied false", () => {
    const list = Array.from({ length: 16 }, (_, i) => thinAt(`o${i}`, "2026-01-01T00:00:00.000Z"));
    expect(planThin(list, NOW_1106)).toMatchObject({ count: 16, newCount: 0, applied: false });
  });
  it("옛 15 + 새 10 → applied true · 옛 16 + 새 5 → applied false", () => {
    const old15 = Array.from({ length: 15 }, (_, i) => thinAt(`o${i}`, "2026-01-01T00:00:00.000Z"));
    const new10 = Array.from({ length: 10 }, (_, i) => thinAt(`n${i}`, "2026-10-29T00:00:00.000Z"));
    expect(planThin([...old15, ...new10], NOW_1106)).toMatchObject({ count: 25, newCount: 10, applied: true });
    const old16 = Array.from({ length: 16 }, (_, i) => thinAt(`o${i}`, "2026-01-01T00:00:00.000Z"));
    expect(planThin([...old16, ...new10.slice(0, 5)], NOW_1106)).toMatchObject({ count: 21, newCount: 5, applied: false });
  });
  it("얇지 않은 새 단지는 newCount 에 안 든다 · createdAt null 은 옛 단지", () => {
    const list = [{ ...full("f1"), createdAt: "2026-11-05T00:00:00.000Z" }, thinAt("t1", null), thinAt("t2", "2026-11-01T00:00:00.000Z")];
    expect(planThin(list, NOW_1106)).toMatchObject({ count: 2, newCount: 1, applied: true });
  });
  it("buildAptPages 경로: 얇은 새 단지 19곳도 applied 면 noindex 를 받고 sitemap 에서 빠진다", () => {
    const list = [full("a1"), ...Array.from({ length: 19 }, (_, i) => thinAt(`n${i}`, new Date(Date.now() - 86_400_000).toISOString()))];
    const r = buildAptPages(TEMPLATE, list, D(...list));
    expect(r.thin).toMatchObject({ count: 19, newCount: 19, applied: true });
    expect(r.sitemapIds).toEqual(["a1"]);
    expect(r.pages.filter((p) => countOf(p.html, 'name="robots"') === 1)).toHaveLength(19);
  });
});

describe("buildAptHtml — noindex 메타", () => {
  it("noindex 이면 </head> 앞에 정확히 1개, JSON-LD 뒤", () => {
    const html = buildAptHtml(TEMPLATE, APT, { noindex: true, details: D(APT) });
    expect(countOf(html, NOINDEX)).toBe(1);
    expect(countOf(html, 'name="robots"')).toBe(1);
    const head = html.split("</head>")[0];
    expect(head.includes(NOINDEX)).toBe(true);
    expect(head.indexOf("application/ld+json")).toBeLessThan(head.indexOf(NOINDEX));
  });
  it("noindex 아니면(기본값 포함) robots 메타 0개", () => {
    expect(countOf(buildAptHtml(TEMPLATE, APT, { details: D(APT) }), 'name="robots"')).toBe(0);
    expect(countOf(buildAptHtml(TEMPLATE, APT, { noindex: false, details: D(APT) }), 'name="robots"')).toBe(0);
  });
  it("템플릿에 이미 robots 메타가 있으면 throw(빌드 빨강) — 따옴표·대소문자 무관", () => {
    const withRobots = TEMPLATE.replace("</head>", '<meta name="robots" content="index,follow" />\n</head>');
    expect(() => buildAptHtml(withRobots, APT, { details: D(APT) })).toThrow(/robots/);
    expect(() => buildAptHtml(withRobots, APT, { noindex: true, details: D(APT) })).toThrow(/robots/);
    expect(() => buildAptHtml(TEMPLATE.replace("</head>", "<META content=x NAME=ROBOTS>\n</head>"), APT, { details: D(APT) })).toThrow(/robots/);
  });
  it("실제 index.html 에는 robots 메타가 없다(있으면 빌드가 멈춘다)", () => {
    const real = readFileSync(new URL("../index.html", import.meta.url), "utf-8");
    expect(/<meta\b[^>]*\bname\s*=\s*["']?robots\b/i.test(real)).toBe(false);
  });
});

describe("buildAptPages — 얇은 장은 noindex + sitemap 제외, 장은 계속 만든다", () => {
  const list = [full("a1"), thin("t1"), full("a2"), thin("t2"), thin("t3"), full("a3"), thin("t4"), thin("t5")];
  const r = buildAptPages(TEMPLATE, list, D(...list));
  it("단지 장은 8개 전부 만든다(링크로 닿게)", () => {
    expect(r.pages.map((p) => p.id)).toEqual(["a1", "t1", "a2", "t2", "t3", "a3", "t4", "t5"]);
  });
  it("얇은 장 5개만 noindex 1개, 보통 장은 0개", () => {
    for (const p of r.pages) {
      expect(countOf(p.html, 'name="robots"')).toBe(p.id.startsWith("t") ? 1 : 0);
    }
  });
  it("sitemap 에는 보통 장만 — noindex 장 id 는 없다 · lastmod 없음", () => {
    expect(r.sitemapIds).toEqual(["a1", "a2", "a3"]);
    const maps = buildSitemaps(r.sitemapIds);
    const urls = maps.flatMap((m) => locs(m.xml));
    expect(urls).toHaveLength(5); // 홈 + /upcoming + 3
    for (const t of ["t1", "t2", "t3", "t4", "t5"]) expect(urls.some((u) => u.endsWith(`/apt/${t}`))).toBe(false);
    for (const m of maps) expect(m.xml.includes("lastmod")).toBe(false);
  });
  it("seo-thin 기록 모양 = {count, ids, names, applied, cap, newCount, newDays, bodyErrors, bodyErrorIds} (+ builtAt 은 seoThinRecord 가 · 세션697·698)", () => {
    expect(JSON.parse(JSON.stringify(r.thin))).toEqual({
      count: 5, ids: ["t1", "t2", "t3", "t4", "t5"], names: ["단지t1", "단지t2", "단지t3", "단지t4", "단지t5"], applied: true, cap: 15,
      newCount: 0, newDays: 30, bodyErrors: 0, bodyErrorIds: [],
    });
    expect(Object.keys(r.thin)).toEqual(["count", "ids", "names", "applied", "cap", "newCount", "newDays", "bodyErrors", "bodyErrorIds"]);
    expect(r.errors).toEqual([]);
    const rec = seoThinRecord(r.thin, new Date("2026-11-05T18:05:00.000Z"));
    expect(rec.builtAt).toBe("2026-11-05T18:05:00.000Z");
    expect(Object.keys(rec)).toEqual(["count", "ids", "names", "applied", "cap", "newCount", "newDays", "bodyErrors", "bodyErrorIds", "builtAt"]);
  });
  it("names 는 ids 와 같은 순서·같은 길이(안전선 초과 날도)", () => {
    const many = Array.from({ length: 16 }, (_, i) => thin(`t${i}`));
    const p = planThin(many);
    expect(p.names).toHaveLength(p.ids.length);
    expect(p.names[3]).toBe("단지t3");
  });
  it("main() 연결부 — 사이트맵은 buildAptPages 가 준 sitemapIds 로, 기록 파일은 applied 와 무관하게 늘 쓴다(세션668 보완 F3)", () => {
    const src = readFileSync(new URL("./postbuild-prerender.mjs", import.meta.url), "utf-8");
    const start = src.indexOf("export function main(dist = DIST) {");
    const end = src.indexOf("// CLI 로 직접 실행");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    expect(body).toMatch(/const \{ pages, sitemapIds, thin, errors \} = buildAptPages\(template, list, details\);/);
    // 본문 실패 단지마다 로그 한 줄(id·오류 첫 줄 · 세션697 C3)
    expect(body).toMatch(/for \(const e of errors\) \{\r?\n\s+console\.error\(`\[postbuild-prerender\] 단지 장 본문 실패 → 얇은 본문으로: \$\{e\.id\} — \$\{e\.message\}`\);/);
    // 사이트맵 쓰기는 얇은 장을 뺀 목록만 — 전 장(pages·list)을 넘기면 빨강
    expect(body).toMatch(/const sitemaps = buildSitemaps\(sitemapIds, region\.sitemapEntries\);/);
    expect((body.match(/buildSitemaps\(/g) ?? []).length).toBe(1);
    // 묶음 세 파일을 dist 맨 위에 쓰고, 색인(sitemap.xml)은 그 뒤 묶음 이름으로(2u 세션 550)
    expect(body).toMatch(/for \(const s of sitemaps\) writeFileSync\(join\(dist, s\.file\), s\.xml, "utf-8"\);/);
    expect(body).toMatch(/writeFileSync\(DIST_SITEMAP, buildSitemapIndex\(sitemaps\.map\(\(s\) => s\.file\)\), "utf-8"\);/);
    expect(body.indexOf("for (const s of sitemaps)")).toBeLessThan(body.indexOf("writeFileSync(DIST_SITEMAP"));
    // /upcoming 은 목록 자료(list)와 KST 오늘로 굽는다 — 틀만 넘기면 빈 목록 안내만 나간다(2u 세션 550)
    expect(body).toMatch(/const today = kstToday\(\);/);
    expect(body).toMatch(/writeFileSync\(join\(upcomingDir, "index\.html"\), buildUpcomingHtml\(template, list, today\), "utf-8"\);/);
    // 기록 파일 쓰기는 main 맨 바깥 줄(들여쓰기 2칸)에 — 조건 한 줄(`if (…) writeFileSync`)이면 빨강
    expect(body).toMatch(/\r?\n  writeFileSync\(DIST_SEO_THIN, JSON\.stringify\(seoThinRecord\(thin\)\), "utf-8"\);\r?\n/);
    // 조건 블록 안으로 들어가면 그 앞까지 중괄호가 안 맞는다 — buildAptPages 부터 기록 쓰기까지 { 와 } 개수가 같아야 한다
    const between = body.slice(body.indexOf("buildAptPages(template, list, details)"), body.indexOf("writeFileSync(DIST_SEO_THIN"));
    expect((between.match(/\{/g) ?? []).length).toBe((between.match(/\}/g) ?? []).length);
  });
  it("얇은 수가 16이면(안전선 초과) robots 메타 0개 · sitemap 전부", () => {
    const many = [full("a1"), ...Array.from({ length: 16 }, (_, i) => thin(`t${i}`))];
    const big = buildAptPages(TEMPLATE, many, D(...many));
    expect(big.thin.applied).toBe(false);
    expect(big.pages.every((p) => countOf(p.html, 'name="robots"') === 0)).toBe(true);
    expect(big.sitemapIds).toHaveLength(17);
  });
});
