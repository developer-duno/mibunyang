// @ts-check
/**
 * 국토부 공동주택 기본정보 → 건물 상세 (주차, 최고층, 난방방식, 복도유형) 수집기
 *
 * API: 국토교통부 공동주택 서비스
 *   - AptListService3 (#15057332): 시도별 단지 목록
 *   - AptBasisInfoServiceV5: 단지 기본 정보 (getAphusBassInfoV5, 2026-08-19 data.go.kr
 *     인증체계 개편으로 V4에서 교체 — 필드명은 V4와 동일)
 *   - AptBasisInfoServiceV5: 단지 상세 정보 (getAphusDtlInfoV5) — 주차, 난방, 복도 등
 *
 * 세션 358 정정: energy_grade(kaptdEcnt=승강기대수 오인) + 건폐율/용적률(kaptdBcRat/
 * kaptdVlRat=응답에 없는 죽은 코드) 추출 제거. 건폐율/용적률은 네이버(sync-naver-complex)가 채움.
 *
 * 사용법:
 *   node scripts/collectors/molit-building-info.mjs              (Supabase UPDATE)
 *   node scripts/collectors/molit-building-info.mjs --dry-run    (미리보기만)
 *   node scripts/collectors/molit-building-info.mjs --force      (이미 데이터 있는 단지도 대상 — 단 세션589 K6 부터
 *                                                                빈칸만 채운다: 값이 있는 칸은 덮지 않는다)
 *
 * 필요 환경변수:
 *   MOLIT_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY
 */
import { loadEnv, getSupabase, log, logError, sleep, recordApiQuota, recordCollectorRun, selectAll, setupGracefulShutdown } from "./_shared.mjs";
import {
  SIDO_CODE, API_DETAIL_BASE, REQUEST_DELAY, KAPT_LIST_PAGE_SIZE,
  molitApiCall, fetchSidoAptList, createKaptFailureGate, kaptTransientRetryCount, pickHouseholds,
} from "./_molit-api.mjs";
import { pickKaptMatch, usedateConsistent, nearSiblingKaptWindow, siblingKaptWindowText, SIBLING_KAPT_LEAD_MIN } from "./_match-gates.mjs";

/**
 * @typedef {{ id: string; name: string; region: string | null; gu: string | null; address: string | null; parking_ratio: number | null; max_floor: number | null; heating: string | null; corridor_type: string | null; completion: string | null; bjd_code: string | null }} BuildingAptTarget
 * @typedef {Record<string, unknown>} BuildingDetail
 * @typedef {{ parking_ratio: number | null; max_floor: number | null; heating: string | null; corridor_type: string | null }} BuildingInfo
 */

loadEnv();

const PHASE = "molit-building";
const API_KEY = process.env.MOLIT_KEY;
if (!API_KEY) {
  logError(PHASE, "MOLIT_KEY 환경변수 필요 (data.go.kr 인증키)");
  process.exit(1);
}

// ── 단지 기본+상세 조회 (V4: 두 엔드포인트 병합) ─────────────
/**
 * `onCall` — K-apt 호출 **직전마다** 부른다(쿼터 셈 — 기본정보에서 던지면 1, 상세에서 던지면 2. 재검사 🟡2).
 * @param {string} kaptCode
 * @param {() => void} [onCall]
 * @returns {Promise<BuildingDetail | null>}
 */
export async function fetchAptDetail(kaptCode, onCall = () => {}) {
  // 기본 정보 (세대수, 최고층 등)
  onCall();
  const bassJson =/** @type {{ response?: { body?: { item?: BuildingDetail; items?: { item?: BuildingDetail } } } }} */ (await molitApiCall(PHASE, API_DETAIL_BASE, "getAphusBassInfoV5", { kaptCode }, API_KEY || ""));
  const bassBody = bassJson?.response?.body;
  const bass = bassBody?.item ?? bassBody?.items?.item ?? null;

  await sleep(REQUEST_DELAY);

  // 상세 정보 (주차, 에너지, 구조 등)
  onCall();
  const dtlJson =/** @type {{ response?: { body?: { item?: BuildingDetail; items?: { item?: BuildingDetail } } } }} */ (await molitApiCall(PHASE, API_DETAIL_BASE, "getAphusDtlInfoV5", { kaptCode }, API_KEY || ""));
  const dtlBody = dtlJson?.response?.body;
  const dtl = dtlBody?.item ?? dtlBody?.items?.item ?? null;

  if (!bass && !dtl) return null;
  return { ...bass, ...dtl }; // 두 응답 병합
}

// ── 상세 필드 추출 (V4 응답 기준) ────────────────────────────
/**
 * @param {BuildingDetail} detail
 * @returns {BuildingInfo}
 */
export function extractBuildingInfo(detail) {
  /** @param {unknown} v */
  const safeInt = (v) => { const n = parseInt(String(v ?? ""), 10); return isNaN(n) ? null : n; };

  // 주차: V4에서 kaptdPcnt(지상) + kaptdPcntu(지하) 합산
  const groundParking = safeInt(detail.kaptdPcnt) || 0;
  const underParking = safeInt(detail.kaptdPcntu) || 0;
  const totalParking = groundParking + underParking;
  const totalHouseholds = pickHouseholds(detail); // kaptdaCnt 는 부풀 때가 있다 — 그대로 나누면 비율이 반토막 난다
  // 0대/세대인 아파트는 없다 — 반올림 결과가 0 이면 그건 "값"이 아니라 "안 잰 것"이다
  // (세션538 적대검증 실측: 주차1/세대300, 주차1/세대201, 주차2/세대500 이 전부 0.00 으로
  // 반올림된다). 그렇게 박힌 0 은 옛 대상 선정(`parking_ratio.is.null` 만)에 다시 안 걸려
  // 영구 화석이 됐다 — 아래 `.or(...)` 에 `.eq.0` 을 더한 것이 그 짝이다.
  const rawParkingRatio = (totalParking > 0 && totalHouseholds)
    ? Math.round((totalParking / totalHouseholds) * 100) / 100
    : null;
  const parkingRatio = rawParkingRatio != null && rawParkingRatio > 0 ? rawParkingRatio : null;

  // 에너지 효율 등급: 수집 안 함 (세션 358 정정).
  // kaptdEcnt/kaptdEcntp 는 에너지등급이 아니라 "승강기 대수(승용)" 필드 — raw API 실측
  // 결과 값 분포 0/5/8/21 = 등급(1~7) 불가. 주거용 아파트 에너지효율등급은 공공
  // data.go.kr API 미제공 (scripts/CLAUDE.md "BldEngyHubService 한계" 참조).

  // 최고층: V4에서 ktownFlrNo가 실제 최고층
  const highFloor = safeInt(detail.ktownFlrNo) || null;

  // 내진설계/녹색건축: V4 API에서 필드 제거됨 — 별도 추론(calc-quake-design)으로 처리

  // 난방방식: Bass에서 codeHeatNm (예: "개별난방", "지역난방", "중앙난방")
  const heating = /** @type {string | null} */ (detail.codeHeatNm ?? null) || null;

  // 복도유형: Bass에서 codeHallNm (예: "복도식", "계단식", "혼합식")
  const corridor_type = /** @type {string | null} */ (detail.codeHallNm ?? null) || null;

  // 건폐율/용적률: 수집 안 함 (세션 358 정정).
  // kaptdBcRat/kaptdVlRat 는 getAphus*InfoV4 응답에 존재하지 않아 항상 null = 죽은 코드였음
  // (raw API Bass 31개 키 전수 덤프로 확인). 실제 building_coverage_ratio/floor_area_ratio 는
  // 네이버(complexes 테이블) → sync-naver-complex.mjs L328-330/L363-364 가 채움.

  return {
    parking_ratio: parkingRatio,
    max_floor: highFloor,
    heating,
    corridor_type,
  };
}

// ── DB 업데이트 ─────────────────────────────────────────────
/**
 * @param {ReturnType<typeof getSupabase>} sb
 * @param {string} aptId
 * @param {BuildingInfo} info
 * @param {boolean} dryRun
 */
export async function updateBuilding(sb, aptId, info, dryRun) {
  // null 필드는 업데이트에서 제외 (기존 데이터 보존)
  /** @type {Record<string, unknown>} */
  const row = {};
  if (info.parking_ratio != null) row.parking_ratio = info.parking_ratio;
  if (info.max_floor != null) row.max_floor = info.max_floor;
  if (info.heating != null) row.heating = info.heating;
  if (info.corridor_type != null) row.corridor_type = info.corridor_type;

  if (Object.keys(row).length === 0) return false;

  row.updated_at = new Date().toISOString();

  if (dryRun) {
    log(PHASE, `  [DRY-RUN] ${aptId}: ${JSON.stringify(row)}`);
    return true;
  }

  const { error } = await sb.from("apartments").update(row).eq("id", aptId);
  if (error) {
    logError(PHASE, `  ${aptId} UPDATE 실패: ${error.message}`);
    return false;
  }
  return true;
}

/**
 * K6(세션589) — **빈칸만 채운다.** 이미 값이 있는 칸은 K-apt 값이 달라도 null 로 바꿔 쓰기에서 뺀다.
 *
 * 옛 동작: 대상(주차 또는 최고층이 비거나 0)이면 값 있는 칸을 **전부** 썼다 — 최고층만 비어도 주차·
 * 난방·복도유형까지 덮었다(조사반 G R1-G2). 빈칸 = null · 0(주차·최고층의 0-sentinel, 세션538) · 빈 문자열.
 * @param {BuildingInfo} info
 * @param {{ parking_ratio?: number | null; max_floor?: number | null; heating?: string | null; corridor_type?: string | null }} current
 * @returns {BuildingInfo}
 */
export function onlyEmptyFields(info, current) {
  /** @param {unknown} v */
  const emptyNum = (v) => v == null || Number(v) === 0;
  /** @param {unknown} v */
  const emptyStr = (v) => v == null || String(v).trim() === "";
  return {
    parking_ratio: emptyNum(current.parking_ratio) ? info.parking_ratio : null,
    max_floor: emptyNum(current.max_floor) ? info.max_floor : null,
    heating: emptyStr(current.heating) ? info.heating : null,
    corridor_type: emptyStr(current.corridor_type) ? info.corridor_type : null,
  };
}

// ── 메인 ─────────────────────────────────────────────────────
/**
 * `opts.now` — 입주 여부 판정 시각(시험 주입용, 기본 지금).
 * `opts.clock` — 그집얼마 창 판정에 쓰는 "지금"(목록·단지마다 다시 부른다 · 시험 주입용). 없으면 `opts.now` 고정, 그것도 없으면 실제 시각.
 * @param {{ now?: Date; clock?: () => Date }} [opts]
 */
export async function main(opts = {}) {
  const now = opts.now ?? new Date();
  const clock = opts.clock ?? (opts.now ? () => /** @type {Date} */ (opts.now) : () => new Date());
  const dryRun = process.argv.includes("--dry-run");
  const force = process.argv.includes("--force");
  if (dryRun) log(PHASE, "=== DRY-RUN 모드 ===");

  const isInterrupted = setupGracefulShutdown(PHASE);  // 세션 321: graceful shutdown
  const sb = getSupabase();

  // 1. 대상 아파트 조회 (건물 상세 미수집, selectAll: 1000행 제한 자동 페이지네이션)
  const data = /** @type {BuildingAptTarget[] | null} */ (await selectAll((s) => {
    let q = s.from("apartments")
      .select("id, name, region, gu, address, parking_ratio, max_floor, heating, corridor_type, completion, bjd_code");
    if (!force) {
      // 0-sentinel 대상도 재수집(세션538) — 반올림 0(위 extractBuildingInfo 참조)이 이미
      // 박힌 행은 `.is.null` 만으론 다시 안 잡혀 영구 화석이 된다. 실측: 지금 이 조건으로
      // 대상 수가 안 늘어나는 게 정상이다(현재 0 인 행 0건) — 늘면 이 .or 문법이 잘못된 것.
      q = q.or("parking_ratio.is.null,parking_ratio.eq.0,max_floor.is.null,max_floor.eq.0");
    }
    return q;
  }, sb, "id")); // 고유키 커서 — 무정렬 OFFSET 은 큰 표에서 행을 잃는다(unordered-pagination-loses-rows.md)
  const targets = data ?? [];
  log(PHASE, `대상: ${targets.length}건 ${force ? "(전체 재수집)" : "(상품성 필드 null 포함)"}`);

  if (!targets.length) { log(PHASE, "대상 없음, 종료"); return; }

  // 2. 지역별 그룹핑
  /** @type {Record<string, BuildingAptTarget[]>} */
  const regionGroups = {};
  for (const t of targets) {
    const r = t.region || "기타";
    if (!regionGroups[r]) regionGroups[r] = [];
    regionGroups[r].push(t);
  }

  let updated = 0, skipped = 0, failed = 0, apiCalls = 0;
  /** @type {string | null} 회차 중단 사유 — K-apt 결과 코드·연속 실패(세션589 R2·보완 B3·B4). error_message 로 남는다 */
  let abortMessage = null;
  /** @type {string | null} 그집얼마 창 때문에 멈춘 사유(SIBLING_KAPT_WINDOW …) — 보완 B1 */
  let windowStop = null;
  const gate = createKaptFailureGate();
  /** 회차 시작 때의 일시 재시도 누적 호출 수 — 끝에서 차이를 쿼터 기록에 더한다(재검사 🟡2) */
  const retryBase = kaptTransientRetryCount();
  /** 처리했거나 통째로 건너뛴 대상 수 — 창 때문에 멈추면 나머지(targets.length − handled)를 skip 으로 남긴다 */
  let handled = 0;
  const stopForWindow = () => {
    if (!nearSiblingKaptWindow(clock())) return false;
    const left = targets.length - handled;
    windowStop = `SIBLING_KAPT_WINDOW 그집얼마 K-apt 창(KST ${siblingKaptWindowText()}) 또는 시작 ${SIBLING_KAPT_LEAD_MIN}분 전이라 멈춤 — 남은 ${left}곳 다음 회차`;
    skipped += left;
    return true;
  };

  // 3. 지역별 API 호출 → 매칭 → 상세 조회
  //    그집얼마 창 검사는 시작 때(첫 목록 전)와 목록·단지마다(세션589 보완 B1 — 검사 A1·C1: 이 수집기에는 창 검사가 없었다.
  //    10일 회차는 housing-permits 뒤에 시작하고, 러너는 놓친 날을 같은 실행에 이어 돈다).
  regionLoop: for (const [region, regionTargets] of Object.entries(regionGroups)) {
    if (isInterrupted()) break;  // 세션 321: graceful shutdown (외부 region loop)
    if (stopForWindow()) break;
    const sidoCode = SIDO_CODE[region];
    if (!sidoCode) { log(PHASE, `  ${region}: 시도코드 매핑 없음, 건너뜀`); skipped += regionTargets.length; handled += regionTargets.length; continue; }

    log(PHASE, `\n${region} (${sidoCode}): ${regionTargets.length}건`);

    let aptList;
    try {
      aptList = await fetchSidoAptList(PHASE, sidoCode, API_KEY || "");
      apiCalls += Math.ceil(aptList.length / KAPT_LIST_PAGE_SIZE) || 1; // 페이지네이션 횟수
      gate.success();
      await sleep(REQUEST_DELAY);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logError(PHASE, `  목록 조회 실패: ${msg}`);
      failed += regionTargets.length;
      handled += regionTargets.length;
      apiCalls++; // 던진 목록 호출도 1회(재검사 🟡2 — 결과 코드 아닌 실패도 쿼터를 쓴다)
      const stop = gate.failure(err);
      if (stop) { abortMessage = stop; break; }
      continue;
    }

    if (!aptList.length) {
      log(PHASE, `  API 목록 0건`);
      skipped += regionTargets.length;
      handled += regionTargets.length;
      continue;
    }

    log(PHASE, `  API 목록: ${aptList.length}건`);

    for (const target of regionTargets) {
      if (isInterrupted()) break;  // 세션 321: graceful shutdown
      if (stopForWindow()) break regionLoop;
      handled++;
      // 짝 짓기 게이트(세션589 K1·K2·K3·K5) — 완공월·입주 후·같은 시군구·차수·이름 0.6 · 동점이면 안 붙임
      const pick = pickKaptMatch(target, aptList, { now });
      const match = pick.match;
      if (!match) {
        log(PHASE, `    ${target.name}: 매칭 안 함 — ${pick.reason}`);
        skipped++;
        continue;
      }

      const kaptCode = match.kaptCode;
      if (!kaptCode) { skipped++; continue; }

      try {
        await sleep(REQUEST_DELAY);
        // Bass + Dtl 2개 엔드포인트 — 부를 때마다 센다(던져도 그때까지 부른 만큼, 재검사 🟡2)
        const detail = await fetchAptDetail(kaptCode, () => { apiCalls++; });
        gate.success(); // K-apt 호출이 이 단지에서 끝까지 됐다 — 연속 실패 수를 0 으로
        if (!detail) { log(PHASE, `    ${target.name}: 상세 조회 실패`); failed++; continue; }

        // K4 — 사용승인일이 우리 완공월과 24개월 넘게 다르면 그 짝을 버린다(이름만 닮은 다른 단지)
        if (!usedateConsistent(target.completion, detail.kaptUsedate)) {
          log(PHASE, `    ${target.name}: 사용승인일 불일치 (kaptUsedate=${detail.kaptUsedate ?? "없음"}, completion=${target.completion}, kaptCode=${kaptCode}) — 쓰지 않음`);
          skipped++;
          continue;
        }

        // K6 — 빈칸만 채운다(이미 값이 있는 칸은 K-apt 값이 달라도 안 덮는다)
        const info = onlyEmptyFields(extractBuildingInfo(detail), target);
        log(PHASE, `    ${target.name}: parking=${info.parking_ratio}, floor=${info.max_floor}, heating=${info.heating}, corridor=${info.corridor_type}`);

        const ok = await updateBuilding(sb, target.id, info, dryRun);
        if (ok) updated++;
        else skipped++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logError(PHASE, `    ${target.name}: ${msg}`);
        failed++;
        // 일시·fatal 코드는 즉시, 10·11 과 결과 코드 아닌 실패는 연속 5건이면 회차를 멈춘다(세션589 보완 B3·B4)
        const stop = gate.failure(err);
        if (stop) { abortMessage = stop; break regionLoop; }
      }
    }
  }

  if (windowStop) log(PHASE, windowStop);
  if (abortMessage) {
    logError(PHASE, `${abortMessage} — 회차 중단(벌칙 중 계속 부르면 길어진다). 남은 대상은 다음 회차`);
  }

  const retryCalls = kaptTransientRetryCount() - retryBase;
  apiCalls += retryCalls;
  log(PHASE, `\n=== 완료 ===`);
  log(PHASE, `갱신: ${updated}, 건너뜀: ${skipped}, 실패: ${failed}, API: ${apiCalls}회(일시 재시도 ${retryCalls}회 포함)`);

  if (!dryRun) await recordApiQuota("molit-building-info", "MOLIT_KEY", apiCalls);
  // 회차 중단은 error_message 머리말 KAPT_RESULT_<코드> · KAPT_FETCH_FAIL 로(세션589 R2·보완 B4),
  // 그집얼마 창 때문에 멈춘 회차는 SIBLING_KAPT_WINDOW 로 남긴다(감시 ⑮ 가 읽는다 — 보완 B2).
  await recordCollectorRun(PHASE, { ok: updated, skip: skipped, fail: failed, errorMessage: abortMessage ?? windowStop });
  if (failed > 0) process.exit(1);
}

const argv1 = process.argv[1];
const isCLI = argv1 && import.meta.url.endsWith((argv1.replace(/\\/g, "/").split("/").pop()) || "");
if (isCLI) main().catch(err => { const msg = err instanceof Error ? err.message : String(err); logError(PHASE, msg); process.exit(1); });
