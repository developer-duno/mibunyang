// @ts-check
/**
 * 건축물대장 표제부 수집기 — 단지마다 「대장으로 사용승인이 확인됐나」를 본다(국토교통부 건축HUB `getBrTitleInfo`).
 * 설계서 `docs/superpowers/plans/2026-12-31-facts-only-three-lanes.md` §4 · 게이트 `_bldrgst-match.mjs` · 계획 `_bldrgst-plan.mjs`.
 *
 * 순서(data-changing-run-approval): 조회 → 계획 → impact 저장(항상) → 차단기 → 사본·역계획 → 쓰기.
 *   node scripts/collectors/collect-building-register.mjs --dry-run --impact-out=<경로.json> [--budget-calls=3000]
 *   node scripts/collectors/collect-building-register.mjs --apply --apply-from=<승인한 impact>     (첫 회차 · 차단기를 넘은 회차 · 끊긴 반영 이어 쓰기)
 *   node scripts/collectors/collect-building-register.mjs --apply [--budget-calls=3000]            (평시)
 *   node scripts/collectors/collect-building-register.mjs --apply --undo=<restore-….json>          (되돌리기)
 *
 * - **dry-run 도 창구를 부른다**(쓰기만 0). 받은 원문은 `<impact>.raw.json` 에 함께 남기고, `--apply-from` 은 창구를 다시 부르지 않고
 *   그 원문으로 판정을 다시 세워 승인한 줄과 맞댄다(외부 호출 0 — 승인한 것과 다른 원문이 들어올 틈이 없다). 다른 줄은 그 줄만 안 쓰고 failure.
 * - `--budget-calls`(기본 3,000 · 하루 한도 10,000 을 다른 수집기와 나눠 쓴다)에 닿으면 멈추고, 다음 회차가 본 적 없는 행부터 잇는다. 재시도까지 실제로 나간 요청을 센다.
 * - 회차 첫머리에 답을 아는 지번(`CANARY`)을 하나 묻는다 — 창구가 통째로 0줄을 주는 날 「줄 없음」을 전 단지에 적지 않게, 모자라면 failure 로 끝낸다.
 * - 앞 회차에 조회가 실패한 단지는 `collector_runs` 표식 `BLDRGST_RETRY_LATER n(id,…)` 에 남기고 다음 회차에 맨 뒤에서 묻는다.
 * - 첫 회차(대상의 절반을 볼 때까지 — `firstRunDone`)는 승인 파일로만 쓴다. 평시에 확인이 풀리는 행은 안 쓰고 명단으로만 낸다(`BLDRGST_UNCONFIRM_HELD`).
 * - 쓰기 = 단지마다 ① 물어본 지번의 원문 줄을 `bld_register_title` 새 batch 로 넣기 → 행 수 확인 → 같은 지번의 옛 batch 지우기 ② apartments 칸 넷 조건부 갱신
 *   (날짜가 빈칸이고 출처·본 때가 이전 값 그대로인 행만). ① 이 실패하면 ② 를 하지 않는다. 0줄 응답은 넣을 줄이 없어 옛 batch 를 그대로 둔다(근거 칸에만 `no_rows`).
 *   같은 지번에 더 나중에 받은 batch 가 있으면(늦게 반영한 승인 파일) 원문은 안 바꾼다.
 * - **본 때를 적을 때마다 `apartments.updated_at` 이 오른다**(날짜를 못 쓴 행도 · 매주) — 그 칸을 읽는 관리비 수집 차례, 최신순 정렬, `api/supabase/apartments.ts` 의 최신 시각이 함께 움직인다.
 * - 표식(`collector_runs.error_message`): `BLDRGST_WROTE 확인 n · 본 때만 m` · `BLDRGST_REVIEW n`(남의 건물·검수할 것·날짜 갈림·아파트 줄 없음·확인 풀림) · `BLDRGST_LOW_SIM n`(저장은 했지만 이름이 덜 닮음) · `BLDRGST_NO_ROWS n` · `BLDRGST_NO_APT_ROWS n` · `BLDRGST_NO_LOT n`(물을 지번 없음 — 산·블록) ·
 *   `BLDRGST_DECISION_IGNORED n`(근거 모자란 검수 판정 — 그 단지는 날짜를 안 씀) · `BLDRGST_REJECTED_BUT_DATED n`·`BLDRGST_ACTIVE_BUT_DATED n`(이미 적힌 날짜가 검수 판정과 어긋남) ·
 *   `BLDRGST_BAD_COMPLETION n` · `BLDRGST_BUDGET …` · 실패 `BLDRGST_STOP`·`BLDRGST_FETCH_FAIL`·`BLDRGST_FIRST_NEEDS_APPROVAL`·`BLDRGST_BREAKER`·`BLDRGST_PLAN_MISMATCH`·`BLDRGST_WRITE`·`BLDRGST_ERROR`.
 * - 대지구분은 0(대지)으로만 부른다. 산·블록 번지는 물을 지번이 없는 것으로 남는다.
 * - 러너에는 아직 없다(PR-B — 첫 회차를 손으로 돌린 뒤 맥미니 주 1회).
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ROOT, createReporter, getSupabase, kstDayOf, loadEnv, log, logError, recordApiQuota, recordCollectorRun, selectAll, sleep } from "./_shared.mjs";
import { REQUEST_DELAY, createKaptFailureGate, molitApiCall } from "./_molit-api.mjs";
import { pickBundleUnits } from "./_same-complex.mjs";
import { buildEmdCodes, govlistLot, isApproved, judgeTitles, lotOf, parseBldDecisions, pickAttempt } from "./_bldrgst-match.mjs";
import { LOW_SIM, LOW_SIM_FIRST, breaker, buildBackup, buildPlanRow, buildTitleRows, classifyApproved, decisionsRev, firstRunDone, lotOrder, lowSimRows, reviewRows, samePlanRow, selectTargets, summarize } from "./_bldrgst-plan.mjs";

/** @typedef {import("./_bldrgst-match.mjs").Lot} Lot */
/** @typedef {import("./_bldrgst-match.mjs").BldDecision} BldDecision */
/** @typedef {import("./_bldrgst-plan.mjs").AptRow} AptRow */
/** @typedef {import("./_bldrgst-plan.mjs").PlanRow} PlanRow */
/** @typedef {import("./_bldrgst-plan.mjs").LotResult} LotResult */

export const PHASE = "building-register";
export const API_BASE = "https://apis.data.go.kr/1613000/BldRgstHubService";
export const API_ENDPOINT = "getBrTitleInfo";
export const TITLE_TABLE = "bld_register_title";
export const DECISIONS_PATH = resolve(ROOT, "docs/audits/bldrgst-match-decisions.json");
export const PAGE_SIZE = 100;
export const DEFAULT_BUDGET_CALLS = 3000;
/**
 * 답을 아는 지번 — 쌍용 더 플래티넘 프리미어(경기 안성 · 2023년 사용승인 · 2026-12-31 응답 21줄). 새 단지라 헐려서 줄이 사라질 일이 없는 곳으로 골랐다.
 * 안성시 코드(41550)가 바뀌면 이 지번도 바꾼다.
 */
export const CANARY = { lot: /** @type {Lot} */ (lotOf("apartments", "4155025026", "898", "0")), minRows: 10 };
/** `BLDRGST_RETRY_LATER` 표식에 적는 id 수 — 표식 칸(1,800자)에 들어가는 만큼. 넘치면 나머지는 다음 회차에 제 차례로 묻는다. */
export const RETRY_LATER_MAX = 60;
/** 첫 회차인데 승인 파일이 없어 거부. */
export const EXIT_FIRST_NEEDS_APPROVAL = 2;
/** 평시 회차의 차단기 발동·실패(러너 텔레그램을 타게). */
export const EXIT_FAILURE = 1;

/** `--budget-calls` 에 닿음 — 그 단지는 다음 회차로. */
export class BudgetReached extends Error {}

/** 인자 — 허용 목록(모르는 인자는 던진다). @param {string[]} argv */
export function parseArgs(argv) {
  const flags = ["--dry-run", "--apply"], withValue = ["--impact-out=", "--apply-from=", "--undo=", "--budget-calls="];
  for (const a of argv) if (!flags.includes(a) && !withValue.some((p) => a.startsWith(p))) throw new Error(`모르는 인자: ${a}`);
  const one = (/** @type {string} */ p) => {
    const xs = argv.filter((a) => a.startsWith(p));
    if (xs.length > 1) throw new Error(`${p} 가 두 번 나왔습니다`);
    const v = xs[0]?.slice(p.length) ?? null;
    if (xs.length && !v) throw new Error(`${p} 에 값이 없습니다`);
    return v;
  };
  const dryRun = argv.includes("--dry-run"), apply = argv.includes("--apply");
  if (dryRun === apply) throw new Error("--dry-run 과 --apply 중 정확히 하나를 줍니다");
  const impactOut = one("--impact-out="), applyFrom = one("--apply-from="), undo = one("--undo="), budget = one("--budget-calls=");
  if (dryRun && !impactOut) throw new Error("--dry-run 은 --impact-out=<경로> 가 필요합니다(전이표 재료)");
  if (dryRun && (applyFrom || undo)) throw new Error("--apply-from·--undo 는 --apply 와만 씁니다");
  if (applyFrom && undo) throw new Error("--apply-from 과 --undo 는 같이 못 줍니다");
  if ((applyFrom || undo) && budget) throw new Error("--budget-calls 는 창구를 부르는 회차에만 씁니다");
  if (undo && impactOut) throw new Error("--undo 는 --impact-out 을 쓰지 않습니다");
  if (impactOut && applyFrom && resolve(impactOut) === resolve(applyFrom)) throw new Error("--apply-from 과 --impact-out 이 같은 파일입니다");
  if (budget != null && !/^[1-9]\d{0,4}$/.test(budget)) throw new Error(`--budget-calls 는 1~99999: ${budget}`);
  return { dryRun, apply, impactOut, applyFrom, undo, budgetCalls: budget == null ? DEFAULT_BUDGET_CALLS : Number(budget) };
}

/**
 * 지번 하나의 표제부 줄 전부 — 100줄씩 끝까지. 받은 줄 수가 `totalCount` 와 다르면 던진다(반만 받은 것으로 판정하지 않는다).
 * @param {(pageNo: number) => Promise<any>} callPage
 * @returns {Promise<Record<string, any>[]>}
 */
export async function fetchAllTitles(callPage) {
  /** @type {Record<string, any>[]} */ const rows = [];
  for (let pageNo = 1; ; pageNo++) {
    const json = await callPage(pageNo);
    if (json && typeof json === "object" && Object.keys(json).length === 0) return rows.length ? mismatch(rows.length, 0) : []; // XML 결과 코드 03(자료 없음)
    const body = json?.response?.body;
    const total = Number(body?.totalCount);
    if (body?.totalCount == null || !Number.isInteger(total)) throw new Error("응답 모양이 다름 — body.totalCount 없음");
    const item = body.items?.item;
    const got = Array.isArray(item) ? item : item ? [item] : [];
    rows.push(...got);
    if (rows.length === total) return rows;
    if (!got.length || rows.length > total) return mismatch(rows.length, total);
  }
}
/** @param {number} got @param {number} total @returns {never} */
function mismatch(got, total) { throw new Error(`쪽 넘김 불일치 — 받은 줄 ${got} ≠ totalCount ${total}`); }

/** "YYYYMMDD-HHmmss"(KST). @param {Date} d */
const stamp = (d) => new Date(d.getTime() + 9 * 3600 * 1000).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
/** @param {string} s */
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
/** @template K, V @param {Map<K, V[]>} m @param {K} k @param {V} v */
const push = (m, k, v) => { const xs = m.get(k); if (xs) xs.push(v); else m.set(k, [v]); };

/** 오류 글에서 열쇠를 가린다 — 날것과 주소에 실리는 꼴(%2B…) 둘 다. @param {unknown} e @param {string} apiKey */
export function maskKey(e, apiKey) {
  const msg = e instanceof Error ? e.message : String(e);
  return apiKey ? msg.split(apiKey).join("***").split(encodeURIComponent(apiKey)).join("***") : msg;
}

/** 원문 표에 더 나중에 받은 batch 가 있어 바꾸지 않았다는 표시(실패가 아니다). */
export const NEWER_BATCH = "newer";

/**
 * 원문 표 쓰기 — 새 batch 를 다 넣고 행 수 = batch_rows 를 확인한 뒤 같은 지번의 옛 batch 를 지운다(`collect-unsold-govlist.mjs` `writeListBatch` 꼴).
 * 더 나중에 받은 batch 가 이미 있으면 아무것도 안 바꾼다(늦게 반영한 옛 승인 파일이 새 원문을 지우지 않게).
 * @param {any} sb @param {ReturnType<typeof buildTitleRows>} rows
 * @returns {Promise<string | null>} 성공이면 null · 더 새 batch 가 있으면 `NEWER_BATCH` · 그 밖은 실패 까닭
 */
export async function writeTitleBatch(sb, rows) {
  const { q_key: qKey, batch_id: batchId, fetched_at: fetchedAt } = rows[0];
  const newer = await sb.from("bld_register_title").select("id").eq("q_key", qKey).gt("fetched_at", fetchedAt).limit(1);
  if (newer.error) return `더 새 batch 확인: ${newer.error.message}`;
  if (newer.data.length) return NEWER_BATCH;
  // 같은 batch 가 이미 있으면(끊긴 반영을 이어 쓸 때) 지우고 다시 넣는다
  const dropNew = () => sb.from("bld_register_title").delete().eq("q_key", qKey).eq("batch_id", batchId);
  const pre = await dropNew();
  if (pre.error) return `같은 batch 지우기: ${pre.error.message}`;
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await sb.from("bld_register_title").insert(rows.slice(i, i + 200));
    if (error) { await dropNew(); return `insert: ${error.message}`; }
  }
  const c = await sb.from("bld_register_title").select("id", { count: "exact", head: true }).eq("q_key", qKey).eq("batch_id", batchId);
  if (c.error || c.count !== rows.length) { await dropNew(); return `행 수 확인 실패(${c.error?.message ?? `${c.count} ≠ ${rows.length}`})`; }
  const d = await sb.from("bld_register_title").delete().eq("q_key", qKey).neq("batch_id", batchId);
  return d.error ? `옛 batch 지우기: ${d.error.message}` : null;
}

/**
 * apartments 한 행 조건부 갱신 — 날짜·출처·본 때가 이전 값 그대로일 때만(수집 회차의 이전 날짜는 늘 빈칸이라 `use_approved_on IS NULL` 이 된다).
 * @param {any} sb @param {{ id: string; before: import("./_bldrgst-plan.mjs").Four; after: import("./_bldrgst-plan.mjs").Four }} r
 * @returns {Promise<"ok" | "race" | "fail">}
 */
export async function updateApartment(sb, { id, before, after }) {
  let q = sb.from("apartments").update({ use_approved_on: after.on, use_approved_src: after.src, use_approved_checked_at: after.checked_at, use_approved_basis: after.basis }).eq("id", id);
  for (const [k, v] of /** @type {const} */ ([["use_approved_on", before.on], ["use_approved_src", before.src], ["use_approved_checked_at", before.checked_at]])) q = v == null ? q.is(k, null) : q.eq(k, v);
  const { data, error } = await q.select("id");
  if (error) { logError(PHASE, `${id} 갱신 실패: ${error.message}`); return "fail"; }
  return data?.length === 1 ? "ok" : "race";
}

/** @param {any} sb @returns {Promise<AptRow[]>} */
const loadApartments = (sb) => selectAll((q) => q.from("apartments").select("id,name,region,gu,address,bjd_code,lot_main,lot_sub,completion,units,unit_source,naver_presale_no,complex_key,use_approved_on,use_approved_src,use_approved_checked_at,use_approved_basis"), sb, "id");

/** 명단에 오른 묶음 → 그 명단 주소들(출처마다 가장 새 완성 batch 만). @param {any} sb @param {ReadonlyMap<string, AptRow>} byId */
async function loadGovAddresses(sb, byId) {
  /** @type {any[]} */ const rows = await selectAll((q) => q.from("unsold_gov_list").select("id,source,as_of,batch_id,batch_rows,fetched_at,address,apartment_id"), sb, "id");
  /** @type {Map<string, any[]>} */ const batches = new Map();
  for (const r of rows) push(batches, `${r.source}|${r.as_of}|${r.batch_id}`, r);
  /** @type {Map<string, any[]>} */ const newest = new Map();
  for (const b of batches.values()) {
    if (b.length !== Number(b[0].batch_rows)) continue;
    const cur = newest.get(b[0].source)?.[0];
    if (!cur || b[0].as_of > cur.as_of || (b[0].as_of === cur.as_of && Date.parse(b[0].fetched_at) > Date.parse(cur.fetched_at))) newest.set(b[0].source, b);
  }
  /** @type {Map<string, string[]>} */ const out = new Map();
  for (const r of [...newest.values()].flat()) {
    const a = byId.get(r.apartment_id);
    if (a && r.address) push(out, a.complex_key ?? a.id, r.address);
  }
  return out;
}

/**
 * 실거래 지번 — 이 단지에 붙은 거래 열쇠마다 가장 최근 매매 줄들의 지번(법정동 코드는 매매 줄에만 있다).
 * @param {any} sb @param {ReadonlyArray<string>} aptSeqs @returns {Promise<Lot[]>}
 */
export async function fetchDealLots(sb, aptSeqs) {
  /** @type {Lot[]} */ const out = [];
  for (const k of aptSeqs) {
    const { data, error } = await sb.from("trade_deals").select("id,sgg_cd,umd_cd,jibun_main,jibun_sub").eq("apt_seq", k).eq("trade_type", "sale").order("deal_month", { ascending: false }).order("id", { ascending: false }).limit(5);
    if (error) throw new Error(`trade_deals 조회 실패: ${error.message}`);
    for (const d of data ?? []) { const l = lotOf("trade_deals", `${d.sgg_cd}${d.umd_cd}`, d.jibun_main, d.jibun_sub); if (l) out.push(l); }
  }
  return out;
}

/**
 * 앞 회차에 조회가 실패한 단지 — 창구를 부른 가장 최근 회차가 남긴 `BLDRGST_RETRY_LATER` 표식에서 읽는다(되돌리기·승인 반영·도중 오류 회차에는 이 표식이 없어 건너뛴다).
 * @param {any} sb @returns {Promise<Set<string>>}
 */
async function loadFailedBefore(sb) {
  const { data, error } = await sb.from("collector_runs").select("error_message,started_at").eq("collector", PHASE).order("started_at", { ascending: false }).limit(10);
  if (error) throw new Error(`collector_runs 조회 실패: ${error.message}`);
  for (const r of data ?? []) {
    const m = /BLDRGST_RETRY_LATER \d+(?:\(([^)]*)\))?/.exec(r.error_message ?? "");
    if (m) return new Set((m[1] ?? "").split(",").filter(Boolean));
  }
  return new Set();
}

/**
 * 단지 하나 — 지번을 차례로 물어 확인될 때까지. 확인된 지번이 없으면 가장 가까이 간 판정을 남긴다.
 * @param {AptRow} a
 * @param {{ units: number | null; todayKst: string; decisions: BldDecision[]; dealLots: () => Promise<Lot[]>; govLots: () => Lot[]; lookup: (lot: Lot) => Promise<LotResult>; checkedAt: string }} ctx
 * @returns {Promise<{ row: PlanRow; results: LotResult[] }>}
 */
export async function planApartment(a, { units, todayKst, decisions, dealLots, govLots, lookup, checkedAt }) {
  /** @type {Array<{ result: LotResult; judgement: ReturnType<typeof judgeTitles> }>} */ const attempts = [];
  const seen = new Set();
  // 앞 지번에서 확인되면 뒤 출처는 묻지도 읽지도 않는다
  for (const more of [async () => ({}), async () => ({ deals: await dealLots() }), async () => ({ govlist: govLots() })]) {
    for (const lot of lotOrder(a, { ...(await more()), decisions })) {
      if (seen.has(lot.key)) continue;
      seen.add(lot.key);
      const result = { ...(await lookup(lot)), lot };
      const judgement = judgeTitles(result.rows, { name: a.name, units, todayKst, completion: a.completion, key: lot.key, decisions });
      attempts.push({ result, judgement });
      if (isApproved(judgement.verdict)) break;
    }
    if (attempts.some((x) => isApproved(x.judgement.verdict))) break;
  }
  const tried = attempts.map((x) => ({ src: x.result.lot.src, key: x.result.lot.key, verdict: x.judgement.verdict }));
  return { row: buildPlanRow(a, pickAttempt(attempts), { tried, checkedAt, rev: decisionsRev(decisions), ignored: decisions.some((d) => d.status === "ignored") }), results: attempts.map((x) => x.result) };
}

/**
 * @param {{ argv?: string[]; sb?: any; now?: Date; apiKey?: string; callApi?: typeof molitApiCall; delayMs?: number; decisionsPath?: string; artifactsRoot?: string }} [deps]
 * @returns {Promise<{ impact?: any; impactPath?: string; wrote: number; exitCode?: number }>}
 */
export async function main(deps = {}) {
  const args = parseArgs(deps.argv ?? process.argv.slice(2));
  const now = deps.now ?? new Date();
  const rpt = createReporter(PHASE);
  if (!deps.sb) loadEnv();
  const sb = deps.sb ?? getSupabase();
  const apiKey = deps.apiKey ?? process.env.MOLIT_KEY ?? "";
  /** @type {string[]} */ const markers = [];
  const state = { calls: 0, recorded: false };
  /** @param {string} status @param {number} ok @param {number} fail @param {number} [skip] */
  const finish = async (status, ok, fail, skip = 0) => {
    state.recorded = true;
    const s = rpt.summary();
    if (args.dryRun) return; // 미리보기는 collector_runs 에 적지 않는다
    await recordCollectorRun(PHASE, { ...s, status, ok, fail, skip, startedAt: now.toISOString(), errorMessage: markers.length ? markers.join(" · ").slice(0, 1800) : null }, deps.sb ?? null);
  };
  try {
    return args.undo ? await undoRun(args.undo, { sb, rpt, markers, finish }) : await run(args, deps, { now, apiKey, rpt, sb, markers, state, finish });
  } catch (e) {
    if (args.apply && !state.recorded) {
      markers.unshift(`BLDRGST_ERROR ${maskKey(e, apiKey)}`.slice(0, 400));
      await finish("failure", 0, 1);
    }
    throw e;
  } finally {
    // 미리보기도 하루 한도는 쓴다 — 로그로 남기고, 한도 표에는 실제 회차만(공용 함수가 --dry-run 이면 건너뛴다)
    log(PHASE, `창구 호출 ${state.calls}회(재시도 포함)`);
    if (!args.dryRun) await recordApiQuota(PHASE, "BldRgstHubService", state.calls, deps.sb ?? null);
  }
}

/** @typedef {{ sb: any; rpt: ReturnType<typeof createReporter>; markers: string[]; finish: (s: string, ok: number, fail: number, skip?: number) => Promise<void> }} Ctx */

/**
 * @param {ReturnType<typeof parseArgs>} args @param {NonNullable<Parameters<typeof main>[0]>} deps
 * @param {Ctx & { now: Date; apiKey: string; state: { calls: number } }} ctx
 */
async function run(args, deps, { now, apiKey, rpt, sb, markers, state, finish }) {
  // 판정 파일이 깨졌으면 창구·DB 를 부르기 전에 멈춘다
  /** @type {Map<string, BldDecision[]>} */ const decisions = new Map();
  let ignored = 0;
  const warn = (/** @type {string} */ msg) => { ignored++; logError(PHASE, msg); };
  for (const d of parseBldDecisions(JSON.parse(readFileSync(deps.decisionsPath ?? DECISIONS_PATH, "utf8")), kstDayOf(now), warn)) push(decisions, d.apartment_id, d);
  const artifactsRoot = deps.artifactsRoot ?? resolve(ROOT, ".omc/artifacts/building-register");
  if (ignored) markers.push(`BLDRGST_DECISION_IGNORED ${ignored}(근거 출처 부족)`);
  if (!args.applyFrom && !apiKey) throw new Error("MOLIT_KEY 가 없습니다");

  // ── 읽기 ──
  const apts = await loadApartments(sb);
  // 첫 회차 거부는 창구를 부르기 전에 — 어차피 못 쓸 회차가 하루 한도를 쓰지 않게
  if (args.apply && !args.applyFrom && !firstRunDone(apts, now)) {
    markers.unshift("BLDRGST_FIRST_NEEDS_APPROVAL 첫 회차(대상의 절반을 보기 전)는 --dry-run --impact-out=<경로> 로 미리 본 뒤 --apply --apply-from=<승인한 impact> 로만");
    logError(PHASE, `[차단] ${markers[0]} — 창구 호출 0 · 쓰기 0`);
    await finish("failure", 0, 1);
    return { wrote: 0, exitCode: EXIT_FIRST_NEEDS_APPROVAL };
  }
  const byId = new Map(apts.map((a) => [a.id, a]));
  /** @type {Map<string, AptRow[]>} */ const bundles = new Map();
  for (const a of apts) push(bundles, a.complex_key ?? a.id, a);
  /** @type {any[]} */ const links = await selectAll((q) => q.from("apartment_trade_links").select("id,apartment_id,link_key").eq("link_kind", "apt_seq").eq("status", "active"), sb, "id");
  /** @type {Map<string, string[]>} */ const seqs = new Map();
  for (const l of links) push(seqs, l.apartment_id, l.link_key);
  const govAddr = await loadGovAddresses(sb, byId);
  const emdCodes = buildEmdCodes(apts);

  // ── 승인 파일(있으면 그 원문·그 명단만) ──
  const approved = args.applyFrom ? readApproved(args.applyFrom) : null;
  const cls = approved ? classifyApproved(approved.plan, byId) : null;
  const failedBefore = approved ? new Set() : await loadFailedBefore(sb);
  const picked = approved ? null : selectTargets(apts, now, decisions, failedBefore);
  const targets = cls ? cls.todo.map((r) => /** @type {AptRow} */ (byId.get(r.id))) : /** @type {NonNullable<typeof picked>} */ (picked).targets;
  if (picked) log(PHASE, `대상 ${targets.length} · 기다림 ${picked.counts.wait} · 확인됨 ${picked.counts.confirmed} · 6개월보다 먼 앞날 ${picked.counts.far} · 입주 예정 달 빈칸·형식 밖 ${picked.counts.bad_completion}`);
  if (cls) log(PHASE, `[승인 파일] 남음 ${cls.todo.length} · 이미 씀 ${cls.done.length} · 그 밖(그 사이 바뀜) ${cls.other.length}`);

  // ── 묻기 · 판정 ──
  const runNow = approved ? new Date(approved.generatedAt) : now; // 「오늘까지」 판정은 원문을 받은 날 기준
  /** @type {Map<string, LotResult>} */ const lots = approved?.lots ?? new Map();
  const callApi = deps.callApi ?? molitApiCall, delayMs = deps.delayMs ?? REQUEST_DELAY;
  /** 실제로 나가는 요청마다(재시도 포함) 예산을 본다. */
  const onRequest = () => {
    if (state.calls >= args.budgetCalls) throw new BudgetReached(`호출 ${state.calls}회`);
    state.calls++;
  };
  /** @param {Lot} lot @returns {Promise<LotResult>} */
  const lookup = async (lot) => {
    const hit = lots.get(lot.key);
    if (hit) return hit;
    if (approved) throw new Error(`승인 파일의 원문에 없는 지번 ${lot.key}`);
    const rows = await fetchAllTitles(async (pageNo) => {
      if (state.calls > 0 && delayMs) await sleep(delayMs);
      return callApi(PHASE, API_BASE, API_ENDPOINT, { sigunguCd: lot.sigunguCd, bjdongCd: lot.bjdongCd, platGbCd: lot.platGbCd, bun: lot.bun, ji: lot.ji, _type: "json", numOfRows: String(PAGE_SIZE), pageNo: String(pageNo) }, apiKey, { bigNumbersAsText: true, onRequest });
    });
    const r = { lot, batchId: stamp(now), fetchedAt: now.toISOString(), rows };
    lots.set(lot.key, r);
    return r;
  };
  if (!approved && targets.length) {
    const n = (await lookup(CANARY.lot)).rows.length;
    if (n < CANARY.minRows) throw new Error(`BLDRGST_CANARY 답을 아는 지번 ${CANARY.lot.key} 이 ${n}줄(최소 ${CANARY.minRows}) — 창구가 빈 답을 주는 것으로 보고 멈춤`);
  }
  const gate = createKaptFailureGate();
  /** @type {PlanRow[]} */ const plan = [];
  /** @type {Map<string, LotResult[]>} */ const resultsOf = new Map();
  /** @type {Array<{ id: string; error: string }>} */ const failed = [];
  let budgetHit = false, stopped = "";
  for (const a of targets) {
    if (rpt.interrupted()) break;
    const key = a.complex_key ?? a.id;
    try {
      const { row, results } = await planApartment(a, {
        units: pickBundleUnits(bundles.get(key) ?? [a])?.units ?? null, todayKst: kstDayOf(runNow), decisions: decisions.get(a.id) ?? [], checkedAt: runNow.toISOString(),
        dealLots: () => fetchDealLots(sb, seqs.get(a.id) ?? []), govLots: () => (govAddr.get(key) ?? []).flatMap((ad) => govlistLot(a, ad, emdCodes) ?? []), lookup,
      });
      gate.success();
      plan.push(row);
      resultsOf.set(a.id, results);
    } catch (e) {
      if (e instanceof BudgetReached) { budgetHit = true; break; }
      const msg = maskKey(e, apiKey).slice(0, 200);
      failed.push({ id: a.id, error: msg });
      logError(PHASE, `${a.id} ${a.name}: ${msg}`);
      const stop = approved ? null : gate.failure(e);
      if (stop) { stopped = maskKey(stop, apiKey); break; }
    }
  }

  // ── 미리보기(항상) ──
  const summary = summarize(plan), br = breaker(summary);
  const noLot = plan.filter((r) => r.after.basis.q_key == null).length;
  const rowsOf = (/** @type {string} */ k) => lots.get(k)?.rows ?? [];
  const lowSimBelow = firstRunDone(apts, now) ? LOW_SIM : LOW_SIM_FIRST;
  const review = reviewRows(plan, rowsOf), lowSim = lowSimRows(plan, rowsOf, lowSimBelow);
  // 평시에는 확인이 풀리는 행만 빼고 쓴다 — 한 행 때문에 회차 전체를 막지 않는다(승인 파일로는 쓴다)
  const unconfirmHeld = approved ? [] : plan.filter((r) => r.action === "write_unconfirm").map((r) => r.id);
  // 이미 날짜가 적힌 단지에 「남의 건물」 판정이 더해졌다 — 수집기는 적힌 날짜를 안 바꾸므로 검수 뒤 `--undo` 로 푼다
  const rejectedButDated = apts.filter((a) => a.use_approved_on != null && (decisions.get(a.id) ?? []).some((d) => d.status === "rejected" && (d.q_key == null || d.q_key === a.use_approved_basis?.q_key))).map((a) => a.id);
  // 날짜는 이미 적혔는데 검수로 정한 지번이나 대장 번호(근거가 모자란 것도)는 다른 건물이다 — 저절로 안 바뀌므로 같은 길로 푼다
  const activeButDated = apts.filter((a) => a.use_approved_on != null && (decisions.get(a.id) ?? []).some((d) => d.status !== "rejected"
    && ((d.q_key != null && d.q_key !== a.use_approved_basis?.q_key) || (d.mgm_bldrgst_pk != null && !a.use_approved_basis?.mgm_bldrgst_pks?.includes(d.mgm_bldrgst_pk))))).map((a) => a.id);
  const rawText = JSON.stringify([...lots.values()]);
  const impact = {
    kind: "bldrgst-impact", generatedAt: runNow.toISOString(), phase: PHASE, mode: args.dryRun ? "dry-run" : "apply", externalCalls: state.calls, targets: { total: targets.length, seen: plan.length, ...(picked?.counts ?? {}) },
    budgetHit, stopped: stopped || null, interrupted: rpt.interrupted(), summary, noLot, breaker: br, review, lowSim, lowSimBelow, unconfirmHeld, rejectedButDated, activeButDated, failed, rawSha256: sha256(rawText), plan,
  };
  const impactPath = args.impactOut ?? resolve(artifactsRoot, `impact-${stamp(now)}.json`);
  mkdirSync(dirname(impactPath), { recursive: true });
  writeFileSync(`${impactPath}.raw.json`, rawText, "utf8");
  writeFileSync(impactPath, JSON.stringify(impact, null, 2), "utf8");
  log(PHASE, `[전이표] 본 단지 ${plan.length} · 판정 ${JSON.stringify(summary.byVerdict)} · 쓸 것 ${JSON.stringify(summary.byAction)} · 확인된 지번 출처 ${JSON.stringify(summary.confirmedByLotSrc)} · 검수할 것 ${review.length} · 확인됐지만 이름이 덜 닮음(${lowSimBelow} 미만) ${lowSim.length} · 확인 풀림(안 씀) ${unconfirmHeld.length} · 실패 ${failed.length}`);
  log(PHASE, `[IMPACT] ${impactPath}`);
  if (br.tripped) log(PHASE, `[차단기] ${br.reasons.join(" / ")}${args.dryRun ? " — 경고(미리보기)" : ""}`);

  // ── 표식 ──
  if (stopped) markers.push(`BLDRGST_STOP ${stopped}`);
  if (failed.length) markers.push(`${approved ? "BLDRGST_PLAN_MISMATCH 다시 세우기 실패" : "BLDRGST_FETCH_FAIL"} ${failed.length}`);
  if (!approved) {
    // 이번에 실패한 단지 + 앞서 실패했고 이번에 차례가 안 온 단지(빠뜨리면 다음 회차에 다시 맨 앞에 선다)
    const reached = new Set([...plan.map((r) => r.id), ...failed.map((f) => f.id)]);
    const later = [...failed.map((f) => f.id), ...targets.filter((a) => failedBefore.has(a.id) && !reached.has(a.id)).map((a) => a.id)];
    markers.push(`BLDRGST_RETRY_LATER ${later.length}${later.length ? `(${later.slice(0, RETRY_LATER_MAX).join(",")})` : ""}`);
  }
  if (unconfirmHeld.length) markers.push(`BLDRGST_UNCONFIRM_HELD ${unconfirmHeld.length}(${unconfirmHeld.slice(0, 10).join(",")})`);
  if (budgetHit) markers.push(`BLDRGST_BUDGET ${args.budgetCalls}회에서 멈춤 — 남은 ${targets.length - plan.length - failed.length}곳은 다음 회차`);
  for (const [k, n] of /** @type {const} */ ([["REVIEW", review.length], ["LOW_SIM", lowSim.length], ["NO_ROWS", summary.byVerdict.no_rows], ["NO_APT_ROWS", summary.byVerdict.no_apt_rows], ["NO_LOT", noLot], ["BAD_COMPLETION", picked?.counts.bad_completion ?? 0], ["REJECTED_BUT_DATED", rejectedButDated.length], ["ACTIVE_BUT_DATED", activeButDated.length]])) if (n) markers.push(`BLDRGST_${k} ${n}`);
  if (args.dryRun) {
    if (markers.length) log(PHASE, `[표식] ${markers.join(" · ")}`);
    await finish("success", 0, 0);
    log(PHASE, "=== 미리보기 끝 — DB 쓰기 0 ===");
    return { impact, impactPath, wrote: 0 };
  }

  // ── 반영 ──
  let toWrite = plan.filter((r) => !unconfirmHeld.includes(r.id)), mismatch = 0;
  if (approved && cls) {
    const want = new Map(cls.todo.map((r) => [r.id, r]));
    toWrite = plan.filter((r) => samePlanRow(r, /** @type {PlanRow} */ (want.get(r.id))));
    const bad = [...plan.filter((r) => !toWrite.includes(r)).map((r) => r.id), ...cls.other];
    mismatch = bad.length;
    if (mismatch) markers.unshift(`BLDRGST_PLAN_MISMATCH ${mismatch}(${bad.slice(0, 10).join(",")}) — 이 행들은 안 씀(새로 미리보기 뒤 다시 승인)`);
  } else if (br.tripped) {
    markers.unshift(`BLDRGST_BREAKER 승인 필요 — --apply --apply-from=${impactPath} · ${br.reasons.join(" / ")}`);
    logError(PHASE, `[차단] ${markers[0]} — 쓰기 0`);
    await finish("failure", 0, 1);
    return { impact, impactPath, wrote: 0, exitCode: EXIT_FAILURE };
  }
  if (toWrite.length) {
    mkdirSync(artifactsRoot, { recursive: true });
    const bk = buildBackup(toWrite, now.toISOString()), ts = stamp(now);
    writeFileSync(resolve(artifactsRoot, `before-${ts}.json`), JSON.stringify(bk.before, null, 2), { encoding: "utf8", flag: "wx" });
    writeFileSync(resolve(artifactsRoot, `restore-${ts}.json`), JSON.stringify(bk.restore, null, 2), { encoding: "utf8", flag: "wx" });
    log(PHASE, `[사본] ${artifactsRoot} before/restore-${ts}.json`);
  }
  let ok = 0, confirmed = 0, race = 0, fail = 0;
  /** 지번마다 원문은 한 번만 쓴다 — 여러 행이 같은 지번을 볼 수 있다. @type {Map<string, string | null>} */ const written = new Map();
  for (const r of toWrite) {
    if (rpt.interrupted()) break;
    let err = null;
    for (const res of resultsOf.get(r.id) ?? []) {
      if (!res.rows.length) continue; // 0줄 응답 — 넣을 줄이 없다(옛 batch 는 그대로)
      if (!written.has(res.lot.key)) written.set(res.lot.key, await writeTitleBatch(sb, buildTitleRows(res, r.id)));
      const w = written.get(res.lot.key) ?? null;
      if (w !== NEWER_BATCH) err ??= w;
    }
    if (err) { fail++; logError(PHASE, `${r.id} 원문 표 쓰기 실패 — 단지 칸은 안 씀: ${err}`); continue; }
    const res = await updateApartment(sb, r);
    if (res === "ok") { ok++; if (isApproved(r.verdict)) confirmed++; } else if (res === "race") race++; else fail++;
  }
  const newer = [...written.values()].filter((v) => v === NEWER_BATCH).length;
  if (ok) markers.push(`BLDRGST_WROTE 확인 ${confirmed} · 본 때만 ${ok - confirmed}`);
  if (newer) markers.push(`BLDRGST_NEWER_BATCH ${newer}(원문 안 바꿈)`);
  const interrupted = rpt.interrupted();
  const resume = `--apply --apply-from=${args.applyFrom ?? impactPath}`;
  if (fail || race || interrupted) markers.unshift(`BLDRGST_WRITE 실패 ${fail} · 경합 ${race}${interrupted ? " · 도중 끊김" : ""} — 이어 쓰기: ${resume}`);
  const bad = fail + race + mismatch + failed.length + (stopped ? 1 : 0);
  const status = interrupted ? "partial" : bad ? "failure" : "success";
  log(PHASE, `=== 반영 끝 — 단지 ${ok}행(확인 ${confirmed} · 본 때만 ${ok - confirmed}) · 경합 ${race} · 실패 ${fail} · 승인과 다름 ${mismatch} · 원문 지번 ${[...written.values()].filter((v) => v == null).length} · 더 새 원문이 있어 안 바꾼 지번 ${newer} ===`);
  await finish(status, ok, bad, summary.byVerdict.no_rows + summary.byVerdict.no_apt_rows);
  return { impact, impactPath, wrote: ok, ...(status === "failure" ? { exitCode: EXIT_FAILURE } : {}) };
}

/** 승인 파일 + 그 원문(`<파일>.raw.json`) — 모양이나 지문이 다르면 던진다. @param {string} path @returns {{ generatedAt: string; plan: PlanRow[]; lots: Map<string, LotResult> }} */
function readApproved(path) {
  const j = JSON.parse(readFileSync(path, "utf8"));
  if (j?.kind !== "bldrgst-impact" || !Array.isArray(j.plan)) throw new Error("--apply-from: 건축물대장 impact 파일이 아닙니다");
  if (!j.plan.length) throw new Error("--apply-from: 쓸 행이 없는 impact 파일입니다");
  const rawText = readFileSync(`${path}.raw.json`, "utf8");
  if (sha256(rawText) !== j.rawSha256) throw new Error("--apply-from: 원문 파일(.raw.json)이 승인한 미리보기의 것이 아닙니다(지문 다름)");
  return { generatedAt: j.generatedAt, plan: j.plan, lots: new Map(JSON.parse(rawText).map((/** @type {LotResult} */ r) => [r.lot.key, r])) };
}

/** 되돌리기 — 지금 값이 이번에 쓴 값 그대로인 행만 옛 값으로(원문 표는 받은 사실이라 그대로 둔다). @param {string} path @param {Ctx} ctx */
async function undoRun(path, { sb, rpt, markers, finish }) {
  const j = JSON.parse(readFileSync(path, "utf8"));
  if (j?.kind !== "bldrgst-restore" || !Array.isArray(j.rows)) throw new Error("--undo: 건축물대장 restore 파일이 아닙니다");
  // 수집기는 날짜가 빈칸인 행만 고치므로 역계획에 날짜가 있을 수 없다 — 있으면 손댄 파일이거나 다른 파일이다
  const dated = j.rows.filter((/** @type {any} */ r) => r.after?.on != null);
  if (dated.length) throw new Error(`--undo: 날짜를 새로 적는 줄이 ${dated.length}개 있습니다(${dated[0].id}) — 되돌리기는 날짜를 비우기만 합니다`);
  // 「확인됨」 표시(출처)를 되살리는 것은 날짜가 갈려 확인만 됐던 행뿐이다 — 수집기가 쓴 줄이면 before 에 본 때가 있다(없으면 본 적 없는 행)
  const claims = j.rows.filter((/** @type {any} */ r) => r.after?.src != null && (r.after.basis?.verdict !== "dates_split" || r.before?.checked_at == null));
  if (claims.length) throw new Error(`--undo: 확인 출처를 적는 줄이 ${claims.length}개 있습니다(${claims[0].id}) — 되돌리기는 확인을 만들지 않습니다`);
  let ok = 0, race = 0, fail = 0;
  for (const r of j.rows) {
    if (rpt.interrupted()) break;
    const res = await updateApartment(sb, r);
    if (res === "ok") ok++; else if (res === "race") race++; else fail++;
  }
  markers.push(`BLDRGST_UNDO 되돌림 ${ok} · 그 사이 바뀜 ${race} · 실패 ${fail}`);
  log(PHASE, markers[0]);
  await finish(rpt.interrupted() ? "partial" : race || fail ? "failure" : "success", ok, race + fail);
  return { wrote: ok, ...(race || fail ? { exitCode: EXIT_FAILURE } : {}) };
}

const isCLI = !!process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() ?? "");
if (isCLI) {
  main().then((r) => { if (r.exitCode) process.exitCode = r.exitCode; }).catch((err) => {
    logError(PHASE, err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
