// @ts-check
import { describe, it, expect, vi } from "vitest";
import { splitRuns, buildBriefing, extractWarnRuns, extractInfraMissingRuns } from "./monitor-briefing.mjs";

const IDEM = new Set(["childcare-detail", "purge-consults"]);

describe("splitRuns — 24h runs 를 정상수집/갱신없음/총합 으로 가름", () => {
  it("ok>0 은 active, 멱등 ok=0 은 idle, 멱등 밖 ok=0 은 무시", () => {
    const runs = [
      { collector: "sync-naver", status: "success", ok_count: 6322 },
      { collector: "childcare-detail", status: "success", ok_count: 0 }, // 멱등 → idle
      { collector: "purge-consults", status: "success", ok_count: 0 }, // 삭제형 → idle
      { collector: "mystery-zero", status: "success", ok_count: 0 }, // 멱등 밖 → 무시
    ];
    const { active, idle, totalOk } = splitRuns(runs, IDEM);
    expect(active).toEqual([{ collector: "sync-naver", ok: 6322 }]);
    expect(idle).toEqual(["childcare-detail", "purge-consults"]);
    expect(totalOk).toBe(6322);
  });

  it("실패(status≠success)는 수집건수에서 제외 (① 가 별도 처리)", () => {
    const runs = [
      { collector: "a", status: "success", ok_count: 10 },
      { collector: "b", status: "failure", ok_count: 999 },
    ];
    const { active, totalOk } = splitRuns(runs, IDEM);
    expect(active).toEqual([{ collector: "a", ok: 10 }]);
    expect(totalOk).toBe(10);
  });

  it("active 는 수집 많은 순 정렬", () => {
    const runs = [
      { collector: "small", status: "success", ok_count: 5 },
      { collector: "big", status: "success", ok_count: 500 },
      { collector: "mid", status: "success", ok_count: 50 },
    ];
    const { active } = splitRuns(runs, IDEM);
    expect(active.map((a) => a.collector)).toEqual(["big", "mid", "small"]);
  });

  it("null/undefined 안전 (collector·ok_count 없음)", () => {
    const runs = [{ status: "success" }, { collector: null, status: "success", ok_count: null }];
    const { active, idle, totalOk } = splitRuns(runs, IDEM);
    expect(active).toEqual([]);
    expect(idle).toEqual([]);
    expect(totalOk).toBe(0);
  });

  // 세션598: 멱등 집합 밖이어도 "전부 봤는데 안 바뀜(skip>0)" 인 성공 실행은 갱신 없음(정상)으로 보인다.
  //   이름은 collector_runs.collector 실제 값(PHASE 상수 "school-walk" — calc-school-walk.mjs:65).
  it("멱등 밖 · success · ok 0 · skip>0 → idle (school-walk 가 브리핑에 보인다)", () => {
    const runs = [{ collector: "school-walk", status: "success", ok_count: 0, skip_count: 1900 }];
    const { active, idle, totalOk } = splitRuns(runs, IDEM);
    expect(active).toEqual([]);
    expect(idle).toEqual(["school-walk"]);
    expect(totalOk).toBe(0);
    expect(buildBriefing({ runs24h: runs, idempotentCollectors: IDEM })).toContain("갱신 없음(정상): school-walk");
  });

  it("멱등 밖 · success · ok 0 · skip 0(또는 null) → 지금처럼 표시 안 함", () => {
    const runs = [
      { collector: "zero-a", status: "success", ok_count: 0, skip_count: 0 },
      { collector: "zero-b", status: "success", ok_count: 0, skip_count: null },
    ];
    expect(splitRuns(runs, IDEM).idle).toEqual([]);
  });

  // 검사관 M2(세션598): skip 조건이 ok>0 분기보다 앞서면 정상 수집 실행을 idle 로 빼앗는다.
  it("ok>0 · skip>0 → active 그대로 (totalOk 에 더함, idle 아님)", () => {
    const runs = [{ collector: "infra", status: "success", ok_count: 10, skip_count: 5 }];
    const { active, idle, totalOk } = splitRuns(runs, IDEM);
    expect(active).toEqual([{ collector: "infra", ok: 10 }]);
    expect(idle).toEqual([]);
    expect(totalOk).toBe(10);
  });

  it("status failure · ok 0 · skip>0 → idle 아님 (실패는 ① 소관)", () => {
    const runs = [{ collector: "school-walk", status: "failure", ok_count: 0, skip_count: 1900 }];
    expect(splitRuns(runs, IDEM).idle).toEqual([]);
  });

  // 세션643: 같은 이름은 한 줄로 합친다 (세션641 아침 브리핑 실측 — sync-naver 두 줄 · excl-ratio 양쪽에 같이 뜸)
  it("같은 수집기 ok 120 + ok 30 → active 한 줄 150 (totalOk 는 전체 합 그대로)", () => {
    const runs = [
      { collector: "sync-naver", status: "success", ok_count: 120 },
      { collector: "other", status: "success", ok_count: 40 },
      { collector: "sync-naver", status: "success", ok_count: 30 },
    ];
    const { active, idle, totalOk } = splitRuns(runs, IDEM);
    expect(active).toEqual([
      { collector: "sync-naver", ok: 150 },
      { collector: "other", ok: 40 },
    ]);
    expect(idle).toEqual([]);
    expect(totalOk).toBe(190);
  });

  it("ok 5 + (ok 0 · skip 9) → active 에만 excl-ratio 5, idle 에는 안 뜬다", () => {
    const runs = [
      { collector: "excl-ratio", status: "success", ok_count: 5, skip_count: 0 },
      { collector: "excl-ratio", status: "success", ok_count: 0, skip_count: 9 },
    ];
    const { active, idle, totalOk } = splitRuns(runs, IDEM);
    expect(active).toEqual([{ collector: "excl-ratio", ok: 5 }]);
    expect(idle).toEqual([]);
    expect(totalOk).toBe(5);
    // 순서가 거꾸로여도 같다 (ok 0 실행이 먼저)
    expect(splitRuns([runs[1], runs[0]], IDEM).idle).toEqual([]);
  });

  it("멱등 수집기가 두 번 ok 0 → idle 에 이름 한 번", () => {
    const runs = [
      { collector: "childcare-detail", status: "success", ok_count: 0 },
      { collector: "childcare-detail", status: "success", ok_count: 0 },
    ];
    const { active, idle, totalOk } = splitRuns(runs, IDEM);
    expect(active).toEqual([]);
    expect(idle).toEqual(["childcare-detail"]);
    expect(totalOk).toBe(0);
  });
});

describe("buildBriefing — 매일 아침 현황 브리핑 (정상이어도 발송)", () => {
  const baseRuns = [
    { collector: "sync-naver", status: "success", ok_count: 6322 },
    { collector: "infra", status: "success", ok_count: 2154 },
    { collector: "childcare-detail", status: "success", ok_count: 0 },
  ];

  it("정상일 — 이상 0건, 수집건수·갱신없음·채움률 모두 표시", () => {
    const msg = buildBriefing({
      runs24h: baseRuns,
      idempotentCollectors: IDEM,
      fillRate: 89.6,
      prevSnapshot: null,
      issueCount: 0,
    });
    expect(msg).toMatch(/수집기 현황 브리핑/);
    expect(msg).toMatch(/수집 2종 · 총 8,476건/);
    expect(msg).toMatch(/sync-naver 6,322/);
    expect(msg).toMatch(/갱신 없음\(정상\): childcare-detail/);
    expect(msg).toMatch(/전체 채움률 89.6% \(어제 기록 없음\)/);
    expect(msg).toMatch(/🟢 오늘 이상 0건/);
  });

  it("이상 있는 날 — issueCount 요약줄 (상세는 별도)", () => {
    const msg = buildBriefing({ runs24h: baseRuns, idempotentCollectors: IDEM, fillRate: 88, issueCount: 2 });
    expect(msg).toMatch(/🔴 오늘 이상 2건 \(아래 상세 참조\)/);
    expect(msg).not.toMatch(/🟢 오늘 이상 0건/);
  });

  it("어제 대비 상승 — ▲ 표기", () => {
    const msg = buildBriefing({
      runs24h: baseRuns,
      idempotentCollectors: IDEM,
      fillRate: 89.6,
      prevSnapshot: { fill_rate: 88.1 },
      issueCount: 0,
    });
    expect(msg).toMatch(/전체 채움률 89.6% \(어제 88.1% ▲1.5\)/);
  });

  it("어제 대비 하락 — ▼ 표기", () => {
    const msg = buildBriefing({
      runs24h: baseRuns,
      idempotentCollectors: IDEM,
      fillRate: 85,
      prevSnapshot: { fill_rate: 88 },
      issueCount: 0,
    });
    expect(msg).toMatch(/전체 채움률 85% \(어제 88% ▼3\)/);
  });

  it("장기 미발화 수집기 — 목록 표시", () => {
    const msg = buildBriefing({
      runs24h: baseRuns,
      idempotentCollectors: IDEM,
      fillRate: 89,
      issueCount: 0,
      staleCollectors: ["housing-permits", "migration"],
    });
    expect(msg).toMatch(/🕒 장기 미발화: housing-permits, migration/);
  });

  it("정상 수집 0건 — 경고 문구 (수집기 동작 확인)", () => {
    const msg = buildBriefing({
      runs24h: [{ collector: "purge-consults", status: "success", ok_count: 0 }],
      idempotentCollectors: IDEM,
      fillRate: 89,
      issueCount: 0,
    });
    expect(msg).toMatch(/지난 24시간 정상 수집 0건/);
  });

  it("fillRate null — 채움률 줄 생략", () => {
    const msg = buildBriefing({ runs24h: baseRuns, idempotentCollectors: IDEM, fillRate: null, issueCount: 0 });
    expect(msg).not.toMatch(/전체 채움률/);
  });
});

// 세션568(👤 12-19): 채움률 줄을 「채울 수 있는 자료」와 「거래·공시가 있어야 생기는 자료」로 나눔. 값은 12-19 실측.
describe("buildBriefing — 채움률 두 갈래 (세션568)", () => {
  const base = { runs24h: [{ collector: "sync-naver", status: "success", ok_count: 10 }], idempotentCollectors: IDEM, issueCount: 0 };
  const gatedCounts = { cmp: 807, jeonse: 211, debt: 789, total: 2691 };
  const HEAD = [
    "",
    "📈 채울 수 있는 자료 97.3%",
    "⏳ 거래·공시가 있어야 생기는 자료(전체 2,691곳 중): 비교 시세 807곳 · 전세가율 211곳 · 건설사 부채비율 789곳",
  ];
  /** 수집 목록 줄 다음부터 이상 요약줄 앞까지(채움률 구역) @param {string} msg */
  const fillBlock = (msg) => {
    const lines = msg.split("\n");
    return lines.slice(lines.indexOf("sync-naver 10") + 1, lines.indexOf("🟢 오늘 이상 0건") - 1);
  };

  it("새 글 세 줄 — 글자 그대로 · 옛 줄 없음", () => {
    const msg = buildBriefing({ ...base, fillRate: 72.8, fillableRate: 97.3, gatedCounts, prevSnapshot: { fill_rate: 72.8 } });
    expect(fillBlock(msg)).toEqual([...HEAD, "   합친 값 72.8% (어제 72.8% ±0)"]);
    expect(msg).not.toContain("전체 채움률");
  });

  it("어제 기록 없음 · 오름 ▲ · 내림 ▼", () => {
    /** @param {{ fill_rate?: number|null } | null} prevSnapshot */
    const last = (prevSnapshot) => fillBlock(buildBriefing({ ...base, fillRate: 72.8, fillableRate: 97.3, gatedCounts, prevSnapshot })).at(-1);
    expect(last(null)).toBe("   합친 값 72.8% (어제 기록 없음)");
    expect(last({ fill_rate: 71.3 })).toBe("   합친 값 72.8% (어제 71.3% ▲1.5)");
    expect(last({ fill_rate: 73 })).toBe("   합친 값 72.8% (어제 73% ▼0.2)");
  });

  it("물러남 — 새 값이 없거나 일부만 있거나 숫자가 아니면 옛 한 줄 그대로", () => {
    /** @type {Array<[string, any]>} */
    const cases = [
      ["둘 다 없음", {}],
      ["둘 다 null", { fillableRate: null, gatedCounts: null }],
      ["fillableRate 만", { fillableRate: 97.3 }],
      ["gatedCounts 만", { gatedCounts }],
      ["fillableRate NaN", { fillableRate: NaN, gatedCounts }],
      ["fillableRate 글자", { fillableRate: "97.3", gatedCounts }],
      ...["cmp", "jeonse", "debt", "total"].map((k) => /** @type {[string, any]} */ ([`${k} 없음`, { fillableRate: 97.3, gatedCounts: { ...gatedCounts, [k]: undefined } }])),
    ];
    for (const [name, extra] of cases) {
      const msg = buildBriefing({ ...base, fillRate: 72.8, prevSnapshot: { fill_rate: 72.8 }, ...extra });
      expect(fillBlock(msg), name).toEqual(["", "📈 전체 채움률 72.8% (어제 72.8% ±0)"]);
    }
  });

  it("0 은 값이다 — 개수가 0곳이어도 새 글로 적는다", () => {
    const msg = buildBriefing({ ...base, fillRate: 10, fillableRate: 0, gatedCounts: { cmp: 0, jeonse: 0, debt: 0, total: 3 } });
    expect(fillBlock(msg)).toEqual([
      "",
      "📈 채울 수 있는 자료 0%",
      "⏳ 거래·공시가 있어야 생기는 자료(전체 3곳 중): 비교 시세 0곳 · 전세가율 0곳 · 건설사 부채비율 0곳",
      "   합친 값 10% (어제 기록 없음)",
    ]);
  });

  it("fillRate 만 null 이면 앞 두 줄만", () => {
    const msg = buildBriefing({ ...base, fillRate: null, fillableRate: 97.3, gatedCounts, prevSnapshot: { fill_rate: 72.8 } });
    expect(fillBlock(msg)).toEqual(HEAD);
    expect(msg).not.toContain("합친 값");
  });

  it("sendDailyBriefing — computeAudit 결과의 새 칸이 실제 보내는 글자에 들어가고, 저장 내용은 옛날 세 칸 그대로", async () => {
    const { sendDailyBriefing } = await import("./monitor-collectors.mjs");
    vi.stubEnv("GITHUB_ACTIONS", "true");
    try {
      /** @type {string[]} */
      const sent = [];
      /** @type {Array<[string, any, any]>} */
      const upserts = [];
      const sb = {
        /** @param {string} table */
        from: (table) => ({
          select: () => ({
            gte: async () => ({ data: [{ collector: "sync-naver", status: "success", ok_count: 10, skip_count: 0, error_message: null, finished_at: "2026-12-19T00:00:00Z" }] }),
            eq: () => ({ limit: async () => ({ data: [{ fill_rate: 72.8 }] }) }),
          }),
          /** @param {any} row @param {any} opt */
          upsert: async (row, opt) => {
            upserts.push([table, row, opt]);
            return { error: null };
          },
        }),
      };
      await sendDailyBriefing(
        { audit: { avgReliability: 72.8, total: 2691, fillableRate: 97.3, gatedCounts: { cmp: 807, jeonse: 211, debt: 789 } }, externalStaleIssues: [], issueCount: 0 },
        {
          getSb: () => sb,
          send: async (text) => {
            sent.push(text);
            return { sent: true };
          },
          loadSeoThin: async () => null,
        },
      );
      expect(sent).toHaveLength(1);
      expect(fillBlock(sent[0])).toEqual([...HEAD, "   합친 값 72.8% (어제 72.8% ±0)"]);
      expect(upserts).toEqual([
        ["monitor_daily_snapshot", { snapshot_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), fill_rate: 72.8, collected_24h: 10 }, { onConflict: "snapshot_date" }],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("경고 단계 완주 한 줄 (세션571 — WARN_STEPS 마커)", () => {
  const runs = [{ collector: "sync-naver", status: "success", ok_count: 10 }];

  it("extractWarnRuns — success + WARN_STEPS: 만 뽑고, failure·다른 마커·null 은 뺀다", () => {
    const got = extractWarnRuns([
      { collector: "naver-pipeline", status: "success", error_message: "WARN_STEPS: molit-units,naver-presale" },
      { collector: "naver-pipeline", status: "failure", error_message: "STEP_FAILED: 3/6 naver-presale" },
      { collector: "market-stats", status: "success", error_message: "REGION_UNRESOLVED n=2: 전남광주" },
      { collector: "x", status: "success", error_message: null },
    ]);
    expect(got).toEqual([{ collector: "naver-pipeline", steps: ["molit-units", "naver-presale"] }]);
  });

  it("extractWarnRuns — 실패 행이 WARN_STEPS: 로 시작해도 status≠success 면 결과에 안 들어간다 (세션571 검사관 지적)", () => {
    const got = extractWarnRuns([
      { collector: "naver-pipeline", status: "failure", error_message: "WARN_STEPS: molit-units" },
    ]);
    expect(got).toEqual([]);
  });

  it("warnRuns 1건 → 본문에 '⚠️ 경고 단계 완주: naver-pipeline(molit-units)' 포함", () => {
    const msg = buildBriefing({
      runs24h: runs,
      idempotentCollectors: IDEM,
      warnRuns: [{ collector: "naver-pipeline", steps: ["molit-units"] }],
    });
    expect(msg).toContain("⚠️ 경고 단계 완주: naver-pipeline(molit-units)");
  });

  it("여러 수집기면 ' · ' 로 이어 붙인다", () => {
    const msg = buildBriefing({
      runs24h: runs,
      idempotentCollectors: IDEM,
      warnRuns: [
        { collector: "a", steps: ["s1", "s2"] },
        { collector: "b", steps: ["s3"] },
      ],
    });
    expect(msg).toContain("⚠️ 경고 단계 완주: a(s1, s2) · b(s3)");
  });

  it("warnRuns 없음/빈 배열 → '경고 단계' 문구 없음 (기존 호출 불변)", () => {
    expect(buildBriefing({ runs24h: runs, idempotentCollectors: IDEM })).not.toContain("경고 단계");
    expect(buildBriefing({ runs24h: runs, idempotentCollectors: IDEM, warnRuns: [] })).not.toContain("경고 단계");
  });

  it("sendDailyBriefing 이 error_message·skip_count 를 조회하고 extractWarnRuns 결과를 넘긴다 (소스 가드)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./monitor-collectors.mjs", import.meta.url), "utf8");
    // 세션598: skip_count 를 안 가져오면 splitRuns 의 "skip 만 있는 성공 = 갱신 없음(정상)" 이 운영에서 영영 안 켜진다
    // 세션605: finished_at 이 없으면 infra 행 없음의 "최신 1건" 이 배열 순서에만 기댄다
    expect(src).toContain('.select("collector,status,ok_count,skip_count,error_message,finished_at")');
    expect(src).toContain("warnRuns: extractWarnRuns(runs24h ?? [])");
    expect(src).toContain("infraMissingRuns: extractInfraMissingRuns(runs24h ?? [])");
  });

  it("sendDailyBriefing 시험용 주입 칸을 생략하면 운영 함수 그대로 (소스 가드 · 세션560 검사 🟡)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./monitor-collectors.mjs", import.meta.url), "utf8");
    // 기본값이 가짜·다른 함수로 바뀌면 운영에서 브리핑이 안 나가거나 다른 DB 를 본다 — 동작 시험은 늘 주입하므로 이것만 지킨다
    expect(src).toContain("const { getSb = getSupabase, send = sendTelegram, loadSeoThin = loadSeoThinForBriefing } = deps;");
  });
});

// 세션605: collect-air-quality 가 남기는 `INFRA_ROW_MISSING=N` 은 옛 판에선 브리핑에 안 나왔다(WARN_STEPS 만 읽음).
describe("infra 행 없음 한 줄 (세션605 — INFRA_ROW_MISSING 마커)", () => {
  const runs = [{ collector: "sync-naver", status: "success", ok_count: 10 }];

  it("extractInfraMissingRuns — success + 마커만 뽑는다(failure·다른 마커·null 은 뺀다)", () => {
    const got = extractInfraMissingRuns([
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=2" },
      { collector: "air-quality-x", status: "failure", error_message: "INFRA_ROW_MISSING=9" },
      { collector: "naver-pipeline", status: "success", error_message: "WARN_STEPS: molit-units" },
      { collector: "x", status: "success", error_message: null },
    ]);
    expect(got).toEqual([{ collector: "air-quality", n: 2 }]);
  });

  it("같은 수집기 여러 번이면 finished_at 이 가장 늦은 1건(배열 순서와 무관)", () => {
    const got = extractInfraMissingRuns([
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=5", finished_at: "2026-10-08T20:31:00Z" },
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=3", finished_at: "2026-10-07T20:31:00Z" },
    ]);
    expect(got).toEqual([{ collector: "air-quality", n: 5 }]);
  });

  it("finished_at 이 없으면 마지막 행이 최신", () => {
    const got = extractInfraMissingRuns([
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=5" },
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=3" },
    ]);
    expect(got).toEqual([{ collector: "air-quality", n: 3 }]);
  });

  it("최신 성공 행에 마커가 없으면 표시하지 않는다(옛 회차 마커는 이미 풀린 일 — 세션605 보완)", () => {
    const got = extractInfraMissingRuns([
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=2", finished_at: "2026-10-07T20:31:00Z" },
      { collector: "air-quality", status: "success", error_message: null, finished_at: "2026-10-08T20:31:00Z" },
    ]);
    expect(got).toEqual([]);
  });

  it("옛 행 마커 2 · 최신 행 마커 5 → 5", () => {
    const got = extractInfraMissingRuns([
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=2", finished_at: "2026-10-07T20:31:00Z" },
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=5", finished_at: "2026-10-08T20:31:00Z" },
    ]);
    expect(got).toEqual([{ collector: "air-quality", n: 5 }]);
  });

  it("최신 판정은 성공 행끼리 — 더 늦은 실패 행은 최신 성공 행을 가리지 않는다", () => {
    const got = extractInfraMissingRuns([
      { collector: "air-quality", status: "success", error_message: "INFRA_ROW_MISSING=2", finished_at: "2026-10-07T20:31:00Z" },
      { collector: "air-quality", status: "failure", error_message: null, finished_at: "2026-10-08T20:31:00Z" },
    ]);
    expect(got).toEqual([{ collector: "air-quality", n: 2 }]);
  });

  it("buildBriefing — 줄에 'air-quality 2건'", () => {
    const runs24h = [{ collector: "air-quality", status: "success", ok_count: 0, skip_count: 2, error_message: "INFRA_ROW_MISSING=2" }];
    const msg = buildBriefing({
      runs24h,
      idempotentCollectors: IDEM,
      infraMissingRuns: extractInfraMissingRuns(runs24h),
    });
    // 그집얼마 세션570 정정: infra 행은 화·금 교통·편의시설 회차가 만든다 — 옛 「다음 날 회차가 다시 채움」은 사실과 달랐다
    expect(msg).toContain("ℹ️ infra 행 없음(0행 갱신, 화·금 교통·편의시설 회차가 행을 만든 다음 날 채움): air-quality 2건");
    expect(msg).not.toContain("다음 날 회차가 다시 채움");
  });

  it("infraMissingRuns 없음/빈 배열 → 'infra 행 없음' 문구 없음 (기존 호출 불변)", () => {
    expect(buildBriefing({ runs24h: runs, idempotentCollectors: IDEM })).not.toContain("infra 행 없음");
    expect(buildBriefing({ runs24h: runs, idempotentCollectors: IDEM, infraMissingRuns: [] })).not.toContain("infra 행 없음");
  });
});

// 세션 560: 12-17 09:33 아침 감시가 이상 2건(㉑·㉔)을 찾았는데 둘 다 이미 알린 것이라 상세 0통 —
// 그런데 브리핑은 「🔴 오늘 이상 2건 (아래 상세 참조)」를 찍었다. 거르기를 브리핑 앞으로 옮기고 줄을 나눈다.
describe("이상 줄 — 새 것/이미 알린 것 나눠 적기 (세션 560)", () => {
  const runs = [{ collector: "sync-naver", status: "success", ok_count: 10 }];
  /** @param {number} issueCount @param {number} [alreadySentCount] */
  const line = (issueCount, alreadySentCount) =>
    buildBriefing({ runs24h: runs, idempotentCollectors: IDEM, issueCount, alreadySentCount });

  it("줄 1 — 새 0 · 이미 2 → 🟡 전부 이미 알린 것(「아래 상세 참조」 없음)", () => {
    const msg = line(2, 2);
    expect(msg).toContain("\n🟡 오늘 이상 2건 — 전부 이미 알린 것(새 상세 없음)");
    expect(msg).not.toContain("아래 상세 참조");
    expect(msg).not.toContain("🔴");
  });
  it("줄 2 — 새 1 · 이미 1 → 🔴 줄에 둘 다", () => {
    const msg = line(2, 1);
    expect(msg).toContain("\n🔴 오늘 이상 2건 (새 1건 아래 상세 · 1건은 이미 알림)");
    expect(msg).not.toContain("🟡");
  });
  it("줄 3 — 이미 0(또는 옛 호출처럼 칸 없음) → 지금 그대로", () => {
    expect(line(2, 0)).toContain("\n🔴 오늘 이상 2건 (아래 상세 참조)");
    expect(line(2)).toContain("\n🔴 오늘 이상 2건 (아래 상세 참조)");
  });
  it("줄 4 — 전체 0 → 🟢", () => {
    expect(line(0, 0)).toContain("\n🟢 오늘 이상 0건");
    expect(line(0)).toContain("\n🟢 오늘 이상 0건");
  });
});

describe("planDedup · briefWithDedup — 거르기를 브리핑 앞에서 한 번 (세션 560)", () => {
  /** @typedef {import("./monitor-collectors.mjs").Issue} Issue */
  /** @param {Issue["kind"]} kind @param {string} collector @param {string} [at] @returns {Issue} */
  const mk = (kind, collector, at) => ({ kind, collector, detail: "d", at });
  const notice1 = mk("notice-markers", "notice-a", "h1"); // 항상 dedup(ALWAYS_DEDUP_KINDS)
  const notice2 = mk("notice-markers", "notice-b", "h2");
  const stale = mk("stale", "sync-naver"); // daily 하루 1회 리마인드 — 거르지 않는다

  /** @param {string[]} sent */
  const fetcher = (sent) => {
    /** @type {string[][]} */
    const calls = [];
    /** @param {string[]} keys */
    const fn = async (keys) => {
      calls.push(keys);
      return new Set(sent);
    };
    return { fn, calls };
  };

  it("daily — 항상 dedup 대상만 조회(한 번) · 이미 보낸 것만 빠지고 리마인드 이상은 남는다", async () => {
    const { planDedup, dedupKey } = await import("./monitor-collectors.mjs");
    const f = fetcher([dedupKey(notice1)]);
    const plan = await planDedup([notice1, notice2, stale], "daily", f.fn);
    expect(f.calls).toEqual([[dedupKey(notice1), dedupKey(notice2)]]);
    expect(plan.applied).toBe(true);
    expect(plan.fresh).toEqual([notice2, stale]);
    expect(plan.skipped).toBe(1);
    expect(plan.error).toBeNull();
  });

  it("daily — 항상 dedup 대상이 없으면 조회하지 않는다(applied=false · 그대로)", async () => {
    const { planDedup } = await import("./monitor-collectors.mjs");
    const f = fetcher([]);
    const issues = [stale];
    const plan = await planDedup(issues, "daily", f.fn);
    expect(f.calls).toEqual([]);
    expect(plan).toEqual({ applied: false, fresh: issues, skipped: 0, error: null });
  });

  it("run — 전부 거르기 대상", async () => {
    const { planDedup, dedupKey } = await import("./monitor-collectors.mjs");
    const f = fetcher([dedupKey(stale)]);
    const plan = await planDedup([notice1, stale], "run", f.fn);
    expect(f.calls).toEqual([[dedupKey(notice1), dedupKey(stale)]]);
    expect(plan.fresh).toEqual([notice1]);
    expect(plan.skipped).toBe(1);
  });

  it("조회가 던지면 「이미 알림 0」 — 전부 새 것 · error 에 담는다", async () => {
    const { planDedup } = await import("./monitor-collectors.mjs");
    const boom = new Error("조회 실패");
    const plan = await planDedup([notice1, stale], "daily", async () => {
      throw boom;
    });
    expect(plan.fresh).toEqual([notice1, stale]);
    expect(plan.skipped).toBe(0);
    expect(plan.error).toBe(boom);
  });

  it("briefWithDedup — 12-17 꼴(이상 2건 전부 이미 알림): 브리핑에 2/2 · 상세 보낼 것 0", async () => {
    const { briefWithDedup, dedupKey } = await import("./monitor-collectors.mjs");
    const f = fetcher([dedupKey(notice1), dedupKey(notice2)]);
    /** @type {Array<{ issueCount: number, alreadySentCount: number }>} */
    const briefs = [];
    const plan = await briefWithDedup([notice1, notice2], "daily", {
      fetchSent: f.fn,
      sendBriefing: async (c) => {
        briefs.push(c);
      },
    });
    expect(briefs).toEqual([{ issueCount: 2, alreadySentCount: 2 }]);
    expect(f.calls).toHaveLength(1);
    expect(plan.fresh).toEqual([]);
  });

  it("briefWithDedup — 새 1 · 이미 1 · 리마인드 1 → 브리핑 3/1", async () => {
    const { briefWithDedup, dedupKey } = await import("./monitor-collectors.mjs");
    const f = fetcher([dedupKey(notice1)]);
    /** @type {Array<{ issueCount: number, alreadySentCount: number }>} */
    const briefs = [];
    const plan = await briefWithDedup([notice1, notice2, stale], "daily", {
      fetchSent: f.fn,
      sendBriefing: async (c) => {
        briefs.push(c);
      },
    });
    expect(briefs).toEqual([{ issueCount: 3, alreadySentCount: 1 }]);
    expect(plan.fresh).toEqual([notice2, stale]);
  });

  it("briefWithDedup — 조회가 던져도 브리핑(이미 0)은 나가고, 그 뒤에 오류를 던진다", async () => {
    const { briefWithDedup } = await import("./monitor-collectors.mjs");
    /** @type {string[]} */
    const order = [];
    const boom = new Error("조회 실패");
    await expect(
      briefWithDedup([notice1, stale], "daily", {
        fetchSent: async () => {
          order.push("fetch");
          throw boom;
        },
        sendBriefing: async (c) => {
          order.push(`brief ${c.issueCount}/${c.alreadySentCount}`);
        },
      }),
    ).rejects.toBe(boom);
    expect(order).toEqual(["fetch", "brief 2/0"]);
  });

  it("dedupPlanForDetail — run 모드에서 조회가 던지면 던진다(감시가 실패로 끝남 · 옛 main 과 같음)", async () => {
    const { dedupPlanForDetail } = await import("./monitor-collectors.mjs");
    const boom = new Error("조회 실패");
    await expect(
      dedupPlanForDetail([notice1, stale], "run", null, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  it("dedupPlanForDetail — 브리핑 앞에서 한 판정(prior)이 있으면 다시 조회하지 않고 그대로", async () => {
    const { dedupPlanForDetail } = await import("./monitor-collectors.mjs");
    const f = fetcher([]);
    const prior = { applied: true, fresh: [stale], skipped: 1, error: null };
    expect(await dedupPlanForDetail([notice1, stale], "daily", prior, f.fn)).toBe(prior);
    expect(f.calls).toEqual([]);
  });

  it("sendDailyBriefing — 이미 알림 2 · 이상 2 → 실제로 보내는 글자에 🟡 줄(옛 「아래 상세 참조」 없음) · 1통", async () => {
    const { sendDailyBriefing } = await import("./monitor-collectors.mjs");
    vi.stubEnv("GITHUB_ACTIONS", "true");
    try {
      /** @type {string[]} */
      const sent = [];
      /** @type {string[]} */
      const upserts = [];
      const sb = {
        /** @param {string} table */
        from: (table) => ({
          select: () => ({
            gte: async () => ({ data: [{ collector: "sync-naver", status: "success", ok_count: 10, skip_count: 0, error_message: null, finished_at: "2026-12-17T00:00:00Z" }] }),
            eq: () => ({ limit: async () => ({ data: [] }) }),
          }),
          upsert: async () => {
            upserts.push(table);
            return { error: null };
          },
        }),
      };
      await sendDailyBriefing(
        { audit: { avgReliability: 88 }, externalStaleIssues: [], issueCount: 2, alreadySentCount: 2 },
        {
          getSb: () => sb,
          send: async (text) => {
            sent.push(text);
            return { sent: true };
          },
          loadSeoThin: async () => null,
        },
      );
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("\n🟡 오늘 이상 2건 — 전부 이미 알린 것(새 상세 없음)");
      expect(sent[0]).not.toContain("아래 상세 참조");
      expect(upserts).toEqual(["monitor_daily_snapshot"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("배선(소스 글자) — main 은 브리핑 앞에서 briefWithDedup 를 부르고, 상세 보내기는 그 결과를 쓴다", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./monitor-collectors.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const mainAt = src.indexOf("async function main() {");
    const body = src.slice(mainAt);
    const briefAt = body.indexOf("dedupPlan = await briefWithDedup(issues, mode, {\n      fetchSent: fetchSentAlertKeys,\n      sendBriefing: (counts) => sendDailyBriefing({ audit, externalStaleIssues, ...counts }),\n    });");
    const emptyReturnAt = body.indexOf("if (issues.length === 0) {");
    const planAt = body.indexOf("const plan = await dedupPlanForDetail(issues, mode, dedupPlan, fetchSentAlertKeys);");
    expect(mainAt).toBeGreaterThan(0);
    expect(briefAt).toBeGreaterThan(0);
    expect(briefAt).toBeLessThan(emptyReturnAt);
    expect(planAt).toBeGreaterThan(emptyReturnAt);
    expect(body).toContain("issues = plan.fresh;");
    // 옛 꼴(거르기 전 issues.length 만 넘김)이 돌아오지 않는다 · main 안에서 조회는 이 두 자리뿐
    expect(body).not.toContain("sendDailyBriefing({ audit, externalStaleIssues, issueCount: issues.length })");
    expect(body.split("fetchSentAlertKeys").length - 1).toBe(2);
    // sendDailyBriefing 이 받은 칸을 buildBriefing 에 넘긴다
    expect(src).toMatch(/async function sendDailyBriefing\(\{ audit, externalStaleIssues, issueCount, alreadySentCount = 0 \}, deps = \{\}\)/);
    expect(src).toMatch(/\n {6}issueCount,\n {6}alreadySentCount,\n {6}staleCollectors,/);
  });
});
