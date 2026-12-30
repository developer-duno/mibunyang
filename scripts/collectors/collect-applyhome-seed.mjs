// @ts-check
/**
 * 청약홈 신규 단지(ah-*) seeding 수집기 (세션 466)
 *
 * 문제: collect-applyhome.mjs 는 기존 로스터만 UPDATE (`if (!aptSet.has(aptId)) continue`)
 *   → ah-* 로스터 2026-03-14 동결(1481행), 신규 무순위 공고 113건 미유입 (세션 465 실측).
 * 처방: getRemndrLttotPblancDetail(무순위/잔여세대 공고) 전수 → 로스터 부재 + 공고일 필터
 *   → 좌표 정밀 중복 판정(사장님 결정: 이름 유사도 + 좌표 거리) → apartments INSERT.
 *
 * 중복 정밀 판정 (세션 466 사장님 결정 — "위치까지 비교"):
 *   normName 유사도 >= 0.85 AND region 일치(collect-applyhome-detail 게이트 답습) 인 기존
 *   단지가 있으면 → 좌표 거리 <= 500m 같은 아파트(skip) / > 500m 동명 이단지(등록) /
 *   후보 지오코딩 실패 시 판정불가(이번 run 보류 — 로스터 미등재라 다음 회차 자동 재시도).
 *   단, 좌표가 없어도 **이름 유사도 >= 0.95 + 블록·차수 비충돌 + 기존 단지에 좌표 있음** 이면
 *   중복으로 본다(skip, `by: "name"` — 세션543 B-4). 하나라도 아니면 보류.
 *   블록·차수는 **숫자 차이(phaseConsistent) + 글자 차이(blockConflict) 둘 다** 본다 — 숫자만
 *   보면 `(AB23BL)` ↔ `(AA23BL)` 처럼 글자만 다른 별개 단지를 못 가른다(세션543 H1 리뷰 실증).
 *
 * raw probe 박제 (2026-07-03, perPage=5 + 전수 1608행):
 *   존재 필드: HOUSE_MANAGE_NO, HOUSE_NM, HSSPLY_ADRES, TOT_SUPLY_HSHLDCO, RCRIT_PBLANC_DE(ISO
 *     "YYYY-MM-DD", null 0건), SUBSCRPT_AREA_CODE(_NM), BSNS_MBY_NM, MVN_PREARNGE_YM, PBLANC_URL,
 *     HOUSE_SECD_NM("무순위" 1374 / "불법행위 재공급" 234 — 둘 다 잔여물량이라 필터 없음)
 *   부재 필드(옛 collect-data.mjs mapItem 대비): REMNDR_HSHLDCO, CNSTRCT_ENTRPS_NM,
 *     HEAT_MTHD_NM, PRESNTN_DTLS_URL → unsold 는 회차 공급분(TOT_SUPLY)으로 대체(아래 주석),
 *     builder 는 BSNS_MBY_NM, announcement_url 은 PBLANC_URL, heating 은 미설정.
 *
 * units/unsold 의미: 무순위 공고의 TOT_SUPLY_HSHLDCO = 이번 회차 잔여 공급분(단지 전체 세대수 아님).
 *   unsold = 회차분, **units = null · unsold_rate = null**(세션656 사장님 결정 "전부 빈칸").
 *   옛 방식(units=unsold=회차분·rate 100 → molit-units 가 고친다는 기대)은 분양 중 단지가 국토부 목록에
 *   없어 안 고쳐졌다(10/22 실측: 최근 30일 새 행 5개 중 4개가 units 1~5). 처음 분양 공고 총공급으로 채우는
 *   안은 검사관 실측(묶음 721 중 공고가 작음 294 · 재개발 120 중 118 — 조합원 몫 빠짐)으로 버렸다 —
 *   빈칸이면 카드는 "정보 없음", 같은 묶음 네이버 행이 있으면 VIEW 가 그 세대수를 쓴다.
 *
 * 사용법:
 *   node scripts/collectors/collect-applyhome-seed.mjs                       (INSERT)
 *   node scripts/collectors/collect-applyhome-seed.mjs --dry-run             (판정 로그만)
 *   node scripts/collectors/collect-applyhome-seed.mjs --since=2026-03-14    (공고일 기준 변경)
 *
 * 필요 환경변수: MOLIT_KEY, KAKAO_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY
 */
import {
  loadEnv, getSupabase, log, logError, sleep, createReporter,
  selectAll, upsertBatch, stringSimilarity, haversineMeters,
  recordApiQuota, recordCollectorRun,
  REGION_MAP, VALID_REGIONS, GU_LAWD_MAP, normalizeGu, resolveBuilderForWrite, resolveRegionName, fetchWithRetry, takeOdcloudPage,
} from "./_shared.mjs";
import { normName } from "./collect-applyhome-detail.mjs";
import {
  geocodeApartmentByName, fetchKakaoKeywordDocs, KAKAO_KEYWORD_URL, isPreciseGeocode, phaseConsistent, blockConflict,
} from "./_kakao-poi.mjs";

loadEnv();

const PHASE = "applyhome-seed";
const API_KEY = process.env.MOLIT_KEY;
const KAKAO_KEY = process.env.KAKAO_KEY;
const BASE = "https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1";
let apiCalls = 0;

// 매칭 안전 게이트 (collect-applyhome-detail.mjs MATCH_SIM_MIN 답습)
const MATCH_SIM_MIN = 0.85;
// 같은 아파트 판정 좌표 거리(m) — 대단지 부지 + 공급주소 지오코드 오차 흡수
const DEDUP_DIST_M = 500;
// 좌표 없이 이름만으로 중복이라 부를 최소 유사도 (세션543 사장님 결정 B-4).
// `MATCH_SIM_MIN`(0.85, 후보 선정)보다 한 단계 높지만 **"사실상 같은 이름"은 아니다**:
// `stringSimilarity = 2·LCS/(la+lb)` 라 정규화 20자짜리 두 이름은 **한 글자만 달라도 정확히 0.95**
// (2·19/40). 즉 이 문턱이 실제로 걸러내는 건 "20자 미만에서 2글자 이상 차이" 뿐이고, 20자 이상
// 긴 이름의 1글자 차이는 그냥 통과한다 — 그래서 블록·차수 가드(phaseConsistent + blockConflict)가
// **같이** 있어야 한다. 실측 보류 10건 중 6건이 여기를 넘고 4건이 걸린다.
const NAME_ONLY_SKIP_SIM = 0.95;
// 공고일 기준 기본값 (세션 466 사장님 결정: 3/14 이후 신규만)
const DEFAULT_SINCE = "2026-03-14";
// RCRIT_PBLANC_DE 파싱 실패 비율 가드 (applyhome-detail noDateRatio 답습 — API 형식 변경 감지)
const NO_DATE_ABORT_RATIO = 0.5;
// 카카오 주소·이름검색이 재시도 뒤에도 안 되는 후보가 연속 이만큼이면 카카오 쪽 장애로 보고 회차를 멈춘다(그집얼마 세션570)
const KAKAO_FAIL_STOP = 3;
// 보류가 전체 후보의 이 비율을 넘으면 회차 failure — 띄엄띄엄 실패는 연속에 안 걸려 193곳 중 129곳이 보류돼도 초록이었다
const KAKAO_HELD_FAIL_RATIO = 0.1;

/**
 * @typedef {{ HOUSE_MANAGE_NO?: string | number; HOUSE_NM?: string; HSSPLY_ADRES?: string | null;
 *   TOT_SUPLY_HSHLDCO?: string | number | null; RCRIT_PBLANC_DE?: string | null;
 *   SUBSCRPT_AREA_CODE?: string | null; SUBSCRPT_AREA_CODE_NM?: string | null;
 *   BSNS_MBY_NM?: string | null; MVN_PREARNGE_YM?: string | null; PBLANC_URL?: string | null;
 *   HOUSE_SECD_NM?: string | null; [k: string]: unknown }} RemndrRow
 * @typedef {{ id: string; name: string; region: string; gu: string | null; dong: string | null;
 *   address: string | null; lat: number | null; lng: number | null; units: number | null; unsold: number | null;
 *   unsold_rate: number | null; unsold_source: string | null; unsold_as_of: string | null;
 *   builder: string | null; completion: string | null;
 *   announcement_url: string | null; unit_source: string; _recruitDate: string }} Candidate
 * @typedef {{ id: string; name: string; region: string | null; lat: number | null; lng: number | null }} ExistingApt
 */

// ── SUBSCRPT_AREA_CODE → region 약칭 (collect-data.mjs AREA_CODE_REGION 이식) ──
/** @type {Record<string, string>} */
export const AREA_CODE_REGION = {
  "100": "서울", "200": "부산", "210": "대구", "300": "대전",
  "400": "인천", "410": "경기", "500": "광주", "600": "울산",
  "680": "울산", "690": "세종",
  "700": "강원", "800": "충북", "810": "충남",
  "820": "전북", "830": "전남", "840": "경북", "850": "경남", "900": "제주",
};

/** @param {string | null | undefined} s */
function isValidGu(s) {
  return !!s && /[가-힣]/.test(s) && /(구|군|시|생활권)$/.test(s);
}

/**
 * 첫 토큰이 시도인가 — `resolveRegionName`(통합 시도는 둘째 토큰으로 가름) 또는 `REGION_MAP` 직접 일치.
 * @param {string | undefined} tok0
 * @param {string | undefined} tok1
 */
function isSidoToken(tok0, tok1) {
  if (!tok0) return false;
  return resolveRegionName(tok0, tok1) != null || Object.prototype.hasOwnProperty.call(REGION_MAP, tok0);
}

// ── 공급주소 → region/gu/dong (collect-data.mjs parseAddress 이식) ──
/**
 * @param {string | null | undefined} addr
 * @returns {{ region: string | null; gu: string | null; dong: string | null }}
 */
export function parseAddress(addr) {
  if (!addr) return { region: null, gu: null, dong: null };
  const parts = addr.trim().split(/\s+/);
  // 세션585 A1: 청약홈 공급주소가 사업지구 이름으로 시작하고 **진짜 주소를 괄호 안에** 두는 꼴이 있다
  // ("광주연구개발특구 첨단3지구 A6블록(전남광주통합특별시 북구 월출동)"). 첫 토큰이 시도가 아니면
  // 시도로 시작하는 첫 괄호 구간으로 다시 판정한다. 괄호 안 문자열엔 괄호가 없어 재귀는 한 번뿐이다.
  if (!isSidoToken(parts[0], parts[1])) {
    for (const m of addr.matchAll(/\(([^()]*)\)/g)) {
      const inner = m[1].trim().split(/\s+/);
      if (isSidoToken(inner[0], inner[1])) return parseAddress(m[1]);
    }
  }
  const regionFull = parts[0] || "";
  // 세션545: 통합 시도("전남광주통합특별시")는 시도명만으로 못 가르므로 분할 헬퍼를 먼저 —
  // 시군구(parts[1])로 광주/전남을 나눈다. 나머지 경로는 무변경.
  const region = resolveRegionName(regionFull, parts[1])
    ?? REGION_MAP[regionFull]
    ?? regionFull.replace(/특별시|광역시|특별자치시|특별자치도|도$/, "");
  const gu = parts[1] || null;
  const dong = parts[2] || null;
  // 세션585 A2: "첨단3지구"·"N공구" 는 `isValidGu`(…구)를 통과하지만 시군구가 아니다 → gu·dong 을 비운다.
  // 단 진짜 시군구 표(GU_LAWD_MAP[region])에 있는 이름은 살린다(naver-presale parsePresaleAddress 세션578 처방과 같은 잣대).
  const okGu = isValidGu(gu) && (!/(지|공)구$/.test(/** @type {string} */ (gu)) || isTableGu(region, gu));
  return { region, gu: okGu ? gu : null, dong: okGu ? dong : null };
}

/**
 * region 의 시군구 표(GU_LAWD_MAP)에 그 이름(정규화 뒤)이 키로 있나 — 이름 하드코딩 없이 표로만 판정.
 * @param {string | null | undefined} region
 * @param {string | null | undefined} gu
 */
function isTableGu(region, gu) {
  if (!region || !gu || !Object.prototype.hasOwnProperty.call(GU_LAWD_MAP, region)) return false;
  const table = /** @type {Record<string, string>} */ (/** @type {any} */ (GU_LAWD_MAP)[region]);
  return Object.prototype.hasOwnProperty.call(table, normalizeGu(region, gu) ?? "");
}

// ── API row → apartments INSERT 행 (collect-data.mjs mapItem 이식 + raw probe 필드 정정) ──
/**
 * region 도출 실패(NOT NULL 위반 예정) 시 null 반환 — 호출부가 skip 카운트.
 * @param {RemndrRow} item
 * @returns {Candidate | null}
 */
export function mapRow(item) {
  const no = String(item.HOUSE_MANAGE_NO ?? "").trim();
  const name = (item.HOUSE_NM || "").trim();
  if (!no || !name) return null;
  const addr = item.HSSPLY_ADRES || "";
  let { region, gu, dong } = parseAddress(addr);
  if (!region || !VALID_REGIONS.includes(region)) {
    const areaName = item.SUBSCRPT_AREA_CODE_NM;
    const areaCode = String(item.SUBSCRPT_AREA_CODE ?? "");
    region = (areaName ? REGION_MAP[areaName] : null) || AREA_CODE_REGION[areaCode] || null;
    if (!region) return null;
  }
  const supply = parseInt(String(item.TOT_SUPLY_HSHLDCO ?? 0), 10) || 0;
  // 무순위 공고 = 잔여물량 판매 → 회차 공급분 전체가 잔여. 단지 세대수는 모른다 → units·rate 빈칸
  // (파일 상단 units/unsold 주석 참조)
  const unsold = supply > 0 ? supply : null;
  return {
    id: `ah-${no}`,
    name,
    region,
    gu: normalizeGu(region, gu) ?? null,
    dong: dong ?? null,
    address: addr || null,
    lat: null,
    lng: null,
    units: null,
    unsold,
    unsold_rate: null,
    // 세션568 — 값을 내가(청약홈 seed) 썼음을 표시한다. 회차 공급분(잔여물량)이라 KOSIS 구
    // 단위 추정보다 정확한 단지별 값이므로 collect-unsold-kosis.mjs 가 존중한다(shouldSkipKosisFill).
    unsold_source: unsold != null ? "applyhome" : null,
    // 세션569 C6 — 그 값을 만든 공고의 공고일. collect-unsold-kosis.mjs 가 공고일 + 6개월이
    // 지나면 KOSIS 추정으로 덮는다(스냅숏을 영구 존중하지 않는다). 형식이 어긋나면 null —
    // 그러면 KOSIS 는 존중을 유지하되 APPLYHOME_NO_DATE 경고로 센다(감시 ⑫-b).
    unsold_as_of: unsold != null && /^\d{4}-\d{2}-\d{2}$/.test(String(item.RCRIT_PBLANC_DE ?? ""))
      ? String(item.RCRIT_PBLANC_DE)
      : null,
    builder: resolveBuilderForWrite(item.BSNS_MBY_NM || null),
    completion: item.MVN_PREARNGE_YM || null,
    announcement_url: item.PBLANC_URL || null,
    // 세대수 값이 없어도 "청약홈 seed 행" 표시로 남긴다(세션656 — 출처 칸 뜻은 그대로).
    unit_source: "applyhome",
    _recruitDate: item.RCRIT_PBLANC_DE || "",
  };
}

// ── 후보 필터: 로스터 부재 + 공고일 >= since ──
/**
 * @param {RemndrRow[]} rows
 * @param {Set<string>} rosterIds
 * @param {string} since  YYYY-MM-DD
 * @returns {{ candidates: RemndrRow[]; skippedExisting: number; skippedOld: number; skippedNoDate: number }}
 */
export function filterCandidates(rows, rosterIds, since) {
  const noDate = rows.filter((r) => !/^\d{4}-\d{2}-\d{2}$/.test(String(r.RCRIT_PBLANC_DE ?? ""))).length;
  if (rows.length > 0 && noDate / rows.length > NO_DATE_ABORT_RATIO) {
    throw new Error(`RCRIT_PBLANC_DE 파싱 실패 ${((noDate / rows.length) * 100).toFixed(1)}% — 청약홈 API 날짜 형식 변경 가능성, 중단`);
  }
  const seen = new Set();
  const candidates = [];
  let skippedExisting = 0, skippedOld = 0, skippedNoDate = 0;
  for (const r of rows) {
    const no = String(r.HOUSE_MANAGE_NO ?? "").trim();
    if (!no || seen.has(no)) continue;
    seen.add(no);
    if (rosterIds.has(`ah-${no}`)) { skippedExisting++; continue; }
    const de = String(r.RCRIT_PBLANC_DE ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(de)) { skippedNoDate++; continue; }
    if (de < since) { skippedOld++; continue; }
    candidates.push(r);
  }
  return { candidates, skippedExisting, skippedOld, skippedNoDate };
}

/** 카카오가 열쇠·권한·한도로 거절했다 — 다음 후보도 똑같이 거절되므로 그 자리에서 회차를 멈춘다. */
class KakaoRefusedError extends Error {}

/**
 * 카카오 받기 실패(`fetchWithRetry` 가 던진 오류)가 **거절**이면 `KakaoRefusedError` 를 던진다. 거절이 아니면 그냥 돌아온다.
 * 거절 = 401·403(열쇠·권한) · 400 + 본문 `code: -10`(한도 초과).
 * 돌려주는 값 true = 400 + `code: -2`(인자 값이 잘못됨 = 그 검색어만의 문제). 400 의 다른 코드는 그 검색어 탓이 아니다
 * (-1 내부 오류 · -7 점검 — developers.kakao.com/docs/ko/rest-api/error-code, 2026-12-23 확인).
 * @param {unknown} err
 * @param {string} url 400 의 본문을 다시 받아 볼 주소
 * @param {string} label 주소검색 | 이름검색
 * @returns {Promise<boolean>}
 */
async function throwIfRefused(err, url, label) {
  const msg = err instanceof Error ? err.message : "";
  if (msg === "HTTP 401" || msg === "HTTP 403") throw new KakaoRefusedError(`카카오 ${label} 거절 (${msg}) — 열쇠·권한 확인`);
  if (msg !== "HTTP 400") return false;
  // fetchWithRetry 는 4xx 의 본문을 버린다 — 한도 초과(-10)인지 보려고 한 번만 더 받는다.
  const again = await fetch(url, { headers: { Authorization: `KakaoAK ${KAKAO_KEY}` }, signal: AbortSignal.timeout(10000) });
  if (again.status !== 400) throw new Error(`HTTP ${again.status} (400 본문 확인 중)`); // 그 사이 답이 바뀌었다 — 못 찾음으로 단정하지 않는다
  const body = await again.text();
  if (/"code"\s*:\s*-10\b/.test(body)) throw new KakaoRefusedError(`카카오 ${label} 한도 초과 (code -10)`);
  return /"code"\s*:\s*-2\b/.test(body);
}

/**
 * 카카오 **이름검색** — `[]` 는 카카오가 200 으로 답한 0건뿐이다. 받기 실패는 전부 던진다(그집얼마 세션570).
 * 옛 `?? []` 는 이름검색만 막혀도 주소로 못 찾은 후보를 전부 좌표 없이 등록하고 success 로 끝냈다.
 * @param {string} q
 * @returns {Promise<any[]>}
 */
async function kakaoNameDocs(q) {
  /** @type {unknown} */
  let failure;
  const docs = await fetchKakaoKeywordDocs(q, KAKAO_KEY, { onFail: (err) => { failure = err; } });
  if (docs) return docs;
  await throwIfRefused(failure, `${KAKAO_KEYWORD_URL}?query=${encodeURIComponent(q)}&size=15`, "이름검색");
  throw failure;
}

// ── Kakao 지오코딩 (주소검색 전용 — 키워드는 게이트를 거쳐 별도로 한다) ──
/**
 * 카카오 **주소검색**(address.json) 한 건. 키워드 검색은 여기 없다 — `_kakao-poi.mjs` 가 게이트를 걸어 한다.
 *
 * ⚠️ 1위를 그냥 받지 않고 `isPreciseGeocode` 로 **정밀도**를 본다(세션541). 청약홈 공급주소는
 * 지번 없는 표기가 흔한데, 그런 질의에 카카오는 `address_type: REGION`(동/구 **중심점**)을 준다.
 * 그건 그 단지 좌표가 아니라 자리표시인데 저장되는 순간 `reverse-geocode.mjs` 가 지번·도로명까지
 * 갖춘 가짜 주소로 세탁한다(세션539~540: 314곳 발견 → 209곳 정정). 정밀하지 않으면 **정직한 null**.
 *
 * 받기는 공용 `fetchWithRetry`(3번 · 그집얼마 세션570). 2026-12-21 에는 두 시도(11:36·18:35 KST) 모두 **첫 후보의 첫 호출**이
 * 10초를 넘겨 회차가 멈췄다 — 그때 다시 했으면 됐을지는 모른다(그래서 워크플로가 씨앗 실패와 경쟁률을 떼어 놓는다).
 * `signal` 을 넘기지 않는 이유는 `_kakao-poi.mjs fetchKakaoKeywordDocs` 와 같다(재시도끼리 공유돼 죽는다).
 * **null = 「못 찾음」뿐이다.** 받지 못한 것을 null 로 접으면 비슷한 이름이 없는 후보가 좌표 없이 INSERT 되고,
 * 한번 로스터에 들면 중복 판정을 다시 받지 않는다.
 * - 거절(`throwIfRefused` — 401·403 · 한도 초과) → `KakaoRefusedError` (회차를 바로 멈춘다)
 * - 400 + `code: -2`(이 주소 글자를 카카오가 못 받음) → null — 이름검색으로 넘어간다
 * - 그 밖의 받기 실패(응답 없음·404·429·5xx·다른 400) · `documents` 배열이 없는 200 → 던진다 (main 이 그 후보만 보류, 연속이면 멈춤)
 * @param {string} query
 * @returns {Promise<{lat: number, lng: number} | null>}
 */
async function kakaoSearch(query) {
  const url = `https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(query)}&size=1`;
  /** @type {Response} */
  let res;
  try {
    res = await fetchWithRetry(url, { headers: { Authorization: `KakaoAK ${KAKAO_KEY}` } });
  } catch (err) {
    if (await throwIfRefused(err, url, "주소검색")) return null;
    throw err;
  }
  const data = await res.json();
  if (!Array.isArray(data?.documents)) throw new Error("응답에 documents 배열이 없음"); // 이름검색(fetchKakaoKeywordDocs)과 같은 확인
  const doc = data.documents[0];
  if (!isPreciseGeocode(doc, query)) return null;
  const lat = parseFloat(doc.y);
  const lng = parseFloat(doc.x);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

/**
 * 공급주소 지오코딩. "번지 일원" 류 꼬리를 줄여가며 재시도한다.
 *
 * ⚠️ **키워드 폴백을 하지 않는다**(세션541). 청약홈 공급주소는 블록식
 * ("…덕은도시개발구역 A4블록")이 흔한데, 그걸 키워드로 던지면 지역명이 지배해서
 * **다른 단지**(예: DMC자이더리버)의 좌표가 1위로 잡혔다. 키워드는
 * `geocodeApartmentByName` 이 **단지명으로** 게이트를 걸어 따로 한다.
 * @param {string | null} addr
 * @returns {Promise<{lat: number, lng: number} | null>}
 */
export async function geocodeAddr(addr, search = kakaoSearch) {
  if (!addr) return null;
  const primary = await search(addr);
  if (primary) return primary;
  const trimmed = addr.replace(/\s*(일원|일대|외\s?\d*필지?)\s*$/, "").trim();
  if (trimmed && trimmed !== addr) {
    const retry = await search(trimmed);
    if (retry) return retry;
  }
  return null;
}

// ── 좌표 정밀 중복 판정 게이트 (사장님 결정 ①) ──
/**
 * @param {Candidate} cand
 * @param {ExistingApt[]} existing
 * @returns {{ action: "insert" }
 *   | { action: "skip"; matchedId: string; matchedName: string; sim: number; dist: number | null; by: "coord" | "name" }
 *   | { action: "defer"; matchedId: string; matchedName: string; sim: number; dist: number | null }}
 */
export function findDuplicate(cand, existing) {
  const cn = normName(cand.name);
  if (!cn) return { action: "insert" };
  /** @type {ExistingApt | null} */
  let best = null;
  let bestSim = 0;
  // 동점(sim 1.00)일 때 쓰는 적격 플래그 — 아래 tie-break 주석 참조.
  let bestOk = false;
  for (const a of existing) {
    // region 게이트 먼저 (후보 region 은 항상 확정값) — 동명이지역 오매칭 차단
    if (a.region && !(cand.region.startsWith(a.region) || a.region.startsWith(cand.region))) continue;
    const sim = stringSimilarity(cn, normName(a.name));
    if (sim < MATCH_SIM_MIN) continue;
    // `normName` 이 괄호를 지우므로 `X(AB22BL)`·`X(AB23BL)`·네이버 `X` 가 전부 sim 1.00 이 된다.
    // `sim > bestSim` 만 쓰면 **조회 순서**가 판정을 정한다(세션543 H3 실증: [AB22, AB23] 순 →
    // defer / 반대 순 → skip). 동점이면 블록·차수가 안 어긋나는 행을 골라 순서 의존을 없앤다.
    const ok = phaseConsistent(cand.name, a.name) === "ok" && !blockConflict(cand.name, a.name);
    if (sim > bestSim || (sim === bestSim && best && !bestOk && ok)) { best = a; bestSim = sim; bestOk = ok; }
  }
  if (!best) return { action: "insert" };
  if (cand.lat == null || cand.lng == null || best.lat == null || best.lng == null) {
    // 좌표가 없어도 **이름이 거의 같고(≥0.95) 블록·차수가 안 어긋나며 기존 단지에 좌표가
    // 있으면** 중복으로 본다 (세션543 B-4). 그 전엔 무조건 보류라 매주 같은 10건이 반복됐다.
    // ⚠️ 블록·차수는 **숫자 차이(phaseConsistent) + 글자 차이(blockConflict) 둘 다** 봐야 한다 —
    //    `normName` 이 괄호를 통째로 지워서 `(AB23BL)` ↔ `(AB22BL)`(숫자 차이)도, `(AB23BL)` ↔
    //    `(AA23BL)`(글자 차이)도 sim 1.00 이다. 숫자 게이트만 있으면 뒤엣것을 못 봐서 **별개
    //    단지를 영영 못 넣는다**(세션543 H1 리뷰 실증: 글자접두 쌍 3종 전부 skip 이었다).
    //    기존 좌표 요구는 "좌표 없는 행에 얹지 않는다"(세션541).
    const nameOnly =
      bestSim >= NAME_ONLY_SKIP_SIM &&
      best.lat != null && best.lng != null &&
      phaseConsistent(cand.name, best.name) === "ok" &&
      !blockConflict(cand.name, best.name);
    if (nameOnly) {
      return { action: "skip", matchedId: best.id, matchedName: best.name, sim: bestSim, dist: null, by: "name" };
    }
    // 그 밖에는 정밀 판정 불가 → 이번 run 보류 (로스터 미등재 유지 = 다음 회차 자동 재시도)
    return { action: "defer", matchedId: best.id, matchedName: best.name, sim: bestSim, dist: null };
  }
  const dist = haversineMeters(cand.lat, cand.lng, best.lat, best.lng);
  if (dist <= DEDUP_DIST_M) {
    return { action: "skip", matchedId: best.id, matchedName: best.name, sim: bestSim, dist, by: "coord" };
  }
  return { action: "insert" };
}

// ── 배치 내부 중복 제거 (신규끼리 같은 규칙, 공고일 최신 1건) ──
/**
 * @param {Candidate[]} cands
 * @returns {{ kept: Candidate[]; dropped: { cand: Candidate; keptId: string }[] }}
 */
export function dedupeWithinBatch(cands) {
  const sorted = [...cands].sort((a, b) => (a._recruitDate < b._recruitDate ? 1 : -1));
  /** @type {Candidate[]} */
  const kept = [];
  /** @type {{ cand: Candidate; keptId: string }[]} */
  const dropped = [];
  for (const c of sorted) {
    const dup = findDuplicate(c, kept);
    if (dup.action === "insert") kept.push(c);
    else dropped.push({ cand: c, keptId: /** @type {{matchedId: string}} */ (dup).matchedId });
  }
  return { kept, dropped };
}

// ── 전 페이지 fetch (collect-applyhome-detail.mjs fetchAllPages 답습) ──
/** @returns {Promise<RemndrRow[]>} */
export async function fetchRemndrList() {
  /** @type {RemndrRow[]} */
  const all = [];
  let page = 1;
  while (true) {
    const params = new URLSearchParams({ page: String(page), perPage: "1000", serviceKey: API_KEY || "" });
    const res = await fetch(`${BASE}/getRemndrLttotPblancDetail?${params}`, { signal: AbortSignal.timeout(30000) });
    apiCalls++;
    if (!res.ok) throw new Error(`HTTP ${res.status} (getRemndrLttotPblancDetail)`);
    const json = /** @type {{ data?: RemndrRow[]; totalCount?: number }} */ (await res.json());
    const { data, done } = takeOdcloudPage(json, all.length, "getRemndrLttotPblancDetail");
    all.push(...data);
    log(PHASE, `  page ${page}: ${data.length}건 (누적 ${all.length}/${json.totalCount})`);
    if (done) break;
    page++;
  }
  return all;
}

export async function main() {
  if (!API_KEY) { logError(PHASE, "MOLIT_KEY 환경변수 필요 (data.go.kr 인증키)"); process.exit(1); }
  if (!KAKAO_KEY) { logError(PHASE, "KAKAO_KEY 환경변수 필요 (좌표 정밀 중복 판정)"); process.exit(1); }
  const dryRun = process.argv.includes("--dry-run");
  if (dryRun) log(PHASE, "=== DRY-RUN 모드 ===");
  const sinceArg = process.argv.find((a) => a.startsWith("--since="))?.slice("--since=".length);
  if (sinceArg && !/^\d{4}-\d{2}-\d{2}$/.test(sinceArg)) {
    logError(PHASE, `--since 형식 오류: ${sinceArg} (YYYY-MM-DD)`);
    process.exit(1);
  }
  const since = sinceArg || DEFAULT_SINCE;

  const sb = getSupabase();
  const rpt = createReporter(PHASE);
  // process.exit() 를 try 안에서 부르면 대기 중인 finally(recordApiQuota)를 건너뛴다
  // (Node 실측, 세션 395 정정 패턴 — collect-applyhome-detail.mjs 답습).
  // 그래서 exit 여부는 플래그로만 들고, 실제 exit 는 finally 안 recordApiQuota 직후에 한다.
  let shouldExit1 = false;

  try {
    log(PHASE, `청약홈 무순위/잔여세대 공고 전수 조회 (공고일 >= ${since})...`);
    const rows = await fetchRemndrList();

    const existing = /** @type {ExistingApt[]} */ (await selectAll(
      (s) => s.from("apartments").select("id, name, region, lat, lng"),
      sb,
      // 무정렬 OFFSET 이면 빠진 행이 로스터에도 없고 `findDuplicate` 도 못 찾아 **INSERT** 로 가고,
      // `mapRow` 의 `lat:null, lng:null` 이 upsert 로 덮어써 **고친 좌표가 null 로 회귀**한다
      // (209곳 정정의 역행 경로 — 세션543 W2).
      "id",
    ));
    const rosterIds = new Set(existing.map((a) => a.id));
    log(PHASE, `기존 로스터: ${existing.length}건`);

    const { candidates, skippedExisting, skippedOld, skippedNoDate } = filterCandidates(rows, rosterIds, since);
    log(PHASE, `후보 ${candidates.length}건 (로스터 존재 ${skippedExisting} / 공고일<${since} ${skippedOld} / 날짜없음 ${skippedNoDate})`);

    // 후보별: 변환 → 지오코딩 → 정밀 중복 판정
    /** @type {Candidate[]} */
    const toInsert = [];
    let dupSkipped = 0, dupByName = 0, deferred = 0, regionFailed = 0;
    /** @type {string[]} 카카오가 안 받아 준 후보 이름 — INSERT 하지 않는다(로스터에 없으니 다음 회차에 다시 온다) */
    const kakaoHeld = [];
    let kakaoStreak = 0;
    for (const [i, raw] of candidates.entries()) {
      if (rpt.interrupted()) break;
      const cand = mapRow(raw);
      if (!cand) { regionFailed++; rpt.skip(); continue; }
      let geo;
      try {
        geo = await geocodeAddr(cand.address);
        if (!geo) {
          // 주소가 블록식이라 안 잡히면 단지명으로 — 카테고리·시도+시군구·유사도 게이트 통과분만.
          const byName = await geocodeApartmentByName(
            { name: cand.name, sido: cand.region, gu: cand.gu },
            { fetchDocs: kakaoNameDocs },
          );
          if (byName) {
            geo = { lat: byName.lat, lng: byName.lng };
            log(PHASE, `  [키워드 ${byName.tier}] ${cand.name} → ${byName.placeName}`);
          }
        }
        // 이름검색까지 끝난 뒤에만 연속을 끊는다(주소만 되고 이름검색이 계속 막히는 날) · 주소가 없으면 주소검색을 안 불렀으니 끊지 않는다
        if (cand.address) kakaoStreak = 0;
      } catch (err) {
        // 「fetch failed」 만으로는 길이 막혔는지 끊겼는지 모른다 — 몇 번째에서 어떤 원인 코드(ETIMEDOUT·ECONNRESET 등)였는지 남긴다
        const e = /** @type {{ message?: string, cause?: { code?: string } }} */ (err);
        const why = `${i + 1}/${candidates.length}번째 후보 · ${e.message} · 원인 코드 ${e.cause?.code ?? "없음"}`;
        if (err instanceof KakaoRefusedError || ++kakaoStreak >= KAKAO_FAIL_STOP) {
          logError(PHASE, `카카오 검색에서 멈춤 — ${why}`);
          throw err;
        }
        kakaoHeld.push(cand.name);
        rpt.skip();
        log(PHASE, `  [보류·카카오] ${cand.name} — 검색 실패(${why}) → 다음 run 재시도`);
        continue;
      }
      if (geo) { cand.lat = geo.lat; cand.lng = geo.lng; }
      await sleep(200);
      const verdict = findDuplicate(cand, existing);
      if (verdict.action === "skip") {
        rpt.skip();
        // 좌표로 확인한 중복과 이름으로만 판단한 중복을 **로그에서 가른다** — 뒤에 오는 사람이
        // "무엇을 근거로 안 넣었나"를 되짚을 수 있어야 한다(이름 경로는 물증이 한 겹 얇다).
        if (verdict.by === "name") {
          dupByName++;
          log(PHASE, `  [중복·이름] ${cand.name} (${cand.region}) ≒ ${verdict.matchedName} [${verdict.matchedId}] sim=${verdict.sim.toFixed(2)} (좌표 없음 — 블록·차수 비충돌)`);
        } else {
          dupSkipped++;
          log(PHASE, `  [중복] ${cand.name} (${cand.region}) ≒ ${verdict.matchedName} [${verdict.matchedId}] sim=${verdict.sim.toFixed(2)} dist=${Math.round(verdict.dist ?? -1)}m`);
        }
        continue;
      }
      if (verdict.action === "defer") {
        deferred++;
        rpt.skip();
        log(PHASE, `  [보류] ${cand.name} — 지오코딩 실패 + 유사단지 ${verdict.matchedName} [${verdict.matchedId}] sim=${verdict.sim.toFixed(2)} → 다음 run 재시도`);
        continue;
      }
      toInsert.push(cand);
    }

    // 배치 내부 중복 (신규끼리 — 같은 단지의 복수 차수 공고 등)
    const { kept, dropped } = dedupeWithinBatch(toInsert);
    for (const d of dropped) {
      rpt.skip();
      log(PHASE, `  [배치중복] ${d.cand.name} (${d.cand.id}) → ${d.keptId} 유지 (공고일 최신)`);
    }

    log(PHASE, `판정: 등록 ${kept.length} / 중복 ${dupSkipped} / 중복(이름) ${dupByName} / 보류 ${deferred} / 배치중복 ${dropped.length} / region 실패 ${regionFailed}`);

    const heldNote = kakaoHeld.length > 0 ? ` · 카카오 보류 ${kakaoHeld.length}곳(다음 회차에 다시): ${kakaoHeld.join(", ")}` : "";

    if (dryRun) {
      for (const c of kept.slice(0, 15)) {
        log(PHASE, `  [DRY-RUN 등록 예정] ${c.id} ${c.name} (${c.region} ${c.gu ?? "-"}) 회차분=${c.unsold ?? "-"} 공고=${c._recruitDate} 좌표=${c.lat != null ? "O" : "X"}`);
      }
      log(PHASE, `\n=== DRY-RUN 요약: 등록 예정 ${kept.length}건 (DB 쓰기 0) ===${heldNote}`);
      rpt.success(kept.length);
      const result = rpt.summary();
      await recordCollectorRun(PHASE, result);
      return;
    }

    if (kept.length > 0) {
      const dbRows = kept.map(({ _recruitDate, ...row }) => row);
      const inserted = await upsertBatch("apartments", dbRows, "id", 500, sb);
      rpt.success(inserted);
      if (kept.length - inserted > 0) rpt.fail(kept.length - inserted);
    }

    const result = rpt.summary();
    log(PHASE, `\n=== 완료 ===${heldNote}`);
    // 보류가 있으면 초록으로 묻히지 않게 — 조금이면 경고 단계(아침 브리핑 ⚠️ 줄 · geocode-missing 과 같은 길), 많으면 failure.
    // failure 에는 `WARN_STEPS:` 를 붙이지 않는다 — 브리핑은 success 행만 읽고, 관리자 화면은 빨강 옆에 「경고 단계」라고 약하게 적는다.
    const heldTooMany = kakaoHeld.length > candidates.length * KAKAO_HELD_FAIL_RATIO;
    const runRow = result.status !== "success" || kakaoHeld.length === 0 ? result
      : heldTooMany ? { ...result, status: "failure", errorMessage: `카카오 검색 실패로 보류 ${kakaoHeld.length}/${candidates.length}곳 (10% 초과)` }
        : { ...result, errorMessage: `WARN_STEPS: kakao-held-${kakaoHeld.length}` };
    await recordCollectorRun(PHASE, runRow);
    if (result.fail > 0 || runRow.status === "failure") shouldExit1 = true;
  } finally {
    if (!dryRun && apiCalls > 0) {
      await recordApiQuota(PHASE, "MOLIT_KEY", apiCalls);
    }
    // exit 은 recordApiQuota 를 await 한 바로 뒤 = 쿼터 기록 보장(scripts/CLAUDE.md Exit Code 정책).
    // ⚠️ try/finally *뒤* 로 빼면 안 된다 — dry-run 경로가 try 안에서 return 하므로 그 줄에는
    //    도달하지 못해 exit 0(성공)으로 끝난다(Node 실측).
    if (shouldExit1) process.exit(1);
  }
}

const isCLI = !!process.argv[1] && import.meta.url.endsWith(
  process.argv[1].replace(/\\/g, "/").split("/").pop() ?? ""
);
if (isCLI) {
  main().catch((err) => {
    logError(PHASE, err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
