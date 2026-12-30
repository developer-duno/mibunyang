// @ts-check
/**
 * 텔레그램 알림 전송 모듈 (수집기 실패 알림 시스템).
 *
 * 텔레그램 봇 API sendMessage 를 HTTP 1회 호출한다.
 * 전송 실패가 호출자(감시 스크립트)를 멈추면 안 되므로 — 절대 throw 하지 않는다.
 *
 * 필요 환경변수:
 *   TELEGRAM_BOT_TOKEN — @BotFather 로 발급한 봇 토큰
 *   TELEGRAM_CHAT_ID   — 알림을 받을 채팅 ID
 */

/**
 * 텔레그램으로 메시지 1건 전송. 토큰/채팅ID 가 없으면 조용히 스킵한다.
 * @param {string} text 보낼 메시지 (HTML parse_mode)
 * @param {{ entities?: Array<{ type: string, offset: number, length: number }> }} [opts]
 *   entities 를 주면 글을 그대로 보내고 굵게 등은 위치로 지정한다(parse_mode 안 씀 — `<`·`&` 가 섞여도 거절되지 않는다)
 * @returns {Promise<{ sent: boolean, reason?: string }>}
 */
export async function sendTelegram(text, { entities } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    return { sent: false, reason: "TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID 미설정" };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        ...(entities ? { entities } : { parse_mode: "HTML" }),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { sent: false, reason: `텔레그램 API ${res.status}: ${body.slice(0, 200)}` };
    }
    return { sent: true };
  } catch (err) {
    // 네트워크 오류·타임아웃 — 알림 실패가 감시를 멈추면 안 됨
    return { sent: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * ISO 시각 문자열을 한국시각(KST) 표기로 바꾼다. 예: "5/17 14:03 KST".
 * 입력이 비었거나 파싱 불가하면 빈 문자열을 반환한다(호출처에서 줄 생략).
 * @param {string | undefined | null} iso
 * @returns {string}
 */
export function toKst(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  // en-CA + Asia/Seoul → "2026-05-17, 14:03" 형태로 안정 출력 후 "5/17 14:03 KST" 로 가공
  const parts = d.toLocaleString("en-CA", {
    timeZone: "Asia/Seoul",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const m = parts.match(/(\d{2})[-/](\d{2}),?\s+(\d{2}):(\d{2})/);
  if (!m) return "";
  return `${Number(m[1])}/${Number(m[2])} ${m[3]}:${m[4]} KST`;
}

/**
 * 텔레그램 HTML parse_mode 에서 안전하도록 < > & 를 치환한다.
 * 사용자/외부 데이터(수집기명·detail·상세 줄)에만 적용 — <b> 태그는 formatIssue 가 직접 넣는다.
 * @param {string} s
 * @returns {string}
 */
function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** conclusion 영문 → 한글 라벨 (GitHub Actions UI 영문 1:1 매핑). */
export const CONCLUSION_LABEL = {
  failure: "실패",
  cancelled: "취소",
  timed_out: "시간 초과",
};

/** 이슈 종류별 조치 가이드 — fail 은 conclusion 별 분기, 나머지는 단일 문자열. */
const ACTION_GUIDE = {
  fail: {
    failure: "[조치] run 로그에서 실패한 단계 확인 후 다시 실행(Re-run)하세요.",
    cancelled: "[조치] concurrency 큐 또는 GitHub Actions billing 한도를 확인하세요. 자동 재시도가 도착하는 경우도 많으니 1시간 후 재평가하세요.",
    timed_out: "[조치] run 로그의 단지 당 처리 시간을 확인 후 timeout-minutes 조정 또는 데이터 분할을 검토하세요.",
  },
  empty: "[조치] 수집기 소스(API·크롤링) 응답을 점검하세요 — 원본이 0건인지, 파이프라인이 끊겼는지 확인.",
  stale: "[조치] 워크플로 cron 트리거와 Actions 활성화 상태를 점검하고, 필요하면 수동으로 1회 실행하세요.",
  nulls: "[조치] 해당 수집기의 최근 run 로그와 소스 API 변경 여부를 확인하세요 (필드 누락·스키마 변경 의심).",
  "region-unresolved": "[조치] KOSIS 원문의 C1_NM 표기가 바뀌었는지 확인 — 통합 시도(전남광주 등)면 시군구로 가를 수 없어 값이 빠진다. 표기를 _shared.mjs REGION_MAP/resolveRegionName 에 반영하고 해당 수집기를 1회 재실행하세요 (룰: .claude/rules/collectors/admin-district-code-reform.md).",
  "applyhome-unsold": "[조치] (a) 만료인데 청약홈 값: kosis-unsold 로그의 [C6 만료] 줄로 왜 안 덮였는지(매칭 실패·50% 보류·임대) 확인 / (b) 공고일 없음: 청약홈 원문 공고일을 backfill-unsold-source.mjs --plan= 으로 채움 / (c) 완판인데 값 남음: 그 값이 어느 회차 것인지 확인 (규칙 = collect-unsold-kosis.mjs shouldSkipKosisFill 머리말 C6). (i) 미래 기준일 = 본문 id 의 기준일(unsold_as_of)을 고쳐 다시 반영(그 전까지 수집기·화면은 그 값을 존중하지 않음 · 세션697).",
  "kapt-window": "[조치] 그 회차의 러너 시작 시각(kosis-local.log · naver-collect.log)이 그집얼마 K-apt 창(scripts/collectors/_match-gates.mjs SIBLING_KAPT_WINDOWS_KST)과 겹쳤는지 보세요 — 놓친 날 보충·늦게 켜진 날이면 창 밖 시각에 그 수집기를 1회 다시 돌리고, 정기 시각이 늘 겹치면 러너 시각을 옮깁니다(scripts/monitor-collectors.mjs checkKaptWindowSkips).",
  "trade-deals-dup": "[조치] 같은 열쇠(코드|월|종류)에 실거래 회차(batch)가 둘 이상 남았습니다 — 위 줄의 완성/미완성을 보세요. 읽는 쪽은 가장 새 완성 batch 만 봅니다. 완성 batch 가 없으면 그 달을 --months 로 다시 수집하고, 회차가 겹쳤거나 죽었는지 collect-trades 로그의 'trade_deals' 줄로 확인합니다(scripts/collectors/_trade-deals.mjs saveDealsForKey).",
  "trade-deals-hwaseong": "[조치] 그 화성 코드로 실거래 API 를 1회 직접 불러 0건인지 보세요 — 0건이면 코드표(_shared.mjs HWASEONG_LAWD_CODES) 문제, >0 이면 수집기 결함입니다(.claude/rules/collectors/admin-district-code-reform.md §1).",
  "trade-deals-ratio": "[조치] collect-trades 로그의 'trade_deals:' 요약 줄(넣음·0건 열쇠·쓰기 실패 열쇠)과 trades 저장 줄을 맞대 보세요 — 한쪽 쓰기가 빠진 달이면 그 달을 --months 로 다시 수집합니다(scripts/monitor-collectors.mjs checkTradeDealsHealth).",
  "trade-deals-norun": "[조치] 그 시각 앞뒤의 로컬 러너 로그(kosis-local.log)와 PC 재시작 기록을 보세요 — 실거래 수집 회차가 끝 기록 없이 죽었으면 trades 는 저장되지 않았으니 창 밖 시각에 collect-trades 를 1회 다시 돌립니다(scripts/monitor-collectors.mjs tradeDealsRunState).",
  "trade-links-stale": "[조치] collect-trade-stats.yml 실행 로그의 'Assign trade links' 단계를 보세요 — 실패했으면 그 머리말(LINK_BREAKER·LINK_PLAN_MISMATCH·LINK_NO_TABLE 등)대로: 차단기면 미리보기(--out) 명단을 승인받아 --apply-from 으로 반영합니다(scripts/collectors/assign-trade-links.mjs).",
  "trade-links-sibling": "[조치] 위 열쇠를 함께 쓰는 단지들이 정말 같은 단지인지 보세요 — 다르면 docs/audits/trade-link-decisions.json 에 rejected 로, 같은 단지인데 묶음 열쇠가 갈렸으면 docs/audits/same-complex-exceptions.json 에 always 로 적습니다(PR — 사장님 승인). 묶기는 이런 짝을 hold 로 두므로 active 면 판정 파일이나 쓰기 경로를 의심합니다(scripts/monitor-collectors.mjs checkTradeLinksHealth).",
  "trade-links-hold-aging": "[조치] 위 hold 줄을 보고 같은 단지면 active, 아니면 rejected 로 docs/audits/trade-link-decisions.json 에 적습니다(PR — 사장님 승인). 미리보기(--out)의 holds 명단에 이름·거래 이름·유사도가 있습니다(scripts/monitor-collectors.mjs checkTradeLinksHealth).",
  "ownership-drift": "[조치] 정본에 없는 칸이면 누가 만들었는지(대시보드 손 DDL·그집얼마 마이그) 확인해 supabase/ownership.json 의 그 표 columns 에 주인 묶음으로 등재하는 PR 을 올립니다(합치면 그집얼마에 통보 이슈 자동). DB 에 없는 칸이면 지운 마이그가 맞는지 보고 정본에서 뺍니다(scripts/monitor-collectors.mjs checkOwnershipColumns · 설계서 docs/superpowers/specs/2026-10-09-shared-db-ownership-registry-design.md).",
  "notice-cross-bundle": "[조치] 위 공고가 정말 두 단지에 걸친 공고인지 보세요 — 맞으면 docs/audits/applyhome-notice-decisions.json 에 active 로 두 행을 적고, 아니면 collect-applyhome-detail.mjs --dry-run --out=<새 파일> 로 정리 명단을 떠서 승인받은 뒤 --apply-from 으로 지웁니다(PR — 사장님 승인 · scripts/monitor-collectors.mjs checkNoticeCrossBundle).",
  "notice-markers": "[조치] 그 회차의 Actions 로그(collect-applyhome-detail)에서 \"사람 판정 필요\" 줄을 보고, UNRESOLVED 공고는 docs/audits/applyhome-notice-decisions.json 에 active·rejected·skip 으로 적습니다(PR — 사장님 승인). MANUAL_MISSING 은 판정 파일의 단지 id 가 표에서 사라진 것이라 그 줄을 고칩니다. SKIP 은 다음 회차가 깨끗하면 저절로 그치고, 이어지면 이유(행 수 불일치·중단)를 봅니다. NO_EVIDENCE 는 지우지 않고 둔 행 수라 늘었을 때만 미리보기(--dry-run --out)로 명단을 봅니다(scripts/monitor-collectors.mjs checkNoticeMarkers).",
  "price-history-floor": "[조치] 그집얼마 정부 줄 정리(#741)가 조건 밖 줄을 지웠을 수 있음 — 그집얼마(naver-estate-web) 창에 알리고, 그집얼마 삭제 직전 덤프(D:\\db-backups\\naver-estate\\) 확인. 단지 표(complexes) 행 삭제로 ON DELETE CASCADE 가 같이 지웠을 수도 있음. 바닥값은 손으로만 바꿉니다(scripts/monitor-collectors.mjs PRICE_HISTORY_FLOORS).",
  "govlist-health": "[조치] GOVLIST_SKIP 이면 그 출처 누리집(대구 게시판·충남 행정자료실)에 새 달 명단이 올라왔는지 보세요 — not_newer(게시 지연)는 올라오면 저절로 그칩니다. header·fetch 는 파일 형식·주소가 바뀐 것이라 _govlist-parse.mjs·_govlist-fetch.mjs 를 고칩니다. GOVLIST_DROP 이면 원문 파일과 unsold_gov_list 그 기준월 행을 맞대 봅니다(scripts/monitor-collectors.mjs checkGovlistSkips·checkGovlistDrop).",
  "seo-thin": "[조치] 위 명단을 보고, Vercel 배포 빌드 로그(Deployments → 그 배포 → Build Logs)의 '[postbuild-prerender] 얇은 단지' 줄(수·명단)을 보세요 — 안전선(15) 초과면 주변 시세·병원·분양가 칸이 통째로 빈 수집 사고인지 data-audit 로 확인하고, 고친 뒤 다시 배포합니다. JSON 이 아니면(HTML) 기록 파일이 배포에 빠진 것이라 빌드 단계를 봅니다(scripts/postbuild-prerender.mjs SEO_THIN_CAP · scripts/monitor-collectors.mjs checkSeoThin).",
  "seo-body-error": "[조치] Vercel 배포 빌드 로그(Deployments → 그 배포 → Build Logs)의 '[postbuild-prerender] 단지 장 본문 실패' 줄(id·오류 첫 줄)을 보고 그 단지 자료나 본문 코드(src/utils/aptStaticBody.mjs)를 고친 뒤 다시 배포합니다 — 그 장은 고칠 때까지 검색 제외·사이트맵 밖입니다. 실패가 15곳을 넘으면 빌드가 멈춰 어제 배포가 유지됩니다(scripts/postbuild-prerender.mjs buildAptPages).",
  "seo-built-at": "[조치] Vercel Deployments 에서 그날 'data: daily refresh' 커밋의 배포가 실패했는지(빌드 로그 끝 오류)·Instant Rollback 으로 옛 배포에 고정됐는지 보고, 고쳐 다시 배포하거나 롤백을 풉니다(Promote) — builtAt 이 아예 없으면 운영이 이 기능 전의 옛 빌드라는 뜻입니다(scripts/monitor-collectors.mjs checkSeoThinBuiltAt).",
  "kosis-listed-cap": "[조치] 위 단지들의 KOSIS 추정이 명단 총분양(unsold_listed_total)을 넘어 상한으로 깎였습니다 — 그 단지의 명단 원문 총분양과 묶음 세대수가 맞는지 보고, 명단 총분양이 틀렸으면 지자체 명단 표(unsold_gov_list)·apartments.unsold_listed_total 을 확인합니다. 전체 명단은 그 회차 kosis-unsold 로그의 [명단 총분양 상한] 줄(scripts/monitor-collectors.mjs checkListedCapNew).",
  "rule-expiry": "[조치] 그 상수의 근거 기관 발표(지방 스트레스 가산 = 금융위원회의 다음 발표)를 찾아 원문 링크와 함께 상수·마지막 유효일을 고치는 PR 을 냅니다 — 날짜가 지나도 상수가 그대로면 고칠 때까지 매일 알립니다(scripts/monitor-collectors.mjs checkRuleExpiry).",
  "check-failed": "[조치] Actions 로그에서 그 번호(⑦~㉕) 줄의 오류를 보고 칸 이름 변경·칸 삭제·표 권한 변경을 확인하세요 — 고친 뒤 monitor 를 수동 1회 실행해 이 알림이 사라지는지 봅니다(scripts/monitor-collectors.mjs runDailyGuardedChecks).",
  "sgis-map-pending": "[조치] 마이그(20261008000000_apartments_sgis_emd.sql)가 적용됐는지 확인한 뒤 node scripts/collectors/sgis-map-emd.mjs --dry-run --impact-out=<절대경로> 로 전이표(쓸 행 수 planned.ok)를 만들어 사장님 승인 → --first-run --expect-ok=<그 숫자> 로 첫 회차를 돌립니다. 그 전까지 매주 화요일 실행은 아무것도 안 씁니다.",
  "sgis-map-sido-mismatch": "[조치] 같은 수집기를 --dry-run --impact-out=<절대경로> 로 돌려 sidoMismatch 명단(단지·응답 주소)을 보고, 좌표가 틀렸으면 fix-placeholder-addresses.mjs 로 고칩니다 — 고치기 전까지 그 단지는 SGIS 코드가 비어 있습니다(쓰지 않음).",
  "local-failure": "[조치] 그 수집기를 돌린 곳의 로그 — 로컬 러너(naver-collect.log · kosis-local.log · childcare-local.log — 예: infra → kosis-local.log) 또는 GitHub Actions 수집기(예: schools → collect-naver-listings-incremental.yml 실행 로그) — 와 collector_runs.error_message 를 보세요 — STEP_FAILED 는 네이버 파이프라인의 끊긴 단계, 차단기 문구는 수집기가 일부러 멈춘 것입니다. 고친 뒤 그 수집기를 1회 다시 돌립니다(scripts/monitor-collectors.mjs checkLocalFailures).",
  "dsr-shape": "[조치] Actions collect-trade-stats 최근 회차 로그의 'dsr40pass: N통과 / M미통과 / K비움' 줄과 src/constants/regulations.ts(대출 규정)·scripts/collectors/trade-stats.mjs calcDsr40pass 를 확인 → 고친 뒤 collect-trade-stats 수동 1회(정기 회차는 매월 8·22일 01시 KST)(scripts/monitor-collectors.mjs checkDsrShape).",
  "kakao-cycle-deferred": "[조치] 집 PC 러너 로그(kosis-local.log) 그 회차의 '대상 800 · 다음 회차로 넘김 N' 줄을 보고, 좌표 있는 단지 수가 늘었는지(800 × 회차 수를 넘김)·상한(infra-kakao.mjs DEFAULT_MAX_APTS)이 바뀌었는지 확인합니다(scripts/monitor-collectors.mjs checkKakaoDeferred).",
  "kakao-cycle-null": "[조치] 위 단지가 좌표를 최근에 받았으면 다음 화·금 05:30 회차 뒤 저절로 사라집니다 — 이틀 넘게 남으면 집 PC 러너 로그(kosis-local.log)의 그 회차 infra-kakao(「교통 값 없음」이면 transport-tago) 부분에서 그 단지 이름의 오류 줄을 봅니다. 로그에 그 화·금 회차가 아예 없으면(집 PC 가 꺼져 있던 날) 러너가 다음에 돌 때 한 번 메우고, 급하면 집 PC 에서 node scripts/kosis-local-runner.mjs --date=YYYY-MM-DD(빠진 화·금 날짜 — 그날 항목이 전부 돕니다)로 보충합니다(scripts/monitor-collectors.mjs checkKakaoNullAfterCycle).",
  "link-dead": "[조치] 위 주소를 브라우저로 열어 글이 옮겨졌는지·지워졌는지 보고 그집얼마 쪽에 확인합니다 — 새 주소면 그 상수(src/components/detail/FundingPlanner.tsx LOAN_FILTER_POST.href)를 고치는 PR, 글이 없어졌으면 링크를 뺄지 사장님께 여쭙니다(화면이 바뀜)(scripts/monitor-collectors.mjs judgeLinkResponse).",
  outage: "[조치] raw API 1회 호출(curl)로 500/503/타임아웃 확인 후 외부 공식 공지(점검/장애) grep — 의심 확정 시 BACKLOG.md 1줄 박힘 (룰: .claude/rules/workflows/external-api-outage-policy.md).",
};

/**
 * 수집기 이상 1건을 텔레그램 메시지 텍스트로 만든다.
 * @param {{
 *   kind: "fail" | "empty" | "stale" | "nulls" | "outage" | "region-unresolved" | "applyhome-unsold" | "check-failed" | "local-failure" | "kapt-window" | "trade-deals-dup" | "trade-deals-hwaseong" | "trade-deals-ratio" | "trade-deals-norun" | "trade-links-stale" | "trade-links-sibling" | "trade-links-hold-aging" | "sgis-map-pending" | "sgis-map-sido-mismatch" | "ownership-drift" | "notice-cross-bundle" | "notice-markers" | "price-history-floor" | "seo-thin" | "govlist-health" | "rule-expiry" | "kosis-listed-cap" | "seo-body-error" | "seo-built-at" | "dsr-shape" | "kakao-cycle-deferred" | "kakao-cycle-null" | "link-dead",
 *   collector: string,
 *   detail: string,
 *   conclusion?: "failure" | "cancelled" | "timed_out",
 *   url?: string,
 *   lines?: string[],
 *   at?: string,
 * }} issue
 * @returns {string}
 */
export function formatIssue(issue) {
  const emoji = { fail: "🔴", empty: "⚠️", stale: "🕒", nulls: "📉", outage: "🚨", "region-unresolved": "🗺️", "applyhome-unsold": "🏠", "check-failed": "🧯", "local-failure": "🛑", "kapt-window": "⏸️", "trade-deals-dup": "🧾", "trade-deals-hwaseong": "🧾", "trade-deals-ratio": "🧾", "trade-deals-norun": "🧾", "trade-links-stale": "🔗", "trade-links-sibling": "🔗", "trade-links-hold-aging": "🔗", "sgis-map-pending": "🧭", "sgis-map-sido-mismatch": "🧭", "ownership-drift": "🗂️", "notice-cross-bundle": "📋", "notice-markers": "📋", "price-history-floor": "📉", "seo-thin": "🔎", "govlist-health": "📋", "rule-expiry": "⏳", "kosis-listed-cap": "🧢", "seo-body-error": "🔎", "seo-built-at": "🚧", "dsr-shape": "🧮", "kakao-cycle-deferred": "🗺️", "kakao-cycle-null": "🗺️", "link-dead": "🔗" }[issue.kind];
  const conclusionKey = issue.conclusion;
  const title = issue.kind === "fail"
    ? `수집기 ${(conclusionKey ? /** @type {any} */ (CONCLUSION_LABEL)[conclusionKey] : undefined) ?? "이상"}`
    : { empty: "데이터 0건 수집", stale: "수집기 미발화", nulls: "NULL 급증", outage: "외부 API 장기 중단", "region-unresolved": "시도 이름 못 맞춤", "applyhome-unsold": "청약홈 미분양 값 점검", "check-failed": "감시 점검 실행 실패", "local-failure": "수집기 실패(로컬·Actions)", "kapt-window": "그집얼마 K-apt 창 때문에 건너뜀", "trade-deals-dup": "실거래 원문 표 중복 회차", "trade-deals-hwaseong": "화성 실거래 코드 0행", "trade-deals-ratio": "실거래 원문 표 행 수 어긋남", "trade-deals-norun": "실거래 수집 회차 기록 없음", "trade-links-stale": "단지↔거래 묶기 미실행", "trade-links-sibling": "다른 단지가 같은 거래 열쇠 공유", "trade-links-hold-aging": "단지↔거래 보류 판정 대기 오래됨", "sgis-map-pending": "SGIS 행정동 매핑 첫 회차 대기", "sgis-map-sido-mismatch": "SGIS 매핑 시도 불일치(안 씀)", "ownership-drift": "공유 DB 칸이 소유권 정본과 다름", "notice-cross-bundle": "청약홈 공고가 다른 단지 묶음에 같이 붙음", "notice-markers": "청약홈 공고 정리 경고 표식", "price-history-floor": "시세 이력 지우면 안 되는 줄이 줄어듦", "seo-thin": "얇은 단지 검색 제외 안전선", "govlist-health": "지자체 미분양 명단 수집 경고", "rule-expiry": "기준일 상수 만료 임박", "kosis-listed-cap": "명단 총분양 상한에 새로 걸린 단지", "seo-body-error": "단지 장 본문 실패(얇은 본문으로 나감)", "seo-built-at": "오늘 화면 자료가 배포에 안 실림", "dsr-shape": "DSR 40% 통과 칸이 한 값으로 쏠림", "kakao-cycle-deferred": "카카오 첫 사이클 뒤에도 다음 회차로 넘김", "kakao-cycle-null": "카카오 값이 빈 단지 남음", "link-dead": "바깥 글 링크 응답 이상" }[issue.kind];
  const out = [`${emoji} <b>${title}</b>`, escapeHtml(issue.collector), escapeHtml(issue.detail)];
  // 상세 줄 — 점검 함수가 미리 만든 사람 말 문장들
  for (const line of issue.lines ?? []) out.push(escapeHtml(line));
  const kst = toKst(issue.at);
  if (kst) out.push(`시각: ${kst}`);
  if (issue.url) out.push(`→ ${issue.url}`);

  // 조치 가이드: fail 만 conclusion 별 분기, 나머지 kind 는 단일 문자열.
  const guide = issue.kind === "fail"
    ? (conclusionKey ? /** @type {any} */ (ACTION_GUIDE.fail)[conclusionKey] : undefined) ?? ACTION_GUIDE.fail.failure
    : ACTION_GUIDE[issue.kind];
  // 조치 문구도 escape — `<절대경로>` 같은 자리표시가 HTML 태그로 읽혀 메시지 전체가 400 으로 거절됐다(세션652, 10/20 ⑱).
  out.push(typeof guide === "string" ? escapeHtml(guide) : guide);

  return out.join("\n");
}

/**
 * 공개 GitHub Actions 콘솔용 이슈 포맷 — `formatIssue` 와 달리 감시 ⑩(db-permissions) 이슈는
 * `lines`(표·칸·정책·SECURITY DEFINER 함수 이름)를 버리고 개수 요약(`detail`)만 남긴다.
 *
 * 저장소가 공개이고 이 감시는 GitHub Actions 콘솔 로그에도 찍히는데, 그 로그는 인터넷에
 * 공개된다. 세부는 텔레그램(`buildMessages`→`formatIssue`)로만 전달하고, 콘솔에는 "무엇이
 * 몇 건 걸렸는지"만 남긴다(사장님 결정). 그 밖의 기존 감시 이슈는 그대로 `formatIssue` 를 쓴다
 * — 콘솔 출력 형태가 바뀌지 않는다.
 * @param {Parameters<typeof formatIssue>[0]} issue
 * @returns {string}
 */
export function formatIssueForConsole(issue) {
  if (issue.collector !== "db-permissions") return formatIssue(issue);
  const emoji = { fail: "🔴", empty: "⚠️", stale: "🕒", nulls: "📉", outage: "🚨", "region-unresolved": "🗺️", "applyhome-unsold": "🏠", "check-failed": "🧯", "local-failure": "🛑", "kapt-window": "⏸️", "trade-deals-dup": "🧾", "trade-deals-hwaseong": "🧾", "trade-deals-ratio": "🧾", "trade-deals-norun": "🧾", "trade-links-stale": "🔗", "trade-links-sibling": "🔗", "trade-links-hold-aging": "🔗", "sgis-map-pending": "🧭", "sgis-map-sido-mismatch": "🧭", "ownership-drift": "🗂️", "notice-cross-bundle": "📋", "notice-markers": "📋", "price-history-floor": "📉", "seo-thin": "🔎", "govlist-health": "📋", "rule-expiry": "⏳", "kosis-listed-cap": "🧢", "seo-body-error": "🔎", "seo-built-at": "🚧", "dsr-shape": "🧮", "kakao-cycle-deferred": "🗺️", "kakao-cycle-null": "🗺️", "link-dead": "🔗" }[issue.kind];
  return [`${emoji} <b>DB 권한 점검</b>`, escapeHtml(issue.collector), escapeHtml(issue.detail)].join("\n");
}

/** 텔레그램 1개 메시지 글자수 한도(4096). 여유를 둬 4000 에서 자른다. */
const TELEGRAM_MAX_CHARS = 4000;
/** 이슈와 이슈 사이 구분선. */
const ISSUE_SEPARATOR = "\n\n———\n\n";

/**
 * 잘린 끝에 남은 미완성 HTML 엔티티(`&` 로 시작하고 `;` 없이 끝나는 조각)를 지운다.
 * @param {string} s
 * @returns {string}
 */
function stripDanglingEntity(s) {
  return s.replace(/&[a-zA-Z#0-9]*$/, "");
}

/**
 * 텍스트 블록 1개를 maxLen 이하로 맞춘다. 이슈 1건이 그 자체로 한도를 넘을 때 쓴다.
 * 길이가 maxLen 이하면 그대로 반환하고, 넘으면 `\n` 경계에서만 위에서부터 줄을 담아
 * 전체가 maxLen 이하가 되게 하고 마지막에 생략 안내 줄을 붙인다.
 * 첫 줄 하나만으로도 maxLen 을 넘으면 그 줄 자체를 잘라 담되, 잘린 끝의 미완성 HTML
 * 엔티티(`&amp` 처럼 `;` 없이 끊긴 조각)는 지운다 — 남기면 텔레그램이 400 을 낸다.
 * @param {string} block
 * @param {number} maxLen
 * @returns {string}
 */
export function fitBlock(block, maxLen) {
  if (block.length <= maxLen) return block;
  const lines = block.split("\n");
  /** @type {string[]} */
  const kept = [];
  let used = 0;
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const addLen = line.length + (kept.length > 0 ? 1 : 0); // 줄바꿈 1자
    if (used + addLen > maxLen) break;
    kept.push(line);
    used += addLen;
  }
  const skippedCount = lines.length - kept.length;
  if (kept.length === 0) {
    // 첫 줄 하나만으로 이미 한도 초과 — 그 줄 자체를 잘라 담는다.
    const suffix = `\n… (이하 ${lines.length}줄 생략 — 텔레그램 글자 수 한도)`;
    const cut = stripDanglingEntity(lines[0].slice(0, Math.max(0, maxLen - suffix.length)));
    return `${cut}${suffix}`;
  }
  const suffix = `\n… (이하 ${skippedCount}줄 생략 — 텔레그램 글자 수 한도)`;
  let result = kept.join("\n");
  // suffix 를 더해도 한도를 넘으면 kept 뒤쪽 줄을 더 덜어낸다.
  while (result.length + suffix.length > maxLen && kept.length > 0) {
    kept.pop();
    result = kept.join("\n");
  }
  const finalSkipped = lines.length - kept.length;
  return `${result}\n… (이하 ${finalSkipped}줄 생략 — 텔레그램 글자 수 한도)`;
}

/**
 * 이슈 목록을 텔레그램 메시지 문자열로 합친다.
 * 평소엔 1통으로 모으고, 한도를 넘으면 이슈 경계에서 여러 통으로 나눈다.
 * 이슈 1건 자체가 한 통(헤더 포함)보다 크면 `fitBlock` 으로 줄 단위로 잘라 생략 줄을
 * 붙인다 — 그래서 모든 통은 항상 한도 이하이고, 첫 통은 항상 헤더 + 첫 이슈를 함께 담는다
 * (헤더만 담긴 통은 생기지 않는다).
 * @param {Array<{ kind: "fail"|"empty"|"stale"|"nulls"|"outage"|"region-unresolved"|"applyhome-unsold"|"check-failed"|"local-failure"|"kapt-window"|"trade-deals-dup"|"trade-deals-hwaseong"|"trade-deals-ratio"|"trade-deals-norun"|"trade-links-stale"|"trade-links-sibling"|"trade-links-hold-aging"|"sgis-map-pending"|"sgis-map-sido-mismatch"|"ownership-drift"|"notice-cross-bundle"|"notice-markers"|"price-history-floor"|"seo-thin"|"govlist-health"|"rule-expiry"|"kosis-listed-cap"|"seo-body-error"|"seo-built-at"|"dsr-shape"|"kakao-cycle-deferred"|"kakao-cycle-null"|"link-dead", collector: string, detail: string, url?: string, lines?: string[], at?: string }>} issues
 * @returns {string[]} 전송할 메시지 배열 (이슈 0건이면 빈 배열)
 */
export function buildMessages(issues) {
  if (issues.length === 0) return [];
  const header = `🛎 <b>수집기 감시 — 이상 ${issues.length}건</b>`;
  const blockLimit = TELEGRAM_MAX_CHARS - header.length - ISSUE_SEPARATOR.length;
  const blocks = issues.map((issue) => fitBlock(formatIssue(issue), blockLimit));

  /** @type {string[]} */
  const messages = [];
  let current = header;
  for (const block of blocks) {
    const candidate = `${current}${ISSUE_SEPARATOR}${block}`;
    if (candidate.length <= TELEGRAM_MAX_CHARS) {
      current = candidate;
      continue;
    }
    // 한도 초과 — 지금까지 모은 통을 닫고 새 통 시작
    messages.push(current);
    current = block;
  }
  messages.push(current);
  return messages;
}
