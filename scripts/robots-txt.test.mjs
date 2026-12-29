/**
 * public/robots.txt 가드 — 막기로 한 로봇(2026-12-22 사장님 결정)만 막히고,
 * 검색·AI 검색 로봇은 계속 들어오는지 확인한다.
 * 묶음 해석은 RFC 9309: 이어진 User-agent 줄은 한 묶음 · 주석·빈 줄은 묶음을 끊지 않음 · 자기 묶음이 없으면 `*`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const TEXT = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8");

/**
 * 회사 안내문에 학습용·광고 조사용이라 적혀 있고 검색에 이점이 없는 로봇은 여쭙지 않고 더한 뒤 알린다(2026-12-29 사장님 결정).
 * 줄이는 것과 그 밖의 로봇은 사장님 결정.
 */
const BLOCKED = [
  "GPTBot",
  "ClaudeBot",
  "meta-externalagent",
  "CCBot",
  "Bytespider",
  "AhrefsBot",
  "SemrushBot",
  "SERankingBacklinksBot",
  "MJ12bot",
  "serpstatbot",
  "Reflectionbot",
  "ElevenlabsCrawler",
];
const WELCOME = [
  "Googlebot",
  "Yeti",
  "Bingbot",
  "Daum",
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "ExaSearchBot",
  "meta-webindexer",
  "ElevenlabsBot",
];

/**
 * @param {string} text
 * @returns {{ groups: Map<string, string[]>, unknown: string[] }} 로봇 이름(소문자) → 규칙("allow /")
 */
function parseRobots(text) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  /** @type {string[]} */
  const unknown = [];
  /** @type {string[]} */
  let agents = [];
  let inRules = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const m = /^(user-agent|allow|disallow|sitemap)\s*:\s*(.*)$/i.exec(line);
    if (!m) {
      unknown.push(raw);
      continue;
    }
    const key = m[1].toLowerCase();
    if (key === "sitemap") continue;
    if (key === "user-agent") {
      if (inRules) agents = [];
      inRules = false;
      agents.push(m[2].toLowerCase());
      if (!groups.has(m[2].toLowerCase())) groups.set(m[2].toLowerCase(), []);
      continue;
    }
    inRules = true;
    for (const a of agents) groups.get(a)?.push(`${key} ${m[2]}`);
  }
  return { groups, unknown };
}

/**
 * @param {{ groups: Map<string, string[]> }} parsed
 * @param {string} bot
 */
const rulesFor = ({ groups }, bot) => groups.get(bot.toLowerCase()) ?? groups.get("*");

describe("robots.txt", () => {
  const parsed = parseRobots(TEXT);

  it("모르는 줄(오타)이 없고 보이지 않는 첫 글자(BOM)도 없다", () => {
    expect(TEXT.charCodeAt(0)).not.toBe(0xfeff);
    expect(parsed.unknown).toEqual([]);
  });

  it.each(BLOCKED)("%s 는 사이트 전체가 막힌다", (bot) => {
    expect(rulesFor(parsed, bot)).toEqual(["disallow /"]);
  });

  it.each(WELCOME)("%s 는 들어올 수 있다", (bot) => {
    expect(rulesFor(parsed, bot)).toEqual(["allow /"]);
  });

  it("막힌 로봇은 정한 것뿐이다", () => {
    const blocked = [...parsed.groups].filter(([, r]) => r.some((x) => /^disallow ./.test(x))).map(([a]) => a);
    expect(blocked.sort()).toEqual(BLOCKED.map((b) => b.toLowerCase()).sort());
  });

  it("사이트맵 주소가 대표 주소다(www 아님)", () => {
    expect(TEXT).toMatch(/^Sitemap: https:\/\/xn--hg3bi2ac4o1ig57cnoa\.com\/sitemap\.xml$/m);
  });
});
