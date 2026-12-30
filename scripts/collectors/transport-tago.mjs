// @ts-check
/**
 * 교통 접근성 수집기 — Kakao Places + 버스정류장 정적 파일(data.go.kr)
 *
 * 지하철(Kakao SW8, 10km), 버스(data.go.kr #15067528 전국 버스정류장 위치정보,
 *   반경 500m·최근접 15개 raw→정류장명 dedup — 세션497 실측 확정, 아래 §버스 정류장 참조),
 * 고속도로IC(Kakao, 30km), KTX(Kakao, 80km)
 *
 * ⚠️ 세션497: TAGO 실시간 API(`getCrdntPrxmtSttnList`)를 폐기했다. 같은 게이트웨이의
 * 다른 서비스(collect-maintenance)는 정상 수집되는데 TAGO 만 간헐적으로 완전 무응답이었고
 * (원인 미확정), 결정적으로 **서울 단지 391곳(62%)의 "버스 0개"가 거짓으로 확인**됐다 —
 * 서울은 TOPIS(자체 BIS)를 쓰고 TAGO(지자체 BIS 연계)는 서울을 커버하지 않는다. 정적 파일은
 * 서울을 포함한 전국 정류장(연 1회 갱신)을 담고 있어 이 결측을 해소한다.
 * (`docs/superpowers/specs/2026-08-07-transport-busstop-file-gate-verification.md`,
 *  `2026-08-07-transport-busstop-reversal-and-implementation.md` 답습)
 *
 * 사용법:
 *   node scripts/collectors/transport-tago.mjs                     (Supabase UPDATE)
 *   node scripts/collectors/transport-tago.mjs --dry-run           (미리보기만)
 *   node scripts/collectors/transport-tago.mjs --budget-min=180    (벽시계 예산 분 — 기본 180, 0=무제한)
 */
import { parse } from "csv-parse/sync";
import { resolveAtchFileId, resolveLatestFile, fileDownloadUrl } from "./_datago-file.mjs";
import { loadEnv, getSupabase, log, logError, fetchWithRetry, sleep, recordCollectorRun, createReporter, selectAll, budgetExceeded, haversineKm, createConnectionBreaker, isConnectionFailure, assertKakaoShape, joinRunMessage, TRANSPORT_GONE_BLOCKED } from "./_shared.mjs";

/**
 * @typedef {{ place_name?: string, category_name?: string, distance?: string|number, x?: string|number, y?: string|number }} KakaoDoc
 * @typedef {{ documents?: KakaoDoc[], meta?: { is_end?: boolean } }} KakaoSearchResponse
 * @typedef {{ nodenm?: string, [k: string]: unknown }} TagoBusStop
 * @typedef {{ name: string, lat: number, lng: number, city?: string }} BusStopRecord
 * @typedef {{ apartment_id: string, updated_at: string, subway_dist: number, ic_dist: number, ktx_dist: number, bus_routes: number }} OldTransportRow
 */

loadEnv();

const PHASE = "transport";
const KAKAO_KEY = process.env.KAKAO_KEY;

/**
 * Kakao Local API 반경 상한 — 공식 문서상 radius 는 0~20000(m)이고, 넘기면 검색 자체가
 * HTTP 400 ValidationError(`query.radius should be at most 20000`)로 거절된다.
 * https://developers.kakao.com/docs/ko/local/dev-guide
 */
export const KAKAO_MAX_RADIUS_M = 20000;

/**
 * 검색 반경(m). 전부 KAKAO_MAX_RADIUS_M 이하여야 한다 — 회귀 가드 = transport-tago.test.mjs.
 *
 * 세션 497: IC 가 30000, KTX 가 80000 이라 이 수집기가 도입된 2026-03-19 이래 두 검색이
 * **매 호출 400 으로 실패**했다. 호출부가 예외를 삼켜 ic/ktxFailCount 로만 세는 탓에
 * collector_runs 는 계속 success 였고, DB 는 ktx_dist 2,526행 전부(100%)·ic_dist 96.6%
 * 가 센티널 99 로 굳었다.
 *
 * 20000 으로 낮춰도 점수는 한 점도 잃지 않는다: scoreLocation 의 IC_DIST_TIERS 는 10km,
 * KTX_DIST_TIERS 는 15km 를 넘으면 0점이라 20km 밖은 센티널 99 와 결과가 같다.
 */
export const RADIUS = { SUBWAY: 10000, IC: 20000, KTX: 20000 };

/**
 * 키워드 검색은 size=15 가 상한이라, 이름만 비슷한 잡음(편의점·주유소·다리)이 앞자리를 채우면
 * 정작 찾으려는 시설이 1페이지 밖으로 밀린다. 전 단지 표본 실측 = 1페이지만 보면 IC 3.0%·
 * KTX 4.8% 를 놓친다. 3페이지까지 넘기면 IC 98.5%·KTX 89.0% 회수(나머지는 20km 안에 실재 안 함).
 */
const SEARCH_MAX_PAGES = 3;

/**
 * 오염 필터 교체 시각(백필 커트라인). 이 시각 **이전**에 수집된 transport 행은 이름 기반
 * 필터가 만든 `ic_dist`/`ktx_dist` 를 갖고 있으므로 미완료로 간주해 다시 수집한다.
 * 자세한 이유는 `fetchCollectedApartmentIds` 주석 참조.
 */
export const FILTER_FIX_AT = "2026-08-07T00:00:00.000Z";

/**
 * 다시 받기(그집얼마 세션553) — 한 번 저장한 단지를 다시 안 봐서, 그 뒤 생긴 역·나들목이 영영 안 들어왔다(기장역 옆 단지 KTX 16.4km).
 * 저장한 지 REFRESH_DAYS 일 넘은 행을 오래된 순으로 회차(주 2회)마다 최대 REFRESH_LIMIT 곳. 30일 ≈ 8.6회차 × 500 = 4,300 > 전체 3,605행.
 */
export const REFRESH_DAYS = 30;
export const REFRESH_LIMIT = 500;
/** 다시 받기는 회차 시작 이만큼 뒤엔 멈춘다 — 429·503 만 오는 날 뒤의 시설·학교 단계를 밀지 않게(신규·재시도의 180분 예산은 그대로). */
export const REFRESH_STOP_MIN = 60;
/**
 * 다시 받았더니 있던 것이 「없음」이 된 단지는 모아 뒀다가 회차 끝에 이 수 이하일 때만 저장한다. 넘으면 역이 없어진 게 아니라
 * 카카오 분류·버스 파일 모양이 바뀐 것으로 보고 하나도 저장하지 않는다 — 정상 응답 0건이라 실패로는 안 잡힌다.
 */
export const GONE_SAVE_LIMIT = 20;

const DEFAULT_SUBWAY_DIST = 9999;
const DEFAULT_IC_DIST = 99;
const DEFAULT_KTX_DIST = 99;

// ── 버스 정류장 정적 파일 (data.go.kr #15067528) ──────────────────
// 세션497 게이트1(N=30, 15개 지역) 실측 확정: 반경 500m.
//
// ⚠️ 상한은 **고유 정류장 기준**이다(세션498 정정). 국토부 전국 파일은 정류장 기둥 하나를
// 방향별·지자체체계별로 여러 행에 나눠 담는다 — 서울 실측 16,980행인데 고유 이름은 9,057개,
// 모든 행이 서로 다른 좌표, "같은 이름 2회"가 3,914건으로 최다(전형적 상·하행 분리).
// 서울시 TOPIS 공식 집계는 11,231건이라 국가 파일이 51% 부풀어 있다(시점 차이로는 설명 불가 —
// 서울분 정보수집일이 전부 2025-10 한 달).
//
// 이전 구현은 dedup **전에** 15개로 잘라서, 중복이 촘촘한 도심일수록 15칸이 같은 정류장의
// 중복 행으로 채워져 고유 정류장 수가 과소 계상됐다. 전 단지 2,635곳 재계산 실측:
//   · 1,449곳(55%)이 실제보다 적게 계산 — 평균 2.54개(= 교통 원점수 5.08점) 손실
//   · 15개 만점 버킷 0곳 (아무도 만점을 못 받는 상태)
//   · 지역 편향: 대구 -10.05점 · 서울 -9.47점 · 부산 -8.60점 vs 제주 -0.40점 · 대전 -0.60점
// 그래서 **dedup 을 먼저, 자르기를 나중에** 한다. 옛 순서의 근거였던 "게이트2 재현율 64%"는
// 옛 TAGO DB 값과의 일치율인데, 그 옛 값이 서울에서 통째로 거짓이었다는 게 이 PR 의 출발점이라
// 잣대 자체가 무효다(같은 문서 §(b) 가 그렇게 결론지었다).
const BUS_RADIUS_M = 500;
// 고유 정류장 상한. src/constants/scoringTiers.ts 의 FULL_BUS_ROUTES(만점 기준)와 같은 값이어야
// 만점 도달이 가능하다 — 둘의 동기화는 transport-tago.test.mjs 가 가드한다.
const BUS_UNIQUE_CAP = 20;
const BUS_GRID_CELL_DEG = 0.01; // ≈1.1km — 반경 500m 조회 시 자기 셀+인접 8셀로 충분
const BUS_STOPS_PUBLIC_DATA_PK = "15067528";
/**
 * 비교 기준 판(20251031)의 식별자 — **값은 지금 판(`resolveLatestFile`)에서 읽고, 이 판은 새 판의 구멍을 찾고 메우는 데만 쓴다**
 * (`fillBusStopHoles`). 지금 판 20261109 엔 홍성(1302→8)·예산(1364→1)·양양(396→9)이 통째로 빠져 있다(2026-12-27 실측).
 * 한계 · 언제 바꿔야 하나: 메운 시군의 값은 2025-10 에 멈춰 있다. 그 시군들이 다 들어 있는 판이 나오면 그 판의 식별자로 올리되, **그보다 더 새 판이 나온 뒤에만** 올린다(지금 판을 넣으면 두 판이 같아 매 회차 null).
 * 구멍 난 판(20261109)으로 올리면 그 시군은 영영 못 메운다.
 */
const BUS_STOPS_BASELINE_DETAIL_PK = "uddi:f74b9799-9db1-4754-a5d0-b66e2ae705f3";
/**
 * 시군 구멍 판정 — 기준 판의 그 시군 정류장 가운데 새 판 정류장이 50m 안에 있는 비율이 절반 아래면 「통째로 빠졌다」로 본다.
 * 2026-12-27 두 판 159개 시군 실측: 빠진 넷(양양 2% · 속초 8% · 홍성 9% · 예산 10%) 다음이 강릉 65%(20곳짜리) ·
 * 정류장 100곳 넘는 시군의 최저는 함양 90% — 10% 와 65% 사이가 비어 있어 문턱이 어느 쪽으로도 빠듯하지 않다.
 * 이름이 아니라 **위치**로 맞대는 까닭: 새 판은 광주·전남의 도시 이름을 「전남광주통합특별시 …」로 바꿨다.
 */
const BUS_HOLE_NEAR_M = 50;
const BUS_HOLE_MIN_NEAR_RATIO = 0.5;
/**
 * 시군의 **일부만** 빠진 것은 0.02도(약 2km) 칸으로 같은 절반 문턱을 한 번 더 본다. 2026-12-27 실제 판을 잘라 화면 단지 1,767곳에서
 * 거짓 「0곳」을 센 값(시군만 → 칸 더함): 서울 남쪽 40% 53→0 · 인천 45% 76→2 · 수원 45% 16→0. 온전한 판에서 값이 달라지는 단지는 1곳(12→13).
 * 0.01도는 달라지는 단지가 5곳으로 늘고, 0.05도는 서울 12·수원 16곳이 남는다. 기준 판 정류장이 3곳 아래인 칸은 한두 곳 철거와 못 가려 안 본다.
 * 한계: 빠진 자리의 가장자리 칸(절반 넘게 남음)과 여기저기 흩어져 빠진 것은 안 잡는다.
 */
const BUS_HOLE_CELL_DEG = 0.02;
const BUS_HOLE_CELL_MIN_STOPS = 3;
/**
 * 그렇게 칸으로 메운 정류장이 이보다 많으면 파일이 깨진 것으로 보고 안 쓴다 — 온전한 20261109 판은 268곳(46칸), 수원 남쪽 45% 만 빠져도 1,074곳,
 * 앞 97% 만 온 파일은 3,273곳이다. 칸 수로 재지 않는 까닭: 46칸 대 61·72칸이라 거의 안 갈린다.
 * 언제 바꿔야 하나: 기준 판이 낡을수록 멀쩡한 판의 268 도 자란다 — 멀쩡한데 걸리면 문턱이 아니라 기준 판을 올린다.
 */
const BUS_MAX_CELL_STOPS = 600;
/** 지금 판이 기준 판의 90% 아래면 반쪽 파일로 보고 안 쓴다 — 정상 판끼리는 227,060 → 227,102곳(100.02%)이고, 네 시군이 통째로 빠져도 1.4% 다. */
const BUS_MIN_LATEST_RATIO = 0.9;
/** 메울 시군이 이보다 많으면 시군 몇 곳이 빠진 게 아니라 파일이 깨진 것으로 보고 안 쓴다 — 20261109 판은 159곳 중 4곳. */
const BUS_MAX_HOLES = 10;
/** 이미 알고 있는 구멍(20261109 판). 메운 시군이 이것과 달라지면 회차 사유에 남겨 아침 브리핑에 띄운다 — 확인한 뒤 이 목록을 맞춘다. */
const BUS_KNOWN_HOLES = ["강원특별자치도 속초시", "강원특별자치도 양양군", "충청남도 예산군", "충청남도 홍성군"];

/**
 * 카카오 받기 — 200 이어도 모양이 깨진 응답(meta·documents 배열 없음)은 「0건」이 아니라 받기 실패로 던진다
 * (_shared assertKakaoShape · 그집얼마 세션552). 정상 0건(`documents: []`)은 그대로 통과.
 * @param {string} url
 * @param {string} what 오류 문구에 넣을 질의(키워드·카테고리 코드)
 * @returns {Promise<KakaoSearchResponse>}
 */
async function fetchKakao(url, what) {
  const res = await fetchWithRetry(url, { headers: { Authorization: `KakaoAK ${KAKAO_KEY}` } });
  return assertKakaoShape(await res.json(), what);
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {string} keyword
 * @param {number} radius
 * @param {number} [page]
 * @returns {Promise<KakaoSearchResponse>}
 */
async function searchKakao(lat, lng, keyword, radius, page = 1) {
  const url = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(keyword)}&x=${lng}&y=${lat}&radius=${radius}&sort=distance&size=15&page=${page}`;
  return fetchKakao(url, keyword);
}

/**
 * 필터를 통과하는 가장 가까운 결과 1건을 찾을 때까지 페이지를 넘긴다.
 *
 * `sort=distance` 라 페이지는 거리 오름차순이므로, 먼저 통과한 것이 곧 최근접이다.
 * 잡음이 1페이지 15칸을 채워 진짜 시설을 밀어내는 문제(IC 3.0%·KTX 4.8%)를 해소한다.
 * 결과가 없으면 `is_end` 또는 빈 페이지에서 조기 종료해 불필요한 호출을 안 만든다.
 *
 * @param {number} lat
 * @param {number} lng
 * @param {string} keyword
 * @param {number} radius
 * @param {(d: KakaoDoc) => boolean} filter
 * @returns {Promise<KakaoDoc[]>} 통과한 것들(최근접 우선). 없으면 빈 배열.
 */
export async function searchKakaoUntilMatch(lat, lng, keyword, radius, filter) {
  for (let page = 1; page <= SEARCH_MAX_PAGES; page++) {
    const data = await searchKakao(lat, lng, keyword, radius, page);
    const docs = data.documents || [];
    const hits = docs.filter(filter);
    if (hits.length > 0) return hits;
    if (docs.length === 0 || data.meta?.is_end) return [];
  }
  return [];
}

/**
 * @param {number} lat
 * @param {number} lng
 * @param {string} categoryCode
 * @param {number} radius
 * @returns {Promise<KakaoDoc[]>}
 */
async function searchKakaoCategory(lat, lng, categoryCode, radius) {
  const url = `https://dapi.kakao.com/v2/local/search/category.json?category_group_code=${categoryCode}&x=${lng}&y=${lat}&radius=${radius}&sort=distance&size=15`;
  return (await fetchKakao(url, categoryCode)).documents || [];
}

/**
 * GET fileDownload.do 로 실제 CSV(EUC-KR) 를 받는다. 파일 번호(atchFileId)는 판마다 다르므로 하드코딩하지 않고
 * 매 실행 시 물어본다(세션497 지시 · 공용 `_datago-file.mjs`).
 *
 * @param {{ atchFileId: string, fileDetailSn: string }} ref
 * @returns {Promise<Buffer>}
 */
export async function downloadBusStopsCsv(ref) {
  const res = await fetchWithRetry(fileDownloadUrl(ref), { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(60000) }, 3);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) throw new Error("버스정류장 파일 다운로드 결과가 비어 있음");
  return buf;
}

/**
 * CSV 텍스트(정류장번호,정류장명,위도,경도,정보수집일,모바일단축번호,도시코드,도시명,관리도시명)
 * → { name, lat, lng, city }[]. RFC4180 인용부호(정류장명에 콤마 포함 케이스 존재) 대응을 위해
 * csv-parse(MIT) 사용 — naive split(",") 은 세션497 조사에서 미확정 정정을 낳았다(oss-first 답습).
 *
 * EUC-KR 디코딩은 호출부(`loadBusStops`) 책임 — 이 함수는 이미 디코딩된 텍스트만 받는다
 * (IO 와 순수 파싱 로직을 분리해 EUC-KR 인코더 없이도 단위 테스트 가능하게 한다).
 *
 * @param {string} text
 * @returns {BusStopRecord[]}
 */
export function parseBusStopsCsv(text) {
  const records = parse(text, { columns: true, skip_empty_lines: true, relax_column_count: true, trim: true });
  /** @type {BusStopRecord[]} */
  const stops = [];
  for (const r of /** @type {Record<string, string>[]} */ (records)) {
    const lat = parseFloat(r["위도"]);
    const lng = parseFloat(r["경도"]);
    const name = r["정류장명"];
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !name) continue;
    stops.push({ name, lat, lng, city: r["도시명"] });
  }
  return stops;
}

/**
 * 정류장 배열 → 위경도 그리드 인덱스(Map). 반경 500m 조회 시 자기 셀+인접 8셀만 훑으면 되므로
 * O(N) 전처리 + O(1) 근사 조회로 227,000+ 건도 아파트당 밀리초 단위로 매칭한다.
 *
 * @param {BusStopRecord[]} stops
 * @returns {Map<string, BusStopRecord[]>}
 */
export function buildBusStopGrid(stops) {
  /** @type {Map<string, BusStopRecord[]>} */
  const grid = new Map();
  for (const s of stops) {
    const key = `${Math.floor(s.lat / BUS_GRID_CELL_DEG)}_${Math.floor(s.lng / BUS_GRID_CELL_DEG)}`;
    const arr = grid.get(key);
    if (arr) arr.push(s);
    else grid.set(key, [s]);
  }
  return grid;
}

/**
 * 그 좌표의 자기 셀+인접 8셀에 든 정류장(반경 1km 아래 조회용).
 * @param {Map<string, BusStopRecord[]>} grid
 * @param {number} lat
 * @param {number} lng
 * @returns {BusStopRecord[]}
 */
function stopsInNearCells(grid, lat, lng) {
  const latCell = Math.floor(lat / BUS_GRID_CELL_DEG);
  const lngCell = Math.floor(lng / BUS_GRID_CELL_DEG);
  /** @type {BusStopRecord[]} */
  const candidates = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const arr = grid.get(`${latCell + dy}_${lngCell + dx}`);
      if (arr) candidates.push(...arr);
    }
  }
  return candidates;
}

/**
 * 새 판에서 통째로 빠진 시군과, 그 밖의 시군에서 뭉텅이로 빠진 칸을 기준 판의 정류장으로 메운다(판정 = 위 BUS_HOLE_* 주석).
 * 나머지는 새 판 그대로 — 정류장이 정상적으로 준 곳까지 옛 값에 묶지 않는다. 메운 자리에 새 판이 남긴 몇 곳은 함께 두고,
 * 겹치는 것은 `matchNearbyBusStops` 의 이름 dedup 이 거른다.
 *
 * @param {BusStopRecord[]} latest 지금 판
 * @param {BusStopRecord[]} baseline 비교 기준 판
 * @returns {{ stops: BusStopRecord[], holes: { city: string, before: number, near: number }[], back: string[], cells: number, cellStops: number }}
 *   before = 기준 판 정류장 수 · near = 그 가운데 새 판 정류장이 곁(50m)에 있는 수 · back = 알던 구멍인데 새 판에 돌아온 시군 ·
 *   cells·cellStops = 통째로 빠진 시군 **밖에서** 메운 칸 수와 그 정류장 수
 */
export function fillBusStopHoles(latest, baseline) {
  const grid = buildBusStopGrid(latest);
  /** @typedef {{ stops: BusStopRecord[], near: number }} Group */
  /** @type {Map<string, Group>} */
  const byCity = new Map();
  /** @type {Map<string, Group>} */
  const byCell = new Map();
  for (const s of baseline) {
    const near = stopsInNearCells(grid, s.lat, s.lng).some((t) => haversineKm(s.lat, s.lng, t.lat, t.lng) * 1000 <= BUS_HOLE_NEAR_M);
    for (const [groups, key] of /** @type {[Map<string, Group>, string][]} */ ([
      [byCity, s.city ?? ""],
      [byCell, `${Math.floor(s.lat / BUS_HOLE_CELL_DEG)}_${Math.floor(s.lng / BUS_HOLE_CELL_DEG)}`],
    ])) {
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { stops: [], near: 0 }));
      g.stops.push(s);
      if (near) g.near++;
    }
  }
  const isHole = (/** @type {Group} */ g) => g.near / g.stops.length < BUS_HOLE_MIN_NEAR_RATIO;
  const holes = [...byCity].filter(([, c]) => isHole(c));
  const holeCities = new Set(holes.map(([city]) => city));
  const cells = [...byCell.values()]
    .filter((c) => c.stops.length >= BUS_HOLE_CELL_MIN_STOPS && isHole(c))
    .map((c) => c.stops.filter((s) => !holeCities.has(s.city ?? ""))) // 빠진 시군의 정류장은 이미 통째로 메운다
    .filter((stops) => stops.length > 0);
  const cellStops = cells.flat();
  return {
    stops: [...latest, ...holes.flatMap(([, c]) => c.stops), ...cellStops],
    holes: holes.map(([city, c]) => ({ city, before: c.stops.length, near: c.near })),
    back: BUS_KNOWN_HOLES.filter((k) => byCity.has(k) && !holeCities.has(k)),
    cells: cells.length,
    cellStops: cellStops.length,
  };
}

/**
 * 반경 500m 이내 정류장을 거리순으로 정렬해 **가까운 순 고유 정류장 최대 20개**를 돌려준다.
 *
 * ⚠️ 순서가 핵심이다 — **이름 dedup 이 먼저, 자르기가 나중**이다(세션498 정정). 반대로 하면
 * 중복 등재가 촘촘한 도심에서 상한 칸이 같은 정류장의 중복 행으로 채워져 고유 정류장 수가
 * 과소 계상된다(위 BUS_UNIQUE_CAP 주석의 전 단지 실측 참조).
 *
 * 반환 모양(`{nodenm}[]`)은 그대로라 `buildTransportRow` 는 손대지 않는다. 거기서 한 번 더 도는
 * `Set(nodenm)` dedup 은 이 함수가 이미 고유만 넘기므로 통과값이 같다(중복 방어로 남겨둔다).
 *
 * @param {Map<string, BusStopRecord[]>} grid
 * @param {number} lat
 * @param {number} lng
 * @returns {TagoBusStop[]}
 */
export function matchNearbyBusStops(grid, lat, lng) {
  const sorted = stopsInNearCells(grid, lat, lng)
    .map((s) => ({ name: s.name, dist: haversineKm(lat, lng, s.lat, s.lng) * 1000 }))
    .filter((s) => s.dist <= BUS_RADIUS_M)
    .sort((a, b) => a.dist - b.dist);

  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {TagoBusStop[]} */
  const out = [];
  for (const s of sorted) {
    if (seen.has(s.name)) continue; // 같은 정류장의 방향별·체계별 중복 행
    seen.add(s.name);
    out.push({ nodenm: s.name });
    if (out.length >= BUS_UNIQUE_CAP) break;
  }
  return out;
}

/**
 * 판 이름(「…_20261109」)의 날짜. 없으면 빈 글자.
 * @param {{ name: string }} ref
 */
const editionOf = (ref) => /\d{8}/.exec(ref.name)?.[0] ?? "";

/**
 * 판 하나를 받아 정류장 목록으로.
 * @param {string} label 로그에 적을 판 이름
 * @param {{ atchFileId: string, fileDetailSn: string, name: string }} ref
 * @returns {Promise<BusStopRecord[]>}
 */
async function loadBusStops(label, ref) {
  log(PHASE, `버스정류장 ${label}: ${ref.name || "이름 없음"} atchFileId=${ref.atchFileId}`);
  const buf = await downloadBusStopsCsv(ref);
  const stops = parseBusStopsCsv(new TextDecoder("euc-kr").decode(buf));
  if (stops.length === 0) throw new Error(`${label} 파싱된 정류장 0건`);
  log(PHASE, `버스정류장 ${label}: ${(buf.length / 1024 / 1024).toFixed(1)}MB · ${stops.length}건`);
  return stops;
}

/**
 * 버스정류장 파일 두 판(지금 판·비교 기준 판)을 받아 구멍을 메우고 그리드를 만든다(수집기 실행당 1번,
 * 아파트마다가 아니다 — 네트워크 호출은 여기서만 발생하고 이후 매칭은 전부 인메모리다).
 *
 * 실패(네트워크·파싱 이상·반쪽 파일) 시 grid = null — 호출부는 이번 회차 전체를 "버스 수집 실패"로
 * 취급해 세션98 이래의 null(실패)/[](성공·0건) 구분 계약을 그대로 유지한다.
 * **기준 판만 못 받아도 null 이다** — 구멍이 어디인지 모른 채 새 판을 쓰면 빠진 시군이 「정류장 0개」로 저장되고,
 * 기준 판만 쓰면 이미 새 값이 된 단지가 옛 값으로 되돌아간다. null 이면 옛 값이 남고 다음 회차가 다시 한다.
 *
 * @returns {Promise<{ grid: Map<string, BusStopRecord[]> | null, note: string | null }>}
 *   note = 회차 사유에 남길 말 — 못 쓴 까닭(grid null) 또는 메운 시군이 알던 것과 달라졌다는 말. 없으면 null
 */
export async function loadBusStopGrid() {
  try {
    const latestRef = await resolveLatestFile(BUS_STOPS_PUBLIC_DATA_PK);
    const baselineRef = await resolveAtchFileId(BUS_STOPS_PUBLIC_DATA_PK, BUS_STOPS_BASELINE_DETAIL_PK);
    // 포털이 옛 식별자에도 지금 판을 주기 시작하면 두 판이 같아져 구멍이 하나도 안 보인다
    if (latestRef.atchFileId === baselineRef.atchFileId) throw new Error(`지금 판과 비교 기준 판이 같은 파일(${latestRef.atchFileId}) — 구멍을 찾을 수 없음`);
    // 번호는 달라도 내용이 같은 판일 수 있다 — 판 이름의 날짜로도 본다. 날짜를 모르면 견줄 수 없으니 안 쓴다
    const [latestEd, baselineEd] = [editionOf(latestRef), editionOf(baselineRef)];
    if (!latestEd || !baselineEd || latestEd <= baselineEd) throw new Error(`지금 판(${latestEd || "날짜 모름"})이 비교 기준 판(${baselineEd || "날짜 모름"})보다 새 판이 아님`);
    const latest = await loadBusStops("지금 판", latestRef);
    const baseline = await loadBusStops("비교 기준 판", baselineRef);
    if (latest.length < baseline.length * BUS_MIN_LATEST_RATIO) throw new Error(`지금 판이 반쪽인 듯 — 정류장 ${latest.length}곳(기준 판 ${baseline.length}곳)`);
    const { stops, holes, back, cells, cellStops } = fillBusStopHoles(latest, baseline);
    if (holes.length > BUS_MAX_HOLES) throw new Error(`지금 판이 깨진 듯 — 통째로 빠진 시군 ${holes.length}곳`);
    if (cellStops > BUS_MAX_CELL_STOPS) throw new Error(`지금 판이 깨진 듯 — 시군 일부에서 뭉텅이로 빠진 정류장 ${cellStops}곳(${cells}칸)`);
    for (const h of holes) {
      logError(PHASE, `⚠️ 버스정류장 지금 판에 「${h.city}」 가 통째로 빠짐 — 기준 판 ${h.before}곳 중 ${h.near}곳만 남아 기준 판 정류장으로 메움`);
    }
    if (cells > 0) log(PHASE, `버스정류장 시군 일부에서 빠진 ${cells}칸 ${cellStops}곳도 기준 판 정류장으로 메움`);
    const grid = buildBusStopGrid(stops);
    log(PHASE, `버스정류장 ${stops.length}건 → 그리드 ${grid.size}셀 구축 완료`);
    const added = holes.map((h) => h.city).filter((c) => !BUS_KNOWN_HOLES.includes(c));
    const change = [added.length > 0 && `새로 빠짐 ${added.join("·")}`, back.length > 0 && `돌아옴 ${back.join("·")}`].filter(Boolean).join(" · ");
    return { grid, note: change ? `버스정류장 메운 시군이 달라짐 — ${change}` : null };
  } catch (err) {
    const note = err instanceof Error ? err.message : String(err);
    logError(PHASE, `버스정류장 파일 로드 실패: ${note}`);
    return { grid: null, note };
  }
}

/**
 * transport 테이블 upsert row 조립 (순수 함수, 테스트용 export)
 *
 * 세션98: busStops 가 null 이면 수집 실패 → bus_routes + bus_stop_names 둘 다 NULL.
 * 빈 배열이면 성공·0건 → bus_routes=0, bus_stop_names=null (현행 유지).
 */
/**
 * @param {{ apartmentId: string, subways: KakaoDoc[], busStops: TagoBusStop[]|null, validICs: KakaoDoc[], validKTX: KakaoDoc[] }} args
 */
export function buildTransportRow({ apartmentId, subways, busStops, validICs, validKTX }) {
  const subwayDist = subways.length > 0 ? Math.round(Number(subways[0].distance)) : DEFAULT_SUBWAY_DIST;
  const subwayName = extractSubwayName(subways[0]);
  const subwayLines = extractSubwayLines(subways, subwayName);

  // 수집 실패(null)와 실제 0건([]) 구분
  const busStopNames = busStops === null
    ? null
    : [...new Set(busStops.map((/** @type {TagoBusStop} */ d) => d.nodenm).filter(Boolean))];
  const busRoutes = busStopNames === null ? null : busStopNames.length;
  const busStopNamesStr = (busStopNames && busStopNames.length > 0) ? busStopNames.join(",") : null;

  const icDist = validICs.length > 0 ? Math.round(Number(validICs[0].distance) / 1000 * 10) / 10 : DEFAULT_IC_DIST;
  const ktxDist = validKTX.length > 0 ? Math.round(Number(validKTX[0].distance) / 1000 * 10) / 10 : DEFAULT_KTX_DIST;

  return {
    apartment_id: apartmentId,
    subway_dist: subwayDist,
    subway_name: subwayName,
    subway_lines: subwayLines,
    bus_routes: busRoutes,
    bus_stop_names: busStopNamesStr,
    ic_dist: icDist,
    ktx_dist: ktxDist,
    updated_at: new Date().toISOString(),
  };
}

/** 카테고리 경로 비교용 정규화 — 카카오가 `A > B > C` 로 주는 공백을 제거한다. */
const normCat = (/** @type {string|undefined} */ c) => (c || "").replace(/\s+/g, "");

/**
 * KTX 정차역 필터 — **카테고리로만** 판정한다.
 *
 * 세션 497: 옛 판정은 `이름이 "역"으로 끝남 || 카테고리에 "기차"/"철도"` 였다. 이름 조건이
 * 느슨해 `롯데렌터카 픽업존 부전KTX역`·`KB국민은행 KTX광명역` 같은 상점이 통과했다(전 단지
 * 대조 1.4% 오염). 더 중요한 건 **이름이 "역"으로 끝나기만 하면 지하철역도 통과**한다는 점 —
 * 지하철은 이미 SW8 카테고리로 따로 재므로 같은 시설을 두 지표에 겹쳐 넣는 통로였다.
 *
 * 카카오가 정차역을 `교통,수송 > 기차,철도 > 기차역 > KTX정차역`(또는 `KTX,SRT정차역`)으로
 * 이미 분류해 주므로 그것만 받는다.
 *
 * @param {KakaoDoc} doc
 * @returns {boolean}
 */
export function isValidStation(doc) {
  const cat = normCat(doc.category_name);
  return cat.includes("기차역") && cat.includes("KTX");
}

/**
 * 고속도로 IC 필터 — **카테고리로만** 판정한다.
 *
 * 세션 497: 옛 판정은 `이름에 "IC"/"나들목"/"인터체인지" 포함` 이었다. 전 단지 대조 결과
 * **75.3% 가 틀린 값**이었고(오차 중앙 1.3km·최대 18.2km, 전부 과소평가) 실제로 잡히던 것들:
 *   청춘나들목(문화시설)·나들목식당(한식)·타이어월드 용인IC점·CU 평택어연IC점·
 *   IC모바일 화곡역점(휴대폰)·가락IC육교(교량)·아이씨…(IT회사, "아이씨"로 읽히는 이름)
 *
 * 카카오 카테고리 전수 집계(표본 250단지·질의 3종)로 진짜 IC 는 두 갈래뿐임을 확정:
 *   `교통,수송 > 도로시설 > IC > 고속도로IC`  4,234회
 *   `교통,수송 > 도로시설 > IC`                 657회
 * 나머지 `도로시설 > 교량,다리`(1,270회)·`도로시설 > 교차로`(326회)·`입출구`(378회)는 IC 가 아니다.
 * 따라서 조건은 `도로시설 > IC` 포함 하나로 충분하다.
 *
 * @param {KakaoDoc} doc
 * @returns {boolean}
 */
export function isValidIC(doc) {
  return normCat(doc.category_name).includes("도로시설>IC");
}

/**
 * 가장 가까운 지하철역의 역명 추출
 * @param {KakaoDoc | undefined} doc
 * @returns {string | null}
 */
export function extractSubwayName(doc) {
  if (!doc) return null;
  const name = doc.place_name || "";
  const match = name.match(/^(.+?역)/);
  return match ? match[1] : name;
}

/**
 * 지하철 결과에서 가장 가까운 역의 노선 추출
 * @param {KakaoDoc[]} subways
 * @param {string | null} stationName
 * @returns {string | null}
 */
export function extractSubwayLines(subways, stationName) {
  if (!stationName || subways.length === 0) return null;
  const baseName = stationName.replace(/역$/, "");
  const lines = new Set();
  for (const s of subways) {
    if (!(s.place_name || "").includes(baseName)) continue;
    const cat = s.category_name || "";
    const lineMatch = cat.match(/(\d+호선|[가-힣]+선)$/);
    if (lineMatch) lines.add(lineMatch[1]);
    const nameMatch = (s.place_name || "").match(/(\d+호선|[가-힣]+선)$/);
    if (nameMatch) lines.add(nameMatch[1]);
  }
  return lines.size > 0 ? [...lines].join(",") : null;
}

/**
 * 호출 실패율이 임계를 넘는 신호를 찾는다 (순수 함수, 테스트용 export).
 *
 * 세션 496: 4개 외부 호출(지하철/버스/IC/KTX)이 전부 try/catch 로 실패를 삼켜 8-06 TAGO
 * 100% 장애 때도 collector_runs 는 정상 기록됐다. main() 은 이 함수로 판정만 위임하고
 * 로그 출력은 호출부가 담당 — 판정 로직을 main() 밖으로 빼서 단위 테스트 가능하게 한다.
 *
 * @param {{ subway: number, bus: number, ic: number, ktx: number }} fails 신호별 실패 건수
 * @param {number} attempted 이번 회차에 실제로 시도한 단지 수
 * @param {number} [threshold] 경고 임계 (0~1), 기본 0.5
 * @returns {{ label: string, count: number, rate: number }[]} 임계를 넘은 신호만
 */
export function findHighFailureRates(fails, attempted, threshold = 0.5) {
  if (attempted <= 0) return [];
  const entries = [
    { label: "지하철", count: fails.subway },
    { label: "버스(정류장파일)", count: fails.bus },
    { label: "IC", count: fails.ic },
    { label: "KTX", count: fails.ktx },
  ];
  return entries
    .map((e) => ({ ...e, rate: e.count / attempted }))
    .filter((e) => e.rate > threshold);
}

/**
 * transport 테이블에서 "버스정류장 매칭이 실제로 성공한" apartment_id 집합 (완료 판정).
 *
 * ⚠️ 완료 판정 기준 = `bus_routes IS NOT NULL` (subway_name 아님, 세션 496 정정).
 *    세션98 설계(현재는 `matchNearbyBusStops`/`loadBusStopGrid`, 세션497부터 TAGO 실시간 API
 *    대신 정적 파일 매칭)가 이미 성공/실패를 명확히 구분해 뒀다:
 *      null = 이번 회차 버스정류장 파일 로드 실패 / [] → bus_routes=0 = 매칭 성공·반경 내 0건 /
 *      [...] = 매칭 성공·N건.
 *    `bus_routes IS NOT NULL` 은 곧 "버스정류장 매칭이 실제로 성공했다"는 뜻이라 이 기준 하나로
 *    두 결함을 동시에 푼다:
 *      1) 지방 단지(지하철 없음, subway_name 영구 null)가 매일 재수집 대상으로 남는 "헛돌이"
 *         — 버스는 지하철 유무와 무관하게 잡히므로 done 판정됨.
 *      2) 지하철은 성공했는데 버스(정류장 매칭)만 실패한 단지가 subway_name 기준으로는 이미 done
 *         처리돼 다시는 재시도되지 않는 "동결" — bus_routes null 이면 미완료로 남아 다음
 *         회차가 자동 재시도한다.
 *    subway_name 기준을 "추가"(AND)하지 말 것 — 지방 단지 헛돌이가 되살아난다. 반드시 교체.
 *
 * ⚠️ `.limit(N)` 금지 — PostgREST max_rows=1000 이라 N 을 아무리 크게 줘도 **최대 1000행**만
 *    돌아온다. 그러면 1000건만 "수집완료"로 인식해 나머지를 매일 재수집한다(세션 490 실측:
 *    진짜 미수집 324건인데 매일 1170건 재수집 = 하루 46분 낭비 = $10 예산 대부분 소진).
 *    전량 조회는 selectAll 페이지네이션으로만. 같은 사고 선례 = 커밋 01d0dd4(세션 295).
 *
 * ⚠️ **완료 판정에 `updated_at >= FILTER_FIX_AT` 조건이 함께 걸린다**(세션 497). 그 이전에
 *    수집된 행의 `ic_dist`/`ktx_dist` 는 오염된 이름 기반 필터가 만든 값이라(IC 75.3% 오답)
 *    완료로 치지 않고 상한 없이 다시 받는다(완료 행의 30일 다시 받기는 `findStale` — 그집얼마 세션553).
 *    값을 지우는 방식(`SET bus_routes = NULL`)은 그동안 버스 점수가
 *    통째로 빠지므로 쓰지 않고, 커트라인만 올려 **기존 값을 유지한 채** 며칠에 걸쳐 자연히
 *    덮어쓰게 한다. `orderTargets` 가 신규 우선 정렬을 하므로 예산에 잘려도 다음 회차가 이어받는다.
 *    백필이 끝나면 이 상수는 남겨둬도 무해하다(모든 행이 커트라인 이후가 되어 조건이 항상 참).
 *
 * @param {any} sb
 * @returns {Promise<Set<string>>}
 */
export async function fetchCollectedApartmentIds(sb) {
  const rows = /** @type {{ apartment_id: string }[]} */ (
    await selectAll(
      (s) =>
        s
          .from("transport")
          .select("apartment_id")
          .not("bus_routes", "is", null)
          .gte("updated_at", FILTER_FIX_AT),
      sb,
      "apartment_id", // transport 는 apartment_id 가 PK
    )
  );
  return new Set(rows.map((r) => r.apartment_id).filter(Boolean));
}

/**
 * 미수집 대상을 신규(transport 행 없음) 우선으로 정렬한다 (순수 함수, 테스트용 export).
 *
 * 벽시계 예산(budgetExceeded)으로 대상이 도중에 잘려도 신규 단지가 재시도 대상(행은
 * 있으나 bus_routes null)보다 뒤로 밀리지 않게 한다 (세션 496).
 *
 * @template {{ id: string }} T
 * @param {T[]} withCoords 좌표 있는 전체 apartments
 * @param {Set<string>} doneSet fetchCollectedApartmentIds 결과 (bus_routes IS NOT NULL)
 * @param {{ has(id: string): boolean }} existingSet fetchTransportRows 결과 (transport 행 존재)
 * @returns {{ targets: T[], newCount: number, retryCount: number }}
 */
export function orderTargets(withCoords, doneSet, existingSet) {
  const pending = withCoords.filter((a) => !doneSet.has(a.id));
  const newTargets = pending.filter((a) => !existingSet.has(a.id));
  const retryTargets = pending.filter((a) => existingSet.has(a.id));
  return { targets: [...newTargets, ...retryTargets], newCount: newTargets.length, retryCount: retryTargets.length };
}

/**
 * 다시 받을 때가 된 단지 — 완료 행 중 저장한 지 REFRESH_DAYS 일 넘은 것, `updated_at` 오래된 순(같으면 id 순). 상한은 main 이 자른다.
 * 다시 받으면 시계가 지금으로 바뀌어 맨 뒤로 가므로, 이번에 못 한 단지는 다음 회차 맨 앞에 온다.
 *
 * @template {{ id: string }} T
 * @param {T[]} withCoords 좌표 있는 전체 apartments
 * @param {Set<string>} doneSet fetchCollectedApartmentIds 결과
 * @param {Map<string, OldTransportRow>} oldRows fetchTransportRows 결과
 * @param {number} nowMs
 * @returns {T[]}
 */
export function findStale(withCoords, doneSet, oldRows, nowMs) {
  const cutoff = nowMs - REFRESH_DAYS * 86400000;
  const savedAt = (/** @type {T} */ a) => Date.parse(oldRows.get(a.id)?.updated_at ?? "");
  return withCoords
    .filter((a) => doneSet.has(a.id) && savedAt(a) < cutoff)
    .sort((a, b) => savedAt(a) - savedAt(b) || (a.id < b.id ? -1 : 1));
}

/**
 * 다시 받았더니 있던 것이 「없음」(지하철 9999 · IC/KTX 99 · 버스 0)이 된 종류.
 * @param {OldTransportRow} old
 * @param {{ subway_dist: number, ic_dist: number, ktx_dist: number, bus_routes: number | null }} row
 * @returns {string[]}
 */
export function findGone(old, row) {
  const gone = [];
  if (old.subway_dist !== DEFAULT_SUBWAY_DIST && row.subway_dist === DEFAULT_SUBWAY_DIST) gone.push("지하철");
  if (old.ic_dist !== DEFAULT_IC_DIST && row.ic_dist === DEFAULT_IC_DIST) gone.push("IC");
  if (old.ktx_dist !== DEFAULT_KTX_DIST && row.ktx_dist === DEFAULT_KTX_DIST) gone.push("KTX");
  if (old.bus_routes > 0 && row.bus_routes === 0) gone.push("버스");
  return gone;
}

/**
 * 다시 받은 단지의 옛 값과 새 값을 견줘 바뀐 수를 더한다(로그용). gone = 있던 것이 「없음」이 된 수(findGone).
 * @param {{ subway: number, ic: number, ktx: number, gone: number }} changed
 * @param {OldTransportRow} old
 * @param {{ subway_dist: number, ic_dist: number, ktx_dist: number, bus_routes: number | null }} row
 */
export function countChanges(changed, old, row) {
  if (old.subway_dist !== row.subway_dist) changed.subway++;
  if (old.ic_dist !== row.ic_dist) changed.ic++;
  if (old.ktx_dist !== row.ktx_dist) changed.ktx++;
  changed.gone += findGone(old, row).length;
}

/**
 * transport 테이블에 이미 있는(성공 여부 무관) 행 — apartment_id → 저장 시각·옛 값(다시 받기 순서와 바뀐 수 세기용).
 *
 * 신규 단지(행 자체가 없는 단지)와 재시도 대상(행은 있으나 bus_routes 가 null)을 구분해
 * 신규를 항상 먼저 처리하기 위한 보조 조회 — 벽시계 예산 초과로 대상이 잘려도 신규 단지가
 * 뒤로 밀리지 않게 한다 (세션 496).
 *
 * @param {any} sb
 * @returns {Promise<Map<string, OldTransportRow>>}
 */
export async function fetchTransportRows(sb) {
  const rows = /** @type {OldTransportRow[]} */ (
    await selectAll((s) => s.from("transport").select("apartment_id, updated_at, subway_dist, ic_dist, ktx_dist, bus_routes"), sb, "apartment_id")
  );
  return new Map(rows.map((r) => [r.apartment_id, r]));
}

/** 카카오 연결 실패 단지가 이만큼 연속(+ 60초 이상 — _shared KAKAO_CONN_MIN_MS)이면 회차를 멈춘다(그집얼마 세션552 · schools-neis 와 같은 값). */
const KAKAO_CONN_FAIL_LIMIT = 5;

// export = 시험이 가짜 Supabase·카카오로 저장·집계를 재기 위해서(그집얼마 세션552). CLI 진입은 아래 isCLI.
export async function main() {
  if (!KAKAO_KEY) { logError(PHASE, "KAKAO_KEY 환경변수 필요"); process.exit(1); }

  const dryRun = process.argv.includes("--dry-run");
  const forceAll = process.argv.includes("--force");
  if (dryRun) log(PHASE, "=== DRY-RUN 모드 ===");

  const sb = getSupabase();
  // 세션534: 무정렬 OFFSET → 고유키(id) 커서 (unordered-pagination-loses-rows.md §1).
  const apts = await selectAll((s) => s.from("apartments").select("id, name, lat, lng"), sb, "id");

  const withCoords = apts.filter(a => a.lat && a.lng);

  let targets = withCoords;
  let doneCount = 0;
  /** @type {Map<string, OldTransportRow>} */
  let oldRows = new Map();
  /** @type {typeof withCoords} */
  let stale = [];
  if (!forceAll) {
    const doneSet = await fetchCollectedApartmentIds(sb);
    doneCount = doneSet.size;
    // 신규 단지(transport 행 자체가 없음) 우선 처리 — 벽시계 예산으로 대상이 잘려도
    // 신규가 재시도 대상(행은 있으나 bus_routes null) 뒤로 밀리지 않게 한다 (세션 496).
    oldRows = await fetchTransportRows(sb);
    const ordered = orderTargets(withCoords, doneSet, oldRows);
    targets = ordered.targets;
    stale = findStale(withCoords, doneSet, oldRows, Date.now());
    log(PHASE, `전체 ${withCoords.length}건 중 수집완료 ${doneCount}건 → 미수집 ${targets.length}건 (신규 ${ordered.newCount}·재시도 ${ordered.retryCount})`);
  }

  // 버스정류장 파일(두 판): 수집기 실행당 1회만 받아 그리드 구축 (세션497).
  // 대상이 0건이어도(전량 수집완료) 매일 재다운로드는 낭비이므로 대상 있을 때만 로드.
  const anyTarget = targets.length + stale.length > 0;
  const { grid: busGrid, note: busNote } = anyTarget ? await loadBusStopGrid() : { grid: null, note: null };
  // --force 는 값이 있는 단지까지 전부 다시 쓴다 — 버스 파일 없이 하면 bus_routes 를 전부 null 로 지우니 쓰기 전에 끝낸다.
  if (forceAll && anyTarget && !busGrid) {
    const errorMessage = `버스 정류장 파일을 못 받아 --force 를 시작하지 않음(${busNote})`;
    logError(PHASE, errorMessage);
    await recordCollectorRun("transport-tago", { ok: 0, fail: 0, skip: 0, status: "failure", errorMessage });
    process.exit(1);
    return;
  }
  if (anyTarget && !busGrid) {
    logError(PHASE, "버스정류장 파일 로드 실패 — 이번 회차는 신규·재시도만 버스 없이(지하철/IC/KTX만) 진행, 다음 회차가 재시도");
  }
  // 버스 파일이 없으면 다시 받기는 쉰다 — 하면 멀쩡한 bus_routes 를 null 로 지운다(그집얼마 세션553).
  const refresh = busGrid ? stale.slice(0, REFRESH_LIMIT) : [];
  const refreshIds = new Set(refresh.map((a) => a.id));
  targets = [...targets, ...refresh]; // 신규·재시도가 늘 앞
  if (!forceAll) log(PHASE, `다시 받기 ${refresh.length} · 다음 회차로 넘김 ${stale.length - refresh.length}`);
  log(PHASE, `대상: ${targets.length}건`);
  const changed = { subway: 0, ic: 0, ktx: 0, gone: 0 };

  const rpt = createReporter(PHASE);
  // 이미 수집돼 이번에 안 건드리는 건을 skip 으로 기록 — 대상 0건이 되어도 monitor ②/⑤-a 의
  // "success 인데 ok=0 && skip=0" 빈성공 오탐이 안 나게 한다 (notify-subscribers 선례 답습).
  if (doneCount > refresh.length) rpt.skip(doneCount - refresh.length);

  // 벽시계 예산 (세션 496): 완료 판정을 bus_routes 기준으로 바꾸면 TAGO 전면 장애 시
  // 매 회차 전량이 대상이 될 수 있다. 정기 실행(집 PC 러너 kosis-local-runner.mjs 화·금, 그집얼마 세션570)은
  // 러너 한도 2시간 안에서 뒤의 infra-kakao 에 시간을 남기려고 --budget-min=30 을, 손 실행 창구
  // collect-transport.yml(60분)은 50 을 넘긴다 — 예산 안에서 스스로 멈춘다. 이 수집기는 단지마다 즉시 upsert 하므로 budgetExceeded 로
  // 끊어도 그때까지 처리분은 이미 저장돼 있다(collect-trades/collect-maintenance 선례 답습).
  const DEFAULT_BUDGET_MIN = 180; // 인자 없이 손으로 돌릴 때만 쓰인다 — 옛 GitHub incremental(240분 job)에 맞춘 값
  const startedAt = Date.now();
  const budgetArg = process.argv.find(a => a.startsWith("--budget-min="));
  const budgetMin = budgetArg ? parseInt(budgetArg.replace("--budget-min=", ""), 10) : DEFAULT_BUDGET_MIN;
  let budgetHit = false;
  let refreshStopped = false;
  let subwayFailCount = 0, busFailCount = 0, icFailCount = 0, ktxFailCount = 0;
  let attemptedCount = 0;
  const breaker = createConnectionBreaker(KAKAO_CONN_FAIL_LIMIT);
  /** @type {string[]} */
  const failedNames = [];
  let lastError = "";
  /** 단지 하나 실패(카카오·DB 저장 둘 다) — 로그 + 세기 + 회차 사유 재료. @param {{ id: string, name: string | null }} apt @param {string} msg */
  const failApt = (apt, msg) => {
    logError(PHASE, `${apt.name}: ${msg}`);
    rpt.fail();
    failedNames.push(apt.name || apt.id);
    lastError = msg;
  };
  /** 단지 하나 성공 — 다시 받은 단지면 바뀐 수도 센다. @param {string} id @param {ReturnType<typeof buildTransportRow>} row */
  const okApt = (id, row) => {
    rpt.success();
    const old = refreshIds.has(id) ? oldRows.get(id) : undefined;
    if (old) countChanges(changed, old, row);
  };
  /** 단지 하나 저장(dry-run 은 찍기만). @param {{ id: string, name: string | null }} apt @param {ReturnType<typeof buildTransportRow>} row */
  const save = async (apt, row) => {
    if (dryRun) {
      const busLabel = row.bus_routes === null
        ? "버스수집실패"
        : `버스${row.bus_routes}(${(row.bus_stop_names || "").split(",").slice(0, 3).join("·")})`;
      log(PHASE, `  [DRY] ${apt.name}: 지하철${row.subway_dist}m(${row.subway_name || "없음"},${row.subway_lines || "?"}) ${busLabel} IC${row.ic_dist}km KTX${row.ktx_dist}km`);
      okApt(apt.id, row);
      return;
    }
    const { error: uErr } = await sb.from("infra").upsert([{ apartment_id: apt.id }], { onConflict: "apartment_id", ignoreDuplicates: true });
    const { error: tErr } = await sb.from("transport").upsert([row], { onConflict: "apartment_id" });
    if (tErr) failApt(apt, tErr.message);
    else okApt(apt.id, row);
  };
  /** @type {{ apt: typeof withCoords[number], row: ReturnType<typeof buildTransportRow> }[]} 있던 것이 「없음」이 된 단지 — 회차 끝에 판단(GONE_SAVE_LIMIT) */
  const held = [];

  for (let i = 0; i < targets.length; i++) {
    if (rpt.interrupted()) break;  // 세션 327: graceful shutdown (SIGTERM 받으면 다음 단지 처리 전 중단)
    if (budgetExceeded(startedAt, budgetMin)) { budgetHit = true; break; }  // 세션 496
    if (breaker.tripped()) break;
    const apt = targets[i];
    if (refreshIds.has(apt.id) && budgetExceeded(startedAt, REFRESH_STOP_MIN)) { refreshStopped = true; break; } // 다시 받기는 맨 뒤라 멈춰도 신규·재시도는 다 끝난 뒤다
    attemptedCount++;
    try {
      // busStops 초기값 null = "버스정류장 파일 매칭 미수행/실패" 로 취급
      /** @type {KakaoDoc[]} */
      let subways = [];
      /** @type {TagoBusStop[] | null} */
      let busStops = null;
      /** @type {KakaoDoc[]} */
      let validICs = [];
      /** @type {KakaoDoc[]} */
      let validKTX = [];
      // 카카오를 못 받았으면 여기 남는다 — 빈 배열은 「진짜 0건」(9999·99)이라 못 받은 것과 섞으면 안 된다(그집얼마 세션552:
      // 2026-12-11 카카오 연결이 안 된 회차가 5곳을 「지하철 없음」으로 저장하고 성공으로 끝났다).
      /** @type {unknown} */
      let kakaoErr = null;

      // 지하철역 (Kakao SW8 카테고리)
      try {
        subways = await searchKakaoCategory(apt.lat, apt.lng, "SW8", RADIUS.SUBWAY);
      } catch (e) { subwayFailCount++; kakaoErr = e; }
      await sleep(100);

      // 버스 정류장 (파일 매칭 — 네트워크 호출 없음, 인메모리 그리드 조회만).
      // busGrid 가 null 이면(이번 회차 파일 로드 실패) 전량 "실패"로 취급 — 세션98 이래의
      // null(실패)/[](성공·0건) 계약을 그대로 유지한다.
      if (busGrid) {
        busStops = matchNearbyBusStops(busGrid, apt.lat, apt.lng);
      } else {
        busStops = null;
        busFailCount++;
      }

      // 고속도로 IC (Kakao 키워드) — 앞에서 연결이 안 됐으면 나머지 카카오 호출은 건너뛴다(한 번에 약 36초 헛기다림)
      if (!isConnectionFailure(kakaoErr)) {
        try {
          validICs = await searchKakaoUntilMatch(apt.lat, apt.lng, "IC 나들목", RADIUS.IC, isValidIC);
        } catch (e) { icFailCount++; kakaoErr = e; }
        await sleep(100);
      }

      // KTX역 (Kakao 키워드)
      if (!isConnectionFailure(kakaoErr)) {
        try {
          validKTX = await searchKakaoUntilMatch(apt.lat, apt.lng, "KTX역", RADIUS.KTX, isValidStation);
        } catch (e) { ktxFailCount++; kakaoErr = e; }
        await sleep(100);
      }

      // 하나라도 못 받았으면 저장하지 않는다 — 옛 값·옛 시계가 그대로라 다음 회차가 다시 고른다(fetchCollectedApartmentIds).
      // 차단기는 카카오 실패만 센다 — 아래 DB 저장 실패는 상관없다.
      if (kakaoErr) { breaker.failure(kakaoErr); throw kakaoErr; }
      breaker.success();

      const row = buildTransportRow({ apartmentId: apt.id, subways, busStops, validICs, validKTX });
      const old = refreshIds.has(apt.id) ? oldRows.get(apt.id) : undefined;
      const gone = old ? findGone(old, row) : [];
      if (gone.length > 0) {
        log(PHASE, `${apt.name}: 있던 것이 없음으로 — ${gone.join("·")} (회차 끝에 저장 판단)`);
        held.push({ apt, row });
      } else {
        await save(apt, row);
      }
    } catch (err) {
      failApt(apt, err instanceof Error ? err.message : String(err));
    }

    if ((i + 1) % 30 === 0) log(PHASE, `진행: ${i + 1}/${targets.length}`);
  }

  // 모아 둔 단지 — 도중에 멈춘 회차도 같은 잣대. 어느 쪽이든 안 저장하면 옛 값·옛 시계가 남아 다음 회차가 다시 본다.
  let goneNote = null;
  if (held.length > GONE_SAVE_LIMIT) {
    rpt.fail(held.length);
    goneNote = `${TRANSPORT_GONE_BLOCKED} 있던 역·정류장이 없음으로 바뀐 단지 ${held.length}곳 — 저장 안 함(카카오·버스 자료 모양이 바뀐 듯)`;
    logError(PHASE, goneNote);
  } else {
    for (const { apt, row } of held) {
      try { await save(apt, row); } catch (err) { failApt(apt, err instanceof Error ? err.message : String(err)); }
    }
  }

  if (refreshStopped) {
    log(PHASE, `시작 ${REFRESH_STOP_MIN}분이 지나 다시 받기를 멈춤 — 남은 ${targets.length - attemptedCount}곳은 다음 회차`);
  }
  if (budgetHit) {
    log(PHASE, `[budget] ${budgetMin}분 예산 초과 — 여기까지 수집분을 저장하고 종료. 남은 대상(신규 우선)은 다음 회차가 이어받음`);
  }
  if (refresh.length > 0) {
    log(PHASE, `다시 받아 값이 바뀐 곳: 지하철 ${changed.subway} · IC ${changed.ic} · KTX ${changed.ktx} · 있던 것이 없음으로 ${changed.gone}`);
  }

  // 호출 실패 요약 (세션 496) — 종류별로 몇 번 못 받았나. 카카오 실패는 위에서 그 단지를 실패로 세고 저장하지 않는다
  // (그집얼마 세션552). 버스 파일 실패는 bus_routes null 로 저장돼 다음 회차가 다시 하므로 여기 로그·경고로만 남긴다.
  log(PHASE, `호출 실패 요약: 지하철 ${subwayFailCount} · 버스 ${busFailCount} · IC ${icFailCount} · KTX ${ktxFailCount} (총 ${attemptedCount}건 시도)`);
  const highFailures = findHighFailureRates(
    { subway: subwayFailCount, bus: busFailCount, ic: icFailCount, ktx: ktxFailCount },
    attemptedCount,
  );
  for (const { label, count, rate } of highFailures) {
    logError(PHASE, `⚠️ ${label} 실패율 ${(rate * 100).toFixed(1)}% (${count}/${attemptedCount}) — 외부 API 장애 의심 (임계 50% 초과)`);
  }

  const stopped = breaker.tripped(targets.length - attemptedCount);
  if (stopped) logError(PHASE, stopped);
  // 멈추지 않고 몇 곳만 실패한 회차 — 알림(감시 ⑬)에 「어느 단지가 왜」가 보이게 남긴다(그집얼마 세션553). ⑬ 은 앞 80자만 보여 줘 오류가 앞이다.
  const more = failedNames.length - 3;
  const failNote = failedNames.length > 0
    ? `${lastError.replace(/\s*\n\s*/g, " ").slice(0, 40)} — 실패 단지 ${failedNames.slice(0, 3).join(" · ")}${more > 0 ? ` 외 ${more}곳` : ""}`
    : null;
  // 성공으로 끝나도 남긴다 — 버스 파일이 계속 안 오면 다시 받기가 조용히 멈춰 있게 된다. 성공 행의 `WARN_STEPS:` 는
  // 아침 브리핑 경고 줄(monitor-briefing extractWarnRuns)이 읽는다. 쉼표는 단계 구분자, <·>·& 는 텔레그램 HTML 이라 뺀다.
  const busWarn = busGrid ? busNote : stale.length > 0 ? `버스 정류장 파일을 못 받아 다시 받기 ${stale.length}곳을 쉼(${busNote})` : null;
  const summary = rpt.summary();
  const warnNote = busWarn && `${summary.status === "success" ? "WARN_STEPS: " : ""}${busWarn.replace(/[,<>&\s]+/g, " ").slice(0, 160)}`;
  const result = { ...summary, errorMessage: joinRunMessage(stopped, goneNote) ?? failNote ?? warnNote };

  await recordCollectorRun("transport-tago", result);
  if (result.fail > 0) process.exit(1);
}

const isCLI = !!process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() ?? "");
if (isCLI) main().catch(err => { logError(PHASE, err instanceof Error ? err.message : String(err)); process.exit(1); });
