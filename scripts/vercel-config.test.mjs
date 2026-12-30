// @vitest-environment node
/** vercel.json — www → 대표 주소 넘기기(제외 경로)와 보안 헤더 갈래 (그집얼마 세션584) */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("vercel.json", "utf8"));
const WWW = "www.xn--hg3bi2ac4o1ig57cnoa.com";
const APEX = "https://xn--hg3bi2ac4o1ig57cnoa.com";

/**
 * source 를 정규식으로 — Vercel 변환기(@vercel/routing-utils)가 만드는 꼴과 같다(이름 붙은 칸은 `:path( … )` 하나뿐)
 * @param {string} source
 * @param {string} path
 */
const matches = (source, path) =>
  new RegExp(`^${source.replace(":path(", "(").replace(/^(\/[a-z-]+)\.html$/, "$1\\.html")}$`).exec(path);

/** @param {string} path @returns {Record<string, string>} */
const headersFor = (path) => {
  /** @type {Record<string, string>} */
  const out = {};
  for (const rule of config.headers) {
    if (matches(rule.source, path)) for (const { key, value } of rule.headers) out[key] = value;
  }
  return out;
};

const [redirect] = config.redirects;
/** @param {string} path */
const redirectOf = (path) => {
  const m = matches(redirect.source, path);
  return m && redirect.destination.replace(":path*", m[1]);
};

describe("vercel.json — www 넘기기", () => {
  it("www 로 온 것만 영구(308)로 넘긴다", () => {
    expect(config.redirects).toHaveLength(1);
    expect(redirect.has).toEqual([{ type: "host", value: WWW }]);
    expect(redirect.permanent).toBe(true);
  });

  it.each(["/", "/apt/ah-1", "/region/%EB%8C%80%EC%A0%84/%EC%A4%91%EA%B5%AC", "/oauth/kakao/callback", "/sitemap.xml", "/database", "/geometry", "/move-storage.htmlx"])(
    "%s 는 같은 경로로 넘긴다",
    (path) => expect(redirectOf(path)).toBe(`${APEX}${path}`),
  );

  it.each(["/api/upcoming", "/api/auth/verify", "/data/meta.json", "/data/detail/1.json", "/geo/sido.geojson", "/move-storage.html", "/move-storage.js"])(
    "%s 는 www 가 그대로 답한다",
    (path) => expect(redirectOf(path)).toBeNull(),
  );
});

describe("index.html — 검색 정식 주소", () => {
  it("canonical 과 og:url 이 대표 주소다", () => {
    const html = readFileSync("index.html", "utf8");
    expect(html).toMatch(new RegExp(`<link rel="canonical" href="${APEX}/?"`));
    expect(html).toMatch(new RegExp(`<meta property="og:url" content="${APEX}/?"`));
    expect(html).not.toContain(WWW);
  });
});

describe("vercel.json — 보안 헤더", () => {
  it("/move-storage.html 만 틀에 들어갈 수 있고, 부르는 쪽은 대표 주소뿐이다", () => {
    const h = headersFor("/move-storage.html");
    expect(h).not.toHaveProperty("X-Frame-Options");
    expect(h["Content-Security-Policy"]).toBe(`default-src 'none'; script-src 'self'; frame-ancestors ${APEX}`);
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
  });

  it.each(["/", "/index.html", "/apt/ah-1", "/api/upcoming", "/stop/1-a", "/move-storage.js", "/move-storage.html/", "/move-storage.htmlx"])(
    "%s 는 지금처럼 틀에 못 들어간다",
    (path) => {
      const h = headersFor(path);
      expect(h["X-Frame-Options"]).toBe("DENY");
      expect(h["Content-Security-Policy"]).toContain(`; frame-src 'self' https://vercel.live https://${WWW}`);
      expect(h["Content-Security-Policy"]).toContain("script-src 'self' https://t1.kakaocdn.net");
      expect(h["Strict-Transport-Security"]).toBe("max-age=31536000; includeSubDomains");
    },
  );
});
