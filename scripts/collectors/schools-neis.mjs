// @ts-check
/**
 * 학군 정보 수집기 — Kakao Places + NEIS 교육정보 기반
 *
 * 초·중·고 검색 → NEIS 상세 보강 → 학군 점수 계산 → schools 테이블 업데이트
 * 카카오 검색 = 학교 분류(SC4)만 · 한 질의에 is_end 까지 최대 3쪽(45건) (세션569 — 옛: 분류 없이 1쪽 15건)
 *
 * 사용법:
 *   node scripts/collectors/schools-neis.mjs              (Supabase UPDATE)
 *   node scripts/collectors/schools-neis.mjs --dry-run    (미리보기만)
 *   node scripts/collectors/schools-neis.mjs --limit 100  (처리 대상 중 updated_at 오래된 순 100건만 이번 실행에서 처리 — 세션568)
 *   node scripts/collectors/schools-neis.mjs --rescale-only [--dry-run]
 *       저장된 nearby_schools 만 읽어 school_score/school_grade 재계산 (외부 API 호출 0)
 */
import { loadEnv, getSupabase, log, logError, fetchWithRetry, sleep, getLawdCd, stringSimilarity, recordApiQuota, recordCollectorRun, createReporter, selectAll, createConnectionBreaker, assertKakaoShape } from "./_shared.mjs";
import { isSchoolPlace, isElementarySchoolDoc } from "./_school-place.mjs";

loadEnv();

const PHASE = "schools";
const KAKAO_KEY = process.env.KAKAO_KEY;
if (!KAKAO_KEY) { logError(PHASE, "KAKAO_KEY 환경변수 필요"); process.exit(1); }

/** NEIS API 키 — 없으면 NEIS 보강 스킵 (기존 거리 기반만 유지) */
const NEIS_KEY = process.env.NEIS_KEY;
const NEIS_BASE = "https://open.neis.go.kr/hub";

/** 학교알리미 API 키 — 없으면 학생수 보강 스킵 */
const SCHOOLINFO_KEY = process.env.SCHOOLINFO_KEY;
const SCHOOLINFO_BASE = "https://www.schoolinfo.go.kr/openApi.do";

// 세션567: 학교명 판정(isSchoolPlace)은 이제 `_school-place.mjs` 가 진실의 원천이다
// (calc-school-walk.mjs 와 공유). 이 파일에서 계속 같은 이름으로 쓰기 위해 재수출한다 —
// 다른 파일이 이 모듈의 `isSchoolPlace` 를 import 하는 경우(테스트 포함)도 그대로 호환된다.
export { isSchoolPlace };

// ── Kakao Places API ────────────────────────────────────────────
/** 세션569: 한 질의에서 받는 최대 쪽 수. 쪽당 15건(카카오 size 상한)이라 최대 45건. */
export const KAKAO_MAX_PAGES = 3;

/**
 * 카카오 키워드 검색 — 학교 분류(SC4)만, `meta.is_end` 가 참이 될 때까지 최대 3쪽.
 *
 * 세션569 측정(표본 40곳): 분류 없이 첫 쪽 15건만 받으면 24곳에서 목록이 잘렸고, 첫 쪽의
 * 60~69%가 학교 아닌 잡음(학교부속시설·유치원·충전소·ATM·카셰어링)이었다. SC4 로 잡음을
 * 빼고, 남은 학교가 15건을 넘으면 다음 쪽을 받는다. 대안·특수학교 일부가 SC4 밖이라
 * 빠지는 것은 사장님 결정으로 수용(2026-09-24).
 * 공식 문서: page 1~45 · size 1~15 · is_end=false 면 page 를 올려 다음 쪽 요청 가능.
 *
 * @param {number} lat
 * @param {number} lng
 * @param {string} keyword
 * @param {number} radius
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function searchKakao(lat, lng, keyword, radius) {
  /** @type {Array<Record<string, any>>} */
  const docs = [];
  const seen = new Set();
  for (let page = 1; page <= KAKAO_MAX_PAGES; page++) {
    if (page > 1) await sleep(100); // 쪽 사이 간격 = 질의 사이 간격과 같다
    const url = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(keyword)}&category_group_code=SC4&x=${lng}&y=${lat}&radius=${radius}&sort=distance&size=15&page=${page}`;
    const res = await fetchWithRetry(url, { headers: { Authorization: `KakaoAK ${KAKAO_KEY}` } });
    // 쪽마다 본다 — 200 인데 모양이 깨진 응답을 「학교 0곳」으로 저장하지 않게(그집얼마 세션553)
    const data = assertKakaoShape(await res.json(), keyword);
    for (const d of data.documents) {
      // 쪽 경계에서 같은 장소가 겹쳐 나오면 한 번만 센다(id 없는 문서는 그대로 둔다)
      if (d.id != null) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
      }
      docs.push(d);
    }
    if (data.meta?.is_end !== false) break;
  }
  return docs;
}

// ── NEIS 교육정보 API ───────────────────────────────────────────
/** 전역 NEIS 캐시 — 정규화된 학교명 → NEIS 데이터 (중복 호출 방지) */
const neisCache = new Map();
let neisApiCalls = 0;

/** 학교명 정규화 — 매칭용 (공백·괄호 제거)
 * @param {string} name
 * @returns {string}
 */
export function normalizeSchoolName(name) {
  return name.replace(/\s+/g, "").replace(/[()]/g, "");
}

// ── 세션569: NEIS 분교장 매칭 ────────────────────────────────
// 실측(2026-09-24 NEIS schoolInfo 3회): SCHUL_NM 은 **부분(포함) 일치**다 — "탄방초등학교" →
// "대전탄방초등학교"·"대전탄방초등학교용문분교장" 2건, "용문분교장" → 1건. 분교장은 본교와
// **별도 행·별도 학교코드**(7451353, 본교 7451116)이고 이름에 공백이 없으며 앞에 지역명("대전")이
// 붙는다. 카카오 이름 "탄방초등학교 용문분교장" 은 **공백 때문에** 0건(INFO-200) — 그래서 분교장
// 행에 schoolType 이 안 붙었다. 처방 = 분교 이름이면 분교 부분("용문분교장")만으로 조회하고,
// 응답 중 공백 뺀 이름이 카카오 이름(공백 뺌)으로 **끝나는** 행이 딱 1건일 때만 채택한다.
// 끝 일치를 요구하는 이유 — 부분 일치라 같은 분교장 이름이 다른 본교 밑에서도 걸릴 수 있고,
// 옛 방식처럼 rows[0](본교 등)으로 떨어지면 남의 학교 정보가 붙는다. 못 맞추면 null(보정 없음).
/** 분교장 NEIS 매칭 집계 — 실행 끝 로그용 */
let neisBranchMatched = 0;
let neisBranchUnmatched = 0;

/** 카카오 학교 이름이 분교(장)이면 NEIS 에 던질 분교 부분만 돌려준다. 아니면 null.
 * @param {string} schoolName
 * @returns {string | null}
 */
export function branchQueryName(schoolName) {
  const compact = normalizeSchoolName(schoolName);
  if (!/분교장?$/.test(compact)) return null;
  const m = /학교(.+?분교장?)$/.exec(compact);
  return m ? m[1] : compact;
}

/** 분교 부분으로 받은 NEIS 행 중 카카오 이름과 맞는 행 1건을 고른다(끝 일치·유일할 때만).
 * @param {string} schoolName 카카오 이름
 * @param {Array<Record<string, any>>} rows NEIS schoolInfo row 배열
 * @returns {Record<string, any> | null}
 */
export function pickBranchRow(schoolName, rows) {
  const key = /** @param {string} n */ (n) => normalizeSchoolName(n).replace(/분교장$/, "분교");
  const want = key(schoolName);
  const hits = (rows ?? []).filter((r) => typeof r?.SCHUL_NM === "string" && key(r.SCHUL_NM).endsWith(want));
  return hits.length === 1 ? hits[0] : null;
}

// ── 세션548: NEIS 오류 봉투는 0건이 아니라 실패 ────────────────
// 정상 = `{ <서비스>: [{ head: [{ list_total_count }, { RESULT: { CODE: "INFO-000" } }] }, { row: [...] }] }`,
// 자료 없음 = 맨 위 `{ RESULT: { CODE: "INFO-200" } }`(2026-09-24 실측 — 아래 분교장 주석 · 시험 픽스처).
// 그 밖의 맨 위 RESULT(인증키 오류·일일 한도 초과 등)는 HTTP 200 으로 와도 실패다. 옛 코드는
// `row` 가 없으면 전부 null(정보 없음)로 캐시해 한도 초과 날 회차 내내 그 학교들이 "정보 없음"으로
// 채점·저장됐다. 받기 실패와 오류 봉투는 **캐시하지 않고 던진다** → main 이 그 단지를 실패로 세고
// upsert 하지 않는다(updated_at 그대로 = 다음 회차가 다시 처리).
const NEIS_OK = "INFO-000";
const NEIS_NO_DATA = "INFO-200";

/** NEIS 응답에서 행을 꺼낸다.
 * @param {any} data 응답 JSON
 * @param {string} service 서비스 이름(schoolInfo·classInfo)
 * @param {string} what 로그용 설명
 * @returns {Array<Record<string, any>>} 정상 0건(INFO-200)이면 []
 * @throws {Error} 오류 봉투·모양 이상
 */
export function neisRows(data, service, what) {
  const body = data?.[service];
  if (Array.isArray(body)) {
    const head = Array.isArray(body[0]?.head) ? body[0].head : [];
    const code = head.find(/** @param {any} h */ (h) => h?.RESULT)?.RESULT?.CODE;
    if (code != null && code !== NEIS_OK) throw new Error(`NEIS ${what} 오류 봉투 ${code}`);
    const rows = body[1]?.row;
    if (!Array.isArray(rows)) throw new Error(`NEIS ${what} 응답 모양 이상(row 없음)`);
    return rows;
  }
  const code = data?.RESULT?.CODE;
  if (code === NEIS_NO_DATA) return [];
  const msg = data?.RESULT?.MESSAGE ? ` ${data.RESULT.MESSAGE}` : "";
  throw new Error(`NEIS ${what} 오류 봉투 ${code ?? "(RESULT 없음)"}${msg}`);
}

/** NEIS 받기(네트워크·HTTP·JSON) — 실패는 던진다(세션548).
 * @param {string} url
 * @param {string} what
 */
async function fetchNeisJson(url, what) {
  try {
    const res = await fetchWithRetry(url);
    const data = await res.json();
    neisApiCalls++;
    return data;
  } catch (err) {
    throw new Error(`NEIS ${what} 받기 실패: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** NEIS 학교기본정보 조회 — schoolType, founded, highSchoolType 반환
 * 받기 실패·오류 봉투는 던진다(캐시 안 함 — 세션548). 정상 0건·분교 못 맞춤은 null(캐시).
 * @param {string} schoolName
 */
export async function fetchNeisSchoolInfo(schoolName) {
  if (!NEIS_KEY) return null;

  const cacheKey = normalizeSchoolName(schoolName);
  if (neisCache.has(cacheKey)) return neisCache.get(cacheKey);

  // 세션569: 분교(장)는 분교 부분만으로 넓게(pSize 100) 조회한다 — 위 주석.
  const branchQuery = branchQueryName(schoolName);
  const query = branchQuery ?? schoolName;
  const pSize = branchQuery ? 100 : 5;
  const url = `${NEIS_BASE}/schoolInfo?KEY=${NEIS_KEY}&Type=json&pIndex=1&pSize=${pSize}&SCHUL_NM=${encodeURIComponent(query)}`;

  const what = `학교기본정보 (${schoolName})`;
  const rows = neisRows(await fetchNeisJson(url, what), "schoolInfo", what);
  if (rows.length === 0) {
    if (branchQuery) neisBranchUnmatched++;
    neisCache.set(cacheKey, null);
    return null;
  }

  /** @type {Record<string, any>} */
  let row;
  if (branchQuery) {
    const branchRow = pickBranchRow(schoolName, rows);
    if (!branchRow) {
      neisBranchUnmatched++;
      neisCache.set(cacheKey, null);
      return null;
    }
    neisBranchMatched++;
    row = branchRow;
  } else {
    // 정확히 매칭되는 학교 우선, 없으면 첫 번째 결과 사용
    const exact = rows.find(/** @param {Record<string, any>} r */ (r) => normalizeSchoolName(r.SCHUL_NM) === cacheKey);
    row = exact || rows[0];
  }

  const info = {
    schoolType: row.FOND_SC_NM || null,            // 공립 / 사립 / 국립
    founded: row.FOND_YMD ? Number(row.FOND_YMD.slice(0, 4)) : null,
    highSchoolType: row.HS_SC_NM || null,           // 일반고 / 특수목적고 / 특성화고 / 자율고
    coedu: row.COEDU_SC_NM || null,                 // 남녀공학 / 남 / 여
    neisCode: row.SD_SCHUL_CODE || null,             // classInfo API용 학교코드
    officeCode: row.ATPT_OFCDC_SC_CODE || null,      // classInfo API용 교육청코드
  };

  neisCache.set(cacheKey, info);
  return info;
}

/** 학년도 계산 — 1~2월은 전년도 (한국 학년도 3월 시작) */
export function getAcademicYear() {
  const now = new Date();
  return now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear();
}

/** classInfo 전용 캐시 — "officeCode|neisCode" → 학급수 */
const classCache = new Map();

/** NEIS 학급정보 조회 — 학급수(행 수) 반환. 받기 실패·오류 봉투는 던진다(캐시 안 함 — 세션548).
 * @param {string | null} officeCode
 * @param {string | null} neisCode
 */
export async function fetchNeisClassInfo(officeCode, neisCode) {
  if (!NEIS_KEY || !officeCode || !neisCode) return null;

  const cacheKey = `${officeCode}|${neisCode}`;
  if (classCache.has(cacheKey)) return classCache.get(cacheKey);

  const ay = getAcademicYear();
  const url = `${NEIS_BASE}/classInfo?KEY=${NEIS_KEY}&Type=json&ATPT_OFCDC_SC_CODE=${officeCode}&SD_SCHUL_CODE=${neisCode}&AY=${ay}&pIndex=1&pSize=100`;

  const what = `학급정보 (${neisCode})`;
  const rows = neisRows(await fetchNeisJson(url, what), "classInfo", what);
  const count = rows.length > 0 ? rows.length : null; // INFO-200(자료 없음) = null — 옛 값과 같다
  classCache.set(cacheKey, count);
  return count;
}

/** nearby_schools 배열에 NEIS 정보 보강
 * @param {Array<Record<string, any>>} nearbySchools
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function enrichWithNeis(nearbySchools) {
  if (!NEIS_KEY || nearbySchools.length === 0) return nearbySchools;

  const enriched = [];
  for (const school of nearbySchools) {
    const info = await fetchNeisSchoolInfo(school.name);
    await sleep(100); // NEIS rate limit 준수

    if (info) {
      const enrichedSchool = {
        ...school,
        ...(info.schoolType && { schoolType: info.schoolType }),
        ...(info.founded && { founded: info.founded }),
        ...(info.highSchoolType && school.type === "고" && { highSchoolType: info.highSchoolType }),
        // neisCode/officeCode 보존 — 재조회 멱등성 (session 132)
        ...(info.neisCode && { neisCode: info.neisCode }),
        ...(info.officeCode && { officeCode: info.officeCode }),
      };
      // classInfo 호출 — neisCode/officeCode 캐시에 있을 때만
      if (info.neisCode && info.officeCode) {
        const classes = await fetchNeisClassInfo(info.officeCode, info.neisCode);
        if (classes) enrichedSchool.classes = classes;
        await sleep(100); // classInfo rate limit
      }
      enriched.push(enrichedSchool);
    } else {
      enriched.push(school);
    }
  }
  return enriched;
}

// ── Phase 3: 학교알리미 학생수 보강 ────────────────────────────
/** 학교알리미 캐시 — "sidoCode|sggCode" → Map<normalizedName, { students, classes }> */
const studentCache = new Map();
/** 이번 회차(프로세스) 안에서 받기 실패한 지역 — 같은 지역을 단지마다 다시 받지 않는다.
 * 세션548 검사 🟠: 장애일에 단지마다 학교알리미를 재시도해 240분 잡이 강제 종료되던 길을 막는다.
 * 성공 캐시와 달리 프로세스가 끝나면 사라진다(다음 회차는 다시 시도). */
const studentFailCache = new Set();
let schoolInfoApiCalls = 0;

/** 학교급 코드 → nearby_schools type 매핑 */
const SCHULKND_TO_TYPE = { "02": "초", "03": "중", "04": "고" };

/** 학교알리미 지역별 벌크 조회 — 한 학교급의 모든 학교 반환
 * @param {string} sidoCode
 * @param {string} sggCode
 * @param {string} schulKndCode
 */
export async function fetchStudentBulk(sidoCode, sggCode, schulKndCode) {
  if (!SCHOOLINFO_KEY) return null;

  const ay = getAcademicYear();
  const url = `${SCHOOLINFO_BASE}?apiKey=${SCHOOLINFO_KEY}&apiType=09&sidoCode=${sidoCode}&sggCode=${sggCode}&schulKndCode=${schulKndCode}&pbanYr=${ay}`;

  try {
    const res = await fetchWithRetry(url);
    const data = await res.json();
    schoolInfoApiCalls++;

    if (data.resultCode !== "success" || !Array.isArray(data.list)) {
      // 세션548: 사유를 남긴다 — 옛 코드는 조용히 null 이라 무엇이 왔는지 알 길이 없었다.
      logError(PHASE, `학교알리미 비정상 응답 (${sidoCode}/${sggCode}/${schulKndCode}): resultCode=${JSON.stringify(data?.resultCode)} list=${Array.isArray(data?.list) ? "배열" : typeof data?.list}`);
      return null;
    }

    const map = new Map();
    for (const row of data.list) {
      const key = normalizeSchoolName(row.SCHUL_NM);
      map.set(key, {
        students: Number(row.COL_S_SUM) || 0,
        classes: Number(row.COL_C_SUM) || 0,
      });
    }
    return map;
  } catch (err) {
    logError(PHASE, `학교알리미 조회 실패 (${sidoCode}/${sggCode}/${schulKndCode}): ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** 지역 캐시 보장 — 초/중/고 3개 학교급을 한번에 캐시
 *
 * 세션548: 학교급 하나라도 받기 실패(null)면 **던지고 캐시하지 않는다.** 옛 코드는 실패를 빈 Map 으로
 * 합쳐 캐시해, 그 지역 단지들이 학생수 밀도 보정(±5) 없이 채점된 school_score 를 upsert 하고
 * updated_at 까지 새로 찍어 30일 동안 다시 안 봤다. 여기서 던지면 main 이 그 단지를 실패로 세고
 * upsert 하지 않는다(다음 회차가 다시 처리). 열쇠가 없을 때(null 반환)는 `enrichWithStudents` 가
 * 여기 오기 전에 걸러낸다 — 여기서 null 은 실패뿐이다.
 * @param {string} sidoCode
 * @param {string} sggCode
 */
async function ensureStudentCache(sidoCode, sggCode) {
  const cacheKey = `${sidoCode}|${sggCode}`;
  if (studentCache.has(cacheKey)) return studentCache.get(cacheKey);
  // 세션548 검사 🟠: 이번 회차에 이미 실패한 지역은 다시 받지 않고 바로 던진다.
  if (studentFailCache.has(cacheKey)) throw new Error(`학교알리미 받기 실패(이번 회차에 이미 실패한 지역) (${sidoCode}/${sggCode}) — 밀도 보정 없이 채점하지 않음`);

  const merged = new Map();
  for (const knd of ["02", "03", "04"]) {
    const map = await fetchStudentBulk(sidoCode, sggCode, knd);
    await sleep(200); // rate limit 준수
    if (!map) {
      studentFailCache.add(cacheKey);
      throw new Error(`학교알리미 받기 실패 (${sidoCode}/${sggCode}/${knd}) — 밀도 보정 없이 채점하지 않음`);
    }
    for (const [k, v] of map) merged.set(k, v);
  }
  studentCache.set(cacheKey, merged);
  return merged;
}

/** nearby_schools에 학생수(students) 필드 보강
 * @param {Array<Record<string, any>>} nearbySchools
 * @param {string | null} sidoCode
 * @param {string | null} sggCode
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function enrichWithStudents(nearbySchools, sidoCode, sggCode) {
  if (!SCHOOLINFO_KEY || !sidoCode || !sggCode || nearbySchools.length === 0) return nearbySchools;

  const cache = await ensureStudentCache(sidoCode, sggCode);
  if (!cache || cache.size === 0) return nearbySchools;

  return nearbySchools.map(/** @param {Record<string, any>} school */ (school) => {
    const key = normalizeSchoolName(school.name);
    // 1차: 정확 매칭
    let match = cache.get(key);
    // 2차: 유사도 매칭 (0.8+)
    if (!match) {
      let bestSim = 0;
      for (const [cKey, cVal] of cache) {
        const sim = stringSimilarity(key, cKey);
        if (sim > bestSim && sim >= 0.8) { bestSim = sim; match = cVal; }
      }
    }
    if (match && match.students > 0) {
      return { ...school, students: match.students };
    }
    return school;
  });
}

/** 학급당 학생수 기반 밀도 보정 — ±5점 범위
 * @param {Array<Record<string, any>>} allSchools
 * @returns {number}
 */
export function calcDensityBonus(allSchools) {
  let bonus = 0;
  let counted = 0;
  for (const s of allSchools) {
    if (!s.students || !s.classes || s.classes === 0) continue;
    const avg = s.students / s.classes;
    counted++;
    if (avg >= 20 && avg <= 28) bonus += 2;       // 적정 밀도
    else if (avg > 35) bonus -= 2;                 // 과밀
    else if (avg < 12) bonus -= 1;                 // 과소 (쇠퇴 신호)
  }
  return Math.min(Math.max(bonus, -5), 5);
}

// ── 학군 점수 계산 ──────────────────────────────────────────────
/** 고교 계열 기반 품질 보정 (NEIS 데이터 있을 때만 작동)
 * @param {Array<Record<string, any>>} highSchools
 * @returns {number}
 */
export function calcQualityBonus(highSchools) {
  let bonus = 0;
  for (const s of highSchools) {
    if (!s.highSchoolType) continue;
    const t = s.highSchoolType;
    if (t.includes("특수목적")) bonus += 7;       // 외고/과학고/국제고 등
    else if (t.includes("자율")) bonus += 5;      // 자율형사립고
    else if (t.includes("특성화")) bonus -= 2;    // 직업 특성화고
    // 일반고: 0
  }
  return bonus;
}

/**
 * @param {Array<Record<string, any>>} elem
 * @param {Array<Record<string, any>>} middle
 * @param {Array<Record<string, any>>} high
 * @param {Array<Record<string, any>>} [allSchools]
 * @returns {number}
 */
export function calcRawScore(elem, middle, high, allSchools) {
  let score = 50;
  // 거리 기반 점수 (기존 로직 유지)
  for (const s of elem) {
    const d = Number(s.distance);
    if (d <= 500) score += 15;
    else if (d <= 1000) score += 10;
  }
  for (const s of middle) {
    if (Number(s.distance) <= 1000) score += 8;
    else score += 4;
  }
  for (const s of high) {
    if (Number(s.distance) <= 1000) score += 5;
    else score += 2;
  }

  // 품질 보정 — NEIS highSchoolType 있을 때만 적용
  score += calcQualityBonus(high);

  // 밀도 보정 — 학교알리미 학생수 있을 때만 적용
  if (allSchools) score += calcDensityBonus(allSchools);

  return Math.max(score, 0);
}

// ── 재척도 거울값 (세션524) ──────────────────────────────────
// `.mjs` 는 `src/constants/scoringTiers.ts` 를 import 할 수 없어 값을 복제한다.
// **진실의 원천은 그 파일**이고, `schools-neis.test.mjs` 가 직접 import 해 대조한다
// (한쪽만 바꾸면 red — transit-match.mjs 의 `*_MIRROR` 관례 답습).
// 근거 분포·앵커의 뜻은 scoringTiers.ts 의 `SCHOOL_RESCALE_ANCHORS` 주석 참조.
export const RESCALE_ANCHORS_MIRROR = [
  { raw: 50, score: 0 },
  { raw: 76, score: 20 },
  { raw: 124, score: 60 },
  { raw: 162, score: 100 },
];
export const GRADE_TIERS_MIRROR = [
  { min: 90, grade: "A" },
  { min: 60, grade: "B" },
  { min: 20, grade: "C" },
];
export const GRADE_FALLBACK_MIRROR = "D";

/**
 * 원점수(상한 없음) → 0~100 상대 점수. 앵커 사이는 선형 보간, 양 끝은 클램프.
 * @param {number} raw
 * @returns {number}
 */
export function rescaleSchoolScore(raw) {
  const a = RESCALE_ANCHORS_MIRROR;
  if (raw <= a[0].raw) return a[0].score;
  for (let i = 1; i < a.length; i++) {
    if (raw <= a[i].raw) {
      const t = (raw - a[i - 1].raw) / (a[i].raw - a[i - 1].raw);
      return Math.round(a[i - 1].score + t * (a[i].score - a[i - 1].score));
    }
  }
  return a[a.length - 1].score;
}

/**
 * @param {Array<Record<string, any>>} elem
 * @param {Array<Record<string, any>>} middle
 * @param {Array<Record<string, any>>} high
 * @param {Array<Record<string, any>>} [allSchools]
 * @returns {number}
 */
export function calcScore(elem, middle, high, allSchools) {
  return rescaleSchoolScore(calcRawScore(elem, middle, high, allSchools));
}

/** 등급 경계는 거울 상수에서 뽑는다 — 숫자를 여기 박으면 경계만 바뀌었을 때 등급이 안 따라온다.
 * @param {number} score */
export function gradeFromScore(score) {
  for (const t of GRADE_TIERS_MIRROR) if (score >= t.min) return t.grade;
  return GRADE_FALLBACK_MIRROR;
}

// ── 세션 338: resume self skip 헬퍼 ───────────────────────────
/** schools.updated_at 기준 skip 임계 (일). 30일 = 학교 신설/폐교 변동 추적 마진 */
export const STALE_DAYS_FOR_SKIP = 30;

/**
 * schools 테이블 row 배열에서 "NEIS 보강 완료 + staleThreshold 이후 갱신" 단지 ID Set 박힘.
 * - nearby_schools 안 학교 객체에 schoolType 키 박힘 = NEIS 보강 완료
 * - schoolType 키 부재 (fetchNeisSchoolInfo L157 조건부 spread) = NEIS_KEY 미설정 박힌 단지 → 재처리
 * - updated_at < staleThresholdMs = 학교 변동 추적 위해 재처리
 *
 * @param {Array<Record<string, any>>} schoolRows
 * @param {number} staleThresholdMs
 * @returns {Set<string>}
 */
export function buildEnrichedIds(schoolRows, staleThresholdMs) {
  /** @type {Set<string>} */
  const ids = new Set();
  for (const r of schoolRows ?? []) {
    const arr = Array.isArray(r.nearby_schools) ? r.nearby_schools : [];
    const hasEnrichment = arr.length > 0 && arr.some(/** @param {Record<string, any>} s */ (s) => s && s.schoolType);
    const updatedMs = r.updated_at ? new Date(r.updated_at).getTime() : 0;
    if (hasEnrichment && updatedMs >= staleThresholdMs) ids.add(r.apartment_id);
  }
  return ids;
}

// ── 세션567: "지정 단지만 다시 보기" (--ids) ──────────────────
// 배경 — 대전 서구 18행(탄방초 용문분교장 영향)의 schools.updated_at 이 전부 2026-09-22 라
// buildEnrichedIds 의 30일 skip 에 걸려 10/22 이후에야 자연 재처리된다. 지정한 id 는 그
// skip 을 무시하고 즉시 재처리하는 옵션을 둔다.

/**
 * `--ids=a,b,c` 인자를 쉼표로 분리해 공백을 trim 하고 빈 항목을 걷어낸다.
 * @param {string[]} argv process.argv (또는 그와 같은 배열)
 * @returns {string[] | null} 지정 안 하면 null, 지정했는데 값이 비었으면 빈 배열
 */
export function parseIdsArg(argv) {
  const found = argv.find((a) => a.startsWith("--ids="));
  if (found == null) return null;
  const raw = found.slice("--ids=".length);
  return raw.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}

/**
 * `--ids` 로 지정한 단지만 대상으로 좁힌다. 좌표가 없는 id 는 목록에서 제외하고 별도로
 * 보고하며, 존재하지 않는 id 도 별도로 보고한다. 지정된 id 는 30일 skip(enrichedIds)을
 * 무시하도록 `forceIds` Set 도 함께 돌려준다 — 호출부가 그 Set 에 있으면 skip 판정을
 * 건너뛴다.
 * @param {Array<{ id: string, name?: string, lat: number|null, lng: number|null }>} apts apartments 전체(좌표 무관)
 * @param {string[]} ids parseIdsArg 결과(빈 배열 아님)
 * @returns {{ targets: Array<{ id: string, name?: string, lat: number, lng: number }>,
 *             forceIds: Set<string>,
 *             missing: string[],
 *             noCoord: Array<{ id: string, name?: string }> }}
 */
export function selectTargetsByIds(apts, ids) {
  const byId = new Map(apts.map((a) => [a.id, a]));
  /** @type {Array<{ id: string, name?: string, lat: number, lng: number }>} */
  const targets = [];
  /** @type {string[]} */
  const missing = [];
  /** @type {Array<{ id: string, name?: string }>} */
  const noCoord = [];
  for (const id of ids) {
    const apt = byId.get(id);
    if (!apt) { missing.push(id); continue; }
    if (apt.lat == null || apt.lng == null) { noCoord.push({ id: apt.id, name: apt.name }); continue; }
    targets.push(/** @type {{ id: string, name?: string, lat: number, lng: number }} */ (apt));
  }
  return { targets, forceIds: new Set(ids), missing, noCoord };
}

// ── 세션568: --limit 의미 수정 — "오래된 순으로 상한만큼" ──────────
// 배경 — 옛 로직(main() 안에서 targets.slice(0, limit))은 좌표 있는 단지를 id 순으로
// 앞에서부터 자른 뒤에야 skip(enrichedIds) 판정을 했다. 그 결과 --limit 을 걸면 id 순
// 앞쪽 단지만 매번 재확인하고 뒤쪽의 진짜 오래된 단지는 영영 처리되지 않았다(굶주림).
// 정답 = "신선한(skip 대상) 행을 먼저 걷어낸 뒤, 처리해야 할 나머지를 updated_at 오래된
// 순(행 없음·null 은 한 번도 수집된 적 없다는 뜻이라 맨 앞)으로 정렬하고 나서 상한을 자른다."
// --ids(forceIds) 로 지정한 단지는 30일 skip 과 상한 모두 무시하고 항상 전부 포함한다.

/**
 * 이번 실행에서 실제로 처리할 목록을 "오래된 순 + 상한"으로 정한다.
 * @template {{ id: string }} T
 * @param {T[]} targets 좌표 있는 전체 후보(--ids 필터 적용된 경우 그 목록)
 * @param {Set<string>} enrichedIds NEIS 보강 완료 + 30일 이내(skip 대상) apartment_id Set
 * @param {Map<string, string|null|undefined>} updatedAtById apartment_id → schools.updated_at(ISO 문자열 또는 없음)
 * @param {number} limit 이번 실행에서 처리할 최대 건수(Infinity 가능)
 * @param {Set<string>} [forceIds] --ids 로 지정한 단지 — 30일 skip·상한 모두 무시하고 항상 포함
 * @returns {{ toProcess: T[], skippedFresh: number, deferred: number }}
 */
export function selectProcessList(targets, enrichedIds, updatedAtById, limit, forceIds = new Set()) {
  /** @type {T[]} */
  const forced = [];
  /** @type {T[]} */
  const rest = [];
  let skippedFresh = 0;
  for (const t of targets) {
    if (forceIds.has(t.id)) { forced.push(t); continue; }
    if (enrichedIds.has(t.id)) { skippedFresh++; continue; }
    rest.push(t);
  }
  // updated_at 오래된 순 — 행 자체가 없거나(null/undefined) 값이 없으면 "한 번도 수집 안 됨"
  // 이므로 가장 오래된 것으로 취급해 맨 앞에 둔다.
  const toMs = /** @param {string|null|undefined} v */ (v) => (v ? new Date(v).getTime() : -Infinity);
  rest.sort((a, b) => toMs(updatedAtById.get(a.id)) - toMs(updatedAtById.get(b.id)));

  const remaining = Number.isFinite(limit) ? Math.max(0, limit - forced.length) : Infinity;
  const restSelected = Number.isFinite(remaining) ? rest.slice(0, /** @type {number} */ (remaining)) : rest;
  const deferred = rest.length - restSelected.length;

  return { toProcess: [...forced, ...restSelected], skippedFresh, deferred };
}

// ── 재척도 백필 (세션524) ────────────────────────────────────
/**
 * 이미 저장된 `nearby_schools` 만 읽어 `school_score`·`school_grade` 를 다시 계산한다.
 * **외부 API 호출 0** (Kakao·NEIS·학교알리미 모두 안 부른다).
 *
 * 왜 별도 경로인가 — 본 수집 경로는 `buildEnrichedIds` 로 "NEIS 보강 완료 + 30일 이내" 단지를
 * 건너뛴다. 그 skip 은 *수집* 을 아끼려는 것이지 *채점* 과는 무관해서, 재척도만 하려면
 * 그 게이트를 지나쳐야 한다. 게이트를 느슨하게 고치면 다음 정기 실행이 전수 재수집을 하며
 * 쿼터를 태우므로(세션338 사고 자리), 건드리지 않고 옆길을 낸다.
 *
 * ⚠️ `updated_at` 을 **일부러 안 건드린다**(아래 update 는 school_score/school_grade 만
 * SET). 새로 수집한 것이 아니므로 신선도 시계를 앞당기면 다음 정기 실행이 30일 동안 그
 * 단지를 건너뛴다(= 진짜 갱신이 밀린다). 세션568 이전에는 schools 트리거가 모든 UPDATE 에서
 * 발화해 이 주석의 의도와 달리 실제로는 `updated_at` 이 매번 갱신됐다 — `UPDATE OF
 * nearby_schools` 로 트리거를 좁힌 뒤(20260924000300 마이그레이션)에야 이 함수가 의도대로
 * 신선도 시계를 건드리지 않게 됐다.
 * ⚠️ `collector_runs` 에도 기록하지 않는다 — monitor ⑤ 가 "수집기가 돌았다"로 오해한다.
 *
 * @param {import("@supabase/supabase-js").SupabaseClient} sb
 * @param {{ dryRun: boolean, limit: number }} opts
 */
export async function rescaleOnly(sb, { dryRun, limit }) {
  log(PHASE, `=== 재척도 전용 모드${dryRun ? " (DRY-RUN)" : ""} — 외부 API 호출 0 ===`);
  const PAGE = 1000;
  /** @type {Array<Record<string, any>>} */
  const rows = [];
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await sb
      .from("schools")
      .select("apartment_id, nearby_schools, school_score, school_grade")
      .order("apartment_id", { ascending: true })
      .range(off, off + PAGE - 1);
    if (error) throw new Error(`schools 조회 실패: ${error.message}`);
    if (!data || data.length === 0) break;
    rows.push(.../** @type {Array<Record<string, any>>} */ (/** @type {unknown} */ (data)));
    if (data.length < PAGE) break;
  }

  const targets = rows.slice(0, limit);
  const rpt = createReporter(PHASE);
  let changed = 0, same = 0, noData = 0, failed = 0;
  /** @type {Record<string, number>} */
  const gradeDist = {};

  for (const r of targets) {
    if (rpt.interrupted()) break;
    const arr = Array.isArray(r.nearby_schools) ? r.nearby_schools : [];
    if (arr.length === 0) { noData++; continue; }
    const score = calcScore(
      arr.filter(/** @param {Record<string, any>} s */ (s) => s.type === "초"),
      arr.filter(/** @param {Record<string, any>} s */ (s) => s.type === "중"),
      arr.filter(/** @param {Record<string, any>} s */ (s) => s.type === "고"),
      arr,
    );
    const grade = gradeFromScore(score);
    gradeDist[grade] = (gradeDist[grade] ?? 0) + 1;
    if (r.school_score === score && r.school_grade === grade) { same++; continue; }
    if (dryRun) { changed++; continue; }
    const { error } = await sb
      .from("schools")
      .update({ school_score: score, school_grade: grade })
      .eq("apartment_id", r.apartment_id);
    if (error) { logError(PHASE, `${r.apartment_id}: ${error.message}`); failed++; }
    else changed++;
  }

  const total = Object.values(gradeDist).reduce((s, v) => s + v, 0) || 1;
  log(PHASE, `등급 분포: ${["A", "B", "C", "D"].map(g => `${g} ${gradeDist[g] ?? 0}(${(((gradeDist[g] ?? 0) / total) * 100).toFixed(1)}%)`).join(" · ")}`);
  log(PHASE, `=== 재척도 완료: 변경 ${changed}, 동일 ${same}, nearby_schools 없음 ${noData}, 실패 ${failed} ===`);
  return { changed, same, noData, failed };
}

// ── 세션567: 로컬 실쓰기 안전장치 (SCHOOLINFO_KEY 없이 운영 DB 쓰기 차단) ──
// 배경 — SCHOOLINFO_KEY(학교알리미)가 있으면 calcDensityBonus 로 ±5 원점수 밀도 보정이
// 들어가 school_score 가 달라진다. 운영 워크플로(collect-schools.yml·
// collect-naver-listings-incremental.yml)는 이 열쇠를 넘기지만 사장님 PC `.env.local` 에는
// 없다 — 그대로 로컬에서 실제 쓰기를 돌리면 같은 단지가 로컬/Actions 에서 다른 잣대로
// 채점되어 운영 DB 에 섞인다(2026-09-24 실측: 같은 단지 로컬 63점 vs Actions 68점).
// CI 안에서는 워크플로가 열쇠를 늘 주입하므로 기존 동작(경고만) 그대로 둔다.
/**
 * @param {{ dryRun: boolean, rescaleOnly: boolean, hasSchoolInfoKey: boolean, inCI: boolean }} opts
 * @returns {boolean} true면 실제 쓰기를 거부해야 한다
 */
export function shouldRefuseLocalWriteWithoutSchoolInfo({ dryRun, rescaleOnly, hasSchoolInfoKey, inCI }) {
  return !dryRun && !rescaleOnly && !hasSchoolInfoKey && !inCI;
}

// ── 메인 수집 로직 ──────────────────────────────────────────────
/** 카카오 연결 실패가 이만큼 연속(+ 60초 이상 — _shared KAKAO_CONN_MIN_MS)이면 회차를 멈춘다(그집얼마 세션552 · 한 곳씩 부르므로 5곳 ≈ 3분). */
const KAKAO_CONN_FAIL_LIMIT = 5;

/**
 * main 이 던진 오류(단지·학교 표 읽기 실패 등 시작도 못 한 회차) 처리 — infra-kakao.mjs handleMainFailure 와 같은 꼴(그집얼마 세션570).
 * collector_runs 에 failure 1행을 남긴 **뒤** exit 1 → 감시 ⑬ 이 다음 날 잡는다. 정기 회차의 yml 단계는 continue-on-error 라
 * 이 행이 없으면 워크플로는 초록이고 14일 뒤 ⑤-b 가 울 때까지 아무도 모른다.
 * `--rescale-only` 는 남기지 않는다(그 모드는 성공해도 기록하지 않는다 — rescaleOnly 주석). dry-run 은 recordCollectorRun 이 건너뛴다.
 * @param {unknown} err
 */
export async function handleMainFailure(err) {
  const msg = err instanceof Error ? err.message : String(err);
  logError(PHASE, msg);
  if (!process.argv.includes("--rescale-only")) {
    try { await recordCollectorRun(PHASE, { ok: 0, fail: 1, skip: 0, errorMessage: msg }); }
    catch (e) { logError(PHASE, `실패 기록도 실패: ${e instanceof Error ? e.message : String(e)}`); }
  }
  process.exit(1);
}

// export = 시험이 가짜 Supabase·카카오로 차단기·집계를 재기 위해서(그집얼마 세션552). CLI 진입은 아래 isCLI.
export async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const limitIdx = process.argv.indexOf("--limit");
  const limit = limitIdx !== -1 ? Number(process.argv[limitIdx + 1]) : Infinity;
  const isRescaleOnly = process.argv.includes("--rescale-only");
  const inCI = process.env.GITHUB_ACTIONS === "true";

  if (shouldRefuseLocalWriteWithoutSchoolInfo({ dryRun, rescaleOnly: isRescaleOnly, hasSchoolInfoKey: !!SCHOOLINFO_KEY, inCI })) {
    logError(PHASE, "SCHOOLINFO_KEY 없이 로컬 실제 쓰기 거부 — 학생수 밀도 보정(±5점) 없이 운영 DB 를 채점하면 GitHub Actions 결과와 다른 잣대로 섞인다. --dry-run 으로만 미리 보거나, GitHub Actions collect-schools.yml(workflow_dispatch, ids 입력)로 반영하라.");
    process.exit(1);
  }

  // 재척도 전용 — 외부 API 를 하나도 안 부르므로 본 수집 준비 전에 갈라진다.
  if (isRescaleOnly) {
    const res = await rescaleOnly(getSupabase(), { dryRun, limit });
    if (res.failed > 0) process.exit(1);
    return;
  }

  if (dryRun) log(PHASE, "=== DRY-RUN 모드 ===");
  if (NEIS_KEY) log(PHASE, "NEIS API 활성화 — 학교 상세 보강 적용");
  else log(PHASE, "⚠️ NEIS_KEY 미설정 — 거리 기반만 사용");
  if (SCHOOLINFO_KEY) log(PHASE, "학교알리미 API 활성화 — 학생수 보강 적용");
  else log(PHASE, "⚠️ SCHOOLINFO_KEY 미설정 — 학생수 보강 스킵");

  const sb = getSupabase();
  // 세션534: 무정렬 OFFSET → 고유키(id) 커서 (unordered-pagination-loses-rows.md §1).
  const apts = await selectAll((s) => s.from("apartments").select("id, name, lat, lng, region, gu, bjd_code"), sb, "id");

  // 세션567: --ids=a,b,c — 지정 단지만 다시 본다(30일 skip 무시). 없는 id 는 이름을 찍고
  // 건너뛰고, 좌표 없는 id 도 목록을 보고한 뒤 제외한다.
  const idsArg = parseIdsArg(process.argv);
  /** @type {Set<string>} */
  let forceIds = new Set();
  let candidates = apts.filter(a => a.lat && a.lng);
  if (idsArg != null) {
    const sel = selectTargetsByIds(apts, idsArg);
    forceIds = sel.forceIds;
    candidates = sel.targets;
    if (sel.missing.length > 0) log(PHASE, `⚠️ --ids 중 존재하지 않는 단지 ${sel.missing.length}건: ${sel.missing.join(", ")}`);
    if (sel.noCoord.length > 0) {
      log(PHASE, `⚠️ --ids 중 좌표 없는 단지 ${sel.noCoord.length}건(제외): ${sel.noCoord.map(a => `${a.id}(${a.name ?? "이름없음"})`).join(", ")}`);
    }
    log(PHASE, `--ids 지정 — 대상 ${candidates.length}건, 30일 skip 무시`);
  }

  // 세션 338: 데이터 완결성 기반 resume self skip
  //   - nearby_schools 안 학교 객체에 schoolType 키 박힘 = NEIS 보강 완료
  //   - schoolType 키 부재 (L157 조건부 spread) = NEIS_KEY 미설정 시 박힌 단지 → 강제 재처리
  //   - 30일 초과 = 학교 신설/폐교 변동 추적 위해 강제 재처리
  //   - 진앙: 5/22+5/26+5/27 3주 연속 cancelled (NEIS API 12배 지연)
  const staleThresholdMs = Date.now() - STALE_DAYS_FOR_SKIP * 86400000;
  // 세션539 B-1: 무정렬 OFFSET → 고유키(apartment_id) 커서. rescaleOnly()(L444)가 이미
  // 같은 테이블을 .order("apartment_id") 로 훑는 정답 패턴 — 여기 main() 만 빠져 있었다
  // (unordered-pagination-loses-rows.md §1). schools 는 apartment_id 가 1행=1단지 고유키.
  // 세션569: --ids 면 전체 조회를 건너뛴다 — 대상이 전부 forceIds 라 enrichedIds(30일 skip)도
  // updatedAtById(오래된 순 정렬)도 쓰이지 않는다(selectProcessList 의 rest 가 비어 있다).
  const allSchoolRows = idsArg != null ? [] : /** @type {Array<Record<string, any>>} */ (
    await selectAll((s) => s.from("schools").select("apartment_id, nearby_schools, updated_at"), sb, "apartment_id")
  );
  const enrichedIds = buildEnrichedIds(allSchoolRows, staleThresholdMs);
  // --ids 로 지정한 단지는 30일 skip 을 무시한다 — enrichedIds 에서 걷어낸다.
  for (const id of forceIds) enrichedIds.delete(id);
  // dry-run + --ids 확장 출력용 옛 값(school_score/school_grade 포함) 조회 — 위 allSchoolRows
  // 는 회귀 가드(schools-neis.test.mjs "고유키 커서")가 select 문자열을 리터럴로 고정해
  // 컬럼을 늘릴 수 없으므로, 지정된 소수 id 에 한해 별도로 조회한다.
  // 세션569: 옛 값은 아래 dry-run 출력에만 쓰이므로 실제 쓰기 실행에서는 조회하지 않는다.
  /** @type {Map<string, Record<string, any>>} */
  let oldById = new Map();
  if (dryRun && forceIds.size > 0) {
    const { data: oldRows } = await sb
      .from("schools")
      .select("apartment_id, nearby_schools, school_score, school_grade")
      .in("apartment_id", Array.from(forceIds));
    oldById = new Map((/** @type {Array<Record<string, any>>} */ (oldRows) ?? []).map(r => [r.apartment_id, r]));
  }

  // 세션568: 상한(--limit)의 의미를 "id 순 앞쪽부터"에서 "처리 대상 중 오래된 순부터"로
  // 바꾼다 — 옛 로직은 상한을 걸면 id 순 뒤쪽의 진짜 오래된 단지가 영영 처리되지 않았다.
  const updatedAtById = new Map(allSchoolRows.map(r => [r.apartment_id, r.updated_at]));
  const { toProcess: targets, skippedFresh, deferred } = selectProcessList(candidates, enrichedIds, updatedAtById, limit, forceIds);

  log(PHASE, `처리 대상(오래된 순): ${targets.length}건 · 이번 상한 ${limit < Infinity ? limit : "무제한"} · 다음 실행으로 넘김 ${deferred}건 · 30일 이내 skip ${skippedFresh}건`);

  // 세션548: failed = 받기 실패(카카오·NEIS·학교알리미)·upsert 오류. 옛 코드는 이것을 skipped 로 세
  // rpt.fail 0 · exit 0 이었다 — 전량 실패해도 "건너뜀"으로 보였다.
  let updated = 0, skipped = 0, failed = 0;
  const rpt = createReporter(PHASE);  // 세션 327: graceful shutdown 등록 (SIGTERM 핸들러)
  // 카카오 단계만 센다 — NEIS·학교알리미 실패는 받기 함수가 일반 Error 로 바꿔 던져 연결 실패로 안 세진다
  // (세면 같은 지역 단지가 몰려 실패할 때 회차가 매번 앞에서 멈춰 뒤가 굶는다).
  const breaker = createConnectionBreaker(KAKAO_CONN_FAIL_LIMIT);

  for (let i = 0; i < targets.length; i++) {
    if (rpt.interrupted()) break;  // 세션 327: graceful shutdown (SIGTERM 받으면 다음 단지 처리 전 중단)
    if (breaker.tripped()) break;
    const apt = targets[i];

    // 세션 338: NEIS 보강 완료 + 30일 이내 단지 skip
    if (enrichedIds.has(apt.id)) {
      skipped++;
      continue;
    }

    try {
      // 1단계: Kakao Places 검색 (기존)
      const elem = await searchKakao(apt.lat, apt.lng, "초등학교", 1000);
      await sleep(100);
      const middle = await searchKakao(apt.lat, apt.lng, "중학교", 2000);
      await sleep(100);
      const high = await searchKakao(apt.lat, apt.lng, "고등학교", 2000);
      breaker.success();
      await sleep(100);

      // 2단계: nearby_schools 생성 + NEIS 보강
      // 세션567: 초등만 isElementarySchoolDoc(이름+분류) — 분교장을 포함하고 개교 예정을
      // 제외한다. 중·고는 기존 이름 화이트리스트(isSchoolPlace) 그대로 유지한다.
      /** @type {Array<Record<string, any>>} */
      let nearbySchools = [
        ...elem.filter(/** @param {Record<string, any>} s */ (s) => isElementarySchoolDoc(s)).map(/** @param {Record<string, any>} s */ (s) => ({ name: s.place_name, type: "초", distance: Math.round(Number(s.distance)) })),
        ...middle.filter(/** @param {Record<string, any>} s */ (s) => isSchoolPlace(s.place_name)).map(/** @param {Record<string, any>} s */ (s) => ({ name: s.place_name, type: "중", distance: Math.round(Number(s.distance)) })),
        ...high.filter(/** @param {Record<string, any>} s */ (s) => isSchoolPlace(s.place_name)).map(/** @param {Record<string, any>} s */ (s) => ({ name: s.place_name, type: "고", distance: Math.round(Number(s.distance)) })),
      ].sort((a, b) => a.distance - b.distance);

      nearbySchools = await enrichWithNeis(nearbySchools);

      // 3단계: 학교알리미 학생수 보강
      const sggCode = (apt.bjd_code && apt.bjd_code.length >= 5)
        ? apt.bjd_code.slice(0, 5)
        : getLawdCd(apt.region, apt.gu);
      const sidoCode = sggCode ? sggCode.slice(0, 2) : null;
      nearbySchools = await enrichWithStudents(nearbySchools, sidoCode, sggCode);

      // 4단계: 점수 계산 (NEIS + 학교알리미 보강 반영)
      const enrichedHigh = nearbySchools.filter(s => s.type === "고");
      const score = calcScore(
        nearbySchools.filter(s => s.type === "초"),
        nearbySchools.filter(s => s.type === "중"),
        enrichedHigh,
        nearbySchools,
      );
      const grade = gradeFromScore(score);

      const row = {
        apartment_id: apt.id,
        school_score: score,
        school_grade: grade,
        nearby_schools: nearbySchools,
        updated_at: new Date().toISOString(),
      };

      if (dryRun) {
        log(PHASE, `  [DRY] ${apt.name}: 점수${score}(${grade}) 초${elem.length} 중${middle.length} 고${high.length}`);
        // 세션567: --ids 지정 단지는 옛 값을 함께 찍는다 — 초등 목록(이름·거리)과
        // school_score/school_grade 옛→새를 눈으로 대조할 수 있게.
        if (forceIds.has(apt.id)) {
          const old = oldById.get(apt.id);
          const oldElem = Array.isArray(old?.nearby_schools) ? old.nearby_schools.filter(/** @param {Record<string, any>} s */ (s) => s?.type === "초") : [];
          const newElem = nearbySchools.filter(s => s.type === "초");
          const fmt = /** @param {Array<Record<string, any>>} arr */ (arr) => arr.length === 0 ? "(없음)" : arr.map(s => `${s.name}(${s.distance}m${s.schoolType ? `,${s.schoolType}` : ""})`).join(" · ");
          log(PHASE, `    [DRY --ids] ${apt.id} 초등 옛: ${fmt(oldElem)}`);
          log(PHASE, `    [DRY --ids] ${apt.id} 초등 새: ${fmt(newElem)}`);
          log(PHASE, `    [DRY --ids] ${apt.id} school_score/grade 옛: ${old?.school_score ?? "(없음)"}${old?.school_grade ? `(${old.school_grade})` : ""} → 새: ${score}(${grade})`);
        }
        updated++;
        continue;
      }

      const { error: uErr } = await sb.from("schools").upsert([row], { onConflict: "apartment_id" });
      if (uErr) { logError(PHASE, `${apt.name}: ${uErr.message}`); failed++; }
      else updated++;
    } catch (err) {
      // 받기 실패면 여기로 온다 — upsert 를 안 했으니 옛 값·updated_at 그대로(다음 회차가 다시 본다).
      logError(PHASE, `${apt.name}: ${err instanceof Error ? err.message : String(err)}`);
      failed++;
      breaker.failure(err);
    }

    if ((i + 1) % 100 === 0) log(PHASE, `진행: ${i + 1}/${targets.length} (갱신 ${updated} skip ${skipped} 실패 ${failed})`);
  }

  log(PHASE, `\n=== 완료: 갱신 ${updated}, 건너뜀 ${skipped}, 실패 ${failed} ===`);
  if (NEIS_KEY) log(PHASE, `NEIS API 호출: ${neisApiCalls}건, schoolInfo 캐시: ${neisCache.size}건, classInfo 캐시: ${classCache.size}건`);
  if (NEIS_KEY) log(PHASE, `분교장 NEIS 매칭 ${neisBranchMatched} · 분교장 미매칭 ${neisBranchUnmatched}`);
  if (SCHOOLINFO_KEY) log(PHASE, `학교알리미 API 호출: ${schoolInfoApiCalls}건, 지역 캐시: ${studentCache.size}건`);

  if (!dryRun && NEIS_KEY) await recordApiQuota(PHASE, "NEIS_KEY", neisApiCalls);
  if (!dryRun && SCHOOLINFO_KEY) await recordApiQuota(PHASE, "SCHOOLINFO_KEY", schoolInfoApiCalls);
  rpt.success(updated);
  rpt.skip(skipped);
  rpt.fail(failed);
  const stopped = breaker.tripped(targets.length - updated - skipped - failed);
  if (stopped) logError(PHASE, stopped);
  const result = { ...rpt.summary(), errorMessage: stopped };  // 세션 327: graceful 중단 시 status=partial 자동 판정
  await recordCollectorRun(PHASE, result);
  // 세션548: 실패가 있으면 exit 1. collect-schools.yml 에서는 워크플로가 빨강이 되지만, incremental
  // 워크플로의 이 단계는 continue-on-error 라 잡이 초록이고 뒤 단계도 그대로 돈다. 소수 단지 실패는
  // 감시 ⑬ 문턱(10%) 아래라 알림이 안 갈 수 있다.
  if (failed > 0) process.exit(1);
}

const argv1 = process.argv[1];
const isCLI = argv1 && import.meta.url.endsWith(argv1.replace(/\\/g, "/").split("/").pop() ?? "");
if (isCLI) main().catch(handleMainFailure);
