// @ts-check
/**
 * 수집기 감시 매일 아침 브리핑 조립 모듈 (세션 478).
 *
 * 기존 감시(monitor-collectors.mjs)는 "이상(고장)이 있을 때만" 텔레그램을 보내 정상이면 침묵했다.
 * "얼마나 잘 수집되고 있나"를 매일 아침 1통으로 보여주는 정기 브리핑을 신설한다 (사장님 요청).
 *
 * 이 모듈은 부작용 없는 순수 함수만 — DB/텔레그램 I/O 는 호출자(monitor-collectors.mjs)가 한다.
 * 그래서 fake 입력으로 테스트 가능하고, 문구 조립 로직이 격리된다.
 */
import { parseInfraRowMissing } from "./collectors/_shared.mjs";
import { toKst } from "./notify-telegram.mjs";

/**
 * 지난 24h collector_runs 를 "정상 수집(ok>0)" 과 "갱신 없음(ok=0)" 으로 가른다.
 * ⚠️ ok=0 이 정상인 수집기(childcare-detail 멱등·purge-consults 삭제형 등)를 "고장" 으로 오인
 * 표시하면 안 된다. 멱등/삭제형 집합(idempotentCollectors)에 든 ok=0 은 "갱신 없음(정상)" 으로,
 * 그 집합 밖의 ok=0 은 브리핑에서 표시하지 않는다 (진짜 이상은 ②③⑤ 가 별도로 잡아 이상 요약줄로).
 * 세션598: 멱등 집합 밖이어도 ok=0 · skip_count>0 인 성공 실행은 "다 봤는데 바뀐 게 없음"이므로 idle 로 보인다
 *   (예: calc-school-walk 가 안 바뀐 행을 skip 으로 기록 — 세션595. 옛 판은 브리핑에서 아예 안 보였다).
 * @param {Array<{ collector?: string|null, status?: string|null, ok_count?: number|null, skip_count?: number|null }>} runs24h
 * @param {Set<string>} idempotentCollectors ok=0 이 정상인 수집기 이름 집합
 * @returns {{ active: Array<{ collector: string, ok: number }>, idle: string[], totalOk: number }}
 */
export function splitRuns(runs24h, idempotentCollectors) {
  // 세션643: 같은 수집기가 24h 에 여러 번 돌면 이름별로 합친다 — ok 는 더하고, 합이 0 일 때만 idle 에 한 번.
  //   (옛 판은 실행마다 한 줄이라 같은 이름이 두 줄로 뜨거나 "수집"과 "갱신 없음" 양쪽에 같이 떴다.)
  /** @type {Map<string, { ok: number, idle: boolean }>} */
  const byName = new Map();
  let totalOk = 0;
  for (const r of runs24h) {
    if (r.status !== "success") continue; // 실패는 ① 가 잡음 — 브리핑 수집건수엔 안 셈
    const name = r.collector ?? "(이름 없음)";
    const ok = r.ok_count ?? 0;
    const acc = byName.get(name) ?? { ok: 0, idle: false };
    if (ok > 0) {
      acc.ok += ok;
      totalOk += ok;
    } else if (idempotentCollectors.has(name) || (r.skip_count ?? 0) > 0) {
      acc.idle = true; // ok=0 이지만 멱등/삭제형이거나, 전부 확인했는데 안 바뀜(skip>0)이라 정상
    }
    // 그 외 ok=0 · skip=0 (멱등 목록 밖) 은 표시 안 함 — 진짜 이상은 별도 점검이 처리
    byName.set(name, acc);
  }
  /** @type {Array<{ collector: string, ok: number }>} */
  const active = [];
  /** @type {string[]} */
  const idle = [];
  for (const [collector, v] of byName) {
    if (v.ok > 0) active.push({ collector, ok: v.ok });
    else if (v.idle) idle.push(collector);
  }
  active.sort((a, b) => b.ok - a.ok); // 많이 수집한 순
  return { active, idle, totalOk };
}

/** 완주했지만 경고 단계가 있던 실행의 마커(scripts/record-pipeline-run.mjs done — 세션570). */
export const WARN_STEPS_MARKER = "WARN_STEPS:";

/**
 * 지난 24h collector_runs 중 "성공했지만 경고 단계가 있던" 실행을 뽑는다(세션571).
 * status=success + error_message 가 `WARN_STEPS: a,b` 로 시작하는 행만. 같은 수집기가 여러 번이면 단계를 합친다.
 * @param {Array<{ collector?: string|null, status?: string|null, error_message?: string|null }>} runs24h
 * @returns {Array<{ collector: string, steps: string[] }>}
 */
export function extractWarnRuns(runs24h) {
  /** @type {Map<string, string[]>} */
  const byCollector = new Map();
  for (const r of runs24h) {
    if (r.status !== "success") continue;
    const msg = r.error_message ?? "";
    if (!msg.startsWith(WARN_STEPS_MARKER)) continue;
    const steps = msg
      .slice(WARN_STEPS_MARKER.length)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const name = r.collector ?? "(이름 없음)";
    const acc = byCollector.get(name) ?? [];
    for (const s of steps) if (!acc.includes(s)) acc.push(s);
    byCollector.set(name, acc);
  }
  return [...byCollector].map(([collector, steps]) => ({ collector, steps }));
}

/**
 * 지난 24h collector_runs 중 "성공했지만 infra 행이 없어 0행 갱신된 단지가 있던" 실행(세션605).
 * 수집기마다 **최신 성공 1건**(finished_at 이 가장 늦은 행, 시각이 없으면 배열의 마지막 행)을 먼저 고르고,
 * 그 행의 error_message 에 `INFRA_ROW_MISSING=N`(`_shared.mjs parseInfraRowMissing`) 이 있을 때만 낸다 —
 * 최신 회차가 다 채웠으면(마커 없음) 옛 회차의 마커는 이미 풀린 일이라 표시하지 않는다.
 * @param {Array<{ collector?: string|null, status?: string|null, error_message?: string|null, finished_at?: string|null }>} runs24h
 * @returns {Array<{ collector: string, n: number }>}
 */
export function extractInfraMissingRuns(runs24h) {
  /** @type {Map<string, { msg: string | null | undefined, at: number, idx: number }>} */
  const latest = new Map();
  runs24h.forEach((r, idx) => {
    if (r.status !== "success") return;
    const name = r.collector ?? "(이름 없음)";
    const t = r.finished_at ? Date.parse(r.finished_at) : NaN;
    const at = Number.isFinite(t) ? t : -Infinity;
    const prev = latest.get(name);
    // 시각이 더 늦거나, 시각이 같으면(둘 다 없음 포함) 배열에서 뒤에 온 행이 이긴다.
    if (!prev || at > prev.at || (at === prev.at && idx > prev.idx)) latest.set(name, { msg: r.error_message, at, idx });
  });
  /** @type {Array<{ collector: string, n: number }>} */
  const out = [];
  for (const [collector, v] of latest) {
    const n = parseInfraRowMissing(v.msg);
    if (n != null) out.push({ collector, n });
  }
  return out;
}

/**
 * 매일 아침 현황 브리핑 텍스트 1통을 만든다 (정상이어도 발송 — 빈 브리핑 아님).
 * @param {object} input
 * @param {Array<{ collector?: string|null, status?: string|null, ok_count?: number|null }>} input.runs24h
 *   지난 UTC 24h collector_runs
 * @param {Set<string>} input.idempotentCollectors ok=0 이 정상인 수집기 집합
 * @param {number|null} [input.fillRate] 오늘 전체 채움률(%) — computeAudit avgReliability
 * @param {number|null} [input.fillableRate] 채울 수 있는 자료만의 채움률(%) — computeAudit fillableRate(세션568)
 * @param {{ cmp: number, jeonse: number, debt: number, total: number } | null} [input.gatedCounts]
 *   거래·공시가 있어야 생기는 자료가 채워진 단지 수 + 전체 단지 수(세션568) — 둘 중 하나라도 없으면 옛 한 줄
 * @param {{ fill_rate?: number|null } | null} [input.prevSnapshot] 어제 스냅샷 (없으면 어제 대비 생략)
 * @param {number} [input.issueCount] 오늘 이상(경보) 건수 — 상세는 기존 buildMessages 가 별도 통으로
 * @param {number} [input.alreadySentCount] 그중 이미 알려 이번에 상세를 안 보내는 건수(main 의 dedup 거르기 결과 · 세션 560) — 생략 = 0
 * @param {string[]} [input.staleCollectors] 장기 미발화(⑤ stale) 판정된 collector 목록
 * @param {Array<{ collector: string, steps: string[] }>} [input.warnRuns] 경고 단계가 있던 완주(extractWarnRuns, 세션571)
 * @param {Array<{ collector: string, n: number }>} [input.infraMissingRuns] infra 행 없음(extractInfraMissingRuns, 세션605)
 * @param {{ count: number, ids: string[], names: string[], applied: boolean, cap: number } | null} [input.seoThin]
 *   검색 제외 기록(결정 35 · 세션668) — null = 못 읽음("확인 못 함"), 생략 = 줄 없음(옛 호출)
 * @param {string} [input.nowIso] 기준 시각 ISO (표시용, 미지정 시 생략)
 * @returns {string} 텔레그램 HTML 메시지
 */
export function buildBriefing(input) {
  const {
    runs24h,
    idempotentCollectors,
    fillRate = null,
    fillableRate = null,
    gatedCounts = null,
    prevSnapshot = null,
    issueCount = 0,
    alreadySentCount = 0,
    staleCollectors = [],
    warnRuns = [],
    infraMissingRuns = [],
    seoThin,
    nowIso,
  } = input;

  const { active, idle, totalOk } = splitRuns(runs24h, idempotentCollectors);

  /** @type {string[]} */
  const out = ["📊 <b>수집기 현황 브리핑</b>"];
  const kst = toKst(nowIso);
  if (kst) out.push(`기준: ${kst} (지난 24시간)`);

  // ① 지난 24h 수집 건수
  if (active.length > 0) {
    const top = active.map((a) => `${a.collector} ${a.ok.toLocaleString()}`).join(" · ");
    out.push(`\n✅ 수집 ${active.length}종 · 총 ${totalOk.toLocaleString()}건`);
    out.push(top);
  } else {
    out.push("\n⚠️ 지난 24시간 정상 수집 0건 — 수집기 동작을 확인하세요.");
  }
  if (idle.length > 0) {
    out.push(`갱신 없음(정상): ${idle.join(", ")}`);
  }

  // ② 채움률 — 채울 수 있는 자료 / 거래·공시가 있어야 생기는 자료 / 합친 값 + 어제 대비(세션568).
  //   새 값이 하나라도 없거나 숫자가 아니면 옛 한 줄(전체 채움률)로 물러난다 — 조용히 사라지지 않게.
  const split = fillSplitLines(fillableRate, gatedCounts);
  if (split) out.push(...split);
  if (fillRate != null) {
    const prev = prevSnapshot?.fill_rate;
    let vsPrev = "어제 기록 없음";
    if (prev != null) {
      const diff = Math.round((fillRate - prev) * 10) / 10;
      const arrow = diff > 0 ? `▲${diff}` : diff < 0 ? `▼${Math.abs(diff)}` : "±0";
      vsPrev = `어제 ${prev}% ${arrow}`;
    }
    out.push(`${split ? "   합친 값" : "\n📈 전체 채움률"} ${fillRate}% (${vsPrev})`);
  }

  // ③ 이상 요약줄 — 이미 알린 이상(daily 에서도 거르는 ⑨·⑪ 등)은 상세가 안 나가므로 나눠 적는다(세션 560).
  const freshCount = issueCount - alreadySentCount;
  if (issueCount <= 0) out.push("\n🟢 오늘 이상 0건");
  else if (alreadySentCount <= 0) out.push(`\n🔴 오늘 이상 ${issueCount}건 (아래 상세 참조)`);
  else if (freshCount <= 0) out.push(`\n🟡 오늘 이상 ${issueCount}건 — 전부 이미 알린 것(새 상세 없음)`);
  else out.push(`\n🔴 오늘 이상 ${issueCount}건 (새 ${freshCount}건 아래 상세 · ${alreadySentCount}건은 이미 알림)`);

  // ④ 장기 미발화 수집기
  if (staleCollectors.length > 0) {
    out.push(`🕒 장기 미발화: ${staleCollectors.join(", ")}`);
  }

  // ⑤ 경고 단계가 있던 완주(세션571) — success 라 ①·⑬ 은 안 울리지만 일부 단계가 비었다
  if (warnRuns.length > 0) {
    out.push(`⚠️ 경고 단계 완주: ${warnRuns.map((w) => `${w.collector}(${w.steps.join(", ")})`).join(" · ")}`);
  }

  // ⑥ infra 행 없음(세션605) — success 라 다른 점검은 안 울리고, 저절로 채워지므로 경고가 아니라 안내(ℹ️).
  //   infra 행은 화·금 교통·편의시설 회차가 만들고(집 PC 러너 · 그집얼마 세션570), 측정소 칸은 그 다음 날 대기질 회차가 채운다 —
  //   옛 글 「다음 날 회차가 다시 채움」은 행이 없는 동안(최대 나흘) 매일 같은 줄이 떠서 사실과 달랐다.
  if (infraMissingRuns.length > 0) {
    out.push(
      `ℹ️ infra 행 없음(0행 갱신, 화·금 교통·편의시설 회차가 행을 만든 다음 날 채움): ${infraMissingRuns.map((r) => `${r.collector} ${r.n}건`).join(" · ")}`,
    );
  }

  // ⑦ 검색 제외 한 줄(결정 35 · 세션668) — 경보 아님, 안내. 생략(undefined)이면 줄 없음.
  if (seoThin !== undefined) out.push(seoThinBriefLine(seoThin));

  return out.join("\n");
}

/**
 * 채움률 앞 두 줄(세션568). 값이 하나라도 없거나 숫자가 아니면 null — 부르는 쪽이 옛 한 줄을 낸다.
 * @param {number|null|undefined} rate
 * @param {{ cmp: number, jeonse: number, debt: number, total: number } | null | undefined} counts
 * @returns {string[] | null}
 */
function fillSplitLines(rate, counts) {
  const nums = [rate, counts?.total, counts?.cmp, counts?.jeonse, counts?.debt];
  if (!counts || !nums.every((n) => Number.isFinite(n))) return null;
  /** @param {number} n */
  const c = (n) => `${n.toLocaleString()}곳`;
  return [
    `\n📈 채울 수 있는 자료 ${rate}%`,
    `⏳ 거래·공시가 있어야 생기는 자료(전체 ${c(counts.total)} 중): 비교 시세 ${c(counts.cmp)} · 전세가율 ${c(counts.jeonse)} · 건설사 부채비율 ${c(counts.debt)}`,
  ];
}

/** 브리핑에 펼칠 검색 제외 단지 이름 수 — 나머지는 "외 N곳". */
const SEO_THIN_BRIEF_MAX = 10;

/**
 * 검색 제외 한 줄. 던지지 않는다 — 이상한 값이면 "확인 못 함".
 * 단지 이름은 손님 글이라 텔레그램 HTML 로 깨지지 않게 `& < >` 를 바꾼다.
 * 미적용 줄은 새 단지 수(newCount · 세션698)가 있으면 「얇은 단지 N곳(새 단지 M 제외 K)」, 없으면 옛 문구.
 * @param {{ count: number, ids: string[], names: string[], applied: boolean, cap: number, newCount?: number } | null} rec
 * @returns {string}
 */
export function seoThinBriefLine(rec) {
  try {
    if (!rec) return "🔎 검색 제외: 확인 못 함";
    if (rec.applied !== true) {
      const n = rec.newCount === undefined ? `${rec.count}곳` : `${rec.count}곳(새 단지 ${rec.newCount} 제외 ${rec.count - rec.newCount})`;
      return `🔎 검색 제외 미적용 — 얇은 단지 ${n} > 안전선 ${rec.cap}`;
    }
    if (rec.count === 0) return "🔎 검색 제외 0곳";
    /** @param {unknown} s */
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const shown = rec.names.slice(0, SEO_THIN_BRIEF_MAX).map(esc);
    const rest = rec.count - shown.length;
    // 새 단지가 있으면(세션698 A13) 괄호 — 수는 실제 검색 제외(noindex) 수 그대로, 새 단지는 그 안에 포함 · 안전선 셈은 옛 단지만
    const n = typeof rec.newCount === "number" && rec.newCount > 0 ? `(새 단지 ${rec.newCount} 포함 · 안전선 셈 ${rec.count - rec.newCount}/${rec.cap})` : "";
    return `🔎 검색 제외 ${rec.count}곳${n}: ${shown.join(" · ")}${rest > 0 ? ` 외 ${rest}곳` : ""}`;
  } catch {
    return "🔎 검색 제외: 확인 못 함";
  }
}
