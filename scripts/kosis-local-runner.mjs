// @ts-check
/**
 * 해외 IP 차단 수집기 로컬(집서버) 디스패처 — KOSIS 11종 + 국토부(MOLIT) 5종 + 네이버 개발계획 1종
 *
 * 배경 1 (세션 288, 2026-06-10): kosis.kr 이 해외 클라우드 IP 를 차단해 (6/8 밤 성공 →
 * 6/9 밤부터 4연속 "fetch failed" 네트워크 레벨 실패, 로컬 동일 키 0.5s 200 OK 실측)
 * GitHub Actions 러너(해외 Azure)에서 KOSIS 호출 수집기 10종이 전부 죽었다.
 * 배경 2 (세션 515, 2026-08-15): apis.data.go.kr 의 **국토부(1613000) 서비스**도 2026-08-06
 * 부터 GH 러너를 복불복 차단한다 (HTTP 코드 없는 `fetch failed` / 로컬 한국 IP 는 156ms
 * 200 OK 실측). 1613000 의존 5종(trades·molit-units·molit-building-info·maintenance·
 * building-hub)을 같은 방식으로 이전 — GH collect-*.yml 5개 삭제 + monitor 목록 제거
 * (stale 오탐 차단) + EXTERNAL_API_COLLECTORS 등재(collector_runs 기반 "안 돌면 알림" 보존).
 *
 * 배경 3 (세션525, 2026-08-27): apis.data.go.kr 의 **국립중앙의료원(B552657)** 응급의료기관
 * 서비스도 같은 차단이다 — GH 8/02·8/04 연속 failure 로그가 `fetch failed`(HTTP 코드 없음)인데
 * 로컬 한국 IP + 같은 키는 `resultCode=00 NORMAL SERVICE`. `collect-emergency.yml` 삭제 + 편입.
 *
 * 배경 4 (세션550, 2026-09-20): 행안부(MOIS) 주민등록 인구 API 도 GH 해외 러너 IP 를 복불복
 * 차단한다(세션546 `docs/superpowers/specs/2026-09-11-population-sido-aggregation-fix.md` §4-4·§5
 * 의 PR-F3 — 사장님 승인). `collect-population.yml` 삭제 + population·population-sex-age 편입.
 *
 * 실행 = 본 러너 + Windows 작업 스케줄러(매일 05:30 KST, 작업명 "MibunyangKosisLocal").
 *
 * 일자 매핑 = 기존 UTC cron 이 실제 발화하던 KST 날짜 보존 (UTC 20~22시 = KST 익일 새벽):
 *   2일 housing-supply / 3일 emergency / 5일 population·population-sex-age /
 *   6일 market-stats·trades(molit-units 는 세션612 에 빼 네이버 러너 한 곳) / 7일 migration / 9일 unsold /
 *   10일 fertility·building-info(토요일에도 — 세션603) / 11일 housing-permits /
 *   12일 regional-economy / 13일 avg-income / 14일 medical-access /
 *   15~19일 maintenance(--limit=300 --budget-min=40 배치, 세션589) / 15일 building-hub(1·4·7·10월만) /
 *   17일 sale-price(1·4·7·10월만) / 18일 jeonse
 * 세션 517 추가: 20일 naver-devplan(--kinds=road,rail,station,jigu) — 옛 cron 이 아니라 신규 편입.
 *   네이버 개발계획 API 도 한국 IP 가 필요해 같은 러너에 실었다(data.go.kr 쿼터는 0 소모).
 * 그집얼마 세션570 추가: 매주 화·금 transport-tago → infra-kakao(GitHub 러너의 카카오 연결 끊김 · 학교는 GitHub 에 남김).
 * 그집얼마 세션585 추가: 매일 맨 앞에 collect-applyhome-seed(청약홈 새 단지) → geocode-missing(빈 좌표)
 *   → reverse-geocode(빈 주소) — 같은 까닭(GitHub 러너의 카카오 연결 끊김).
 *   이 러너는 2026-12 부터 맥미니에서 돈다(아래 「집 PC」는 옮기기 전 이름).
 *
 * 사용법:
 *   node scripts/kosis-local-runner.mjs                    오늘 due 수집기 실행
 *   node scripts/kosis-local-runner.mjs --date=2026-06-12  날짜 강제 (테스트)
 *   node scripts/kosis-local-runner.mjs --dry-run          수집기에 --dry-run 전달
 *   node scripts/kosis-local-runner.mjs --list             매핑표 출력만
 *   node scripts/kosis-local-runner.mjs --no-catchup       놓친 날 보충 없이 오늘만
 *
 * 놓친 날 보충 (세션521): 스케줄러가 `StartWhenAvailable=true` 라 PC 가 꺼져 있던 날의 발화를
 * 나중에 실행하는데, 러너는 **실행된 날짜**로만 판단해서 놓친 날의 수집기를 영영 건너뛴다.
 * 실측 사고 — 8/13 05:30 발화가 통째로 빠졌고 8/14 03:28 에 뒤늦게 돈 실행은 "8/14" 로 판단해
 * 14일분만 돌렸다. 그 결과 `avg-income` 이 **39일** 밀린 채 monitor ⑤ 가 잡을 때까지 잠복했다.
 * → `.kosis-local-runner-state.json` 에 마지막 처리일을 남기고, 다음 실행에서 빠진 날을 메운다.
 * ⚠️ **한 번에 하루치만** 메운다(`MAX_CATCHUP_PER_RUN`). 5일치를 한꺼번에 돌리면 maintenance
 * 같은 대용량 수집기가 data.go.kr 일일 10,000 한도를 그 자리에서 넘긴다. 이틀 이상 놓치면 **가장 오래된 하루 + 오늘**만
 * 돌고 처리일을 오늘로 적으므로 **가운데 날은 버려진다**(다음 날 이어서 메우지 않는다 — `--date=` 로 손 보충).
 * 예외 = 교통·편의시설(`catchupAnyMissed`): 놓친 날에 화·금이 끼어 있으면 그 회차에 한 번 돌린다(`planRun` · 그집얼마 세션570).
 *
 * 실패 처리: 하나라도 exit!=0 이면 텔레그램 best-effort 알림 + exit 1 (silent fail 금지).
 * 수집기 자체가 collector_runs 를 기록하므로 모니터의 데이터0건·외부API stale 감시 유지.
 *
 * GitHub 예약 워크플로 꺼짐 감시(세션716): 예약 실행마다 1회 공개 REST 로 워크플로 state 를 보고 active 아닌 것이
 * 있으면 텔레그램(`runGithubWorkflowWatch` — 던지지 않음 · 실패는 로그 한 줄). 「확인 못 함」이 3회차 연속이면 1회, 그 뒤 7회차마다
 * 1회 알린다(연속 회차는 상태 파일의 ghUnknownStreak 칸 · 확인에 성공하면 0).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NAVER_LAND_ENABLED } from "./collectors/_naver-land.mjs";
import { loadEnv, log, logError } from "./collectors/_shared.mjs";
import { sendTelegram } from "./notify-telegram.mjs";

const PHASE = "kosis-local-runner";
const COLLECTORS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "collectors");

/** 마지막으로 처리한 날짜를 남기는 자리(gitignore). 유실돼도 사고가 아니다 — 소급만 못 할 뿐이다. */
const STATE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".kosis-local-runner-state.json");

/**
 * 한 번 실행에서 메울 수 있는 **놓친 날의 최대 개수**.
 * 1 인 이유 = 쿼터. 15~19일 maintenance 는 회차당 약 3,600 회를 쓰는데 5일치를 한꺼번에 돌리면
 * data.go.kr 일일 10,000 한도를 그 자리에서 넘긴다. 나머지 놓친 날은 메우지 않고 버린다(처리일이 오늘로 넘어간다).
 */
const MAX_CATCHUP_PER_RUN = 1;

/** 이만큼보다 더 벌어지면 조용히 메우지 않고 **로그로 알린다**(사람이 판단할 자리). */
const CATCHUP_STALE_WARN_DAYS = 10;

/** `Date` → KST 기준 `"YYYY-MM-DD"`. `toISOString()` 은 UTC 라 05:30 실행 시 전일이 된다. */
export function ymd(/** @type {Date} */ date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * 마지막 처리일과 오늘 **사이**의 놓친 날 전부(둘 다 뺌) — 오래된 것부터.
 * 상태 파일이 없거나(첫 실행) 형식이 깨졌거나 미래·같은 날이면 빈 목록.
 * @param {string | null | undefined} lastProcessed `"YYYY-MM-DD"` 또는 없음
 * @param {Date} today
 * @returns {string[]}
 */
export function missedDates(lastProcessed, today) {
  const todayStr = ymd(today);
  if (!lastProcessed || !/^\d{4}-\d{2}-\d{2}$/.test(lastProcessed)) return [];

  const cur = new Date(`${lastProcessed}T00:00:00`);
  if (Number.isNaN(cur.getTime())) return [];

  /** @type {string[]} */
  const missed = [];
  cur.setDate(cur.getDate() + 1);
  // 오늘 **전날**까지가 놓친 날 — 오늘은 부르는 쪽이 따로 붙인다(중복 방지).
  while (ymd(cur) < todayStr) {
    missed.push(ymd(cur));
    cur.setDate(cur.getDate() + 1);
    if (missed.length > 400) break; // 상태 파일이 망가져도 무한 루프는 없다
  }
  return missed;
}

/**
 * 이번 실행에서 처리할 날짜 목록 — **오래된 것부터**, 마지막이 오늘.
 *
 * 상태 파일이 없거나(첫 실행) 형식이 깨졌거나 미래·같은 날이면 오늘 하나만 돌려준다.
 * 놓친 날이 여럿이면 `maxCatchup` 개만 **가장 오래된 쪽부터** 집는다 — 오래 밀린 것을 먼저 푸는
 * 편이 데이터 공백을 줄인다.
 *
 * @param {string | null | undefined} lastProcessed `"YYYY-MM-DD"` 또는 없음
 * @param {Date} today
 * @param {number} [maxCatchup]
 * @returns {string[]} 처리할 날짜 — 항상 마지막 원소가 오늘
 */
export function datesToProcess(lastProcessed, today, maxCatchup = MAX_CATCHUP_PER_RUN) {
  return [...missedDates(lastProcessed, today).slice(0, Math.max(0, maxCatchup)), ymd(today)];
}

/** `"YYYY-MM-DD"` 두 날 사이 일수. 상태 파일이 깨졌으면 0(=경고 안 함). */
export function daysBetween(/** @type {string} */ fromStr, /** @type {string} */ toStr) {
  const a = new Date(`${fromStr}T00:00:00`);
  const b = new Date(`${toStr}T00:00:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

/** 놓친 날이 이만큼 넘게 쌓였는지 — 참이면 조용히 메우지 말고 사람에게 알린다. */
export function isCatchupStale(/** @type {number} */ missedCount, warnDays = CATCHUP_STALE_WARN_DAYS) {
  return missedCount > warnDays;
}

/**
 * 상태 파일 전체를 객체로 읽기 — 없거나 깨졌으면 `{}`(던지지 않음). 칸을 하나 쓸 때 다른 칸을 지우지 않으려고 쓴다.
 * @param {string} [statePath]
 * @returns {Record<string, unknown>}
 */
function readStateObject(statePath = STATE_PATH) {
  try {
    if (!existsSync(statePath)) return {};
    const j = JSON.parse(readFileSync(statePath, "utf8"));
    return j && typeof j === "object" && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/** 상태 파일에서 마지막 처리일 읽기. 깨져 있으면 없는 셈 친다(소급만 못 할 뿐). */
export function readLastProcessed(statePath = STATE_PATH) {
  try {
    if (!existsSync(statePath)) return null;
    const j = JSON.parse(readFileSync(statePath, "utf8"));
    return typeof j?.lastProcessed === "string" ? j.lastProcessed : null;
  } catch {
    return null;
  }
}

/** 마지막 처리일 기록. 실패해도 러너를 죽이지 않는다 — 다음 실행이 소급을 못 할 뿐이다. */
export function writeLastProcessed(/** @type {string} */ dateStr, statePath = STATE_PATH) {
  try {
    // 같은 파일의 다른 칸(ghUnknownStreak · 세션716)을 지우지 않게 합쳐 쓴다.
    writeFileSync(statePath, JSON.stringify({ ...readStateObject(statePath), lastProcessed: dateStr }, null, 2), "utf8");
    return true;
  } catch (e) {
    logError(PHASE, `상태 파일 기록 실패(${statePath}): ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** 카카오 수집기(새 단지 등록·좌표 받기·주소 채우기·교통·편의시설)의 러너 `--dry-run` 건너뜀 사유 — 수집기 `--dry-run` 도 카카오를 실제로 부른다(그집얼마 세션570). */
const KAKAO_DRY_RUN_WHY = "수집기 --dry-run 도 카카오를 실제로 부름 — 건너뜀(미리보기는 수집기 단독 --dry-run · 카카오 호출 수 주의)";

/**
 * 일자(KST) → 수집기.
 *   day              매월 이 날짜(KST)에 실행. `dow` 와 **둘 중 하나만** 쓴다
 *   dow              매주 이 요일(0=일..6=토, KST)에 실행 — 주간 cron 이식용(세션519)
 *   daily            true 면 날짜·요일과 무관하게 매일 실행(세션605). `day`·`dow` 와 같이 쓰지 않는다
 *   months           있으면 해당 월에만 (분기 cron 이식)
 *   args             수집기에 넘길 고정 인자 (GH yml 이 넘기던 것 보존)
 *   noDryRun         true 면 러너 `--dry-run` 때 이 항목을 건너뛴다(로그 한 줄 · 실패로 안 셈 — `planEntryRun`, 세션696)
 *   noDryRunWhy      건너뜀 로그의 사유 글(없으면 govlist 사유 — 「수집기가 --dry-run 미지원」 · 그집얼마 세션570)
 *   timeoutMin       있으면 수집기를 이 분이 지나면 강제로 끊고 **실패**로 센다(`spawnOptionsFor`·`judgeSpawnResult` · 그집얼마 세션570).
 *                    없으면 옛 동작 그대로(상한 없음)
 *   catchupAnyMissed true 면 놓친 날이 며칠이든 그 사이에 이 항목의 날이 있었으면 이번 회차에 **한 번** 돌린다
 *                    (`planRun` · 그집얼마 세션570). 없으면 「가장 오래된 하루」만 메우는 규칙 그대로 — data.go.kr 일일 한도를 쓰는 항목엔 달지 않는다
 *   needsNaverLand   true 면 네이버 매물 창구 수집이 꺼져 있는 동안(`collectors/_naver-land.mjs`) 건너뛴다(로그 한 줄 · 실패로 안 셈 — `planEntryRun`)
 *   (세션603: 쓰는 항목이 없어진 요일 게이트 skipIfDow·onlyIfPrevDayDow 는 코드째 삭제)
 *
 * ⚠️ **GH cron 을 이식할 땐 UTC→KST(+9h) 로 날짜·요일을 다시 계산한다.** 러너는 KST 05:30 에
 * 도는데 이 표도 KST 기준이라, cron 의 숫자를 그대로 베끼면 하루/한 요일이 밀린다.
 * 실례(세션519): `0 22 16 * *`(UTC 16일 22시)는 **KST 17일** 07시고,
 * `0 15 * * 1`(UTC 월 15시)은 **KST 화요일** 00시다.
 * @type {Array<{ day?: number, dow?: number, daily?: boolean, script: string, months?: number[], args?: string[], noDryRun?: boolean, noDryRunWhy?: string, timeoutMin?: number, catchupAnyMissed?: boolean, needsNaverLand?: boolean }>}
 */
export const DAY_TABLE = [
  // 그집얼마 세션585(사장님 결정 2026-12-29 「카카오를 쓰는 수집을 맥미니로」): 청약홈 새 단지 등록(collect-applyhome.yml 의 앞 단계 · 매일 11:30)과
  //   좌표 받기·주소 채우기(collect-naver-listings.yml 04:00 + backfill-new-apartments.yml 일요일)를 이 러너로 옮겼다 — GitHub 러너에서 카카오
  //   연결이 끊기는 날 새 단지가 안 들어오고 좌표가 안 채워졌다(12-29 두 단계 모두). **이 세 줄이 유일한 예약 실행**이다 — 지우면 아무 데서도 안 돈다
  //   (가드 = `_naver-bat-guard.test.mjs` 가 예약 워크플로 전부와 이 표를 맞댄다). 손 실행 = `geocode-missing.yml`·`reverse-geocode.yml`(예약 없음)은 그대로.
  //   **표 맨 앞** = 6일 실거래(74~120분)가 러너 한도 2시간을 다 먹는 날에도 돌고, 같은 회차의 SGIS·대기질·교통·편의시설이 새 단지를 바로 쓴다.
  //   순서 = 등록 → 좌표(등록 때 좌표를 못 찾은 단지를 바로 한 번 더 찾는다) → 주소(좌표가 있어야 채운다). 경쟁률(GitHub 11:30)보다 먼저인 것도 그대로다.
  //   상한: 등록 7분 = GitHub 단계 상한 그대로(평소 약 2분) · 좌표 5분 = 평소 3초, 카카오가 끊긴 날 75·74·106초(2~3곳 × 약 36초 —
  //   GitHub 회차 12-12·12-14·12-28 UTC), 가장 길었던 날 3.1분(11-29) · 주소 2분 = 평소 0~1초, 카카오가 죽은 날 곳당 최대 10초 × 12곳.
  //   놓친 날 보충 회차엔 날짜마다 돌아 최대 두 번 — 이미 넣은 단지·채운 좌표·주소는 건너뛴다.
  { daily: true, script: "collect-applyhome-seed.mjs", timeoutMin: 7, noDryRun: true, noDryRunWhy: KAKAO_DRY_RUN_WHY },
  { daily: true, script: "geocode-missing.mjs", timeoutMin: 5, noDryRun: true, noDryRunWhy: KAKAO_DRY_RUN_WHY },
  { daily: true, script: "reverse-geocode.mjs", timeoutMin: 2, noDryRun: true, noDryRunWhy: KAKAO_DRY_RUN_WHY },
  { day: 2, script: "collect-housing-supply-ratio.mjs" },
  // 세션525(본 세션): apis.data.go.kr **B552657**(국립중앙의료원 응급의료기관)도 해외 IP 를 막는다.
  // 8/02·8/04 GH 연속 failure 로그가 `[emergency] ERROR: fetch failed`(HTTP 코드 없음)인데,
  // 같은 요청을 로컬 한국 IP + 같은 키로 던지니 `resultCode=00 NORMAL SERVICE` 였다.
  // 세션515(1613000 5종)·세션519(www.data.go.kr·B552584 2종)와 같은 처방 —
  // `collect-emergency.yml` 삭제 + 러너 편입. B552657 은 이 저장소에서 처음 막힌 서비스다.
  // ⚠️ **UTC→KST 재계산**: 옛 cron `0 16 2 * *` 은 UTC 2일 16:00 = **KST 3일** 01:00 이다.
  //    숫자를 그대로 베껴 2일에 두면 하루 당겨지고, 같은 날 housing-supply-ratio 와 겹친다.
  { day: 3, script: "collect-emergency.mjs" },
  // 세션550(본 세션): 행안부(MOIS) 주민등록 인구 API 도 GH 해외 러너 IP 를 복불복 차단한다
  // (세션546 스펙 `2026-09-11-population-sido-aggregation-fix.md` §4-4·§5 PR-F3, 사장님 승인).
  // `collect-population.yml` 삭제 + 편입. 옛 GH yml 은 이 순서로 두 수집기를 돌렸고,
  // dry_run 입력 외 고정 인자는 넘기지 않았다(`collect-population.yml:47-70`) — `args` 없음.
  // ⚠️ **UTC→KST 재계산**: 옛 cron `0 20 5 * *` 은 UTC 5일 20:00 = **KST 6일** 05:00 이다.
  //    그런데 여기서는 **일부러 하루 앞인 5일**에 둔다(다른 이전 건과 다른 점).
  //    population 은 `regions` 의 **행 생성자**(매월 새 recorded_at 행을 INSERT)라
  //    후행 채움자보다 먼저 돌아야 한다 — market-stats 6일 → migration 7일 →
  //    crime-safety 8일([[regions-multicollector-recorded-at-lag]]). 6일에 두면 같은 날
  //    market-stats 와 순서가 러너 표 순서에 의존하게 되고, 하루라도 밀리면 lag 사고가 난다.
  //    대상 월은 실행일이 아니라 `new Date(now.getFullYear(), now.getMonth() - 2, 1)` 로
  //    정해져(population.mjs:589 / population-sex-age.mjs:238) **일(day)을 아예 안 본다** —
  //    그래서 5일과 6일은 같은 달을 고른다. 하루 당겨도 수집 대상이 바뀌지 않는다.
  { day: 5, script: "population.mjs" },
  { day: 5, script: "population-sex-age.mjs" },
  { day: 6, script: "collect-market-stats.mjs" },
  // 세션 515: MOLIT(1613000) 해외 IP 차단 → GH collect-molit-units.yml·collect-trades.yml 삭제.
  // trades 는 가장 오래 걸려(실측 74~120분) 같은 날 마지막에 둔다.
  // 세션612: 6일 molit-units 를 뺐다 — 네이버 러너(run-naver-local.bat 4/5, 월·목)가 같은 수집기를 주 2회 돌려
  //   세대수는 그 한 곳에서만 받는다(감시 ⑤ molit-units stale 14 = 그 주기 기준이라 그대로).
  { day: 6, script: "collect-trades.mjs" },
  { day: 7, script: "migration.mjs" },
  // 세션521: 외부 API 를 안 쓰는 유일한 등재분(data/crime-safety-index.csv 파싱).
  // 옛 판단은 "CSV 가 연 1회 갱신이라 자동화할 대상이 없다" 였는데, 채우는 대상인
  // **regions 에는 매월 새 recorded_at 행이 생긴다** — CSV 가 그대로여도 돌릴 이유가 있다.
  // 실측: 2026-04·05·06월 행이 통째로 NULL(수집기 마지막 실행이 3월경)이라 NULL 비율이
  // 계속 올라 monitor 경보가 영구화되고 있었다. 8일 = 행 생성자(population 5일·
  // market-stats 6일) **뒤**여야 새 행을 덮는다([[regions-multicollector-recorded-at-lag]]).
  { day: 8, script: "collect-crime-safety.mjs" },
  // 세션693 PR-4b: 지자체 단지별 미분양 명단(대구) 평시 반영 — 9일 KOSIS **앞**이어야 그 달 명단을 KOSIS 가 존중한다
  //   (collect-unsold-kosis 규칙 2-b). 같은 날 crime-safety 와는 아래 main 루프가 spawnSync 로 **차례로** 돌린다(동시 아님 ·
  //   표 순서 = 실행 순서 · 서로 다른 표를 쓴다). 회차당 누리집 호출 3회(목록·글·첨부).
  //   `--source=daegu` = 👤 D2(11/04): 충남 6월분은 첫 반영에서 뺀다 — 6개월 규칙으로 12/30 만료 → 1/9 KOSIS 전까지 「모름」이 되어
  //   6주 만에 값이 오락가락. **충남 7월분 이후가 게시되면 이 인자를 푼다**(빼면 두 출처 모두).
  //   ⚠️ `--source` 를 빼면 충남 첫 승인 반영(--apply-from) 전까지 **대구도 매달 멈춘다** — 첫 회차 막음은 출처 하나라도 걸리면 전체 쓰기 0
  //   (세션693 검사 blind🟡6). 빼기 전에 충남을 승인 파일로 한 번 반영해 둔다.
  //   첫 회차는 수집기가 막는다 — 반영된 완성 batch 가 없으면 쓰기 0 · failure `GOVLIST_FIRST_NEEDS_APPROVAL` · exit 2
  //   (첫 반영은 사람이 `--apply --apply-from=<승인한 impact>` 로). 차단기(바뀔 단지 > `_govlist-plan.mjs` GOVLIST_BREAKER_LIMITS(대구·충남 10 · 임시, 12/08 재측정) · 명단 행 < 전 회차 × 0.5)도 쓰기 0 · exit 1.
  //   `noDryRun` = 러너 `--dry-run` 때 이 항목은 부르지 않는다(세션696 B3 · BACKLOG 442 adv🟡6) — 수집기는 `--apply` 와 `--dry-run` 을
  //   같이 못 받고 미리보기엔 `--impact-out` 이 꼭 필요해 덧붙이면 인자 오류였다. 미리보기는 수집기 단독 `--dry-run --impact-out=<경로>`.
  { day: 8, script: "collect-unsold-govlist.mjs", args: ["--apply", "--source=daegu"], noDryRun: true },
  { day: 9, script: "collect-unsold-kosis.mjs" },
  { day: 10, script: "collect-fertility-rate.mjs" },
  // 세션603: 옛 "10일 토요일 → 11일 보충"(세션515 이식)을 지웠다. 전제("토요일 그집얼마 실거래가와
  // 같은 일일 한도")가 틀렸다 — data.go.kr 한도는 서비스(창구)별이고 그집얼마 토요일 수집은 RTMS 창구,
  // 이 수집기는 K-apt 단지 창구(AptListService4·AptBasisInfoServiceV5)다(그집얼마 인계 09-27). 9/10 회차 실측 366회.
  { day: 10, script: "molit-building-info.mjs" },
  { day: 11, script: "housing-permits.mjs" }, // 세션 501: MOLIT 폐기 → KOSIS DT_MLTM_666 이전

  { day: 12, script: "collect-regional-economy.mjs" },
  { day: 13, script: "collect-avg-income.mjs" },
  { day: 14, script: "collect-medical-access.mjs" },
  // 세션 515: 옛 collect-maintenance.yml cron '0 6 15-19 * *' 이식. 5일 연속 = 미채움을
  // --limit=600(단지당 ~6회 호출 = 회차당 ~3,600회) 배치로 나눠 채우는 의도된 설계라
  // 일수·인자를 그대로 옮긴다 — 인자를 빼면 전 대상이 한 회차에 몰려 일일 쿼터를 넘긴다.
  // 세션589 R3: --limit=600 → 300 + --budget-min=40. K-apt 간격이 1.5초가 되어 단지당 ~6콜 ≈ 9초 —
  // 05:30 시작이면 06:10 전에 스스로 끝나 그집얼마의 06:20 K-apt 회차와 겹치지 않는다(같은 열쇠 — 겹치면 약 10분간 전부 04).
  // 그집얼마 세션585: 맨 앞에 매일 세 항목(평소 2~3분 · 상한 14분)이 생겨 시작이 그만큼 밀린다 — 겹침은 바로 아래 창 검사가 막는다.
  // 예산은 시작 시각 기준이라 놓친 날 보충·늦게 켜진 날에는 06:10 이 아니라 시작+40분에 끝난다 — 그래서 그집얼마 창은
  // 수집기 안의 창 검사(시작 때·단지마다, 창 시작 5분 전부터 멈춤)가 막는다(세션589 보완 B1). 예산은 그대로 둔다.
  { day: 15, script: "collect-maintenance.mjs", args: ["--limit=300", "--budget-min=40"] },
  { day: 15, script: "collect-building-hub.mjs", months: [1, 4, 7, 10] },
  { day: 16, script: "collect-maintenance.mjs", args: ["--limit=300", "--budget-min=40"] },
  { day: 17, script: "collect-maintenance.mjs", args: ["--limit=300", "--budget-min=40"] },
  { day: 17, script: "collect-sale-price-index.mjs", months: [1, 4, 7, 10] },
  // 세션519: www.data.go.kr 도 해외 IP 를 막는다 — GH 는 7/16·8/16 연속 `fetch failed`(HTTP 코드
  // 없음)인데 같은 URL 이 로컬 한국 IP 에선 166ms 200 OK. 옛 cron `0 22 16 * *`(UTC)는 **KST 17일**.
  { day: 17, script: "collect-housing-price.mjs" },
  { day: 18, script: "collect-maintenance.mjs", args: ["--limit=300", "--budget-min=40"] },
  { day: 18, script: "collect-jeonse-price-index.mjs" },
  { day: 19, script: "collect-maintenance.mjs", args: ["--limit=300", "--budget-min=40"] },
  // 세션 517: naver-devplan 크론 편입. 20일 = 15~19일 maintenance 배치 직후 빈 슬롯이고,
  // 네이버 소스라 data.go.kr 일일 쿼터를 0 쓴다(다른 항목과 쿼터 충돌 없음).
  // --kinds 를 넘기면 V-WORLD 축(전량 ~7.5h·중간 체크포인트 없음)은 자동 스킵된다 —
  // 전량 수집은 체크포인트 설계 후 별도 트랙. 네이버 4종만 ≈30분.
  // 2026-12-26: 네이버 4종도 닫힌 창구(new.land)라 꺼 둔 동안 건너뛴다 — 켜는 법 = collectors/_naver-land.mjs.
  { day: 20, script: "naver-devplan.mjs", args: ["--kinds=road,rail,station,jigu"], needsNaverLand: true },
  // 세션522: 택지정보시스템(openapi.jigu.go.kr) 지구단계정보 → dev_plans.progression_step(lh_zone).
  // 21일 = 20일 naver-devplan **다음날**. 순서에 뜻이 있다 — 네이버/V-WORLD 축이 먼저 지구 목록을
  // 새로 긁고, 이 수집기가 그 위에 정부 장부의 조성 단계를 덮는다(신규 지구도 같은 달에 채워진다).
  // 원본이 월간 갱신(고시월 단위)이고 외부 API 키가 없어 data.go.kr 일일 쿼터를 0 쓴다.
  { day: 21, script: "lhzone-status.mjs" },
  // 세션614(SGIS 1단계, 사장님 결정 2026-10-08 "실행 위치 = 집 PC 로컬 러너 매주 화요일"): 단지 좌표 →
  //   SGIS 행정동 코드 8자리(`apartments.sgis_emd_cd`, 빈칸만 채움). 화요일마다 그때까지 들어온
  //   새 단지를 매핑한다(청약홈 등록은 매일 — 그집얼마 세션585 부터 이 표 맨 앞이라 그날 넣은 단지도 같은 회차에 든다). 첫 회차(≈2,6xx콜)는 사람이 `--dry-run --impact-out=<절대경로>`
  //   전이표를 승인한 뒤 `--first-run --expect-ok=N` 으로 손으로 돌린다 — 그 전까지 이 항목은 관문에 걸려 아무것도 안 쓰고
  //   (FIRST_RUN_PENDING 기록 · 감시 ⑱), 첫 회차 뒤에는 주당 새 단지 몇십 곳만 채운다.
  //   설계서 `.omc/artifacts/session614/plan-sgis-map-emd.md` §5 · 감시 = monitor ⑤ `sgis-map-emd`(14일).
  { dow: 2, script: "sgis-map-emd.mjs" },
  // 세션519: apis.data.go.kr/B552584(에어코리아)도 같은 차단 — GH 8회 중 2회만 성공(25%,
  // 러너 IP 복불복)인데 로컬은 92ms 200 OK. 옛 cron `0 15 * * 1`(UTC 월)은 **KST 화요일**.
  // 세션603(사장님 결정 2026-10-06 "대기질 실시간 멈춤"): `--station-only` = 측정소 좌표 1회 호출로
  //   **최근접 측정소만** 배정한다(실시간 17회 호출 0). 점수는 3년 평균(`annual`)만 쓰고, 그 값은 아래
  //   air-annual-attach 가 `air_quality.station` 으로 붙이므로 새 단지의 station 배정은 계속 필요하다.
  //   주 1회 값을 "오늘 대기질"로 보여 주던 실시간 키는 이 모드가 지운다. 인자를 빼면 옛 실시간 경로.
  // 세션605(사장님 결정 2026-10-06 "새 단지 공백 7~14일 → 하루"): 매주 화요일 → **매일**.
  //   매일 05:30 측정소 목록 1회 호출 · 쓰기는 배정이 바뀐 행만 · 첫 실제 쓰기 10/08.
  //   놓친 날 따라잡기(`MAX_CATCHUP_PER_RUN` = 1)는 매일 항목도 날짜마다 돌려 한 실행에 최대 2회 —
  //   결과가 같은 멱등 호출이라 그대로 둔다(세션605 작업반 지적).
  { daily: true, script: "collect-air-quality.mjs", args: ["--station-only"] },
  // ⚠️ 위 수집기가 `air_quality` 를 통째로 교체한다. `mergeKeepingAnnual` 이 기존 `annual`(3년 평균)을
  //    보존하지만 **그 한 줄이 유일한 방어선**이라, 한 번 비면 그 단지는 영영 중립값(14점)으로 미끄러진다.
  //    이 재부착은 **멱등**이다(실측 2026-09-23: "붙일 대상 0곳 | 이미 최신 2992") — 평소엔 아무것도
  //    안 하고, 유실이 생긴 회차에만 되살린다. 순서상 반드시 collect-air-quality **뒤**에 둔다.
  //    세션561 적대검증 🔴 적발: 이게 없으면 유실을 되돌릴 사람이 아무도 없었다.
  //    세션605: 위 항목과 같이 매일 — 새로 배정된 단지에 3년 평균을 바로 다음 줄에서 붙인다.
  { daily: true, script: "air-annual-attach.mjs", args: ["--apply"] },
  // 그집얼마 세션570(👤 12-20 「집 PC 로 옮김」): 교통(transport-tago)·편의시설(infra-kakao)을 GitHub 회차
  //   `collect-naver-listings-incremental.yml`(KST 화·금 05:30)에서 이 러너로. GitHub 러너에서 카카오·버스 정류장 파일 연결이
  //   자주 끊겨 회차가 빈다(12-18 세 단계 모두 실패인데 워크플로는 초록 · 12-11·12-04·11-24 는 4시간 뒤 취소).
  //   요일 = 옛 cron `30 20 * * 1,4`(UTC 월·목 20:30) = **KST 화·금** 05:30. 순서 = yml 단계 순서(교통 → 편의시설).
  //   학교(schools-neis)는 GitHub 에 남긴다 — 학교알리미 열쇠(SCHOOLINFO_KEY)가 집 PC 에 없고 없으면 수집기가 쓰기를 거부한다.
  //   **표 맨 끝**(매일 대기질 뒤) = 러너 한도 2시간을 넘겨도 앞 항목은 이미 끝나 있게. 새 단지는 이 회차가 infra 행을 만들고,
  //   측정소 두 칸은 다음 날 대기질 회차가 「infra 만」 갈래로 채운다(collect-air-quality.mjs planStationOnly).
  //   `noDryRun` = 두 수집기의 `--dry-run` 은 DB 쓰기만 멈추고 카카오는 실제로 부른다(편의시설 회차당 최대 7,200콜).
  //   첫 집 PC 회차(2026-12-22 화) 성공(교통 2곳 1.3초 · 편의시설 301곳 96초) 뒤 yml 의 두 단계를 뺐다 — **이 네 줄이 유일한 예약 실행**이다.
  //   지우거나 요일을 빼면 그날은 아무 데서도 안 돈다(가드 = `_naver-bat-guard.test.mjs` 가 yml 과 이 표를 맞댄다).
  //   교통 `--budget-min=30` = 수집기 기본 예산 180분(옛 GitHub job 240분 기준)이 러너 한도 2시간을 다 먹지 않게. 새 단지만 있는 날은
  //   몇 초, 다시 받기(회차당 최대 500곳)가 도는 날은 몇 분(추정 — 집 PC 실측 없음)이고, 30분에 멈추면 그때까지 저장분은 남고
  //   나머지(신규 우선)는 다음 회차가 잇는다(transport-tago.mjs budgetHit).
  //   `timeoutMin` = 러너가 끊는 강제 상한 — 수집기 예산은 단지 사이에서만 보고, 편의시설은 예산이 없어 카카오가 HTTP 오류를
  //   오래 내는 날 수 시간 걸린다(검사 rv1 p2: 503 지연 277분 · 429 480분). 끊긴 수집기는 실패로 세어 알림·마지막 처리일까지 간다.
  //   실거래 날(매월 6일)과 분기 건축물대장 날(1·4·7·10월 15일)을 **뺀** 날의 최악 합 = 새 단지 등록 7 + 좌표 5 + 주소 2(셋 다 상한 · 그집얼마 세션585) + 관리비 40(예산) + 대기질 2종 ≈5(추정) + SGIS ≈5(화 · 추정)
  //   + 교통 35(예산 30 + 마무리 5) + 편의시설 20(800곳 정상 7~10분 × 2) = 119분(러너 한도 120분). 관리비는 그집얼마 창 검사로 늦어도 06:15 에
  //   멈추므로 앞 셋이 상한까지 간 날은 실제로 이보다 짧다. 놓친 날 보충으로 두 날을 같이 도는 회차는 이 합을 넘을 수 있다(원래 구조).
  //   ⚠️ 뺀 그 두 날은 한도 120분을 **넘을 수 있다** — 실거래는 본체 기록 20~130분·자체 예산 150분, 건축물대장은 상한 없이 53~60분 기록(그날은 관리비도 돈다).
  //   넘으면 맥 껍데기가 러너를 통째로 끊어 실패 알림·마지막 처리일이 안 남는다(맥 한도 올리기는 이 레포 밖에서 따로).
  //   `catchupAnyMissed` = 여기가 유일한 예약 실행이라, 집 PC 가 이틀 이상 꺼져 화·금이 버려지는 날(가운데 날)이면 다음 회차가 한 번 메운다.
  //   두 수집기는 돌 때마다 빈 단지·오래된 단지를 스스로 고르므로 며칠을 놓쳐도 한 번이면 된다(날짜마다 다른 몫이 아니다).
  { dow: 2, script: "transport-tago.mjs", args: ["--budget-min=30"], timeoutMin: 35, noDryRun: true, noDryRunWhy: KAKAO_DRY_RUN_WHY, catchupAnyMissed: true },
  { dow: 2, script: "infra-kakao.mjs", timeoutMin: 20, noDryRun: true, noDryRunWhy: KAKAO_DRY_RUN_WHY, catchupAnyMissed: true },
  { dow: 5, script: "transport-tago.mjs", args: ["--budget-min=30"], timeoutMin: 35, noDryRun: true, noDryRunWhy: KAKAO_DRY_RUN_WHY, catchupAnyMissed: true },
  { dow: 5, script: "infra-kakao.mjs", timeoutMin: 20, noDryRun: true, noDryRunWhy: KAKAO_DRY_RUN_WHY, catchupAnyMissed: true },
];

/**
 * 주어진 날짜에 due 인 매핑표 항목.
 * @param {Date} date
 * @returns {typeof DAY_TABLE}
 */
export function entriesDueOn(date) {
  const day = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay();
  return DAY_TABLE.filter(
    (e) =>
      // 매일 항목(daily)은 날짜·요일을 보지 않는다(세션605).
      // 주간 항목(dow)과 월간 항목(day)은 배타 — dow 가 있으면 그것만 본다(세션519).
      (e.daily === true || (e.dow !== undefined ? e.dow === dow : e.day === day)) &&
      (!e.months || e.months.includes(month)),
  );
}

/**
 * 주어진 날짜에 due 인 수집기 스크립트 파일명 목록.
 * @param {Date} date
 * @returns {string[]}
 */
export function collectorsDueOn(date) {
  return entriesDueOn(date).map((e) => e.script);
}

/**
 * 이번 회차에 무엇을 돌릴지 — 날짜별 항목(오래된 날부터 · 마지막이 오늘). 순수 함수(날짜·상태를 밖에서 넣는다 · 그집얼마 세션570).
 *
 * 날짜는 `datesToProcess` 그대로(가장 오래된 놓친 하루 + 오늘)이고, `catchupAnyMissed` 항목만 다르다:
 *   ① 버려지는 가운데 날에 그 항목의 날이 있었으면 **오늘 항목 맨 뒤**에 한 번 붙인다(`makeup` = 붙인 것과 그 놓친 날).
 *   ② 보충일과 오늘에 둘 다 걸리면(예: 화요일을 메우는 금요일) 오늘 것만 남긴다 — 한 회차에 두 번 돌지 않는다.
 * @param {string | null | undefined} lastProcessed
 * @param {Date} today
 * @returns {{ days: Array<{ date: string, entries: typeof DAY_TABLE }>, makeup: Array<{ date: string, script: string }> }}
 */
export function planRun(lastProcessed, today) {
  const days = datesToProcess(lastProcessed, today).map((date) => ({ date, entries: entriesDueOn(new Date(`${date}T00:00:00`)) }));
  /** 이번 회차에 이미 자리가 정해진 catchupAnyMissed 수집기 @type {Set<string>} */
  const placed = new Set();
  for (const day of [...days].reverse()) {
    day.entries = day.entries.filter((e) => {
      if (e.catchupAnyMissed !== true) return true;
      if (placed.has(e.script)) return false;
      placed.add(e.script);
      return true;
    });
  }
  /** @type {Array<{ date: string, script: string }>} */
  const makeup = [];
  for (const date of missedDates(lastProcessed, today)) {
    for (const e of entriesDueOn(new Date(`${date}T00:00:00`))) {
      if (e.catchupAnyMissed !== true || placed.has(e.script)) continue;
      placed.add(e.script);
      days[days.length - 1].entries.push(e);
      makeup.push({ date, script: e.script });
    }
  }
  return { days, makeup };
}

/** 요일 라벨 (0=일). --list 게이트 표기용. */
const DOW_LABEL = ["일", "월", "화", "수", "목", "금", "토"];

/**
 * --list 한 줄. 게이트(분기월)를 사람이 읽는 형태로 붙인다.
 * @param {(typeof DAY_TABLE)[number]} e
 * @returns {string}
 */
export function describeEntry(e) {
  /** @type {string[]} */
  const gates = [];
  if (e.months) gates.push(`${e.months.join("·")}월만`);
  const gate = gates.length > 0 ? ` (${gates.join(", ")})` : "";
  const args = e.args?.length ? ` ${e.args.join(" ")}` : "";
  const when =
    e.daily === true ? "매일" : e.dow !== undefined ? `매주 ${DOW_LABEL[e.dow]}요일` : `매월 ${e.day}일`;
  return `${when}${gate}: ${e.script}${args}`;
}

/**
 * 한 항목을 어떻게 부를지 — 수집기 인자 또는 건너뜀 로그 한 줄(세션696 B3).
 * 러너 `--dry-run` 이면 뒤에 `--dry-run` 을 덧붙이되, `noDryRun` 항목은 부르지 않는다(외부 호출 0 · 실패로 안 셈).
 * `needsNaverLand` 항목은 네이버 매물 창구 수집이 꺼져 있으면 부르지 않는다(실패로 안 셈 · 처리일은 그대로 남아 놓친 날도 아님).
 * @param {(typeof DAY_TABLE)[number]} entry
 * @param {string} scriptPath
 * @param {boolean} dryRun
 * @param {boolean} [naverLandOn] 시험 주입용 — 생략하면 스위치 값
 * @returns {{ args: string[] } | { skip: string }}
 */
export function planEntryRun(entry, scriptPath, dryRun, naverLandOn = NAVER_LAND_ENABLED) {
  if (entry.needsNaverLand === true && !naverLandOn) {
    return { skip: `⏭ ${entry.script} — 네이버 매물 창구 수집 꺼짐 — 건너뜀(켜는 법 = scripts/collectors/_naver-land.mjs)` };
  }
  if (dryRun && entry.noDryRun === true) {
    return { skip: `⏭ ${entry.script} — ${entry.noDryRunWhy ?? "--dry-run 미지원 — 건너뜀(미리보기는 수집기 단독 --dry-run --impact-out=<경로>)"}` };
  }
  return { args: [scriptPath, ...(entry.args ?? []), ...(dryRun ? ["--dry-run"] : [])] };
}

/**
 * 수집기 spawnSync 옵션 — `timeoutMin` 이 있는 항목만 시간 상한을 단다(없는 항목은 옛 옵션 그대로 · 그집얼마 세션570).
 * killSignal SIGKILL = Node 문서: 자식이 SIGTERM 을 잡고 안 끝나면 부모가 끝까지 기다린다(수집기는 createReporter 가 SIGTERM 을 잡는다).
 * 윈도에선 둘 다 강제 종료다(2026-12-20 이 PC 실측 — 0.37초에 돌아옴).
 * @param {(typeof DAY_TABLE)[number]} entry
 * @returns {import("node:child_process").SpawnSyncOptions}
 */
export function spawnOptionsFor(entry) {
  if (!(typeof entry.timeoutMin === "number" && entry.timeoutMin > 0)) return { stdio: "inherit" };
  return { stdio: "inherit", timeout: Math.round(entry.timeoutMin * 60_000), killSignal: "SIGKILL" };
}

/**
 * 수집기 실행 결과 판정. 시간 상한에 걸리면(Node: `error.code` ETIMEDOUT · `status` null · `signal` = killSignal — 2026-12-20 실측)
 * 반드시 실패다 — 성공으로 세면 알림도 없이 그날 회차가 빈다. 그 밖엔 옛 판정 그대로(`status !== 0` = 실패 · 글도 같다).
 * @param {{ status: number | null, signal?: string | null, error?: Error }} res
 * @param {number} [timeoutMin]
 * @returns {{ failed: boolean, detail: string }}
 */
export function judgeSpawnResult(res, timeoutMin) {
  if (/** @type {NodeJS.ErrnoException | undefined} */ (res.error)?.code === "ETIMEDOUT") {
    return { failed: true, detail: `시간 상한 ${timeoutMin ?? "?"}분 초과로 끊음 · 신호 ${res.signal ?? "없음"}` };
  }
  if (res.status !== 0) return { failed: true, detail: `exit ${res.status}` };
  return { failed: false, detail: "exit 0" };
}

// ── GitHub 예약 워크플로 꺼짐 감시(세션716 M1 · 👤 11/14 「집 PC 가 GitHub 예약 작업 꺼짐을 감시」) ─────────────
// 공개 레포는 60일 동안 활동이 없으면 GitHub 가 예약(schedule) 워크플로를 스스로 끈다(state = disabled_inactivity).
// 그러면 감시(monitor-collectors.yml)도 함께 꺼져 아무도 알리지 못한다 — 그래서 GitHub 밖(집 PC 러너)이 하루 1회 본다.
// 공개 레포라 토큰 없이 읽는다(시간당 60회 한도 — 하루 1회라 충분). 조회 실패는 러너 본 작업을 막지 않는다(로그 한 줄).
/** 워크플로 목록 주소 — 공개 레포 REST(토큰 없음). 35개(2026-11-14 실측)라 한 쪽(100개)에 다 들어온다. */
export const GH_WORKFLOWS_URL = "https://api.github.com/repos/developer-duno/mibunyang/actions/workflows?per_page=100";
/**
 * 일부러 꺼 둔 워크플로의 `path`(예: ".github/workflows/x.yml") — 여기 든 것은 꺼져 있어도 알리지 않는다.
 * 2026-11-14 실측(`gh api …/actions/workflows --paginate`): 35개 전부 active → 빈 명단.
 * @type {readonly string[]}
 */
export const GH_WORKFLOW_STATE_ALLOWLIST = [];

/** 텔레그램 HTML 모드용 — 워크플로 이름에 `&`·`<` 가 들어가도 메시지가 깨지지 않게. */
function escapeTelegramHtml(/** @type {string} */ s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * 워크플로 목록 응답(글자 그대로)을 판정한다 — DB·네트워크 없는 순수 함수.
 *   ok       = 받은 워크플로가 1개 이상이고 허용 명단 밖에 active 아닌 것이 없다
 *   disabled = 허용 명단 밖에 active 아닌 워크플로가 있다(items = 그 목록)
 *   unknown  = 깨진 JSON·모양이 다름·워크플로 0개 — 「꺼짐 0」으로 읽지 않는다
 * @param {string} text
 * @param {readonly string[]} [allowlist]
 * @returns {{ status: "ok", count: number } | { status: "disabled", count: number, items: Array<{ name: string, path: string, state: string }> } | { status: "unknown", reason: string }}
 */
export function judgeWorkflowStates(text, allowlist = GH_WORKFLOW_STATE_ALLOWLIST) {
  /** @type {any} */
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return { status: "unknown", reason: "응답이 JSON 이 아님" };
  }
  const list = body?.workflows;
  if (!Array.isArray(list)) return { status: "unknown", reason: "응답에 workflows 목록이 없음" };
  if (list.length === 0) return { status: "unknown", reason: "워크플로 0개 — 확인 못 함" };
  const allow = new Set(allowlist);
  const items = list
    .map((w) => ({ name: String(w?.name ?? ""), path: String(w?.path ?? ""), state: String(w?.state ?? "") }))
    .filter((w) => w.state !== "active" && !allow.has(w.path));
  if (items.length === 0) return { status: "ok", count: list.length };
  return { status: "disabled", count: list.length, items };
}

/**
 * 꺼진 워크플로 알림 문장(텔레그램 HTML).
 * @param {Array<{ name: string, path: string, state: string }>} items
 * @returns {string}
 */
export function buildWorkflowDisabledMessage(items) {
  const rows = items.map((w) => `· ${escapeTelegramHtml(w.name || w.path)} (${escapeTelegramHtml(w.path)}) — ${escapeTelegramHtml(w.state)}`);
  return [
    `⚠️ [kosis-local-runner] GitHub 예약 워크플로 꺼짐 ${items.length}개`,
    ...rows,
    "disabled_inactivity = 공개 레포 60일 무활동으로 GitHub 가 끈 것 — 감시(monitor-collectors)도 꺼졌을 수 있습니다.",
    "다시 켜기: GitHub → Actions → 그 워크플로 → 「Enable workflow」",
  ].join("\n");
}

/**
 * 하루 1회 GitHub 워크플로 상태를 보고, 꺼진 것이 있으면 텔레그램으로 알린다.
 * **절대 던지지 않는다** — 조회·판정·전송 어디서 실패해도 로그 한 줄만 남기고 결과를 돌려준다(러너 본 작업 보호).
 * @param {{ fetchImpl?: typeof fetch, send?: (text: string) => Promise<{ sent: boolean, reason?: string }>, allowlist?: readonly string[] }} [deps]
 * @returns {Promise<{ status: "ok" | "disabled" | "unknown", sent?: boolean, reason?: string }>}
 */
export async function checkGithubWorkflowStates(deps = {}) {
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const res = await fetchImpl(GH_WORKFLOWS_URL, {
      headers: { "User-Agent": "mibunyang-local-runner", Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      log(PHASE, `GitHub 워크플로 상태 확인 못 함: HTTP ${res.status}(본 작업은 계속)`);
      return { status: "unknown", reason: `HTTP ${res.status}` };
    }
    const judged = judgeWorkflowStates(await res.text(), deps.allowlist ?? GH_WORKFLOW_STATE_ALLOWLIST);
    if (judged.status === "unknown") {
      log(PHASE, `GitHub 워크플로 상태 확인 못 함: ${judged.reason}(본 작업은 계속)`);
      return judged;
    }
    if (judged.status === "ok") {
      log(PHASE, `GitHub 워크플로 ${judged.count}개 전부 켜짐`);
      return { status: "ok" };
    }
    logError(PHASE, `GitHub 예약 워크플로 꺼짐 ${judged.items.length}개: ${judged.items.map((w) => `${w.path}(${w.state})`).join(", ")}`);
    // 전송 실패는 「확인 못 함」이 아니다(확인은 됐다) — 따로 잡아 disabled 로 돌려준다(연속 셈이 섞이지 않게 · 세션716 보완 F3).
    const sent = await sendSafely(deps.send, buildWorkflowDisabledMessage(judged.items), "워크플로 꺼짐 알림");
    return { status: "disabled", sent };
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    try {
      log(PHASE, `GitHub 워크플로 상태 확인 실패: ${reason}(본 작업은 계속)`);
    } catch {
      /* 로그도 실패하면 조용히 — 본 작업 보호가 우선 */
    }
    return { status: "unknown", reason };
  }
}

/** 텔레그램 1통 — 던지지 않는다. @param {((text: string) => Promise<{ sent: boolean, reason?: string }>) | undefined} send @param {string} text @param {string} label */
async function sendSafely(send, text, label) {
  try {
    const r = await (send ?? sendTelegram)(text);
    if (!r.sent) logError(PHASE, `텔레그램 미전송(${label}): ${r.reason ?? "unknown"}`);
    return r.sent;
  } catch (e) {
    try {
      logError(PHASE, `텔레그램 전송 실패(${label}): ${e instanceof Error ? e.message : String(e)}`);
    } catch {
      /* 본 작업 보호가 우선 */
    }
    return false;
  }
}

// ── 「확인 못 함」 연속 셈(세션716 보완 F3) — 레포가 비공개로 바뀌었거나 조회가 막히면 위 감시가 조용히 죽는다 ─────
/** 이 회차째 연속이면 첫 알림(3일 = 일시 장애 아님). */
export const GH_UNKNOWN_ALERT_AT = 3;
/** 첫 알림 뒤엔 이 회차마다 한 번(3 → 10 → 17 …). */
export const GH_UNKNOWN_REPEAT_EVERY = 7;

/**
 * 다음 연속 회차 수 — 「확인 못 함」이면 +1, 확인에 성공(ok·disabled)하면 0. 순수 함수.
 * @param {number} prev
 * @param {"ok" | "disabled" | "unknown"} status
 * @returns {number}
 */
export function nextGhUnknownStreak(prev, status) {
  return status === "unknown" ? Math.max(0, Math.floor(prev) || 0) + 1 : 0;
}

/**
 * 이 연속 회차에서 알릴지 — 3회차에 처음, 그 뒤 7회차마다(10·17·…). 순수 함수.
 * @param {number} streak
 * @returns {boolean}
 */
export function shouldAlertGhUnknown(streak) {
  return streak >= GH_UNKNOWN_ALERT_AT && (streak - GH_UNKNOWN_ALERT_AT) % GH_UNKNOWN_REPEAT_EVERY === 0;
}

/** 상태 파일(`.kosis-local-runner-state.json` — 마지막 처리일과 같은 파일)의 연속 회차 칸 읽기. 없거나 깨졌으면 0. */
export function readGhUnknownStreak(statePath = STATE_PATH) {
  const v = readStateObject(statePath).ghUnknownStreak;
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
}

/** 연속 회차 칸 쓰기(다른 칸은 합쳐 둔다). 실패해도 던지지 않는다 — 셈을 못 남길 뿐. */
export function writeGhUnknownStreak(/** @type {number} */ n, statePath = STATE_PATH) {
  try {
    writeFileSync(statePath, JSON.stringify({ ...readStateObject(statePath), ghUnknownStreak: n }, null, 2), "utf8");
    return true;
  } catch (e) {
    try {
      logError(PHASE, `상태 파일 기록 실패(ghUnknownStreak · ${statePath}): ${e instanceof Error ? e.message : String(e)}`);
    } catch {
      /* 본 작업 보호가 우선 */
    }
    return false;
  }
}

/**
 * 하루 1회 GitHub 워크플로 상태 확인 + 「확인 못 함」 연속 셈. **절대 던지지 않는다.**
 * main 은 이것만 부른다(probe 는 `checkGithubWorkflowStates`).
 * @param {{ fetchImpl?: typeof fetch, send?: (text: string) => Promise<{ sent: boolean, reason?: string }>, allowlist?: readonly string[], statePath?: string }} [deps]
 * @returns {Promise<{ status: "ok" | "disabled" | "unknown", sent?: boolean, reason?: string, unknownStreak?: number, streakAlertSent?: boolean }>}
 */
export async function runGithubWorkflowWatch(deps = {}) {
  const result = await checkGithubWorkflowStates(deps);
  try {
    const statePath = deps.statePath ?? STATE_PATH;
    const streak = nextGhUnknownStreak(readGhUnknownStreak(statePath), result.status);
    writeGhUnknownStreak(streak, statePath);
    if (!shouldAlertGhUnknown(streak)) return { ...result, unknownStreak: streak };
    const text =
      `⚠️ [kosis-local-runner] GitHub 워크플로 상태를 ${streak}일째(연속 ${streak}회차) 확인 못 함 — 레포가 비공개로 바뀌었거나 조회가 막혔습니다\n` +
      `마지막 이유: ${escapeTelegramHtml(result.reason ?? "알 수 없음")}\n` +
      `이 상태가 이어지면 ${GH_UNKNOWN_REPEAT_EVERY}일마다 다시 알립니다.`;
    const streakAlertSent = await sendSafely(deps.send, text, "워크플로 확인 못 함 알림");
    return { ...result, unknownStreak: streak, streakAlertSent };
  } catch {
    return result;
  }
}

async function main() {
  loadEnv();
  const dryRun = process.argv.includes("--dry-run");
  const dateArg = process.argv.find((a) => a.startsWith("--date="));
  const date = dateArg ? new Date(dateArg.slice(7)) : new Date();

  if (process.argv.includes("--list")) {
    for (const e of DAY_TABLE) log(PHASE, describeEntry(e));
    return;
  }

  // 놓친 날 보충 — `--date=` 강제나 `--no-catchup` 이면 그 날 하나만 본다.
  // (세션521: 스케줄러가 놓친 발화를 뒤늦게 실행하면 러너가 "오늘" 로만 판단해 그 날을 영영 건너뛴다)
  const noCatchup = process.argv.includes("--no-catchup") || Boolean(dateArg);
  const lastProcessed = noCatchup ? null : readLastProcessed();
  const { days, makeup } = planRun(lastProcessed, date); // 상태 없음(noCatchup 포함)이면 그 날 하나
  const targets = days.map((d) => d.date);
  const missedCount = targets.length - 1;
  if (missedCount > 0) {
    log(PHASE, `놓친 날 보충: ${targets.slice(0, -1).join(", ")} (마지막 처리 ${lastProcessed})`);
  }
  if (makeup.length > 0) {
    log(PHASE, `놓친 화·금 따로 보충(이번 회차에 한 번): ${makeup.map((m) => `${m.script}(${m.date})`).join(", ")}`);
  }
  if (lastProcessed && isCatchupStale(daysBetween(lastProcessed, ymd(date)))) {
    // 조용히 몰아서 돌리지 않는다 — 쿼터도 위험하고, 이만큼 밀렸으면 원인부터 봐야 한다.
    logError(
      PHASE,
      `마지막 처리(${lastProcessed}) 이후 ${daysBetween(lastProcessed, ymd(date))}일 경과 — ` +
        `가장 오래된 ${MAX_CATCHUP_PER_RUN}일만 메우고 나머지 놓친 날은 건너뜁니다(교통·편의시설은 따로 한 번 보충). 빠진 날은 --date=YYYY-MM-DD 로 직접 보충하세요.`,
    );
  }

  // 예약 실행(소급 포함)일 때만 하루 1회 — 수동 `--date=`·`--dry-run` 은 건너뛴다. 던지지 않는 함수라 본 작업을 막지 않는다(세션716 M1).
  if (!dryRun && !dateArg) await runGithubWorkflowWatch();

  /** @type {string[]} */
  const failures = [];
  /** @type {string[]} */
  const ranAll = [];

  for (const { date: targetStr, entries: dueEntries } of days) {
    const due = dueEntries.map((e) => e.script);
    if (due.length === 0) {
      log(PHASE, `${targetStr}: due 수집기 없음`);
      continue;
    }
    log(PHASE, `${targetStr}: ${due.length}개 실행 — ${due.join(", ")}${dryRun ? " (dry-run)" : ""}`);
    ranAll.push(...due);
    for (const entry of dueEntries) {
      const script = entry.script;
      const scriptPath = path.join(COLLECTORS_DIR, script);
      const plan = planEntryRun(entry, scriptPath, dryRun);
      if ("skip" in plan) {
        log(PHASE, plan.skip);
        continue;
      }
      log(PHASE, `▶ ${script}${entry.args?.length ? ` ${entry.args.join(" ")}` : ""}`);
      const res = spawnSync(process.execPath, plan.args, spawnOptionsFor(entry));
      const verdict = judgeSpawnResult(res, entry.timeoutMin);
      if (verdict.failed) {
        failures.push(script);
        logError(PHASE, `${script} 실패 (${verdict.detail})`);
      }
    }
  }

  const dateStr = targets[targets.length - 1];
  // 실패해도 기록한다 — 안 그러면 같은 날을 매일 재시도해 쿼터만 태운다. 실패는 아래 텔레그램이 알린다.
  if (!dryRun && !dateArg) writeLastProcessed(dateStr);

  if (ranAll.length === 0) {
    log(PHASE, `${dateStr}: due 수집기 없음 — 종료`);
    return;
  }
  const due = ranAll;

  if (failures.length > 0) {
    // 알림 실패가 러너를 죽이면 안 됨 (notify-telegram 철학) — best-effort.
    // sendTelegram 은 throw 하지 않고 {sent,reason} 반환 — 미전송(키 미설정 등)을 로그로 남겨 무음 차단.
    try {
      const res = await sendTelegram(
        `🔴 [kosis-local-runner] ${dateStr} 실패 ${failures.length}/${due.length}: ${failures.join(", ")}\n${process.cwd()} 로그 확인 필요`,
      );
      if (!res.sent) logError(PHASE, `텔레그램 미전송: ${res.reason ?? "unknown"}`);
    } catch {
      /* best-effort */
    }
    process.exit(1);
  }

  log(PHASE, `완료: ${due.length}개 전부 성공`);
}

const argv1 = process.argv[1];
const isCLI =
  !!argv1 && import.meta.url.endsWith(argv1.replace(/\\/g, "/").split("/").pop() ?? "");
if (isCLI) {
  main().catch((/** @type {unknown} */ err) => {
    logError(PHASE, err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
