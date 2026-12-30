// @ts-check
/**
 * 분양 알림 발송기 (세션 467 — "분양 시작 시 알려드립니다" 약속 이행 PR1)
 * 도는 곳 = 맥미니 예약 com.dduno.mibunyang-notify(매주 월 14:00 · 실행 껍데기는 레포 밖 — scripts/CLAUDE.md). 솔라피가 국외 IP 의 문자를
 *   막아(https://solapi.com/notices/post-a5fh2t) 깃허브에서는 보내지 않는다 — 거기는 손으로 돌리는 --dry-run 점검만(그집얼마 세션585)
 *
 * 이벤트 = presale_schedule_official 의 접수 시작일(특별공급 우선, 없으면 1순위)이
 *   [KST 내일, 오늘+7일] 인 공고 — 미래만. 매주 월요일 한 번이라 빠지거나 겹치는 날이 없다(오늘 시작한 공고는
 *   지난주 회차 몫 — 「시작됩니다」가 늦은 말이 된다). 과거 공고는 절대 발송하지 않는다(늦은 알림 0
 *   + 과거 984행 콜드스타트 폭탄 차단). fetched_at 류 수집시각은 신규성 판정에 쓰지 않는다
 *   (매월 전량 upsert 로 갱신되는 값 — applyhome_events.recorded_at 주석 답습).
 * 대상 = 활성 구독자(opt_out_at IS NULL) 중 광고성 정보 수신 동의를 따로 받았고(consent_source = AD_CONSENT_SOURCE)
 *   동의한 지 2년이 안 된 사람(정보통신망법 시행령 제62조의3) × 이벤트 단지 매칭
 *   (단지 구독 = id 정확 일치 / 지역 구독 = REGION_MAP 정규화 후 일치 / 둘 다 null = 전국).
 * 묶음 = 한 회차에 전화번호 하나마다 많아야 한 통(`groupByPhone`). 그 번호의 모든 신청 행에 맞은 새 공고를 합쳐 적고,
 *   기록은 신청 행 × 공고로 남긴다(글이 길어 「외 N곳」으로 줄인 것까지). 줄일 때는 단지를 정해 신청한 공고를 먼저 담는다.
 * 한 주 한 통 = 최근 144시간(6일) 안에 나갔거나 나갔을 수 있는 번호는 그 회차에서 건너뛴다(`recentPhones`). 날을 넘겨 다시 돌리거나
 *   그 사이 지역을 더 신청해도 두 통이 되지 않게. 빠진 공고는 접수일이 다음 월요일 창에 들 때만 다시 알린다.
 * dedup = 「전화번호 + 공고번호」 하나는 한 번만 알린다(`noticeKey`). 같은 번호가 지역을 달리해 또 신청했거나 공고의 단지 id 가
 *   바뀌어도 한 번만 간다. 기록 표에는 전화번호가 없으므로 신청 행을 거쳐 푼다. 표의 UNIQUE(subscriber_id,
 *   apartment_id, house_manage_no, event_type) 는 같은 행을 두 번 적지 않게 하는 데만 쓴다.
 *   sent/pending/failed 는 재발송 금지(at-most-once — 광고성 메시지는 중복이 누락보다 나쁨),
 *   단 솔라피가 분명히 받지 않은 failed(fail_reason 이 NOT_ACCEPTED 로 시작)는 다시 돌리면 나간다.
 *   dry_run 행은 live 전환 시 upsert 로 sent 승격 허용(created_at 도 보낸 시각으로 바꾼다).
 *
 * 모드 (돈 나가는 코드 = 수집기와 반대 기본값):
 *   기본                  → dry-run (notification_logs 에 status='dry_run' 적재 + 텔레그램 요약만)
 *   --live + 스위치 NOTIFY_LIVE_ON=true + 솔라피 3종 + 거부 서명 비밀값 → 실발송(하나라도 없으면 dry_run 으로 강등).
 *     열쇠를 넣는 것만으로는 나가지 않는다(그집얼마 세션578)
 *   --test                → NOTIFY_TEST_PHONE 으로 견본 문자 한 통만. DB 를 읽지도 쓰지도 않고, 스위치 없이도 된다
 *   --dry-run             → DB 쓰기 0 (판정 로그만, collector_runs 기록도 _shared 가 skip)
 *
 * 안전장치:
 *   - KST 08~21시 밖이면 발송 전체 보류하고 텔레그램으로 알린다 (정보통신망법 §50 야간 전송 금지 — 예약 시각에 맡기지 않고
 *     코드에 박아 손 실행·늦게 도는 회차까지 막는다)
 *   - 회차 첫머리에 솔라피 080 거부 목록을 받아 그 번호의 신청을 지운다(보낼 공고가 없는 주에도) — 못 받으면 발송 0건.
 *     스위치를 껐어도 열쇠가 다 있으면 --live 회차에서 지운다(이때 못 받으면 텔레그램으로만 알린다)
 *   - 한 회차 MAX_SENDS_PER_RUN 통(= 사람 수)까지만, 먼저 신청한 사람부터(솔라피가 거절한 적 있는 번호는 맨 뒤 — `rejectedAt`). 못 보낸 수는 기록·텔레그램에(같은 날 다시 돌리면 이어서 나간다)
 *   - 보내기 전에 솔라피 잔액을 조회 — 보낼 수만큼 안 되거나 조회에 실패하면 발송 0건
 *     (잔액이 모자라도 솔라피는 2000 「발송대기」로 받아 두어, 응답만으로는 알 수 없다)
 *   - 연속 FAIL_STREAK_MAX 통 실패하면 멈춤 — 발신번호 미등록·솔라피 장애에 전원을 실패로 적지 않게
 *   - provider 호출 직전 opt_out_at 재확인 (큐 생성~발송 사이 철회 레이스)
 *   - phone 은 콘솔·Actions 로그에 마스킹(+8210****5678)만 출력, notification_logs 엔 미저장
 *   - 솔라피 응답이 끊기거나 늦거나 5xx 면 failed 로 적고 다시 보내지 않는다(두 번 가는 것이 더 나쁘다)
 *   - 솔라피가 080 거부 번호라고 답하면 그 번호의 신청을 지운다 · 잔액 부족·열쇠 거절이면 그 회차를 멈추고 텔레그램
 *
 * 알려진 한계(그집얼마 세션578 에 고치지 않기로 함):
 *   - 화요일 14시(월요일 회차 + 144시간 앞) 뒤에 다시 돌려 받은 사람은 다음 월요일 회차를 건너뛴다 — 그 주 공고는 못 받는다
 *   - 080 으로 거부한 뒤 다시 신청하면 화면은 「마쳤습니다」인데 솔라피가 계속 막고, 다음 회차에 그 신청이 지워진다
 *   - 080 번호는 솔라피 공용이라 문자를 받은 날부터 14일 안에 건 전화만 거부가 된다(전용 번호는 쓰지 않는다)
 *   - 동의한 지 2년이 지나면 보내지만 않는다(재동의를 받는 길은 없다)
 *   - 신청을 지웠다가 같은 번호로 다시 신청하면 옛 기록도 지워져 있어 같은 공고 문자가 한 번 더 갈 수 있다
 *   - 솔라피 하루 발송 한도를 넘어도 2000 「발송대기」로 받아 두어 「보냄」으로 적힌다 — 켜기 전에 콘솔에서 한도가
 *     MAX_SENDS_PER_RUN 이상인지 본다
 *
 * 위치가 scripts/ (collectors/ 밖)인 이유: audit-env-keys 3-way 와 _graceful-coverage 는
 *   scripts/collectors/ 만 스캔한다 (notify-telegram.mjs 관행). env 3-way 자동 가드 밖이므로
 *   yml Validate secrets 스텝 + 아래 필수 env 검사로 수동 방어한다.
 *
 * 사용법:
 *   node scripts/notify-subscribers.mjs                 (dry-run 모드 — 로그 적재)
 *   node scripts/notify-subscribers.mjs --dry-run       (DB 쓰기 0 — 판정 로그만)
 *   node scripts/notify-subscribers.mjs --live          (스위치·열쇠가 다 있으면 실발송)
 *   node scripts/notify-subscribers.mjs --test          (견본 문자 한 통 — 실제로 나간다)
 *   node scripts/notify-subscribers.mjs --test --dry-run (견본 글만 보여 주고 보내지 않음)
 *
 * 필요 환경변수: SUPABASE_URL, SUPABASE_SERVICE_KEY
 *   live 추가: NOTIFY_LIVE_ON=true, SOLAPI_API_KEY, SOLAPI_API_SECRET, SOLAPI_SENDER, SUBSCRIBERS_OPT_OUT_SECRET
 *   test: SOLAPI 3종 + SUBSCRIBERS_OPT_OUT_SECRET + NOTIFY_TEST_PHONE (SUPABASE 는 안 씀)
 *   선택: TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID (운영 요약), NOTIFY_SITE_BASE (거부 주소 도메인)
 */
import crypto from "node:crypto";
import { createServer } from "node:net";
import {
  loadEnv, getSupabase, log, logError, createReporter,
  recordCollectorRun, selectAll, sleep, REGION_MAP, today,
} from "./collectors/_shared.mjs";
import { sendTelegram } from "./notify-telegram.mjs";
import { isOffName } from "./collectors/_same-complex.mjs";

loadEnv();

const PHASE = "notify-subscribers";
/** 접수 시작 윈도우 = 내일부터 이 날수 뒤까지 (일). 회차 간격(매주)과 같아야 빠지거나 겹치는 날이 없다. */
const WINDOW_DAYS = 7;
/** 실행당 발송 상한(통 = 사람 수) — 넘으면 먼저 신청한 사람부터(솔라피가 거절한 적 있는 번호는 맨 뒤) 여기까지만. 매칭이 잘못돼도 한 회차 요금이 여기서 멈춘다. */
const MAX_SENDS_PER_RUN = 100;
/** 연속으로 이만큼(통) 실패하면 회차를 멈춘다. */
const FAIL_STREAK_MAX = 5;
/** 한 번호에 문자가 나갔으면 이만큼은 또 보내지 않는다. 회차 간격(168시간)보다 짧아야 다음 월요일에 막히지 않는다. */
const MIN_GAP_MS = 144 * 3600 * 1000;
/** 솔라피가 분명히 받지 않은 failed 의 fail_reason 머리글 — 이 글자로 다시 보내도 되는 실패를 알아본다(status 값은 늘리지 않는다). */
const NOT_ACCEPTED = "접수 안 됨: ";
/** 야간 전송 금지 (정보통신망법 §50): KST [8, 21) 밖이면 발송 보류. */
const SEND_HOUR_MIN = 8;
const SEND_HOUR_MAX = 21;
/** 거부 주소 도메인 — 문자에 보이는 글자라 한글 주소를 쓴다(www 로 넘어갈 때 뒤 경로가 그대로 붙는 것 확인, 그집얼마 세션578). */
const SITE_BASE = process.env.NOTIFY_SITE_BASE || "https://미분양아파트.com";
/** 광고성 정보 수신 동의를 따로 받은 신청 — `api/subscribers.ts` 와 같은 값. */
export const AD_CONSENT_SOURCE = "upcoming-page-ad-v1";
/** 수신 동의 유효 기간(년) — 2년마다 동의를 다시 확인해야 한다(정보통신망법 시행령 제62조의3). */
const CONSENT_YEARS = 2;
const SMS_SUBJECT = "(광고) 미분양아파트 청약 알림";
/** 솔라피 제한(EUC-KR 바이트): 제목 40 · 긴 문자 2000. */
const LMS_MAX_BYTES = 2000;
const SOLAPI_BASE = "https://api.solapi.com";
const SOLAPI_URL = `${SOLAPI_BASE}/messages/v4/send-many/fast`;
const SOLAPI_TIMEOUT_MS = 15000;
/** 긴 문자 한 통 값(원) — 표준 단가 45원 + 부가세 = 49.5 를 올림(https://solapi.com/pricing, 2026-12-25). 단가가 오르면 같이 고친다. */
const LMS_PRICE_WON = 50;

// ── 순수 함수 (테스트 대상) ─────────────────────────────────

/** KST 시(hour) 반환. @returns {number} */
export function kstHour(now = new Date()) {
  const h = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Seoul", hour: "2-digit", hour12: false,
  }).format(now);
  return Number(h) % 24; // en-GB 는 자정을 "24" 로 줄 수 있어 0 으로 정규화
}

/** 야간 전송 금지 시간대인가 (KST 8시 미만 또는 21시 이후). @param {number} hour */
export function isNightKst(hour) {
  return hour < SEND_HOUR_MIN || hour >= SEND_HOUR_MAX;
}

/**
 * YYYY-MM-DD 문자열에 일수를 더한다 (UTC 산술 — 날짜 문자열끼리라 TZ 무관).
 * @param {string} ymd @param {number} days @returns {string}
 */
export function addDays(ymd, days) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 접수 시작일이 (todayStr, todayStr+WINDOW_DAYS] — 내일부터 7일 뒤까지 — 인 공고만 이벤트로 뽑는다.
 * 접수 시작일 = 특별공급·1순위 중 "윈도우 안의 가장 이른 날짜" — 특공이 이미 지났어도
 * 1순위가 이번 주면 알린다 (리뷰 P2-3). 과거만 남은 공고는 절대 포함하지 않는다
 * (늦은 알림 0 보장 + 과거 984행 콜드스타트 차단).
 * @param {Array<{ apartment_id?: string|null, house_manage_no?: string|null,
 *   special_receipt_bgnde?: string|null, general_rank1_bgnde?: string|null,
 *   pblanc_url?: string|null }>} rows
 * @param {string} todayStr KST YYYY-MM-DD
 * @returns {Array<{ aptId: string, houseNo: string, receiptDate: string, url: string|null }>}
 */
export function pickEvents(rows, todayStr) {
  const until = addDays(todayStr, WINDOW_DAYS);
  /** @type {Map<string, { aptId: string, houseNo: string, receiptDate: string, url: string|null }>} */
  const byKey = new Map();
  for (const r of rows) {
    const inWindow = [r.special_receipt_bgnde, r.general_rank1_bgnde]
      .filter((d) => d != null && d > todayStr && d <= until)
      .sort();
    const receiptDate = inWindow[0] ?? null;
    if (!r.apartment_id || !r.house_manage_no || !receiptDate) continue;
    const key = `${r.apartment_id} ${r.house_manage_no}`;
    const prev = byKey.get(key);
    // 같은 공고가 중복 행이면 빠른 접수일 1건만
    if (!prev || receiptDate < prev.receiptDate) {
      byKey.set(key, {
        aptId: r.apartment_id, houseNo: r.house_manage_no,
        receiptDate, url: r.pblanc_url ?? null,
      });
    }
  }
  return [...byKey.values()];
}

/**
 * 시도명 정규화 — REGION_MAP(약칭17+정식명20)으로 약칭 통일.
 * 미등재 표기는 null (미상 지역이 전국 매칭으로 새는 것 차단).
 * @param {string | null | undefined} name @returns {string | null}
 */
export function normalizeRegionKey(name) {
  if (!name) return null;
  return /** @type {Record<string, string>} */ (REGION_MAP)[name.trim()] ?? null;
}

/**
 * 활성 구독자 × 이벤트 매칭.
 * 단지 구독 = apartment_id 정확 일치 / 지역 구독 = 정규화 시도 일치 / 둘 다 null = 전국.
 * 지역 표기가 REGION_MAP 미등재면 매칭 0 (전국으로 새지 않음).
 * @param {Array<{ id: number, phone: string, region: string|null, apartment_id: string|null }>} subs
 * @param {Array<{ aptId: string, houseNo: string, receiptDate: string, url: string|null }>} events
 * @param {Map<string, { name: string, region: string|null }>} aptById
 * @param {(id: string) => string} [bundleOf] 단지 id → 묶음 열쇠(세션635 다 — 옛 카드 id 로 구독한 손님도 같은 묶음 공고면 받는다). 기본 = id 그대로
 * @returns {Array<{ sub: { id: number, phone: string, region: string|null, apartment_id: string|null },
 *   ev: { aptId: string, houseNo: string, receiptDate: string, url: string|null } }>}
 */
export function matchPairs(subs, events, aptById, bundleOf = (/** @type {string} */ id) => id) {
  const pairs = [];
  for (const ev of events) {
    const apt = aptById.get(ev.aptId);
    if (!apt) continue; // 로스터에 없는 단지는 사이트가 못 보여줌 — 알림도 없음
    const aptRegion = normalizeRegionKey(apt.region);
    for (const sub of subs) {
      let matched;
      if (sub.apartment_id) {
        matched = bundleOf(sub.apartment_id) === bundleOf(ev.aptId);
      } else if (sub.region) {
        const subRegion = normalizeRegionKey(sub.region);
        matched = subRegion != null && subRegion === aptRegion;
      } else {
        matched = true; // 전국 구독
      }
      if (matched) pairs.push({ sub, ev });
    }
  }
  return pairs;
}

/**
 * 단지 id → 묶음 열쇠 함수(matchPairs 의 bundleOf). 세션636 D9: 오피스텔 `(오)` 행은 묶음 매칭에서 빠진다 —
 * 열쇠(complex_key)는 `(오)` 를 떼지 않아 아파트와 같은 열쇠를 가질 수 있는데, 화면 카드(memberIds)는 `(오)` 를 뺀다.
 * 그래서 `(오)` 행은 자기 id 로만 맞춘다(구독·공고 어느 쪽이든). 표에 없는 id 도 자기 id.
 * @param {Array<{ id: string, name: string|null, complex_key: string|null }>} rows
 * @returns {(id: string) => string}
 */
export function makeBundleOf(rows) {
  /** @type {Map<string, string>} */
  const keyById = new Map();
  for (const r of rows) keyById.set(r.id, isOffName(r.name) ? r.id : (r.complex_key ?? r.id));
  return (id) => keyById.get(id) ?? id;
}

/**
 * 단지 정보를 읽을 id — 이벤트 단지 ∪ 단지 구독자의 apartment_id(중복 없이, 처음 나온 순서).
 * 세션635 다: 구독자의 옛 카드 id 도 묶음 열쇠를 알아야 같은 묶음 공고와 맞출 수 있다.
 * @param {Array<{ aptId: string }>} events
 * @param {Array<{ apartment_id: string|null }>} subs
 * @returns {string[]}
 */
export function rosterIds(events, subs) {
  /** @type {Set<string>} */
  const ids = new Set();
  for (const e of events) ids.add(e.aptId);
  for (const s of subs) if (s.apartment_id) ids.add(s.apartment_id);
  return [...ids];
}

/**
 * 「이 사람에게 이 공고」의 열쇠 = 전화번호 + 공고번호. 공고번호가 없으면 단지 id 로 물러난다.
 * @param {string} phone @param {string|null|undefined} houseNo @param {string} aptId
 */
export function noticeKey(phone, houseNo, aptId) {
  return houseNo ? `${phone} ${houseNo}` : `${phone} apt:${aptId}`;
}

/**
 * 나갔거나 나갔을 수 있는 기록인가 — 다시 보내지 않는 기준이자 한 주 한 통의 기준. 솔라피가 분명히 받지 않은 실패와 모의 기록은 아니다.
 * @param {{ status: string, fail_reason?: string|null }} l
 */
export function mayHaveGone(l) {
  if (l.status === "failed") return !l.fail_reason?.startsWith(NOT_ACCEPTED);
  return l.status === "sent" || l.status === "pending";
}

/**
 * 최근 MIN_GAP_MS 안에 문자가 나갔거나 나갔을 수 있는 번호 — 그 번호의 신청 행을 모두 본다. 시각을 모르면 최근으로 친다.
 * @param {Array<{ subscriber_id: number, status: string, fail_reason?: string|null, created_at?: string|null }>} logs
 * @param {Map<number, string>} phoneById @param {Date} now
 * @returns {Set<string>}
 */
export function recentPhones(logs, phoneById, now) {
  /** @type {Set<string>} */
  const phones = new Set();
  for (const l of logs) {
    const phone = phoneById.get(l.subscriber_id);
    const old = now.getTime() - Date.parse(l.created_at ?? "") >= MIN_GAP_MS;
    if (phone && mayHaveGone(l) && !old) phones.add(phone);
  }
  return phones;
}

/**
 * 솔라피가 분명히 거절한 기록이 있는 번호 → 마지막으로 거절한 때(모르면 1). 이 번호들은 발송 차례의 맨 뒤, 그 안에서는 거절된 지 오래된 번호부터 —
 * 계속 거절되는 번호가 앞에 서면 다시 돌려도 번번이 연속 실패로 멈춰 뒷사람이 못 받는다.
 * 한계: 다른 공고 문자가 나중에 잘 나가도 거절 기록이 남아 있는 동안은 뒤쪽이다(신청자가 MAX_SENDS_PER_RUN 을 넘으면 다시 볼 것).
 * @param {Array<{ subscriber_id: number, status: string, fail_reason?: string|null, created_at?: string|null }>} logs
 * @param {Map<number, string>} phoneById
 * @returns {Map<string, number>}
 */
export function rejectedAt(logs, phoneById) {
  /** @type {Map<string, number>} */
  const at = new Map();
  for (const l of logs) {
    const phone = phoneById.get(l.subscriber_id);
    if (!phone || l.status !== "failed" || mayHaveGone(l)) continue;
    at.set(phone, Math.max(at.get(phone) ?? 1, Date.parse(l.created_at ?? "") || 1));
  }
  return at;
}

/**
 * 「이 번호에게 이 공고」 단위 산출 — 같은 phone 이 다중 구독행(지역+단지)이나 한 공고의 두 단지 행으로 2회 매칭돼도
 * 공고는 1건. 로그는 매칭된 전 구독행에 한 줄씩 기록한다 (dedup 이력 보존).
 * @param {ReturnType<typeof matchPairs>} pairs
 * @returns {Array<{ phone: string, ev: ReturnType<typeof pickEvents>[number],
 *   subRows: Array<{ id: number, phone: string }> }>}
 */
export function dedupeByPhone(pairs) {
  /** @type {Map<string, { phone: string, ev: any, subRows: Array<{ id: number, phone: string }> }>} */
  const byKey = new Map();
  for (const { sub, ev } of pairs) {
    const key = noticeKey(sub.phone, ev.houseNo, ev.aptId);
    const unit = byKey.get(key);
    if (unit) {
      if (!unit.subRows.some((r) => r.id === sub.id)) unit.subRows.push({ id: sub.id, phone: sub.phone });
    } else byKey.set(key, { phone: sub.phone, ev, subRows: [{ id: sub.id, phone: sub.phone }] });
  }
  return [...byKey.values()];
}

/**
 * 번호마다 문자 한 통 — 그 번호에게 알릴 공고를 모두 모은다(번호 차례 = 처음 나온 차례).
 * @param {ReturnType<typeof dedupeByPhone>} notices
 * @returns {Array<{ phone: string, notices: ReturnType<typeof dedupeByPhone> }>}
 */
export function groupByPhone(notices) {
  /** @type {Map<string, ReturnType<typeof dedupeByPhone>>} */
  const byPhone = new Map();
  for (const n of notices) byPhone.set(n.phone, [...(byPhone.get(n.phone) ?? []), n]);
  return [...byPhone].map(([phone, list]) => ({ phone, notices: list }));
}

/**
 * 한 통에 적을 단지 — 같은 단지(화면에서 한 카드인 묶음)는 한 번만, 접수일이 둘이면 빠른 날. 날짜 → 이름 차례.
 * @param {ReturnType<typeof pickEvents>} events
 * @param {Map<string, { name: string, region: string|null }>} aptById
 * @param {(id: string) => string} bundleOf 단지 id → 묶음 열쇠(matchPairs 와 같은 것)
 * @returns {Array<{ ev: ReturnType<typeof pickEvents>[number], apt: { name: string, region: string|null } }>}
 */
export function listComplexes(events, aptById, bundleOf) {
  /** @type {ReturnType<typeof listComplexes>} */
  const sorted = [];
  for (const ev of events) {
    const apt = aptById.get(ev.aptId);
    if (apt) sorted.push({ ev, apt });
  }
  sorted.sort((a, b) => a.ev.receiptDate.localeCompare(b.ev.receiptDate) || a.apt.name.localeCompare(b.apt.name, "ko"));
  /** @type {Set<string>} */
  const seen = new Set();
  return sorted.filter(({ ev }) => {
    const key = bundleOf(ev.aptId);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** E.164 마스킹 — 로그·텔레그램용. "+821012345678" → "+8210****5678". @param {string} e164 */
export function maskPhone(e164) {
  return e164.length >= 8 ? `${e164.slice(0, 5)}****${e164.slice(-4)}` : "****";
}

/** E.164 또는 국내 표기 → 숫자만인 국내 번호("+821012345678" → "01012345678"). 솔라피는 숫자만 받는다. @param {string} phone */
export function e164ToLocal(phone) {
  return phone.replace(/^\+82/, "0").replace(/\D/g, "");
}

/**
 * 보낼 사람만 남긴다 — 광고성 정보 수신 동의를 따로 받은 신청(oldConsent = 아닌 수)이고 동의한 지 2년이 안 된 것(expired = 지난 수).
 * @template {{ consent_source: string|null, consent_at: string|null }} S
 * @param {S[]} subs @param {Date} [now]
 * @returns {{ eligible: S[], oldConsent: number, expired: number }}
 */
export function filterConsented(subs, now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - CONSENT_YEARS);
  const adConsented = subs.filter((s) => s.consent_source === AD_CONSENT_SOURCE);
  const eligible = adConsented.filter((s) => Date.parse(s.consent_at ?? "") > cutoff.getTime());
  return {
    eligible,
    oldConsent: subs.length - adConsented.length,
    expired: adConsented.length - eligible.length,
  };
}

/**
 * 거부 주소의 서명 — `api/subscribers.ts` 의 `stopSignature` 와 같은 식이어야 한다(양쪽 시험이 같은 고정 값으로 잠금).
 * @param {string} secret @param {number|string} id subscribers.id @returns {string} hex 32자
 */
export function stopSignature(secret, id) {
  return crypto.createHmac("sha256", secret).update(`subscriber-stop:v1:${id}`).digest("hex").slice(0, 32);
}

/** 문자에 넣는 거부 주소 — 전화번호는 넣지 않는다. @param {string} secret @param {number|string} id */
export function stopUrl(secret, id) {
  return `${SITE_BASE}/stop/${id}-${stopSignature(secret, id)}`;
}

/** 문자에 쓸 수 있는 한글·기호(KS X 1001 완성형) — 솔라피는 이 밖의 글자를 1029 로 거절한다. @type {Set<string> | null} */
let eucKrChars = null;
function smsCharSet() {
  if (eucKrChars) return eucKrChars;
  const decoder = new TextDecoder("euc-kr");
  eucKrChars = new Set();
  for (let hi = 0xa1; hi <= 0xfe; hi++) {
    for (let lo = 0xa1; lo <= 0xfe; lo++) {
      const ch = decoder.decode(new Uint8Array([hi, lo]));
      if (ch.length === 1 && ch !== "\uFFFD") eucKrChars.add(ch);
    }
  }
  return eucKrChars;
}

/**
 * 문자에 못 쓰는 글자를 비슷한 글자로 바꾸고, 없으면 뺀다(줄바꿈은 남긴다).
 * @param {string} text @returns {string}
 */
export function toSmsText(text) {
  const ok = (/** @type {string} */ c) => c === "\n" || (c >= " " && c <= "~") || smsCharSet().has(c);
  let out = "";
  for (const ch of text.normalize("NFC")) {
    if (ok(ch)) out += ch;
    else if (/\s/.test(ch)) out += " ";
    else if (/\p{Pd}/u.test(ch)) out += "-";
    else out += [...ch.normalize("NFKC")].filter(ok).join("");
  }
  return out;
}

/** 문자 바이트 수(EUC-KR: 영문·숫자 1, 그 밖 2). @param {string} text */
export function smsBytes(text) {
  let n = 0;
  for (const ch of text) n += ch <= "\x7F" ? 1 : 2;
  return n;
}

/** "2026-12-29" → "12월 29일(화)". @param {string} ymd */
export function koreanDay(ymd) {
  const d = new Date(`${ymd}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${"일월화수목금토"[d.getUTCDay()]})`;
}

/**
 * 모든 문자의 끝 칸 — 연락처와 무료 거부 방법은 법이 정한 칸이라 빼지 않는다.
 * @param {string} optOutUrl
 */
function messageTail(optOutUrl) {
  if (!optOutUrl) throw new Error("거부 주소 없이는 문자를 만들지 않는다");
  return ["문의 010-9829-8888", "알림 그만 받기", optOutUrl, "무료수신거부 080-500-4233"];
}

/**
 * 단지가 한 곳일 때의 글 — 사장님이 확인하신 견본 그대로(그집얼마 세션578).
 * @param {{ receiptDate: string, url: string|null }} ev
 * @param {{ name: string }} apt
 * @param {string} optOutUrl
 */
export function buildMessage(ev, apt, optOutUrl) {
  return toSmsText([
    "(광고) 미분양아파트",
    `${apt.name} 청약 접수가 ${koreanDay(ev.receiptDate)}에 시작됩니다.`,
    "",
    ...(ev.url ? ["모집 공고", ev.url, ""] : []),
    ...messageTail(optOutUrl),
  ].join("\n"));
}

/**
 * 단지가 두 곳 이상일 때의 글 — 사장님이 확인하신 견본 그대로(그집얼마 세션578). 한 통 길이를 넘으면 단지를 정해 신청한 곳을 앞에 세우고
 * 뒤쪽 단지부터 줄여 「외 N곳」으로 적는다.
 * @param {ReturnType<typeof listComplexes>} all 날짜 차례로 선 것
 * @param {string} optOutUrl
 * @param {(aptId: string) => boolean} [isPicked] 단지를 정해 신청한 곳인가
 */
export function buildBundleMessage(all, optOutUrl, isPicked = () => false) {
  const render = (/** @type {typeof all} */ items, /** @type {number} */ shown) => {
    const lines = ["(광고) 미분양아파트", `곧 청약 접수를 시작하는 단지 ${items.length}곳입니다.`, ""];
    items.slice(0, shown).forEach(({ ev, apt }, i) => {
      if (ev.receiptDate !== items[i - 1]?.ev.receiptDate) {
        if (i > 0) lines.push("");
        lines.push(`[${koreanDay(ev.receiptDate)} 시작]`);
      }
      lines.push(apt.region ? `${apt.name} (${apt.region})` : apt.name, `${SITE_BASE}/apt/${ev.aptId}`);
    });
    if (shown < items.length) lines.push("", `외 ${items.length - shown}곳`, `${SITE_BASE}/upcoming`);
    return toSmsText([...lines, "", ...messageTail(optOutUrl)].join("\n"));
  };
  const whole = render(all, all.length);
  if (smsBytes(whole) <= LMS_MAX_BYTES) return whole;
  const pickedFirst = [...all.filter((x) => isPicked(x.ev.aptId)), ...all.filter((x) => !isPicked(x.ev.aptId))];
  let shown = all.length - 1;
  while (shown > 0 && smsBytes(render(pickedFirst, shown)) > LMS_MAX_BYTES) shown--;
  return render(pickedFirst, shown);
}

// ── 채널 어댑터 ─────────────────────────────────────────────

/** 보내기 함수가 준비됐나 — 그집얼마 세션578 에 솔라피로 구현하며 true. 실제로 보낼지는 아래 `isLiveOn` 이 정한다. */
export const SMS_ADAPTER_READY = true;

/** 열쇠가 다 있나 — SOLAPI 3종 + 거부 주소 서명 비밀값. */
export function hasLiveEnv(env = process.env) {
  return Boolean(env.SOLAPI_API_KEY && env.SOLAPI_API_SECRET && env.SOLAPI_SENDER
    && env.SUBSCRIBERS_OPT_OUT_SECRET);
}

/** 실발송 스위치 — 열쇠를 넣는 것만으로는 켜지지 않고 `NOTIFY_LIVE_ON` 이 정확히 "true" 여야 한다. */
export function isLiveOn(env = process.env) {
  return SMS_ADAPTER_READY && env.NOTIFY_LIVE_ON === "true" && hasLiveEnv(env);
}

/**
 * 솔라피 인증 머리말 — HMAC-SHA256(비밀값, date + salt).
 * @param {string} apiKey @param {string} apiSecret @param {string} [date] @param {string} [salt]
 */
export function solapiAuth(apiKey, apiSecret, date = new Date().toISOString(), salt = crypto.randomBytes(16).toString("hex")) {
  const signature = crypto.createHmac("sha256", apiSecret).update(date + salt).digest("hex");
  return `HMAC-SHA256 apiKey=${apiKey}, date=${date}, salt=${salt}, signature=${signature}`;
}

/** 080 무료수신거부로 막힌 번호 */
const REFUSED_CODES = new Set(["1061", "2061"]);
/** 잔액 부족 */
const NO_BALANCE_CODES = new Set(["1030", "2230"]);

/**
 * 솔라피가 401·403 으로 거절한 까닭 — 텔레그램으로 그대로 나간다. 오류 이름이 공식 문서에 있는 둘만 따로 가른다:
 * 국외 차단(https://solapi.com/notices/post-a5fh2t · 예외 신청 자리 = https://solapi.com/notices/20261110-114341)과
 * 시계가 15분 넘게 틀림(https://solapi.com/developers/api/authentication-api-key). 권한이 없는 열쇠도 403 이지만
 * (https://solapi.com/developers/api/authority) 그 이름과, 허용 IP 가 안 맞을 때의 번호·이름은 문서에 없다(401·403 은 추정) → 나머지는 셋을 함께 보라고 적는다.
 * @param {number} httpStatus @param {string} code
 */
function refusalReason(httpStatus, code) {
  const tail = `HTTP ${httpStatus} ${code}`;
  if (code === "RequestTimeTooSkewed") return `맥미니의 시계가 틀려 솔라피가 받아 주지 않음. 맥미니의 날짜 및 시간 설정에서 저절로 맞추기를 켜기(${tail})`;
  return code === "OverseasAccessBlocked"
    ? `솔라피가 집 인터넷 주소를 해외 주소로 보고 문자를 막음. 맥미니에 VPN 이 켜져 있으면 끄고, 아니면 솔라피 콘솔의 「회원정보 → 해외 IP 발송 예외 허용」에서 신청(${tail})`
    : `솔라피가 열쇠를 받아 주지 않음. 집 인터넷 주소가 바뀌었을 수 있음 — 집 컴퓨터 크롬에서 checkip.amazonaws.com 을 열면 지금 주소가 보입니다. 솔라피 콘솔의 「API Key 관리」 허용 IP 에 그 주소가 없으면 바꾸고, 있으면 열쇠가 맞는지와 그 열쇠의 권한 셋(장문 문자 보내기 · 수신거부 조회 · 잔액 조회)을 확인(${tail})`;
}

/**
 * 솔라피 응답 판정 — 우리가 보낸 한 통이 접수(2000)됐다고 분명히 적혀 있을 때만 sent. 모르는 꼴은 실패로 친다.
 * `refused` = 080 거부 번호 · `halt` = 다음 사람도 똑같이 실패할 까닭(잔액 부족 · 열쇠 거절)이라 회차를 멈춰야 함.
 * `notAccepted` = 솔라피가 받지 않았다고 분명히 답함(다시 보내도 두 통이 되지 않음). 둘뿐이다:
 *   ① failedMessageList 에 든 것 — 공식 문서 「여기 목록에 포함되어 있는 메시지는 발송되지 않은 메시지입니다」
 *   ② 솔라피 오류 꼴(errorCode)이 든 4xx — 공식 SDK 의 ClientError. 408(시간 초과)은 뺀다. 5xx 와 errorCode 없는 4xx 는 모르는 것으로 친다
 * 응답 꼴 = https://solapi.com/developers/api/messages · 코드 = https://solapi.com/developers/api/msgstatus
 * @param {number} httpStatus @param {any} body
 * @returns {{ sent: boolean, reason?: string, refused?: boolean, halt?: string, notAccepted?: boolean }}
 */
export function readSolapiResult(httpStatus, body) {
  if (httpStatus !== 200) {
    const code = String(body?.errorCode ?? "모르는 응답");
    const halt = /balance/i.test(code) || httpStatus === 402
      ? "잔액 부족"
      : httpStatus === 401 || httpStatus === 403 ? refusalReason(httpStatus, code) : undefined;
    const notAccepted = httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && Boolean(body?.errorCode);
    return { sent: false, reason: `HTTP ${httpStatus} ${code}`, halt, notAccepted };
  }
  const failed = body?.failedMessageList;
  if (Array.isArray(failed) && failed.length === 0 && body.messageList?.[0]?.statusCode === "2000") return { sent: true };
  const item = failed?.[0] ?? body?.messageList?.[0];
  if (!item?.statusCode) return { sent: false, reason: "솔라피 응답을 알아볼 수 없음" };
  const code = String(item.statusCode);
  return {
    sent: false,
    reason: `${code} ${item.statusMessage ?? ""}`.trim().replace(/\d[\d-]{6,}/g, "(번호)"), // 기록에 전화번호가 남지 않게
    refused: REFUSED_CODES.has(code),
    halt: NO_BALANCE_CODES.has(code) ? "잔액 부족" : undefined,
    notAccepted: Boolean(failed?.[0]),
  };
}

/**
 * 문자 한 통 보내기(솔라피 긴 문자). 다시 보내지 않는다 — 응답이 끊겨도 이미 나갔을 수 있다.
 * @param {string} phone E.164 또는 국내 표기 @param {string} text
 * @returns {Promise<ReturnType<typeof readSolapiResult>>}
 */
export async function sendSms(phone, text, env = process.env) {
  if (smsBytes(text) > LMS_MAX_BYTES) return { sent: false, reason: `글이 너무 김(${smsBytes(text)}바이트)` };
  try {
    const res = await fetch(SOLAPI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: solapiAuth(env.SOLAPI_API_KEY ?? "", env.SOLAPI_API_SECRET ?? ""),
      },
      body: JSON.stringify({
        messages: [{
          to: e164ToLocal(phone),
          from: e164ToLocal(env.SOLAPI_SENDER ?? ""),
          text,
          subject: SMS_SUBJECT,
          type: "LMS",
        }],
        allowDuplicates: false,
        showMessageList: true,
      }),
      signal: AbortSignal.timeout(SOLAPI_TIMEOUT_MS),
    });
    return readSolapiResult(res.status, await res.json().catch(() => null));
  } catch (err) {
    return { sent: false, reason: `응답 없음(${err instanceof Error ? err.name : "오류"}) — 나갔는지 알 수 없어 다시 보내지 않음` };
  }
}

/**
 * 솔라피 조회 한 번. 200 이 아니면 던진다.
 * @param {string} path @param {NodeJS.ProcessEnv} env @returns {Promise<any>}
 */
async function solapiGet(path, env) {
  const res = await fetch(`${SOLAPI_BASE}${path}`, {
    headers: { Authorization: solapiAuth(env.SOLAPI_API_KEY ?? "", env.SOLAPI_API_SECRET ?? "") },
    signal: AbortSignal.timeout(SOLAPI_TIMEOUT_MS),
  });
  if (res.status !== 200) {
    const code = String((await res.json().catch(() => null))?.errorCode ?? "모르는 응답");
    throw new Error(res.status === 401 || res.status === 403 ? refusalReason(res.status, code) : `HTTP ${res.status} ${code}`);
  }
  return res.json();
}

/**
 * 우리 발신번호를 080 으로 거부한 번호 전부(E.164) — https://solapi.com/developers/api/kisa-getBlacks
 * 한 번에 20개씩이라 nextKey 가 없을 때까지 이어 받는다. 답의 꼴이 다르거나 쪽이 제자리를 돌면 던진다(반만 받고 보내지 않게).
 * 줄마다 종류(type)·발신번호(senderNumber)가 우리가 물은 것과 같은지도 본다 — 되돌릴 수 없는 삭제라, 조회 조건이 안 지켜진 답으로
 * 남의 거부를 우리 신청에 쓰지 않게. 두 칸은 공식 문서와 공식 SDK(blackSchema) 모두 늘 있는 칸이라, 없으면 모르는 꼴로 보고 던진다.
 * @returns {Promise<string[]>}
 */
export async function fetchRefusedPhones(env = process.env) {
  /** @type {Set<string>} */
  const phones = new Set();
  /** @type {Set<string>} */
  const seenKeys = new Set();
  const sender = e164ToLocal(env.SOLAPI_SENDER ?? "");
  const query = new URLSearchParams({ type: "DENIAL", senderNumber: sender });
  while (true) {
    const body = await solapiGet(`/iam/v1/black?${query}`, env);
    if (!Array.isArray(body?.blackList)) throw new Error("답을 알아볼 수 없음");
    for (const b of body.blackList) {
      if (typeof b?.recipientNumber !== "string") throw new Error("답에 수신번호가 없음");
      if (b.type !== "DENIAL") throw new Error("080 거부가 아닌 줄이 섞임");
      if (e164ToLocal(String(b.senderNumber ?? "")) !== sender) throw new Error("다른 발신번호의 줄이 섞임");
      phones.add(e164ToLocal(b.recipientNumber).replace(/^0/, "+82"));
    }
    if (!body.nextKey) return [...phones];
    if (seenKeys.has(body.nextKey)) throw new Error("다음 쪽 열쇠가 되풀이됨");
    seenKeys.add(body.nextKey);
    query.set("startKey", body.nextKey);
    await sleep(300); // 조회 창구는 5초에 20번까지(https://solapi.com/pricing Rate Limits)
  }
}

/**
 * 솔라피 잔액(원, 예치금 포함) — https://solapi.com/developers/api/getBalance
 * 포인트(`point`)는 문자값으로 쓰이는지 문서에 분명하지 않아 세지 않는다(모자라다고 멈추는 쪽이 안전).
 * @returns {Promise<number>}
 */
export async function fetchBalance(env = process.env) {
  const body = await solapiGet("/cash/v1/balance", env);
  if (typeof body?.balance !== "number") throw new Error("답을 알아볼 수 없음");
  return body.balance;
}

/**
 * 시험 문자 한 통(`--test`) — 사장님 번호로 견본을 보낸다. DB 는 건드리지 않는다.
 * 거부 주소의 신청 번호 0 은 없는 신청이라, 눌러 보면 「이미 지워진 신청」이 나온다.
 * @param {boolean} previewOnly 글만 보여 주고 보내지 않음
 * @returns {Promise<boolean>} 성공했나
 */
async function sendTestMessage(previewOnly) {
  const phone = e164ToLocal(process.env.NOTIFY_TEST_PHONE ?? "");
  if (!hasLiveEnv() || !/^01\d{8,9}$/.test(phone)) {
    logError(PHASE, "시험 문자: SOLAPI 3종·SUBSCRIBERS_OPT_OUT_SECRET·NOTIFY_TEST_PHONE 이 모두 있어야 합니다 — 보내지 않음");
    return false;
  }
  const text = buildMessage(
    { receiptDate: addDays(today(), 4), url: "https://www.applyhome.co.kr" },
    { name: "예시마을 1단지" },
    stopUrl(/** @type {string} */ (process.env.SUBSCRIBERS_OPT_OUT_SECRET), 0),
  );
  if (previewOnly) {
    log(PHASE, `시험 문자 글(보내지 않음):\n${SMS_SUBJECT}\n${text}`);
    return true;
  }
  const hour = kstHour();
  if (isNightKst(hour)) {
    logError(PHASE, `KST ${hour}시 — 야간 전송 금지 시간대(08~21시 밖), 시험 문자도 보내지 않음`);
    return false;
  }
  const r = await sendSms(phone, text);
  if (r.sent) log(PHASE, "시험 문자 1통 — 솔라피가 받아 줌");
  else logError(PHASE, `시험 문자 실패 — ${r.reason}`);
  return r.sent;
}

/**
 * 많은 값을 200개씩 나눠 묻는다(주소 길이 한도).
 * @param {any[]} values @param {(chunk: any[]) => Promise<any[]>} read @returns {Promise<any[]>}
 */
async function inChunks(values, read) {
  const rows = [];
  for (let i = 0; i < values.length; i += 200) rows.push(...(await read(values.slice(i, i + 200))));
  return rows;
}

/** @param {unknown} err */
const errText = (err) => (err instanceof Error ? err.message : String(err));

/**
 * 운영 알림 한 줄. 텔레그램은 HTML 로 읽어 꺾쇠가 섞이면 글을 통째로 거절한다 → 빼고 보낸다. 못 보내면 기록에라도 남긴다.
 * @param {string} text
 */
async function tell(text) {
  const r = await sendTelegram(text.replace(/[<>&]/g, " "));
  if (!r.sent) logError(PHASE, `텔레그램을 못 보냄 — ${r.reason}`);
}

/** 문자를 실제로 보내는 회차인가 @param {string[]} argv */
const isLiveRun = (argv) => argv.includes("--live") && !argv.includes("--dry-run") && isLiveOn();

/** 발송 회차가 도는 동안 쥐는 포트. 저절로 나눠 주는 번호대(맥·Windows 49152~) 밖 */
const RUN_LOCK_PORT = 28714;

/**
 * 한 컴퓨터에서 발송 회차 하나만 — 둘이 겹치면 서로의 「보냄」 기록을 못 봐 같은 분께 두 통이 간다(옛 깃허브의 concurrency 가 하던 일).
 * 파일이 아니라 포트를 쥔다: 죽어도 운영체제가 바로 풀어, 남은 잠금이 다음 회차를 막지 않는다. 다른 컴퓨터와 겹치는 것은 못 막는다(보내는 곳은 맥미니 하나).
 * @returns {Promise<{ release: () => Promise<void> } | { code: string }>} 못 쥐면 code(이미 쥔 곳이 있으면 EADDRINUSE)
 */
export function holdRunLock(port = RUN_LOCK_PORT) {
  return new Promise((resolve) => {
    const srv = createServer((socket) => socket.destroy());
    srv.once("error", (/** @type {NodeJS.ErrnoException} */ err) => resolve({ code: err.code ?? err.message }));
    srv.listen(port, "127.0.0.1", () => {
      srv.unref(); // 잠금 때문에 프로세스가 안 끝나는 일이 없게
      resolve({ release: () => new Promise((done) => { srv.close(() => done()); }) });
    });
  });
}

// ── main ────────────────────────────────────────────────────

export async function main(argv = process.argv.slice(2)) {
  if (!isLiveRun(argv) || argv.includes("--test")) return runOnce(argv);
  const lock = await holdRunLock();
  if ("code" in lock) {
    const busy = lock.code === "EADDRINUSE";
    logError(PHASE, `회차를 시작하지 않음 — ${busy ? "다른 발송 회차가 도는 중" : `겹침 확인 실패(${lock.code})`}. 발송 0통`);
    await tell(busy
      ? "⏸ 분양알림을 시작하지 않음 — 다른 발송이 아직 도는 중이라, 같은 분께 두 통이 가지 않게 이번 것은 한 통도 보내지 않고 그만뒀습니다. 앞 발송의 결과 글을 기다려 주세요. 30분이 지나도 안 오면 맥미니의 notify-subscribers.log 를 보고 다시 돌려 주세요"
      : `🚨 분양알림을 시작하지 못함 — 다른 발송과 겹치는지 확인하지 못했습니다(${lock.code}). 한 통도 보내지 않았습니다. 맥미니를 다시 켠 뒤 접수일 전에 다시 돌려 주세요`);
    process.exit(1);
  }
  try {
    await runOnce(argv);
  } finally {
    await lock.release();
  }
}

/** 한 회차 @param {string[]} argv */
async function runOnce(argv) {
  const noDb = argv.includes("--dry-run");        // DB 쓰기 0 (판정 로그만)
  const wantLive = argv.includes("--live");
  const live = isLiveRun(argv); // 실발송
  const mode = live ? "live" : "dry_run";

  if (argv.includes("--test")) {
    if (!(await sendTestMessage(noDb))) process.exit(1);
    return;
  }

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    logError(PHASE, "SUPABASE_URL/SUPABASE_SERVICE_KEY 환경변수 필요");
    await tell("🚨 분양알림을 시작하지 못함 — 신청 자료를 읽을 주소나 열쇠가 설정 파일에 없습니다. 문자는 한 통도 나가지 않았습니다. 채운 뒤 접수일 전에 다시 돌려 주세요");
    process.exit(1);
  }
  if (wantLive && !live && !noDb) {
    log(PHASE, process.env.NOTIFY_LIVE_ON === "true"
      ? "--live 지정됐으나 SOLAPI 3종 또는 SUBSCRIBERS_OPT_OUT_SECRET 미설정 → dry_run 으로 강등"
      : "--live 지정됐으나 스위치 NOTIFY_LIVE_ON 이 true 가 아님 → dry_run 으로 강등");
  }

  const rpt = createReporter(PHASE);
  const sb = getSupabase();
  const todayStr = today();

  // 야간 전송 금지 — 예약 시각(월 14:00 KST)에 맡기지 않고 코드에 박아 손 실행·늦게 도는 회차까지 막는다
  const hour = kstHour();
  if (live && isNightKst(hour)) {
    log(PHASE, `KST ${hour}시 — 야간 전송 금지 시간대(08~21시 밖), 발송 보류 후 종료`);
    // 기록이 「성공」이라 감시는 못 잡는다 — 알리지 않으면 그 주 알림이 말없이 빠진다
    await tell(`⏸ 분양알림을 미룸 — 지금은 ${hour}시라 광고 문자를 보낼 수 없는 시간(밤 9시~아침 8시)입니다. 한 통도 보내지 않았습니다. ${hour >= SEND_HOUR_MAX ? "내일" : "오늘"} 아침 8시부터 밤 9시 사이에 다시 돌려 주세요. 080 전화로 거부한 번호도 그때 지웁니다`);
    rpt.skip(1); // 스캔 전 조기 종료 표식 — ok=0&&skip=0 빈성공(monitor ⑤-a) 오탐 차단 (리뷰 P2-2)
    const result = rpt.summary();
    await recordCollectorRun(PHASE, { ...result, errorMessage: `야간 보류 (KST ${hour}시)` });
    return;
  }

  /** 한 통도 보내지 않고 끝낸다 — 기록·텔레그램에 까닭을 남기고 exit 1. @param {string} why */
  const stopBeforeSending = async (why) => {
    logError(PHASE, `회차 멈춤 — ${why}. 발송 0통`);
    await tell(`🚨 분양알림 멈춤 — ${why}. 이번 회차는 한 통도 보내지 않았습니다. 고친 뒤 접수일 전에 다시 돌려 주세요`);
    rpt.fail(1);
    await recordCollectorRun(PHASE, { ...rpt.summary(), errorMessage: `회차 멈춤: ${why}` });
    process.exit(1);
  };

  // 0. 080 으로 거부한 번호의 신청부터 지운다 — 보낼 공고가 없는 주에도, 스위치를 끈 동안에도(개인정보 처리방침 3항)
  let refused = 0;
  if (wantLive && !noDb && hasLiveEnv() && !isNightKst(hour)) {
    try {
      const phones = await fetchRefusedPhones();
      for (let i = 0; i < phones.length; i += 200) {
        const { data, error } = await sb.from("subscribers").delete().in("phone", phones.slice(i, i + 200)).select("id");
        if (error) throw new Error(`신청 삭제 실패: ${error.message}`);
        refused += data?.length ?? 0;
      }
    } catch (err) {
      const why = `080 거부 목록을 처리하지 못함(${errText(err)})`;
      if (live) return stopBeforeSending(why);
      logError(PHASE, why);
      await tell(`⚠️ 분양알림 — ${why}. 문자 스위치가 꺼져 있어 문자는 원래 나가지 않는 회차입니다. 전화로 거부한 번호가 아직 남아 있을 수 있으니 고친 뒤 다시 돌려 주세요`);
    }
    if (refused > 0) log(PHASE, `080 거부 번호의 신청 ${refused}건 삭제`);
  }

  // 1. 이벤트 — 접수 시작 내일~+7일 (미래만)
  const schedRows = await selectAll(
    (s) => s.from("presale_schedule_official")
      .select("id, apartment_id, house_manage_no, special_receipt_bgnde, general_rank1_bgnde, pblanc_url"),
    sb,
    "id",
  );
  rpt.skip(schedRows.length); // 스캔 행 수 — 대상 0건 주간에도 skip>0 → monitor ②·⑤ 빈성공 오탐 차단
  const events = pickEvents(/** @type {any} */ (schedRows), todayStr);
  log(PHASE, `일정 스캔 ${schedRows.length}행 → 윈도우(${addDays(todayStr, 1)}~${addDays(todayStr, WINDOW_DAYS)}) 이벤트 ${events.length}건`);

  // 2. 활성 구독자
  const allSubs = /** @type {Array<{ id: number, phone: string, region: string|null, apartment_id: string|null, consent_source: string|null, consent_at: string|null }>} */ (
    await selectAll(
      (s) => s.from("subscribers")
        .select("id, phone, region, apartment_id, consent_source, consent_at").is("opt_out_at", null),
      sb,
      "id",
    ));
  const { eligible: subs, oldConsent, expired } = filterConsented(allSubs);
  const excluded = oldConsent + expired > 0 ? `보낼 수 없어 뺀 신청 — 광고 동의 없음 ${oldConsent} · 동의 2년 지남 ${expired}` : "";
  log(PHASE, `활성 구독자 ${allSubs.length}명 → 보낼 수 있는 ${subs.length}명${excluded && ` (${excluded})`}`);

  if (events.length === 0 || subs.length === 0) {
    log(PHASE, "이벤트 또는 구독자 0 — 발송 없음, 정상 종료");
    await tell(
      `📨 분양알림(${mode}) — 일정 스캔 ${schedRows.length} · 이벤트 ${events.length} · 구독자 ${subs.length} · 발송 0`
      + (refused > 0 ? ` · 080 거부로 삭제 ${refused}` : "")
      + (excluded && ` · ${excluded}`),
    );
    const result = rpt.summary();
    if (!noDb) await recordCollectorRun(PHASE, { ...result, errorMessage: excluded || undefined });
    return;
  }

  // 3. 이벤트 단지 정보 + 매칭
  //   세션635 다: 단지 구독자의 apartment_id 도 같이 읽어 묶음 열쇠(complex_key)를 안다 — 이벤트 단지만 읽으면
  //   옛 카드 id 로 구독한 손님의 열쇠를 몰라 같은 묶음 공고를 놓친다. 200개씩 나눠 묻는다.
  //   aptById 에 이벤트 아닌 단지가 들어가도 matchPairs 는 ev.aptId 로만 찾으므로 무해.
  const aptRows = /** @type {Array<{ id: string, name: string, region: string|null, complex_key: string|null }>} */ (
    await inChunks(rosterIds(events, subs), (chunk) => selectAll(
      (s) => s.from("apartments").select("id, name, region, complex_key").in("id", chunk), sb, "id")));
  const aptById = new Map(aptRows.map((a) => [a.id, { name: a.name, region: a.region }]));
  const bundleOf = makeBundleOf(aptRows);
  const pairs = matchPairs(subs, events, aptById, bundleOf);

  // 4. 이미 보낸 「전화번호 + 공고」 제외(`mayHaveGone`) — dry_run 은 live 승격 허용. 최근 6일 안에 문자가 나간 번호는 통째로 건너뛴다.
  //   같은 번호의 신청 행을 전부 거쳐 본다 — 이번에 매칭된 행이 아니라 다른 행으로 보냈을 수 있다.
  const matchedPhones = new Set(pairs.map((p) => p.sub.phone));
  const phoneById = new Map(allSubs.filter((s) => matchedPhones.has(s.phone)).map((s) => [s.id, s.phone]));
  /** @type {Set<string>} */
  const blocked = new Set();
  const logs = await inChunks([...phoneById.keys()], (chunk) => selectAll(
    (s) => s.from("notification_logs")
      .select("id, subscriber_id, apartment_id, house_manage_no, event_type, status, fail_reason, created_at")
      .in("subscriber_id", chunk),
    sb,
    "id",
  ));
  for (const l of logs) {
    if (l.event_type !== "receipt_start") continue; // 제2 이벤트 유형이 생겨도 서로 막지 않게 (리뷰 P2-4)
    // dry_run 모드 재실행은 dry_run 행도 제외 — 주간 반복 재기록(잡음) 방지.
    if (mayHaveGone(l) || (!live && l.status === "dry_run")) {
      blocked.add(noticeKey(phoneById.get(l.subscriber_id) ?? "", l.house_manage_no, l.apartment_id));
    }
  }
  const untold = pairs.filter((p) => !blocked.has(noticeKey(p.sub.phone, p.ev.houseNo, p.ev.aptId)));
  const recent = recentPhones(logs, phoneById, new Date());
  const fresh = untold.filter((p) => !recent.has(p.sub.phone));
  const recentCount = new Set(untold.filter((p) => recent.has(p.sub.phone)).map((p) => p.sub.phone)).size;
  const recentNote = recentCount > 0 ? `최근 6일 안에 문자가 나갔거나 나갔을 수 있어 건너뛴 분 ${recentCount}명` : "";
  // 먼저 신청한 사람부터 — allSubs 는 신청 번호 순이라 번호마다 처음 나온 자리가 신청 차례다. 거절된 적 있는 번호는 그 뒤에 선다.
  const order = new Map([...new Set(allSubs.map((s) => s.phone))].map((phone, i) => [phone, i]));
  const rejected = rejectedAt(logs, phoneById);
  const allUnits = groupByPhone(dedupeByPhone(fresh))
    .sort((a, b) => (rejected.get(a.phone) ?? 0) - (rejected.get(b.phone) ?? 0)
      || (order.get(a.phone) ?? 0) - (order.get(b.phone) ?? 0));
  const units = allUnits.slice(0, MAX_SENDS_PER_RUN);
  const overCap = allUnits.length - units.length;
  const capNote = overCap > 0 ? `상한 ${MAX_SENDS_PER_RUN}통을 넘어 못 보낸 ${overCap}통` : "";
  log(PHASE, `매칭 ${pairs.length}쌍 → 신규 ${fresh.length}쌍 → 보낼 문자 ${allUnits.length}통(번호마다 한 통)${capNote && ` — ${capNote}`}${recentNote && ` — ${recentNote}`}`);

  // 5. 잔액 — 모자라면 한 통도 보내지 않는다
  if (live && units.length > 0) {
    const need = units.length * LMS_PRICE_WON;
    let balance;
    try {
      balance = await fetchBalance();
    } catch (err) {
      return stopBeforeSending(`솔라피 잔액을 조회하지 못함(${errText(err)})`);
    }
    if (balance < need) {
      return stopBeforeSending(`솔라피 잔액 부족 — ${units.length}통에 약 ${need}원이 드는데 ${balance}원 남음`);
    }
  }

  // 6. 발송 직전 opt-out 재확인 (큐 생성~발송 사이 철회 레이스)
  const stillActive = new Set(
    (await inChunks([...new Set(units.flatMap((u) => u.notices.flatMap((n) => n.subRows.map((r) => r.id))))], (chunk) => selectAll(
      (s) => s.from("subscribers").select("id").in("id", chunk).is("opt_out_at", null), sb, "id"))).map((r) => r.id),
  );

  // 7. 발송 루프
  const secret = process.env.SUBSCRIBERS_OPT_OUT_SECRET || null;
  /** 단지를 정해 신청한 행 */
  const aptSubIds = new Set(allSubs.filter((s) => s.apartment_id).map((s) => s.id));
  let sentCount = 0, sentNotices = 0, failCount = 0, failStreak = 0, optedOut = 0, halt = "", lastFailure = "";
  for (const unit of units) {
    if (rpt.interrupted()) break;
    if (live && isNightKst(kstHour())) { halt = "밤 9시가 됨"; break; }
    const notices = unit.notices
      .map((n) => ({ ev: n.ev, subIds: n.subRows.map((r) => r.id).filter((id) => stillActive.has(id)) }))
      .filter((n) => n.subIds.length > 0);
    if (notices.length === 0) { optedOut++; continue; }
    const items = listComplexes(notices.map((n) => n.ev), aptById, bundleOf);
    const subIds = [...new Set(notices.flatMap((n) => n.subIds))];
    const rowCount = notices.reduce((sum, n) => sum + n.subIds.length, 0);
    const label = `${maskPhone(unit.phone)} ← ${items[0].apt.name}(${items[0].ev.receiptDate})`
      + `${items.length > 1 ? ` 외 ${items.length - 1}곳` : ""} · 공고 ${notices.length}건`;

    if (noDb) {
      log(PHASE, `  [판정만] ${label}`);
      rpt.success(rowCount);
      continue;
    }

    /** @param {string} status @param {string | null} failReason */
    const writeLogs = async (status, failReason) => {
      const rows = notices.flatMap(({ ev, subIds: ids }) => ids.map((id) => ({
        subscriber_id: id,
        apartment_id: ev.aptId,
        house_manage_no: ev.houseNo,
        event_type: "receipt_start",
        event_date: ev.receiptDate,
        channel: live ? "sms" : "dry_run",
        status,
        fail_reason: failReason,
        ...(live && { created_at: new Date().toISOString() }), // 모의 기록이 있던 행도 보낸 시각으로 — 한 주 한 통을 이 칸으로 센다
      })));
      const { error } = await sb.from("notification_logs").upsert(rows, {
        onConflict: "subscriber_id,apartment_id,house_manage_no,event_type",
      });
      if (error) throw new Error(`notification_logs upsert 실패: ${error.message}`);
    };

    let failure = "";
    try {
      if (!live) {
        await writeLogs("dry_run", null);
        log(PHASE, `  [dry_run 적재] ${label}`);
        rpt.success(rowCount);
        sentCount++;
        sentNotices += notices.length;
        continue;
      }
      // live: pending 선기록(멱등키 확보) → 발송 → 확정. 크래시 잔여 pending 은 재시도 금지.
      // 실발송 게이트(hasLiveEnv)가 비밀값을 확인했으므로 거부 주소는 늘 만들어진다.
      // 단지 행은 단지가 지워지면 같이 사라져 주소가 죽을 수 있다 — 지역·전국 신청 행 번호를 먼저 쓴다.
      const optOutUrl = stopUrl(/** @type {string} */ (secret), subIds.find((id) => !aptSubIds.has(id)) ?? subIds[0]);
      const picked = new Set(notices.filter((n) => n.subIds.some((id) => aptSubIds.has(id))).map((n) => bundleOf(n.ev.aptId)));
      const text = items.length === 1
        ? buildMessage(items[0].ev, items[0].apt, optOutUrl)
        : buildBundleMessage(items, optOutUrl, (aptId) => picked.has(bundleOf(aptId)));
      await writeLogs("pending", null);
      const r = await sendSms(unit.phone, text);
      if (r.sent) {
        await writeLogs("sent", null);
        await sb.from("subscribers")
          .update({ last_notified_at: new Date().toISOString() })
          .in("id", subIds);
        // notify_count 는 read-modify-write 레이스 회피를 위해 RPC 없이 행별 +1 생략 —
        // last_notified_at 만 갱신하고 정확 집계는 notification_logs 가 진실의 원천.
        log(PHASE, `  [발송] ${label}`);
        rpt.success(rowCount);
        sentCount++;
        sentNotices += notices.length;
      } else if (r.refused) {
        // 080 으로 거부한 번호 — 번호를 갖고 있을 까닭이 없다. 발송 기록은 FK CASCADE 로 같이 지워진다.
        const { data, error } = await sb.from("subscribers").delete().eq("phone", unit.phone).select("id");
        if (error) throw new Error(`080 거부 번호 삭제 실패: ${error.message}`);
        log(PHASE, `  [080 거부 → 신청 삭제] ${maskPhone(unit.phone)}`);
        rpt.skip(rowCount);
        refused += data?.length ?? 0;
      } else {
        failure = r.reason ?? "unknown";
        halt = r.halt ?? "";
        await writeLogs("failed", r.notAccepted ? NOT_ACCEPTED + failure : failure);
      }
    } catch (err) {
      failure = errText(err);
    }
    if (!failure) { failStreak = 0; continue; }
    logError(PHASE, `  [실패] ${maskPhone(unit.phone)} — ${failure}`);
    lastFailure = failure;
    rpt.fail(rowCount);
    failCount++;
    if (++failStreak >= FAIL_STREAK_MAX && !halt) halt = `연속 ${failStreak}통 실패(마지막 까닭: ${failure})`;
    if (halt) break;
  }

  // 8. 운영 요약 + 기록
  if (halt) {
    logError(PHASE, `회차 멈춤 — ${halt}`);
    await tell(`🚨 분양알림 멈춤 — ${halt}. 보낼 ${units.length}통 중 ${sentCount}통만 보냄. 고친 뒤 접수일 전에 다시 돌리면 아직 시도하지 않은 분과 솔라피가 받지 않은 분에게만 나갑니다(보낸 분과 나갔는지 모르는 분은 빠집니다)`);
  }
  await tell(
    `📨 분양알림(${mode}) — 일정 스캔 ${schedRows.length} · 이벤트 ${events.length} · 구독자 ${subs.length} · `
    + `매칭 ${pairs.length}쌍 · 신규 ${fresh.length}쌍 · ${live ? "발송" : "기록"} ${sentCount}통(공고 ${sentNotices}건) · 실패 ${failCount}통`
    + (lastFailure && !halt ? `(마지막 까닭: ${lastFailure})` : "") // 멈춘 회차는 위 글에 있다
    + (optedOut > 0 ? ` · 철회제외 ${optedOut}명` : "")
    + (refused > 0 ? ` · 080 거부로 삭제 ${refused}` : "")
    + (capNote && ` · ${capNote}(오늘 다시 돌리면 이어서 나갑니다)`)
    + (excluded && ` · ${excluded}`)
    + (recentNote && `\n${recentNote}`),
  );
  const result = rpt.summary();
  const note = [halt && `회차 멈춤: ${halt}`, capNote, excluded].filter(Boolean).join(" · ");
  if (!noDb) await recordCollectorRun(PHASE, { ...result, errorMessage: note || undefined });
  if (result.fail > 0) process.exit(1);
}

/**
 * 회차가 예상 못 한 오류로 죽었을 때 — 맥미니에는 깃허브의 「실행 실패」 알림이 없어 여기서 직접 알린다.
 * @param {unknown} err @param {string[]} [argv]
 */
export async function reportCrash(err, argv = process.argv.slice(2)) {
  logError(PHASE, err instanceof Error ? (err.stack ?? err.message) : String(err));
  const why = errText(err).slice(0, 200);
  await tell(`🚨 분양알림이 도중에 멈춤 — ${why}. ${isLiveRun(argv)
    ? "일부만 나갔을 수 있습니다. 맥미니의 notify-subscribers.log 를 보고, 고친 뒤 접수일 전에 다시 돌려 주세요(이미 보낸 분은 빠집니다)"
    : "문자를 보내지 않는 회차였습니다. 까닭을 고친 뒤 다시 돌려 주세요"}`);
}

const isCLI = !!process.argv[1] && import.meta.url.endsWith(
  process.argv[1].replace(/\\/g, "/").split("/").pop() ?? "",
);
if (isCLI) {
  main().catch(async (err) => {
    await reportCrash(err);
    process.exit(1);
  });
}
