// /upcoming 정적 단지 목록(scripts/postbuild-prerender.mjs) ↔ 화면 같음 시험 (그집얼마 세션 550 · 클로킹 막이).
//
// 막는 것:
//  - 정적 목록이 화면 목록과 다른 단지·다른 순서를 싣는다 — 실제 /api/upcoming 처리기(가짜 DB)가 내는 단계별 목록을
//    화면처럼 이어 붙인 것(UpcomingPage 첫 진입 = 탭 「전체」·지역 「전국」)과 upcomingItems 를 id 순서까지 toEqual.
//  - 정적 묶음 제목·묶음 안 순서가 화면과 다르다 — UpcomingCardList 를 jsdom 으로 그린 묶음 머리 글자·카드 이름 순서와 toEqual.
//  - 정적 줄에 화면에 없는 글자가 실린다 — 줄의 조각(칩·단계·이름·시도 구·모집일)이 모두 그 카드 글자 안에 있어야 한다.
//  - 사본 규칙(recruitDateIsPast)이 원본(api/upcoming.ts)과 갈라진다 — 경계값에서 같은 답.
// 기대 글자의 출처 = 처리기 응답·화면 부품이 그린 DOM — 손으로 적은 기대값이 아니다.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { UpcomingCardList } from "@/components/UpcomingCardList";
import handler, { recruitDateIsPast as apiRecruitDateIsPast } from "../../api/upcoming";
import {
  upcomingItems,
  groupUpcomingStatic,
  upcomingLineParts,
  recruitDateIsPast,
  buildUpcomingListHtml,
  kstToday,
} from "../../scripts/postbuild-prerender.mjs";

// 가짜 DB — apartments_flat 은 presaleStage IN 거르기 + id 오름차순(처리기의 커서 페이징이 한 쪽에 끝나게 1,000행 미만),
// presale_schedule_official 은 빈 결과(빌드 자료에 없는 (A) 규칙 — 정적 파일 주석 어긋남 ②).
const db = vi.hoisted(() => ({ rows: /** @type {Array<Record<string, any>>} */ ([]) }));
vi.mock("../../api/_lib/supabase.js", () => ({
  getSupabase: () => ({
    from: (/** @type {string} */ table) => ({
      select: () => ({
        in: (/** @type {string} */ col, /** @type {unknown[]} */ vals) => {
          const data =
            table === "apartments_flat"
              ? db.rows
                  .filter((r) => vals.includes(r[col]))
                  .sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0))
              : [];
          const p = Promise.resolve({ data, error: null });
          /** @type {any} */
          const c = {
            order: () => c,
            limit: () => c,
            gt: () => c,
            then: (/** @type {any} */ ok, /** @type {any} */ no) => p.then(ok, no),
          };
          return c;
        },
      }),
    }),
  }),
}));
vi.mock("../../api/_lib/cors.js", () => ({ handleCors: vi.fn().mockReturnValue(false) }));
vi.mock("../../api/_lib/rateLimit.js", () => ({ checkRateLimit: vi.fn().mockResolvedValue({ limited: false }) }));

// 오늘 = 2026-12-10(KST 정오 · UTC 같은 날) — 시험 PC 가 KST 든 UTC(CI) 든 화면 groupUpcoming 의 날짜가 같게.
const NOW = new Date("2026-12-10T03:00:00Z");
const TODAY = "2026-12-10";

/** @param {string} id @param {string} stage @param {string | null} rd @param {Record<string, any>} [o] */
const U = (id, stage, rd, o = {}) => ({
  id,
  name: `단지${id}`,
  region: "서울",
  gu: "구로구",
  presaleStage: stage,
  presaleRecruitDate: rd,
  presaleSchedule: null,
  presaleMinPrice: 52000,
  presaleHousingType: "민영",
  ...o,
});

// 일부러 id·단계를 섞어 넣는다(정렬·단계 순서가 결과를 가르게) · 경계값: 오늘·7일·8일·지난 날·지난 달·이번 달·다른 해·미정·빈칸·구 없음·특수문자.
const ROWS = [
  U("ah-9", "분양중", "2026-12-17"),
  U("ap-30", "분양계획", "2026-12-09"),
  U("ap-21", "분양계획", "2026-12-10"),
  U("ah-10", "분양중", "2025-08-03"),
  U("ap-12", "분양계획", "2026-11"),
  U("ap-13", "분양계획", "2026-12"),
  U("ap-14", "분양계획", "2027-02", { name: "가&나 <단지>" }),
  U("ap-15", "분양계획", "미정"),
  U("ap-16", "분양계획", null),
  U("ah-1", "청약중", "2026.12.12"),
  U("ah-11", "분양중", "2026 하반기"),
  U("ah-12", "분양중", "2026-12-18", { gu: "" }),
  U("ah-2", "분양중", "2026-12-15", { region: "부산", gu: "해운대구" }),
  U("ah-3", "분양완료", "2027-01-01"),
];

// 지난 모집(그집얼마 세션 551 「모집 시작한 분양 중」) — 지난 달 일자·월만, 이번 달 어제, 같은 날 둘, 오래된 해 · 이번 달 월만은 예정에 남는다.
const PAST_ROWS = [
  U("ah-1", "분양중", "2017-12-20"),
  U("ah-2", "분양중", "2026-11"),
  U("ah-3", "분양중", "2026-11-03"),
  U("ah-4", "분양중", "2026.12.09"),
  U("ah-5", "분양중", "2026-11-28"),
  U("ah-6", "분양중", "2026-11-28"),
  U("ah-7", "분양중", "2026-12"),
  U("ah-8", "분양중", "2026-12-10"),
  U("ah-9", "청약중", "2026-12-01"),
  U("ah-91", "분양중", "2021-11"),
  U("ap-1", "분양계획", "2027-01"),
  U("ap-2", "분양계획", "미정"),
];

/** 처리기 응답 → 화면 첫 진입 목록(UpcomingPage filteredItems: plan + apply + sale, 지역 「전국」) */
async function screenItems(rows = ROWS) {
  db.rows = rows;
  /** @type {any} */
  let body = null;
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn((b) => ((body = b), res)),
    setHeader: vi.fn(),
    end: vi.fn(),
  };
  await handler({ method: "GET", headers: {} }, res);
  expect(body?.ok).toBe(true);
  return [...body.stages.plan, ...body.stages.apply, ...body.stages.sale];
}

/** @param {string} s */
const unesc = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => vi.useRealTimers());
afterEach(() => cleanup());

describe("/upcoming 정적 목록 = 화면 목록 (그집얼마 세션 550)", () => {
  it("고른 단지·순서 = /api/upcoming 처리기 응답을 화면처럼 이어 붙인 것", async () => {
    expect(kstToday()).toBe(TODAY);
    const screen = await screenItems();
    const mine = upcomingItems(ROWS, TODAY);
    expect(mine.map((a) => a.id)).toEqual(screen.map((/** @type {any} */ a) => a.id));
    expect(mine.length).toBeGreaterThan(8);
  });

  it("묶음 제목·묶음 안 카드 순서·줄 글자 = UpcomingCardList 가 그린 화면", async () => {
    const screen = await screenItems();
    const { container } = render(
      <UpcomingCardList items={screen} onSubscribe={() => {}} onOpenDetail={() => {}} isMobile={false} />
    );
    const domGroups = [.../** @type {HTMLElement} */ (container.firstElementChild).children].map((g) => ({
      head: (g.children[0].textContent ?? "").trim(),
      cards: [...g.children[1].children].map((c) => ({
        name: (c.getAttribute("aria-label") ?? "").replace(/ 분양 정보 보기$/, ""),
        text: c.textContent ?? "",
      })),
    }));

    const mine = upcomingItems(ROWS, TODAY);
    const groups = groupUpcomingStatic(mine, TODAY);
    expect(groups.map((g) => `${g.label} ${g.items.length}`)).toEqual(domGroups.map((g) => g.head));
    expect(groups.map((g) => g.items.map((a) => a.name))).toEqual(domGroups.map((g) => g.cards.map((c) => c.name)));
    expect(groups.length).toBeGreaterThanOrEqual(4); // 임박·이번 달·다른 해·지난 달·미정이 다 나오는 픽스처

    // 줄 조각이 모두 그 카드 글자 안에 있다(화면에 없는 글자 0)
    const cards = domGroups.flatMap((g) => g.cards);
    groups
      .flatMap((g) => g.items.map((a) => ({ a, started: g.started === true })))
      .forEach(({ a, started }, i) => {
        const p = upcomingLineParts(a, started, TODAY);
        for (const piece of [p.chip, p.stage, p.name, p.place, p.recruit].filter(Boolean)) {
          expect(cards[i].text).toContain(/** @type {string} */ (piece));
        }
      });
  });

  it("지난 모집이 많은 목록도 화면 = 정적 — 「모집 시작한 분양 중」 한 묶음 · 지난 달 「예정」 묶음 0", async () => {
    const screen = await screenItems(PAST_ROWS);
    const { container } = render(
      <UpcomingCardList items={screen} onSubscribe={() => {}} onOpenDetail={() => {}} isMobile={false} />
    );
    const dom = [.../** @type {HTMLElement} */ (container.firstElementChild).children].map((g) => [
      (g.children[0].textContent ?? "").trim(),
      [...g.children[1].children].map((c) => (c.getAttribute("aria-label") ?? "").replace(/ 분양 정보 보기$/, "")),
    ]);
    const mine = groupUpcomingStatic(upcomingItems(PAST_ROWS, TODAY), TODAY).map((g) => [
      `${g.label} ${g.items.length}`,
      g.items.map((a) => a.name),
    ]);
    expect(mine).toEqual(dom);
    // 화면·정적이 같이 틀리는 경우까지 막는 손 기대값(2026-12-10 기준)
    expect(dom).toEqual([
      ["🔥 청약 임박 1", ["단지ah-8"]],
      ["📆 12월 예정 1", ["단지ah-7"]],
      ["📆 2027년 1월 예정 1", ["단지ap-1"]],
      [
        "🏠 모집 시작한 분양 중 8",
        ["단지ah-4", "단지ah-9", "단지ah-5", "단지ah-6", "단지ah-3", "단지ah-2", "단지ah-91", "단지ah-1"],
      ],
      ["📋 일정 미정 1", ["단지ap-2"]],
    ]);
  });

  it("월 칩도 화면 = 정적 — 지난 달 「N월 모집 시작」(다른 해는 「YYYY년」) · 이번 달·미래 「N월 예정」 그대로", async () => {
    const screen = await screenItems(PAST_ROWS);
    const { container } = render(
      <UpcomingCardList items={screen} onSubscribe={() => {}} onOpenDetail={() => {}} isMobile={false} />
    );
    /** @param {string} name */
    const cardOf = (name) => container.querySelector(`[aria-label="${name} 분양 정보 보기"]`);
    const domChip = Object.fromEntries(
      screen.map((/** @type {any} */ a) => [
        a.id,
        cardOf(a.name)?.querySelector('[aria-label^="분양 일정 "]')?.textContent ?? null,
      ])
    );
    const html = buildUpcomingListHtml(upcomingItems(PAST_ROWS, TODAY), TODAY);
    const lineChip = Object.fromEntries(
      [...html.matchAll(/<li>(.*?)<a href="\/apt\/([^"]+)">/g)].map((m) => {
        const before = m[1].split(" · ").filter(Boolean); // [칩?, 단계]
        return [m[2], before.length === 2 ? before[0] : null];
      })
    );
    expect(lineChip).toEqual(domChip);
    expect(Object.fromEntries(Object.entries(domChip).filter(([, v]) => v))).toEqual({
      "ah-2": "11월 모집 시작",
      "ah-91": "2021년 11월 모집 시작",
      "ah-7": "12월 예정",
      "ap-1": "1월 예정",
    });
    // 지난 모집 묶음의 카드 글자에 「예정」이 없다
    const started = [.../** @type {HTMLElement} */ (container.firstElementChild).children].find((g) =>
      g.children[0].textContent?.includes("모집 시작한")
    );
    expect(started?.textContent).not.toContain("예정");
  });

  it("정적 HTML 줄 = 위 조각만(「 · 」로 이음) · 묶음 머리 = 화면 머리 글자 · 「전체 N」 = 화면 탭 글자 꼴", async () => {
    const screen = await screenItems();
    const { container } = render(
      <UpcomingCardList items={screen} onSubscribe={() => {}} onOpenDetail={() => {}} isMobile={false} />
    );
    const domGroups = [.../** @type {HTMLElement} */ (container.firstElementChild).children];
    const cards = domGroups.flatMap((g) => [...g.children[1].children].map((c) => c.textContent ?? ""));
    const html = buildUpcomingListHtml(upcomingItems(ROWS, TODAY), TODAY);
    expect(html.startsWith(`<h2>전체 ${screen.length}</h2>`)).toBe(true);
    const heads = [...html.matchAll(/<h3>([^<]*)<\/h3>/g)].map((m) => unesc(m[1]));
    const domHeads = domGroups.map((g) => (g.children[0].textContent ?? "").trim());
    expect(heads).toEqual(domHeads);
    const lines = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => unesc(m[1].replace(/<[^>]+>/g, "")));
    expect(lines).toHaveLength(cards.length);
    lines.forEach((line, i) => {
      for (const piece of line.split(" · ")) expect(cards[i]).toContain(piece);
    });
    const hrefs = [...html.matchAll(/<a href="\/apt\/([^"]+)">/g)].map((m) => decodeURIComponent(m[1]));
    const order = groupUpcomingStatic(upcomingItems(ROWS, TODAY), TODAY).flatMap((g) => g.items.map((a) => a.id));
    expect(hrefs).toEqual(order);
  });

  it("recruitDateIsPast 사본 = api/upcoming.ts 원본(경계값)", () => {
    const cases = [
      null,
      "",
      3,
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026.12.09",
      " 2026-12-09 ",
      "2026-11",
      "2026-12",
      "2027-01",
      "2026.11",
      "미정",
      "2026 하반기",
    ];
    for (const c of cases) expect(recruitDateIsPast(c, TODAY)).toBe(apiRecruitDateIsPast(c, TODAY));
  });
});
