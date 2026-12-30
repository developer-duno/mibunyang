// @ts-check
/**
 * kosis-local-runner 테스트 — 일자 디스패치 순수 로직 + 매핑 무결성
 *
 * KOSIS 해외IP 차단(세션 288)으로 GH cron 10종을, MOLIT(1613000) 해외IP 차단(세션 515)으로
 * GH cron 5종을 집서버 로컬 러너로 이전했다.
 * 이 테스트는 (1) 일자→수집기 매핑이 의도대로 동작하고 (2) 매핑이 가리키는
 * 스크립트 파일이 실제로 존재하는지(이름 변경 시 silent 미실행 차단) 가드한다.
 *
 * ⚠️ 날짜는 `new Date(y, m-1, d)` 로컬 생성자로 만든다 — "2026-10-10" 문자열은 UTC 자정으로
 * 파싱돼 러너 타임존에 따라 날짜·요일이 밀릴 수 있고, 이 매핑은 KST 로컬 날짜 기준이다.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it, vi } from "vitest";

vi.mock("./collectors/_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  return { ...orig, loadEnv: vi.fn() };
});
vi.mock("./notify-telegram.mjs", () => ({ sendTelegram: vi.fn() }));

import {
  DAY_TABLE,
  collectorsDueOn,
  datesToProcess,
  daysBetween,
  describeEntry,
  entriesDueOn,
  isCatchupStale,
  missedDates,
  planEntryRun,
  planRun,
  readLastProcessed,
  writeLastProcessed,
  ymd,
  judgeWorkflowStates,
  checkGithubWorkflowStates,
  buildWorkflowDisabledMessage,
  GH_WORKFLOWS_URL,
  GH_WORKFLOW_STATE_ALLOWLIST,
  nextGhUnknownStreak,
  shouldAlertGhUnknown,
  readGhUnknownStreak,
  writeGhUnknownStreak,
  runGithubWorkflowWatch,
  spawnOptionsFor,
  judgeSpawnResult,
} from "./kosis-local-runner.mjs";
import { NAVER_LAND_ENABLED } from "./collectors/_naver-land.mjs";

/** @param {number} y @param {number} m @param {number} d */
const at = (y, m, d) => new Date(y, m - 1, d);

/**
 * 매일 도는 항목(세션605 — 대기질 측정소 배정 + 3년 평균 재부착). 표 맨 뒤에 있어 그 날의 월간 항목 **뒤에** 붙는다.
 * 날짜별 목록 단언은 이 꼬리까지 맞대 "매일 돈다"를 날마다 같이 확인한다.
 */
const DAILY = ["collect-air-quality.mjs", "air-annual-attach.mjs"];

/** 매일 **맨 앞**에 도는 셋(그집얼마 세션585 — 청약홈 새 단지 등록 → 좌표 받기 → 주소 채우기). 모든 날짜 단언의 머리에 붙는다. */
const HEAD = ["collect-applyhome-seed.mjs", "geocode-missing.mjs", "reverse-geocode.mjs"];

/** 매주 화·금 꼬리(그집얼마 세션570 — 교통 → 편의시설). 대기질 **뒤**라 화·금 날짜 단언은 DAILY 다음에 이것을 붙인다. */
const TUE_FRI = ["transport-tago.mjs", "infra-kakao.mjs"];

describe("collectorsDueOn — 일자 디스패치", () => {
  it("매월 9일은 미분양(unsold) 수집기가 due 다", () => {
    expect(collectorsDueOn(at(2026, 7, 9))).toEqual([...HEAD, "collect-unsold-kosis.mjs", ...DAILY]);
  });

  it("매월 10일은 출산율 + 건축물상세가 due 다", () => {
    // 2026-07-10 = 금요일(그집얼마 세션570 부터 교통·편의시설 꼬리)
    expect(collectorsDueOn(at(2026, 7, 10))).toEqual([
      ...HEAD,
      "collect-fertility-rate.mjs",
      "molit-building-info.mjs",
      ...DAILY,
      ...TUE_FRI,
    ]);
  });

  it("day 항목이 없는 날짜는 매일 항목만 남는다", () => {
    // ⚠️ 세션550 정정: 옛 표본이던 5일은 이제 인구 2종이 차지했다(행 생성자라 KST 6일 → 5일).
    // 그 전 세션525 정정은 3일(응급의료)에서 5일로 옮긴 것이었다 — 빈 날 표본은 이 표가
    // 채워질수록 계속 밀린다.
    // 4일은 어느 `day` 항목도 없고, 2026-07-04 는 토요일이라 `dow` 항목에도 안 걸린다.
    // 세션605: 대기질 2종이 매일(daily)이 되어 이제 "빈 날"은 없다 — 매일 항목만 남는다.
    // 그집얼마 세션585: 매일 항목이 다섯(맨 앞 셋 + 대기질 둘)이 됐다.
    expect(collectorsDueOn(at(2026, 7, 4))).toEqual([...HEAD, ...DAILY]);
  });

  it("분기 수집기(sale-price)는 1·4·7·10월 17일에만 due 다", () => {
    // 세션519: 17일에 공시가격(월간)이 합류했다 — 분기 게이트는 sale-price 에만 걸린다.
    // 2026-07-17 = 금요일(그집얼마 세션570 부터 교통·편의시설 꼬리)
    expect(collectorsDueOn(at(2026, 7, 17))).toEqual([
      ...HEAD,
      "collect-maintenance.mjs",
      "collect-sale-price-index.mjs",
      "collect-housing-price.mjs",
      ...DAILY,
      ...TUE_FRI,
    ]);
    // 비분기 월(6월)의 17일은 관리비 + 공시가격
    expect(collectorsDueOn(at(2026, 6, 17))).toEqual([
      ...HEAD,
      "collect-maintenance.mjs",
      "collect-housing-price.mjs",
      ...DAILY,
    ]);
  });

  it("매핑표는 KOSIS 11종 + MOLIT 5종 + 네이버 개발계획 1종 + data.go.kr 3종 + 행안부 인구 2종 + CSV 1종 + 택지정보 1종 + SGIS 매핑 1종 + 카카오 5종을 전부 커버한다", () => {
    const scripts = [...new Set(DAY_TABLE.map((e) => e.script))].sort();
    expect(scripts).toEqual(
      [
        "collect-avg-income.mjs",
        "collect-fertility-rate.mjs",
        "collect-housing-supply-ratio.mjs",
        "collect-jeonse-price-index.mjs",
        "collect-market-stats.mjs",
        "collect-medical-access.mjs",
        "collect-regional-economy.mjs",
        "collect-sale-price-index.mjs",
        "collect-unsold-kosis.mjs",
        // 세션 501: MOLIT ArchPmsService_v2 폐기 → KOSIS DT_MLTM_666 이전.
        // kosis.kr 이 해외 IP 를 막아 GH yml 을 삭제했으므로 여기 없으면 아예 안 돈다.
        "housing-permits.mjs",
        "migration.mjs",
        // 세션 515: apis.data.go.kr 국토부(1613000) 가 GH 러너를 차단 → GH yml 5개 삭제.
        // 여기 없으면 이 5종은 아예 안 돈다.
        "collect-building-hub.mjs",
        "collect-maintenance.mjs",
        "collect-trades.mjs",
        "molit-building-info.mjs",
        // 세션612: molit-units 는 뺐다 — 네이버 러너(run-naver-local.bat, 월·목) 한 곳에서만 돈다.
        // 세션 517: 네이버 개발계획 크론 편입 — 편입 전까지 어느 스케줄에도 없어 손으로만 돌았다.
        "naver-devplan.mjs",
        // 세션 519: 1613000 만의 문제가 아니었다 — www.data.go.kr(공시가격 CSV)·
        // apis.data.go.kr/B552584(에어코리아)도 해외 IP 를 막는다. GH yml 2개 삭제했으므로
        // 여기 없으면 아예 안 돈다.
        "collect-air-quality.mjs",
        // 세션 561: 위 수집기가 `air_quality` 를 통째로 교체할 때 3년 평균(`annual`)이 날아가면
        // 되돌릴 사람이 없었다(적대검증 🔴). 같은 날(세션605 부터 매일) 이어 붙여 멱등 재부착한다 —
        // 평소엔 "붙일 대상 0곳", 유실이 생긴 회차에만 되살린다.
        "air-annual-attach.mjs",
        "collect-housing-price.mjs",
        // 세션 525: apis.data.go.kr/B552657(국립중앙의료원 응급의료기관)도 해외 IP 차단.
        // GH yml 을 삭제했으므로 여기 없으면 아예 안 돈다.
        "collect-emergency.mjs",
        // 세션 550: 행안부(MOIS) 주민등록 인구 API 도 해외 IP 복불복 차단 → collect-population.yml
        // 삭제. 한 yml 이 두 수집기를 순서대로 돌렸으므로 **둘 다** 여기 있어야 한다.
        "population.mjs",
        "population-sex-age.mjs",
        // 세션 521: 외부 API 를 안 쓰는 유일한 등재분(로컬 CSV 파싱). 옛 판단은 "CSV 가 연 1회
        // 갱신이라 자동화 대상이 없다" 였으나, 채우는 대상인 regions 에는 매월 새 행이 생긴다.
        "collect-crime-safety.mjs",
        // 세션 522: 택지정보시스템 지구단계정보(openapi.jigu.go.kr, 무인증) → dev_plans
        // lh_zone 의 progression_step. GH 워크플로가 없어 여기 없으면 아예 안 돈다.
        "lhzone-status.mjs",
        // 세션 614: SGIS 좌표→행정동 매핑(매주 화요일 `dow: 2`). GH 워크플로가 없어 여기 없으면 아예 안 돈다.
        "sgis-map-emd.mjs",
        // 세션 693(PR-4b): 지자체 단지별 미분양 명단(대구) 평시 반영 — 매월 8일, 9일 KOSIS 앞.
        "collect-unsold-govlist.mjs",
        // 그집얼마 세션570: GitHub 러너의 카카오·버스 파일 연결 끊김 → 교통·편의시설을 매주 화·금 이 러너로(학교는 GitHub 에 남김).
        "transport-tago.mjs",
        "infra-kakao.mjs",
        // 그집얼마 세션585: 같은 까닭으로 청약홈 새 단지 등록·좌표 받기·주소 채우기를 매일 맨 앞에. GH 예약에서 뺐으므로 여기 없으면 아예 안 돈다.
        "collect-applyhome-seed.mjs",
        "geocode-missing.mjs",
        "reverse-geocode.mjs",
      ].sort(),
    );
  });

  it("매핑표의 스크립트 파일이 전부 실재한다 (이름 변경 silent 미실행 차단)", () => {
    for (const e of DAY_TABLE) {
      const p = path.join(process.cwd(), "scripts", "collectors", e.script);
      expect(existsSync(p), `${e.script} 가 scripts/collectors/ 에 없음`).toBe(true);
    }
  });
});

describe("MOLIT 5종 이전 (세션 515)", () => {
  // 세션612: 세대수보정(molit-units)은 6일에서 빠졌다 — 네이버 러너 월·목 한 곳.
  it("매월 6일은 시장통계 → 실거래 순서로 due 다 (실거래가 가장 오래 걸려 마지막 · 세대수보정 없음)", () => {
    expect(collectorsDueOn(at(2026, 9, 6))).toEqual([
      ...HEAD,
      "collect-market-stats.mjs",
      "collect-trades.mjs",
      ...DAILY,
    ]);
  });

  // 세션603: 토요일 건너뛰기 제거 — 한도는 창구별이라 그집얼마 토요일 실거래(RTMS)와 합산되지 않는다.
  it("10일이 토요일이어도 건축물상세가 그날 돈다", () => {
    // 2026-10-10 = 토요일
    expect(collectorsDueOn(at(2026, 10, 10))).toEqual([
      ...HEAD,
      "collect-fertility-rate.mjs",
      "molit-building-info.mjs",
      ...DAILY,
    ]);
  });

  it("11일에는 건축물상세 보충 실행이 없다 (10일에 이미 돌았으므로)", () => {
    // 2026-10-11 = 일요일, 전날 10-10 = 토요일 — 옛 보충 줄이 남아 있으면 두 번 돈다
    expect(collectorsDueOn(at(2026, 10, 11))).toEqual([...HEAD, "housing-permits.mjs", ...DAILY]);
    // 2026-09-11 = 금요일(그집얼마 세션570 부터 교통·편의시설 꼬리)
    expect(collectorsDueOn(at(2026, 9, 11))).toEqual([...HEAD, "housing-permits.mjs", ...DAILY, ...TUE_FRI]);
  });

  it("15일은 관리비 + (분기월에만) 건축HUB 다", () => {
    // 2026-08-15 = 비분기 월
    expect(collectorsDueOn(at(2026, 8, 15))).toEqual([...HEAD, "collect-maintenance.mjs", ...DAILY]);
    // 2026-07-15 = 분기 월(1·4·7·10)
    expect(collectorsDueOn(at(2026, 7, 15))).toEqual([
      ...HEAD,
      "collect-maintenance.mjs",
      "collect-building-hub.mjs",
      ...DAILY,
    ]);
  });

  it("16~19일도 관리비가 due 다 (5일 연속 배치 = 옛 cron '0 6 15-19' 설계)", () => {
    for (const d of [16, 17, 18, 19]) {
      expect(collectorsDueOn(at(2026, 8, d)), `${d}일`).toContain("collect-maintenance.mjs");
    }
  });

  // 세션589 R3: --limit=600 → 300 + --budget-min=40. K-apt 간격이 1.5초가 되어 단지당 ~6콜 = 약 9초,
  // 300곳도 40분 안에 다 못 돈다 — 05:30 시작이면 06:10 전에 스스로 끝나 그집얼마 06:20 K-apt 회차와 안 겹친다.
  it("관리비 5회차 전부 --limit=300 --budget-min=40 을 넘긴다 (인자가 빠지면 전 대상이 몰리고 그집얼마 06:20 창을 침범)", () => {
    const rows = DAY_TABLE.filter((e) => e.script === "collect-maintenance.mjs");
    expect(rows.map((e) => e.day)).toEqual([15, 16, 17, 18, 19]);
    for (const r of rows) expect(r.args).toEqual(["--limit=300", "--budget-min=40"]);
  });

  // 그집얼마 세션585: 그 앞에 매일 세 항목(상한 합 14분)이 생겼다 — 그집얼마 06:20 창은 수집기의 창 검사가 막는다(순서 전제가 아니다).
  it("관리비 앞에는 매일 맨 앞 셋뿐이다 — 그날 날짜 항목 가운데 첫째", () => {
    for (const d of [15, 16, 17, 18, 19]) {
      const first = DAY_TABLE.find((e) => e.day === d);
      expect(first?.script, `${d}일`).toBe("collect-maintenance.mjs");
      expect(collectorsDueOn(at(2026, 8, d)).slice(0, HEAD.length + 1), `${d}일`).toEqual([...HEAD, "collect-maintenance.mjs"]);
    }
  });

  it("main 배선이 entry.args 를 spawn 인자에 싣는다 (표의 args 가드만으론 배선 삭제가 초록 — 뮤테이션 실증)", () => {
    const src = readFileSync(new URL("./kosis-local-runner.mjs", import.meta.url), "utf8");
    // 좌변까지 고정해 호출부만 매칭 — 선언·주석 오탐 차단. 세션696 B3: 인자 조립이 planEntryRun 으로 옮겨 갔다
    //   (main 이 plan.args 로 spawn 하는지는 아래 「러너 --dry-run 이면 govlist …」 시험이 지킨다)
    expect(src).toMatch(/return \{ args: \[scriptPath, \.\.\.\(entry\.args \?\? \[\]\),/);
  });

  it("--list 출력에 게이트가 사람이 읽는 형태로 붙는다", () => {
    /** @param {number} day @param {string} script */
    const byDay = (day, script) => {
      const e = DAY_TABLE.find((x) => x.day === day && x.script === script);
      expect(e, `${day}일 ${script} 항목이 매핑표에 없음`).toBeTruthy();
      return describeEntry(/** @type {(typeof DAY_TABLE)[number]} */ (e));
    };
    expect(byDay(10, "molit-building-info.mjs")).toBe("매월 10일: molit-building-info.mjs");
    expect(byDay(15, "collect-maintenance.mjs")).toBe(
      "매월 15일: collect-maintenance.mjs --limit=300 --budget-min=40",
    );
    expect(byDay(15, "collect-building-hub.mjs")).toBe(
      "매월 15일 (1·4·7·10월만): collect-building-hub.mjs",
    );
  });
});

describe("data.go.kr 2종 이전 (세션 519)", () => {
  // ⚠️ GH cron 을 이식할 때 가장 쉬운 실수 = UTC 숫자를 그대로 베끼는 것.
  // 옛 cron `0 22 16 * *`(UTC 16일 22시)은 KST 로 **17일** 07시다. 16일에 두면 하루 당겨진다.
  it("공시가격은 매월 17일에 due 다 (옛 cron 은 UTC 16일 = KST 17일)", () => {
    expect(collectorsDueOn(at(2026, 9, 17))).toContain("collect-housing-price.mjs");
    expect(collectorsDueOn(at(2026, 9, 16))).not.toContain("collect-housing-price.mjs");
  });

  // 세션605(사장님 결정 2026-10-06 "새 단지 공백 7~14일 → 하루"): 매주 화요일 → 매일.
  it("대기질 2종은 요일·날짜와 무관하게 매일 due 다 (세션605)", () => {
    // 2026-10-05 월 · 10-07 수 · 10-08 목 · 10-09 금 · 10-13 화 · 10-31(월말, 토)
    for (const [m, d] of [
      [10, 5],
      [10, 7],
      [10, 8],
      [10, 9],
      [10, 13],
      [10, 31],
    ]) {
      const due = collectorsDueOn(at(2026, m, d));
      expect(due, `${m}/${d}`).toContain("collect-air-quality.mjs");
      expect(due, `${m}/${d}`).toContain("air-annual-attach.mjs");
    }
  });

  // 세션605 보완: entriesDueOn 은 daily 를 먼저 보므로 daily+dow 를 같이 적으면 dow 가 조용히 무시된다.
  it("DAY_TABLE 의 어떤 항목도 daily 와 dow/day 를 같이 갖지 않는다 (배타)", () => {
    const mixed = DAY_TABLE.filter((e) => e.daily === true && (e.dow !== undefined || e.day !== undefined));
    expect(mixed.map((e) => e.script), "daily 와 dow/day 를 같이 가진 항목").toEqual([]);
  });

  it("대기질 2종은 매핑표에 daily 로 한 줄씩만 있고 dow·day 가 없다", () => {
    for (const s of DAILY) {
      const rows = DAY_TABLE.filter((e) => e.script === s);
      expect(rows, `${s} 는 1줄이어야 한다`).toHaveLength(1);
      expect(rows[0].daily, s).toBe(true);
      expect(rows[0].dow, s).toBeUndefined();
      expect(rows[0].day, s).toBeUndefined();
    }
  });

  // 회귀: daily 분기가 dow/day 항목까지 매일 돌리면 안 된다(10일 출산율이 매일 돌면 쿼터만 탄다).
  it("daily 가 없는 day 항목은 매일 돌지 않는다", () => {
    expect(collectorsDueOn(at(2026, 10, 10))).toContain("collect-fertility-rate.mjs");
    expect(collectorsDueOn(at(2026, 10, 7))).not.toContain("collect-fertility-rate.mjs");
  });

  it("--list 는 매일 항목을 '매일' 로 표기한다", () => {
    const air = DAY_TABLE.find((e) => e.script === "collect-air-quality.mjs");
    expect(air, "대기질 항목이 매핑표에 없음").toBeTruthy();
    expect(describeEntry(/** @type {any} */ (air))).toBe("매일: collect-air-quality.mjs --station-only");
    const attach = DAY_TABLE.find((e) => e.script === "air-annual-attach.mjs");
    expect(describeEntry(/** @type {any} */ (attach))).toBe("매일: air-annual-attach.mjs --apply");
  });

  // 세션603(사장님 결정 "대기질 실시간 멈춤"): 측정소 배정만. 인자가 빠지면 실시간 17회 호출이 되살아나고
  // 주 1회 값이 다시 "오늘 대기질"로 저장된다. 3년 평균 재부착은 같은 날(매일) 수집기 **뒤**에 있어야 한다.
  it("대기질은 --station-only 로 돈다 · air-annual-attach 는 --apply 그대로 · attach 가 air 뒤 (세션603·605)", () => {
    const air = DAY_TABLE.find((e) => e.script === "collect-air-quality.mjs");
    expect(air?.args).toEqual(["--station-only"]);
    const attach = DAY_TABLE.find((e) => e.script === "air-annual-attach.mjs");
    expect(attach?.args).toEqual(["--apply"]);
    expect(attach?.daily).toBe(true);
    expect(air?.daily).toBe(true);
    const iAir = DAY_TABLE.findIndex((e) => e.script === "collect-air-quality.mjs");
    const iAttach = DAY_TABLE.findIndex((e) => e.script === "air-annual-attach.mjs");
    expect(iAttach, "attach 가 air 보다 앞이면 유실을 되살리지 못한다").toBeGreaterThan(iAir);
  });

  // 로컬 러너로 옮긴 수집기는 GH run 이 없어 monitor ①③ 대상에서 빠진다 →
  // collector_runs 신선도(⑤)가 유일한 "안 돌면 알림" 이다. 등재를 잊으면 조용히 죽는다.
  it("옮긴 2종이 monitor ⑤ EXTERNAL_API_COLLECTORS 에 등재돼 있다", () => {
    const src = readFileSync(path.join(process.cwd(), "scripts", "monitor-collectors.mjs"), "utf8");
    for (const name of ["housing-price", "air-quality"]) {
      // 문자열 포함 검사 — 정규식은 백슬래시가 한 겹 벗겨져 `\s` 가 `s` 로 죽는 사고가 났다.
      expect(src, `${name} 가 EXTERNAL_API_COLLECTORS 에 없음`).toContain(`collector: "${name}"`);
    }
  });

  // 워크플로를 지웠는데 표에만 남거나, 표에 넣었는데 워크플로가 살아 있으면 이중 실행이 된다.
  it("옮긴 2종의 GH 워크플로가 삭제돼 있다 (이중 실행 방지)", () => {
    for (const f of ["collect-air-quality.yml", "collect-housing-price.yml"]) {
      const p = path.join(process.cwd(), ".github", "workflows", f);
      expect(existsSync(p), `${f} 가 아직 있다 — 로컬 러너와 이중 실행된다`).toBe(false);
    }
  });
});

describe("응급의료 이전 (세션 525)", () => {
  const SCRIPT = "collect-emergency.mjs";

  // ⚠️ GH cron 이식에서 가장 쉬운 실수 = UTC 숫자를 그대로 베끼는 것(세션519 가 같은 자리에서 겪음).
  // 옛 cron `0 16 2 * *`(UTC 2일 16:00)은 KST 로 **3일** 01:00 이다. 2일에 두면 하루 당겨진다.
  it("응급의료는 매월 3일에 due 다 (옛 cron 은 UTC 2일 = KST 3일)", () => {
    expect(collectorsDueOn(at(2026, 9, 3))).toContain(SCRIPT);
    expect(collectorsDueOn(at(2026, 9, 2))).not.toContain(SCRIPT);
  });

  it("3일에는 응급의료만 due 다 (2일 housing-supply 와 겹치지 않는다)", () => {
    expect(collectorsDueOn(at(2026, 9, 3))).toEqual([...HEAD, SCRIPT, ...DAILY]);
    expect(collectorsDueOn(at(2026, 9, 2))).toEqual([...HEAD, "collect-housing-supply-ratio.mjs", ...DAILY]);
  });

  it("매핑표에 매월 3일 1회로만 있다 (중복 등재는 가드를 무력화한다 — 세션519 실증)", () => {
    const rows = DAY_TABLE.filter((e) => e.script === SCRIPT);
    expect(rows.map((e) => e.day), "매월 3일 1회여야 한다").toEqual([3]);
    expect(rows[0]?.args, "GH yml 은 dry_run 외 고정 인자를 넘기지 않았다").toBeUndefined();
  });

  it("--list 는 '매월 3일' 로 표기한다", () => {
    const e = DAY_TABLE.find((x) => x.script === SCRIPT);
    expect(e, "응급의료 항목이 매핑표에 없음").toBeTruthy();
    expect(describeEntry(/** @type {(typeof DAY_TABLE)[number]} */ (e))).toBe(
      "매월 3일: collect-emergency.mjs",
    );
  });

  // 로컬 러너로 옮긴 수집기는 GH run 이 없어 monitor ①③ 대상에서 빠진다 →
  // collector_runs 신선도(⑤)가 유일한 "안 돌면 알림" 이다. 등재를 잊으면 조용히 죽는다.
  // ⚠️ 라벨은 파일명이 아니라 recordCollectorRun 첫 인자(PHASE="emergency")다.
  it("monitor ⑤ EXTERNAL_API_COLLECTORS 에 `emergency` 로 등재돼 있다", () => {
    const src = readFileSync(path.join(process.cwd(), "scripts", "monitor-collectors.mjs"), "utf8");
    // 문자열 포함 검사 — 정규식은 백슬래시가 한 겹 벗겨져 `\s` 가 `s` 로 죽는 사고가 났다(세션519).
    expect(src, "emergency 가 EXTERNAL_API_COLLECTORS 에 없음").toContain('collector: "emergency"');
  });

  it("GH 워크플로가 삭제돼 있다 (이중 실행 방지)", () => {
    const p = path.join(process.cwd(), ".github", "workflows", "collect-emergency.yml");
    expect(existsSync(p), "collect-emergency.yml 이 아직 있다 — 로컬 러너와 이중 실행된다").toBe(
      false,
    );
  });

  // 워크플로를 지웠는데 monitor.yml 의 workflow_run 목록에 이름이 남으면 ③ 이 매일
  // "실행 기록이 한 번도 없음" 거짓 경보를 낸다(세션519 가 Housing Permits 에서 실제로 겪음).
  it("monitor-collectors.yml workflow_run 목록에서도 이름이 빠져 있다", () => {
    const yml = readFileSync(
      path.join(process.cwd(), ".github", "workflows", "monitor-collectors.yml"),
      "utf8",
    );
    // 주석으로 남긴 사유 줄(`# ... "Emergency ..."`)은 목록 항목이 아니므로 `- "..."` 형태만 본다.
    expect(yml, "workflow_run 목록에 이름이 남아 매일 거짓 경보가 난다").not.toMatch(
      /^\s*-\s*"Emergency Medical Facilities Collection"\s*$/m,
    );
  });
});

describe("행안부 인구 2종 이전 (세션 550)", () => {
  const POP = "population.mjs";
  const SEX_AGE = "population-sex-age.mjs";

  // ⚠️ 이 건은 다른 이전과 **의도적으로 다르다**. 옛 cron `0 20 5 * *`(UTC 5일 20:00)은
  // KST 로 **6일** 05:00 인데, 6일이 아니라 **5일**에 둔다.
  // 사유 = population 이 `regions` 의 **행 생성자**(매월 새 recorded_at 행 INSERT)라
  // 후행 채움자보다 먼저 돌아야 하기 때문이다([[regions-multicollector-recorded-at-lag]]).
  // 대상 월은 `new Date(now.getFullYear(), now.getMonth() - 2, 1)` 로 정해져 **일(day)을
  // 아예 안 보므로**(population.mjs:589 / population-sex-age.mjs:238) 5일과 6일은 같은 달이다.
  it("인구 2종은 매월 5일에, yml 이 돌리던 순서(인구 → 성별·연령) 그대로 due 다", () => {
    expect(collectorsDueOn(at(2026, 9, 5))).toEqual([...HEAD, POP, SEX_AGE, ...DAILY]);
    // 옛 cron 의 KST 날짜였던 6일에는 없다 — 있으면 하루 늦어 행 생성자가 후행보다 뒤로 간다.
    expect(collectorsDueOn(at(2026, 9, 6))).not.toContain(POP);
    expect(collectorsDueOn(at(2026, 9, 6))).not.toContain(SEX_AGE);
  });

  // 선후행은 이 저장소가 세션391 에 실제로 겪은 사고다(netMigration 17 시도 NULL, 808단지 -10점).
  // ⚠️ 경계를 **표에서 읽어 비교하면** 표가 통째로 밀려도 통과한다([[guards-must-be-mutation-tested]]
  //    §"표에서 읽는 가드"). 그래서 일자를 리터럴로 못 박는다.
  it("행 생성자(5) < market-stats(6) < migration(7) < crime-safety(8) — 일자를 리터럴로 못 박는다", () => {
    const dayOf = (/** @type {string} */ s) => DAY_TABLE.filter((e) => e.script === s).map((e) => e.day);
    expect(dayOf(POP)).toEqual([5]);
    expect(dayOf(SEX_AGE)).toEqual([5]);
    expect(dayOf("collect-market-stats.mjs")).toEqual([6]);
    expect(dayOf("migration.mjs")).toEqual([7]);
    expect(dayOf("collect-crime-safety.mjs")).toEqual([8]);
  });

  // 세션693 PR-4b: 지자체 명단은 9일 KOSIS **앞**(그 달 명단을 KOSIS 가 존중) · 출처는 대구만(👤 D2 — 충남 6월분 제외).
  it("지자체 명단(govlist)은 매월 8일 한 줄 · crime-safety 다음 차례 · 인자 --apply --source=daegu · KOSIS 미분양은 9일", () => {
    const rows = DAY_TABLE.filter((e) => e.script === "collect-unsold-govlist.mjs");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({ day: 8, script: "collect-unsold-govlist.mjs", args: ["--apply", "--source=daegu"], noDryRun: true });
    expect(DAY_TABLE.filter((e) => e.script === "collect-unsold-kosis.mjs").map((e) => e.day)).toEqual([9]);
    expect(collectorsDueOn(at(2026, 11, 8))).toEqual([...HEAD, "collect-crime-safety.mjs", "collect-unsold-govlist.mjs", ...DAILY]); // 11/08 = 일요일(화요일 SGIS 안 낌)
  });

  // 세션696 B3(BACKLOG 442 adv🟡6 · 메인 판정 (나)): 러너 --dry-run 을 덧붙이면 govlist 수집기가 인자 오류(--apply 와 동시 금지 · --impact-out 필수)로 exit 1 이었다.
  it("러너 --dry-run 이면 govlist 항목은 부르지 않고 「--dry-run 미지원 — 건너뜀」 로그만 · 평시엔 그대로 · 다른 항목은 --dry-run 을 덧붙인다", () => {
    const gov = /** @type {(typeof DAY_TABLE)[number]} */ (DAY_TABLE.find((e) => e.script === "collect-unsold-govlist.mjs"));
    const crime = /** @type {(typeof DAY_TABLE)[number]} */ (DAY_TABLE.find((e) => e.script === "collect-crime-safety.mjs"));
    const dry = planEntryRun(gov, "/x/collect-unsold-govlist.mjs", true);
    expect(dry).toEqual({ skip: "⏭ collect-unsold-govlist.mjs — --dry-run 미지원 — 건너뜀(미리보기는 수집기 단독 --dry-run --impact-out=<경로>)" });
    expect(planEntryRun(gov, "/x/collect-unsold-govlist.mjs", false)).toEqual({ args: ["/x/collect-unsold-govlist.mjs", "--apply", "--source=daegu"] });
    expect(planEntryRun(crime, "/x/collect-crime-safety.mjs", true)).toEqual({ args: ["/x/collect-crime-safety.mjs", "--dry-run"] });
    // 이 표식이 붙은 항목은 govlist + 카카오 수집기 매일 3줄(그집얼마 세션585)·화·금 4줄(그집얼마 세션570)뿐(다른 항목의 --dry-run 시험 경로는 그대로)
    expect(DAY_TABLE.filter((e) => e.noDryRun === true).map((e) => e.script)).toEqual([
      ...HEAD,
      "collect-unsold-govlist.mjs",
      "transport-tago.mjs",
      "infra-kakao.mjs",
      "transport-tago.mjs",
      "infra-kakao.mjs",
    ]);
    // 배선 — main 이 이 판정으로 부르고, 건너뜀이면 spawn 없이 다음 항목으로(실패 목록에 안 들어감)
    const src = readFileSync(new URL("./kosis-local-runner.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(src).toMatch(/const plan = planEntryRun\(entry, scriptPath, dryRun\);\n\s+if \("skip" in plan\) \{\n\s+log\(PHASE, plan\.skip\);\n\s+continue;\n\s+\}/);
    expect(src).toMatch(/const res = spawnSync\(process\.execPath, plan\.args, /);
  });

  it("네이버 매물 창구 스위치: 꺼짐이면 naver-devplan 만 건너뛰고(실패 아님), 켜짐이면 옛 인자 그대로 — 21일 lhzone 은 무관", () => {
    const naver = DAY_TABLE.filter((e) => e.needsNaverLand === true);
    expect(naver.map((e) => e.script)).toEqual(["naver-devplan.mjs"]);
    const off = planEntryRun(naver[0], "/x/naver-devplan.mjs", false, false);
    expect(off).toEqual({ skip: "⏭ naver-devplan.mjs — 네이버 매물 창구 수집 꺼짐 — 건너뜀(켜는 법 = scripts/collectors/_naver-land.mjs)" });
    expect(planEntryRun(naver[0], "/x/naver-devplan.mjs", false, true)).toEqual({ args: ["/x/naver-devplan.mjs", "--kinds=road,rail,station,jigu"] });
    expect("skip" in planEntryRun(naver[0], "/x/naver-devplan.mjs", false), "인자를 안 주면 스위치 값을 따른다").toBe(!NAVER_LAND_ENABLED);
    const lhzone = /** @type {(typeof DAY_TABLE)[number]} */ (DAY_TABLE.find((e) => e.script === "lhzone-status.mjs"));
    expect(planEntryRun(lhzone, "/x/lhzone-status.mjs", false, false)).toEqual({ args: ["/x/lhzone-status.mjs"] });
  });

  it("6일은 market-stats → trades 순서 그대로다 (인구가 끼어들지 않았다 · molit-units 는 세션612 에 뺐다)", () => {
    expect(collectorsDueOn(at(2026, 9, 6))).toEqual([
      ...HEAD,
      "collect-market-stats.mjs",
      "collect-trades.mjs",
      ...DAILY,
    ]);
  });

  it("매핑표에 각각 매월 5일 1회로만 있다 (중복 등재는 가드를 무력화한다 — 세션519 실증)", () => {
    for (const s of [POP, SEX_AGE]) {
      const rows = DAY_TABLE.filter((e) => e.script === s);
      expect(rows.map((e) => e.day), `${s} 는 매월 5일 1회여야 한다`).toEqual([5]);
      expect(rows[0]?.args, "옛 GH yml 은 dry_run 입력 외 고정 인자를 넘기지 않았다").toBeUndefined();
    }
  });

  it("--list 는 '매월 5일' 로 표기한다", () => {
    for (const s of [POP, SEX_AGE]) {
      const e = DAY_TABLE.find((x) => x.script === s);
      expect(e, `${s} 항목이 매핑표에 없음`).toBeTruthy();
      expect(describeEntry(/** @type {(typeof DAY_TABLE)[number]} */ (e))).toBe(`매월 5일: ${s}`);
    }
  });

  // 로컬 러너로 옮긴 수집기는 GH run 이 없어 monitor ①③ 대상에서 빠진다 →
  // collector_runs 신선도(⑤)가 유일한 "안 돌면 알림" 이다. 등재를 잊으면 조용히 죽는다.
  // ⚠️ 라벨은 파일명이 아니라 recordCollectorRun 첫 인자다(세션 439 드리프트 사고 답습).
  it("monitor ⑤ EXTERNAL_API_COLLECTORS 에 `population`·`population-sex-age` 둘 다 등재돼 있다", () => {
    const src = readFileSync(path.join(process.cwd(), "scripts", "monitor-collectors.mjs"), "utf8");
    // 문자열 포함 검사 — 정규식은 백슬래시가 한 겹 벗겨져 `\s` 가 `s` 로 죽는 사고가 났다(세션519).
    expect(src, "population 이 EXTERNAL_API_COLLECTORS 에 없음").toContain('collector: "population"');
    expect(src, "population-sex-age 가 EXTERNAL_API_COLLECTORS 에 없음").toContain(
      'collector: "population-sex-age"',
    );
  });

  it("GH 워크플로가 삭제돼 있다 (이중 실행 방지)", () => {
    const p = path.join(process.cwd(), ".github", "workflows", "collect-population.yml");
    expect(existsSync(p), "collect-population.yml 이 아직 있다 — 로컬 러너와 이중 실행된다").toBe(
      false,
    );
  });

  // 워크플로를 지웠는데 monitor.yml 의 workflow_run 목록에 이름이 남으면 ③ 이 매일
  // "실행 기록이 한 번도 없음" 거짓 경보를 낸다(세션519 가 Housing Permits 에서 실제로 겪음).
  it("monitor-collectors.yml workflow_run 목록에서도 이름이 빠져 있다", () => {
    const yml = readFileSync(
      path.join(process.cwd(), ".github", "workflows", "monitor-collectors.yml"),
      "utf8",
    );
    // 주석으로 남긴 사유 줄(`# ... "Population ..."`)은 목록 항목이 아니므로 `- "..."` 형태만 본다.
    expect(yml, "workflow_run 목록에 이름이 남아 매일 거짓 경보가 난다").not.toMatch(
      /^\s*-\s*"Population Data Collection"\s*$/m,
    );
  });
});

describe("교통·편의시설 집 PC 이전 (그집얼마 세션570)", () => {
  const TRANSPORT = "transport-tago.mjs";
  const INFRA = "infra-kakao.mjs";

  // 옛 cron `30 20 * * 1,4` = UTC 월·목 20:30 = **KST 화·금** 05:30. 숫자 1·4 를 그대로 베끼면 월·목이 된다.
  it("화요일엔 SGIS → 대기질 2종 → 교통 → 편의시설 순서 그대로 due 다 (매일 대기질 **뒤**)", () => {
    // 2026-12-22 = 화요일(어느 day 항목도 없는 날)
    expect(collectorsDueOn(at(2026, 12, 22))).toEqual([...HEAD, "sgis-map-emd.mjs", ...DAILY, TRANSPORT, INFRA]);
  });

  it("금요일엔 대기질 2종 → 교통 → 편의시설 순서로 due 다", () => {
    // 2026-12-25 = 금요일 — 첫 목표 회차
    expect(collectorsDueOn(at(2026, 12, 25))).toEqual([...HEAD, ...DAILY, TRANSPORT, INFRA]);
  });

  it("월·수·목·토·일엔 교통·편의시설이 없다", () => {
    // 2026-12-21 월 · 12-23 수 · 12-24 목 · 12-26 토 · 12-27 일
    for (const d of [21, 23, 24, 26, 27]) {
      const due = collectorsDueOn(at(2026, 12, d));
      expect(due, `12/${d}`).not.toContain(TRANSPORT);
      expect(due, `12/${d}`).not.toContain(INFRA);
    }
    expect(collectorsDueOn(at(2026, 12, 23))).toEqual([...HEAD, ...DAILY]);
  });

  it("학교(schools-neis)는 러너 표에 없다 — 집 PC 에 학교알리미 열쇠가 없어 GitHub 에 남긴다", () => {
    expect(DAY_TABLE.some((e) => e.script.startsWith("schools-"))).toBe(false);
    expect(collectorsDueOn(at(2026, 12, 22))).not.toContain("schools-neis.mjs");
    expect(collectorsDueOn(at(2026, 12, 25))).not.toContain("schools-neis.mjs");
  });

  it("표에 각각 화(2)·금(5) 두 줄 · day/daily 없음 · 편의시설은 인자 없음(옛 yml 그대로) · 둘 다 noDryRun", () => {
    for (const s of [TRANSPORT, INFRA]) {
      const rows = DAY_TABLE.filter((e) => e.script === s);
      expect(rows.map((e) => e.dow), s).toEqual([2, 5]);
      for (const r of rows) {
        expect(r.day, s).toBeUndefined();
        expect(r.daily, s).toBeUndefined();
        expect(r.noDryRun, s).toBe(true);
      }
    }
    for (const r of DAY_TABLE.filter((e) => e.script === INFRA)) expect(r.args, INFRA).toBeUndefined();
  });

  // 수집기 기본 예산 180분(transport-tago.mjs DEFAULT_BUDGET_MIN — 옛 GitHub job 240분 기준)은 러너 한도 2시간보다 길다.
  //   인자가 빠지면 느린 날 교통 하나가 한도를 다 먹어 편의시설·실패 알림·마지막 처리일 기록이 다 안 남을 수 있다.
  it("교통 두 줄은 --budget-min=30 을 넘긴다 (러너 한도 2시간 안에서 스스로 멈춤)", () => {
    const rows = DAY_TABLE.filter((e) => e.script === TRANSPORT);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.args, `dow ${r.dow}`).toEqual(["--budget-min=30"]);
  });

  // 표 맨 끝 = 러너 한도 2시간을 넘겨도 앞 항목(관리비·대기질 등)은 이미 끝나 있다(그집얼마 세션569 맹점 검사 ★2).
  it("네 줄은 표 맨 끝 · 대기질 재부착보다 뒤 · 같은 요일에선 교통이 편의시설보다 앞", () => {
    const iAttach = DAY_TABLE.findIndex((e) => e.script === "air-annual-attach.mjs");
    const tail = DAY_TABLE.slice(iAttach + 1);
    expect(tail.map((e) => `${e.dow}:${e.script}`)).toEqual([
      `2:${TRANSPORT}`,
      `2:${INFRA}`,
      `5:${TRANSPORT}`,
      `5:${INFRA}`,
    ]);
  });

  it("관리비와 겹치는 날(2027-01-15 금 · 01-19 화)도 관리비가 매일 맨 앞 셋 바로 다음 · 교통·편의시설은 맨 뒤", () => {
    expect(collectorsDueOn(at(2027, 1, 15))).toEqual([
      ...HEAD,
      "collect-maintenance.mjs",
      "collect-building-hub.mjs",
      ...DAILY,
      TRANSPORT,
      INFRA,
    ]);
    expect(collectorsDueOn(at(2027, 1, 19))).toEqual([
      ...HEAD,
      "collect-maintenance.mjs",
      "sgis-map-emd.mjs",
      ...DAILY,
      TRANSPORT,
      INFRA,
    ]);
  });

  // 두 수집기의 --dry-run 은 DB 쓰기만 멈추고 카카오는 실제로 부른다(transport-tago.mjs 지하철·IC·KTX 호출 뒤 save · infra-kakao.mjs 머리 주석).
  it("러너 --dry-run 이면 부르지 않고 카카오 사유로 건너뜀 · 평시엔 교통은 예산 인자, 편의시설은 인자 없이", () => {
    for (const [s, extra] of /** @type {Array<[string, string[]]>} */ ([[TRANSPORT, ["--budget-min=30"]], [INFRA, []]])) {
      const e = /** @type {(typeof DAY_TABLE)[number]} */ (DAY_TABLE.find((x) => x.script === s));
      const dry = planEntryRun(e, `/x/${s}`, true);
      expect(dry, s).toEqual({ skip: `⏭ ${s} — 수집기 --dry-run 도 카카오를 실제로 부름 — 건너뜀(미리보기는 수집기 단독 --dry-run · 카카오 호출 수 주의)` });
      expect(planEntryRun(e, `/x/${s}`, false), s).toEqual({ args: [`/x/${s}`, ...extra] });
    }
  });

  // 검사 rv1 🟠: 편의시설은 예산이 없어 카카오가 HTTP 오류를 오래 내면 수 시간 — 러너 한도 2시간에 잘리면 실패 알림·마지막 처리일이 안 남는다.
  it("강제 시간 상한 칸 — 교통 35분(예산 30 + 마무리) · 편의시설 20분 · 새 단지 등록 7분 · 좌표 5분 · 주소 2분 · 다른 항목엔 없음", () => {
    for (const r of DAY_TABLE.filter((e) => e.script === TRANSPORT)) expect(r.timeoutMin, `교통 dow ${r.dow}`).toBe(35);
    for (const r of DAY_TABLE.filter((e) => e.script === INFRA)) expect(r.timeoutMin, `편의시설 dow ${r.dow}`).toBe(20);
    const others = DAY_TABLE.filter((e) => e.script !== TRANSPORT && e.script !== INFRA && e.timeoutMin !== undefined);
    expect(others.map((e) => [e.script, e.timeoutMin]), "시간 상한은 카카오 다섯 수집기에만").toEqual([[HEAD[0], 7], [HEAD[1], 5], [HEAD[2], 2]]);
  });

  it("실거래 날(6일)과 분기 건축물대장 날(15일)을 뺀 날의 최악 합 = 119분 — 그 두 날은 러너 한도 120분을 넘을 수 있어 이 셈에 없다", () => {
    // 센 날 = 화요일과 관리비 날이 겹친 날(2027-01-19)의 상한을 **표에서** 더한 것 + 상한 없는 것의 예산·추정(관리비 40 · 대기질 ≈5 · SGIS ≈5).
    //   러너 한도(맥미니 실행 껍데기 7200초 = 120분) 안이어야 끝의 실패 알림·마지막 처리일 기록이 남는다.
    const caps = entriesDueOn(at(2027, 1, 19)).reduce((sum, e) => sum + (e.timeoutMin ?? 0), 0);
    expect(caps).toBe(7 + 5 + 2 + 35 + 20);
    expect(caps + 40 + 5 + 5, "6일·분기 15일을 뺀 날의 최악 합(분)").toBe(119);
    expect(caps + 40 + 5 + 5).toBeLessThan(120);
    // 위 40·5·5 가 센 것이 그날 상한 없는 항목 전부다 — 오래 걸리는 것이 이날에 더 붙으면 119 가 거짓이 된다.
    const uncapped = (/** @type {Date} */ d) => entriesDueOn(d).filter((e) => e.timeoutMin === undefined).map((e) => e.script);
    expect(uncapped(at(2027, 1, 19))).toEqual(["collect-maintenance.mjs", "sgis-map-emd.mjs", ...DAILY]);
    // 뺀 두 날 = 상한 없는 긴 수집이 도는 날(실거래 기록 20~130분·예산 150분 · 건축물대장 기록 53~60분). 1년을 훑어 다른 날엔 안 도는 것까지 본다.
    /** @type {string[]} */
    const longDays = [];
    for (let i = 0; i < 365; i++) {
      const d = new Date(2027, 0, 1 + i);
      if (uncapped(d).some((s) => s === "collect-trades.mjs" || s === "collect-building-hub.mjs")) longDays.push(ymd(d));
    }
    const sixth = Array.from({ length: 12 }, (_, m) => ymd(new Date(2027, m, 6)));
    expect(longDays).toEqual([...sixth, "2027-01-15", "2027-04-15", "2027-07-15", "2027-10-15"].sort());
  });

  it("spawnSync 옵션 — 상한 있는 항목만 timeout(ms)·SIGKILL, 나머지는 옛 옵션 그대로", () => {
    const t = /** @type {(typeof DAY_TABLE)[number]} */ (DAY_TABLE.find((e) => e.script === TRANSPORT));
    const i = /** @type {(typeof DAY_TABLE)[number]} */ (DAY_TABLE.find((e) => e.script === INFRA));
    expect(spawnOptionsFor(t)).toEqual({ stdio: "inherit", timeout: 35 * 60_000, killSignal: "SIGKILL" });
    expect(spawnOptionsFor(i)).toEqual({ stdio: "inherit", timeout: 20 * 60_000, killSignal: "SIGKILL" });
    for (const e of DAY_TABLE.filter((x) => x.timeoutMin === undefined)) expect(spawnOptionsFor(e), e.script).toEqual({ stdio: "inherit" });
  });

  // 진짜 자식 프로세스로 잰다 — 가짜 수집기(30초 잠듦)를 0.3초 상한으로 돌리면 Node 가 끊고(ETIMEDOUT) 러너는 실패로 센다.
  //   PC 가 바쁘면 프로세스 띄우기만 몇 초라 시험 한도 90초(기본 5초에서 두 번 헛빨강 — 그집얼마 세션570). 뜻(다 기다리지 않고 끊는다)은 그대로.
  it("시간 초과 = 실패 (가짜 수집기 · 카카오 호출 0) · 정상 종료·exit 3 판정은 옛 그대로", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "kosis-timeout-"));
    try {
      const slow = path.join(dir, "slow.mjs");
      writeFileSync(slow, "setTimeout(() => process.exit(0), 30000);\n", "utf8");
      const quick = path.join(dir, "quick.mjs");
      writeFileSync(quick, "process.exit(0);\n", "utf8");
      const bad = path.join(dir, "bad.mjs");
      writeFileSync(bad, "process.exit(3);\n", "utf8");
      const tiny = { dow: 2, script: "slow.mjs", timeoutMin: 0.005 }; // 0.3초
      const t0 = Date.now();
      const res = spawnSync(process.execPath, [slow], spawnOptionsFor(tiny));
      expect(Date.now() - t0, "상한에서 끊겨야 한다(30초를 다 기다리면 상한이 안 걸린 것)").toBeLessThan(25_000);
      const v = judgeSpawnResult(res, tiny.timeoutMin);
      expect(v.failed).toBe(true);
      expect(v.detail).toContain("시간 상한 0.005분 초과로 끊음");
      const plain = { day: 1, script: "x.mjs" };
      expect(judgeSpawnResult(spawnSync(process.execPath, [quick], spawnOptionsFor(plain)))).toEqual({ failed: false, detail: "exit 0" });
      expect(judgeSpawnResult(spawnSync(process.execPath, [bad], spawnOptionsFor(plain)))).toEqual({ failed: true, detail: "exit 3" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it("main 배선 — 항목별 옵션으로 spawn 하고, 판정이 실패면 실패 목록에 넣는다(알림·마지막 처리일 기록은 루프 뒤)", () => {
    const src = readFileSync(new URL("./kosis-local-runner.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(src).toMatch(/const res = spawnSync\(process\.execPath, plan\.args, spawnOptionsFor\(entry\)\);\n\s+const verdict = judgeSpawnResult\(res, entry\.timeoutMin\);\n\s+if \(verdict\.failed\) \{\n\s+failures\.push\(script\);/);
  });

  it("--list 는 '매주 화요일'·'매주 금요일' 로 표기한다", () => {
    const lines = DAY_TABLE.filter((e) => e.script === TRANSPORT || e.script === INFRA).map((e) => describeEntry(e));
    expect(lines).toEqual([
      `매주 화요일: ${TRANSPORT} --budget-min=30`,
      `매주 화요일: ${INFRA}`,
      `매주 금요일: ${TRANSPORT} --budget-min=30`,
      `매주 금요일: ${INFRA}`,
    ]);
  });
});

describe("새 단지 등록·좌표 받기·주소 채우기 이전 (그집얼마 세션585)", () => {
  it("매일 돈다 — 한 달 31일 어느 날이든 맨 앞 셋이 등록 → 좌표 → 주소 차례다", () => {
    for (let d = 1; d <= 31; d++) expect(collectorsDueOn(at(2027, 1, d)).slice(0, HEAD.length), `1/${d}`).toEqual(HEAD);
  });

  it("표에 daily 한 줄씩만 · 날짜·요일·달 없음 · 인자 없음(옛 yml 그대로) · 놓친 날 표시 없음", () => {
    for (const s of HEAD) {
      const rows = DAY_TABLE.filter((e) => e.script === s);
      expect(rows, `${s} 는 1줄이어야 한다`).toHaveLength(1);
      expect(Object.keys(rows[0]).sort(), s).toEqual(["daily", "noDryRun", "noDryRunWhy", "script", "timeoutMin"]);
      expect(rows[0].daily, s).toBe(true);
    }
  });

  it("6일(실거래 날)에도 실거래보다 앞이다 — 실거래가 러너 한도를 다 먹어도 셋은 이미 돌았다", () => {
    const due = collectorsDueOn(at(2027, 1, 6));
    expect(due).toContain("collect-trades.mjs");
    for (const s of HEAD) expect(due.indexOf(s), s).toBeLessThan(due.indexOf("collect-trades.mjs"));
  });

  it("러너 --dry-run 이면 카카오 사유로 건너뛰고, 평시엔 인자 없이 부른다", () => {
    for (const s of HEAD) {
      const e = /** @type {(typeof DAY_TABLE)[number]} */ (DAY_TABLE.find((x) => x.script === s));
      expect(planEntryRun(e, `/x/${s}`, true), s).toEqual({ skip: expect.stringContaining("카카오를 실제로 부름") });
      expect(planEntryRun(e, `/x/${s}`, false), s).toEqual({ args: [`/x/${s}`] });
      expect(describeEntry(e)).toBe(`매일: ${s}`);
    }
  });

  // GitHub 회차가 없어 감시 ①③ 이 못 본다 — collector_runs 신선도(⑤)가 「안 돌면 알림」이다. 라벨은 recordCollectorRun 첫 인자.
  it("monitor ⑤ EXTERNAL_API_COLLECTORS 에 applyhome-seed·geocode·reverse-geocode 가 등재돼 있다", () => {
    const src = readFileSync(path.join(process.cwd(), "scripts", "monitor-collectors.mjs"), "utf8");
    for (const name of ["applyhome-seed", "geocode", "reverse-geocode"]) {
      expect(src, `${name} 가 EXTERNAL_API_COLLECTORS 에 없음`).toMatch(new RegExp(`^  \\{ collector: "${name}",`, "m"));
    }
  });
});

// ── 놓친 날 보충 (세션521) ────────────────────────────────────
//
// 스케줄러가 `StartWhenAvailable=true` 라 PC 가 꺼져 있던 날의 발화를 나중에 실행하는데, 러너가
// **실행된 날짜**로만 판단하면 놓친 날의 수집기를 영영 건너뛴다. 실측 사고 — 8/13 05:30 발화가
// 빠졌고 8/14 03:28 에 뒤늦게 돈 실행이 "8/14" 로 판단해 14일분만 돌려 `avg-income` 이 39일 밀렸다.
describe("datesToProcess — 놓친 날 보충", () => {
  const d = (/** @type {number} */ y, /** @type {number} */ m, /** @type {number} */ day) =>
    new Date(y, m - 1, day);

  it("상태가 없으면(첫 실행) 오늘 하나만", () => {
    expect(datesToProcess(null, d(2026, 8, 21))).toEqual(["2026-08-21"]);
    expect(datesToProcess(undefined, d(2026, 8, 21))).toEqual(["2026-08-21"]);
  });

  it("**이번 사고 재현** — 8/12 까지 처리한 상태로 8/14 에 돌면 8/13 을 메운다", () => {
    expect(datesToProcess("2026-08-12", d(2026, 8, 14))).toEqual(["2026-08-13", "2026-08-14"]);
  });

  it("어제까지 처리했으면 오늘만 (평상시엔 동작이 안 바뀐다)", () => {
    expect(datesToProcess("2026-08-20", d(2026, 8, 21))).toEqual(["2026-08-21"]);
  });

  it("같은 날 두 번 돌아도 오늘이 한 번만 (중복 실행 금지)", () => {
    expect(datesToProcess("2026-08-21", d(2026, 8, 21))).toEqual(["2026-08-21"]);
  });

  it("미래 날짜가 적혀 있어도 오늘만 (시계 되돌림·손편집 방어)", () => {
    expect(datesToProcess("2026-09-01", d(2026, 8, 21))).toEqual(["2026-08-21"]);
  });

  it("여러 날 밀려도 **한 번에 하나만** 메운다 — 쿼터 폭발 방지", () => {
    // 15~19일 maintenance 는 회차당 최대 약 1,800 회(세션589 전엔 3,600). 여러 날을 몰아 돌리면 한도·그집얼마 창을 넘긴다.
    expect(datesToProcess("2026-08-15", d(2026, 8, 21))).toEqual(["2026-08-16", "2026-08-21"]);
  });

  it("가장 **오래된** 놓친 날부터 집는다 (공백을 먼저 줄인다)", () => {
    const [first] = datesToProcess("2026-08-10", d(2026, 8, 21));
    expect(first).toBe("2026-08-11");
  });

  it("월·연 경계를 넘어간다", () => {
    expect(datesToProcess("2026-07-31", d(2026, 8, 2))).toEqual(["2026-08-01", "2026-08-02"]);
    expect(datesToProcess("2025-12-31", d(2026, 1, 2))).toEqual(["2026-01-01", "2026-01-02"]);
  });

  it("형식이 깨진 상태값은 없는 셈 친다 (러너를 죽이지 않는다)", () => {
    for (const bad of ["", "망가짐", "2026-8-1", "2026/08/12", "not-a-date"]) {
      expect(datesToProcess(bad, d(2026, 8, 21))).toEqual(["2026-08-21"]);
    }
  });

  it("maxCatchup 을 늘리면 그만큼 더 메운다 (상한이 실제로 상한이다)", () => {
    expect(datesToProcess("2026-08-15", d(2026, 8, 21), 3)).toEqual([
      "2026-08-16", "2026-08-17", "2026-08-18", "2026-08-21",
    ]);
  });
});

// ── 놓친 화·금 보충 (그집얼마 세션570) — 교통·편의시설은 이 러너가 유일한 예약 실행이라 가운데 날이 버려지면 아무 데서도 안 돈다 ──
describe("planRun — 놓친 화·금의 교통·편의시설만 한 번 보충", () => {
  const names = (/** @type {ReturnType<typeof planRun>} */ p) => p.days.map((d) => [d.date, d.entries.map((e) => e.script)]);
  const plus = (/** @type {Date} */ base, /** @type {number} */ n) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + n);
  const isTueFri = (/** @type {Date} */ x) => x.getDay() === 2 || x.getDay() === 5;

  it("보충 대상 = 표시 칸이 달린 교통·편의시설 네 줄뿐 (다른 수집기는 한 번에 하루치 그대로)", () => {
    expect(DAY_TABLE.filter((e) => e.catchupAnyMissed !== undefined).map((e) => `${e.dow}:${e.script}:${e.catchupAnyMissed}`)).toEqual(
      [2, 5].flatMap((dow) => TUE_FRI.map((s) => `${dow}:${s}:true`)),
    );
  });

  it("검사 재현 — 12-20 까지 처리하고 12-23(수)에 켜지면 버려지는 12-22(화)의 둘만 오늘 맨 뒤에 붙는다", () => {
    const p = planRun("2026-12-20", at(2026, 12, 23));
    expect(names(p)).toEqual([
      ["2026-12-21", [...HEAD, "lhzone-status.mjs", ...DAILY]],
      ["2026-12-23", [...HEAD, ...DAILY, ...TUE_FRI]], // 화요일의 SGIS 는 안 붙는다
    ]);
    expect(p.makeup).toEqual(TUE_FRI.map((script) => ({ date: "2026-12-22", script })));
    // 인자·시간 상한 칸은 표의 것 그대로
    expect(p.days[1].entries.slice(-2)).toEqual(DAY_TABLE.filter((e) => e.dow === 2 && TUE_FRI.includes(e.script)));
  });

  it("보충 하루가 이미 화요일이면 그날 자리에서만 돈다 · 보충 화 + 오늘 금이면 금요일 한 번만", () => {
    const wed = planRun("2026-12-21", at(2026, 12, 23));
    expect(names(wed)).toEqual([
      ["2026-12-22", [...HEAD, "sgis-map-emd.mjs", ...DAILY, ...TUE_FRI]],
      ["2026-12-23", [...HEAD, ...DAILY]],
    ]);
    expect(wed.makeup).toEqual([]);
    const fri = planRun("2026-12-21", at(2026, 12, 25));
    expect(names(fri)).toEqual([
      ["2026-12-22", [...HEAD, "sgis-map-emd.mjs", ...DAILY]],
      ["2026-12-25", [...HEAD, ...DAILY, ...TUE_FRI]],
    ]);
    expect(fri.makeup).toEqual([]);
  });

  it("평상시·첫 실행·깨진 상태·같은 날·미래 날짜 = 오늘 표 그대로 (보충 없음)", () => {
    for (const today of [at(2026, 12, 22), at(2026, 12, 23)]) {
      const yesterday = ymd(plus(today, -1));
      for (const last of [yesterday, null, undefined, "", "망가짐", "2026/12/01", ymd(today), "2027-03-01"]) {
        expect(planRun(last, today), `${last} → ${ymd(today)}`).toEqual({ days: [{ date: ymd(today), entries: entriesDueOn(today) }], makeup: [] });
      }
    }
  });

  // 꺼진 날 수 × 마지막 처리 요일 전수 — 기대값은 달력(화·금)으로 따로 센다.
  it("꺼진 날 0~14일 × 시작일 92일(요일 7 · 월말·연말 포함): 화·금이 끼면 정확히 한 번 · 아니면 0번 · 다른 수집기는 옛 규칙 그대로", () => {
    let withTueFri = 0;
    for (let s = 0; s < 92; s++) {
      const last = plus(at(2026, 11, 1), s);
      for (let off = 0; off <= 14; off++) {
        const today = plus(last, off + 1);
        const p = planRun(ymd(last), today);
        const label = `마지막 ${ymd(last)} · 꺼진 ${off}일 · 오늘 ${ymd(today)}`;
        const all = p.days.flatMap((d) => d.entries.map((e) => e.script));
        const passed = Array.from({ length: off + 1 }, (_, i) => plus(last, i + 1));
        const want = passed.some(isTueFri) ? 1 : 0;
        withTueFri += want;
        for (const script of TUE_FRI) expect(all.filter((x) => x === script).length, `${label} · ${script}`).toBe(want);
        // 다른 수집기 = datesToProcess 두 날의 표 그대로(더해지지도 빠지지도 않는다)
        const oldRule = datesToProcess(ymd(last), today).flatMap((d) => collectorsDueOn(new Date(`${d}T00:00:00`)));
        expect(all.filter((x) => !TUE_FRI.includes(x)), label).toEqual(oldRule.filter((x) => !TUE_FRI.includes(x)));
        // 교통 → 편의시설 순서로 그날 맨 뒤
        for (const d of p.days) {
          const day = d.entries.map((e) => e.script);
          if (day.includes(TUE_FRI[0])) expect(day.slice(-2), label).toEqual(TUE_FRI);
        }
      }
    }
    expect(withTueFri).toBeGreaterThan(1000); // 표본이 비어 조용히 초록이 되지 않게
  });

  it("missedDates — 마지막 처리일과 오늘 사이만(둘 다 뺌)", () => {
    expect(missedDates("2026-12-20", at(2026, 12, 23))).toEqual(["2026-12-21", "2026-12-22"]);
    expect(missedDates("2026-12-22", at(2026, 12, 23))).toEqual([]);
    expect(missedDates(null, at(2026, 12, 23))).toEqual([]);
  });

  // main 이 이 계획대로 실제로 부르는지 — 러너 파일을 임시 폴더로 베끼고 spawnSync·_shared·텔레그램·fetch 를 전부 가짜로 바꿔 돌린다
  //   (진짜 수집기·상태 파일·네트워크에 닿지 않는다 · 수집기마다 프로세스를 띄우면 PC 가 바쁠 때 1분을 넘겨 가짜는 적기만 한다). 오늘 = 2026-12-23(수) 고정.
  /** @param {string | null} lastProcessed @param {string[]} [args] @param {boolean} [naverLandOn] @param {string[]} [failing] 이 수집기들은 실패(1)로 끝난 척한다 */
  const runCopy = (lastProcessed, args = [], naverLandOn = false, failing = []) => {
    const root = mkdtempSync(path.join(tmpdir(), "kosis-main-"));
    try {
      const scripts = path.join(root, "scripts");
      const collectors = path.join(scripts, "collectors");
      mkdirSync(collectors, { recursive: true });
      const src = readFileSync(new URL("./kosis-local-runner.mjs", import.meta.url), "utf8");
      const copy = src.replace('from "node:child_process"', 'from "./fake-child.mjs"');
      expect(copy, "spawnSync 를 가짜로 못 바꿨으면 돌리지 않는다").not.toBe(src);
      writeFileSync(path.join(scripts, "kosis-local-runner.mjs"), copy, "utf8");
      writeFileSync(path.join(scripts, "notify-telegram.mjs"), "export const sendTelegram = async () => ({ sent: true });\n", "utf8");
      writeFileSync(path.join(collectors, "_shared.mjs"), "export const loadEnv = () => {};\nexport const log = (_p, m) => console.log(m);\nexport const logError = log;\n", "utf8");
      writeFileSync(path.join(collectors, "_naver-land.mjs"), `export const NAVER_LAND_ENABLED = ${naverLandOn};\n`, "utf8");
      const ran = path.join(root, "ran.txt");
      writeFileSync(
        path.join(scripts, "fake-child.mjs"),
        `import { appendFileSync } from "node:fs";\nimport path from "node:path";\nexport const spawnSync = (_exe, [file, ...args]) => { appendFileSync(${JSON.stringify(ran)}, [path.basename(file), ...args].join(" ") + "\\n"); return { status: ${JSON.stringify(failing)}.includes(path.basename(file)) ? 1 : 0 }; };\n`,
        "utf8",
      );
      const preload = path.join(root, "preload.mjs");
      writeFileSync(
        preload,
        `const Real = Date;\nglobalThis.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(2026, 11, 23, 5, 30); } };\nglobalThis.fetch = async () => { throw new Error("시험 — 네트워크 없음"); };\n`,
        "utf8",
      );
      const state = path.join(root, ".kosis-local-runner-state.json");
      if (lastProcessed) writeFileSync(state, JSON.stringify({ lastProcessed }), "utf8");
      const res = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, path.join(scripts, "kosis-local-runner.mjs"), ...args], { encoding: "utf8" });
      return {
        status: res.status,
        out: res.stdout,
        ran: existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n") : [],
        last: readLastProcessed(state),
      };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const DAILY_RAN = ["collect-air-quality.mjs --station-only", "air-annual-attach.mjs --apply"];
  const TUE_FRI_RAN = ["transport-tago.mjs --budget-min=30", "infra-kakao.mjs"];

  it("main 을 실제로 돌리면(전부 가짜) 놓친 화요일의 둘을 한 번 부르고 로그에 남기며, 처리일은 오늘", () => {
    const r = runCopy("2026-12-20");
    expect(r.ran, r.out).toEqual([...HEAD, "lhzone-status.mjs", ...DAILY_RAN, ...HEAD, ...DAILY_RAN, ...TUE_FRI_RAN]);
    expect(r.out).toContain("놓친 화·금 따로 보충(이번 회차에 한 번): transport-tago.mjs(2026-12-22), infra-kakao.mjs(2026-12-22)");
    expect(r.status).toBe(0);
    expect(r.last).toBe("2026-12-23");
  }, 90_000);

  it("20일 naver-devplan — 스위치가 꺼짐이면 부르지 않고 실패도 놓친 날도 아니다 · 켜짐이면 옛 인자로 부른다", () => {
    const off = runCopy("2026-12-19"); // 가장 오래된 놓친 날 = 20일
    expect(off.ran, off.out).toEqual([...HEAD, ...DAILY_RAN, ...HEAD, ...DAILY_RAN, ...TUE_FRI_RAN]);
    expect(off.out).toContain("⏭ naver-devplan.mjs — 네이버 매물 창구 수집 꺼짐");
    expect(off.out).not.toMatch(/실패 \(/);
    expect(off.status).toBe(0);
    expect(off.last).toBe("2026-12-23");
    const on = runCopy("2026-12-19", [], true);
    expect(on.ran, on.out).toEqual([...HEAD, "naver-devplan.mjs --kinds=road,rail,station,jigu", ...DAILY_RAN, ...HEAD, ...DAILY_RAN, ...TUE_FRI_RAN]);
  }, 90_000);

  // 맨 앞 셋이 카카오 끊김으로 죽는 날에도 뒤의 실거래·대기질은 그날 돌아야 한다 (그집얼마 세션585 검사 rv1).
  it("앞의 수집기가 실패해도 그날 나머지를 끝까지 다 부르고, 실패로 끝나며(1), 처리일은 남긴다", () => {
    const sixth = runCopy("2026-12-22", ["--date=2027-01-06"], false, HEAD);
    expect(sixth.ran, sixth.out).toEqual([...HEAD, "collect-market-stats.mjs", "collect-trades.mjs", ...DAILY_RAN]);
    for (const s of HEAD) expect(sixth.out).toContain(`${s} 실패 (`);
    expect(sixth.status).toBe(1);
    const today = runCopy("2026-12-22", [], false, [HEAD[0]]);
    expect(today.ran, today.out).toEqual([...HEAD, ...DAILY_RAN]);
    expect(today.status).toBe(1);
    expect(today.last).toBe("2026-12-23");
  }, 90_000);

  it("--no-catchup·--date= 는 그날만 · --dry-run 은 카카오 수집기를 부르지 않고 처리일도 안 바꾼다", () => {
    const noCatchup = runCopy("2026-12-20", ["--no-catchup"]);
    expect(noCatchup.ran, noCatchup.out).toEqual([...HEAD, ...DAILY_RAN]);
    const forced = runCopy("2026-12-20", ["--date=2026-12-24"]);
    expect(forced.ran, forced.out).toEqual([...HEAD, ...DAILY_RAN]);
    expect(forced.last).toBe("2026-12-20");
    const dry = runCopy("2026-12-20", ["--dry-run"]);
    expect(dry.ran.filter((l) => /transport|infra|applyhome|geocode/.test(l)), dry.out).toEqual([]);
    expect(dry.last).toBe("2026-12-20");
  }, 90_000);
});

describe("ymd · daysBetween · isCatchupStale", () => {
  it("ymd 는 KST 로컬 날짜 (toISOString UTC 밀림 금지)", () => {
    // 05:30 KST 는 UTC 로 전날 20:30 이라, toISOString() 을 쓰면 하루가 밀린다.
    expect(ymd(new Date(2026, 7, 21, 5, 30))).toBe("2026-08-21");
    expect(ymd(new Date(2026, 0, 1, 0, 0))).toBe("2026-01-01");
  });

  it("daysBetween 은 두 날 사이 일수", () => {
    expect(daysBetween("2026-08-12", "2026-08-14")).toBe(2);
    expect(daysBetween("2026-07-13", "2026-08-21")).toBe(39); // 이번에 잡힌 avg-income 지연
    expect(daysBetween("깨짐", "2026-08-21")).toBe(0);
  });

  it("isCatchupStale 은 임계 초과에서만 참", () => {
    expect(isCatchupStale(10)).toBe(false);
    expect(isCatchupStale(11)).toBe(true);
    expect(isCatchupStale(39)).toBe(true);
  });
});

describe("상태 파일 읽기·쓰기", () => {
  it("쓴 값을 그대로 읽는다", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "runner-state-"));
    const f = path.join(dir, "state.json");
    try {
      expect(writeLastProcessed("2026-08-21", f)).toBe(true);
      expect(readLastProcessed(f)).toBe("2026-08-21");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("파일이 없거나 깨졌으면 null — 러너를 죽이지 않는다", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "runner-state-"));
    const f = path.join(dir, "state.json");
    try {
      expect(readLastProcessed(f)).toBeNull();
      writeFileSync(f, "{ 깨진 json", "utf8");
      expect(readLastProcessed(f)).toBeNull();
      writeFileSync(f, JSON.stringify({ lastProcessed: 42 }), "utf8");
      expect(readLastProcessed(f)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("쓸 수 없는 경로여도 throw 하지 않는다 (best-effort)", () => {
    expect(writeLastProcessed("2026-08-21", path.join(tmpdir(), "없는폴더", "x", "state.json"))).toBe(false);
  });
});

describe("GitHub 예약 워크플로 꺼짐 감시 — 세션716 M1", () => {
  /** @param {Array<{ name?: string, path?: string, state?: string }>} wfs */
  const body = (wfs) => JSON.stringify({ total_count: wfs.length, workflows: wfs });
  const active = (/** @type {string} */ p) => ({ name: p, path: `.github/workflows/${p}.yml`, state: "active" });

  it("전부 active → ok(알림 없음)", () => {
    expect(judgeWorkflowStates(body([active("a"), active("b")]))).toEqual({ status: "ok", count: 2 });
  });
  it("disabled_inactivity 1개 → disabled + 그 워크플로만", () => {
    const r = judgeWorkflowStates(body([active("a"), { name: "감시", path: ".github/workflows/monitor-collectors.yml", state: "disabled_inactivity" }]));
    expect(r.status).toBe("disabled");
    expect(r.status === "disabled" && r.items).toEqual([{ name: "감시", path: ".github/workflows/monitor-collectors.yml", state: "disabled_inactivity" }]);
  });
  it("허용 명단에 든 꺼진 워크플로 → ok", () => {
    const off = { name: "x", path: ".github/workflows/x.yml", state: "disabled_manually" };
    expect(judgeWorkflowStates(body([active("a"), off]), [".github/workflows/x.yml"]).status).toBe("ok");
    expect(judgeWorkflowStates(body([active("a"), off]), []).status).toBe("disabled");
  });
  it("빈 목록·깨진 JSON·모양 다름 → unknown(꺼짐 0 으로 읽지 않음)", () => {
    expect(judgeWorkflowStates(body([])).status).toBe("unknown");
    expect(judgeWorkflowStates("<html>rate limit</html>").status).toBe("unknown");
    expect(judgeWorkflowStates(JSON.stringify({ message: "API rate limit exceeded" })).status).toBe("unknown");
  });
  it("허용 명단 기본값은 빈 명단(2026-11-14 실측 35개 전부 active)", () => {
    expect(GH_WORKFLOW_STATE_ALLOWLIST).toEqual([]);
  });
  it("알림 문장은 HTML 특수문자를 막는다", () => {
    const t = buildWorkflowDisabledMessage([{ name: "A&B <x>", path: ".github/workflows/a.yml", state: "disabled_inactivity" }]);
    expect(t).toContain("A&amp;B &lt;x&gt;");
    expect(t).toContain("꺼짐 1개");
  });

  /** @param {number} status @param {string} text */
  const fakeRes = (status, text) => /** @type {any} */ ({ ok: status >= 200 && status < 300, status, text: async () => text });

  it("꺼진 것이 있으면 토큰 없이 그 주소를 1회 읽고 알림 1통", async () => {
    /** @type {any[]} */
    const calls = [];
    const send = vi.fn(async () => ({ sent: true }));
    const r = await checkGithubWorkflowStates({
      fetchImpl: /** @type {any} */ (async (/** @type {any} */ url, /** @type {any} */ init) => {
        calls.push([url, init]);
        return fakeRes(200, body([{ name: "n", path: ".github/workflows/n.yml", state: "disabled_inactivity" }]));
      }),
      send,
    });
    expect(r).toEqual({ status: "disabled", sent: true });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(GH_WORKFLOWS_URL);
    expect(calls[0][1].headers.Authorization).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("전부 active 면 알림 0", async () => {
    const send = vi.fn(async () => ({ sent: true }));
    const r = await checkGithubWorkflowStates({ fetchImpl: /** @type {any} */ (async () => fakeRes(200, body([active("a")]))), send });
    expect(r.status).toBe("ok");
    expect(send).not.toHaveBeenCalled();
  });
  it("실패해도 던지지 않는다 — 네트워크 예외·403 한도·깨진 JSON·전송 예외 전부 unknown/결과로 끝남", async () => {
    const send = vi.fn(async () => ({ sent: true }));
    await expect(checkGithubWorkflowStates({ fetchImpl: /** @type {any} */ (async () => { throw new Error("fetch failed"); }), send })).resolves.toMatchObject({ status: "unknown", reason: "fetch failed" });
    await expect(checkGithubWorkflowStates({ fetchImpl: /** @type {any} */ (async () => fakeRes(403, "{}")), send })).resolves.toMatchObject({ status: "unknown", reason: "HTTP 403" });
    await expect(checkGithubWorkflowStates({ fetchImpl: /** @type {any} */ (async () => fakeRes(200, "not json")), send })).resolves.toMatchObject({ status: "unknown" });
    await expect(checkGithubWorkflowStates({ fetchImpl: /** @type {any} */ (async () => fakeRes(200, body([]))), send })).resolves.toMatchObject({ status: "unknown" });
    expect(send).not.toHaveBeenCalled();
    const throwingSend = vi.fn(async () => { throw new Error("telegram down"); });
    await expect(checkGithubWorkflowStates({
      fetchImpl: /** @type {any} */ (async () => fakeRes(200, body([{ name: "n", path: "p", state: "disabled_inactivity" }]))),
      send: /** @type {any} */ (throwingSend),
    })).resolves.toEqual({ status: "disabled", sent: false }); // 전송 실패는 「확인 못 함」이 아니다(세션716 보완 F3)
  });
  it("main 은 예약 실행(--dry-run·--date 아님)에서만, 수집기 루프 앞에서 await 로 부른다(연속 셈 포함 진입점)", () => {
    const src = readFileSync(new URL("./kosis-local-runner.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const mainSrc = src.slice(src.indexOf("async function main()"));
    const callIdx = mainSrc.search(/\n\s*if \(!dryRun && !dateArg\) await runGithubWorkflowWatch\(\);/);
    expect(callIdx).toBeGreaterThan(0);
    expect(callIdx).toBeLessThan(mainSrc.indexOf("for (const { date: targetStr, entries: dueEntries } of days)"));
  });
});

describe("GitHub 「확인 못 함」 연속 셈 — 세션716 보완 F3", () => {
  it("nextGhUnknownStreak — 확인 못 함이면 +1, 확인 성공(ok·disabled)이면 0", () => {
    expect(nextGhUnknownStreak(0, "unknown")).toBe(1);
    expect(nextGhUnknownStreak(2, "unknown")).toBe(3);
    expect(nextGhUnknownStreak(9, "ok")).toBe(0);
    expect(nextGhUnknownStreak(9, "disabled")).toBe(0);
  });
  it("shouldAlertGhUnknown — 2 조용 · 3 알림 · 4~9 조용 · 10 알림 · 17 알림", () => {
    const loud = Array.from({ length: 18 }, (_, i) => i).filter((n) => shouldAlertGhUnknown(n));
    expect(loud).toEqual([3, 10, 17]);
  });
  it("연속 칸은 마지막 처리일과 같은 상태 파일에 — 서로 지우지 않는다 · 깨졌으면 0 · 못 써도 던지지 않음", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "runner-gh-"));
    const f = path.join(dir, "state.json");
    try {
      expect(readGhUnknownStreak(f)).toBe(0);
      expect(writeLastProcessed("2026-11-15", f)).toBe(true);
      expect(writeGhUnknownStreak(4, f)).toBe(true);
      expect(readLastProcessed(f)).toBe("2026-11-15");
      expect(writeLastProcessed("2026-11-16", f)).toBe(true);
      expect(readGhUnknownStreak(f)).toBe(4);
      writeFileSync(f, JSON.stringify({ ghUnknownStreak: "x" }), "utf8");
      expect(readGhUnknownStreak(f)).toBe(0);
      expect(writeGhUnknownStreak(1, path.join(tmpdir(), "없는폴더", "y", "state.json"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("runGithubWorkflowWatch — 확인 못 함 1·2회차 조용 · 3회차 알림 1통 · 성공하면 0 으로", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "runner-gh-"));
    const statePath = path.join(dir, "state.json");
    const send = vi.fn(async () => ({ sent: true }));
    const down = /** @type {any} */ (async () => ({ ok: false, status: 403, text: async () => "{}" }));
    const up = /** @type {any} */ (async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ workflows: [{ name: "a", path: "a", state: "active" }] }) }));
    try {
      expect(await runGithubWorkflowWatch({ fetchImpl: down, send, statePath })).toMatchObject({ status: "unknown", unknownStreak: 1 });
      expect(await runGithubWorkflowWatch({ fetchImpl: down, send, statePath })).toMatchObject({ unknownStreak: 2 });
      expect(send).not.toHaveBeenCalled();
      expect(await runGithubWorkflowWatch({ fetchImpl: down, send, statePath })).toMatchObject({ unknownStreak: 3, streakAlertSent: true });
      expect(send).toHaveBeenCalledTimes(1);
      expect(String(/** @type {any} */ (send.mock.calls[0])[0])).toContain("3일째");
      expect(await runGithubWorkflowWatch({ fetchImpl: down, send, statePath })).toMatchObject({ unknownStreak: 4 });
      expect(send).toHaveBeenCalledTimes(1);
      expect(await runGithubWorkflowWatch({ fetchImpl: up, send, statePath })).toMatchObject({ status: "ok", unknownStreak: 0 });
      expect(readGhUnknownStreak(statePath)).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("상태 파일을 못 써도 던지지 않는다(본 작업 보호)", async () => {
    const r = await runGithubWorkflowWatch({
      fetchImpl: /** @type {any} */ (async () => { throw new Error("net"); }),
      send: vi.fn(async () => ({ sent: true })),
      statePath: path.join(tmpdir(), "없는폴더", "z", "state.json"),
    });
    expect(r).toMatchObject({ status: "unknown", unknownStreak: 1 });
  });
});
