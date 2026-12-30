// @ts-check
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  checkLocalFailures,
  checkEmptyRuns,
  LOCAL_FAILURE_RATIO_LIMIT,
  LOCAL_FAILURE_WINDOW_HOURS,
  ALWAYS_DEDUP_KINDS,
  isAlwaysDedup,
  dedupKey,
} from "./monitor-collectors.mjs";
import { formatIssue } from "./notify-telegram.mjs";
import { createConnectionBreaker, joinRunMessage, KAKAO_CONN_MIN_MS, TRANSPORT_GONE_BLOCKED } from "./collectors/_shared.mjs";
import { splitRuns, extractWarnRuns, extractInfraMissingRuns } from "./monitor-briefing.mjs";

// 감시 ⑬ 로컬 수집기 실패 명단(세션570). collector_runs.status=failure 는 ①(GitHub 만)·②(success 만)·
// ⑤(신선도만) 어디에도 안 보여 10/09 미분양 러너의 차단기 failure 도 무음이었다.
// 대조군 = 2026-09-24 48시간 실측 행(naver-presale failure 1297/4 · naver-collect partial 11464/skip 419).

const NOW = new Date("2026-09-24T09:00:00Z");
/** @param {number} hoursAgo */
const at = (hoursAgo) => new Date(NOW.getTime() - hoursAgo * 3600000).toISOString();

describe("checkLocalFailures — 판정", () => {
  it("양성: kosis-unsold 차단기 failure(ok 0) → 1건", () => {
    const issues = checkLocalFailures(
      [{ collector: "kosis-unsold", status: "failure", ok_count: 0, fail_count: 0, error_message: "[차단기] 0 으로 덮을 행 11곳", finished_at: at(2) }],
      { now: NOW },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "local-failure", collector: "kosis-unsold", at: at(2) });
    expect(issues[0].detail).toContain("성공 0 · 실패 0");
    expect(issues[0].detail).toContain("[차단기]");
  });

  it("양성: naver-pipeline 치명 단계 실패(STEP_FAILED 2/6, ok 1 · fail 1 = 50%) → 1건", () => {
    const issues = checkLocalFailures(
      [{ collector: "naver-pipeline", status: "failure", ok_count: 1, fail_count: 1, error_message: "STEP_FAILED: 2/6 sync-naver", finished_at: at(1) }],
      { now: NOW },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].detail).toContain("STEP_FAILED: 2/6 sync-naver");
  });

  it("음성: naver-presale 4/1301(0.3%) 실측 행은 울리지 않는다", () => {
    expect(checkLocalFailures(
      [{ collector: "naver-presale", status: "failure", ok_count: 1297, fail_count: 4, error_message: "", finished_at: "2026-09-24T05:41:57.132192+00:00" }],
      { now: NOW },
    )).toEqual([]);
  });

  it("음성: naver-collect partial(시간 상한 정상 중단) · success 행", () => {
    expect(checkLocalFailures([
      { collector: "naver-collect", status: "partial", ok_count: 0, fail_count: 0, finished_at: "2026-09-24T01:00:13.198336+00:00" },
      { collector: "schools", status: "success", ok_count: 0, fail_count: 5, finished_at: at(3) },
    ], { now: NOW })).toEqual([]);
  });

  it("양성(F1): market-stats 예외 종료 — fail_count null · error_message 있음 → 비율 무관 알림 (세션570)", () => {
    const issues = checkLocalFailures(
      [{ collector: "market-stats", status: "failure", ok_count: 17, fail_count: null, error_message: "TypeError: Cannot read properties of undefined", finished_at: at(2) }],
      { now: NOW },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "local-failure", collector: "market-stats" });
    expect(issues[0].detail).toContain("성공 17 · 실패 0");
  });

  it("양성(F1): compute-scores 예외 종료 — fail_count 0 · error_message 있음 → 비율 무관 알림 (세션570)", () => {
    const issues = checkLocalFailures(
      [{ collector: "compute-scores", status: "failure", ok_count: 1500, fail_count: 0, error_message: "RangeError: Maximum call stack size exceeded", finished_at: at(1) }],
      { now: NOW },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].collector).toBe("compute-scores");
  });

  it("경계(F1): fail_count 0 이어도 error_message 가 빈 문자열이면 비율 판정으로만 — 낮은 비율은 침묵", () => {
    expect(checkLocalFailures(
      [{ collector: "y", status: "failure", ok_count: 100, fail_count: 0, error_message: "", finished_at: at(1) }],
      { now: NOW },
    )).toEqual([]);
  });

  it("경계(F1): fail_count 0 이어도 error_message 가 공백뿐이면 침묵(trim 후 빈 문자열)", () => {
    expect(checkLocalFailures(
      [{ collector: "y", status: "failure", ok_count: 100, fail_count: 0, error_message: "   ", finished_at: at(1) }],
      { now: NOW },
    )).toEqual([]);
  });

  it("경계: 실패 비율이 정확히 10% 면 울리고, 그 바로 아래는 침묵", () => {
    expect(LOCAL_FAILURE_RATIO_LIMIT).toBe(0.1);
    expect(checkLocalFailures([{ collector: "x", status: "failure", ok_count: 90, fail_count: 10, finished_at: at(1) }], { now: NOW })).toHaveLength(1);
    expect(checkLocalFailures([{ collector: "x", status: "failure", ok_count: 91, fail_count: 10, finished_at: at(1) }], { now: NOW })).toHaveLength(0);
  });

  it("창: 50시간 안은 울리고 밖은 침묵 · finished_at 없는 행은 건너뛴다 (GH daily 하루 공백 대응, 세션570)", () => {
    expect(LOCAL_FAILURE_WINDOW_HOURS).toBe(50);
    const row = (/** @type {number} */ h) => ({ collector: "x", status: "failure", ok_count: 0, fail_count: 1, finished_at: at(h) });
    expect(checkLocalFailures([row(49.9)], { now: NOW })).toHaveLength(1);
    expect(checkLocalFailures([row(50.1)], { now: NOW })).toHaveLength(0);
    expect(checkLocalFailures([{ collector: "x", status: "failure", ok_count: 0, fail_count: 1, finished_at: null }], { now: NOW })).toHaveLength(0);
  });

  it("카카오 연결 차단기로 멈춘 회차는 실패 비율이 낮아도 알린다 · 표식 없는 같은 수는 침묵 (그집얼마 세션552)", () => {
    vi.useFakeTimers();
    const b = createConnectionBreaker(1);
    b.failure(new TypeError("fetch failed"));
    vi.advanceTimersByTime(KAKAO_CONN_MIN_MS);
    b.failure(new TypeError("fetch failed"));
    vi.useRealTimers();
    const row = { collector: "infra", status: "failure", ok_count: 400, fail_count: 10, finished_at: at(1) };
    const issues = checkLocalFailures([{ ...row, error_message: joinRunMessage(b.tripped(390), "INFRA_DEFERRED=7") }], { now: NOW });
    expect(issues).toHaveLength(1);
    expect(issues[0].detail).toContain("남은 390곳 안 함 (fetch failed)"); // 앞 80자 안에 다 들어간다
    expect(formatIssue(issues[0])).toContain("카카오에 연결이 안 돼서 도중에 멈췄습니다");
    expect(checkLocalFailures([{ ...row, error_message: "INFRA_DEFERRED=7" }], { now: NOW })).toEqual([]);
    // 수집기 이름과 상관없이 표식으로 울린다(schools) · 표식이 있어도 failure 가 아닌 행은 ⑬ 몫이 아니다
    expect(checkLocalFailures([{ ...row, collector: "schools", error_message: b.tripped(390) }], { now: NOW })).toHaveLength(1);
    for (const status of ["success", "partial"]) {
      expect(checkLocalFailures([{ ...row, status, error_message: b.tripped(390) }], { now: NOW })).toEqual([]);
    }
  });

  it("학교 도보거리(school-walk)가 차단기로 멈춘 회차 — 실패 5/3,391(0.1%)이어도 한 번 울리고, ②·이튿날 창은 안 울린다 (그집얼마 세션553)", () => {
    const row = {
      collector: "school-walk", status: "failure", ok_count: 3386, fail_count: 5, skip_count: 0, finished_at: at(1),
      error_message: "KAKAO_CONN_BREAKER 카카오 연결 실패 연속 5곳 — 남은 226곳 안 함 (fetch failed)", // calc-school-walk.test 의 글과 같은 꼴
    };
    const issues = checkLocalFailures([row], { now: NOW });
    expect(issues).toHaveLength(1);
    expect(issues[0].detail).toContain("남은 226곳 안 함 (fetch failed)");
    expect(formatIssue(issues[0])).toContain("카카오에 연결이 안 돼서 도중에 멈췄습니다");
    expect(checkEmptyRuns([{ ...row, ok_count: 0 }], {}, { now: NOW })).toEqual([]); // 바뀐 값이 0 이어도 failure 라 ② 몫이 아니다
    const [next] = checkLocalFailures([row], { now: new Date(NOW.getTime() + 24 * 3600000) });
    expect(isAlwaysDedup(next) && dedupKey(next) === dedupKey(issues[0])).toBe(true);
  });

  it("교통 다시 받기가 저장을 막은 회차(21/500 = 4%)도 비율과 상관없이 알린다 · 표식 없는 같은 수는 침묵 (그집얼마 세션553)", () => {
    const row = { collector: "transport-tago", status: "failure", ok_count: 479, fail_count: 21, finished_at: at(1) };
    const msg = `${TRANSPORT_GONE_BLOCKED} 있던 역·정류장이 없음으로 바뀐 단지 21곳 — 저장 안 함(카카오·버스 자료 모양이 바뀐 듯)`;
    const issues = checkLocalFailures([{ ...row, error_message: msg }], { now: NOW });
    expect(issues).toHaveLength(1);
    expect(issues[0].detail).toContain("없음으로 바뀐 단지 21곳 — 저장 안 함"); // 앞 80자 안에 든다
    expect(formatIssue(issues[0])).toContain("저장을 막았습니다 — 옛 값은 그대로입니다");
    expect(formatIssue(issues[0])).not.toContain("실패 비율");
    expect(checkLocalFailures([{ ...row, error_message: "fetch failed — 실패 단지 단지1" }], { now: NOW })).toEqual([]);
  });

  it("버스 파일 때문에 다시 받기를 쉰 성공 회차는 아침 브리핑 경고 줄에만 뜬다 — ⑬·② 는 안 울린다 (그집얼마 세션553 · 2026-12-27 브리핑에 띄움)", () => {
    const row = {
      collector: "transport-tago", status: "success", ok_count: 0, fail_count: 0, skip_count: 3605, finished_at: at(1),
      error_message: "WARN_STEPS: 버스 정류장 파일을 못 받아 다시 받기 500곳을 쉼(fetch failed)", // transport-tago.test 의 글과 같은 꼴
    };
    expect(checkLocalFailures([row], { now: NOW })).toEqual([]);
    expect(checkEmptyRuns([row], {}, { now: NOW })).toEqual([]);
    expect(extractWarnRuns([row])).toEqual([{ collector: "transport-tago", steps: ["버스 정류장 파일을 못 받아 다시 받기 500곳을 쉼(fetch failed)"] }]);
    expect(extractInfraMissingRuns([row])).toEqual([]);
    expect(splitRuns([row], new Set())).toEqual({ active: [], idle: ["transport-tago"], totalOk: 0 });
  });

  it("error_message 는 앞 80자만", () => {
    const [i] = checkLocalFailures([{ collector: "x", status: "failure", ok_count: 0, fail_count: 1, error_message: "가".repeat(200), finished_at: at(1) }], { now: NOW });
    expect(i.detail).toContain("가".repeat(80));
    expect(i.detail).not.toContain("가".repeat(81));
  });
});

describe("⑬ 알림 형태·dedup", () => {
  const [issue] = checkLocalFailures(
    [{ collector: "kosis-unsold", status: "failure", ok_count: 0, fail_count: 0, error_message: "차단기", finished_at: at(2) }],
    { now: NOW },
  );

  it("daily 에서도 dedup — 같은 행(finished_at)은 이튿날 창이 겹쳐도 한 번만", () => {
    expect(ALWAYS_DEDUP_KINDS.has("local-failure")).toBe(true);
    expect(isAlwaysDedup(issue)).toBe(true);
    expect(dedupKey(issue)).toBe(`local-failure|kosis-unsold|${at(2)}`);
  });

  it("텔레그램 문구 — 제목·조치가 있고 undefined 가 없다", () => {
    const text = formatIssue(issue);
    expect(text).toContain("🛑 <b>수집기 실패(로컬·Actions)</b>");
    // 세션696 맹점 🟠: Actions 수집기(schools 등) 실패에도 맞는 안내 — 로컬 러너 로그만 가리키면 빨강
    //   그집얼마 세션570: infra 는 집 PC 러너로 옮겨 kosis-local.log 를 가리킨다 — 옛 collect-infra.yml 안내면 빨강
    //   (상세 줄에도 「GitHub Actions 수집기」가 있어 그 낱말로는 못 지킨다 — 안내 문구에만 있는 글자로)
    expect(text).toContain("schools → collect-naver-listings-incremental.yml 실행 로그");
    expect(text).toContain("infra → kosis-local.log");
    expect(text).not.toContain("collect-infra.yml");
    expect(text).toContain("kosis-unsold");
    expect(text).toContain("[조치]");
    expect(text).not.toContain("undefined");
  });
});

describe("⑬ 배선 (소스)", () => {
  const src = readFileSync(fileURLToPath(new URL("./monitor-collectors.mjs", import.meta.url)), "utf8")
    .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, " ")
    .replace(/^[ \t]*\/\/.*$/gm, " ");

  it("runDailyGuardedChecks 안에서 fail-open 으로 돈다(⑫ 다음)", () => {
    const body = src.slice(src.indexOf("export async function runDailyGuardedChecks"));
    const end = body.indexOf("\n}");
    const fn = body.slice(0, end);
    expect(fn).toContain('runFailOpenCheck("⑬ 로컬 수집기 실패 점검"');
    expect(fn.indexOf("⑬ 로컬 수집기 실패 점검")).toBeGreaterThan(fn.indexOf("⑫ 청약홈 미분양 값 점검"));
    expect(fn).toContain("checkLocalFailures(");
  });

  it("Issue.kind 에 local-failure 가 있다", () => {
    const full = readFileSync(fileURLToPath(new URL("./monitor-collectors.mjs", import.meta.url)), "utf8");
    expect(full).toMatch(/@property \{[^}]*"local-failure"[^}]*\} kind/);
  });
});
