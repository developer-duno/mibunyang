// @ts-check
/**
 * 건축물대장 표제부 ↔ 우리 단지 맞춰 보기 — 순수 함수만(DB·외부 호출 0). 설계서 `docs/superpowers/plans/2026-12-31-facts-only-three-lanes.md` §4-2·§4-3.
 *
 * 저장 게이트(차례대로 · 하나라도 떨어지면 날짜를 쓰지 않는다):
 *   ① 줄 고르기 — 주건축물이고 용도가 아파트이며 세대가 있는 줄만. 응답 0줄 = `no_rows` · 고른 줄 0 = `no_apt_rows`
 *   ② 이름 — 닮음 `NAME_MIN_SIM` 미만이거나 차수·블록이 충돌하면 `other_building` · 닮았지만 차수·단지·블록 표시가 서로 다르면(한쪽에만 있는 것 포함) `needs_review`
 *   ③ 세대 수 — 고른 줄의 세대 합이 묶음 세대수와 다르거나 우리 세대수가 비면 `needs_review`
 *   ③-b 입주 예정 — 사용승인일이 우리 입주 예정 달보다 `EARLY_MAX_MONTHS` 개월 넘게 이르면 `needs_review`(같은 땅의 헐린 옛 건물)
 *   ④ 날짜 — 모든 동이 8자리 날짜 · 오늘까지 · 같은 날이면 `ok`, 날짜가 갈리면 `dates_split`(확인됨 · 날짜만 미정 — 설계서 §10 D1),
 *      빈칸·형식 밖·앞날인 동이 하나라도 있으면 `needs_review`(사용승인 사실이 확인되지 않음)
 * 애매하면 저장하지 않고 `needs_review` — 틀린 날짜를 쓰는 것보다 검수(Claude 가 다른 출처와 맞대는 일)를 거치는 편이 낫다.
 * 「줄 없음」은 안 지어졌다는 증거가 아니다 — 다른 지번에 올라 있는 단지가 표본 15곳 중 4곳이었다.
 */
import { stringSimilarity } from "./_shared.mjs";
import { normalizeComplexName } from "./_same-complex.mjs";
import { blockConflict, phaseConsistent, stripRoundWords } from "./_kakao-poi.mjs";
import { completionMonthIndex, romanPhaseNumbers } from "./_match-gates.mjs";

/**
 * 이름 닮음 하한. 표본 60곳(2026-12-31)으로 쟀다. 문턱을 받치는 것은 한 쌍뿐이다 — 맞는 건물의 최저 0.400(의정부역 파밀리에Ⅰ ↔ 「의정부역 진흥 마제스타워」)과
 * 다른 단지 0.333(평택 동문 굿모닝힐 맘시티 2차 ↔ 「평택지제역동문디이스트2단지」). 남의 건물도 0.308 까지 닮는다(만촌자이르네 ↔ 만촌1동사무소).
 * 문턱 근처는 세대 수(게이트 ③)가 받치고, 0.75(첫 회차는 0.95) 미만으로 확인된 단지는 전이표가 명단으로 따로 낸다(`lowSimRows`).
 */
export const NAME_MIN_SIM = 0.4;
/** 세대 수 허용 차이 — 표본 조사와 같은 값(1세대 또는 2% 가운데 큰 쪽). */
export const UNITS_TOLERANCE_RATIO = 0.02;
/** 사용승인일이 입주 예정 달보다 이만큼(달)까지 이른 것은 받아들인다 — 넘으면 같은 땅의 옛 건물일 수 있어 검수한다. */
export const EARLY_MAX_MONTHS = 18;
/** 괄호 속이 이 낱말들뿐이면 단지 이름이 아니다 — 「가나 아파트(공공분양)」 ↔ 「다라마을(공공분양)」 이 같은 이름으로 읽히지 않게. */
const GENERIC_WORDS = /공공|민간|국민|영구|장기|전세|지원|임대|분양|전환|신혼희망타운|행복주택|주상복합|주거복합|아파트|오피스텔|도시형|생활|주택|주거용|[\s·,/+&-]/g;
/** 검수 판정이 `active` 로 쓰이려면 있어야 하는 서로 다른 출처 수 — 모자라면 그 줄을 무시하고 그 단지는 저장하지 않는다. */
export const ACTIVE_MIN_SOURCES = 2;
/** 근거 출처 이름 — 이 목록이나 `site:<도메인>` 만 받는다(철자만 바꾼 같은 출처를 둘로 세지 않게). */
export const EVIDENCE_SOURCES = ["naver_complex", "molit_trade", "gov_list", "applyhome"];
/** `site:` 로 적으면 안 되는 도메인(그 아래 도메인도) — 건축물대장 자신이거나 위 목록에 이미 이름이 있는 출처. */
const SITE_REFUSED = /** @type {Array<[string, string]>} */ ([
  ["eais.go.kr", "건축물대장 자신"], ["hub.go.kr", "건축물대장 자신"], ["data.go.kr", "건축물대장 자신"], ["gov.kr", "건축물대장 자신"],
  ["land.naver.com", "naver_complex 로 적는다"], ["rt.molit.go.kr", "molit_trade 로 적는다"], ["applyhome.co.kr", "applyhome 으로 적는다"],
]);
/** 이름으로 적은 출처가 있는 곳 — 그 도메인을 `site:` 로 또 적어도 하나로 센다. */
const SOURCE_PLACE = /** @type {Record<string, string>} */ ({ naver_complex: "naver.com", molit_trade: "molit.go.kr" });
/** 판정 여섯 값(설계서 §3-2). */
export const VERDICTS = /** @type {const} */ (["ok", "no_rows", "no_apt_rows", "other_building", "needs_review", "dates_split"]);

/** @typedef {typeof VERDICTS[number]} Verdict */
/** @typedef {"apartments" | "trade_deals" | "govlist"} LotSrc */
/** @typedef {{ sigunguCd: string; bjdongCd: string; platGbCd: "0"; bun: string; ji: string; key: string; src: LotSrc }} Lot */
/** @typedef {Record<string, any>} TitleRow 창구 응답 한 줄(78칸) */
/**
 * @typedef {{ mgm_bldrgst_pk: string | null; bld_nm: string | null; dong_nm: string | null; main_atch_gb: string | null; regstr_kind: string | null;
 *   main_purps: string | null; etc_purps: string | null; hhld_cnt: number | null; use_apr_day: string | null; plat_plc: string | null; new_plat_plc: string | null }} TitleExtract
 */
/**
 * @typedef {{ verdict: Verdict; use_approved_on: string | null; why: string | null; bld_nm: string | null; name_sim: number | null; units_sum: number; dong_count: number;
 *   our_units: number | null; date_min: string | null; date_max: string | null; date_kinds: number; mgm_bldrgst_pks: string[]; decided: boolean }} Judgement
 */
/**
 * @typedef {{ apartment_id: string; q_key: string | null; mgm_bldrgst_pk: string | null; status: "active" | "rejected" | "ignored"; names: string[]; why: string; decided_at: string; evidence: Array<{ source: string; value: string; seen_on: string }> }} BldDecision
 *   `ignored` 는 파일에 못 적는다 — 근거가 모자란 `active` 를 읽을 때 붙인다(`parseBldDecisions`).
 */

/** 창구가 빈칸을 공백 한 칸(" ")으로 준다. @param {unknown} v @returns {string | null} */
const text = (v) => { const s = String(v ?? "").trim(); return s ? s : null; };

/**
 * "YYYYMMDD" → "YYYY-MM-DD". 8자리가 아니거나(옛 건물은 「1960」처럼 연도만 온다) 달력에 없는 날이면 null.
 * @param {unknown} v
 * @returns {string | null}
 */
export function parseAprDay(v) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(v ?? "").trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/** 원문 한 줄 → 표에 따로 뽑아 두는 칸. @param {TitleRow} r @returns {TitleExtract} */
export function extractTitle(r) {
  const hh = text(r.hhldCnt);
  return {
    mgm_bldrgst_pk: text(r.mgmBldrgstPk), bld_nm: text(r.bldNm), dong_nm: text(r.dongNm), main_atch_gb: text(r.mainAtchGbCdNm), regstr_kind: text(r.regstrKindCdNm),
    main_purps: text(r.mainPurpsCdNm), etc_purps: text(r.etcPurps), hhld_cnt: hh != null && /^\d+$/.test(hh) ? Number(hh) : null,
    use_apr_day: parseAprDay(r.useAprDay), plat_plc: text(r.platPlc), new_plat_plc: text(r.newPlatPlc),
  };
}

/**
 * 게이트 ① — 아파트 동인가. 용도가 공동주택인 주건축물 가운데 연립·다세대·기숙사를 빼고, 세대가 있는 줄만
 * (「생활편익시설」처럼 세대 0인 주건축물 줄이 표본에 있다 — 날짜 갈림을 만들지 않게 뺀다).
 * @param {TitleExtract} t
 */
export function isAptTitle(t) {
  if (t.main_atch_gb !== "주건축물" || !((t.hhld_cnt ?? 0) > 0)) return false;
  const etc = t.etc_purps ?? "";
  if (/아파트/.test(etc)) return true;
  return t.main_purps === "공동주택" && !/연립|다세대|다가구|기숙사/.test(etc);
}

/** 비교할 이름 후보 — 전체 · 괄호 뗀 것 · 괄호 속(3글자 이상 · 흔한 말뿐이면 뺀다). 「…(새나루마을 11단지)」처럼 대장 이름이 괄호 속에 있는 단지가 있다. @param {string} name */
function nameCandidates(name) {
  const inner = [...name.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]).filter((x) => x.replace(GENERIC_WORDS, "") !== "");
  return [...new Set([name, name.replace(/\([^)]*\)/g, " "), ...inner])].map((x) => x.trim()).filter((x) => x.length >= 3);
}

/**
 * 게이트 ② — 우리 이름과 대장 이름의 닮음(0~1). 차수·블록이 충돌하면 0(이름 전체로 먼저 본다 — 괄호를 뗀 뒤 보면 `(A7BL)` ↔ `(A6BL)` 가 같아진다).
 * @param {unknown} ours @param {unknown} theirs
 * @returns {number}
 */
export function nameSimilarity(ours, theirs) {
  const a = stripRoundWords(String(ours ?? "").normalize("NFKC")), b = stripRoundWords(String(theirs ?? "").normalize("NFKC"));
  if (blockConflict(a, b) || phaseConsistent(a, b) === "conflict") return 0;
  let best = 0;
  for (const x of nameCandidates(a)) {
    const kx = normalizeComplexName(x).skel;
    if (!kx) continue;
    for (const y of nameCandidates(b)) {
      const ky = normalizeComplexName(y).skel;
      if (ky) best = Math.max(best, stringSimilarity(kx, ky));
    }
  }
  return best;
}

/** 앞 글자에 붙은 로마 숫자 — 「SKVIEWII」·「294II」. 한계: 붙은 영문 I·IV·V·VI·IX·X 는 「MTV」 같은 상표 글자와 못 가려 안 읽는다(「294IV」 ↔ 「294」 는 같은 것으로 본다). */
const GLUED_ROMAN_RE = /(?<![IVX])(VIII|VII|III|II)(?![A-Z0-9])/g;
const GLUED_ROMAN = /** @type {Record<string, string>} */ ({ II: "2", III: "3", VII: "7", VIII: "8" });

/**
 * 이름에 든 차수·단지·블록 표시. 로마 숫자는 차수로 센다(Ⅱ = 2차).
 * Ⅰ·Ⅱ 는 NFKC 를 거치기 전 이름에서도 읽는다 — 거치면 「294Ⅱ」가 「294II」로 바뀌어 앞 글자에 붙은 영문으로 읽힌다.
 * 괄호 속이 「N차」뿐이면 차수로 안 센다 — 우리 이름 끝의 「(2차)」는 모집 회차다(괄호 밖 「2차」는 차수).
 * @param {unknown} name
 */
function phaseMarks(name) {
  const s = stripRoundWords(String(name ?? "").normalize("NFKC")).toUpperCase().replace(/\(\s*\d+\s*차\s*\)/g, " ");
  const nums = (/** @type {RegExp} */ re) => new Set([...s.matchAll(re)].map((m) => String(Number(m[1]))));
  const cha = nums(/(\d+)\s*차/g);
  const roman = new Set([...romanPhaseNumbers(s), ...romanPhaseNumbers(stripRoundWords(name)), ...[...s.matchAll(GLUED_ROMAN_RE)].map((m) => GLUED_ROMAN[m[1]])]);
  return {
    cha: new Set([...cha, ...roman]), romanOneOnly: cha.size === 0 && roman.size === 1 && roman.has("1"), dan: nums(/(\d+)\s*단지/g),
    block: new Set([...s.matchAll(/([A-Z]{0,3})\s*-?\s*(\d*)\s*(?:BL|블록|블럭)/g)].map((m) => m[1] + (m[2] ? Number(m[2]) : "")).filter(Boolean)),
  };
}
/** @param {Set<string>} a @param {Set<string>} b */
const sameSet = (a, b) => a.size === b.size && [...a].every((v) => b.has(v));

/**
 * 이름은 닮았는데 차수·단지·블록 표시가 서로 다른가(한쪽에만 있는 것도 다른 것이다) — 「데시앙2차」 ↔ 「데시앙」 · Ⅰ ↔ Ⅱ · 「2차 1단지」 ↔ 「1차 1단지」 · A블록 ↔ B블록.
 * 로마 숫자 Ⅰ 하나만 있고 상대에 차수가 없는 것은 같은 것으로 본다(첫 단지는 대장에 차수를 안 적는 일이 흔하다 — 의정부역 파밀리에Ⅰ). Ⅱ 부터는 다르다.
 * 블록이 한쪽에만 있는 것은 차수나 단지 번호가 서로 맞으면 같은 것으로 본다(대장은 택지 블록을 흔히 뗀다 — 「디센트 H2BL(2단지)」 ↔ 「디센트 2단지」).
 * 대장 이름의 「(2차)」는 괄호를 풀어 차수로 센다 — 대장에는 모집 회차가 없다. 그래서 우리 「X(2차)」 ↔ 대장 「X(2차)」 도 검수로 간다(우리 것은 모집 회차라 몇 차 건물인지 모른다).
 * 한계: 「차·단지·블록」 없이 숫자만 붙은 이름(래미안1 ↔ 래미안2)과 구역 번호는 못 본다.
 * @param {unknown} ours @param {unknown} theirs
 */
export function phaseDoubt(ours, theirs) {
  const a = phaseMarks(ours), b = phaseMarks(String(theirs ?? "").replace(/[(（]\s*(\d+\s*차)\s*[)）]/g, " $1 "));
  const chaSame = sameSet(a.cha, b.cha) || (a.romanOneOnly && b.cha.size === 0) || (b.romanOneOnly && a.cha.size === 0);
  const numbered = a.cha.size + a.dan.size > 0 && b.cha.size + b.dan.size > 0;
  const blockSame = sameSet(a.block, b.block) || (numbered && (a.block.size === 0 || b.block.size === 0));
  return !chaSame || !sameSet(a.dan, b.dan) || !blockSame;
}

/** 게이트 ③ — 세대 수가 맞나(±1세대 또는 2%). @param {number} ours @param {number} theirs */
export const unitsMatch = (ours, theirs) => Math.abs(ours - theirs) <= Math.max(1, ours * UNITS_TOLERANCE_RATIO);

/**
 * 응답 한 묶음(지번 하나의 줄 전부)을 우리 단지와 맞춰 본다.
 * @param {TitleRow[]} rows
 * @param {{ name: unknown; units: number | null; todayKst: string; completion?: unknown; key?: string; decisions?: ReadonlyArray<BldDecision> }} apt
 *   units = 묶음 세대수(`pickBundleUnits`) · todayKst = "YYYY-MM-DD" · completion = 입주 예정 달(빈칸·형식 밖이면 그 검사를 건너뛴다) ·
 *   key = 이 응답의 지번 열쇠 · decisions = 그 단지의 검수 판정 전부(이 지번에 걸리는 것은 `decisionsFor` 가 고른다)
 * @returns {Judgement}
 */
export function judgeTitles(rows, { name, units, todayKst, completion = null, key = "", decisions = [] }) {
  const { active, rejectedLot, rejectedPks, activeElsewhere } = decisionsFor(decisions, key, rows);
  const all = rows.map(extractTitle).filter((t) => !rejectedPks.has(t.mgm_bldrgst_pk ?? ""));
  const pk = active?.mgm_bldrgst_pk ?? null;
  let picked = all.filter(isAptTitle);
  // 검수로 받아들인 지번 — 대장 번호를 적었으면 그 줄만, 아니면 아파트 줄(없으면 주건축물 줄 전부: 주거용 오피스텔 등)
  if (active) {
    picked = pk ? all.filter((t) => t.mgm_bldrgst_pk === pk) : picked.length ? picked : all.filter((t) => t.main_atch_gb === "주건축물");
  }
  const names = [...new Set(picked.map((t) => t.bld_nm).filter((n) => n != null))];
  const scored = names.map((n) => ({ n, s: nameSimilarity(name, n), doubt: phaseDoubt(name, n) })).sort((x, y) => y.s - x.s || Number(x.doubt) - Number(y.doubt))[0] ?? null;
  const unitsSum = picked.reduce((sum, t) => sum + (t.hhld_cnt ?? 0), 0);
  const days = picked.map((t) => t.use_apr_day);
  const kinds = [...new Set(days.filter((d) => d != null))].sort();
  /** @param {Verdict} verdict @param {string | null} [why] @returns {Judgement} */
  const out = (verdict, why = null) => ({
    verdict, use_approved_on: verdict === "ok" ? kinds[0] : null, why, bld_nm: scored?.n ?? null, name_sim: scored ? Number(scored.s.toFixed(3)) : null,
    units_sum: unitsSum, dong_count: picked.length, our_units: units, date_min: kinds[0] ?? null, date_max: kinds.at(-1) ?? null, date_kinds: kinds.length,
    mgm_bldrgst_pks: picked.flatMap((t) => t.mgm_bldrgst_pk ?? []), decided: active != null || rejectedLot || rejectedPks.size > 0,
  });
  if (!rows.length) return out("no_rows");
  if (rejectedLot && !active) return out("other_building", "검수 판정 — 남의 건물");
  if (!picked.length) return out("no_apt_rows", rejectedPks.size ? "검수에서 거부한 대장 번호를 빼면 아파트 줄이 없음" : "아파트 줄이 없음(연립주택·오피스텔·업무시설 등만 있음)");
  if (!active) {
    if ((scored?.s ?? 0) < NAME_MIN_SIM) return out("other_building", "이름이 다름");
    if (activeElsewhere) return out("needs_review", "검수로 정한 대장 번호가 이 지번에 없음");
    if (scored?.doubt) return out("needs_review", "이름은 닮았으나 차수·단지·블록 표시가 다름");
    if (units == null) return out("needs_review", "우리 세대 수 빈칸");
    if (!unitsMatch(units, unitsSum)) return out("needs_review", "세대 수가 다름");
    // 동마다 날짜가 갈리면 가장 이른 날로 본다 — 옛 건물 동이 섞였을 수 있다
    const due = completionMonthIndex(completion), built = completionMonthIndex(kinds[0]);
    if (due != null && built != null && due - built > EARLY_MAX_MONTHS) return out("needs_review", `사용승인일 ${kinds[0]} 이 입주 예정 ${String(completion).trim()} 보다 ${EARLY_MAX_MONTHS}개월 넘게 이름`);
  }
  if (days.some((d) => d == null || d > todayKst)) return out("needs_review", "사용승인일이 비었거나 앞날인 동이 있음");
  return kinds.length === 1 ? out("ok") : out("dates_split", "동마다 날짜가 다름");
}

/** 판정이 「사용승인 확인됨」인가(`dates_split` 은 날짜만 미정). @param {Verdict} v */
export const isApproved = (v) => v === "ok" || v === "dates_split";

/** 여러 지번을 물었는데 아무 데서도 확인되지 않았을 때 남길 판정 — 우리 단지에 가장 가까이 간 것. */
const NEAREST = /** @type {Record<Verdict, number>} */ ({ ok: 0, dates_split: 1, needs_review: 2, other_building: 3, no_apt_rows: 4, no_rows: 5 });
/** @template {{ judgement: Judgement }} T @param {T[]} attempts @returns {T | null} */
export function pickAttempt(attempts) {
  return attempts.reduce((/** @type {T | null} */ best, a) => (best == null || NEAREST[a.judgement.verdict] < NEAREST[best.judgement.verdict] ? a : best), null);
}

// ── 지번 ────────────────────────────────────────────────────────────────

/**
 * 물을 지번 하나 — 법정동코드 10자리 + 본번·부번(4자리 0채움 · `collect-building-hub.mjs` `makeLotParams` 꼴). 숫자가 아니거나(산·블록) 본번이 없으면 null.
 * @param {LotSrc} src @param {unknown} bjdCode @param {unknown} main @param {unknown} [sub]
 * @returns {Lot | null}
 */
export function lotOf(src, bjdCode, main, sub = null) {
  const b = String(bjdCode ?? "").trim(), m = String(main ?? "").trim(), s = String(sub ?? "").trim() || "0";
  if (!/^\d{10}$/.test(b) || !/^\d{1,4}$/.test(m) || !/^\d{1,4}$/.test(s) || Number(m) === 0) return null;
  const lot = { sigunguCd: b.slice(0, 5), bjdongCd: b.slice(5), platGbCd: /** @type {const} */ ("0"), bun: m.padStart(4, "0"), ji: s.padStart(4, "0") };
  return { ...lot, key: `${lot.sigunguCd}|${lot.bjdongCd}|${lot.platGbCd}|${lot.bun}|${lot.ji}`, src };
}

/** "시군구|법정동|대지구분|번|지" → Lot(판정 파일의 `q_key`). @param {string} key @param {LotSrc} src @returns {Lot | null} */
export function lotFromKey(key, src) {
  const m = /^(\d{5})\|(\d{5})\|0\|(\d{4})\|(\d{4})$/.exec(key);
  return m ? lotOf(src, m[1] + m[2], m[3], m[4]) : null;
}

/**
 * 주소 끝의 「<동·리·가> <본번>[-<부번>]」. 도로명(…로/…길)·산 번지·블록이면 null.
 * @param {unknown} address
 * @returns {{ emd: string; main: string; sub: string } | null}
 */
export function parseLotAddress(address) {
  const m = /(?:^|\s)(\S*[가-힣]\d*(?:동|리|가))\s+(\d{1,4})(?:-(\d{1,4}))?(?:번지)?\s*$/.exec(String(address ?? "").trim());
  return m ? { emd: m[1], main: m[2], sub: m[3] ?? "0" } : null;
}

/**
 * 「시도|구|법정동」 → 법정동코드. 우리 행들의 주소와 코드에서 만든다(명단에는 코드가 없다). 한 이름에 코드가 둘이면 쓰지 않는다.
 * @param {ReadonlyArray<{ region?: string | null; gu?: string | null; address?: string | null; bjd_code?: string | null }>} apts
 * @returns {Map<string, string>}
 */
export function buildEmdCodes(apts) {
  /** @type {Map<string, Set<string>>} */ const seen = new Map();
  for (const a of apts) {
    const p = parseLotAddress(a.address);
    if (!p || !/^\d{10}$/.test(String(a.bjd_code ?? ""))) continue;
    const k = `${a.region ?? ""}|${a.gu ?? ""}|${p.emd}`;
    if (!seen.has(k)) seen.set(k, new Set());
    /** @type {Set<string>} */ (seen.get(k)).add(String(a.bjd_code));
  }
  return new Map([...seen].filter(([, v]) => v.size === 1).map(([k, v]) => [k, [...v][0]]));
}

/**
 * 명단 번지 → 물을 지번. 그 단지의 시도·구 안에서 법정동 이름으로 코드를 찾는다(못 찾으면 null).
 * @param {{ region?: string | null; gu?: string | null }} apt @param {unknown} address @param {ReadonlyMap<string, string>} emdCodes
 * @returns {Lot | null}
 */
export function govlistLot(apt, address, emdCodes) {
  const p = parseLotAddress(address);
  return p ? lotOf("govlist", emdCodes.get(`${apt.region ?? ""}|${apt.gu ?? ""}|${p.emd}`), p.main, p.sub) : null;
}

// ── 검수 판정 파일 ───────────────────────────────────────────────────────

/** 근거 출처가 있는 곳 — `site:` 는 등록 도메인까지만(`m.`·`www.` 같은 앞머리는 같은 곳). 목록 밖이거나 건축물대장 자신이면 던진다. @param {string} source @param {string} at */
function evidenceSource(source, at) {
  if (EVIDENCE_SOURCES.includes(source)) return SOURCE_PLACE[source] ?? source;
  const host = /^site:((?:[a-z0-9-]+\.)+[a-z]{2,})$/.exec(source.toLowerCase())?.[1];
  if (!host) throw new Error(`${at}: evidence 의 source 는 ${EVIDENCE_SOURCES.join("|")}|site:<도메인> 가운데 하나여야 합니다(「${source}」)`);
  const refused = SITE_REFUSED.find(([d]) => host === d || host.endsWith(`.${d}`));
  if (refused) throw new Error(`${at}: evidence 의 source 로 「${source}」를 쓸 수 없습니다 — ${refused[1]}`);
  return /[^.]+\.(?:(?:co|go|or|ne|re|pe|ac)\.kr|[a-z]+)$/.exec(host)?.[0] ?? host;
}

/**
 * 판정 파일(`docs/audits/bldrgst-match-decisions.json`)을 읽어 모양을 검사한다. 틀리면 던진다 — 조용히 빈 명단으로 넘어가지 않는다.
 * `active` 인데 근거 출처가 `ACTIVE_MIN_SOURCES` 미만인 줄은 `ignored` 로 바꿔 돌려주고 `warn` 으로 알린다 — 판정으로는 안 쓰지만, 그 단지를 자동 게이트로 저장하지도 않는다(`buildPlanRow`).
 * `rejected` 는 근거가 하나도 없으면 던진다 — 무시하면 거부한 건물의 날짜가 저장될 수 있다.
 * @param {unknown} json @param {string} todayKst "YYYY-MM-DD" — 근거를 본 날이 이보다 뒤면 던진다 @param {(msg: string) => void} [warn]
 * @returns {BldDecision[]}
 */
export function parseBldDecisions(json, todayKst, warn = () => {}) {
  const list = /** @type {{ decisions?: unknown }} */ (json)?.decisions;
  if (!Array.isArray(list)) throw new Error("bldrgst 판정 파일: decisions 배열이 없습니다");
  /** @type {Set<string>} */ const seen = new Set();
  /** @type {Set<string>} */ const active = new Set();
  const isDay = (/** @type {unknown} */ v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && parseAprDay(v.replace(/-/g, "")) != null;
  const filled = (/** @type {unknown} */ v) => typeof v === "string" && v.trim() !== "";
  return list.map((d, i) => {
    const at = `bldrgst 판정 ${i + 1}번째`;
    const id = d?.apartment_id;
    if (typeof id !== "string" || !/^(ah|ap)-\d+$/.test(id)) throw new Error(`${at}: apartment_id 가 단지 id 가 아닙니다`);
    const key = d.q_key ?? null, pk = d.mgm_bldrgst_pk ?? null;
    if (key == null && pk == null) throw new Error(`${at}(${id}): q_key 나 mgm_bldrgst_pk 가 있어야 합니다`);
    if (key != null && (typeof key !== "string" || !lotFromKey(key, "apartments"))) throw new Error(`${at}(${id}): q_key 꼴은 "시군구5|법정동5|0|번4|지4"`);
    // 대장 번호는 22자리가 있다 — 숫자로 적으면 JSON 을 읽을 때 뒷자리가 깨지므로 글자만 받는다
    if (pk != null && (typeof pk !== "string" || !/^[\d-]+$/.test(pk))) throw new Error(`${at}(${id}): mgm_bldrgst_pk 는 따옴표로 감싼 글자여야 합니다`);
    if (d.status !== "active" && d.status !== "rejected") throw new Error(`${at}(${id}): status 는 active|rejected`);
    if (!filled(d.why)) throw new Error(`${at}(${id}): why(까닭)가 비었습니다`);
    if (!isDay(d.decided_at)) throw new Error(`${at}(${id}): decided_at 은 YYYY-MM-DD`);
    if (d.names != null && (!Array.isArray(d.names) || !d.names.every((/** @type {unknown} */ n) => typeof n === "string"))) throw new Error(`${at}(${id}): names 는 글자 배열`);
    const evidence = d.evidence ?? [];
    if (!Array.isArray(evidence) || !evidence.every((e) => filled(e?.source) && filled(e?.value) && isDay(e?.seen_on))) throw new Error(`${at}(${id}): evidence 는 {source, value, seen_on: YYYY-MM-DD} 의 배열`);
    const sources = new Set(evidence.map((e) => evidenceSource(e.source, `${at}(${id})`))).size;
    const ahead = evidence.find((e) => e.seen_on > todayKst);
    if (ahead) throw new Error(`${at}(${id}): evidence 의 seen_on ${ahead.seen_on} 이 오늘(${todayKst}) 뒤입니다`);
    if (d.status === "rejected" && !evidence.length) throw new Error(`${at}(${id}): rejected 는 evidence 가 하나는 있어야 합니다`);
    const k = `${id}#${key ?? ""}#${pk ?? ""}`;
    if (seen.has(k)) throw new Error(`${at}(${id}): 같은 판정이 두 번 있습니다`);
    seen.add(k);
    /** @type {BldDecision["status"]} */ let status = d.status;
    if (status === "active" && sources < ACTIVE_MIN_SOURCES) {
      warn(`${at}(${id}): active 인데 근거 출처가 ${sources}곳(최소 ${ACTIVE_MIN_SOURCES}) — 이 줄을 무시하고, 근거를 채울 때까지 이 단지를 저장하지 않습니다`);
      status = "ignored";
    } else if (status === "active") {
      if (active.has(id)) throw new Error(`${at}(${id}): active 가 둘 이상입니다`);
      active.add(id);
    }
    return { apartment_id: id, q_key: key, mgm_bldrgst_pk: pk, status, names: d.names ?? [], why: d.why, decided_at: d.decided_at, evidence };
  });
}

/**
 * 이 단지가 이 지번의 응답을 볼 때 걸리는 판정 — 열쇠가 같거나 그 대장 번호가 응답에 있을 때.
 * 거부가 대장 번호를 가리키면 그 번호 줄만 뺀다(`rejectedPks`) — 같은 지번에 새로 올라온 우리 건물까지 거부하지 않게. 번호가 없으면 지번 전체(`rejectedLot`).
 * `activeElsewhere` = 검수로 정한 건물이 따로 있는데 이 응답에는 없다 — 자동 판정으로 확인하지 않는다.
 * @param {ReadonlyArray<BldDecision>} decisions 그 단지의 판정만
 * @param {string} key @param {TitleRow[]} rows
 * @returns {{ active: BldDecision | null; rejectedLot: boolean; rejectedPks: Set<string>; activeElsewhere: boolean }}
 */
export function decisionsFor(decisions, key, rows) {
  const hit = decisions.filter((d) => (d.q_key == null || d.q_key === key) && (d.mgm_bldrgst_pk == null || rows.some((r) => text(r.mgmBldrgstPk) === d.mgm_bldrgst_pk)));
  const active = hit.find((d) => d.status === "active") ?? null, rejected = hit.filter((d) => d.status === "rejected");
  return {
    active, rejectedLot: rejected.some((d) => d.mgm_bldrgst_pk == null), rejectedPks: new Set(rejected.flatMap((d) => d.mgm_bldrgst_pk ?? [])),
    activeElsewhere: !active && decisions.some((d) => d.status === "active"),
  };
}
