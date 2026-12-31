// @ts-check
/**
 * 건축물대장 수집기의 계획 — 대상·다시 볼 간격·지번 차례·쓸 값·차단기·승인 대조·역계획. 순수 함수만(DB·외부 호출 0).
 * 게이트(판정)는 `_bldrgst-match.mjs`. 설계서 `docs/superpowers/plans/2026-12-31-facts-only-three-lanes.md` §4-2.
 */
import { createHash } from "node:crypto";
import { completionMonthIndex, monthIndexKst } from "./_match-gates.mjs";
import { kstDayOf } from "./_shared.mjs";
import { extractTitle, isApproved, lotFromKey, lotOf, VERDICTS } from "./_bldrgst-match.mjs";

/** @typedef {import("./_bldrgst-match.mjs").Lot} Lot */
/** @typedef {import("./_bldrgst-match.mjs").Verdict} Verdict */
/** @typedef {import("./_bldrgst-match.mjs").Judgement} Judgement */
/** @typedef {import("./_bldrgst-match.mjs").BldDecision} BldDecision */
/** @typedef {import("./_bldrgst-match.mjs").TitleRow} TitleRow */
/**
 * @typedef {{ id: string; name: string | null; region: string | null; gu: string | null; address: string | null; bjd_code: string | null; lot_main: string | number | null; lot_sub: string | number | null;
 *   completion: string | null; units: number | null; unit_source: string | null; naver_presale_no: string | null; complex_key: string | null;
 *   use_approved_on: string | null; use_approved_src: string | null; use_approved_checked_at: string | null; use_approved_basis: any }} AptRow
 */
/** @typedef {{ on: string | null; src: string | null; checked_at: string | null; basis: any }} Four apartments 「사용승인」 칸 넷 */
/** @typedef {"write_date" | "write_split" | "write_unconfirm" | "write_checked"} PlanAction */
/** @typedef {{ id: string; name: string | null; region: string | null; gu: string | null; completion: string | null; address: string | null; our_lot: string; action: PlanAction; verdict: Verdict; why: string | null; before: Four; after: Four }} PlanRow our_lot = 우리 표의 `법정동코드|본번|부번`(물은 지번 `q_key` 와 다를 수 있다) */
/** 지번 하나를 물어본 결과(원문 줄 전부). @typedef {{ lot: Lot; batchId: string; fetchedAt: string; rows: TitleRow[] }} LotResult */

/** 대상 창 — 입주 예정 달이 이번 달부터 이만큼 앞까지(지난 달은 끊지 않는다). */
export const AHEAD_MONTHS = 6;
/** 「줄 없음」을 회차마다 다시 보는 창: 한 달 앞 ~ 지난 12개월. 그 밖은 `NO_ROWS_DAYS` 일마다. */
export const EVERY_RUN_AHEAD_MONTHS = 1;
export const EVERY_RUN_PAST_MONTHS = 12;
export const NO_ROWS_DAYS = 30;
/** 남의 건물·검수할 것·날짜 갈림을 다시 보는 간격(검수 판정이 바뀌면 바로). */
export const REVIEW_DAYS = 180;
/** 평시 차단기 — 한 회차에 새로 확인되는 행 수. 임시값(첫 회차 비율을 재기 전 · 첫 회차는 승인 파일로만 쓴다). */
export const BREAKER_MAX_CONFIRM = 100;
/** 첫 회차가 끝났다고 보는 비율 — 대상 창 안의 행 가운데 대장을 본 행. 몇 행만 승인해 쓴 뒤 승인 없는 평시 회차가 열리지 않게 한다. */
export const FIRST_RUN_SEEN_RATIO = 0.5;
/** 확인됐지만 이름이 이만큼도 안 닮은 행은 전이표와 표식에 따로 낸다(저장은 한다) — 평시. */
export const LOW_SIM = 0.75;
/** 첫 회차(승인 전 미리보기)는 넓게 — 「파크 ↔ 포레」 0.833 처럼 같은 브랜드의 다른 단지가 0.75 와 0.95 사이에 있다. */
export const LOW_SIM_FIRST = 0.95;

/** 이 단지의 검수 판정 지문 — 판정이 더해지거나 바뀌면 달라져 다시 본다. 판정이 없으면 null. @param {ReadonlyArray<BldDecision>} decisions 그 단지 것만 */
export const decisionsRev = (decisions) => (decisions.length ? createHash("sha256").update(JSON.stringify(decisions)).digest("hex").slice(0, 12) : null);

/** KST 날짜 차이(일). @param {string} iso @param {Date} now */
const daysSince = (iso, now) => Math.round((Date.parse(kstDayOf(now)) - Date.parse(kstDayOf(new Date(iso)))) / 86400000);

/**
 * 이번 회차에 볼 행인가.
 * @param {AptRow} a @param {Date} now @param {string | null} rev `decisionsRev`
 * @returns {"due" | "wait" | "confirmed" | "far" | "bad_completion"}
 */
export function targetState(a, now, rev = null) {
  if (a.use_approved_on != null) return "confirmed";
  const idx = completionMonthIndex(a.completion);
  if (idx == null) return "bad_completion";
  const ahead = idx - monthIndexKst(now);
  if (ahead > AHEAD_MONTHS) return "far";
  if (a.use_approved_checked_at == null || (a.use_approved_basis?.decisions_rev ?? null) !== rev) return "due";
  const verdict = a.use_approved_basis?.verdict;
  if (!VERDICTS.includes(verdict)) return "due";
  // no_apt_rows 도 no_rows 와 같은 간격 — 재개발 터에 옛 건물 줄이 남아 있으면 새 아파트가 올라올 때까지 이 판정이다(메인 판정 12-31)
  const noRows = verdict === "no_rows" || verdict === "no_apt_rows";
  if (noRows && ahead <= EVERY_RUN_AHEAD_MONTHS && ahead >= -EVERY_RUN_PAST_MONTHS) return "due";
  return daysSince(a.use_approved_checked_at, now) >= (noRows ? NO_ROWS_DAYS : REVIEW_DAYS) ? "due" : "wait";
}

/**
 * 대상 고르기 — 본 적 없는 행 먼저, 그다음 오래전에 본 행(같으면 id 순). 예산에 끊겨도 다음 회차가 이어 받는다.
 * 앞 회차에 조회가 실패한 행은 맨 뒤로 — 늘 실패하는 지번 몇이 앞에 모여 연속 실패로 회차를 세우지 않게.
 * @param {ReadonlyArray<AptRow>} apts @param {Date} now @param {ReadonlyMap<string, BldDecision[]>} decisions @param {ReadonlySet<string>} [failedBefore]
 */
export function selectTargets(apts, now, decisions, failedBefore = new Set()) {
  const counts = { due: 0, wait: 0, confirmed: 0, far: 0, bad_completion: 0 };
  /** @type {AptRow[]} */ const targets = [];
  for (const a of apts) {
    const s = targetState(a, now, decisionsRev(decisions.get(a.id) ?? []));
    counts[s]++;
    if (s === "due") targets.push(a);
  }
  const at = (/** @type {AptRow} */ a) => (a.use_approved_checked_at == null ? -Infinity : Date.parse(a.use_approved_checked_at));
  targets.sort((x, y) => Number(failedBefore.has(x.id)) - Number(failedBefore.has(y.id)) || (at(x) === at(y) ? 0 : at(x) - at(y)) || (x.id < y.id ? -1 : 1));
  return { targets, counts };
}

/** 첫 회차가 끝났나 — 대상 창 안의 행(확인됨 포함 · 먼 앞날과 입주 예정 달 빈칸은 뺌) 가운데 본 행의 비율로. @param {ReadonlyArray<AptRow>} apts @param {Date} now */
export function firstRunDone(apts, now) {
  const inWindow = apts.filter((a) => !["far", "bad_completion"].includes(targetState(a, now)));
  return inWindow.length > 0 && inWindow.filter((a) => a.use_approved_checked_at != null).length >= inWindow.length * FIRST_RUN_SEEN_RATIO;
}

/**
 * 물을 지번의 차례 — 우리 지번 → 실거래 지번 → 명단 번지. 같은 지번은 한 번만(앞선 출처가 이긴다).
 * 검수로 정한 지번이 있으면 **그 지번만** 묻는다 — 거기 줄이 없다고 다른 지번의 날짜를 쓰면 검수 판정을 거스른다.
 * 검수로 정한 지번이 셋 가운데 없으면 출처는 `apartments` 로 적힌다(표 CHECK 는 세 값뿐 — 근거 칸 `decided` 로 가른다).
 * @param {AptRow} a @param {{ deals?: ReadonlyArray<Lot>; govlist?: ReadonlyArray<Lot>; decisions?: ReadonlyArray<BldDecision> }} [src]
 * @returns {Lot[]}
 */
export function lotOrder(a, { deals = [], govlist = [], decisions = [] } = {}) {
  const own = lotOf("apartments", a.bjd_code, a.lot_main, a.lot_sub);
  const found = [...(own ? [own] : []), ...deals, ...govlist];
  const pinned = decisions.filter((d) => d.status === "active" && d.q_key != null)
    .map((d) => found.find((l) => l.key === d.q_key) ?? lotFromKey(/** @type {string} */ (d.q_key), "apartments"));
  /** @type {Map<string, Lot>} */ const out = new Map();
  for (const l of pinned.length ? pinned : found) if (l && !out.has(l.key)) out.set(l.key, l);
  return [...out.values()];
}

/** 지금 칸 넷. @param {AptRow} a @returns {Four} */
export const fourOf = (a) => ({ on: a.use_approved_on ?? null, src: a.use_approved_src ?? null, checked_at: a.use_approved_checked_at ?? null, basis: a.use_approved_basis ?? null });

/**
 * 판정 → 쓸 값. 확인된 행만 출처를 적고, 모든 동의 날짜가 같을 때만 날짜를 적는다. 떨어진 행은 본 때·근거만.
 * 전에 「확인됨」(날짜 갈림)이던 행이 이번에 떨어지면 출처도 비운다(`write_unconfirm` — 승인 파일로만 쓴다).
 * `ignored`(근거가 모자란 검수 판정이 있음)면 게이트를 다 지났어도 `needs_review` — 저장하면 근거를 채운 뒤에도 다른 지번의 날짜가 남는다.
 * @param {AptRow} a @param {{ result: LotResult; judgement: Judgement } | null} picked null = 물을 지번이 없었다
 * @param {{ tried: Array<{ src: string; key: string; verdict: Verdict }>; checkedAt: string; rev: string | null; ignored?: boolean }} meta
 * @returns {PlanRow}
 */
export function buildPlanRow(a, picked, { tried, checkedAt, rev, ignored = false }) {
  const j = picked?.judgement ?? null;
  const verdict = ignored ? "needs_review" : j?.verdict ?? "no_rows";
  const why = ignored ? "검수 판정의 근거가 모자람" : j ? j.why : "물을 지번이 없음(지번 빈칸·산·블록)";
  const before = fourOf(a);
  /** @type {Four} */ const after = {
    on: ignored ? null : j?.use_approved_on ?? null, src: isApproved(verdict) ? "bldrgst" : null, checked_at: checkedAt,
    basis: {
      verdict, why, bld_nm: j?.bld_nm ?? null, name_sim: j?.name_sim ?? null, units_sum: j?.units_sum ?? null, our_units: j?.our_units ?? null, dong_count: j?.dong_count ?? null,
      date_min: j?.date_min ?? null, date_max: j?.date_max ?? null, date_kinds: j?.date_kinds ?? null, mgm_bldrgst_pks: j?.mgm_bldrgst_pks ?? [], lot_src: picked?.result.lot.src ?? null, q_key: picked?.result.lot.key ?? null,
      batch_id: picked?.result.rows.length ? picked.result.batchId : null, decided: j?.decided ?? false, decisions_rev: rev, tried,
    },
  };
  const action = after.on != null ? "write_date" : after.src != null ? "write_split" : before.src != null ? "write_unconfirm" : "write_checked";
  return { id: a.id, name: a.name, region: a.region, gu: a.gu, completion: a.completion, address: a.address, our_lot: [a.bjd_code, a.lot_main, a.lot_sub].map((x) => x ?? "").join("|"), action, verdict, why, before, after };
}

/** 원문 표에 넣을 행. @param {LotResult} r @param {string} apartmentId 누구 때문에 물었나 */
export function buildTitleRows(r, apartmentId) {
  const { lot } = r;
  return r.rows.map((raw, i) => ({
    batch_id: r.batchId, row_no: i + 1, batch_rows: r.rows.length, q_key: lot.key, q_sigungu_cd: lot.sigunguCd, q_bjdong_cd: lot.bjdongCd, q_plat_gb_cd: lot.platGbCd,
    q_bun: lot.bun, q_ji: lot.ji, q_lot_src: lot.src, apartment_id: apartmentId, raw, ...extractTitle(raw), fetched_at: r.fetchedAt,
  }));
}

/** 전이표 요약. @param {ReadonlyArray<PlanRow>} plan */
export function summarize(plan) {
  const byVerdict = /** @type {Record<Verdict, number>} */ (Object.fromEntries(VERDICTS.map((v) => [v, 0])));
  /** @type {Record<PlanAction, number>} */ const byAction = { write_date: 0, write_split: 0, write_unconfirm: 0, write_checked: 0 };
  /** @type {Record<string, number>} */ const bySrc = {};
  for (const r of plan) {
    byVerdict[r.verdict]++; byAction[r.action]++;
    if (isApproved(r.verdict)) bySrc[r.after.basis.lot_src] = (bySrc[r.after.basis.lot_src] ?? 0) + 1;
  }
  return { rows: plan.length, byVerdict, byAction, confirmedByLotSrc: bySrc };
}

/** 물은 지번 열쇠 → 받은 원문 줄. @typedef {(key: string) => ReadonlyArray<TitleRow>} RowsOf */
/** 검수 명단의 대장 줄 — 주건축물만(경비실·주차장은 뺀다). 연립·오피스텔도 여기서 세대 수와 날짜를 본다. @param {ReadonlyArray<TitleRow>} rows */
const titleList = (rows) => rows.map(extractTitle).filter((t) => t.main_atch_gb === "주건축물")
  .map((t) => ({ mgm_bldrgst_pk: t.mgm_bldrgst_pk, bld_nm: t.bld_nm, dong_nm: t.dong_nm, purps: t.etc_purps ?? t.main_purps, hhld_cnt: t.hhld_cnt, use_apr_day: t.use_apr_day }));
/** 검수 명단 한 줄 — 다른 출처와 맞대는 데 필요한 값(우리 쪽 · 대장 쪽 · 걸린 까닭 · 물어본 지번들). @param {PlanRow} r @param {RowsOf} rowsOf */
const listRow = (r, rowsOf) => ({ id: r.id, name: r.name, region: r.region, gu: r.gu, address: r.address, our_lot: r.our_lot, completion: r.completion, verdict: r.verdict, action: r.action, why: r.why, bld_nm: r.after.basis.bld_nm, name_sim: r.after.basis.name_sim,
    units_sum: r.after.basis.units_sum, our_units: r.after.basis.our_units, date_min: r.after.basis.date_min, date_max: r.after.basis.date_max, q_key: r.after.basis.q_key, lot_src: r.after.basis.lot_src,
    tried: r.after.basis.tried, titles: r.after.basis.q_key == null ? [] : titleList(rowsOf(r.after.basis.q_key)) });
/** 검수할 것 — 남의 건물·검수할 것·날짜 갈림·아파트 줄 없음(연립·주거용 오피스텔은 검수 판정으로만 확인된다)·확인 풀림. @param {ReadonlyArray<PlanRow>} plan @param {RowsOf} rowsOf */
export const reviewRows = (plan, rowsOf) => plan.filter((r) => ["other_building", "needs_review", "dates_split", "no_apt_rows"].includes(r.verdict) || r.action === "write_unconfirm").map((r) => listRow(r, rowsOf));
/** 날짜를 쓰지만 이름이 덜 닮은 행(`below` 미만) — 승인 전에 검수한다. @param {ReadonlyArray<PlanRow>} plan @param {RowsOf} rowsOf @param {number} [below] */
export const lowSimRows = (plan, rowsOf, below = LOW_SIM) => plan.filter((r) => r.verdict === "ok" && (r.after.basis.name_sim ?? 0) < below).map((r) => listRow(r, rowsOf));

/** 평시 차단기(승인 파일로 쓸 땐 행마다 승인과 맞대므로 쓰지 않는다). 확인이 풀리는 행은 회차를 막지 않고 그 행만 안 쓴다(수집기). @param {ReturnType<typeof summarize>} s */
export function breaker(s) {
  /** @type {string[]} */ const reasons = [];
  const confirm = s.byAction.write_date + s.byAction.write_split;
  if (confirm > BREAKER_MAX_CONFIRM) reasons.push(`새로 확인 ${confirm}행 > ${BREAKER_MAX_CONFIRM}`);
  return { tripped: reasons.length > 0, reasons };
}

/** 열쇠 차례에 기대지 않는 글자 꼴(jsonb 는 열쇠 차례를 지키지 않는다). @param {any} v @returns {string} */
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v ?? null));
/** 같은 때인가 — DB 는 `+00:00`, 우리는 `Z` 로 적는다. @param {string | null} a @param {string | null} b */
const sameTime = (a, b) => (a == null || b == null ? a === b : Date.parse(a) === Date.parse(b));

/** @param {Four} a @param {Four} b */
export const sameFour = (a, b) => a.on === b.on && a.src === b.src && sameTime(a.checked_at, b.checked_at) && canon(a.basis) === canon(b.basis);

/**
 * 승인한 계획을 지금 DB 와 맞댄 행별 상태 — 이전 값 그대로면 todo · 이미 새 값이면 done · 그 밖이면 other(그 행만 건너뛴다 —
 * 한 행이 바뀌었다고 전부 멈추면 일부 실패 뒤 다시 돌릴 수 없다).
 * @param {ReadonlyArray<PlanRow>} approved @param {ReadonlyMap<string, AptRow>} current
 */
export function classifyApproved(approved, current) {
  /** @type {PlanRow[]} */ const todo = [];
  /** @type {string[]} */ const done = [];
  /** @type {string[]} */ const other = [];
  for (const r of approved) {
    const a = current.get(r.id);
    if (a && sameFour(fourOf(a), r.before)) todo.push(r);
    else if (a && sameFour(fourOf(a), r.after)) done.push(r.id);
    else other.push(r.id);
  }
  return { todo, done, other };
}

/** 다시 세운 줄이 승인한 줄과 같은가 — 행동·이전 값·새 값 전부. @param {PlanRow} rebuilt @param {PlanRow} approved */
export const samePlanRow = (rebuilt, approved) => rebuilt.id === approved.id && rebuilt.action === approved.action && sameFour(rebuilt.before, approved.before) && sameFour(rebuilt.after, approved.after);

/** 바꾸기 전 사본과 역계획(역계획 = 앞뒤를 바꾼 줄 — `--apply --undo=<파일>` 이 읽는다). @param {ReadonlyArray<PlanRow>} rows @param {string} generatedAt */
export function buildBackup(rows, generatedAt) {
  return {
    before: { kind: "bldrgst-before", generatedAt, rows: rows.map((r) => ({ id: r.id, name: r.name, ...r.before })) },
    restore: { kind: "bldrgst-restore", generatedAt, note: "되돌리기 = node scripts/collectors/collect-building-register.mjs --apply --undo=<이 파일> — 지금 값이 before(이번에 쓴 값) 그대로인 행만 after(옛 값)로", rows: rows.map((r) => ({ id: r.id, name: r.name, before: r.after, after: r.before })) },
  };
}
