// @ts-check
/**
 * 환경 데이터(view) 수집기 — Kakao 키워드 검색 기반
 *
 * 조망 분류:
 *   블루 — 반경 1km 내 하천/호수/바다 발견
 *   그린 — 반경 1km 내 대형 공원/산 발견 (블루 없을 때)
 *   천공 — 블루/그린 모두 없을 때
 *
 * 사용법:
 *   node scripts/collectors/environment.mjs              (Supabase 업데이트)
 *   node scripts/collectors/environment.mjs --dry-run    (미리보기만)
 *   node scripts/collectors/environment.mjs --json       (apartments.json 직접 업데이트)
 */
import { readFileSync, writeFileSync } from "fs";
import { resolve } from "path";
import { spawnSync } from "node:child_process";
import { loadEnv, getSupabase, log, logError, fetchWithRetry, sleep, ROOT, createReporter, recordCollectorRun, selectAll } from "./_shared.mjs";

// 세션 504: 매월 도는데 collector_runs 행이 0개라 감시 사각이었다.
const PHASE = "environment";

loadEnv();

const SEARCH_RADIUS = 1000; // 1km

// ── 블루 조망 키워드 (수계) ─────────────────────────────────
const BLUE_KEYWORDS = ["하천", "강", "호수", "저수지", "해수욕장", "바다"];
// ── 그린 조망 키워드 ────────────────────────────────────────
const GREEN_KEYWORDS = ["공원", "산", "수목원", "자연휴양림", "생태공원"];

/**
 * @typedef {Object} KakaoPlaceItem
 * @property {string} place_name
 * @property {string} y
 * @property {string} x
 * @property {string} [distance]
 */

/**
 * @typedef {Object} EnvAptRow
 * @property {string} id
 * @property {string} [name]
 * @property {number|null} [lat]
 * @property {number|null} [lng]
 * @property {string|null} [view]
 */

// ── Kakao 키워드 검색 ───────────────────────────────────────
/**
 * @param {number} lat
 * @param {number} lng
 * @param {string} keyword
 * @returns {Promise<KakaoPlaceItem[]>}
 */
async function searchKeyword(lat, lng, keyword) {
  const kakaoKey = process.env.KAKAO_KEY;
  const url = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(keyword)}&x=${lng}&y=${lat}&radius=${SEARCH_RADIUS}&sort=distance&size=3`;
  const res = await fetchWithRetry(url, {
    headers: { Authorization: `KakaoAK ${kakaoKey}` },
  });
  const data = /** @type {{ documents?: KakaoPlaceItem[] }} */ (await res.json());
  // 세션548: documents 가 없는 200 은 0건이 아니라 모양 이상 — 0건으로 받으면 "천공" 근거가 된다.
  if (!Array.isArray(data?.documents)) throw new Error("응답에 documents 배열이 없음");
  return data.documents;
}

// ── 조망 판정 ───────────────────────────────────────────────
/**
 * 세션548: **질의가 하나라도 오류면 "없음"을 단정하지 않는다.** 옛 코드는 전부 오류일 때만 null 이라,
 * 일부가 429 로 죽고 나머지가 0건이면 "천공"(주변에 물·공원 없음)을 apartments.view 에 썼다 —
 * 오류 난 질의가 바로 그 하천·공원이었을 수 있다. 판정이 서는 것은 "찾았다"뿐이다:
 *   - 블루 질의 하나라도 결과가 있으면 블루(블루가 최우선이라 다른 질의 오류와 무관)
 *   - 블루 질의에 오류가 있었으면 그린·천공은 단정 못 함 → null(그린 질의도 안 부른다)
 *   - 그린 질의 하나라도 결과가 있으면 그린 / 그린 질의에 오류가 있었으면 천공 단정 못 함 → null
 * null 은 호출부에서 fail 로 세고 DB 에 안 쓴다(view 가 비어 다음 회차가 다시 본다).
 * @param {number} lat
 * @param {number} lng
 * @param {(lat: number, lng: number, keyword: string) => Promise<KakaoPlaceItem[]>} [search] 시험용 주입
 * @returns {Promise<"블루"|"그린"|"천공"|null>}
 */
export async function classifyView(lat, lng, search = searchKeyword) {
  let blueErrors = 0;
  let greenErrors = 0;

  // 블루 체크
  for (const kw of BLUE_KEYWORDS) {
    try {
      const results = await search(lat, lng, kw);
      if (results.length > 0) return "블루";
    } catch (err) {
      blueErrors++;
      const msg = err instanceof Error ? err.message : String(err);
      logError("classify", `블루 "${kw}": ${msg}`);
    }
    await sleep(80);
  }
  if (blueErrors > 0) return null; // 블루를 다 못 봤다 — 그린·천공 단정 불가

  // 그린 체크
  for (const kw of GREEN_KEYWORDS) {
    try {
      const results = await search(lat, lng, kw);
      if (results.length > 0) return "그린";
    } catch (err) {
      greenErrors++;
      const msg = err instanceof Error ? err.message : String(err);
      logError("classify", `그린 "${kw}": ${msg}`);
    }
    await sleep(80);
  }
  if (greenErrors > 0) return null; // 그린을 다 못 봤다 — 천공 단정 불가

  return "천공";
}

// ── 메인 ─────────────────────────────────────────────────────
async function main() {
  // 리포터는 반드시 루프 이전에 — 루프 뒤면 SIGTERM 등록이 0회라 무효(infra-kakao 선례).
  const rpt = createReporter(PHASE);
  const dryRun = process.argv.includes("--dry-run");
  const jsonMode = process.argv.includes("--json");

  if (!process.env.KAKAO_KEY) {
    logError("env", "KAKAO_KEY 환경변수가 필요합니다");
    process.exit(1);
  }

  // 1. 아파트 데이터 로드
  /** @type {EnvAptRow[]} */
  let apartments;
  /** @type {Record<string, unknown> | null} */
  let rawWrapper = null;
  if (jsonMode) {
    const jsonPath = resolve(ROOT, "public/data/apartments.json");
    const raw = JSON.parse(readFileSync(jsonPath, "utf8"));
    rawWrapper = raw;
    apartments = Array.isArray(raw.data) ? raw.data : (Array.isArray(raw) ? raw : []);
    log("load", `apartments.json: ${apartments.length}건`);
  } else {
    const sb = getSupabase();
    // 세션534: 무정렬 OFFSET → 고유키(id) 커서 (unordered-pagination-loses-rows.md §1).
    apartments = /** @type {EnvAptRow[]} */ (/** @type {unknown} */ (
      await selectAll((s) => s.from("apartments").select("id, name, lat, lng, view"), sb, "id")
    ));
    log("load", `Supabase apartments: ${apartments.length}건`);
  }

  const withCoords = apartments.filter((/** @type {EnvAptRow} */ a) => a.lat && a.lng);
  // 이미 view가 있는 아파트는 스킵 (재수집 방지)
  const targets = withCoords.filter((/** @type {EnvAptRow} */ a) => !a.view);
  log("filter", `대상: ${targets.length}건 (좌표 있고 view 없음) / 전체 ${apartments.length}건`);

  // 2. 각 아파트 조망 분류
  /** @type {{id: string, view: "블루"|"그린"|"천공"}[]} */
  const updates = [];
  let processed = 0;
  /** @type {Record<string, number>} */
  const counts = { "블루": 0, "그린": 0, "천공": 0 };

  for (const apt of targets) {
    if (rpt.interrupted()) break;
    try {
      const view = await classifyView(Number(apt.lat), Number(apt.lng));
      // API 가 통째로 실패해 판정 불가인 것은 skip 이 아니라 fail — 이걸 skip 으로 세면
      // "전부 실패해서 0건" 이 "바뀔 게 없어서 0건" 으로 위장된다(세션 503 실거래 사고).
      if (view == null) { logError("skip", `${apt.name}: 키워드 질의 오류, 판정 불가`); processed++; rpt.fail(); continue; }
      updates.push({ id: apt.id, view });
      counts[view]++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logError("classify", `${apt.name}: ${msg}`);
      rpt.fail();
    }

    processed++;
    if (processed % 30 === 0) {
      log("progress", `${processed}/${targets.length}건 처리 (블루:${counts["블루"]} 그린:${counts["그린"]} 천공:${counts["천공"]})`);
    }
  }

  log("result", `분류 완료: 블루 ${counts["블루"]}, 그린 ${counts["그린"]}, 천공 ${counts["천공"]}`);

  if (dryRun) {
    log("dry-run", "미리보기 모드 — 업데이트 생략");
    for (const u of updates.slice(0, 30)) {
      const apt = apartments.find((/** @type {EnvAptRow} */ a) => a.id === u.id);
      console.log(`  ${apt?.name || u.id}: ${u.view}`);
    }
    if (updates.length > 30) console.log(`  ... 외 ${updates.length - 30}건`);
    await recordCollectorRun(PHASE, rpt.summary()); // --dry-run 이면 내부에서 skip
    return;
  }

  // 3. 업데이트
  if (jsonMode) {
    const aptMap = new Map(apartments.map((/** @type {EnvAptRow} */ a) => [a.id, a]));
    for (const u of updates) {
      const apt = aptMap.get(u.id);
      if (!apt) continue;
      apt.view = u.view;
    }
    const jsonPath = resolve(ROOT, "public/data/apartments.json");
    const updatedData = [...aptMap.values()];
    writeFileSync(jsonPath, JSON.stringify({ ...rawWrapper, data: updatedData, count: updatedData.length }, null, 2), "utf8");
    log("json", `apartments.json 업데이트 완료 (${updates.length}건)`);
    rpt.success(updates.length);

    // split-apartments-json 자동 호출 — prebuild.mjs L11 답습 (ROOT=repo 루트라 scripts/ 명시, 세션 468)
    const splitScript = resolve(ROOT, "scripts", "split-apartments-json.mjs");
    const splitResult = spawnSync(process.execPath, [splitScript], { stdio: "inherit", env: process.env });
    if (splitResult.status !== 0) logError("split", "split-apartments-json 실패 — apartments-list.json 수동 갱신 필요");
  } else {
    const sb = getSupabase();
    let ok = 0;
    for (const u of updates) {
      if (rpt.interrupted()) break;
      const { error } = await sb.from("apartments")
        .update({ view: u.view })
        .eq("id", u.id);
      if (error) { logError("upsert", `${u.id}: ${error.message}`); rpt.fail(); }
      else { ok++; rpt.success(); }
    }
    log("supabase", `${ok}/${updates.length}건 업데이트`);
  }

  // 0건이어도 기록한다 (세션 503 실거래 사고 답습).
  const summary = rpt.summary();
  await recordCollectorRun(PHASE, summary);
}

const argv1 = process.argv[1];
const isCLI = argv1 && import.meta.url.endsWith((argv1.replace(/\\/g, "/").split("/").pop()) || "");
if (isCLI) main().catch(err => { const msg = err instanceof Error ? err.message : String(err); logError("main", msg); process.exit(1); });
