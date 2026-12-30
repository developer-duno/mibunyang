// @ts-check
/**
 * 카카오 POI(장소) 후보 선별 + 단지명 지오코딩 + 주소검색 정밀도 판정 — **공용 게이트** (세션541)
 *
 * ## 왜 있나
 *
 * 새 단지의 좌표를 카카오에서 못 찾을 때 **키워드 검색 1위를 검증 없이 채택**하던 자리가
 * 셋이었다(`geocode-missing.mjs` 2·3·5차, `collect-applyhome-seed.mjs` 주소 폴백).
 * 이름이 안 잡히면 질의의 **지역명이 지배**해서 구청·주민센터가 1위로 올라오고, 그 좌표를
 * `reverse-geocode.mjs` 가 지번·도로명·법정동코드까지 갖춘 **그럴듯한 가짜 주소로 세탁**한다.
 * 그래서 서로 다른 프로젝트 여러 개가 같은 지번·같은 좌표를 공유하는 무리가 생겼다
 * (세션539~540: 314곳 발견 → 209곳 정정, 최대 131km).
 *
 * 규칙 문서: `.claude/rules/collectors/placeholder-coordinates-truth-sources.md`
 *
 * ## 게이트 (정정 도구 `fix-placeholder-addresses.mjs` 에서 107곳으로 검증된 규칙 그대로)
 *
 * 1. **카테고리** — `아파트|주택` 이어야 하고 `모델하우스|견본|중개|분양사무|홍보관` 은 제외
 *    (모델하우스는 실제 단지에서 수 km 떨어진 자리에 있다).
 * 2. **지역** — 결과 `address_name` 의 첫 토큰이 그 단지 시도 약칭으로 시작하고, `gu` 를 알면
 *    그다음 토큰(들)이 `gu` 와 **정확히** 같아야 한다(`matchesRegion`).
 *    시도만 거르면 브랜드명 충돌로 55~330km 밖 단지가 잡힌다(세션540 실측).
 *    통합 시도(`전남광주통합특별시`)는 첫 토큰이 두 지역 공용이라 **시군구로 가른다** —
 *    `matchesRegion` 주석 참조(세션549: 그 전까지 광주 단지가 전부 거부됐다).
 * 3. **이름 유사도** — `KAKAO_MIN_SIM`(0.7) 이상. 0.85 이상이거나 공백 제거 질의가 장소명의
 *    부분문자열이면 **강함**(접미어 "1차아파트" 때문에 sim 이 눌린 진짜 일치를 구제).
 * 4. **자동 채택**(`pickApartmentPoi`) — 강함은 채택, 약함(0.7~0.85)은 **시군구 게이트를 실제로
 *    거쳤을 때만**(gu 있음). 세종은 시도 = 시라 gu 없이도 허용. 시도를 모르면 채택하지 않는다.
 *
 * ## 주소검색 게이트 (`isPreciseGeocode` — 정정 도구에서 옮겨왔다)
 *
 * 카카오 **주소검색**은 지번 없는 질의에 `address_type: REGION`(동/구 중심점)을 준다. 그건 그
 * 단지가 아니라 자리표시라 `REGION_ADDR`/`ROAD_ADDR` 만 인정하고, 질의의 읍/면/동/리 토큰이
 * 결과 주소에 실제로 있는지까지 본다. 청약홈 seed 도 같은 규칙을 쓴다.
 * 읍면동 토큰이 아예 없는 질의는 **도로명 토큰(…로/…길)이 결과에 있을 때만** 통과한다 —
 * 지구·블록식 이름은 지번도 도로명도 아니라 타입만 맞아도 남의 자리다(세션542, 5.3km 사고).
 *
 * ⚠️ `_` 접두 = 라이브러리. graceful/exit-quota/orphan 감사가 자동 제외한다(`_molit-api.mjs` 선례).
 */
import {
  stringSimilarity,
  REGION_MAP,
  resolveRegionName,
  MERGED_SIDO_RE,
  sleep,
  fetchWithRetry,
  logError,
} from "./_shared.mjs";

const PHASE = "kakao-poi";
export const KAKAO_KEYWORD_URL = "https://dapi.kakao.com/v2/local/search/keyword.json";
/** 시도 자체가 시(市)라 `gu` 가 없는 곳 — 시도 게이트만으로 시군구 게이트를 거친 것과 같다. */
const NO_GU_SIDO = new Set(["세종"]);
// 두 시도가 한 이름을 쓰는 **통합 시도** 판정은 `_shared.mjs` 의 `MERGED_SIDO_RE` 가 정본이다.
// 세션549~556 동안 여기에 같은 패턴의 사본이 있었고, 한쪽만 고치면 조용히 어긋났다(세션556 통합).

/** 카카오 POI 후보로 인정하는 최소 이름 유사도. */
export const KAKAO_MIN_SIM = 0.7;
/** 이 이상이면 "강함"(단독으로 정정 근거). */
export const KAKAO_STRONG_SIM = 0.85;
/**
 * 부분문자열 구제에 필요한 최소 질의 길이(공백 제거).
 *
 * 브랜드만 이름은 7자 안팎(`중흥S-클래스`·`해링턴플레이스`)이라 그 아래로 내리면 한 지역에
 * 여러 단지가 걸린다 — 실측: `"힐스테이트"`(5자)는 **경기 시도 게이트 안에서만도**
 * `힐스테이트용인포레아파트`(처인구)·`힐스테이트더운정아파트`(파주)·`현대힐스테이트아파트`(수원)
 * 3건이 부분문자열로 매치된다. DB 단지명(공백 제거) 길이 분포 2,938건 = ≤4 24 · 5~6 197 ·
 * 7~8 445 · 9~10 761 · ≥11 1,511.
 */
export const KAKAO_SUB_MIN_LEN = 8;

/**
 * 회차·공급방식 수식어 — 단지 이름에서 떼어낸다(카카오에 그대로 물으면 검색이 안 된다).
 *
 * 뒤의 `(?:\s*\d+\s*차)?` 는 **그 수식어 바로 뒤에 붙은 "N차"**(= 공고 회차)까지 함께 먹는다.
 * `"평택지제역자이 무순위(사후) 1차"` 의 1차는 단지 차수가 아니라 공고 회차라, 남겨서 물으면
 * 카카오 결과가 0건이 된다(세션542 실측 — DB 2,938 중 이런 꼴 260곳). 괄호 제거가 먼저 도므로
 * `무순위(임의공급) 2차` → `무순위  2차` 가 되는데 `\s*` 가 그 이중 공백을 흡수한다.
 */
const ROUND_WORDS = /(무순위|임의공급|추가공급|사후|잔여세대|계약취소주택|불법행위재공급)(?:\s*\d+\s*차)?/g;

/**
 * 단지명을 검색용 이름으로 정리한다. 괄호와 회차 수식어만 떼고 **차수/블록 숫자는 남긴다**
 * (그게 다른 블록과 가르는 유일한 정보다) — 단 회차 글자 **바로 뒤**의 `N차` 는 단지 차수가
 * 아니라 공고 회차라 뗀다(실측: 그게 남으면 카카오 0건). 위치가 회차 글자 **앞**이면
 * (`동탄신도시 금강펜테리움 6차 센트럴파크`·`힐스테이트 2차 무순위`) 규칙상 자연히 남는다.
 * @param {unknown} name
 * @returns {string}
 */
export function cleanName(name) {
  return String(name ?? "")
    .replace(/\([^)]*\)/g, " ")
    .replace(ROUND_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 괄호 안이 회차 낱말(+N차)뿐인 묶음과 그 **바로 뒤의 N차** — `"무순위(사후) 1차"` 의 `(사후) 1차`.
 * `ROUND_WORDS` 원본을 그대로 끼워 만든다(낱말 목록을 두 벌 두지 않는다).
 */
const PAREN_ROUND_WORDS = new RegExp(String.raw`\(\s*(?:${ROUND_WORDS.source})\s*\)(?:\s*\d+\s*차)?`, "g");

/**
 * 회차 낱말만 떼고 **괄호는 남긴다** — 분양 매칭 차수·블록 게이트의 전처리(세션581).
 *
 * `cleanName` 은 괄호를 통째로 지워 `(A7BL)`·`(1BL)` 같은 블록 표기를 잃는다. 그 이름으로
 * `phaseConsistent`/`blockConflict` 를 보면 `호반써밋 첨단3지구(A7BL)` 가 블록 없는 이름이 되어
 * A6BL 공고와 충돌하지 않는 것으로 보인다. 반대로 회차 `무순위 2차` 의 `2차` 를 남기면 단지 차수로
 * 오인해 멀쩡한 쌍을 충돌로 버린다. 그래서 괄호는 두고 회차 낱말(+바로 뒤 N차)만 뗀다.
 * 괄호 안이 회차 낱말뿐인 묶음(`(사후)`·`(무순위 1차)`)은 묶음째 떼고 그 뒤 N차(공고 회차)도 뗀다.
 * `cleanName` 과 결과가 다른 게 정상이다(그쪽은 검색용·유사도용, 이쪽은 차수·블록 판정용).
 * ⚠️ 같은 단지 묶음 열쇠(`_same-complex.mjs`)도 이 함수로 회차 낱말을 뗀다 — 떼는 낱말을 바꾸면 카드 묶음이 바뀐다. 바꾼 날은 `assign-complex-keys.mjs` 미리보기의 "바뀜" 명단을 본다.
 * @param {unknown} name
 * @returns {string}
 */
export function stripRoundWords(name) {
  return String(name ?? "")
    .replace(PAREN_ROUND_WORDS, " ")
    .replace(ROUND_WORDS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 차수/블록 **숫자** 추출용.
 *
 * ⚠️ 세션543 에 `fix-placeholder-addresses.mjs` 에서 **이리로 옮겼다**(도구는 재수출). 정정 도구와
 * `collect-applyhome-seed.mjs` 의 이름 기반 중복 판정이 **같은 잣대**를 써야 하기 때문 —
 * `normName` 이 괄호를 통째로 지워서 `(AB23BL)` ↔ `(AB22BL)` 가 유사도 1.00 이 되는 자리를
 * 막는 게 이 게이트다. 단 여기서 보는 건 **숫자 차이뿐**이라 `(AB23BL)` ↔ `(AA23BL)` 처럼
 * 글자만 다른 별개 단지는 못 가른다 — 그건 아래 `blockConflict` 소관이다. 그 구멍을 다 막으려면
 * **숫자 차이(`phaseConsistent`) + 글자 차이(`blockConflict`) 둘 다** 봐야 한다(세션543 H1).
 *
 * ⚠️ `g` 플래그 — `matchAll`/`replace` 로만 쓸 것(`.test`/`.exec` 는 lastIndex 가 샌다).
 */
export const PHASE_RE = /(\d+)\s*(차|단지|BL|블록|블럭)/gi;

/**
 * 이름에서 차수·블록 숫자 집합을 뽑는다("힐스테이트 오룡 2단지" → `{"2"}`).
 * @param {unknown} name
 * @returns {Set<string>}
 */
export function extractPhases(name) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const m of String(name ?? "").matchAll(PHASE_RE)) {
    out.add(m[1].replace(/^0+(?=\d)/, ""));
  }
  return out;
}

/**
 * 두 이름의 차수 일관성.
 * - `"ok"` — 둘 다 차수가 없거나, 있는데 교집합이 있다
 * - `"one-sided"` — 한쪽에만 차수가 있다(더 높은 유사도를 요구한다)
 * - `"conflict"` — 둘 다 있는데 겹치지 않는다(**거부**: 2단지 ↔ 1BL)
 * @param {unknown} aName
 * @param {unknown} cName
 * @returns {"ok" | "one-sided" | "conflict"}
 */
export function phaseConsistent(aName, cName) {
  const a = extractPhases(aName);
  const c = extractPhases(cName);
  if (a.size === 0 && c.size === 0) return "ok";
  if (a.size === 0 || c.size === 0) return "one-sided";
  for (const v of a) if (c.has(v)) return "ok";
  return "conflict";
}

/**
 * 글자 접두 블록 토큰용 — `PHASE_RE` 가 못 보는 **글자 차이**를 본다(세션543 H1).
 * `(AB23BL)`·`A-13블록`·`C3블록` 처럼 "글자+숫자" 로 붙는 블록 표기를 한 토큰으로 묶는다.
 * 청약홈 괄호 블록 표기 ah-* 52건 중 42건이 이 글자접두 꼴이다(2026-09-09 실측).
 *
 * ⚠️ `g` 플래그 — `matchAll`/`replace` 로만 쓸 것(`.test`/`.exec` 는 lastIndex 가 샌다).
 */
export const BLOCK_RE = /([A-Za-z]{1,2})-?(\d+)\s*(?:BL|블록|블럭)/gi;

/**
 * 이름에서 글자 접두 블록 토큰 집합을 뽑는다 — `"(AB23BL)"` → `{"AB23"}`, `"A-13블록"` → `{"A13"}`,
 * `"C3블록"` → `{"C3"}`. 하이픈·대소문자·선행 0 을 정규화해 같은 블록이 다르게 보이지 않게 한다.
 * 글자 접두가 없는 `"1BL"` 은 여기 안 걸린다 — 그 자리는 `extractPhases`(숫자)가 본다.
 * @param {unknown} name
 * @returns {Set<string>}
 */
export function extractBlockTokens(name) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const m of String(name ?? "").matchAll(BLOCK_RE)) {
    out.add(m[1].toUpperCase() + String(Number(m[2])));
  }
  return out;
}

/**
 * 둘 다 블록 토큰이 있는데 교집합이 없으면 `true`(= 다른 블록 = 별개 단지).
 * 한쪽이라도 토큰이 없으면 근거가 없으므로 `false` — 막는 건 **아는 차이**뿐이다.
 * @param {unknown} aName
 * @param {unknown} bName
 * @returns {boolean}
 */
export function blockConflict(aName, bName) {
  const a = extractBlockTokens(aName);
  const b = extractBlockTokens(bName);
  if (a.size === 0 || b.size === 0) return false;
  for (const v of a) if (b.has(v)) return false;
  return true;
}

/**
 * 시도 표기를 약칭으로. `REGION_MAP` 에 없으면 앞 2글자(예: "서울시" → "서울").
 *
 * ## ⚠️ 통합 시도는 앞 2글자로 자르면 **틀린다** (세션556 정정)
 *
 * `"전남광주통합특별시".slice(0,2)` = `"전남"` 이라 **광주가 전남으로 라벨**됐다. 그 값이
 * `cityKey`/`complexKey` 로 흘러가면:
 *
 * | 입력 | 정상 | 고치기 전 |
 * |---|---|---|
 * | 광산구 (apartments) | `"광주 광산구"` | **`null`** — `METRO_REGIONS.has("전남")` 이 거짓이라 구 분기를 안 탄다 |
 * | 광산구 (complexes) | `"광주 광산구"` | **`"광산구"`** — 위와 안 맞아 매칭 실패, 게다가 "남구·중구" 는 여러 광역시에 있어 오탐 위험 |
 *
 * 즉 **광주 단지만 이름매칭(C 출처)에서 조용히 탈락**한다. 세션556 에 라펜트힐 5곳의
 * `address` 가 카카오 표기(`전남광주통합특별시 …`)로 저장되면서 이 입력이 실제로 생겼다.
 *
 * 판정은 `_shared.mjs resolveRegionName` 이 독점한다 — 시군구 이름을 양쪽 명단에 대조해
 * 광주/전남을 가른다. **`gu` 를 넘기면** 그 판정을 쓰고, 못 가르면 `null` 을 준다
 * (조용히 한쪽에 붙이지 않는다 — [[admin-district-code-reform]] §3).
 *
 * @param {unknown} r 시도 표기
 * @param {unknown} [gu] 시군구 표기. 통합 시도일 때만 쓰인다(없으면 통합 시도는 null).
 * @returns {string | null}
 */
export function shortRegion(r, gu = null) {
  const s = String(r ?? "").trim();
  if (!s) return null;
  const mapped = /** @type {Record<string, string>} */ (REGION_MAP)[s];
  if (mapped) return mapped;
  // 통합 시도 — 앞 2글자로 자르면 한쪽으로 오라벨된다. 시군구로만 가를 수 있다.
  if (MERGED_SIDO_RE.test(s)) return resolveRegionName(s, gu == null ? null : String(gu));
  return s.slice(0, 2);
}

/** 아파트로 인정하는 카테고리. */
const KAKAO_CAT_OK = /(아파트|주택)/;
/** 실물 단지가 아닌 것 — 모델하우스는 실제 단지에서 수 km 떨어진 자리에 있다. */
const KAKAO_CAT_NG = /(모델하우스|견본|중개|분양사무|홍보관)/;

/**
 * 카카오 `address_name` 이 그 단지의 시도·시군구인지. 첫 토큰이 시도 약칭으로 시작하고,
 * gu 가 있으면 그다음 토큰(들)이 gu 와 정확히 같아야 한다(부분문자열 금지 —
 * "동구" ⊂ "남동구" 오탐). gu 가 null 이면 시도만 본다.
 *
 * 카카오 실측 표기: `경남 창원시 의창구 …` / `강원특별자치도 원주시 …` /
 * `세종특별자치시 한솔동 …` → 첫 토큰이 시도(약칭 2글자로 시작), 그다음 토큰(들)이 시군구.
 *
 * ## ⚠️ 통합 시도(전남광주통합특별시) — `startsWith` 만으로는 못 가른다 (세션549)
 *
 * 2026-07-01 개편으로 카카오가 광주·전남을 **한 이름**으로 준다. 실측 `address_name`:
 *   `전남광주통합특별시 북구 월출동 813-6`     ← 광주 (북구)
 *   `전남광주통합특별시 장성군 진원면 학림리 641-16` ← 전남 (장성군)
 *   `전남광주통합특별시 서구 마륵동 164-11`     ← 광주 (서구)
 * 옛 `toks[0].startsWith(sido)` 는 이 이름에 대해:
 *   ("…북구…", "광주") → **false** — 광주 단지가 **전부** 거부됐다(POI 가 있어도 null).
 *   ("…장성군…", "전남") → true — 우연히 접두가 "전남" 이라 통과했을 뿐.
 *   ("…서구…", "전남") → **true** — 서구는 광주인데 전남으로 통과(반대 방향 오탐).
 *
 * 그래서 첫 토큰이 통합 이름이면 `resolveRegionName(toks[0], toks[1])` 로 **시군구를 보고**
 * 17지역 약칭을 정한 뒤 그것과 비교한다. 못 가르면(둘째 토큰이 양쪽 명단에 없는 지구·블록
 * 표기 등) **false** 를 준다 — 추측해서 한쪽에 붙이는 것보다 정직한 거부가 낫다
 * (`.claude/rules/collectors/admin-district-code-reform.md` §3 "모호하면 포기").
 *
 * 평범한 시도 토큰은 **옛 동작 그대로** `startsWith` 다. `resolveRegionName` 은 통합 이름이
 * 아니면 `REGION_MAP` 정확 일치라, 카카오가 주는 약칭/전체이름 변형을 다 담지 못한다.
 *
 * @param {unknown} addressName
 * @param {string | null} sido 17지역 약칭(`shortRegion` 결과 — "광주"·"전남"·"경기" …)
 * @param {string | null | undefined} gu
 * @returns {boolean}
 */
export function matchesRegion(addressName, sido, gu) {
  if (!sido) return false;
  const toks = String(addressName ?? "").trim().split(/\s+/);
  const head = toks[0];
  if (!head) return false;
  if (MERGED_SIDO_RE.test(head)) {
    // 통합 이름 — 주소 **자신의** 둘째 토큰으로 가른다(호출자의 gu 를 쓰면, gu 가 없을 때
    // 못 가르고 gu 가 틀렸을 때 그 틀린 값으로 판정하게 된다).
    if (resolveRegionName(head, toks[1]) !== sido) return false;
  } else if (!head.startsWith(sido)) {
    return false;
  }
  // 공백만 든 gu 는 "모른다"와 같다 — trim 전에 판정하면 `" "` 가 토큰 하나로 쪼개져
  // 무엇과도 안 맞아 전부 거부된다(멀쩡한 후보를 통째로 버리는 false negative).
  const g = String(gu ?? "").trim();
  if (!g) return true;
  const gt = g.split(/\s+/);
  return toks.slice(1, 1 + gt.length).join(" ") === gt.join(" ");
}

/**
 * 카카오 키워드 결과에서 쓸 만한 후보 하나를 고른다.
 *
 * 강함(`strong`) = `sim ≥ 0.85` **또는** 공백 제거 질의가 공백 제거 장소명의 부분문자열
 * (접미어 "1차아파트" 때문에 sim 이 떨어지는 진짜 일치를 구제한다).
 *
 * ## 왜 2패스인가 (세션542)
 *
 * 부분문자열 승격이 유사도 하한 **뒤**에 있으면, 앞뒤로 마을·블록 접두어가 붙어 sim 이
 * 하한 밑으로 눌린 **진짜 일치**가 하한에서 통째로 버려진다. 실측: 질의
 * `"파주 운정신도시 디에트르 센트럴"` ↔ 카카오 1위
 * `"산내마을5단지파주운정신도시디에트르센트럴아파트(A36BL)"` 는 sim **0.622** 인데 질의가
 * 장소명의 부분문자열이다(진짜 위치 = 목동동 916). 옛 순서에서는 `null` 이 나와 세션541
 * dry-run 이 5.3km 떨어진 자리표시를 대신 골랐다.
 *
 * 그래서 승격을 하한 **앞**으로 옮기되, 짧은 브랜드만 질의의 오탐을 막는 조건 셋을 건다 —
 * ①부분문자열 ②`qn.length ≥ KAKAO_SUB_MIN_LEN` ③**게이트를 통과한 docs 중 부분문자열
 * 매치가 정확히 1건**. ③ 때문에 2패스다: 유일성은 후보 하나만 봐서는 판정할 수 없다.
 * (실측: `"힐스테이트"` 5자는 경기 시도 게이트 안에서만도 3단지가 부분문자열로 걸린다.)
 *
 * ⚠️ 이 구제는 **하한 이상 후보의 판정·순위를 한 비트도 바꾸지 않는다.** `sim ≥ 0.7` 인
 * 후보는 예전처럼 그대로 들어오고, 강함 우선 → 그 안에서 sim 최고라는 best 규칙도 같다.
 *
 * ⚠️ 좌표(`x`/`y`)가 유한수가 아닌 문서는 **여기서** 후보에서 뺀다. 정정 도구도 이 선별기를
 * 직접 쓰는데, 그쪽은 `Number(doc.y)` 를 그대로 UPDATE 에 실어서 NaN → JSON null 로
 * **멀쩡한 좌표를 지운다.** 검사를 호출자마다 두면 한 곳만 빠져도 그 사고가 난다.
 * @param {unknown} query 정리된 단지명
 * @param {any[] | null | undefined} docs 카카오 `documents`
 * @param {string | null} sidoPrefix 단지 시도 약칭(예: "경기") — 결과 주소가 이 시도여야 인정
 * @param {string | null | undefined} [gu] 단지 시군구 — 주면 시군구까지 일치를 요구한다
 * @returns {{ doc: any, sim: number, strong: boolean } | null}
 */
export function pickKakaoCandidate(query, docs, sidoPrefix, gu = null) {
  const q = String(query ?? "");
  const qn = q.replace(/\s+/g, "");
  if (!qn) return null;
  // 1패스 — 게이트(카테고리·이름·지역·좌표)를 통과한 것만 모은다. 유일성(subCount)은
  // 전체를 봐야 판정되므로 여기서 채택을 결정하지 않는다.
  /** @type {{ d: any, sim: number, sub: boolean }[]} */
  const passed = [];
  for (const d of docs ?? []) {
    const cat = String(d?.category_name ?? "");
    const name = String(d?.place_name ?? "");
    if (!KAKAO_CAT_OK.test(cat) || KAKAO_CAT_NG.test(cat)) continue;
    if (KAKAO_CAT_NG.test(name)) continue;
    const addr = String(d?.address_name ?? d?.road_address_name ?? "");
    if (sidoPrefix && !matchesRegion(addr, sidoPrefix, gu)) continue;
    if (!Number.isFinite(parseFloat(d?.x)) || !Number.isFinite(parseFloat(d?.y))) continue;
    passed.push({ d, sim: stringSimilarity(q, name), sub: name.replace(/\s+/g, "").includes(qn) });
  }
  const subCount = passed.filter((p) => p.sub).length;
  // 2패스 — 하한 미만이라도 "유일한 부분문자열 매치 + 충분히 긴 질의"면 구제한다.
  /** @type {{ doc: any, sim: number, strong: boolean } | null} */
  let best = null;
  for (const { d, sim, sub } of passed) {
    const rescued = sub && sim < KAKAO_MIN_SIM && qn.length >= KAKAO_SUB_MIN_LEN && subCount === 1;
    if (sim < KAKAO_MIN_SIM && !rescued) continue;
    const strong = sim >= KAKAO_STRONG_SIM || sub;
    // 강함을 먼저, 그 안에서 유사도 최고. (접미어로 sim 이 눌린 진짜 일치가 밀리지 않게)
    if (!best || (strong && !best.strong) || (strong === best.strong && sim > best.sim)) {
      best = { doc: d, sim, strong };
    }
  }
  return best;
}

/**
 * 자동 지오코딩용 채택 규칙. 강함은 채택, 약함(0.7~0.85)은 시군구 게이트를 실제로
 * 거쳤을 때만(gu 있음) — 세종은 시도 = 시 라 gu 없이도 허용. 시도를 모르면 채택 안 함.
 *
 * ⚠️ 시도를 모를 때 채택하지 않는 이유: `pickKakaoCandidate` 는 `sidoPrefix` 가 없으면
 * 지역 게이트를 **아예 건너뛴다**. 그 상태의 1위를 받으면 전국 어디든 들어온다.
 * @param {unknown} name 단지명(정리 전 원본 — 안에서 `cleanName` 한 번)
 * @param {any[] | null | undefined} docs 카카오 `documents`
 * @param {{ sido: string | null, gu?: string | null }} ctx
 * @returns {{ lat: number, lng: number, placeName: string, sim: number, strong: boolean } | null}
 */
export function pickApartmentPoi(name, docs, ctx) {
  return pickCleanPoi(cleanName(name), docs, ctx);
}

/**
 * `pickApartmentPoi` 의 본체 — **이미 `cleanName` 을 거친 이름**을 받는다. `geocodeApartmentByName`
 * 이 질의를 만들 때 한 번 정리한 이름을 그대로 넘겨 같은 정리를 두 번 하지 않는다.
 * @param {string} q
 * @param {any[] | null | undefined} docs
 * @param {{ sido: string | null, gu?: string | null }} ctx
 * @returns {{ lat: number, lng: number, placeName: string, sim: number, strong: boolean } | null}
 */
function pickCleanPoi(q, docs, { sido, gu = null }) {
  if (!sido) return null;
  const pick = pickKakaoCandidate(q, docs, sido, gu);
  if (!pick) return null;
  if (!(pick.strong || !!gu || NO_GU_SIDO.has(sido))) return null;
  // 좌표 유한수 검사는 `pickKakaoCandidate` 안에 있다(한 곳만 — 그 주석 참조).
  const lat = parseFloat(pick.doc?.y);
  const lng = parseFloat(pick.doc?.x);
  return { lat, lng, placeName: String(pick.doc?.place_name ?? ""), sim: pick.sim, strong: pick.strong };
}

/** 카카오 주소검색에서 "그 지번"이라고 인정하는 타입. `REGION`(동 중심점)은 폴백이라 거부. */
const PRECISE_TYPES = new Set(["REGION_ADDR", "ROAD_ADDR"]);
/** 읍/면/동/리/가 토큰. */
const DONG_RE = /([가-힣]+?\d*(?:읍|면|동|리|가))(?=\s|$)/g;
/**
 * 도로명 토큰(…로/…길). 뒤에 공백·숫자·끝이 와야 한다 — `"오리로1165"` 처럼 붙여 쓴 표기도 잡고,
 * `"구로구"` 처럼 로 뒤에 글자가 이어지는 지명은 안 잡는다.
 */
const ROAD_RE = /([가-힣A-Za-z0-9]+?(?:로|길))(?=\s|\d|$)/g;

/**
 * `"학익2동"` → `"학익동"` (끝 접미어 앞 숫자만 뗀다).
 * @param {unknown} tok
 * @returns {string}
 */
export function normalizeDongToken(tok) {
  return String(tok ?? "").replace(/\d+(?=(?:읍|면|동|리|가)$)/, "");
}

/**
 * 카카오 주소검색 결과가 "그 지번"인지. 타입 + 건전성(질의의 읍면동리가 토큰이 결과 주소에 있나).
 *
 * ⚠️ **읍면동 토큰이 없는 질의는 도로명 토큰이 결과에 있을 때만 통과**한다(세션542). 옛 코드는
 * 그런 질의를 타입 검사만으로 통과시켰는데, 지구·블록식 주소는 지번도 도로명도 아니라서
 * 카카오가 무엇을 주든 그 단지가 아니다 — 실측 사고: `"경기도 파주시 파주운정1"` 이
 * `REGION_ADDR "경기 파주시 신촌동 1"` 로 통과해 5.3km 떨어진 자리가 박혔다.
 * 청약홈 로스터 1,675건 중 읍면동리 토큰이 없는 정규화 주소는 501건 = 도로명 꼴 371건(살려야
 * 한다) + 블록식 130건(`김포 풍무역세권 B4블록` 류 — 거부가 정직하다).
 * @param {any} doc 카카오 `documents[0]`
 * @param {unknown} query 지오코딩에 쓴 주소 문자열
 * @returns {boolean}
 */
export function isPreciseGeocode(doc, query) {
  if (!doc) return false;
  if (!PRECISE_TYPES.has(String(doc.address_type ?? ""))) return false;
  const addr = `${String(doc.address_name ?? "")} ${String(doc.road_address?.address_name ?? "")}`;
  const toks = [...String(query ?? "").matchAll(DONG_RE)].map((m) => m[1]);
  if (toks.length === 0) {
    // 동 토큰이 없으면 도로명으로만 건전성을 잴 수 있다.
    const roads = [...String(query ?? "").matchAll(ROAD_RE)].map((m) => m[1]);
    if (roads.length === 0) return false; // 블록식·지구식 — 지번도 도로명도 아니다.
    return roads.some((t) => addr.includes(t));
  }
  // 원형·정규형 둘 다 허용 — "칠성동2가"처럼 숫자가 의미를 갖는 표기를 정규형이 망가뜨린다.
  return toks.some((t) => addr.includes(t) || addr.includes(normalizeDongToken(t)));
}

/**
 * 카카오 키워드 검색 — `_shared.fetchWithRetry`(429 Retry-After·500/503 지수 백오프) 경유로,
 * 다른 카카오 수집기(infra-kakao·childcare·police 등)와 같은 재시도 정책을 쓴다.
 *
 * 재시도까지 소진하거나 응답에 `documents` 배열이 없으면 **로그를 남기고 `null`(실패)** 을 준다.
 * `[]` 는 카카오가 정상으로 답한 0건뿐이다(`transport-tago.mjs` 꼴 — null = 실패 / [] = 성공 0건).
 * 세션548: 옛 코드는 실패도 `[]` 로 줘서 카카오 장애·429 소진이 "게이트 통과 후보 없음 = 미확정"
 * 으로 보였고, 전량 장애여도 geocode-missing 이 failed 0·exit 0 으로 끝났다
 * (`unordered-pagination-loses-rows.md` §3 조용한 폴백 금지). 부르는 쪽에서 `?? []` 로 접지 않는다 —
 * 마지막으로 접던 collect-applyhome-seed 도 그집얼마 세션570 에 실패를 가르게 바꿨다.
 *
 * `size` 기본 15 인 이유: 1위만 받으면 구청 같은 대표 장소가 그대로 채택된다(이 모듈이 막으려는
 * 바로 그 사고). 여러 개를 받아 게이트로 거른다. 카카오 `size` 허용 범위는 1~15 라 그 밖의
 * 값은 클램프한다 — 범위를 넘기면 카카오가 400 을 주고, 그게 `[]` 로 뭉개지면 게이트가 다 거른
 * 0건과 구분되지 않는다.
 *
 * ⚠️ **`signal` 을 넘기지 않는다.** `AbortSignal.timeout(...)` 한 인스턴스를 넘기면 그 신호가
 * `fetchWithRetry` 의 재시도 3회에 **공유**돼, 429 `Retry-After` 로 기다린 뒤의 2·3차가 이미
 * abort 된 신호로 즉시 죽는다(재시도가 사실상 1회가 된다). 신호를 안 넘기면 `fetchWithRetry`
 * 가 **시도마다** 자기 기본 타임아웃을 새로 만든다 — 다른 카카오 수집기와 같은 방식이다.
 * @param {string} query
 * @param {string | undefined} kakaoKey
 * @param {{ size?: number, retries?: number, onFail?: (err: unknown) => void }} [opts] `retries` 는 `fetchWithRetry` 에 그대로(기본 3)
 *   `onFail` = null 을 돌려주기 전에 그 실패 오류를 넘겨받는다(선택 · 그집얼마 세션556 — geocode-missing 이 열쇠·권한
 *   오류(`HTTP 401`·`HTTP 403`)를 연결 실패와 가르려고). 반환값·로그는 그대로다.
 * @returns {Promise<any[] | null>} null = 받기 실패 · [] = 정상 0건
 */
export async function fetchKakaoKeywordDocs(query, kakaoKey, { size = 15, retries = 3, onFail } = {}) {
  const n = Math.min(15, Math.max(1, Number(size) || 15));
  const url = `${KAKAO_KEYWORD_URL}?query=${encodeURIComponent(query)}&size=${n}`;
  try {
    const res = await fetchWithRetry(url, { headers: { Authorization: `KakaoAK ${kakaoKey}` } }, retries);
    const data = await res.json();
    if (!Array.isArray(data?.documents)) throw new Error("응답에 documents 배열이 없음");
    return data.documents;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // 질의는 JSON.stringify — 단지명에 섞인 개행·제어문자가 로그 줄을 쪼개지 못하게.
    logError(PHASE, `키워드 검색 실패 (q=${JSON.stringify(query)}): ${msg}`);
    onFail?.(err);
    return null;
  }
}

/**
 * 단지명으로 좌표 찾기 — 세 통로 공용. 질의 순서(카카오 호출 **한 번마다** `sleepMs` 만큼 쉰다):
 *   1) `${sido} ${gu} ${clean}` (있는 것만 join)  → tier `"region-name"`
 *   2) `clean`                                     → tier `"name"`
 *   3) 블록 번호 뗀 이름(clean 과 다를 때만)        → tier `"short-name"`
 * 첫 채택에서 멈춘다. 유사도 비교 대상은 **질의 전체가 아니라 단지명**이다(1차 질의에 붙인
 * 지역명까지 비교하면 지역명이 유사도를 끌어올려 게이트가 헐거워진다).
 *
 * ⚠️ `sido` 를 모르면 **호출 전에** 접는다. `pickCleanPoi` 가 어차피 전부 거부하므로 카카오를
 * 2~3회 두드려 놓고 버리는 셈이 되는데, `geocode-missing` 의 region null 행은 매일 다시 온다.
 *
 * ⚠️ `fetchDocs` 가 `null`(받기 실패)을 주면 **던진다**(세션548). null 반환은 "게이트 통과 후보
 * 없음"이라는 뜻이라, 받기 실패를 거기에 섞으면 카카오 장애가 정상 미확정으로 보인다. 남은 질의는
 * 부르지 않는다(같은 장애면 헛호출이다).
 * @param {{ name: string, sido: string | null, gu?: string | null }} ctx
 * @param {{ fetchDocs: (q: string) => Promise<any[] | null>, sleepMs?: number }} deps
 * @returns {Promise<{ lat: number, lng: number, placeName: string, tier: string } | null>}
 * @throws {Error} 카카오 받기 실패
 */
export async function geocodeApartmentByName({ name, sido, gu = null }, { fetchDocs, sleepMs = 100 }) {
  const clean = cleanName(name);
  if (!sido || !clean) return null;
  // 옛 geocode-missing 5차와 같은 식 — 블록 표기("42블록"·"A4")를 떼어낸 이름.
  const short = clean.replace(/\d+블[록럭]?/g, "").replace(/[A-Z]\d+/g, "").trim();
  /** @type {{ q: string, matchName: string, tier: string }[]} */
  const attempts = [
    { q: [sido, gu, clean].filter(Boolean).join(" "), matchName: clean, tier: "region-name" },
    { q: clean, matchName: clean, tier: "name" },
  ];
  if (short && short !== clean) attempts.push({ q: short, matchName: short, tier: "short-name" });

  for (const a of attempts) {
    const docs = await fetchDocs(a.q);
    if (sleepMs > 0) await sleep(sleepMs); // 카카오 호출마다 — 옛 수집기가 쓰던 페이스
    if (docs == null) throw new Error(`카카오 키워드 받기 실패 — 못 찾음이 아님 (q=${JSON.stringify(a.q)})`);
    const picked = pickCleanPoi(a.matchName, docs, { sido, gu }); // matchName 은 이미 정리된 이름
    if (picked) return { lat: picked.lat, lng: picked.lng, placeName: picked.placeName, tier: a.tier };
  }
  return null;
}
