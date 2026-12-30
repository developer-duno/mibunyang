// @ts-check
// ownership-guard: allow complexes 읽기만(단지 매칭 재료 공유 표는 select 만 — 세션617 fix1 grep 확인 · 쓰기는 apartments)
// ownership-guard: allow articles 읽기만(공유 표는 select 만 — 세션617 fix1 grep 확인)
// ownership-guard: allow complex_price_history 읽기만(공유 표는 select 만 — 세션617 fix1 grep 확인)
/**
 * 네이버 단지 데이터 → apartments 동기화
 *
 * Phase 1: complexes → apartments (용적률, 주차, 최고층, 수영장)
 * Phase 2: articles → apartments (매물 수 집계 → 미분양 추정)
 * Phase 3: 시세/통계 → apartments (중위가, 전세가율, 건축연도, 층수, 주변단지수)
 * Phase 4: articles 집계 → apartments (평균 관리비, 대표 방향)
 *
 * 네이버 매물 수집이 꺼져 있으면(`_naver-land.mjs`) Phase 2 만 건너뛴다 — 나머지는 이미 저장된 단지·실거래(공유 표,
 * 그집얼마가 공공 자료로 계속 채운다)·옛 매물로 새 단지의 빈칸을 채우므로 창구가 닫혀도 돈다.
 *
 * 사용법:
 *   node scripts/collectors/sync-naver-complex.mjs              (Supabase UPDATE)
 *   node scripts/collectors/sync-naver-complex.mjs --dry-run    (미리보기만)
 */
import { loadEnv, getSupabase, getMibuyangSupabase, log, logError, stringSimilarity, createSemaphore, recordCollectorRun, sleep, isPlausibleExclRatio, canUseComplexForExclRatio } from "./_shared.mjs";
import { namesCompatible, pickNaverComplexForListing, isMovedIn } from "./_match-gates.mjs";
import { NAVER_LAND_ENABLED } from "./_naver-land.mjs";

/** @typedef {{ complex_no: string; complex_name: string | null; floor_area_ratio: number | null; total_parking_count: number | null; total_household_count: number | null; high_floor: number | null; has_pool: boolean | null; use_approve_ymd: string | null; latitude: number | null; longitude: number | null; heat_fuel_type: string | null; corridor_type: string | null; building_coverage_ratio: number | null; real_estate_type_name: string | null }} ComplexRow */
/** @typedef {{ id: string; name: string; lat: number | null; lng: number | null; floor_area_ratio: number | null; parking_ratio: number | null; max_floor: number | null; has_pool: boolean | null; heating: string | null; exclusive_ratio: number | null; quake_design: unknown; view: string | null; sunlight: string | null; heat_fuel: string | null; corridor_type: string | null; building_coverage_ratio: number | null; completion?: string | null }} AptBaseRow */
/** @typedef {{ id: string; name: string; units: number | null; unsold: number | null; unsold_rate: number | null; naver_sell_count: number | null; naver_jeonse_count: number | null; naver_wolse_count: number | null; naver_fetched_at: string | null }} AptUnsoldRow */
/** @typedef {{ id: string; name: string; lat: number | null; lng: number | null; naver_nearby_median: number | null; naver_nearby_avg: number | null; naver_jeonse_rate: number | null; naver_build_year: number | null; naver_avg_floor: number | null; naver_nearby_count: number | null; naver_fetched_at: string | null }} AptNaverRow */
/** @typedef {{ article_no: string; complex_no: string; area1_m2: number | null; area2_m2: number | null; direction: string | null; building_name: string | null }} ArticleAreaRow */
/** @typedef {{ article_no: string; complex_no: string; area1_m2: number | null; area2_m2: number | null; direction: string | null; building_name: string | null; trade_type_name: string | null; floor_info: string | null; numeric_maintenance_cost: number | null; last_seen_at: string | null }} ArticleRow */
/** @typedef {{ grid: Record<string, ComplexRow[]>; cellSize: number }} SpatialGrid */

loadEnv();

const PHASE = "sync-naver";

/** 읽기 한 쪽·쓰기 한 건의 시간 제한 — 없으면 node 기본 5분(2026-12-15 실측 308초)이고, 읽기는 supabase-js 가 네 번까지 해서 한 쪽에 20분 넘게 걸린다. */
const REQUEST_TIMEOUT_MS = 60_000;
/** 응답이 안 온 읽기·DB 시간 초과 읽기를 다시 하기 전 기다림 — 처음 포함 3번. */
const READ_RETRY_WAITS_MS = [2_000, 5_000];
/** 응답 없는 쓰기가 연달아 이만큼이면(아래 시간 조건과 함께) 그 Phase 를 멈춘다 — 안 멈추면 3,600건 × 60초 ÷ 10 = 6시간. */
const WRITE_STOP_STREAK = 30;
/**
 * 위 연속의 첫 실패부터 이만큼 지나야 멈춘다. 멈추는 까닭은 한 건에 60초씩 매달리는 끊김인데,
 * 바로(0.1초) 실패하는 끊김은 매달리지 않으니 멈출 까닭이 없다 — 30건만 보면 잠깐 끊긴 회차가 통째로 죽는다(#933 검사 🟡2).
 */
export const WRITE_STOP_MIN_MS = 60_000;

/**
 * 응답이 아예 안 온 실패인가(시간 초과·연결 끊김). DB 가 답한 오류(문법·statement timeout·값 문제)는 거짓.
 * supabase-js 는 fetch 가 던진 것을 다시 던지지 않고 `{ error: { message: "이름: 내용" } }` 로 돌려준다.
 * 쓰기 연속 셈(`flushUpdates`)이 이 뜻 그대로를 쓴다 — 넓히지 말 것.
 * @param {{ message?: string } | null | undefined} error
 * @returns {boolean}
 */
export function isNoAnswer(error) {
  return /^(TimeoutError|AbortError|TypeError): /.test(error?.message ?? "");
}

/**
 * DB 가 statement timeout(8초)으로 끊은 조회인가 — PostgreSQL 코드 57014 또는 그 메시지.
 * 같은 쪽을 다시 읽으면 대개 붙는다(색인이 잠깐 안 쓰인 날 매물 한 쪽이 걸려 2~5단계가 통째로 쉬었다 — #933 검사 🟡1).
 * @param {{ message?: string; code?: string } | null | undefined} error
 * @returns {boolean}
 */
export function isStatementTimeout(error) {
  return error?.code === "57014" || /statement timeout/i.test(error?.message ?? "");
}

/**
 * 읽기 한 번 — 60초 제한, 응답이 안 왔거나 DB 시간 초과일 때만 다시(2초·5초 쉬고 최대 3번).
 * 그 밖의 DB 오류(문법·값)는 다시 해도 같으니 바로 돌려준다. 끝내 안 되면 마지막 `{ error }` 그대로.
 * @param {(signal: AbortSignal) => any} makeQuery  부를 때마다 조회를 새로 만든다 — 신호는 한 번 끊기면 다시 못 쓴다
 * @returns {Promise<{ data: any; error: { message: string; code?: string } | null }>}
 */
export async function readWithRetry(makeQuery) {
  for (let i = 0; ; i++) {
    const res = await makeQuery(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
    const noAnswer = isNoAnswer(res.error);
    if ((!noAnswer && !isStatementTimeout(res.error)) || i >= READ_RETRY_WAITS_MS.length) return res;
    const what = noAnswer ? "응답 없음" : "DB 시간 초과";
    log(PHASE, `  읽기 ${what}(${i + 1}번째) — ${READ_RETRY_WAITS_MS[i] / 1000}초 뒤 다시: ${res.error.message}`);
    await sleep(READ_RETRY_WAITS_MS[i]);
  }
}

/**
 * 전건 페이지네이션 fetch — 고유키 커서(keyset). PostgREST max_rows=1000 제한 우회.
 *
 * ⚠️ 옛 구현은 `.range(off, off+999)` 를 정렬 없이 반복하는 OFFSET 페이징이었다. 정렬이 없으면
 * 매 페이지가 **다른 표본**을 주므로 에러도 경고도 없이 행이 새고 중복된다
 * (.claude/rules/collectors/unordered-pagination-loses-rows.md §1).
 * 세션534 라이브 실측 — articles(활성 260,548행)에서 같은 offset 을 2회 조회했더니 교집합 0/100.
 * complex_price_history 는 385,694행으로 같은 위험권.
 *
 * 방향(desc)은 **성능 최적화**일 뿐 전량 보장은 어느 방향이든 같다. articles 는 활성 매물이
 * 큰 article_no(최신)에 몰려 있어 오름차순으로 훑으면 죽은 행 지대를 먼저 지나며 statement
 * timeout 위험이 있다(같은 룰 §2, 세션514 실측) → `desc: true` + lt 커서.
 * 실측: articles article_no 내림차순 76~213ms/페이지, cph id 오름차순 74ms.
 *
 * ⚠️ 1페이지라도 끝내 실패하면 throw 대신 `{ rows: 누적분, error }` 반환 — **어떻게 할지는 호출처가 정한다.**
 * 반만 읽은 매물·시세로 계산하면 실제보다 적은 값을 쓰므로 main 은 난방 말고 전부 throw 한다(세션555).
 * 각 페이지는 `readWithRetry` 로 읽는다(60초 제한 · 응답이 없을 때만 같은 페이지를 다시).
 * 공용 `selectAll` 에는 이 제한이 없어 이 파일에서는 쓰지 않는다.
 *
 * @param {(sb: any) => any} buildQuery  - sb 받아 .from().select().eq()... 까지 빌드
 *   (.order/.limit/.lt/.gt 는 이 함수가 붙인다). **select 에 keyCol 을 반드시 포함**할 것 —
 *   없으면 커서를 못 만들어 조용히 1페이지만 받고 끝나므로 error 로 되돌린다.
 * @param {any} sb
 * @param {{ keyCol: string; desc?: boolean; page?: number }} opts
 * @returns {Promise<{ rows: any[]; error: string | null }>}
 */
export async function fetchAllPages(buildQuery, sb, { keyCol, desc = false, page = 1000 }) {
  /** @type {any[]} */
  const rows = [];
  /** @type {any} */
  let cursor = null;
  for (;;) {
    const { data, error } = await readWithRetry((signal) => {
      const q = buildQuery(sb).abortSignal(signal).order(keyCol, { ascending: !desc }).limit(page);
      if (cursor == null) return q;
      return desc ? q.lt(keyCol, cursor) : q.gt(keyCol, cursor);
    });
    if (error) return { rows, error: error.message };
    // 오류도 data 도 없는 200 은 「다 읽음」이 아니다 — 끝으로 보면 그 쪽부터 뒤를 버린 적은 값을 쓴다(#933 검사 🟡5).
    if (data == null) return { rows, error: "fetchAllPages: 응답에 data 없음(오류 없는 빈 본문)" };
    if (data.length === 0) break;
    if (!(keyCol in data[0])) return { rows, error: `fetchAllPages: select 에 keyCol '${keyCol}' 누락` };
    rows.push(...data);
    if (data.length < page) break;
    cursor = data[data.length - 1][keyCol];
    // null 키가 페이지 끝에 오면 다음 회차가 커서 없이 같은 페이지를 다시 받아 무한루프.
    // 현 호출처 키(article_no·id)는 전부 PK 라 도달 불가지만 범용 export 헬퍼라 가드
    // (_shared.mjs selectAll 의 throw 가드와 동일 취지 — 여기선 fail-open 계약대로 error 반환).
    if (cursor == null) return { rows, error: `fetchAllPages: keyCol '${keyCol}' 값이 null — 커서 진행 불가` };
  }
  return { rows, error: null };
}

/** 이름 유사도 문턱 — 앞거르개와 최종 판정이 같은 값을 봐야 결과가 안 바뀐다. */
const NAME_SIM_MIN = 0.6;

/** @typedef {{ apt: AptBaseRow | AptUnsoldRow; len: number; chars: number[]; counts: number[] }} AptNameKey */

/**
 * 아파트 이름을 짝짓기 앞거르개용으로 한 번만 다듬어 둔다(공백 뺀 길이 · 글자별 개수).
 * 공백 제거·글자 단위(UTF-16)는 `stringSimilarity` 와 같아야 한다 — 다르면 앞거르개가 진짜 짝을 버린다.
 * @param {AptBaseRow[] | AptUnsoldRow[]} aptList
 * @returns {AptNameKey[]}
 */
export function prepareAptNames(aptList) {
  return /** @type {(AptBaseRow | AptUnsoldRow)[]} */ (aptList).map((apt) => {
    const s = String(apt.name ?? "").replace(/\s+/g, "");
    /** @type {Map<number, number>} */
    const freq = new Map();
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      freq.set(c, (freq.get(c) ?? 0) + 1);
    }
    return { apt, len: s.length, chars: [...freq.keys()], counts: [...freq.values()] };
  });
}

/**
 * matchApartments 가 단지 이름의 글자별 개수를 잠깐 적는 판(호출 끝에 0 으로 되돌림) — 매번 새로 만들면 6.7만 번 × 128KB.
 * 되돌리지 않으면 65,536번째 호출에서 개수가 0 으로 넘어가 진짜 짝을 버린다 — export 는 시험이 0 인지 보려는 것.
 */
export const cpxCharCounts = new Uint16Array(65536);

/**
 * complex → apartment 매칭 (complex_links 우선, 이름 유사도 폴백)
 *
 * 이름 폴백은 단지 6.7만 × 아파트 3.6천 쌍이라 쌍마다 LCS 를 풀면 21분 걸렸다(2026-12-15 실측).
 * 유사도 = 2×LCS/(두 길이 합)이고 LCS 는 짧은 쪽 길이도, 겹치는 글자 수도 넘지 못한다 → 그 위 한계가
 * 문턱에 못 미치는 쌍은 LCS 를 풀지 않고 건너뛴다. 결과(짝·순서)는 전부 풀었을 때와 같다.
 * @param {ComplexRow} cpx
 * @param {AptBaseRow[] | AptUnsoldRow[]} aptList
 * @param {Map<string, string[]>} complexLinksMap
 * @param {AptNameKey[]} [aptNames]  `prepareAptNames(aptList)` — 여러 번 부를 땐 한 번 만들어 넘긴다
 * @returns {(AptBaseRow | AptUnsoldRow)[]}
 */
export function matchApartments(cpx, aptList, complexLinksMap, aptNames = prepareAptNames(aptList)) {
  const nearbyIds = complexLinksMap.get(cpx.complex_no) || [];
  /** @type {(AptBaseRow | AptUnsoldRow)[]} */
  let matched = [];
  if (nearbyIds.length > 0) {
    matched = /** @type {(AptBaseRow | AptUnsoldRow)[]} */ (aptList).filter(a => nearbyIds.includes(a.id));
  }
  if (matched.length === 0) {
    const cpxName = (cpx.complex_name || "").replace(/\([^)]*\)/g, "").trim();
    const key = cpxName.replace(/\s+/g, "");
    for (let i = 0; i < key.length; i++) cpxCharCounts[key.charCodeAt(i)]++;
    for (const { apt, len, chars, counts } of aptNames) {
      const total = key.length + len;
      if ((2 * Math.min(key.length, len)) / total < NAME_SIM_MIN) continue;
      let shared = 0;
      for (let k = 0; k < chars.length; k++) shared += Math.min(cpxCharCounts[chars[k]], counts[k]);
      if ((2 * shared) / total < NAME_SIM_MIN) continue;
      if (stringSimilarity(cpxName, apt.name) >= NAME_SIM_MIN) matched.push(apt);
    }
    for (let i = 0; i < key.length; i++) cpxCharCounts[key.charCodeAt(i)] = 0;
  }
  return matched;
}

/**
 * 중앙값 계산
 * @param {number[]} arr
 * @returns {number}
 */
export function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Math.round((s[mid - 1] + s[mid]) / 2) : s[mid];
}

/**
 * floor_info "3/15" → 3 파싱
 * @param {string | null | undefined} fi
 * @returns {number | null}
 */
export function parseFloor(fi) {
  if (!fi) return null;
  const first = String(fi).split("/")[0].trim();
  /** @type {Record<string, number>} */
  const KOR = { "저": 3, "중": 8, "고": 20 };
  if (KOR[first]) return KOR[first];
  const n = parseInt(first);
  return (n > 0 && n < 200) ? n : null;
}

/**
 * Spatial grid index (0.02deg ~ 2km cells)
 * @param {ComplexRow[]} allComplexes
 * @param {number} [cellSize]
 * @returns {SpatialGrid}
 */
export function buildSpatialGrid(allComplexes, cellSize = 0.02) {
  /** @type {Record<string, ComplexRow[]>} */
  const grid = {};
  for (const cpx of allComplexes) {
    if (!cpx.latitude || !cpx.longitude) continue;
    const key = Math.floor(cpx.latitude / cellSize) + "," + Math.floor(cpx.longitude / cellSize);
    if (!grid[key]) grid[key] = [];
    grid[key].push(cpx);
  }
  return { grid, cellSize };
}

/**
 * Find nearby complexes within radius using grid
 * @param {{ lat: number | null; lng: number | null }} apt
 * @param {SpatialGrid} spatialGrid
 * @param {number} [radiusKm]
 * @returns {string[]}
 */
export function findNearbyComplexes(apt, spatialGrid, radiusKm = 2) {
  if (!apt.lat || !apt.lng) return [];
  const { grid, cellSize } = spatialGrid;
  const cellRadius = Math.ceil(radiusKm / (cellSize * 111));
  const cr = Math.floor(apt.lat / cellSize);
  const cc = Math.floor(apt.lng / cellSize);
  const radiusM = radiusKm * 1000;
  /** @type {string[]} */
  const results = [];
  for (let dr = -cellRadius; dr <= cellRadius; dr++) {
    for (let dc = -cellRadius; dc <= cellRadius; dc++) {
      const cell = grid[(cr + dr) + "," + (cc + dc)];
      if (!cell) continue;
      for (const cpx of cell) {
        if (cpx.latitude == null || cpx.longitude == null) continue;
        const dist = distanceM(apt.lat, apt.lng, cpx.latitude, cpx.longitude);
        if (dist <= radiusM) results.push(cpx.complex_no);
      }
    }
  }
  return results;
}

/**
 * 두 좌표 간 haversine 거리(미터). findNearbyComplexes 인라인 계산을 추출(세션536) —
 * withinMatchRange(거리 게이트)와 findNearbyComplexes(Phase 3 인근 단지 탐색)가 공유한다.
 * @param {number} lat1 @param {number} lng1 @param {number} lat2 @param {number} lng2
 * @returns {number} 거리(m)
 */
export function distanceM(lat1, lng1, lat2, lng2) {
  const R = 6371000; // 지구 반지름(m)
  /** @param {number} d */
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Phase 1 재오염 방지 거리 게이트(세션536) — matchApartments(이름 유사도 0.6, 거리 무제한)가
 * 만드는 (단지,아파트) 짝의 92.07%가 500m 밖(짝 거리 중앙값 85km)이었다. 그 오염을 값으로
 * 확정(용적률 33.2%·건폐율 55.6%·최고층 12.9% 대조가능분 어긋남)해 세션536 정리 스크립트로
 * 지운 뒤, **앞으로 빈 칸을 채울 때만** 이 게이트를 적용한다(사장님 결정 ② — 기존 값은 불변).
 *
 * 500m 채택 근거 = 선행 실측 전반의 공통 기준선. 거리 임계는 300~1000m 구간에서 완만하게만
 * 움직여(용적률 어긋남 208·213·249건) 정밀 튜닝 여지가 낮고, 그보다 자의적인 배율(1.5배) 축과
 * 달리 "500m 안에 이름이 거의 같은 단지가 있는데 값이 다르다"는 그 자체로 오염 신호였다.
 * @type {number}
 */
export const MATCH_MAX_M = 500;

/**
 * cpx(네이버 단지) 값을 apt(아파트)에 채워도 되는 거리인지 판정.
 *
 * ⚠️ fail-close: 좌표가 하나라도 없으면 채우지 않는다(false). 거리를 확인할 수 없다는 것은
 * 곧 출처를 확인할 수 없다는 뜻이라, 통과시키면 예전과 같은 무제한 매칭 오염이 재발한다.
 * 세션536 실측 = apartments·complexes 둘 다 좌표 결측 0건(현재 시점) — 이 분기는 지금 당장은
 * 안 걸리지만, 향후 좌표 없는 신규 행이 생겨도 안전한 쪽(안 채움)으로 고정해 둔다.
 * @param {{ lat: number | null; lng: number | null }} apt
 * @param {{ latitude: number | null; longitude: number | null }} cpx
 * @returns {boolean}
 */
export function withinMatchRange(apt, cpx) {
  if (apt.lat == null || apt.lng == null || cpx.latitude == null || cpx.longitude == null) return false;
  return distanceM(apt.lat, apt.lng, cpx.latitude, cpx.longitude) <= MATCH_MAX_M;
}

/** @typedef {{ id: string; name: string; row: Record<string, unknown> }} AptUpdate */

/**
 * apartments 직렬 update → BATCH 슬라이스 병렬 (trade-stats.mjs L575 답습).
 * createSemaphore 는 실행 동시성만 제한하므로 whole-array Promise.all 대신
 * BATCH 슬라이스로 in-flight Promise 수를 BATCH 로 제한 (세션 355 critic 권고).
 * @param {import("@supabase/supabase-js").SupabaseClient} sb
 * @param {AptUpdate[]} updates
 * @param {string} label  실패 로그 접두어 (Phase 구분)
 * @param {{ nowMs?: () => number; onNoAnswer?: () => void }} [opts]  `nowMs` — 연속의 시각을 재는 시계(시험 주입용, 기본 지금) ·
 *   `onNoAnswer` — 응답 없는 실패마다 한 번(main 이 Phase 별로 세어 회차 끝 경고에 싣는다)
 * @returns {Promise<{ ok: number, fail: number }>} 성공·실패 건수 (collector_runs fail 집계용)
 * @throws 응답 없는 쓰기(한 건 60초 초과·연결 끊김)가 연달아 `WRITE_STOP_STREAK` 건이고 그 연속의 첫 실패부터
 *   `WRITE_STOP_MIN_MS` 가 지났으면 — 나머지는 시작하지 않는다. 연속은 200건 묶음을 넘어 이어진다.
 *   던지는 Error 의 `partial` = 그때까지의 `{ ok, fail }`(main 이 회차 기록에 더한다).
 *   DB 가 답한 오류는 지금처럼 fail 로만 센다(답이 왔으니 연속도 끊긴다).
 */
export async function flushUpdates(sb, updates, label, opts = {}) {
  if (updates.length === 0) return { ok: 0, fail: 0 };
  const nowMs = opts.nowMs ?? (() => Date.now());
  const BATCH = 200;
  let ok = 0, fail = 0;
  let noAnswerStreak = 0, stopped = false;
  /** 지금 이어지는 연속의 첫 실패 시각 — 답이 오면 연속과 함께 비운다. @type {number | null} */
  let streakStartMs = null;
  for (let i = 0; i < updates.length; i += BATCH) {
    const slice = updates.slice(i, i + BATCH);
    const limit = createSemaphore(10);
    const results = await Promise.all(
      // 신호는 limit 안에서 만든다 — 밖에서 만들면 줄 서서 기다린 시간까지 제한에 들어간다.
      slice.map((u) => limit(async () => {
        if (stopped) return null;
        const res = await sb.from("apartments").update(u.row).eq("id", u.id).abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));
        if (isNoAnswer(res.error)) {
          opts.onNoAnswer?.();
          noAnswerStreak++;
          streakStartMs ??= nowMs();
        } else {
          noAnswerStreak = 0;
          streakStartMs = null;
        }
        // 한 번 멈추면 그대로 — 같이 떠 있던 쓰기 하나가 늦게 성공해도 이어 쓰지 않는다.
        if (noAnswerStreak >= WRITE_STOP_STREAK && streakStartMs != null && nowMs() - streakStartMs >= WRITE_STOP_MIN_MS) stopped = true;
        return res;
      }))
    );
    for (let j = 0; j < results.length; j++) {
      const res = /** @type {{ error: { message: string } | null } | null} */ (results[j]);
      if (!res) continue;
      const { error } = res;
      if (error) { logError(PHASE, `  ${slice[j].name} ${label ? label + " " : ""}UPDATE 실패: ${error.message}`); fail++; }
      else ok++;
    }
    if (stopped) {
      const err = new Error(`${label ? label + " " : ""}UPDATE 응답 없음 연속 ${WRITE_STOP_STREAK}건 이상 · ${WRITE_STOP_MIN_MS / 1000}초 넘게 — 쓰기 중단(성공 ${ok} · 실패 ${fail} · 안 함 ${updates.length - ok - fail})`);
      throw Object.assign(err, { partial: { ok, fail } });
    }
  }
  return { ok, fail };
}

/**
 * `opts.now` — Phase 4 의 입주 여부 판정 시각(시험 주입용, 기본 지금 — 세션589 V6).
 * @param {{ now?: Date }} [opts]
 */
export async function main(opts = {}) {
  const now = opts.now ?? new Date();
  const dryRun = process.argv.includes("--dry-run");
  if (dryRun) log(PHASE, "=== DRY-RUN 모드 ===");

  // collector_runs 집계 (텔레그램 감시 편입, 세션 373) — 조건부 블록 밖 최상위 선언.
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  /** 단계 로그 — 끝에 시작부터 지난 초를 붙인다(회차가 끊겨도 어디서 오래 걸렸는지 로그만으로 보이게). @param {string} msg */
  const logStep = (msg) => log(PHASE, `${msg} (+${((Date.now() - startMs) / 1000).toFixed(1)}s)`);
  let totalOk = 0, totalFail = 0;
  let runStatus = "success";
  /** @type {string | null} */
  let errMsg = null;
  /** 끝까지 갔지만 응답 없는 쓰기가 많았던 Phase — 회차 끝 `WARN_STEPS:` 로 아침 브리핑 ⚠️ 줄에 싣는다. @type {string[]} */
  const warnSteps = [];
  /**
   * 쓰기 한 Phase — 응답 없는 실패를 세어, 멈추지 않고 끝났어도 `WRITE_STOP_STREAK`(30)건 이상이면 경고에 남긴다.
   * 바로 끊기는 쓰기는 60초 조건 때문에 멈추지 않으니, 안 세면 실패 수백 건이 success 로 묻힌다(그집얼마 세션556 적대 🟡1).
   * @param {import("@supabase/supabase-js").SupabaseClient} client @param {AptUpdate[]} updates @param {string} label @param {string} step
   */
  const flushPhase = async (client, updates, label, step) => {
    let noAnswer = 0;
    const r = await flushUpdates(client, updates, label, { onNoAnswer: () => { noAnswer++; } });
    if (noAnswer >= WRITE_STOP_STREAK) warnSteps.push(`${step} 쓰기 응답 없음 ${noAnswer}건`);
    return r;
  };

  try {
  const sb = getSupabase();
  const sbMibunyang = getMibuyangSupabase();

  // 1. complexes에서 유용한 필드가 있는 데이터 조회
  // 세션534: 무정렬 OFFSET → 고유키(complex_no) 커서 (unordered-pagination-loses-rows.md §1).
  // ⚠️ complexes 는 id 컬럼이 없다 — 고유키는 complex_no. 6.4만행이라 3페이지 경계 유실 위험.
  const { rows: complexRows, error: cxErr } = await fetchAllPages(
    (s) => s.from("complexes").select("complex_no, complex_name, floor_area_ratio, total_parking_count, total_household_count, high_floor, has_pool, use_approve_ymd, latitude, longitude, heat_fuel_type, corridor_type, building_coverage_ratio, real_estate_type_name"),
    sbMibunyang,
    { keyCol: "complex_no" },
  );
  if (cxErr) throw new Error(`complexes 조회 실패: ${cxErr}`);
  // 오류 없이 0건 = 정상일 수 없는 답(평소 6만여 건) — 그대로 가면 전 단지의 매물 확인 시각이 지워진다(그집얼마 세션574).
  if (complexRows.length === 0) throw new Error("complexes 조회 실패: 0건");
  const complexes = /** @type {ComplexRow[]} */ (complexRows);
  logStep(`complexes: ${complexes.length}건`);

  // 1-b. articles에서 complex_no별 최다 빈도 heating_type 집계
  // 세션534: .range 도 .limit 도 없던 생 쿼리 → PostgREST 가 1000행에서 조용히 잘랐다.
  // 같은 뿌리 결함 → 커서 경유로 전환. (그때 「not-null 행 0 이라 잠복」은 낡았다 — 2026-12 기준 약 51만 행.)
  // 이 조회는 is_active 조건이 없다(비활성 매물의 난방 값도 건물 성질이라 씀). 그래서 활성 구간이 끝난 뒤
  // 옛 비활성 구간을 기본 키로 훑다 8초에 걸렸다(09-17~12-07 매 회차) → 그집얼마 V076 부분 색인
  // `ix_articles_heating_article_no (article_no) WHERE heating_type IS NOT NULL`(2026-12-10)로 해소.
  // 이 필터·정렬을 바꾸면 그 색인을 못 탈 수 있다 — 바꾸기 전에 EXPLAIN 으로 확인.
  const { rows: heatingRows, error: hErr } = await fetchAllPages(
    (s) => s.from("articles").select("article_no, complex_no, heating_type").not("heating_type", "is", null),
    sbMibunyang,
    { keyCol: "article_no", desc: true },
  );

  // 최다 빈도는 전부 읽어야 맞다 — 반만 읽은 표본의 1등은 진짜 1등이 아닐 수 있고, 난방은 빈칸에만 써서 한 번 틀리면 남는다.
  if (hErr) logError(PHASE, `articles heating 조회 실패 — 이번 회차는 난방을 채우지 않음: ${hErr}`);

  /** @type {Record<string, string>} */
  const heatingByComplex = {};
  if (!hErr) {
    /** @type {Record<string, Record<string, number>>} */
    const freq = {};
    for (const r of /** @type {Array<{ complex_no: string; heating_type: string }>} */ (heatingRows)) {
      if (!freq[r.complex_no]) freq[r.complex_no] = {};
      freq[r.complex_no][r.heating_type] = (freq[r.complex_no][r.heating_type] || 0) + 1;
    }
    for (const [cno, types] of Object.entries(freq)) {
      const sorted = Object.entries(types).sort((a, b) => b[1] - a[1]);
      if (sorted.length > 0) heatingByComplex[cno] = sorted[0][0];
    }
  }
  // complex_links 조회 (mibunyang 스키마)
  /** @type {Map<string, string[]>} */
  const complexLinksMap = new Map();
  const { data: complexLinks, error: clErr } = await readWithRetry((signal) => sbMibunyang
    .from("complex_links")
    .select("complex_no, apartment_id")
    .abortSignal(signal)
    .range(0, 49999));

  if (clErr) {
    log(PHASE, `complex_links 미사용 (이름 유사도 매칭으로 폴백)`);
  } else if (complexLinks) {
    for (const cl of /** @type {Array<{ complex_no: string; apartment_id: string }>} */ (complexLinks)) {
      if (!complexLinksMap.has(cl.complex_no)) complexLinksMap.set(cl.complex_no, []);
      const list = complexLinksMap.get(cl.complex_no);
      if (list) list.push(cl.apartment_id);
    }
  }
  log(PHASE, `complex_links: ${complexLinksMap.size}개 단지 매핑`);

  logStep(`heating_type 집계: ${Object.keys(heatingByComplex).length}개 단지`);

  // 2. apartments 조회 — 세션534: 무정렬 OFFSET → 고유키(id) 커서
  // (unordered-pagination-loses-rows.md §1). 3페이지 경계에서의 행 유실 차단.
  const { rows: aptRows, error: aptErr } = await fetchAllPages(
    (s) => s.from("apartments").select("id, name, lat, lng, floor_area_ratio, parking_ratio, max_floor, has_pool, heating, exclusive_ratio, quake_design, view, sunlight, heat_fuel, corridor_type, building_coverage_ratio, completion"),
    sbMibunyang,
    { keyCol: "id" },
  );
  if (aptErr) throw new Error(`apartments 조회 실패: ${aptErr}`);
  const apartments = /** @type {AptBaseRow[]} */ (aptRows);
  logStep(`apartments: ${apartments.length}건`);

  // articles 통합 조회 (1회 전건 fetch → Phase 1/2/3b/4 공유) — 같은 is_active=true 전건을
  // 4번 따로 읽던 것을 10컬럼 1회로 통합 (fetch ~16분 → ~4분). 매칭 캐시(아래)와 독립.
  // 세션534: article_no 는 커서 키(고유). 무정렬 OFFSET 이면 활성 26만행에서 행이 샌다.
  const { rows: allArticles, error: artFetchErr } = await fetchAllPages(
    (s) => s.from("articles").select(
      "article_no, complex_no, area1_m2, area2_m2, direction, building_name, trade_type_name, floor_info, numeric_maintenance_cost, last_seen_at",
    ).eq("is_active", true),
    sbMibunyang,
    { keyCol: "article_no", desc: true },
  );
  // 반만 읽은 매물로는 매물 수·층수·관리비가 실제보다 적거나 틀리게 계산된다 → 쓰지 않고 회차 실패(세션555).
  if (artFetchErr) throw new Error(`articles 통합 조회 실패: ${artFetchErr}`);
  // 활성 매물이 통째로 0건이면 고른 단지가 하나도 없어 전 단지의 확인 시각이 null 이 된다 → 첫 쓰기 전에 멈춘다(그집얼마 세션574).
  // 수집이 꺼져 있으면 Phase 2 가 안 돌아 그 일이 없고, 새 매물이 안 들어와 언젠가 0건이 될 수 있다 → 멈추지 않는다.
  if (NAVER_LAND_ENABLED && allArticles.length === 0) throw new Error("articles 통합 조회 실패: 활성 매물 0건");
  logStep(`articles 통합: ${allArticles.length}건`);

  /** @type {Record<string, ArticleAreaRow[]>} */
  const articlesByComplex = {};
  for (const r of /** @type {ArticleRow[]} */ (allArticles)) {
    if (!articlesByComplex[r.complex_no]) articlesByComplex[r.complex_no] = [];
    articlesByComplex[r.complex_no].push(r);
  }

  // 매칭 1회 계산 후 재사용 (세션 355): complex_links 부재 시 matchApartments 가
  // complexes(63,535) × apartments(2,001) 이름 유사도 LCS 폴백 → Phase 1·2·4 가
  // 같은 apartments 전체를 3번 매칭 = 3패스. complex_no → matched apt id[] 를
  // 1회만 계산해 공유 (3패스 → 1패스).
  /** @type {Map<string, string[]>} */
  const matchCache = new Map();
  logStep("\n── Phase 1: 이름 짝짓기 + 단지정보 ──");
  const aptNames = prepareAptNames(apartments);
  for (const cpx of complexes) {
    const matched = matchApartments(cpx, apartments, complexLinksMap, aptNames);
    if (matched.length > 0) matchCache.set(cpx.complex_no, matched.map(a => a.id));
  }
  logStep(`매칭 캐시: ${matchCache.size}개 단지 (이후 Phase 재사용)`);

  /**
   * id → apt 인덱스 (캐시된 id 로 각 Phase 의 aptList 에서 O(1) 룩업)
   * @template {{ id: string }} T
   * @param {T[]} list
   * @returns {Map<string, T>}
   */
  const indexById = (list) => {
    /** @type {Map<string, T>} */
    const m = new Map();
    for (const a of list) m.set(a.id, a);
    return m;
  };

  // ── Phase 1: 단지정보 동기화 ──
  let updated = 0, skipped = 0;
  /** @type {AptUpdate[]} */
  const phase1Updates = [];
  const aptIndexBase = indexById(apartments);

  for (const cpx of complexes) {
    const ids = matchCache.get(cpx.complex_no);
    if (!ids) continue;
    const matchedApts = /** @type {AptBaseRow[]} */ (ids.map(id => aptIndexBase.get(id)).filter(Boolean));
    if (matchedApts.length === 0) continue;

    for (const apt of matchedApts) {
      // 거리 게이트(세션536, 재오염 방지) — Phase 1 이 채우는 11개 필드가 전부 이 cpx 에서
      // 나오므로 필드별로 나눠 걸지 않고 apt 진입 직후 한 번에 건다(matchApartments 자체는
      // 22개 필드에 영향을 주므로 건드리지 않음 — 채움 라인 쪽만 좁힌다).
      if (!withinMatchRange(apt, cpx)) { skipped++; continue; }
      // N2(세션589) — 500m 안이어도 형제 블록·다른 차수(넥스티엘Ⅲ←Ⅰ · 레이크송도5차←4차)는 남의 단지다.
      // 차수·블록·로마 숫자가 "둘 다 있는데 겹치지 않으면" 건너뛴다(_match-gates namesCompatible).
      if (!namesCompatible(apt.name, cpx.complex_name)) { skipped++; continue; }

      /** @type {Record<string, unknown>} */
      const row = {};

      // 용적률 — 0 은 값이 아니라 "미수집" 표시다(세션537).
      //
      // 저장소는 이미 그렇게 합의하고 있다: 화면 `nPos`(fieldMeta.ts)는 `v > 0` 이라야 숫자를
      // 쓰고 아니면 "미수집", 점수 `_noFar`(engine.ts)는 `=== 0` 을 "모름"으로 잡아 중립값을
      // 쓴다. 그런데 **이 채움 가드만 `== null`** 이라, 한 번 0 이 박히면 영영 안 채워졌다
      // (실측 292곳). 바로 아래 view/sunlight 가 문자열 sentinel `""` 를 함께 보는 것과 같은
      // 사상인데 숫자 쪽만 빠져 있었던 것이다.
      //
      // 출처도 `> 0` 으로 좁힌다 — complexes 에 **진짜 0** 이 용적률 7,025건·건폐율 7,372건
      // 있어 `!= null` 로 두면 **0 을 0 으로 덮는 쓰기가 계속된다**(0 이 들어온 경로 자체).
      // 대상만 넓히고 출처를 그대로 두면 고친 자리가 다시 0 으로 채워진다.
      // `Number(null)` 은 0 이라 null·0 이 한 번에 걸린다(NaN 도 `> 0` 이 false).
      if (!(Number(apt.floor_area_ratio) > 0) && Number(cpx.floor_area_ratio) > 0) {
        row.floor_area_ratio = cpx.floor_area_ratio;
      }

      // 주차비율: total_parking / total_household_count
      //
      // ⚠️ 세션539 B-3 — 여기서 막는 건 "반올림 아티팩트"이지 "0이 불가능하다"는 뜻이 아니다.
      // `parkingRatio` 는 이 저장소가 명시적으로 **0도 진짜 값**이라 결정해 둔 필드다
      // (regionalStats.ts:57~58 "0도 가능 … 미수집으로 바꾸면 안 된다" · ZERO_MEANS_MISSING 에
      // parkingRatio 없음 · scoring/CLAUDE.md §"0도 sentinel인 필드가 있다" 실측 최솟값 0.13).
      // 그래서 `engine.ts`(_noParking)·`fieldMeta.ts`(fmt)·`scoreProduct.ts`(?? 0.5)는 건드리지
      // 않는다 — 저 결정을 뒤집으면 "주차가 진짜로 거의 없는 단지가 중립 점수로 위험을 감추는"
      // 반대 방향 거짓이 생긴다(D-1).
      //
      // 여기서 고치는 건 다른 문제다: 주차 1대/300세대처럼 **반올림하면 0.0이 되는 계산값**이
      // 저장되면, 읽기 가드가 `apt.parking_ratio == null` 이라 이 수집기가 다시는 그 행을
      // 건드리지 않는다(자가 화석화). 바로 위 용적률(:416)이 세션538에서 `>0` 게이트를 받은
      // 것과 같은 형태를 여기도 맞춘다 — 계산 결과가 0보다 클 때만 기입하고, 0이면 아예
      // 미기입(null 그대로 둬 다음 수집에 다시 계산 기회를 준다).
      if (apt.parking_ratio == null && cpx.total_parking_count && cpx.total_household_count && cpx.total_household_count > 0) {
        const computedRatio = Math.round((cpx.total_parking_count / cpx.total_household_count) * 100) / 100;
        if (computedRatio > 0) {
          row.parking_ratio = computedRatio;
        }
      }

      // 최고층 — 0 처리는 위 용적률과 같다. **다만 근거는 용적률·건폐율보다 약하다**:
      // apartments 에 0 은 0곳이고 complexes.high_floor 에도 **진짜 0 은 0건**이다
      // (세션537 최초 서술은 NULL 15,647건을 0 으로 잘못 셌다 — `Number(null)===0` 함정.
      //  후속 감사가 정정). 그래도 유지하는 이유는 **0층 건물이 물리적으로 없어** 방어가
      // 무해하고, 화면(`nPos`)·점수(`_noFloor`)를 같은 세션에 0-sentinel 로 맞췄기 때문이다
      // — 여기만 `!= null` 로 두면 그 셋이 다시 어긋난다.
      if (!(Number(apt.max_floor) > 0) && Number(cpx.high_floor) > 0) {
        row.max_floor = cpx.high_floor;
      }

      // 수영장
      if (apt.has_pool == null && cpx.has_pool === true) {
        row.has_pool = true;
      }

      // 난방방식 (articles에서 집계)
      if (apt.heating == null && heatingByComplex[cpx.complex_no]) {
        row.heating = heatingByComplex[cpx.complex_no];
      }

      // 난방연료 (complexes.heat_fuel_type → apartments.heat_fuel)
      if (apt.heat_fuel == null && cpx.heat_fuel_type != null) {
        row.heat_fuel = cpx.heat_fuel_type;
      }

      // 복도유형
      if (apt.corridor_type == null && cpx.corridor_type != null) {
        row.corridor_type = cpx.corridor_type;
      }

      // 건폐율 — 0 처리는 위 용적률과 같다(실측: apartments 133곳 · complexes 7,535건).
      if (!(Number(apt.building_coverage_ratio) > 0) && Number(cpx.building_coverage_ratio) > 0) {
        row.building_coverage_ratio = cpx.building_coverage_ratio;
      }

      // 전용률: articles area1(공급)/area2(전용) 비율 — 2중 게이트(세션538).
      //
      // 대상: 0 도 "미수집" sentinel 이다(위 용적률/건폐율/최고층과 같은 사상) — 채움 가드만
      // `== null` 이면 한 번 0 이 박힌 뒤 영영 안 채워진다. 전용률은 정의상 0 이 될 수 없다.
      //
      // 출처 게이트: complexes.real_estate_type_name 이 "아파트"/"아파트분양권"일 때만 재료로
      // 쓴다. 오피스텔(계약면적 혼입, <60% 79.4~100%)·재건축(>90% 32.1%)은 물리적으로 다른
      // 분포라 배제 — 근거 수치는 `_shared.mjs` `EXCL_RATIO_SOURCE_TYPES` 주석 참조.
      //
      // 값 게이트: 계산한 중앙값이 타당 범위(60~90) 밖이면 버린다 — 재료도 틀릴 수 있다.
      if (!(Number(apt.exclusive_ratio) > 0) && canUseComplexForExclRatio(cpx.real_estate_type_name)) {
        const withArea = (articlesByComplex[cpx.complex_no] || [])
          .filter(a => a.area1_m2 != null && a.area1_m2 > 0 && a.area2_m2 != null && a.area2_m2 > 0);
        if (withArea.length >= 1) {
          const ratios = withArea.map(a => (/** @type {number} */ (a.area2_m2) / /** @type {number} */ (a.area1_m2)) * 100);
          const ratio = Math.round(median(ratios) * 10) / 10;
          if (isPlausibleExclRatio(ratio)) row.exclusive_ratio = ratio;
        }
      }

      // 조망: building_name 키워드 → VIEW_SCORES 키 ("블루"/"그린") 매칭
      if (apt.view == null || apt.view === "") {
        const names = (articlesByComplex[cpx.complex_no] || [])
          .map(a => a.building_name).filter(Boolean).join(" ");
        if (/한강|낙동강|강변|리버|바다|해변|호수/.test(names)) row.view = "블루";
        else if (/산|봉|마운틴|공원|파크|숲/.test(names)) row.view = "그린";
      }

      // 일조: 남향 비율 기반 추정
      if (apt.sunlight == null || apt.sunlight === "") {
        const arts = (articlesByComplex[cpx.complex_no] || []).filter(a => a.direction);
        const southCount = arts.filter(a => /남/.test(/** @type {string} */ (a.direction))).length;
        if (arts.length > 0 && southCount / arts.length >= 0.5) {
          row.sunlight = "양호";
        }
      }

      if (Object.keys(row).length === 0) { skipped++; continue; }

      row.updated_at = new Date().toISOString();

      if (dryRun) {
        log(PHASE, `  [DRY-RUN] ${apt.name}: ${JSON.stringify(row)}`);
        updated++;
        continue;
      }

      phase1Updates.push({ id: apt.id, name: apt.name, row });
    }
  }

  logStep(`Phase 1 쓰기 시작: ${phase1Updates.length}건`);
  const r1 = await flushPhase(sbMibunyang, phase1Updates, "", "Phase1");
  updated += r1.ok; totalFail += r1.fail;
  logStep(`\n=== Phase 1 완료: 단지정보 갱신 ${updated}, 건너뜀 ${skipped} ===`);
  totalOk += updated;

  // ── Phase 2: articles 매물 수 집계 → unsold / unsold_rate 업데이트 ──
  // (통합 fetch 한 allArticles 재사용 — trade_type_name·last_seen_at 만 읽음)
  if (!NAVER_LAND_ENABLED) {
    logStep("\n── Phase 2: 건너뜀 — 네이버 매물 수집 꺼짐(_naver-land.mjs) ──");
  } else {
    logStep("\n── Phase 2: 매물 수 기반 미분양 추정 ──");

    // 집계: { complex_no: { sell, jeonse, wolse, lastSeen } } — lastSeen = 그 단지 매물을 마지막으로 본 시각(last_seen_at 최댓값)
    /** @type {Record<string, { sell: number; jeonse: number; wolse: number; lastSeen: string | null }>} */
    const counts = {};
    for (const row of /** @type {ArticleRow[]} */ (allArticles)) {
      if (!counts[row.complex_no]) counts[row.complex_no] = { sell: 0, jeonse: 0, wolse: 0, lastSeen: null };
      if (row.trade_type_name === "매매") counts[row.complex_no].sell++;
      else if (row.trade_type_name === "전세") counts[row.complex_no].jeonse++;
      else if (row.trade_type_name === "월세") counts[row.complex_no].wolse++;
      const seenAt = row.last_seen_at;
      const prevSeen = counts[row.complex_no].lastSeen;
      if (seenAt && (prevSeen == null || Date.parse(seenAt) > Date.parse(prevSeen))) counts[row.complex_no].lastSeen = seenAt;
    }
    log(PHASE, `active 매물 집계: ${Object.keys(counts).length}개 단지`);

    // apartments 재조회 (unsold 관련 필드, 페이지네이션)
    const { rows: aptsForUnsoldRows, error: aErr2 } = await fetchAllPages(
      (s) => s.from("apartments").select("id, name, units, unsold, unsold_rate, naver_sell_count, naver_jeonse_count, naver_wolse_count, naver_fetched_at"),
      sbMibunyang,
      { keyCol: "id" },
    );
    if (aErr2) throw new Error(`apartments(매물수) 재조회 실패: ${aErr2}`);
    const aptsForUnsold = /** @type {AptUnsoldRow[]} */ (aptsForUnsoldRows);

    if (aptsForUnsold.length === 0) {
      logError(PHASE, "apartments 재조회 실패: 데이터 없음");
    } else {
      let unsoldUpdated = 0;
      /** @type {AptUpdate[]} */
      const phase2Updates = [];
      const aptIndexUnsold = indexById(aptsForUnsold);

      // N1(세션589 후속 F7) — 옛 동작: 이름 유사도 0.6(전국·거리 없음)으로 짝지은 단지마다 매물 수를 **무조건** 써서,
      // 짝이 여럿이면 단지 순서상 마지막이 이겼다(라이브 1,343곳 중 400곳이 엉뚱한 단지 값 — 메인 실측).
      // 이제 Phase 4 와 같은 게이트: 아파트마다 후보(매물 수가 있는 단지) 중 **500m + 정리한 이름 ≥0.75 +
      // 차수·블록 충돌 없음**을 지난 가장 가까운 단지 하나의 매물 수만 쓴다. 통과한 게 없으면 매물 수는 쓰지 않는다
      // (기존 값도 지우지 않는다 — 비우기는 전이표로 따로). 대신 확인 시각(`naver_fetched_at`)을
      // 비워 화면이 옛 매물 수를 숨기게 한다(그집얼마 세션574). 좌표·이름은 Phase 1 이 읽은 행(`aptIndexBase`)에서 본다
      // (재조회 행 `aptsForUnsold` 에는 lat·lng 가 없다).
      /** @type {Map<string, ComplexRow[]>} */
      const sellCandidatesByApt = new Map();
      for (const cpx of complexes) {
        if (!counts[cpx.complex_no]) continue;
        const ids = matchCache.get(cpx.complex_no);
        if (!ids) continue;
        for (const id of ids) {
          const list = sellCandidatesByApt.get(id);
          if (list) list.push(cpx);
          else sellCandidatesByApt.set(id, [cpx]);
        }
      }

      /** 시각 글자 → ms(표기가 달라도 같은 시각이면 다시 안 쓰려고) @param {string | null | undefined} s */
      const seenMs = (s) => (s ? Date.parse(s) : null);

      for (const apt of aptIndexUnsold.values()) {
        const base = aptIndexBase.get(apt.id);
        if (!base) continue;
        const cpx = pickNaverComplexForListing(base, sellCandidatesByApt.get(apt.id) ?? [], { withinRange: withinMatchRange, distance: distanceM });
        /** @type {Record<string, unknown>} */
        const row = {};

        // 매물 수 업데이트
        if (cpx) {
          const cnt = counts[cpx.complex_no];
          if (cnt.sell !== (apt.naver_sell_count ?? 0)) row.naver_sell_count = cnt.sell;
          if (cnt.jeonse !== (apt.naver_jeonse_count ?? 0)) row.naver_jeonse_count = cnt.jeonse;
          if (cnt.wolse !== (apt.naver_wolse_count ?? 0)) row.naver_wolse_count = cnt.wolse;
        }

        // 매물을 마지막으로 확인한 시각 — 이 작업이 돈 시각이 아니다. 매일 새벽 작업 시각을 적던 옛 코드는
        // 수집이 멈춘 뒤에도 화면에 오늘 날짜를 찍었다(그집얼마 세션574). 고른 단지가 없으면 null = 화면이 매물 수를 숨긴다.
        const lastSeen = cpx ? counts[cpx.complex_no].lastSeen : null;
        if (seenMs(lastSeen) !== seenMs(apt.naver_fetched_at)) row.naver_fetched_at = lastSeen;

        // ⛔ 매물 수를 미분양으로 쓰지 않는다 (세션559에 제거).
        //
        // 옛 코드는 `row.unsold = cnt.sell` 로 **오늘 네이버에 올라온 매매 매물 수**를
        // 미분양 세대수로 기록했다. 그 결과:
        //   · 1,989곳 중 **1,157곳(58%)** 의 `unsold` 가 `naver_sell_count` 와 완전히 같았다
        //   · **81곳**은 미분양이 총세대수보다 많았다(세종더샵예미지 L4블록: 1세대인데 18)
        //   · 미분양률 최대 **11,800%**(익산 제일풍경채 어바니티 = 1세대에 118)
        // 즉 다 팔린 단지라도 집주인 여럿이 이사 가려고 매물을 내놓으면 '미분양'이 되고,
        // 그 값이 scoreRisk 의 안전 점수(가중치 0.14)를 깎았다. 매물은 매일 갈리는
        // '오늘의 매대'지 그 단지의 지속적 성질이 아니다.
        //
        // `fieldMeta.ts` 에 이미 '미분양 > 총세대수면 정보 없음으로 숨김' 방어가 있었지만
        // 그건 **화면만** 가렸고 점수는 그대로 그 값을 썼다 — 손님 눈엔 안 보이는데 점수는 깎이는 상태.
        //
        // 이제 `unsold`·`unsold_rate` 는 **공식 통계만** 채운다:
        //   청약홈(단지별 실측) > KOSIS 시군구 미분양 비례배분(collect-unsold-kosis.mjs)
        // 매물 수 자체는 `naver_sell_count` 로 계속 저장한다 — 화면 참고값으로는 정직한 이름이다.

        if (Object.keys(row).length === 0) continue;

        row.updated_at = new Date().toISOString();

        if (dryRun) {
          log(PHASE, `  [DRY-RUN] ${apt.name}: ${JSON.stringify(row)}`);
          unsoldUpdated++;
          continue;
        }

        phase2Updates.push({ id: apt.id, name: apt.name, row });
      }

      logStep(`Phase 2 쓰기 시작: ${phase2Updates.length}건`);
      const r2 = await flushPhase(sbMibunyang, phase2Updates, "매물수", "Phase2");
      unsoldUpdated += r2.ok; totalFail += r2.fail;
      logStep(`Phase 2 완료: 매물수 기반 갱신 ${unsoldUpdated}건`);
      totalOk += unsoldUpdated;
    }
  }

  const spatialGrid = buildSpatialGrid(complexes);
  log(PHASE, `공간 그리드: ${Object.keys(spatialGrid.grid).length}개 셀`);

  // ── Phase 3: 시세/통계 → naver_* 필드 동기화 ──
  logStep("\n── Phase 3: 시세/통계 → naver_* 필드 동기화 ──");

  // 3-a. complex_price_history 조회 (최근 데이터) — 고유키(id) 커서 페이지네이션
  // 세션534: 38.5만행. 무정렬 OFFSET 이면 페이지마다 다른 표본을 받는다.
  const { rows: priceRows, error: prErr } = await fetchAllPages(
    (s) => s.from("complex_price_history").select("id, complex_no, trade_type, price_avg"),
    sbMibunyang,
    { keyCol: "id" },
  );

  if (prErr) throw new Error(`price_history 조회 실패: ${prErr}`);

  // price_avg를 complex_no + trade_type별로 그룹핑
  /** @type {Record<string, { A1: number[]; B1: number[] }>} */
  const priceByComplex = {};
  if (priceRows) {
    for (const r of /** @type {Array<{ id: number; complex_no: string; trade_type: string; price_avg: number | null }>} */ (priceRows)) {
      if (!r.price_avg || r.price_avg <= 0) continue;
      if (!priceByComplex[r.complex_no]) priceByComplex[r.complex_no] = { A1: [], B1: [] };
      if (r.trade_type === "A1") priceByComplex[r.complex_no].A1.push(r.price_avg);
      else if (r.trade_type === "B1") priceByComplex[r.complex_no].B1.push(r.price_avg);
    }
  }
  logStep(`시세 데이터: ${Object.keys(priceByComplex).length}개 단지`);

  // 3-b. articles floor_info 집계 (통합 fetch 한 allArticles 재사용 — floor_info 만 읽음.
  // parseFloor(null)=null 이 아래 continue 로 스킵되므로 not-null 필터 불필요)
  /** @type {Record<string, number[]>} */
  const floorByComplex = {};
  for (const r of /** @type {ArticleRow[]} */ (allArticles)) {
    const f = parseFloor(r.floor_info);
    if (f == null) continue;
    if (!floorByComplex[r.complex_no]) floorByComplex[r.complex_no] = [];
    floorByComplex[r.complex_no].push(f);
  }
  log(PHASE, `층수 데이터: ${Object.keys(floorByComplex).length}개 단지`);

  // 3-c. apartments 재조회 (naver_* 필드, 페이지네이션)
  const { rows: aptsForNaverRows, error: aErr3 } = await fetchAllPages(
    (s) => s.from("apartments").select("id, name, lat, lng, naver_nearby_median, naver_nearby_avg, naver_jeonse_rate, naver_build_year, naver_avg_floor, naver_nearby_count, naver_fetched_at"),
    sbMibunyang,
    { keyCol: "id" },
  );
  if (aErr3) throw new Error(`apartments(naver) 재조회 실패: ${aErr3}`);
  const aptsForNaver = /** @type {AptNaverRow[]} */ (aptsForNaverRows);

  if (aptsForNaver.length === 0) {
    logError(PHASE, "apartments 재조회 실패: 데이터 없음");
  } else {
    let naverUpdated = 0;
    /** @type {AptUpdate[]} */
    const phase3Updates = [];
    /** @type {Set<string>} */
    const seen = new Set();
    // complex_no → 단지. 같은 번호가 둘이면 먼저 나온 것(옛 `complexes.find` 와 같은 뜻).
    // 옛 코드는 아파트마다·주변 단지마다 6.7만 개를 처음부터 훑어 계산만 753초 걸렸다(2026-12-15 실측).
    /** @type {Map<string, ComplexRow>} */
    const complexByNo = new Map();
    for (const c of complexes) if (!complexByNo.has(c.complex_no)) complexByNo.set(c.complex_no, c);

    for (const apt of aptsForNaver) {
      if (seen.has(apt.id)) continue;
      seen.add(apt.id);

      // 이 아파트 반경 2km 인근 단지 찾기
      const allCnos = findNearbyComplexes(apt, spatialGrid, 2);
      if (allCnos.length === 0) continue;

      /** @type {Record<string, unknown>} */
      const row = {};

        // 매매 시세 (A1) 중위/평균
        /** @type {number[]} */
        const salePrices = [];
        for (const cno of allCnos) {
          if (priceByComplex[cno]?.A1) salePrices.push(...priceByComplex[cno].A1);
        }
        if (salePrices.length > 0) {
          row.naver_nearby_median = median(salePrices);
          row.naver_nearby_avg = Math.round(salePrices.reduce((a, b) => a + b, 0) / salePrices.length);
        }

        // 전세 시세 (B1) → 전세가율
        /** @type {number[]} */
        const jeonPrices = [];
        for (const cno of allCnos) {
          if (priceByComplex[cno]?.B1) jeonPrices.push(...priceByComplex[cno].B1);
        }
        if (jeonPrices.length > 0 && salePrices.length > 0) {
          const saleMedian = median(salePrices);
          const jeonMedian = median(jeonPrices);
          if (saleMedian > 0) {
            row.naver_jeonse_rate = Math.round(jeonMedian / saleMedian * 1000) / 10;
          }
        }

        // 건축연도
        /** @type {number[]} */
        const years = [];
        for (const cno of allCnos) {
          const c = complexByNo.get(cno);
          if (c?.use_approve_ymd) {
            const y = parseInt(String(c.use_approve_ymd).slice(0, 4));
            if (y > 1970 && y < 2040) years.push(y);
          }
        }
        if (years.length > 0) {
          row.naver_build_year = Math.round(years.reduce((a, b) => a + b, 0) / years.length);
        }

        // 평균 층수
        /** @type {number[]} */
        const floors = [];
        for (const cno of allCnos) {
          if (floorByComplex[cno]) floors.push(...floorByComplex[cno]);
        }
        if (floors.length > 0) {
          row.naver_avg_floor = Math.round(floors.reduce((a, b) => a + b, 0) / floors.length * 10) / 10;
        }

        // 주변 단지 수
        row.naver_nearby_count = allCnos.length;

        // naver_nearby_count 만 있으면 스킵 (naver_fetched_at 은 Phase 2 가 매물 확인 시각으로 쓴다 — 여기서 작업 시각을 적지 않는다)
        if (Object.keys(row).length <= 1) continue;

        row.updated_at = new Date().toISOString();

        if (dryRun) {
          log(PHASE, `  [DRY-RUN] ${apt.name}: ${JSON.stringify(row)}`);
          naverUpdated++;
          continue;
        }

        phase3Updates.push({ id: apt.id, name: apt.name, row });
      }

    logStep(`Phase 3 쓰기 시작: ${phase3Updates.length}건`);
    const r3 = await flushPhase(sbMibunyang, phase3Updates, "naver", "Phase3");
    naverUpdated += r3.ok; totalFail += r3.fail;
    logStep(`Phase 3 완료: 시세/통계 갱신 ${naverUpdated}건`);
    totalOk += naverUpdated;
  }

  // ── Phase 4: articles 집계 → apartments (관리비, 방향) ──────
  {
    logStep("\n── Phase 4: 관리비/방향 집계 ──");

    // complex_no → apartment_id 매핑이 이미 Phase 2에서 구축됨
    // articles 관리비 평균·방향 최빈값 집계 (통합 fetch 한 allArticles 재사용 —
    // numeric_maintenance_cost + direction + last_seen_at 만 읽음)
    if (allArticles.length > 0) {
      // complex_no별 집계
      /** @type {Record<string, { costs: Array<{ cost: number; seen: string | null }>; dirs: Record<string, number> }>} */
      const complexAgg = {};
      for (const art of /** @type {ArticleRow[]} */ (allArticles)) {
        const cn = art.complex_no;
        if (!complexAgg[cn]) complexAgg[cn] = { costs: [], dirs: {} };
        if (art.numeric_maintenance_cost != null && art.numeric_maintenance_cost > 0) {
          complexAgg[cn].costs.push({ cost: art.numeric_maintenance_cost, seen: art.last_seen_at });
        }
        if (art.direction) {
          complexAgg[cn].dirs[art.direction] = (complexAgg[cn].dirs[art.direction] || 0) + 1;
        }
      }

      let phase4Updated = 0;
      /** @type {AptUpdate[]} */
      const phase4Updates = [];
      // N1(세션589) — 옛 동작: 이름 유사도 0.6(전국·거리 없음)으로 짝지은 단지마다 **무조건** 덮어써서,
      // 짝이 여럿이면 단지 번호 순 마지막이 이겼다(16km 밖 다른 롯데캐슬 매물의 관리비·향 사고).
      // 이제 아파트마다 후보(매칭 캐시 역인덱스) 중 **500m + 정리한 이름 ≥0.75 + 차수·블록 충돌 없음**을
      // 지난 가장 가까운 단지 하나만 쓴다. 통과한 게 없으면 아무것도 쓰지 않는다(기존 값도 지우지 않는다 —
      // 정리는 전이표로 따로). 쓸 값(관리비·향)이 있는 단지만 후보로 본다.
      /** @type {Map<string, ComplexRow[]>} */
      const candidatesByApt = new Map();
      for (const cpx of complexes) {
        const agg = complexAgg[cpx.complex_no];
        if (!agg || (agg.costs.length === 0 && Object.keys(agg.dirs).length === 0)) continue;
        const ids = matchCache.get(cpx.complex_no);
        if (!ids) continue;
        for (const id of ids) {
          const list = candidatesByApt.get(id);
          if (list) list.push(cpx);
          else candidatesByApt.set(id, [cpx]);
        }
      }

      for (const [aptId, cands] of candidatesByApt) {
        const apt = aptIndexBase.get(aptId);
        if (!apt) continue;
        const cpx = pickNaverComplexForListing(apt, cands, { withinRange: withinMatchRange, distance: distanceM });
        if (!cpx) continue;
        const agg = complexAgg[cpx.complex_no];
        /** @type {Record<string, unknown>} */
        const row = {};
        // V6(사장님 결정) — 관리비는 입주 후 단지만(분양권 매물의 중개사 추정값도 안 씀). 향은 자기 단지면 입주 전에도.
        // 입주 전에 본 매물의 짐작값은 입주 뒤에도 안 쓴다 — 매물마다 마지막으로 본 때로 가른다(본 때를 모르면 안 셈).
        const costs = agg.costs.filter((c) => isMovedIn(apt.completion, now) && isMovedIn(apt.completion, new Date(c.seen ?? 0)));
        if (costs.length > 0) {
          row.avg_maintenance_cost = Math.round(costs.reduce((a, c) => a + c.cost, 0) / costs.length);
        }
        const dirEntries = Object.entries(agg.dirs);
        if (dirEntries.length > 0) {
          dirEntries.sort((a, b) => b[1] - a[1]);
          row.primary_direction = dirEntries[0][0];
        }
        if (Object.keys(row).length === 0) continue;
        if (dryRun) { log(PHASE, `  [DRY-RUN] ${apt.name}: ${JSON.stringify(row)}`); phase4Updated++; continue; }
        phase4Updates.push({ id: apt.id, name: apt.name, row });
      }

      logStep(`Phase 4 쓰기 시작: ${phase4Updates.length}건`);
      const r4 = await flushPhase(sbMibunyang, phase4Updates, "Phase4", "Phase4");
      phase4Updated += r4.ok; totalFail += r4.fail;
      logStep(`Phase 4 완료: 관리비/방향 갱신 ${phase4Updated}건`);
      totalOk += phase4Updated;
    }
  }

  // 여러 Phase 면 쉼표로 잇는다 — monitor-briefing extractWarnRuns 가 쉼표로 단계를 나눈다.
  // 성공이 하나도 없으면 WARN 을 안 쓴다 — 감시 ② 는 실패가 있는 WARN 행을 건너뛰므로, 쓰면 「전부 실패」 날의
  // 「처리 0건」 경보가 브리핑 줄로 내려앉는다. 아래 skip=0 주석(전 Phase ok=0 이면 ② 즉시 발화)을 지키는 조건(세션556 재검사 🟠1).
  if (warnSteps.length > 0 && totalOk > 0) errMsg = `WARN_STEPS: ${warnSteps.join(",")}`;
  logStep("\n=== 전체 동기화 완료 ===");
  } catch (/** @type {unknown} */ err) {
    runStatus = "failure";
    errMsg = err instanceof Error ? err.message : String(err);
    // 쓰기가 멈춘 Phase 는 그때까지 쓴 수를 Error 에 실어 온다 — 안 더하면 408건을 쓰고도 ok 0 으로 남는다(#933 검사 🟡3).
    // 앞 Phase 들은 이미 더했고, 멈춘 Phase 는 throw 로 자기 더하기 줄에 못 갔으니 두 번 세지 않는다.
    const partial = /** @type {{ partial?: { ok: number; fail: number } }} */ (err)?.partial;
    if (partial) { totalOk += partial.ok; totalFail += partial.fail; }
    throw err; // 재던짐 → 진입점 catch 의 logError + exit(1) 보존 (워크플로 failure + 하류 step 스킵)
  } finally {
    await recordCollectorRun(PHASE, {
      status: runStatus,
      ok: totalOk,
      fail: totalFail,
      // skip=0 고정: Phase1 skipped("변경할 필드 없음")는 정상 잡음(상시 수백~1400)이라
      // skip 으로 넘기면 monitor ②(ok===0 && skip===0)가 영원히 못 잡아 silent fail 감시 무력화.
      // skip=0 이어야 전 Phase ok=0(DB 쓰기 전부 실패) 시 ②가 즉시 발화. (세션 373 적대검증)
      skip: 0,
      errorMessage: errMsg,
      startedAt,
      elapsed: ((Date.now() - new Date(startedAt).getTime()) / 1000).toFixed(1),
    });
  }
}

const argv1 = process.argv[1];
const isCLI = argv1 && import.meta.url.endsWith(argv1.replace(/\\/g, "/").split("/").pop() ?? "");
if (isCLI) main().catch((/** @type {unknown} */ err) => {
  logError(PHASE, err instanceof Error ? err.message : String(err));
  process.exit(1);
});
