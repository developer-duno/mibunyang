// @ts-check
/**
 * 응급의료기관 수집기 — data.go.kr 국립중앙의료원 API
 *
 * 전국 응급의료기관 목록 조회 → 단지별 최근접 거리(haversine) 매칭.
 * infra 테이블의 emergency/emergency_dist 컬럼에 저장.
 *
 * 사용법:
 *   node scripts/collectors/collect-emergency.mjs              (Supabase UPDATE)
 *   node scripts/collectors/collect-emergency.mjs --dry-run    (미리보기만)
 */
import { loadEnv, getSupabase, log, logError, fetchWithRetry, createReporter, recordApiQuota, recordCollectorRun, haversineKm, selectAll, sleep } from "./_shared.mjs";
import { KAPT_TRANSIENT_RETRY_DELAYS_MS, isTransientResultCode } from "./_molit-api.mjs";

loadEnv();

const PHASE = "emergency";
const API_KEY = process.env.MOLIT_KEY;

export const haversine = haversineKm;

/**
 * @typedef {{ name: string | null; type: string | null; lat: number; lng: number }} EmergencyFacility
 * @typedef {{ id: string; name: string | null; lat: number | null; lng: number | null }} EmergencyAptRow
 */

/**
 * 전국 응급의료기관 목록 조회 (페이지네이션)
 *
 * 세션 548: 받기 실패·오류 봉투·덜 받음은 「0건」이 아니다 — 던져서 단지 루프(infra upsert)에
 * 닿기 전에 회차를 실패로 끝낸다(main().catch → exit 1 → 러너가 알림). 옛 코드는 HTTP 200 +
 * 오류 봉투(한도 초과·키 오류)면 `<item>` 0개로 break 해 빈/덜 받은 목록으로 전 단지
 * infra.emergency 를 0·null 로 덮었다. 그집얼마 `backend/crawler/emergency_api.py`(#891) 와 같은 꼴.
 * - 쪽마다 `<resultCode>` 가 00 이 아니면 던짐(정상 = 0 으로만 된 코드 — 이 창구는 00, 그집얼마 `emergency_api.py`·`public_data_api.py` 판정과 같음)
 * - `<resultCode>` 도 `<item>` 도 없으면 「모양 모름」으로 던짐
 * - 첫 쪽 totalCount 를 고정하고, 받은 원래 `<item>` 수(좌표 없어 거른 것 포함) < totalCount 면 던짐
 * - totalCount 0 또는 쓸 수 있는 시설 0건이면 던짐(전국 응급의료기관이 0곳일 수는 없다)
 * - 잠깐 오류 코드면 같은 쪽을 다시 부른다(세션548 검사 🟡 — 아래 반복 주석)
 * @param {(url: string) => Promise<{ text(): Promise<string> }>} [fetcher] 시험용 주입(기본 fetchWithRetry)
 * @param {(ms: number) => Promise<unknown>} [wait] 시험용 주입(기본 sleep)
 * @returns {Promise<{ facilities: EmergencyFacility[]; apiCalls: number; totalCount: number; received: number }>}
 */
export async function fetchEmergencyList(fetcher = fetchWithRetry, wait = sleep) {
  /** @type {EmergencyFacility[]} */
  const facilities = [];
  let page = 1;
  let apiCalls = 0;
  /** @type {number | null} */
  let totalCount = null;
  let received = 0;
  while (true) {
    const url = `https://apis.data.go.kr/B552657/ErmctInfoInqireService/getEgytListInfoInqire?serviceKey=${API_KEY}&pageNo=${page}&numOfRows=100&Q0=&Q1=`;
    // 봉투 검사 — 정상 코드가 아니면 실패(자료 없음 아님). 공공데이터포털 공통 오류 봉투는 returnReasonCode.
    // 잠깐 오류 코드(`_molit-api.mjs` isTransientResultCode — 01·02·04·05·99)면 같은 쪽을
    // KAPT_TRANSIENT_RETRY_DELAYS_MS(3초·10초)만큼 쉬고 다시 부른다(molitApiCall 과 같은 기준 · 세션548 검사 🟡).
    // 끝까지 같으면 아래가 오류 봉투로 던진다. 영구 오류(22·30 등)는 다시 부르지 않는다.
    let text = "";
    let code = "";
    for (let i = 0; ; i++) {
      const res = await fetcher(url);
      apiCalls++;
      text = await res.text();
      code = (text.match(/<resultCode>\s*([^<\s]*)\s*<\/resultCode>/)?.[1]
        ?? text.match(/<returnReasonCode>\s*([^<\s]*)\s*<\/returnReasonCode>/)?.[1] ?? "").trim();
      if (!isTransientResultCode(code) || i >= KAPT_TRANSIENT_RETRY_DELAYS_MS.length) break;
      log(PHASE, `목록 ${page}쪽 결과 코드 ${code}(잠깐 오류) — ${KAPT_TRANSIENT_RETRY_DELAYS_MS[i] / 1000}초 뒤 다시 (${i + 1}/${KAPT_TRANSIENT_RETRY_DELAYS_MS.length})`);
      await wait(KAPT_TRANSIENT_RETRY_DELAYS_MS[i]);
    }
    // XML 응답 파싱
    const items = text.match(/<item>([\s\S]*?)<\/item>/g) || [];
    if (code) {
      if (!/^0+$/.test(code)) {
        const msg = text.match(/<(?:resultMsg|returnAuthMsg|errMsg)>([^<]*)<\//)?.[1] ?? "";
        throw new Error(`응급의료기관 목록 ${page}쪽 오류 봉투 (resultCode ${code}${msg ? ` ${msg}` : ""}) — 덮어쓰지 않음`);
      }
    } else if (items.length === 0) {
      throw new Error(`응급의료기관 목록 ${page}쪽 응답 모양 모름 (resultCode·item 없음) — 덮어쓰지 않음`);
    }
    if (totalCount === null) {
      const t = text.match(/<totalCount>\s*(\d+)\s*<\/totalCount>/)?.[1];
      if (t === undefined) throw new Error("응급의료기관 목록 첫 쪽에 totalCount 없음 — 덮어쓰지 않음");
      totalCount = parseInt(t, 10);
    }
    received += items.length;
    if (items.length === 0) break;
    for (const item of items) {
      /** @param {string} tag @returns {string} */
      const get = (tag) => { const m = item.match(new RegExp(`<${tag}>([^<]*)</${tag}>`)); return m && m[1] ? m[1] : ""; };
      const lat = parseFloat(get("wgs84Lat"));
      const lng = parseFloat(get("wgs84Lon"));
      if (!lat || !lng) continue;
      facilities.push({
        name: get("dutyName") || null,
        type: get("dutyEmclsName") || null, // 권역응급/지역응급/지역의료기관
        lat, lng,
      });
    }
    if (page * 100 >= totalCount) break;
    page++;
  }
  if (totalCount === 0) throw new Error("응급의료기관 목록 전체 0건 — 덮어쓰지 않음");
  if (received < totalCount) {
    throw new Error(`응급의료기관 목록을 끝까지 못 받음 (받은 줄 ${received} / 전체 ${totalCount}) — 덮어쓰지 않음`);
  }
  if (facilities.length === 0) throw new Error("응급의료기관 목록에 좌표 있는 시설 0건 — 덮어쓰지 않음");
  return { facilities, apiCalls, totalCount, received };
}

/**
 * 단지별 최근접 응급의료기관 매칭
 * @param {EmergencyAptRow} apt
 * @param {EmergencyFacility[]} facilities
 * @returns {{ count: number; dist: number; name: string | null; type: string | null }}
 */
export function matchNearest(apt, facilities) {
  let minDist = Infinity;
  let count = 0;
  /** @type {EmergencyFacility | null} */
  let nearest = null;
  for (const f of facilities) {
    const dist = haversine(Number(apt.lat), Number(apt.lng), f.lat, f.lng);
    if (dist <= 10) count++; // 10km 이내 시설 수
    if (dist < minDist) {
      minDist = dist;
      nearest = f;
    }
  }
  return {
    count,
    dist: Math.round(minDist * 1000), // m 단위
    name: nearest?.name ?? null,
    type: nearest?.type ?? null,
  };
}

async function main() {
  if (!API_KEY) { logError(PHASE, "MOLIT_KEY 환경변수 필요"); process.exit(1); }

  const dryRun = process.argv.includes("--dry-run");
  if (dryRun) log(PHASE, "=== DRY-RUN 모드 ===");

  const sb = getSupabase();

  // 1. 전국 응급의료기관 목록 수집
  log(PHASE, "전국 응급의료기관 목록 조회 중...");
  const { facilities, apiCalls } = await fetchEmergencyList();
  log(PHASE, `응급의료기관 ${facilities.length}건 조회 완료 (API ${apiCalls}회)`);

  // 2. 단지 목록 조회 — selectAll 공유 헬퍼(고유키 id 커서 페이지네이션)
  const apts = await selectAll((s) => s.from("apartments").select("id, name, lat, lng"), sb, "id");
  const targets = apts.filter(a => a.lat && a.lng);
  log(PHASE, `대상: ${targets.length}건`);

  // 3. 단지별 매칭 + DB 저장
  const rpt = createReporter(PHASE);
  for (let i = 0; i < targets.length; i++) {
    if (rpt.interrupted()) break;  // 세션 321: graceful shutdown
    const apt = targets[i];
    try {
      const { count, dist, name, type } = matchNearest(apt, facilities);
      if (dryRun) {
        log(PHASE, `  [DRY] ${apt.name}: 응급의료 ${count}개(10km), 최근접 ${name ?? "-"} (${type ?? "-"}) ${dist}m`);
        rpt.success(1);
        continue;
      }
      const { error: uErr } = await sb.from("infra").upsert([{
        apartment_id: apt.id,
        emergency: count,
        emergency_dist: dist,
        emergency_name: name,
        emergency_type: type,
        updated_at: new Date().toISOString(),
      }], { onConflict: "apartment_id" });
      if (uErr) { logError(PHASE, `${apt.name}: ${uErr.message}`); rpt.fail(1); }
      else rpt.success(1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logError(PHASE, `${apt.name}: ${msg}`);
      rpt.fail(1);
    }
    if ((i + 1) % 100 === 0) log(PHASE, `진행: ${i + 1}/${targets.length}`);
  }

  await recordApiQuota(PHASE, "data.go.kr/emergency", apiCalls);
  const result = rpt.summary();
  await recordCollectorRun(PHASE, result);
  if (result.fail > 0) process.exit(1);
}

const argv1 = process.argv[1];
const isCLI = argv1 && import.meta.url.endsWith((argv1.replace(/\\/g, "/").split("/").pop()) || "");
if (isCLI) main().catch(err => { const msg = err instanceof Error ? err.message : String(err); logError(PHASE, msg); process.exit(1); });
