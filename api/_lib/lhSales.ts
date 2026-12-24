// LH 선착순 공고 — 창구 답을 고르고 합치는 순수 함수들(네트워크 없음, 「오늘」은 밖에서 넣는다).
// 부르는 쪽 = api/lh/sales.ts. 창구 4+1개의 꼴·함정은 그 파일 머리 주석.

import type { LhComplex, LhNews, LhNewsKind, LhNotice, LhRange } from "../../src/types/lhSales.js";

/** 공공데이터 답의 한 줄 — 값은 대부분 글자다 */
export type Row = Record<string, unknown>;

const str = (v: unknown): string => (v == null ? "" : String(v).trim());
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);

/** 지금 시각 → 한국 날짜 "YYYY-MM-DD" */
export const kstDate = (now: Date): string => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

/** "YYYY-MM-DD" 에서 n일 뒤(음수 = 앞) */
export const addDays = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** "2026.12.15"·"20261215" → "2026-12-15". 날짜가 아니면 null("9999.12.31" 은 기한 없음이라 null) */
export function toIsoDate(v: unknown): string | null {
  const m = /^(\d{4})[.-]?(\d{2})[.-]?(\d{2})$/.exec(str(v));
  return m && m[1] !== "9999" ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// ── 답 꺼내기 ──

/** 창구 답은 `[{dsSch:[…]},{dsList:[…],resHeader:[…]}]` 처럼 칸이 흩어진 배열이다 → 한 객체로 */
export function flatten(json: unknown): Row {
  return Array.isArray(json) ? Object.assign({}, ...json) : {};
}

/** 창구가 「정상」이라고 표시한 답인가. 0건도 정상이면 `Y` 다(2026-12-24 목록·공지 창구에서 확인) */
export const isOkAnswer = (o: Row): boolean => str(rows(o.resHeader)[0]?.SS_CODE) === "Y";

/**
 * 목록 답에서 줄을 꺼낸다. 아래 어느 하나라도 어긋나면 던진다(빈 목록과 섞지 않는다).
 * - 창구가 되돌려 준 기간이 보낸 기간과 다름 → 기간을 못 알아듣고 최근 자료만 준 것
 * - 결과 표시가 `Y` 가 아님 → 빈 목록이 같이 와도 0건이 아니라 실패다
 * - `dsList` 칸 자체가 없음 → 목록 창구의 진짜 0건은 `Y` + `dsList: []` 로 온다
 * - 총 개수보다 적게 받음 → 잘린 목록
 */
export function readList(json: unknown, sent: Record<string, string>): Row[] {
  const o = flatten(json);
  const echo = rows(o.dsSch)[0] ?? {};
  for (const [k, v] of Object.entries(sent)) {
    if (str(echo[k]) !== v) throw new Error("창구가 다른 조건으로 답함");
  }
  if (!isOkAnswer(o)) throw new Error("답이 정상이 아님");
  if (!Array.isArray(o.dsList)) throw new Error("창구 답에 목록이 없음");
  const list = rows(o.dsList);
  if (list.length && Number(list[0].ALL_CNT) > list.length) throw new Error("목록이 잘려서 옴");
  return list;
}

/** 마이홈 답 한 쪽 → 줄과 총 개수. 정상 답이 아니면 던진다 */
export function readMyhome(json: unknown): { items: Row[]; total: number } {
  const res = (json as { response?: { header?: Row; body?: Row } } | null)?.response;
  if (str(res?.header?.resultCode) !== "00" || !res?.body) throw new Error("마이홈 답이 정상이 아님");
  const total = Number(res.body.totalCount);
  if (!Number.isFinite(total)) throw new Error("마이홈 총 개수가 없음");
  const item = res.body.item;
  return { items: Array.isArray(item) ? (item as Row[]) : item ? [item as Row] : [], total };
}

// ── 고르기 ──

const REMAINDER_RE = /선착순|잔여|일반매각|동\s*[·ㆍ.]?\s*호\s*지정|추가\s*입주자/;
const LEASE_RE = /행복주택|국민임대|영구임대|공공임대|통합공공임대|매입임대|전세임대|장기전세|임대주택/;
/**
 * 제목 머리의 정정 표시 — 「[정정공고]」·「【정정】」·「(정정공고)」·「[정정공고(2차)]」·「[긴급정정공고]」·「[정정공고 : 긴 사유]」.
 * 뒤에 이름이 남을 때만 뗀다(제목 전체가 괄호 안이면 이름이 비어 버린다)
 */
const CORRECTION_RE =
  /^(\s*(?:[[【]\s*(?:(?:\d+차|재|긴급)\s*){0,2}정정[^[\]【】]*[\]】]|\(\s*(?:(?:\d+차|재|긴급)\s*){0,2}정정(?:[^()]|\([^()]*\))*\))\s*)+(?=\S)/;
/** 제목 머리의 취소 표시. 「[계약취소주택]」·「취소세대」·「취소후재공급」·「취소·해약세대」는 취소된 공고가 아니라 다시 파는 집이다 */
const CANCEL_RE = /^[[(【]?\s*(?:[가-힣]{0,6}\s*공고\s*)?취소(?!\s*(?:주택|세대|분|물량|후|[·ㆍ.]))/;

/** 앞의 정정 표시를 떼고 빈칸을 고른 이름 */
export const cleanTitle = (v: unknown): string => str(v).replace(CORRECTION_RE, "").replace(/\s+/g, " ").trim();

/** 유형이 임대면 임대. 이름만으로는 「임대주택 분양전환 후 일반매각」처럼 파는 집이 섞여, 판다는 말이 없을 때만 임대로 본다 */
const isLease = (type: unknown, title: string): boolean =>
  LEASE_RE.test(str(type)) || (LEASE_RE.test(title) && !/매각|분양/.test(title));

/** 취소된 공고인가 — 상태나 제목 머리에 적힌다 */
const isCancelled = (status: unknown, title: unknown): boolean =>
  /취소/.test(str(status)) || CANCEL_RE.test(cleanTitle(title));

/** 지금 살 수 있는 남은 집 공고인가(LH 목록 줄). 마감일이 없으면(「기한 없음」 포함) 빼지 않는다 */
export function isOpenSale(n: Row, today: string): boolean {
  const close = toIsoDate(n.CLSG_DT);
  return (
    REMAINDER_RE.test(str(n.PAN_NM)) &&
    str(n.PAN_SS) !== "접수마감" &&
    !isCancelled(n.PAN_SS, n.PAN_NM) &&
    (close == null || close >= today) &&
    !isLease(n.AIS_TP_CD_NM, str(n.PAN_NM))
  );
}

/** 「정정공고중」 = 새 정정 공고에 밀려난 **옛** 공고다(2026-12-24 견본 3줄 모두 새 공고가 따로 있었다) */
const isPushedOut = (n: Row): boolean => str(n.PAN_SS) === "정정공고중";

/**
 * 목록에서 보일 줄을 고른다. 밀려난 옛 공고는 새 정정 공고가 이미 닫혔으면 같이 뺀다 —
 * 새 공고만 걸러지면 짝을 잃은 옛 공고가 「정정 중」으로 되살아난다.
 */
export function pickOpenSales(list: Row[], today: string): Row[] {
  const key = (n: Row) => `${cleanTitle(n.PAN_NM).replace(/\s/g, "")}|${str(n.CNP_CD_NM)}`;
  const stamp = (n: Row) => ({ noticeDate: toIsoDate(n.PAN_NT_ST_DT) ?? "", id: str(n.PAN_ID) });
  const closedByNewer = (n: Row) =>
    list.some((m) => !isPushedOut(m) && key(m) === key(n) && !isOpenSale(m, today) && newestFirst(stamp(m), stamp(n)) < 0);
  return list.filter((n) => isOpenSale(n, today) && !(isPushedOut(n) && closedByNewer(n)));
}

// ── 지역 ──

const SIDO: Record<string, string> = {
  서울특별시: "서울", 부산광역시: "부산", 대구광역시: "대구", 인천광역시: "인천", 광주광역시: "광주",
  대전광역시: "대전", 울산광역시: "울산", 세종특별자치시: "세종", 경기도: "경기",
  강원도: "강원", 강원특별자치도: "강원", 충청북도: "충북", 충청남도: "충남",
  전라북도: "전북", 전북특별자치도: "전북", 전라남도: "전남", 경상북도: "경북", 경상남도: "경남",
  제주도: "제주", 제주특별자치도: "제주",
};
const GWANGJU_GU = new Set(["동구", "서구", "남구", "북구", "광산구"]);

/** 주소나 시도 이름 → 17지역 약칭. 통합된 「전남광주…」는 시군구로 가르고, 못 가르면 null */
export function regionOf(address: unknown): string | null {
  const [sido = "", gu = ""] = str(address).split(/\s+/);
  if (SIDO[sido]) return SIDO[sido];
  if (!sido.startsWith("전남광주")) return null;
  if (GWANGJU_GU.has(gu)) return "광주";
  return /^[가-힣]+[시군]$/.test(gu) ? "전남" : null;
}

// ── 단지 ──

/** 이름 견주기용 — 괄호 안 말·빈칸·기호를 뗀다 */
const nameKey = (v: unknown): string => str(v).replace(/\([^)]*\)/g, "").replace(/[^0-9A-Za-z가-힣]/g, "");
/** 주소 견주기용 — 괄호부터 뒤를 떼고 빈칸을 고른다 */
const addrKey = (v: unknown): string => str(v).replace(/\(.*$/, "").replace(/\s+/g, " ").trim();
/** 「문화그린빌A」·「문화그린빌B」처럼 끝 글자만 다른 동 이름의 앞부분 */
const wingBase = (name: string | null): string | null => /^(.*[가-힣])\s?[A-Z]$/.exec(name ?? "")?.[1] ?? null;

/** 같은 이름 → 한쪽이 다른 쪽을 품은 이름(여럿이면 가장 긴 것) 순서로 짝을 찾는다 */
function findByName<T>(list: T[], nameOf: (_x: T) => unknown, target: unknown): T | undefined {
  const t = nameKey(target);
  if (!t) return undefined;
  const exact = list.find((x) => nameKey(nameOf(x)) === t);
  if (exact) return exact;
  return list
    .filter((x) => {
      const k = nameKey(nameOf(x));
      return k.length >= 3 && t.length >= 3 && (k.includes(t) || t.includes(k));
    })
    .sort((a, b) => nameKey(nameOf(b)).length - nameKey(nameOf(a)).length)[0];
}

const range = (nums: number[]): LhRange | null => {
  const ok = nums.filter((n) => Number.isFinite(n) && n > 0);
  return ok.length ? { min: Math.min(...ok), max: Math.max(...ok) } : null;
};
const mergeRange = (rs: (LhRange | null)[]): LhRange | null => range(rs.flatMap((r) => (r ? [r.min, r.max] : [])));
const parseArea = (v: unknown): LhRange | null => range(str(v).split("~").map(Number));
const sum = (nums: number[]): number | null => nums.reduce((a, b) => a + b, 0) || null;

/** 이름 칸이 빈 단지는 주소 괄호에서 찾는다 — "(문화동,문화그린빌A)" 의 동·번호가 아닌 첫 말 */
function nameFromAddress(address: string): string | null {
  const inner = /\(([^)]*)\)/.exec(address)?.[1] ?? "";
  return inner.split(",").map((s) => s.trim()).find((s) => s && !/^[가-힣0-9]+(동|가|리)[0-9]*$/.test(s)) ?? null;
}

/** 마이홈 줄 → 금액(만원). 세 칸 합이 0 이면 모르는 것 */
const myhomePrice = (m: Row): number => Math.round((Number(m.enty) + Number(m.prtpay) + Number(m.surlus)) / 10000);

function fromMyhome(m: Row): LhComplex {
  return {
    name: str(m.hsmpNm) || null,
    address: addrKey(m.fullAdres) || null,
    region: regionOf(m.fullAdres),
    area: null,
    units: Number(m.sumSuplyCo) || null,
    moveIn: null,
    price: range([myhomePrice(m)]),
  };
}

type Draft = LhComplex & { types: Row[] };

/** 끝 글자(A·B·C)만 다른 동들을 한 곳으로. 세대수가 동마다 똑같이 적혀 있으면 한 번만 센다 */
function foldWings(list: Draft[]): Draft[] {
  const out: Draft[] = [];
  for (const c of list) {
    const base = wingBase(c.name);
    const mates = base ? list.filter((x) => wingBase(x.name) === base) : [];
    if (mates.length < 2) out.push(c);
    else if (mates[0] === c) {
      const sig = (d: Draft) => d.types.map((t) => `${str(t.DDO_AR)}:${str(t.NOW_HSH_CNT)}`).join("|");
      const same = mates.every((m) => sig(m) === sig(c));
      out.push({
        ...c,
        name: base,
        address: c.address && `${c.address} 외`,
        area: mergeRange(mates.map((m) => m.area)),
        types: same ? c.types : mates.flatMap((m) => m.types),
      });
    }
  }
  return out;
}

/** 상세(단지 목록) + 공급(면적별 세대수) + 마이홈(금액·최신 세대수)을 단지마다 합친다. corrected = 정정 공고 */
export function buildComplexes(detail: Row, supply: Row, myhome: Row[], corrected = false): LhComplex[] {
  const sites = rows(detail.dsSbd);
  if (!sites.length) return myhome.map(fromMyhome);

  const supplyRows = rows(supply.dsList01);
  const supplyNames = [...new Set(supplyRows.map((r) => str(r.SBD_LGO_NM)))];
  const drafts: Draft[] = sites.map((s) => {
    // 번지가 상세 주소 칸으로 넘어간 줄이 있다("강당2길" + "35-61 (중화산동1가)")
    const tail = /^\d[\d-]*/.exec(str(s.LGDN_DTL_ADR))?.[0];
    const address = str(s.LGDN_ADR) + (tail && !/\d\s*(\(|$)/.test(str(s.LGDN_ADR)) ? ` ${tail}` : "");
    const name = str(s.LCC_NT_NM) || nameFromAddress(address);
    // 단지도 공급 이름도 하나뿐이면 이름이 달라도 같은 곳이다(「대구노원한신더휴」 ↔ 「대구노원1」)
    const supplyName =
      sites.length === 1 && supplyNames.length === 1 ? supplyNames[0] : findByName(supplyNames, (n) => n, name);
    const types = supplyName == null ? [] : supplyRows.filter((r) => str(r.SBD_LGO_NM) === supplyName);
    return {
      name,
      address: addrKey(address) || null,
      region: regionOf(address),
      area: parseArea(s.DDO_AR) ?? mergeRange(types.map((t) => parseArea(t.DDO_AR))),
      units: null,
      moveIn: /^\d{4}\.\d{2}$/.test(str(s.MVIN_XPC_YM)) ? str(s.MVIN_XPC_YM).replace(".", "-") : null,
      price: null,
      types,
    };
  });

  return foldWings(drafts).map(({ types, ...c }) => {
    const m =
      myhome.find((x) => c.address != null && addrKey(x.fullAdres) === c.address) ??
      findByName(myhome, (x) => x.hsmpNm, c.name) ??
      (sites.length === 1 && myhome.length === 1 ? myhome[0] : undefined);
    return {
      ...c,
      // 마이홈 먼저. 정정 공고는 마이홈 세대수만 새로 고쳐지고 공급 창구는 앞 공고 숫자 그대로라, 마이홈이 0이면 모르는 것
      units: Number(m?.sumSuplyCo) || (corrected ? null : sum(types.map((t) => Number(t.NOW_HSH_CNT) || 0))),
      price: m ? range([myhomePrice(m)]) : null,
    };
  });
}

// ── 공고 ──

const findPhone = (...texts: unknown[]): string | null => {
  for (const t of texts) {
    const m = /(?<!\d)(0\d{1,2}[-)]\s?\d{3,4}-\d{4}|1\d{3}-\d{4})(?!\d)/.exec(str(t));
    if (m) return m[1].replace(/\)\s?/, "-");
  }
  return null;
};

const GUIDE_MAX = 120;
/** 안내 글을 한 줄로 줄인다 — 머리 기호와 줄바꿈을 떼고 120자에서 끊는다 */
export function shortGuide(v: unknown): string | null {
  const s = str(v).replace(/[■◆※▶●]/g, " ").replace(/(^|\n)\s*-\s*/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > GUIDE_MAX ? `${s.slice(0, GUIDE_MAX).trimEnd()}…` : s;
}

const webUrl = (v: unknown): string | null => (/^https?:\/\/[^\s]+$/.test(str(v)) ? str(v) : null);
const minDate = (ds: (string | null)[]) => ds.filter((d): d is string => !!d).sort()[0] ?? null;
const maxDate = (ds: (string | null)[]) => ds.filter((d): d is string => !!d).sort().at(-1) ?? null;

/** 단지에서 공고 전체 값(지역·세대수·금액)을 셈한다 */
function totals(complexes: LhComplex[], fallbackRegion: string | null) {
  const regions = [...new Set(complexes.map((c) => c.region).filter((r): r is string => !!r))];
  return {
    regions: regions.length ? regions : fallbackRegion ? [fallbackRegion] : [],
    units: complexes.length && complexes.every((c) => c.units != null) ? sum(complexes.map((c) => c.units ?? 0)) : null,
    price: mergeRange(complexes.map((c) => c.price)),
  };
}

/** LH 목록 한 줄과 그 줄의 상세·공급·마이홈 */
export interface LhBundle {
  row: Row;
  detail: Row;
  supply: Row;
  myhome: Row[];
}

export function buildNotice({ row, detail, supply, myhome }: LhBundle): LhNotice {
  const etc = rows(detail.dsEtcInfo);
  const places = [...rows(detail.dsCtrtPlc), ...rows(detail.dsSbdCtrtPlc)];
  const schedule = rows(detail.dsSplScdl);
  const title = str(row.PAN_NM);
  const reason = etc.map((e) => str(e.CRC_RSN)).find(Boolean);
  const corrected = CORRECTION_RE.test(title) || !!reason || myhome.some((m) => str(m.sttusNm) === "정정공고");
  const complexes = buildComplexes(detail, supply, myhome, corrected);
  const notes = etc.map((e) => e.PAN_DTL_CTS);
  const guides = [...places.map((p) => p.SIL_OFC_GUD_FCTS), ...etc.map((e) => e.ETC_CTS), ...notes];
  return {
    id: str(row.PAN_ID),
    agency: "LH",
    title: cleanTitle(title),
    corrected,
    correcting: isPushedOut(row),
    correctionReason: shortGuide(reason?.replace(/^\W*정정사유\s*:?\s*/, "")),
    noticeDate: toIsoDate(row.PAN_NT_ST_DT) ?? "",
    closeDate: toIsoDate(row.CLSG_DT),
    contractStart: minDate((schedule.length ? schedule.map((s) => s.SBSC_ACP_ST_DT) : myhome.map((m) => m.beginDe)).map(toIsoDate)),
    contractEnd: maxDate((schedule.length ? schedule.map((s) => s.CTRT_ED_DT) : myhome.map((m) => m.endDe)).map(toIsoDate)),
    phone: findPhone(...places.map((p) => p.SIL_OFC_TLNO), ...notes, ...myhome.map((m) => m.refrnc)),
    guide: shortGuide(guides.find((g) => str(g))),
    url: webUrl(row.DTL_URL),
    complexes,
    ...totals(complexes, regionOf(row.CNP_CD_NM)),
  };
}

/** 최근 공고 먼저. 같은 날이면 번호가 큰(나중에 올린) 것 먼저 */
const newestFirst = (a: Pick<LhNotice, "noticeDate" | "id">, b: Pick<LhNotice, "noticeDate" | "id">): number =>
  b.noticeDate.localeCompare(a.noticeDate) || b.id.localeCompare(a.id, "en", { numeric: true });

/**
 * 정정 공고 합치기 — 기관·이름·지역이 같으면 한 개. 가장 최근 것을 쓰고, 거기 없는 상세·금액만 앞 공고 것으로 채운다.
 * 세대수는 채우지 않는다 — 앞 공고의 숫자를 「이번 공고」 세대수라고 적게 된다.
 * 밀려난 옛 공고(correcting)는 날짜와 상관없이 새 공고 뒤에 선다.
 */
export function mergeCorrections(list: LhNotice[], groupOf: (_n: LhNotice) => string = () => ""): LhNotice[] {
  const groups = new Map<string, LhNotice[]>();
  for (const n of [...list].sort((a, b) => Number(a.correcting) - Number(b.correcting) || newestFirst(a, b))) {
    const key = [n.agency, n.title.replace(/\s/g, ""), groupOf(n)].join("|");
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  return [...groups.values()].map(([latest, ...olds]) => olds.reduce(fillFrom, latest)).sort(newestFirst);
}

function fillFrom(cur: LhNotice, old: LhNotice): LhNotice {
  const complexes = cur.complexes.length
    ? cur.complexes.map((c) => {
        const o =
          old.complexes.find((x) => c.address != null && x.address === c.address) ??
          findByName(old.complexes, (x) => x.name, c.name);
        return o ? { ...c, area: c.area ?? o.area, moveIn: c.moveIn ?? o.moveIn, price: c.price ?? o.price } : c;
      })
    : old.complexes.map((c) => ({ ...c, units: null }));
  return {
    ...cur,
    contractStart: cur.contractStart ?? old.contractStart,
    contractEnd: cur.contractEnd ?? old.contractEnd,
    phone: cur.phone ?? old.phone,
    guide: cur.guide ?? old.guide,
    complexes,
    ...totals(complexes, cur.regions[0] ?? null),
  };
}

/** 살아 있는 LH 공고 묶음들 → 화면에 보일 공고 */
export function buildLhNotices(bundles: LhBundle[]): LhNotice[] {
  const sido = new Map(bundles.map((b) => [str(b.row.PAN_ID), str(b.row.CNP_CD_NM)]));
  return mergeCorrections(bundles.map(buildNotice), (n) => sido.get(n.id) ?? "");
}

const isLh = (agency: string): boolean => /^LH|한국토지주택공사/.test(agency);

/** 마이홈에서 LH 가 아닌 기관의 남은 집 공고 */
export function buildOthers(items: Row[], today: string): LhNotice[] {
  const byNotice = new Map<string, Row[]>();
  for (const m of items) {
    const title = str(m.pblancNm);
    const close = toIsoDate(m.endDe);
    if (isLh(str(m.suplyInsttNm)) || !REMAINDER_RE.test(title) || isLease(m.suplyTyNm, title)) continue;
    if (isCancelled(m.sttusNm, title) || (close != null && close < today)) continue;
    byNotice.set(str(m.pblancId), [...(byNotice.get(str(m.pblancId)) ?? []), m]);
  }
  return mergeCorrections(
    [...byNotice].map(([id, ms]): LhNotice => {
      const title = str(ms[0].pblancNm);
      const complexes = ms.map(fromMyhome);
      return {
        id: `myhome-${id}`,
        agency: str(ms[0].suplyInsttNm),
        title: cleanTitle(title),
        corrected: CORRECTION_RE.test(title) || str(ms[0].sttusNm) === "정정공고",
        correcting: false,
        correctionReason: null,
        noticeDate: toIsoDate(ms[0].rcritPblancDe) ?? "",
        closeDate: maxDate(ms.map((m) => toIsoDate(m.endDe))),
        contractStart: minDate(ms.map((m) => toIsoDate(m.beginDe))),
        contractEnd: maxDate(ms.map((m) => toIsoDate(m.endDe))),
        phone: findPhone(...ms.map((m) => m.refrnc)),
        guide: null,
        url: webUrl(ms[0].url) ?? webUrl(ms[0].pcUrl),
        complexes,
        ...totals(complexes, null),
      };
    })
  );
}

/** 마이홈 줄을 LH 공고 번호별로 */
export function myhomeByPanId(items: Row[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const m of items) {
    const id = /[?&]panId=(\w+)/.exec(str(m.url))?.[1];
    if (id) out.set(id, [...(out.get(id) ?? []), m]);
  }
  return out;
}

// ── 판매 소식(공지) ──

const NEWS_TYPE_RE = /^(분양주택|공공분양)/;
const NEWS_TOPIC_RE = /선착순|잔여|일반매각|동\s*[·ㆍ.]?\s*호\s*지정|계약\s*가능\s*세대/;
/** 뽑기·서류·청약 접수 절차 글과 집이 아닌 것(상가·땅) */
const NEWS_SKIP_RE = /개찰|서류|추첨|순번|당첨|접수\s*결과|청약\s*접수|계약\s*체결\s*안내|상가|용지/;

/** 공지 제목 → 소식 종류. 남은 집 판매와 상관없으면 null */
export function classifyNews(title: string): LhNewsKind | null {
  if (!NEWS_TOPIC_RE.test(title) || NEWS_SKIP_RE.test(title)) return null;
  if (/종료|중단|마감/.test(title)) return "end";
  if (/개시|시작|재개/.test(title)) return "start";
  if (/목록|현황|안내|게시/.test(title)) return "list";
  return null;
}

/** 공지 줄들 → 최근 판매 소식(최신순). 날짜만 바꿔 되풀이해 올리는 목록 글은 가장 최근 것 하나만 */
export function buildNews(list: Row[], since: string): LhNews[] {
  const seen = new Set<string>();
  return list
    .flatMap((r): LhNews[] => {
      const title = str(r.BBS_TL).replace(/\s+/g, " ");
      const date = toIsoDate(r.BBS_WOU_DTTM);
      const kind = classifyNews(title);
      if (!kind || !date || date < since || !NEWS_TYPE_RE.test(str(r.AIS_TP_CD_NM))) return [];
      return [{ id: str(r.BBS_SN), title, date, kind, url: webUrl(r.LINK_URL)?.replace(/^http:/, "https:") ?? null }];
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id, "en", { numeric: true }))
    .filter((n) => {
      const key = `${n.kind}|${n.title.replace(/\([^)]*\)/g, "").replace(/\s/g, "")}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
