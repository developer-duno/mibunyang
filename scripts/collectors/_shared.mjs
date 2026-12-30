/**
 * 공유 유틸리티 — 수집 스크립트 공통 모듈
 *
 * M5d-1 (세션 193): // @ts-nocheck 제거 + 24 export 정밀 typedef 박제.
 * 의존자 42 (collectors 본체 전수). 본 모듈 typedef 가 M5d-2~4 (collectors 본체) 의 사전 조건.
 */
// @ts-check
import { readFileSync, existsSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createClient } from "@supabase/supabase-js";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(__dirname, "../..");

// ── .env 로드 ──────────────────────────────────────────────
/** @returns {void} */
export function loadEnv() {
  for (const name of [".env.local", ".env"]) {
    const p = resolve(ROOT, name);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      const k = t.slice(0, eq).trim();
      const v = t.slice(eq + 1).trim();
      if (k && !process.env[k]) process.env[k] = v;
    }
  }
}

// ── Supabase 클라이언트 (service_role — 쓰기 권한) ─────────
/** @type {import("@supabase/supabase-js").SupabaseClient | null} */
let _supabase = null;
/** @returns {import("@supabase/supabase-js").SupabaseClient} */
export function getSupabase() {
  if (_supabase) return _supabase;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL + SUPABASE_SERVICE_KEY 필요");
  _supabase = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return _supabase;
}

// ── Supabase 클라이언트 (public 스키마 — naver-estate-web 공유) ─────────────
/** @type {import("@supabase/supabase-js").SupabaseClient | null} */
let _supabaseMibunyang = null;
/** @returns {import("@supabase/supabase-js").SupabaseClient} */
export function getMibuyangSupabase() {
  if (_supabaseMibunyang) return _supabaseMibunyang;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("SUPABASE_URL + SUPABASE_SERVICE_KEY 필요");
  _supabaseMibunyang = createClient(url, key, {
    db: { schema: 'public' },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return _supabaseMibunyang;
}

// ── 로깅 ───────────────────────────────────────────────────
/**
 * @param {string} phase
 * @param {string} msg
 * @returns {void}
 */
export function log(phase, msg) {
  console.log(`[${phase}] ${msg}`);
}

/**
 * @param {string} phase
 * @param {string} msg
 * @returns {void}
 */
export function logError(phase, msg) {
  console.error(`[${phase}] ERROR: ${msg}`);
}

// ── 세마포어 (동시 실행 수 제한) ───────────────────────────
/**
 * @param {number} max
 * @returns {<T>(fn: () => Promise<T>) => Promise<T>}
 */
export function createSemaphore(max) {
  let running = 0;
  /** @type {Array<(value?: unknown) => void>} */
  const queue = [];
  return async (fn) => {
    if (running >= max) await new Promise(r => queue.push(r));
    running++;
    try { return await fn(); }
    finally { running--; if (queue.length) { const next = queue.shift(); if (next) next(); } }
  };
}

/**
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number}
 */
export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * @param {number} lat1
 * @param {number} lng1
 * @param {number} lat2
 * @param {number} lng2
 * @returns {number}
 */
export function haversineMeters(lat1, lng1, lat2, lng2) {
  return haversineKm(lat1, lng1, lat2, lng2) * 1000;
}

// ── 배치 upsert ────────────────────────────────────────────
const RATE_LIMIT_RE = /too many|rate limit/i;

/**
 * @template T
 * @param {string} table
 * @param {T[]} rows
 * @param {string} conflictCol
 * @param {number} [batchSize]
 * @param {import("@supabase/supabase-js").SupabaseClient | null} [sb]
 * @param {{ delayMs?: number; maxRetries?: number }} [opts]
 * @returns {Promise<number>}
 */
export async function upsertBatch(table, rows, conflictCol, batchSize = 500, sb = null, { delayMs = 100, maxRetries = 3 } = {}) {
  if (!rows.length) return 0;
  const client = sb ?? getSupabase();
  let inserted = 0;

  for (let i = 0; i < rows.length; i += batchSize) {
    if (i > 0 && delayMs > 0) await sleep(delayMs);

    const batch = rows.slice(i, i + batchSize);
    /** @type {{ message?: string } | null} */
    let error = null;

    // 429 재시도 루프
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const res = await /** @type {any} */ (client.from(table))
        .upsert(batch, { onConflict: conflictCol, ignoreDuplicates: false });
      error = res.error;

      if (!error) { inserted += batch.length; break; }

      if (RATE_LIMIT_RE.test(error.message ?? "")) {
        const wait = (attempt + 1) ** 2 * 1000;
        log(table, `429 감지 — ${wait}ms 대기 후 재시도 (${attempt + 1}/${maxRetries})`);
        await sleep(wait);
        continue;
      }
      break; // 비-429 에러는 개별 재시도로
    }

    if (error && !RATE_LIMIT_RE.test(error.message ?? "")) {
      logError(table, `배치 ${i}~${i + batch.length}: ${error.message}`);
      let retryOk = 0, retryFail = 0;
      for (const row of batch) {
        if (retryOk + retryFail > 0) await sleep(50);
        const { error: e2 } = await /** @type {any} */ (client.from(table))
          .upsert([row], { onConflict: conflictCol, ignoreDuplicates: false });
        if (!e2) { inserted++; retryOk++; }
        else retryFail++;
      }
      log(table, `  개별 재시도: ${retryOk}/${batch.length} 성공, ${retryFail}건 실패`);
    }
  }

  log(table, `${inserted}/${rows.length}건 upsert`);
  return inserted;
}

// ── 청약홈(odcloud) 전수 목록 한 쪽 판정 ─────────────────────
/**
 * 청약홈 전수 목록의 한 쪽을 받아 행과 「끝났나」를 준다. 덜 받은 채 끝나면 **던진다**.
 * 2026-12-23 00:17 회차는 창구가 HTTP 200 + 0건(전체 0)을 줬는데 「새 공고 없음」으로 success 가 됐다 — 두 시간 전엔 1787건(그집얼마 세션570).
 * 과거 공고까지 다 주는 목록이라 0건은 정상일 수 없다. ⚠️ 날짜 등으로 거른 조회에는 쓰지 않는다(0건이 정상일 수 있다).
 * @template T
 * @param {{ data?: T[]; totalCount?: number } | null} json 응답 본문(perPage 1000)
 * @param {number} got 앞 쪽까지 받은 수
 * @param {string} op 오류 글에 적을 창구 이름
 * @returns {{ data: T[]; done: boolean }}
 */
export function takeOdcloudPage(json, got, op) {
  const data = json?.data;
  if (!Array.isArray(data)) throw new Error(`청약홈 응답에 data 목록이 없음 (${op})`);
  const sum = got + data.length;
  const total = Number(json?.totalCount ?? NaN); // 전체 수가 없으면 다 받았는지 알 수 없다 → 아래에서 던진다
  const done = sum >= total || data.length < 1000;
  if (done && (sum === 0 || !(sum >= total))) throw new Error(`청약홈 응답이 모자람 — 받은 ${sum}건 / 전체 ${json?.totalCount}건 (${op})`);
  return { data, done };
}

// ── API 호출 (재시도 포함) ──────────────────────────────────
/**
 * 429 의 Retry-After 를 따르되 한 번에 이만큼까지만 기다린다. 여러 수집기(fetchWithRetry 를 쓰는 곳 약 30곳)가 같이 쓰는 함수라
 * 상대가 120초를 주면 한 곳에서 360초(3번) 멈춰 회차 시간 한도를 먹는다(그집얼마 세션554 검사 #931).
 */
export const RETRY_AFTER_MAX_MS = 60_000;

// 시그니처 유지: fetchWithRetry(url, options?, retries?)
/**
 * @param {string} url
 * @param {RequestInit} [options]
 * @param {number} [retries]
 * @returns {Promise<Response>}
 */
export async function fetchWithRetry(url, options = {}, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      // 세션 496: 호출자가 signal 을 넘겼으면 그걸 존중한다. 예전엔 `AbortSignal.timeout(30000)`
      // 이 무조건 options.signal 을 덮어써 호출자가 준 더 짧은 timeout(예: transport-tago 의
      // 15000ms)이 조용히 무시됐다. 호출자 미지정(undefined/null) 시에만 30초 기본값을 쓴다 —
      // 46개 수집기가 공유하는 기본 동작은 이 분기로 그대로 유지된다.
      const res = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(30000) });
      if (res.ok) return res;

      if (res.status === 429) {
        // Rate limit — Retry-After 헤더 우선(상한 RETRY_AFTER_MAX_MS), 없으면 지수 백오프
        const retryAfter = parseInt(res.headers.get("Retry-After") || "0", 10);
        const delay = retryAfter > 0 ? Math.min(retryAfter * 1000, RETRY_AFTER_MAX_MS) : (i + 1) ** 2 * 1000;
        await new Promise(r => setTimeout(r, delay));
        continue;
      }
      if (res.status === 500 || res.status === 503) {
        // 서버 에러 — 지수 백오프 후 재시도
        await new Promise(r => setTimeout(r, (i + 1) ** 2 * 1000));
        continue;
      }
      // 4xx (429 제외) — 재시도 의미 없음
      if (i === retries - 1) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (i === retries - 1) throw err;
      await new Promise(r => setTimeout(r, (i + 1) ** 2 * 1000));
    }
  }
  throw new Error(`fetchWithRetry: ${retries}회 재시도 소진`);
}

/** 교통 다시 받기가 「있던 것이 없음으로」 바뀐 단지가 너무 많아 저장을 막은 회차의 error_message 머리말 — 감시 ⑬ 이 이 상수로 읽는다(그집얼마 세션553). */
export const TRANSPORT_GONE_BLOCKED = "TRANSPORT_GONE";

// ── 카카오 연결 차단기 (그집얼마 세션552) ──────────────────────────
// 사건 2026-12-11: GitHub 실행기에서 카카오에 연결이 안 되는 날, 단지마다 재시도 3회(약 36초)를 끝까지 헛기다려
// infra 800곳 96분 · schools 는 잡 한도 240분에 잘려 기록도 못 남겼다 → 연속으로 연결이 안 되면 회차를 멈춘다.
/** 멈춘 회차의 error_message 머리말 — 감시 ⑬(monitor-collectors checkLocalFailures)이 이 상수로 읽는다. */
export const KAKAO_CONN_BREAKER = "KAKAO_CONN_BREAKER";
/** 연속 실패가 이만큼 이어져야 걸린다 — 즉시 거절·DNS 실패는 한 곳이 약 5초라, 개수만 보면 12초 끊김에도 회차가 멈춘다. */
export const KAKAO_CONN_MIN_MS = 60_000;

/**
 * 응답이 아예 안 온 실패인가 — `fetch failed`(연결 실패)·시간 초과만 참.
 * 429·5xx 재시도 소진 · HTTP 4xx · 응답 모양 깨짐 · DB 오류는 거짓(그쪽은 응답이 왔다).
 * @param {unknown} err
 * @returns {boolean}
 */
export function isConnectionFailure(err) {
  if (!(err instanceof Error)) return false;
  return (err.name === "TypeError" && err.message === "fetch failed") || err.name === "TimeoutError" || err.name === "AbortError";
}

/**
 * 카카오 연결 실패가 `limit` 곳 이상 연속이고 그 연속이 `KAKAO_CONN_MIN_MS` 이상 이어졌으면 걸리는 차단기.
 * 시각 = `failure()` 가 불린 때(재시도가 끝난 때). 한번 걸리면 뒤늦은 성공으로 안 풀린다.
 * 연결 실패가 아닌 오류는 세지도, 0 으로 되돌리지도 않는다.
 * @param {number} limit
 * @returns {{ success: () => void, failure: (err: unknown) => void, tripped: (left?: number) => string | null }}
 *   tripped(left) = 걸렸으면 error_message 에 쓸 사유 글(left = 안 한 단지 수), 아니면 null
 */
export function createConnectionBreaker(limit) {
  let streak = 0;
  /** @type {number | null} */
  let firstAt = null; // 이번 연속의 첫 실패 시각
  /** @type {{ streak: number, message: string } | null} */
  let stop = null; // 걸린 순간의 연속 수·오류 글 — null 이면 안 걸림
  return {
    success() { streak = 0; firstAt = null; },
    failure(err) {
      if (!isConnectionFailure(err)) return;
      const now = Date.now();
      firstAt ??= now;
      streak++;
      if (streak >= limit && now - firstAt >= KAKAO_CONN_MIN_MS) stop ??= { streak, message: /** @type {Error} */ (err).message };
    },
    tripped(left = 0) {
      return stop == null ? null : `${KAKAO_CONN_BREAKER} 카카오 연결 실패 연속 ${stop.streak}곳 — 남은 ${left}곳 안 함 (${stop.message})`;
    },
  };
}

/**
 * 카카오 응답 모양 검사(세션681 · infra·schools·transport 가 같이 쓴다 — 그집얼마 세션553). `meta` 가 객체가 아니거나 `documents` 가 배열이 아니면 던진다 —
 * 모양이 깨진 응답(한도·장애 의심)을 「0건」으로 덮어쓰지 않게(그 단지는 실패 → 옛 값 유지).
 * 정상 0건(`documents: []`, `meta.total_count: 0`)은 그대로 통과.
 * @param {unknown} data
 * @param {string} what 오류 문구에 넣을 질의(키워드·카테고리 코드)
 * @returns {{ documents: any[], meta: { total_count?: number, is_end?: boolean } }}
 */
export function assertKakaoShape(data, what) {
  const d = /** @type {Record<string, unknown> | null} */ (data && typeof data === "object" ? data : null);
  if (!d || !d.meta || typeof d.meta !== "object" || Array.isArray(d.meta) || !Array.isArray(d.documents)) {
    throw new Error(`카카오 응답 모양 깨짐 (${what}): meta·documents 없음 — 한도·장애 의심`);
  }
  return /** @type {any} */ (d);
}

// ── 지역 매핑 ──────────────────────────────────────────────
/** @type {import("../types.ts").RegionMap} */
export const REGION_MAP = {
  // 약칭 (KOSIS API 등에서 약칭으로 반환)
  "서울": "서울", "부산": "부산", "대구": "대구", "인천": "인천",
  "광주": "광주", "대전": "대전", "울산": "울산", "세종": "세종",
  "경기": "경기", "강원": "강원", "충북": "충북", "충남": "충남",
  "전북": "전북", "전남": "전남", "경북": "경북", "경남": "경남", "제주": "제주",
  // 정식명
  "서울특별시": "서울", "부산광역시": "부산", "대구광역시": "대구",
  "인천광역시": "인천", "광주광역시": "광주", "대전광역시": "대전",
  "울산광역시": "울산", "세종특별자치시": "세종", "경기도": "경기",
  "강원특별자치도": "강원", "강원도": "강원",
  "충청북도": "충북", "충청남도": "충남",
  "전북특별자치도": "전북", "전라북도": "전북", "전라남도": "전남",
  "경상북도": "경북", "경상남도": "경남",
  "제주특별자치도": "제주", "제주도": "제주",
};

/** @type {readonly string[]} */
export const VALID_REGIONS = [
  "서울","부산","대구","인천","광주","대전","울산","세종",
  "경기","강원","충북","충남","전북","전남","경북","경남","제주"
];

// ── 법정동코드 매핑 ────────────────────────────────────────
/** @type {import("../types.ts").RegionMap} */
// ⚠️ 광주·전남은 **2026-07-01 전남광주통합특별시 출범**으로 둘 다 접두 "12" 를 쓴다(옛 29·46 폐지).
//    즉 이 표는 더 이상 단사(單射)가 아니다 — **접두 → 지역 역변환은 모호**하다.
//    역변환이 필요한 자리는 `migration.mjs` 의 `C1_TO_REGION`(명시 항목 + "12" 배제)을 참조할 것.
export const REGION_LAWD_PREFIX = {
  "서울": "11", "부산": "26", "대구": "27", "인천": "28",
  "광주": "12", "대전": "30", "울산": "31", "세종": "36",
  "경기": "41", "강원": "42", "충북": "43", "충남": "44",
  "전북": "45", "전남": "12", "경북": "47", "경남": "48", "제주": "50",
};

// 구/군 → 법정동코드 5자리 (region별 중첩 구조 — 중구/서구/동구 등 동명이구 해소)
/** @type {import("../types.ts").GuLawdMap} */
export const GU_LAWD_MAP = {
  "서울": {
    "종로구": "11110", "중구": "11140", "용산구": "11170", "성동구": "11200", "광진구": "11215",
    "동대문구": "11230", "중랑구": "11260", "성북구": "11290", "강북구": "11305", "도봉구": "11320",
    "노원구": "11350", "은평구": "11380", "서대문구": "11410", "마포구": "11440", "양천구": "11470",
    "강서구": "11500", "구로구": "11530", "금천구": "11545", "영등포구": "11560", "동작구": "11590",
    "관악구": "11620", "서초구": "11650", "강남구": "11680", "송파구": "11710", "강동구": "11740",
  },
  "부산": {
    "중구": "26110", "서구": "26140", "동구": "26170", "영도구": "26200", "부산진구": "26230",
    "동래구": "26260", "남구": "26290", "북구": "26320", "해운대구": "26350", "사하구": "26380",
    "금정구": "26410", "강서구": "26440", "연제구": "26470", "수영구": "26500", "사상구": "26530",
    "기장군": "26710",
  },
  // ⚠️ 인천 2026-07-01 개편 — 중구·동구 → 제물포구·영종구, 서구 → 서해구·검단구(세션546).
  //    새 4구는 **쪼갠 것**이라 옛 구와 1:1 이 아니다(좌표로 다시 판정해야 한다).
  //    옛 3항목은 **지우지 않는다** — 지우면 `getLawdCd` 의 전 지역 폴백이 "중구"에 서울 11140,
  //    "동구"에 부산 26170 을 조용히 돌려준다(실측). 대신 `RETIRED_GU` 로 null 을 반환시킨다.
  //    출처 = 국토부 실거래가 raw(202605·202608: 28110/28120/28140/28260 전부 0건, 새 코드만 응답)
  //         + 행안부 인구 lv=2 202607 + 카카오 coord2regioncode 새 법정동코드. 2026-09-11 실측.
  //    동구 "28120" 은 개편과 무관하게 **처음부터 틀린 값**이었다(실제 28140) — 은퇴하더라도 바로잡는다.
  "인천": {
    "중구": "28110", "동구": "28140", "미추홀구": "28177", "연수구": "28185", "남동구": "28200",
    "부평구": "28237", "계양구": "28245", "서구": "28260", "강화군": "28710", "옹진군": "28720",
    "제물포구": "28125", "영종구": "28155", "서해구": "28275", "검단구": "28290",
  },
  // 경기 통합시 — 수원/성남/안양/부천/안산/고양/용인은 "시 단위"(41110/41130/41170/41190/41270/41280/41460) 가 MOLIT 미지원. 하위 구 복합 gu 를 추가. 기존 단일 키는 parseAddress/레거시 호환 위해 유지하되, 실제 MOLIT 호출은 복합 gu 경로만 성공.
  "경기": {
    "수원시": "41110",
    "수원시 장안구": "41111", "수원시 권선구": "41113",
    "수원시 팔달구": "41115", "수원시 영통구": "41117",
    "성남시": "41130",
    "성남시 수정구": "41131", "성남시 중원구": "41133", "성남시 분당구": "41135",
    "안양시": "41170",
    "안양시 만안구": "41171", "안양시 동안구": "41173",
    "안산시": "41270",
    "안산시 상록구": "41271", "안산시 단원구": "41273",
    "고양시": "41280",
    "고양시 덕양구": "41281", "고양시 일산동구": "41285", "고양시 일산서구": "41287",
    "용인시": "41460",
    "용인시 처인구": "41461", "용인시 기흥구": "41463", "용인시 수지구": "41465",
    "부천시": "41190",
    "부천시 원미구": "41192", "부천시 소사구": "41194", "부천시 오정구": "41196",
    "의정부시": "41150", "광명시": "41210", "평택시": "41220", "동두천시": "41250",
    "과천시": "41290", "구리시": "41310", "남양주시": "41360", "오산시": "41370", "시흥시": "41390",
    "군포시": "41410", "의왕시": "41430", "하남시": "41450", "파주시": "41480",
    "이천시": "41500", "안성시": "41550", "김포시": "41570", "화성시": "41591", "광주시": "41610",
    "양주시": "41630", "포천시": "41650", "여주시": "41670",
    "연천군": "41800", "가평군": "41820", "양평군": "41830",
  },
  "대구": {
    "중구": "27110", "동구": "27140", "서구": "27170", "남구": "27200", "북구": "27230",
    "수성구": "27260", "달서구": "27290", "달성군": "27710",
  },
  "대전": {
    "동구": "30110", "중구": "30140", "서구": "30170", "유성구": "30200", "대덕구": "30230",
  },
  // 2026-07-01 전남광주통합특별시 출범 — LAWD_CD 29→12 개편.
  // 검증 = 카카오 coord2regioncode + 실거래가 API 202608/202604 교차검증 2026-09-10.
  "광주": {
    "동구": "12210", "서구": "12240", "남구": "12270", "북구": "12300", "광산구": "12330",
  },
  "울산": {
    "중구": "31110", "남구": "31140", "동구": "31170", "북구": "31200", "울주군": "31710",
  },
  "세종": {
    "세종시": "36110",
  },
  // 강원특별자치도 (2023-06-11 출범) 이후 LAWD_CD 42→51 개편
  "강원": {
    "춘천시": "51110", "원주시": "51130", "강릉시": "51150", "동해시": "51170",
    "태백시": "51190", "속초시": "51210", "삼척시": "51230",
    "홍천군": "51720", "횡성군": "51730", "영월군": "51750", "평창군": "51760",
    "정선군": "51770", "철원군": "51780", "화천군": "51790", "양구군": "51800",
    "인제군": "51810", "고성군": "51820", "양양군": "51830",
  },
  // 청주시는 2014 통합 이후 4구(상당/서원/흥덕/청원)만 유효. "청주시" 단일 코드는 MOLIT 미지원.
  "충북": {
    "청주시 상당구": "43111", "청주시 서원구": "43112",
    "청주시 흥덕구": "43113", "청주시 청원구": "43114",
    "충주시": "43130", "제천시": "43150",
    "보은군": "43720", "옥천군": "43730", "영동군": "43740", "증평군": "43745",
    "진천군": "43750", "괴산군": "43760", "음성군": "43770", "단양군": "43800",
  },
  // 천안시는 2008 분구 이후 동남/서북 2구만 유효. "천안시" 단일 코드는 MOLIT 미지원.
  "충남": {
    "천안시 동남구": "44131", "천안시 서북구": "44133",
    "공주시": "44150", "보령시": "44180", "아산시": "44200",
    "서산시": "44210", "논산시": "44230", "계룡시": "44250", "당진시": "44270",
    "금산군": "44710", "부여군": "44760", "서천군": "44770", "청양군": "44790",
    "홍성군": "44800", "예산군": "44810", "태안군": "44825",
  },
  // 전북특별자치도 (2024-01-18 출범) 이후 LAWD_CD 45→52 개편. 전주시는 완산/덕진 구 단위만 유효.
  "전북": {
    "전주시 완산구": "52111", "전주시 덕진구": "52113",
    "군산시": "52130", "익산시": "52140", "정읍시": "52180",
    "남원시": "52190", "김제시": "52210",
    "완주군": "52710", "진안군": "52720", "무주군": "52730", "장수군": "52740",
    "임실군": "52750", "순창군": "52770", "고창군": "52790", "부안군": "52800",
  },
  // 2026-07-01 전남광주통합특별시 출범 — LAWD_CD 46→12 개편.
  // 검증 = 카카오 coord2regioncode + 실거래가 API 202608/202604 교차검증 2026-09-10.
  "전남": {
    "목포시": "12110", "여수시": "12130", "순천시": "12150", "나주시": "12170",
    "광양시": "12190",
    "담양군": "12710", "곡성군": "12720", "구례군": "12730", "고흥군": "12740",
    "보성군": "12750", "화순군": "12760", "장흥군": "12770", "강진군": "12780",
    "해남군": "12790", "영암군": "12800", "무안군": "12810", "함평군": "12820",
    "영광군": "12830", "장성군": "12840", "완도군": "12850", "진도군": "12860",
    "신안군": "12870",
  },
  // 포항시는 1995 분구 이후 남구/북구 2구만 유효. "포항시" 단일 코드는 MOLIT 미지원.
  "경북": {
    "포항시 남구": "47111", "포항시 북구": "47113",
    "경주시": "47130", "김천시": "47150", "안동시": "47170",
    "구미시": "47190", "영주시": "47210", "영천시": "47230", "상주시": "47250",
    "문경시": "47280", "경산시": "47290",
    "군위군": "47720", "의성군": "47730", "청송군": "47750", "영양군": "47760",
    "영덕군": "47770", "청도군": "47820", "고령군": "47830", "성주군": "47840",
    "칠곡군": "47850", "예천군": "47900", "봉화군": "47920", "울진군": "47930",
    "울릉군": "47940",
  },
  // 창원시는 2010 통합 이후 5구(의창/성산/마산합포/마산회원/진해)만 유효. "창원시" 단일 코드는 MOLIT 미지원.
  "경남": {
    "창원시 의창구": "48121", "창원시 성산구": "48123",
    "창원시 마산합포구": "48125", "창원시 마산회원구": "48127",
    "창원시 진해구": "48129",
    "진주시": "48170", "통영시": "48220", "사천시": "48240",
    "김해시": "48250", "밀양시": "48270", "거제시": "48310", "양산시": "48330",
    "의령군": "48720", "함안군": "48730", "창녕군": "48740", "고성군": "48820",
    "남해군": "48840", "하동군": "48850", "산청군": "48860", "함양군": "48870",
    "거창군": "48880", "합천군": "48890",
  },
  "제주": {
    "제주시": "50110", "서귀포시": "50130",
  },
};

// ── 은퇴 시군구 (개편으로 없어졌지만 표에서 지우면 안 되는 이름) ──
/**
 * 개편으로 **없어진** 시군구 이름. 코드는 남아 있어도 그 이름으로는 외부 API 를 부르면 안 된다.
 *
 * ⚠️ 그냥 `GU_LAWD_MAP` 에서 지우면 더 나빠진다 — `getLawdCd` 의 마지막 폴백이 **전 지역을 순회**해
 * 동명 구를 찾으므로 `getLawdCd("인천","중구")` 가 **서울 11140**, `("인천","동구")` 가 부산 26170,
 * `("인천","서구")` 가 부산 26140 을 조용히 돌려준다(세션546 독립 검토 실증). 그 코드로 실거래가를
 * 부르면 **에러 없이 남의 지역 거래**가 인천 단지에 붙는다.
 *
 * 그래서 이름은 남기고(코드값도 바로잡아 둔 채) 여기 등재해 `getLawdCd` 가 **null** 을 주게 한다.
 * null = "코드 없음" 이고, 소비처들은 이미 그걸 skip 으로 다룬다
 * (`collect-trades.mjs` 는 로그 후 continue · `collect-data.mjs` 는 continue · `schools-neis.mjs` 는
 * `enrichWithStudents` 가 sggCode 없으면 그대로 반환).
 *
 * 인천 개편(2026-07-01): 중구·동구 → 제물포구·영종구 / 서구 → 서해구·검단구.
 * @type {Record<string, Set<string>>}
 */
export const RETIRED_GU = {
  "인천": new Set(["중구", "동구", "서구"]),
};

// ── 전남광주통합특별시 (2026-07-01 출범) ───────────────────────

/**
 * **통합 시도 판정의 정본** — 두 시도가 한 이름을 쓰는 시도를 알아본다.
 *
 * ⚠️ 이 상수를 **복사하지 마라.** 세션549~556 동안 `_kakao-poi.mjs` 에 같은 패턴의 사본이
 * 있었고, 한쪽만 고치면 "여기서 통합으로 보내 놓고 저쪽이 못 갈라 전 지역 거부" 또는
 * "여기서 안 보내 `startsWith` 로 샘" 이 된다. 세션556 에 한 자리로 모았다.
 *
 * ⚠️ 이름을 **열거하지 않는다** — 표기가 한 글자만 달라도("전남광주특별시") 새어 나간다
 * ([[admin-district-code-reform]] §3 "모호하면 포기" 원칙). 접두만 본다.
 *
 * ⚠️ 세션567: `/^전남광주통합/` 로는 KOSIS `C1_NM: "전남광주"`(통합 접두어 없이 줄여 옴)를
 * 못 잡았다 — 광주·전남 105곳이 KOSIS 미분양 채움에서 통째로 건너뛰어졌다. 접두를
 * `/^전남광주/` 로 넓혔다(전남광주통합특별시·전남광주특별시·전남광주 전부 포함).
 */
export const MERGED_SIDO_RE = /^전남광주/;

/**
 * 옛 시군구 5자리 → 새 5자리. 광주 5구(29→12) + 전남 22 시군(46→12) = 27항목.
 *
 * 값 집합은 위 `GU_LAWD_MAP["광주"]`·`["전남"]` 과 **정확히 같아야 한다**
 * (`_shared.test.mjs` 가 양방향 정합을 단언). 데이터 재매핑
 * (`scripts/remap-jeonnam-gwangju-codes.mjs`)이 `apartments.bjd_code` 앞 5자리를 이 표로 옮긴다.
 *
 * @type {Record<string, string>}
 */
export const JEONNAM_GWANGJU_SGG_OLD_TO_NEW = {
  // 광주광역시 5구
  "29110": "12210", "29140": "12240", "29155": "12270", "29170": "12300", "29200": "12330",
  // 전라남도 5시
  "46110": "12110", "46130": "12130", "46150": "12150", "46170": "12170", "46230": "12190",
  // 전라남도 17군
  "46710": "12710", "46720": "12720", "46730": "12730", "46770": "12740",
  "46780": "12750", "46790": "12760", "46800": "12770", "46810": "12780",
  "46820": "12790", "46830": "12800", "46840": "12810", "46860": "12820",
  "46870": "12830", "46880": "12840", "46890": "12850", "46900": "12860",
  "46910": "12870",
};

/**
 * 통합 시도 안에서 **광주 쪽**을 가르는 자치구 이름 5개.
 * @type {Set<string>}
 */
export const GWANGJU_GU_NAMES = new Set(["동구", "서구", "남구", "북구", "광산구"]);

/**
 * 시도 원문(+ 시군구)을 우리 17지역 약칭으로 옮긴다.
 *
 * ⚠️ `REGION_MAP` 에 `"전남광주통합특별시"` 를 **넣지 않는다** — 그 표는 시도명 하나에 약칭
 * 하나를 주는 단일값 표라, 통합 이름을 넣는 순간 27 시군구 전부가 어느 한쪽으로 오라벨된다.
 * 통합 시도는 **시군구 이름으로만** 갈 수 있으므로 이 헬퍼가 그 판정을 독점한다.
 *
 * ⚠️ 판정은 **명단 대조**다 — "광주 5구가 아니면 전남" 같은 else 폴백을 쓰지 않는다.
 * 실제로 들어오는 둘째 토큰에는 시군구가 아닌 것이 섞인다("첨단3지구"·"A7블록" 같은
 * 지구·블록 표기). else 폴백이면 그것들이 전부 **전남으로 오라벨**되고, 더 나쁘게는
 * 호출자의 폴백 경로(`collect-applyhome-seed.mjs` 의 AREA_CODE_REGION)가 "이미 지역을
 * 구했다" 고 착각해 **꺼지지도 않는다**. 못 가르면 null 을 주고 호출자가 처리하게 둔다.
 *
 * @param {string | null | undefined} sidoFull 시도 원문("전라남도"·"전남광주통합특별시"·"광주" …)
 * @param {string | null | undefined} [gu] 시군구 표기("순천시"·"북구"·"용인시 처인구" …)
 * @returns {string | null} 17지역 약칭, 못 가르면 null
 */
export function resolveRegionName(sidoFull, gu = null) {
  if (!sidoFull) return null;
  const direct = REGION_MAP[sidoFull];
  if (direct) return direct;
  if (!MERGED_SIDO_RE.test(sidoFull)) return null;
  // 통합 시도 — 시군구 첫 공백 토큰을 **양쪽 명단에 대조**한다("북구" → 광주 / "순천시" → 전남).
  const head = String(gu ?? "").trim().split(/\s+/)[0] ?? "";
  if (!head) return null; // 시도 단위 합계행은 못 가른다 — 호출자가 처리
  if (GWANGJU_GU_NAMES.has(head)) return "광주";
  // 전남 22 시군은 GU_LAWD_MAP 을 참조한다 — 이름표를 코드에 복사하지 않는다.
  if (Object.prototype.hasOwnProperty.call(GU_LAWD_MAP["전남"], head)) return "전남";
  return null; // 시군구가 아닌 토큰(지구·블록 등) — 조용히 한쪽에 붙이지 않는다
}

/**
 * **시도 단위 합계만 주는 KOSIS 표**(C2_NM 이 시군구가 아니거나 없는 표)에서
 * `resolveRegionName` 을 쓸 때의 집계기. 통합 시도("전남광주")가 왔는데 시군구로
 * 못 가르는 행(= 시도 합계 그 자체)과, 그 밖의 알 수 없는 C1_NM 을 각각 세어
 * 루프가 끝난 뒤 **한 번**(행마다가 아니라) 로그로 남긴다(세션568).
 *
 * 시군구(C2_NM) 단위 데이터가 있는 표는 `resolveRegionName(c1, c2)` 를 직접 쓴다
 * (예: `collect-unsold-kosis.mjs`) — 이 도우미는 "가를 수 없는" 표 전용이다.
 *
 * @returns {{
 *   resolve: (c1NmOrNull: string | null | undefined) => string | null,
 *   summary: () => RegionResolutionSummary,
 * }}
 */
export function createRegionResolutionTracker() {
  let unmergeable = 0; // 통합 시도인데 시도 단위 합계라 못 가름
  /** @type {Map<string, number>} */
  const unknownNames = new Map(); // REGION_MAP 에도 없고 통합 시도도 아닌 이름
  return {
    resolve(c1NmOrNull) {
      const c1 = c1NmOrNull ?? "";
      const region = REGION_MAP[c1] ?? resolveRegionName(c1);
      if (region) return region;
      if (MERGED_SIDO_RE.test(c1)) {
        unmergeable++;
      } else if (c1) {
        unknownNames.set(c1, (unknownNames.get(c1) ?? 0) + 1);
      }
      return null;
    },
    summary() {
      return {
        unmergeable,
        unknown: [...unknownNames.values()].reduce((a, b) => a + b, 0),
        unknownNames: [...unknownNames.keys()],
        unknownCounts: Object.fromEntries(unknownNames), // 이름별 행 수 — 마커가 집계 라벨을 빼고 셀 때 쓴다(세션569)
      };
    },
  };
}

/**
 * @typedef {{ unmergeable: number, unknown: number, unknownNames: string[], unknownCounts: Record<string, number> }} RegionResolutionSummary
 */

/**
 * `collector_runs.error_message` 에 남기는 "시도 이름 못 맞춤" 마커의 머리말(세션569).
 * 수집기(`formatRegionUnresolved`)와 감시(`monitor-collectors.mjs checkRegionUnresolved`)가
 * **이 상수 하나**를 같이 쓴다 — 한쪽만 바꾸면 기록은 되는데 감시가 못 읽는다.
 */
export const REGION_UNRESOLVED_MARKER = "REGION_UNRESOLVED";

/**
 * KOSIS 시도 단위 표가 **매 회차 정상적으로** 주는 집계 행 이름 — 시도가 아니라서
 * 원래 버리는 행이다(2026-09-24 세션568 원문 실측: market-stats 표 = 전국·수도권·기타지방·
 * 5대광역시 및 세종특별자치시 / 주택보급률 표 = 전국·수도권·지방). 이것까지 마커에 넣으면
 * 매 회차 경보가 울려 감시가 무뎌지므로 **마커·감시에서만** 뺀다(tracker 로그에는 그대로 남는다).
 * ⚠️ 여기에 이름을 더하면 그 이름은 영영 경보가 안 난다 — 통합 시도 표기("전남광주…")는
 *    절대 넣지 않는다(시험이 막는다).
 */
export const KOSIS_AGGREGATE_LABELS = new Set(["전국", "수도권", "지방", "기타지방", "5대광역시 및 세종특별자치시"]);

/** 통합 시도 합계 행(`unmergeable`)을 마커 이름 목록에 적을 때의 표기. */
const UNMERGEABLE_LABEL = "전남광주(통합 시도 합계)";

/**
 * tracker 요약(여러 개면 합쳐서)을 `collector_runs.error_message` 마커 한 줄로 만든다.
 * 형식 = `REGION_UNRESOLVED n=<못 맞춘 행 수>: <이름1>, <이름2>…`. 없으면 null
 * (그 실행의 error_message 를 비워 둔다). 집계 라벨(`KOSIS_AGGREGATE_LABELS`)은 세지 않는다.
 * @param {...(RegionResolutionSummary | null | undefined)} summaries
 * @returns {string | null}
 */
export function formatRegionUnresolved(...summaries) {
  let n = 0;
  /** @type {string[]} */
  const names = [];
  for (const s of summaries) {
    if (!s) continue;
    if (s.unmergeable > 0) {
      n += s.unmergeable;
      if (!names.includes(UNMERGEABLE_LABEL)) names.push(UNMERGEABLE_LABEL);
    }
    for (const [name, count] of Object.entries(s.unknownCounts ?? {})) {
      if (KOSIS_AGGREGATE_LABELS.has(name)) continue;
      n += count;
      if (!names.includes(name)) names.push(name);
    }
  }
  return n > 0 ? `${REGION_UNRESOLVED_MARKER} n=${n}: ${names.join(", ")}` : null;
}

/**
 * error_message 에서 마커를 읽는다. 실패 사유 뒤에 ` | ` 로 붙어 있어도 찾는다
 * (`joinRunMessage`). 마커가 없으면 null.
 * @param {string | null | undefined} message
 * @returns {{ n: number, names: string[] } | null}
 */
export function parseRegionUnresolved(message) {
  if (typeof message !== "string") return null;
  const m = new RegExp(`${REGION_UNRESOLVED_MARKER} n=([0-9]+): (.*)$`).exec(message);
  if (!m) return null;
  return { n: Number(m[1]), names: m[2].split(", ").filter(Boolean) };
}

/**
 * 실패 사유와 마커를 error_message 한 칸에 함께 담는다(마커는 항상 뒤 — 파서가 끝까지 읽는다).
 * @param {string | null | undefined} errorMessage
 * @param {string | null | undefined} marker
 * @returns {string | undefined}
 */
export function joinRunMessage(errorMessage, marker) {
  if (errorMessage && marker) return `${errorMessage} | ${marker}`;
  return errorMessage || marker || undefined;
}

// ── infra 행 없음 마커 (세션605) ──
// 수집기(collect-air-quality)가 infra 행이 없어 0행 갱신된 단지 수를 남기고, 아침 브리핑
// (monitor-briefing extractInfraMissingRuns)이 **이 상수·함수 한 쌍**으로 읽는다 —
// 한쪽만 바꾸면 기록은 되는데 브리핑이 못 읽어 조용히 사라진다(#703 때 실제로 그랬다).
export const INFRA_ROW_MISSING_MARKER = "INFRA_ROW_MISSING=";

/**
 * @param {number} n infra 행이 없어 0행 갱신된 단지 수
 * @returns {string} 예: `INFRA_ROW_MISSING=3`
 */
export function formatInfraRowMissing(n) {
  return `${INFRA_ROW_MISSING_MARKER}${n}`;
}

/**
 * error_message 에서 infra 행 없음 수를 읽는다. 앞뒤에 ` | ` 로 다른 사유가 붙어 있어도 찾는다.
 * 마커가 없거나·숫자 형식이 아니거나·0 이하면 null.
 * @param {string | null | undefined} message
 * @returns {number | null}
 */
export function parseInfraRowMissing(message) {
  if (typeof message !== "string") return null;
  // `joinRunMessage` 가 ` | ` 로 이어 붙인 조각마다 본다 — 조각 전체가 `마커 + 숫자` 일 때만 인정.
  for (const part of message.split(" | ")) {
    const s = part.trim();
    if (!s.startsWith(INFRA_ROW_MISSING_MARKER)) continue;
    const digits = s.slice(INFRA_ROW_MISSING_MARKER.length);
    if (!/^[0-9]+$/.test(digits)) continue; // 형식 불량 조각은 건너뛰고 다음 조각을 본다(세션605 보완)
    const n = Number(digits);
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  return null;
}

// ── SGIS 행정동 매핑 표시 (세션614 · 보완 W2·W4) ──
// 수집기(sgis-map-emd)가 남기고 감시 ⑱(monitor-collectors checkSgisMapMarkers)가 **이 상수·함수**로 읽는다 —
// 한쪽만 바꾸면 기록은 되는데 감시가 못 읽어 조용히 사라진다(INFRA_ROW_MISSING 짝과 같은 이유).

/** 첫 회차 관문에 걸려 아무것도 안 쓴 실행의 error_message(전체가 이 문자열 — status 는 success · skip 1). */
export const SGIS_FIRST_RUN_PENDING_MARKER = "FIRST_RUN_PENDING";

/** 응답 시도 코드가 우리 지역과 달라 안 쓴 단지 수 표시(status 는 그대로). */
export const SGIS_SIDO_MISMATCH_MARKER = "SGIS_SIDO_MISMATCH=";

/**
 * @param {number} n 시도 불일치로 안 쓴 단지 수
 * @returns {string} 예: `SGIS_SIDO_MISMATCH=3`
 */
export function formatSgisSidoMismatch(n) {
  return `${SGIS_SIDO_MISMATCH_MARKER}${n}`;
}

/**
 * error_message 에서 시도 불일치 수를 읽는다. ` | ` 로 다른 사유가 붙어 있어도 찾는다.
 * 마커가 없거나·숫자 형식이 아니거나·0 이하면 null(parseInfraRowMissing 과 같은 꼴).
 * @param {string | null | undefined} message
 * @returns {number | null}
 */
export function parseSgisSidoMismatch(message) {
  if (typeof message !== "string") return null;
  for (const part of message.split(" | ")) {
    const s = part.trim();
    if (!s.startsWith(SGIS_SIDO_MISMATCH_MARKER)) continue;
    const digits = s.slice(SGIS_SIDO_MISMATCH_MARKER.length);
    if (!/^[0-9]+$/.test(digits)) continue;
    const n = Number(digits);
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  return null;
}

/**
 * error_message 가 첫 회차 대기 표시를 품었나(` | ` 조각 중 하나가 정확히 그 문자열).
 * @param {string | null | undefined} message
 * @returns {boolean}
 */
export function hasSgisFirstRunPending(message) {
  if (typeof message !== "string") return false;
  return message.split(" | ").some((p) => p.trim() === SGIS_FIRST_RUN_PENDING_MARKER);
}

// ── 청약홈(applyhome) 출처 미분양 값의 만료 기준 C6 (세션569, 사장님 결정 2026-09-24 🟡8) ──
// 수집기(collect-unsold-kosis)와 감시(monitor-collectors ⑫)가 **이 함수 하나**를 같이 쓴다 —
// 한쪽만 기간을 바꾸면 수집기는 덮는데 감시는 "아직 유효"라고 보거나 그 반대가 된다.

/** applyhome 값을 존중하는 기간(개월) — 공고일 + 이 기간이 지나면 KOSIS 추정으로 덮는다. */
export const APPLYHOME_EXPIRY_MONTHS = 6;

/**
 * govlist(지자체 단지별 미분양 명단) 값을 존중하는 기간(개월) — 명단 기준월(unsold_as_of) + 이 기간이 지나면
 * KOSIS 가 다시 정한다(세션687 👤 Q2 「6개월」). VIEW apartments_flat 의 govlist `INTERVAL 'N months'` 와
 * 같아야 한다 — scripts/_view-unsold-govlist-sql.test.mjs 가 두 값을 맞댄다.
 */
export const GOVLIST_EXPIRY_MONTHS = 6;

/**
 * 공고일 + months 가 지났나(KST 날짜 기준, 경계 당일은 "안 지남").
 *
 * ⚠️ `new Date("YYYY-MM-DD")` 를 쓰지 않는다 — 형식이 조금만 어긋나도 엉뚱한 해가 조용히 통과한다
 *    (probe-must-be-self-verified.md §4-2). 정규식으로 형식을 강제하고 정수로 비교한다.
 *    월 끝 날짜(08-31 + 6개월 = 02-31)는 다음 달 1일에 만료된다(그 달에 31일이 없으므로).
 * `now` 는 호출부가 넣는다 — 시험이 실제 시각에 기대지 않게(flaky-time-check).
 *
 * @param {unknown} asOf `"YYYY-MM-DD"`(apartments.unsold_as_of)
 * @param {Date} now
 * @param {number} [months]
 * @returns {boolean | null} null = 공고일이 비었거나 형식 불량(판정 불가 — 호출부가 경고로 센다)
 */
export function isApplyhomeExpired(asOf, now, months = APPLYHOME_EXPIRY_MONTHS) {
  if (typeof asOf !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  const nowKey = (kst.getUTCFullYear() * 12 + kst.getUTCMonth()) * 32 + kst.getUTCDate();
  const expiryKey = (y * 12 + (mo - 1) + months) * 32 + d;
  return nowKey > expiryKey;
}

/**
 * `now` 의 KST 날짜(YYYY-MM-DD) — 사유·로그 글자용(세션697). 판정은 아래 isAsOfFuture 가 정수로 한다.
 * @param {Date} now
 * @returns {string}
 */
export function kstDayOf(now) {
  return new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * 기준일이 오늘(KST 날짜)보다 뒤인가(세션697 👤 결정 ① 「무시+경보」 · BACKLOG 440 adv🟡3). 오늘 당일은 미래가 아니다.
 * isApplyhomeExpired 는 미래 날짜에 false(= 6개월 넘게 영구 존중)를 주므로, 존중 판정은 이 함수와 함께 asOfRespectState 로 한다.
 * 형식 검사는 isApplyhomeExpired 와 같다(`new Date()` 금지 · 정수 비교).
 * @param {unknown} asOf `"YYYY-MM-DD"`
 * @param {Date} now
 * @returns {boolean | null} null = 비었거나 형식 불량
 */
export function isAsOfFuture(asOf, now) {
  if (typeof asOf !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const kst = new Date(now.getTime() + 9 * 3600 * 1000);
  const nowKey = (kst.getUTCFullYear() * 12 + kst.getUTCMonth()) * 32 + kst.getUTCDate();
  return (y * 12 + (mo - 1)) * 32 + d > nowKey;
}

/**
 * 단지별 실측 값(applyhome 공고일 · govlist 명단 기준월)의 존중 상태 — 수집기의 존중 판정이 **이 함수 하나**를 같이 쓴다(세션697).
 * "valid"·"no_date" = 존중(날짜 없음은 판정 불가라 존중 유지 — 호출부가 경고로 센다) · "expired"·"future" = 존중 안 함(KOSIS 가 정한다).
 * VIEW apartments_flat 의 존중 조건(`unsold_as_of + INTERVAL 'N months' >= 오늘 AND unsold_as_of <= 오늘`)과 같은 뜻 — 시험이 맞댄다.
 * 감시 ⑫(a)(h) 는 isApplyhomeExpired 를 그대로 써서 미래 행을 「만료」로 세지 않는다(미래 행은 ⑫(i) 가 따로 알린다).
 * @param {unknown} asOf
 * @param {Date} now
 * @param {number} months
 * @returns {"no_date" | "future" | "expired" | "valid"}
 */
export function asOfRespectState(asOf, now, months) {
  const expired = isApplyhomeExpired(asOf, now, months);
  if (expired == null) return "no_date";
  if (expired) return "expired";
  return isAsOfFuture(asOf, now) ? "future" : "valid";
}

/**
 * 공고일 빈 applyhome 행 마커의 머리말 — `collector_runs.error_message` 에 남긴다(REGION_UNRESOLVED 와
 * 같은 방식: status 는 그대로, 마커만). 공고일이 없으면 만료를 판정할 수 없어 **존중을 유지**하는데,
 * 조용히 넘기면 그 값이 영구 동결되므로 기록으로 올린다(data-changing-run-approval.md §4).
 */
export const APPLYHOME_NO_DATE_MARKER = "APPLYHOME_NO_DATE";

/** 마커에 펼칠 id 수 — 나머지는 개수(n)로만. */
export const APPLYHOME_NO_DATE_ID_LIMIT = 20;

/**
 * 형식 = `APPLYHOME_NO_DATE n=<행 수>: <id1>, <id2>…`(id 는 앞 20개). 없으면 null.
 * @param {string[]} ids
 * @returns {string | null}
 */
export function formatApplyhomeNoDate(ids) {
  if (!ids || ids.length === 0) return null;
  const shown = ids.slice(0, APPLYHOME_NO_DATE_ID_LIMIT);
  return `${APPLYHOME_NO_DATE_MARKER} n=${ids.length}: ${shown.join(", ")}${ids.length > shown.length ? ", …" : ""}`;
}

/**
 * error_message 에서 공고일 빈 applyhome 마커를 읽는다(앞에 실패 사유가 ` | ` 로 붙어 있어도 찾는다).
 * @param {string | null | undefined} message
 * @returns {{ n: number, ids: string[] } | null}
 */
export function parseApplyhomeNoDate(message) {
  if (typeof message !== "string") return null;
  const m = new RegExp(`${APPLYHOME_NO_DATE_MARKER} n=([0-9]+): ([^|]*)`).exec(message);
  if (!m) return null;
  return { n: Number(m[1]), ids: m[2].split(", ").map((x) => x.trim()).filter((x) => x && x !== "…") };
}

// 세션95 단계 B: apartments.gu 정규화 (화성시 재오염 방지 방어선).
// "화성시 동탄구" 같은 복합 문자열이 미래 경로로 들어와도 "화성시"로 축약.
// 세션94 에서 확정된 화성시 비법정 구 화이트리스트만 처리.
// 신규 region/case 는 여기 추가.
// 세션546: `remap-incheon-2026.mjs --hwaseong` 이 **화성 한정** 필터를 만들 때 이 명단을 쓴다.
// 표를 도구에 복사하지 않으려고 export 한다(복사하면 한쪽만 늘어 어긋난다).
export const HWASEONG_BARE_GU = new Set(["동탄구", "만세구", "효행구", "병점구"]);

/**
 * 시군구 별칭표 — **진실의 원천은 `src/data/sigungu-aliases.json` 하나**다.
 * 표를 코드에 복사하지 않는다(이번 사고의 원인이 정확히 "각 수집기가 원문을 제 판단으로 쓴 것"이다).
 *
 * ⚠️ JSON 을 import 구문으로 들이지 않는다 — 이 모듈은 일반 Node ESM
 *    사슬(compute-scores.mjs → 스코어링)에서도 열리는데 거기서 import 속성이 빠지면 즉사한다
 *    (세션508 실사고: daily-deploy 크론 3시간 전 발견). `regulation-seed.mjs` 와 같은 fs 방식.
 *
 * 지연 로드다 — 이 모듈을 import 하는 수집기가 40개가 넘어서, 쓰지도 않는 곳까지 파일을 읽을 이유가 없다.
 *
 * @type {Map<string, {region:string, canonical:string, parentCity:string, forms:string[]}> | null}
 */
let _guAliasIndex = null;

function guAliasIndex() {
  if (_guAliasIndex) return _guAliasIndex;
  /** @type {Map<string, any>} */
  const m = new Map();
  const p = resolve(ROOT, "src/data/sigungu-aliases.json");
  if (existsSync(p)) {
    const raw = JSON.parse(readFileSync(p, "utf8"));
    for (const e of raw.entries ?? []) {
      for (const f of e.forms ?? []) m.set(`${e.region}|${f}`, e);
    }
  }
  _guAliasIndex = m;
  return m;
}

/**
 * 시 단위로만 나오는 지표(출산율·의사수·병상수)를 어느 시에 붙일지.
 *
 * `guParentCity("경기", "장안구")` → `"수원시"`. 별칭표에 없으면 null —
 * 그때는 호출부가 그 값을 시 단위로 못 쓴다는 뜻이므로 **추측으로 채우지 말 것**.
 *
 * @param {string} region
 * @param {string | null | undefined} gu
 * @returns {string | null}
 */
export function guParentCity(region, gu) {
  if (!gu) return null;
  const hit = guAliasIndex().get(`${region}|${gu}`);
  return hit ? hit.parentCity : null;
}

/**
 * `apartments_flat` 의 시군구 조인(`latest_regions_gu rg`)이 쓰는 gu 값 — **SQL CASE 의 거울**.
 *
 * 정본 = `supabase/migrations/20260920000000_view_sejong_gu_join.sql` 의
 *   `rg.gu = CASE WHEN a.region = '세종' THEN '세종시' ELSE a.gu END`
 * **둘은 한 쌍이다 — 한쪽을 바꾸면 반드시 다른 쪽도 같이 바꾼다**(가드: `_view-gu-join.test.mjs`).
 *
 * 세종은 구·군이 없는 단일 시라 `apartments.gu` 가 NULL(라이브 실측 42곳 전부)인데
 * `regions` 의 시군구 행 키는 `세종|세종시` 다. 그래서 세종만 gu 값과 무관하게 '세종시' 로 맞춘다
 * (주간 seed 가 '6-3생활권' 같은 값을 넣어도 빈칸이 안 되게). 다른 지역은 `a.gu` 그대로 —
 * gu 가 없으면 null 을 돌려주고, 호출부는 예전처럼 그 단지를 조인하지 않는다.
 *
 * @param {string | null | undefined} region
 * @param {string | null | undefined} gu
 * @returns {string | null} 조인에 쓸 gu. null 이면 그 단지는 시군구 지표와 안 이어진다.
 */
export function viewJoinGu(region, gu) {
  if (region === "세종") return "세종시";
  return gu ?? null;
}

/**
 * @param {string} region
 * @param {string | null | undefined} gu
 * @returns {string | null | undefined}
 */
export function normalizeGu(region, gu) {
  if (!gu) return gu;
  // 별칭표가 있으면 그것이 우선 — 전국 일반구(수원·성남·창원·청주…)를 "시 구" 한 표기로 모은다.
  // 2026-08-11 실측: 같은 구가 두 표기로 갈린 쌍 28개 · 영향 266단지(16.2%).
  const hit = guAliasIndex().get(`${region}|${gu}`);
  if (hit) return hit.canonical;
  // 별칭표에 없을 때의 폴백 — 세션94 화성 규칙은 그대로 살린다(표가 비어도 옛 동작이 안 깨지게).
  if (region === "경기") {
    if (gu.startsWith("화성시 ")) return "화성시";
    if (HWASEONG_BARE_GU.has(gu)) return "화성시";
  }
  return gu;
}

/**
 * @param {string} region
 * @param {string | null | undefined} [gu]
 * @returns {string | null}
 */
export function getLawdCd(region, gu) {
  // 세종특별자치시는 구·군 없이 단일 LAWD_CD(36110)만 유효. prefix+"000"(36000)은 MOLIT 미지원.
  if (region === "세종") return "36110";
  if (!gu) {
    const prefix = REGION_LAWD_PREFIX[region];
    return prefix ? prefix + "000" : null;
  }
  const regionMap = GU_LAWD_MAP[region];
  // ⚠️ 은퇴한 시군구는 **어떤 코드도 주지 않는다**(세션546). 이 검사는 아래 hasOwnProperty
  //    조기 반환보다 **먼저** 와야 한다 — 옛 이름을 표에 남겨 뒀기 때문에(전 지역 폴백이
  //    타지역 동명 구 코드를 주는 것을 막으려고) 뒤에 두면 영영 도달하지 못한다.
  //    null 을 받은 소비처는 "코드 없음" 으로 그 지역을 건너뛴다 — 0건을 정상으로 삼는 것보다
  //    건너뛰는 편이 정직하다(에러 없이 0건이 돌아오는 게 이번 사고의 모양이었다).
  if (RETIRED_GU[region]?.has(gu)) return null;
  // ⚠️ `regionMap?.[gu]` 만 쓰면 `gu` 가 "constructor"·"toString" 같은 프로토타입 키일 때
  //    **코드 대신 함수를 돌려준다**(세션545 적대검증 실증). 자매 `resolveRegionName` 은 이미
  //    hasOwnProperty 로 막아 둔 자리라 여기만 뚫려 있었다. 아래 순회들도 같은 이유로 own key 만 본다.
  if (Object.prototype.hasOwnProperty.call(regionMap ?? {}, gu)) return regionMap[gu];
  // 통합시(천안/청주/창원/포항/전주) 단독 구 형식 매칭 — "동남구"로 "천안시 동남구" 찾기
  if (regionMap && gu.endsWith("구")) {
    for (const [name, code] of Object.entries(regionMap)) {
      if (name.endsWith(" " + gu)) return code;
    }
  }
  if (regionMap) {
    const short = gu.replace(/시$|군$|구$/, "");
    if (short.length >= 2) {
      for (const [name, code] of Object.entries(regionMap)) {
        if (name.startsWith(short)) return code;
      }
    }
  }
  for (const rMap of Object.values(GU_LAWD_MAP)) {
    if (Object.prototype.hasOwnProperty.call(rMap, gu)) return rMap[gu];
  }
  const prefix = REGION_LAWD_PREFIX[region];
  return prefix ? prefix + "000" : null;
}

/**
 * 수집기 전용 — 한 gu 가 여러 LAWD_CD 를 가질 때(2026 화성 4구 개편). 만세·효행·병점·동탄 순.
 * 조사 2차 A5⑤ 실측(세션589, 2026-10-02): 옛 41590 매매 202608 = 0건 · 새 코드 12개월 매매
 * 41591 1,385 · 41593 1,897 · 41595 3,511 · 41597 10,736.
 * ⚠️ `GU_LAWD_MAP["경기"]["화성시"]` = "41591" 은 **그대로 둔다** — 다른 소비처(건축HUB·어린이집 arcode 등)가
 * 한 코드만 기대한다. 여러 코드를 도는 것은 실거래 수집기(`collect-trades.mjs`)뿐이다.
 */
export const HWASEONG_LAWD_CODES = ["41591", "41593", "41595", "41597"];

/**
 * 실거래 수집기가 한 (region, gu) 에 대해 돌아야 할 LAWD_CD 목록.
 * 화성시 = `HWASEONG_LAWD_CODES` 4개 · 그 밖 = `[getLawdCd(region, gu)]`(null 이면 []).
 * @param {string} region
 * @param {string | null | undefined} [gu]
 * @returns {string[]}
 */
export function GU_LAWD_CODES(region, gu) {
  if (region === "경기" && gu === "화성시") return [...HWASEONG_LAWD_CODES];
  const code = getLawdCd(region, gu);
  return code ? [code] : [];
}

// ── 건설사 별칭 ────────────────────────────────────────────
/**
 * 수집기가 **원표 apartments.builder 에 쓰는** 별칭표 — 세션676 PR-C 직전 판에서 얼렸다(`resolveBuilderForWrite` 전용).
 * 원표 builder 에 쓰는 글자 — 바꾸면 그집얼마 화면·DART 대상·VIEW 대체 연결이 바뀐다(세션676 D1·D5).
 * @type {import("../types.ts").BuilderAliasMap}
 */
const WRITE_BUILDER_ALIASES = {
  "지에스건설": "GS건설", "GS건설(주)": "GS건설", "(주)GS건설": "GS건설",
  "현대건설(주)": "현대건설", "(주)현대건설": "현대건설",
  "(주)대우건설": "대우건설", "대우건설(주)": "대우건설",
  "에이치디씨현대산업개발": "HDC현대산업개발", "HDC현대산업개발(주)": "HDC현대산업개발",
  "디엘이앤씨": "DL이앤씨", "DL이앤씨(주)": "DL이앤씨",
  "포스코이앤씨(주)": "포스코이앤씨", "(주)포스코이앤씨": "포스코이앤씨",
  "삼성물산(주)": "삼성물산", "삼성물산건설부문": "삼성물산",
  "롯데건설(주)": "롯데건설", "(주)롯데건설": "롯데건설",
  "대림산업(주)": "대림산업", "(주)대림산업": "대림산업",
  "한화건설(주)": "한화건설", "(주)한화건설": "한화건설",
  "호반건설(주)": "호반건설", "(주)호반건설": "호반건설",
  "SK에코플랜트(주)": "SK에코플랜트",
  "태영건설(주)": "태영건설", "(주)태영건설": "태영건설",
  "금호건설(주)": "금호건설", "(주)금호건설": "금호건설",
};

/**
 * 화면·점수·VIEW 사전 쪽 별칭표 — `src/constants/brands.ts` `BUILDER_ALIASES` 의 쌍둥이(`_shared.test.mjs` 가 같음을 잠근다).
 * = 위 쓰기 표 + 세션676 PR-C 새 별칭(옛 이름·한글 음차·법인 정식명·(주)한화 건설부문). 수집기의 원표 쓰기는 이 표를 안 쓴다.
 * @type {import("../types.ts").BuilderAliasMap}
 */
export const BUILDER_ALIASES = {
  ...WRITE_BUILDER_ALIASES,
  "(주)포스코건설": "포스코이앤씨", "계룡건설산업": "계룡건설", "에스케이에코플랜트": "SK에코플랜트",
  "아이파크현대산업개발": "HDC현대산업개발",
  "한화 건설부문": "한화건설", "(주)한화": "한화건설", "㈜한화": "한화건설", "주식회사 한화": "한화건설",
  "금호산업": "금호건설", "SK건설": "SK에코플랜트",
};

/**
 * `src/constants/brands.ts` 의 `BRAND_TIER` 키 목록 사본.
 *
 * 수집기는 런타임이 순수 node 라 `.ts` 정본을 import 할 수 없어 여기에 복제한다.
 * 두 목록이 어긋나면 `_shared.test.mjs` 의 대조 테스트가 red 를 낸다.
 * @type {readonly string[]}
 */
export const BUILDER_CANONICALS = [
  "현대건설", "삼성물산", "GS건설", "롯데건설", "대우건설",
  "HDC현대산업개발", "DL이앤씨", "포스코이앤씨", "대림산업",
  "한화건설", "호반건설", "SK에코플랜트", "제일건설", "계룡건설",
  "금호건설", "태영건설",
];

/**
 * 법인격 표기(`㈜`·`(주)`·`주식회사`)와 공백을 걷어낸 비교용 키.
 * `src/constants/brands.ts` 의 동명 함수와 **같은 정규식**이어야 한다(대조 테스트가 잠근다).
 * @param {string} s
 * @returns {string}
 */
export function normalizeBuilderKey(s) {
  return s.replace(/㈜|\(주\)|주식회사/g, "").replace(/\s+/g, "");
}

/**
 * 정규화 키 → canonical 이름 사전. `BUILDER_CANONICALS` 자신과 별칭표의 양변을 담는다.
 * 먼저 넣은 항목이 이긴다(정규화 충돌 시 정식 이름 우선). 표마다 첫 호출 때 한 번만 만든다.
 * @type {Map<Record<string, string>, Record<string, string>>}
 */
const normalizedBuildersByTable = new Map();
/** @param {Record<string, string>} aliases @returns {Record<string, string>} */
function getNormalizedBuilders(aliases) {
  const cached = normalizedBuildersByTable.get(aliases);
  if (cached) return cached;
  /** @type {Record<string, string>} */
  const map = {};
  /** @param {string} key @param {string} canonical @returns {void} */
  const put = (key, canonical) => {
    const k = normalizeBuilderKey(key);
    if (k && !(k in map)) map[k] = canonical;
  };
  for (const canonical of BUILDER_CANONICALS) put(canonical, canonical);
  for (const [alias, canonical] of Object.entries(aliases)) put(alias, canonical);
  normalizedBuildersByTable.set(aliases, map);
  return map;
}

/** 시공사 글자 끝의 꼬리(「 외 N」「 외 N개사·개업체·사」「 외」「 등」「컨소시엄」, 여러 마디면 다 · 숫자 세 자리까지) — `src/constants/brands.ts` 와 같은 정규식(세션676 PR-C) */
const BUILDER_TAIL_RE = /(?:\s+외(?:\s*\d{1,3}\s*(?:개사|개업체|사)?)?|\s+등|\s*컨소시엄)+\s*$/;

/**
 * 꼬리를 뗀 이름(앞뒤 공백 자름). 다 떼어 빈 글자면 원래 글자(자른 것). `brands.ts` 동명 함수의 쌍둥이.
 * @param {string} name
 * @returns {string}
 */
export function stripBuilderTail(name) {
  const base = name.trim();
  return base.replace(BUILDER_TAIL_RE, "").trim() || base;
}

/**
 * 화면·점수 판정 이름 — `src/constants/brands.ts` `resolveBuilder` 의 쌍둥이(대조 시험이 잠근다).
 * 세션676 PR-C: 꼬리를 떼고(대표사 기준 — 👤 D2) 새 별칭까지 본다. **수집기가 원표에 쓸 글자는 `resolveBuilderForWrite`.**
 * @param {string | null | undefined} name
 * @returns {string}
 */
export function resolveBuilder(name) {
  if (!name) return "기타";
  const trimmed = stripBuilderTail(name);
  const alias = BUILDER_ALIASES[trimmed];
  if (alias) return alias;
  // 세션513: 별칭 표에 없어도 법인격·공백만 다른 것이면 같은 회사다.
  return getNormalizedBuilders(BUILDER_ALIASES)[normalizeBuilderKey(trimmed)] ?? trimmed;
}

/**
 * 원표 builder 에 쓰는 글자 — 바꾸면 그집얼마 화면·DART 대상·VIEW 대체 연결이 바뀐다(세션676 D1·D5).
 * 세션676 PR-C 직전 `resolveBuilder` 와 같은 동작으로 얼렸다(옛 별칭표 `WRITE_BUILDER_ALIASES` · 꼬리 안 뗌).
 * 쓰는 곳 = collect-applyhome-seed(새 행) · naver-presale(빈칸 채움) · collect-data(옛 전체수집 mapItem).
 * @param {string | null | undefined} name
 * @returns {string}
 */
export function resolveBuilderForWrite(name) {
  if (!name) return "기타";
  const trimmed = name.trim();
  const alias = WRITE_BUILDER_ALIASES[trimmed];
  if (alias) return alias;
  return getNormalizedBuilders(WRITE_BUILDER_ALIASES)[normalizeBuilderKey(trimmed)] ?? trimmed;
}

// ── 문자열 유사도 (Python SequenceMatcher 포팅) ─────────────
/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {number}
 */
export function stringSimilarity(a, b) {
  const sa = String(a ?? "").replace(/\s+/g, "");
  const sb = String(b ?? "").replace(/\s+/g, "");
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  const len = sa.length + sb.length;
  // LCS 기반 유사도
  const m = sa.length, n = sb.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = sa[i - 1] === sb[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return (2 * dp[m][n]) / len;
}

// ── Supabase 전체 조회 (1000행 제한 자동 페이지네이션) ────────
// queryFn: (sb) => sb.from("t").select("cols").filter(...) 형태의 쿼리 빌더 콜백
/**
 * ⚠️ **정렬 없는 OFFSET 페이징은 큰 표(>1000행)에서 행을 잃는다**(세션513·514 실측 —
 * `unordered-pagination-loses-rows.md`). Postgres 는 ORDER BY 가 없으면 페이지마다 다른
 * 표본을 주므로, 79만행 `trades` 를 무정렬로 훑었더니 저장 집계가 원본의 8% 수준이었다.
 *
 * **옵트인 커서**: `keyCol` 을 넘긴 호출처만 고유키 커서(keyset)로 훑는다. 미지정(기본 null)이면
 * 기존 offset 동작 그대로라 40곳+ 호출처의 동작이 한 줄도 안 바뀐다(회귀 0). 큰 표를 훑는
 * 호출처만 그 테이블의 **고유** 키(대개 `id`, `articles`=article_no·`complexes`=complex_no)를
 * `select` 에 포함해 넘기면 유실 없이 전량을 받는다.
 *
 * @template T
 * @param {(sb: import("@supabase/supabase-js").SupabaseClient) => any} queryFn
 * @param {import("@supabase/supabase-js").SupabaseClient | null} [sb]
 * @param {string | null} [keyCol] 넘기면 그 **고유** 키로 오름차순 커서 페이징(select 에 포함 필수).
 *   미지정이면 기존 offset 모드(회귀 0). 커서 값이 비면(키가 select 에 없으면) 즉시 throw.
 * @returns {Promise<T[]>}
 */
export async function selectAll(queryFn, sb = null, keyCol = null) {
  const client = sb ?? getSupabase();
  const PAGE = 1000;
  /** @type {T[]} */
  const all = [];
  if (keyCol) {
    // 커서 모드: 명시적으로 keyCol 넘긴 호출처만 (unordered-pagination-loses-rows.md §1).
    /** @type {any} */
    let cursor = null;
    while (true) {
      let q = queryFn(client).order(keyCol, { ascending: true }).limit(PAGE);
      if (cursor != null) q = q.gt(keyCol, cursor);
      const { data, error } = await q;
      if (error) throw new Error(`selectAll 조회 실패: ${error.message}`);
      if (!data || data.length === 0) break;
      all.push(...data);
      // ⚠️ 커서 계산·검사는 `data.length < PAGE` **앞**이어야 한다(세션546 M1).
      // 뒤에 두면 키가 select 에 없어도 **1,000행 미만 표에서는 무증상**이라,
      // 그 표가 1,001행이 되는 날 처음 죽는다(정적 가드는 3번째 인자만 보므로
      // select 리터럴에서 키를 지우는 편집을 못 막는다).
      cursor = data[data.length - 1][keyCol];
      // 키가 select 에 없으면 조용히 도는 대신 즉시 실패(진단 가능).
      if (cursor == null) throw new Error(`selectAll 커서 실패: ${keyCol} 컬럼이 select에 없음`);
      if (data.length < PAGE) break;
    }
  } else {
    // 기존 offset 모드 — 한 줄도 안 바뀜 (회귀 0).
    let offset = 0;
    while (true) {
      const { data, error } = await queryFn(client).range(offset, offset + PAGE - 1);
      if (error) throw new Error(`selectAll 조회 실패: ${error.message}`);
      if (!data || data.length === 0) break;
      all.push(...data);
      if (data.length < PAGE) break;
      offset += PAGE;
    }
  }
  return all;
}

// ── sleep ────────────────────────────────────────────────────
/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ── wall-clock budget ────────────────────────────────────────
/**
 * job `timeout-minutes` **미만**에서 수집기가 스스로 멈추게 하는 벽시계 예산.
 *
 * ⚠️ 왜 필요한가: GitHub Actions 는 `timeout-minutes` 도달 시 step 을 **즉시 SIGKILL**
 *    (grace 0) 한다 — graceful break 도, 마지막 저장도 실행될 틈이 없다. 수집을 다 끝낸 뒤
 *    한 번에 upsert 하는 수집기는 그 순간 **그때까지의 수집분을 전량 잃는다**
 *    (실측: collect-trades 7/6 run 28821807904 = 120분 일하고 저장 0건).
 *    job timeout 보다 작은 예산에서 먼저 멈추면 부분 저장이라도 남는다.
 *
 * @param {number} startedAt  main() 시작 시각 (Date.now())
 * @param {number} budgetMin  예산 (분). 0 이하 = 비활성(무제한)
 * @param {number} [nowMs]    현재 시각 (테스트 주입용)
 * @returns {boolean}
 */
export function budgetExceeded(startedAt, budgetMin, nowMs = Date.now()) {
  if (budgetMin <= 0) return false;
  return (nowMs - startedAt) >= budgetMin * 60_000;
}

// ── 오늘 날짜 (KST 고정) ────────────────────────────────────
// 환경 무관 KST 날짜 — Intl en-CA = YYYY-MM-DD. GitHub Actions(UTC 러너)에서도 KST 보장.
// 수집기 cron 이 KST 02:00~08:00 발화인데 UTC toISOString 은 그 시각 전날을 줘서 recorded_at 이
// 하루 밀리던 결함(세션 419) 정정. TZ env 에 의존하지 않고 코드에서 고정(이중 안전망 불필요).
const KST_DATE_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" });
/** @returns {string} KST 기준 YYYY-MM-DD */
export function today() {
  return KST_DATE_FMT.format(new Date());
}

// ── 미분양률 클램프 (세션 445) ──────────────────────────────
/**
 * 미분양률 100% 초과는 데이터 신뢰 불가(청약홈 잔여세대 공고의 "이번 회차 공급분"이
 * 분모로 들어가 폭발한 값)라 null 로 무력화한다. 미분양은 본질적으로 전체 세대수를
 * 넘을 수 없으므로 229%·2900% 같은 값은 진짜 미분양률이 아님 → "미분양 자료 없음(중립)"
 * 으로 취급(세션568, 세대수 자체는 아는 경우다). 100 이하(100 포함)는 그대로 둔다.
 * 점수(scoreRisk)·중위값·정렬이 전부 이 null 을 중립 처리하도록 단일 경계(>100)로 통일.
 * @param {number | null | undefined} rate
 * @returns {number | null}
 */
export function clampUnsoldRate(rate) {
  if (rate == null) return null;
  return rate > 100 ? null : rate;
}

// ── 전용률 유입 게이트 (2중) ─────────────────────────────────
/**
 * 전용률(exclusive_ratio) 타당 범위 — `scripts/backfill-exclusive-ratio.mjs` 의
 * VALID_MIN/VALID_MAX 와 같은 상수(세션537 관측값 앵커, 재복사 아님 — 그 파일이 이 값을
 * re-export 한다). 두 독립 출처(청약홈·prices)가 3%p 이내로 일치한 538곳("신뢰 코어")의
 * 분포가 min=61.2~max=83.3 으로 좁고, 정의상 100% 를 넘을 수 없다(공급=전용+주거공용).
 * @type {number}
 */
export const EXCL_RATIO_MIN = 60;
/** @type {number} */
export const EXCL_RATIO_MAX = 90;

/**
 * 물리적으로 말이 되는 전용률인가 — 유한수이고 [EXCL_RATIO_MIN, EXCL_RATIO_MAX] 안.
 * @param {unknown} v
 * @returns {boolean}
 */
export function isPlausibleExclRatio(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= EXCL_RATIO_MIN && v <= EXCL_RATIO_MAX;
}

/**
 * 전용률 재료로 쓸 수 있는 complexes.real_estate_type_name — "아파트"·"아파트분양권"만.
 *
 * 세션538 라이브 실측(활성 매물 area2/area1, complexes.real_estate_type_name 별):
 *   아파트        n=190,714 p50=75.7 | <60  0.4% | >90  0.7% | 정확히100% 340건
 *   아파트분양권   n= 21,039 p50=75.0 | <60  0.0% | >90  0.0% | 100%       0건
 *   오피스텔      n= 46,764 p50=48.3 | <60 79.4% | >90  0.0% | 100%       0건  ← 계약면적 혼입
 *   오피스텔분양권 n=    886 p50=42.9 | <60  100% | >90  0.0% | 100%       0건  ← 계약면적 혼입
 *   재건축        n=  3,915 p50=82.1 | <60  0.0% | >90 32.1% | 100%      39건  ← 정비사업 특수
 * 오피스텔(분양권 포함)은 area1 이 계약면적(전용+공용+기타공용)일 때가 많아 79.4~100%가
 * 60 미만으로 나온다 — 진짜 전용률이 아니라 혼입값. 재건축은 90 초과가 32.1%(+100% 39건)로
 * 일반 아파트의 물리적 범위를 벗어난다. null/모름은 재료로 쓰지 않는다(모르면 안 쓴다).
 * @type {ReadonlySet<string>}
 */
export const EXCL_RATIO_SOURCE_TYPES = new Set(["아파트", "아파트분양권"]);

/**
 * complexes.real_estate_type_name 이 전용률 재료로 쓸 수 있는 유형인가.
 * @param {unknown} typeName
 * @returns {boolean}
 */
export function canUseComplexForExclRatio(typeName) {
  return typeof typeName === "string" && EXCL_RATIO_SOURCE_TYPES.has(typeName);
}

/**
 * 60~90 잣대를 그대로 댈 수 있는 분양 유형(apartments.presale_housing_type).
 * @type {ReadonlySet<string>}
 */
export const EXCL_RATIO_APT_LIKE_TYPES = new Set(["아파트", "주상복합"]);

/**
 * 분양 유형까지 감안한 전용률 타당성 — **네이버 분양 API(prices) 재료 전용**.
 *
 * 60~90 은 청약홈 **아파트** 주택형에서 도출된 잣대다(세션537). 그런데 prices 의
 * presale_min 행은 `/api/complex/scale` 의 use_area_size(전용)/supp_size(공급)에서 와서
 * 매물(articles)의 계약면적 혼입 문제가 없다 — 오피스텔에서도 **진짜 전용률**이다.
 * 그래서 아파트 잣대를 오피스텔에 그대로 대면 멀쩡한 값을 지운다(세션536 "지울 뻔한
 * 멀쩡한 값" 과 같은 함정).
 *
 * 세션538 라이브 실측(presale_min 재료 1,626행 · 유형 라벨 커버리지 100%):
 *   60 미만 22건 = 오피스텔 16(54~59%, 정상) + 아파트 6(54~55.7%, 오염 의심)
 *   90 초과  5건 = 전부 아파트 라벨(루첸시아 93.9 · 청계백상앨리츠 100×3 · 광명소하파크타워 100)
 * → 아파트 계열에만 60~90 을 대면 틀린 11건을 막고 멀쩡한 16건을 살린다.
 *
 * 비아파트·유형 미상은 **정의상 불가능한 것만** 막는다(공급 = 전용 + 주거공용이므로
 * 전용률은 항상 100 미만). 미상 분기는 위 실측상 커버리지 100%라 지금은 도달하지 않는다.
 * ⚠️ 이 판정은 재료가 "진짜 전용/공급면적"일 때만 옳다. 매물(area1/area2) 재료에는
 * 쓰지 마라 — 그쪽은 유형 자체를 거르는 `canUseComplexForExclRatio` 가 맡는다.
 *
 * @param {unknown} v 계산된 전용률(%)
 * @param {unknown} housingType apartments.presale_housing_type
 * @returns {boolean}
 */
export function isPlausibleExclRatioFor(v, housingType) {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return false;
  if (typeof housingType === "string" && EXCL_RATIO_APT_LIKE_TYPES.has(housingType)) {
    return isPlausibleExclRatio(v);
  }
  return v < 100;
}

// ── API 쿼터 로깅 ───────────────────────────────────────────
// data.go.kr 등 일일 한도 API 사용량을 api_quota_log 테이블에 기록
/**
 * @param {string} collector
 * @param {string} apiName
 * @param {number} callCount
 * @param {import("@supabase/supabase-js").SupabaseClient | null} [sbOverride] 테스트용 Supabase 클라이언트 주입. 주입 시 --dry-run argv 무시하고 항상 기록.
 * @returns {Promise<void>}
 */
export async function recordApiQuota(collector, apiName, callCount, sbOverride = null) {
  if (!callCount || callCount <= 0) return;
  // dry-run 실행은 api_quota_log 오염 방지를 위해 기록 skip.
  // sbOverride(테스트 클라이언트 주입) 가 있으면 argv 무관하게 항상 기록 — 테스트 격리.
  if (!sbOverride && process.argv.includes("--dry-run")) {
    log("quota", `${collector}: dry-run — api_quota_log 기록 skip`);
    return;
  }
  try {
    const sb = sbOverride ?? getSupabase();
    const { error } = await sb.from("api_quota_log").insert({
      log_date: today(),
      collector,
      api_name: apiName,
      call_count: callCount,
    });
    if (error) logError("quota", `${collector} 쿼터 기록 실패: ${error.message}`);
    else log("quota", `${collector}: ${apiName} ${callCount}회 기록`);
  } catch (err) {
    // 쿼터 로깅 실패는 수집 중단하지 않음
    const msg = err instanceof Error ? err.message : String(err);
    logError("quota", `${collector} 쿼터 기록 예외: ${msg}`);
  }
}

// ── 수집 실행 결과 기록 ──────────────────────────────────────
// 수집기가 끝날 때 성공/실패/처리건수를 collector_runs 테이블에 1행 INSERT
/**
 * @param {string} collector 수집기명 (예: "molit-units")
 * @param {{ status?: string, ok?: number, fail?: number, skip?: number,
 *           elapsed?: string|number, errorMessage?: string|null,
 *           startedAt?: string|null }} result
 *        createReporter().summary() 반환값 + status/errorMessage/startedAt
 * @param {import("@supabase/supabase-js").SupabaseClient | null} [sbOverride]
 *        테스트용 Supabase 클라이언트 주입 (selectAll/upsertBatch 패턴 답습).
 *        주입 시 --dry-run argv 무시하고 항상 기록.
 * @returns {Promise<void>}
 */
export async function recordCollectorRun(collector, result, sbOverride = null) {
  // dry-run 실행은 collector_runs 오염 방지를 위해 기록 skip.
  // sbOverride(테스트 클라이언트 주입) 가 있으면 argv 무관하게 항상 기록 — 테스트 격리.
  if (!sbOverride && process.argv.includes("--dry-run")) {
    log("runs", `${collector}: dry-run — collector_runs 기록 skip`);
    return;
  }
  try {
    const sb = sbOverride ?? getSupabase();
    const status = result.status
      ?? ((result.fail ?? 0) > 0 ? "failure" : "success");
    log("runs", `${collector}: INSERT 시도 (status=${status})`);
    const { error } = await sb.from("collector_runs").insert({
      collector,
      status,
      ok_count: result.ok ?? null,
      fail_count: result.fail ?? null,
      skip_count: result.skip ?? null,
      elapsed_sec: result.elapsed != null ? Number(result.elapsed) : null,
      error_message: result.errorMessage ?? null,
      started_at: result.startedAt ?? null,
    });
    if (error) {
      const errObj = /** @type {any} */ (error);
      logError("runs", `${collector} 실행 기록 실패: ${error.message} (code=${errObj.code ?? "?"} details=${errObj.details ?? "?"} hint=${errObj.hint ?? "?"})`);
    } else {
      log("runs", `${collector}: ${status} 기록 (성공 ${result.ok ?? 0} 실패 ${result.fail ?? 0})`);
    }
  } catch (err) {
    // 실행 기록 실패는 수집 중단하지 않음
    const msg = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : "";
    logError("runs", `${collector} 실행 기록 예외: ${msg}\n${stack}`);
  }
}

// ── Graceful shutdown ──────────────────────────────────────
/**
 * 세션 321: GitHub Actions timeout (SIGTERM) 받으면 멈춤 신호 박힘.
 * createReporter 미사용 collector 자리에서 1회 호출:
 *   const isInterrupted = setupGracefulShutdown(PHASE);
 *   for (...) {
 *     if (isInterrupted()) break;
 *     ...
 *   }
 *
 * @param {string} phase
 * @returns {() => boolean} interrupted 상태 조회 함수
 */
export function setupGracefulShutdown(phase) {
  let interrupted = false;
  process.once("SIGTERM", () => {
    interrupted = true;
    log(phase, "SIGTERM 받음 — graceful 중단 (다음 루프 반복부터)");
  });
  return () => interrupted;
}

// ── 수집 리포터 ─────────────────────────────────────────────
/**
 * Graceful shutdown 지원 (세션 321):
 * - SIGTERM 받으면 interrupted=true. GitHub Actions timeout 시점에 5초 유예 받음.
 * - 수집기 main() loop 에서 `if (rpt.interrupted()) break;` 1줄로 graceful 중단.
 * - summary() = status 자동 판정 (interrupted 시 "partial").
 *
 * @param {string} phase
 * @returns {import("../types.ts").Reporter & { interrupted: () => boolean }}
 */
export function createReporter(phase) {
  const startTime = Date.now();
  let ok = 0, fail = 0, skip = 0;
  let interrupted = false;

  const sigHandler = () => {
    interrupted = true;
    log(phase, "SIGTERM 받음 — graceful 중단 (다음 루프 반복부터)");
  };
  process.once("SIGTERM", sigHandler);

  return {
    success(n = 1) { ok += n; },
    fail(n = 1) { fail += n; },
    skip(n = 1) { skip += n; },
    interrupted: () => interrupted,
    summary() {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      const total = ok + fail + skip;
      const status = interrupted ? "partial" : ((fail > 0) ? "failure" : "success");
      log(phase, `[완료] ${elapsed}초 | 성공 ${ok} | 실패 ${fail} | 스킵 ${skip} | 총 ${total}건${interrupted ? " (graceful 중단)" : ""}`);
      process.removeListener("SIGTERM", sigHandler);
      return { elapsed, ok, fail, skip, total, status };
    },
  };
}
