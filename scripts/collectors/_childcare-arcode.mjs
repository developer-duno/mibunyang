// @ts-check
/**
 * 어린이집 창구(cpmsapi021·030) 전용 시군구 번호 + 응답 주소로 구를 확인·가르는 순수 함수.
 *
 * 창구가 쓰는 번호는 법정동 코드와 몇 곳이 다르다 — 틀린 번호로 물으면 에러가 아니라 0건이거나(여주·당진),
 * 더 나쁘게는 **옆 구의 자료**가 온다(41463 = 표준은 기흥구, 창구는 수지구).
 * 공용 `GU_LAWD_MAP` 은 실거래 등 다른 창구가 쓰므로 고치지 않고 여기서만 바꾼다. 제주(49xxx)는 `childcare-info-jeju.mjs` 가 주인.
 */
import { GU_LAWD_MAP, RETIRED_GU } from "./_shared.mjs";

/**
 * 창구에 물을 때만 쓰는 번호 — 전부 2026-12-26 창구 실측(021 / 030 건수). 재지 않은 번호는 넣지 않는다.
 * @type {Record<string, string>}
 */
export const CHILDCARE_ARCODES = {
  "경기|여주시": "41730", // 53 / 54 (41670 = 0) — 옛 여주군
  "충남|당진시": "44830", // 94 / 99 (44270 = 0) — 옛 당진군
  "경기|용인시 기흥구": "41462", // 203 / 205, 주소 전부 기흥구 (41465 = 0)
  "경기|용인시 수지구": "41463", // 170 / 171, 주소 전부 수지구
  "충남|천안시 서북구": "44132", // 272 / 275, 주소 전부 서북구 (44133 = 0)
  "경북|포항시 남구": "47110", // 시 전체 214 / 223 (47111·47113 = 0) — 주소로 두 구를 가른다
  "경북|포항시 북구": "47110",
  "대구|군위군": "27720", // 4 / 4 (47720 = 0) — 2023-07 대구 편입
};

/** @param {object} o @param {string} k */
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * 창구 전용 번호. 없으면 null(= 표준 코드를 그대로 쓴다).
 * @param {string} region
 * @param {string} gu
 * @returns {string | null}
 */
export function childcareArcode(region, gu) {
  const key = `${region}|${gu}`;
  return own(CHILDCARE_ARCODES, key) ? CHILDCARE_ARCODES[key] : null;
}

/**
 * "수원시 장안구" → 수원시 전체 번호(41110). 구 번호 응답에는 없고 시 번호에만 있는 시설이 있다
 * (2026-12-22 회차 021: 수원시 97곳이 네 구 응답과 겹침 0). 구가 없거나 시 번호가 표에 없으면 null.
 * @param {string} region
 * @param {string | null} gu
 * @returns {string | null}
 */
export function childcareCityArcode(region, gu) {
  if (!gu || !gu.includes(" ")) return null;
  const city = gu.split(" ")[0];
  const map = /** @type {Record<string, Record<string, string>>} */ (GU_LAWD_MAP);
  return own(map, region) && own(map[region], city) ? map[region][city] : null;
}

/**
 * 0건이 정상인 시군구인가 — 이 밖의 0건은 번호가 틀렸다는 신호라 로그에 경고로 남긴다.
 * @param {string} region
 * @param {string} gu
 * @returns {boolean}
 */
export function isExpectedZero(region, gu) {
  if (region === "제주") return true; // 전용 수집기(cpmsapi017)가 채운다
  if (own(RETIRED_GU, region) && RETIRED_GU[region].has(gu)) return true; // 없어진 구
  // 증평·계룡 = 창구에 자료 없음(그집얼마 2026-12-07 실측) · 고양시 = 구 번호로만 준다
  return ["충북|증평군", "충남|계룡시", "경기|고양시"].includes(`${region}|${gu}`);
}

/**
 * 주소에서 시·구(군)를 꺼낸다. "경상남도 창원시마산회원구 내서읍" 처럼 붙여 쓴 것도 읽는다. 없으면 null.
 * @param {string | null | undefined} craddr
 * @returns {{ city: string | null, district: string | null }}
 */
export function parseAddressGu(craddr) {
  const rest = String(craddr ?? "").trim().replace(/^\S+\s*/, ""); // 시도 이름을 뗀다
  const m = /^(?:(\S+?시)(?=\s|$|\S+구(?:\s|$)))?\s*(?:(\S+?[구군])(?=\s|$))?/.exec(rest);
  return { city: m?.[1] ?? null, district: m?.[2] ?? null };
}

/**
 * 응답 시설의 주소가 물은 시군구의 것인가. 주소가 비었거나 구 이름이 없으면 "unknown"(틀렸다고 못 한다).
 * @param {string} gu
 * @param {string | null | undefined} craddr
 * @returns {"match" | "other" | "unknown"}
 */
export function addressFit(gu, craddr) {
  const { city, district } = parseAddressGu(craddr);
  if (!city && !district) return "unknown";
  if (gu.includes(" ")) {
    const [askCity, askDistrict] = gu.split(" ");
    if (city && city !== askCity) return "other";
    if (!district) return "unknown";
    return district === askDistrict ? "match" : "other";
  }
  if (gu.endsWith("구")) return district === gu ? "match" : "other";
  // 시·군: "경기 여주군" 같은 승격 전 주소도 같은 곳이다
  const stem = (/** @type {string} */ s) => s.replace(/[시군]$/, "");
  return stem(city ?? district ?? "") === stem(gu) ? "match" : "other";
}

/**
 * @template {{ stcode: string, craddr: string }} T
 * @typedef {{ region: string, gu: string, arcode: string, items: T[] | null }} FetchedSgg  items null = 호출 실패
 */

/**
 * 시군구별 응답을 주소로 확인해 각 구에 담을 시설을 정한다.
 * - 제 번호 응답: 주소가 다른 구면 버리고 센다(mismatched). 구 이름이 없으면 제 번호가 준 것이니 둔다.
 * - 여러 구가 한 번호를 쓰면(포항): 주소가 맞는 것만 담는다. 구 이름이 없는 시설은 아무 구에도 안 담는다(unplaced).
 * - 시 번호 응답(수원시 등): 주소가 맞는 것만 구에 더한다. 제 번호 몫이 0건인 구에는 더하지 않는다 —
 *   시 몫만으로는 일부라서 옛 목록을 줄여 덮는다(0건으로 두면 호출자가 옛 것을 두고 경고한다).
 * - 시 번호가 실패·0건이거나 주소에서 구를 못 읽으면 cityProblem — 구 목록이 모자라므로 저장하면 안 된다.
 * 한 시설번호는 구 하나에만 들어간다. 시 전체 행("수원시")은 구가 아니라 응답 그대로 둔다.
 * @template {{ stcode: string, craddr: string }} T
 * @param {FetchedSgg<T>[]} fetched
 * @returns {Array<{ region: string, gu: string, arcode: string, items: T[], mismatched: number, unplaced: number, fromCity: number, cityProblem: string | null }>}
 */
export function assignByAddress(fetched) {
  /** @type {Map<string, number>} */
  const users = new Map();
  for (const f of fetched) users.set(f.arcode, (users.get(f.arcode) ?? 0) + 1);
  const byKey = new Map(fetched.map((f) => [`${f.region}|${f.gu}`, f]));
  /** @type {Set<string>} */
  const taken = new Set();

  const rows = [];
  for (const f of fetched) {
    if (!f.items) continue;
    const isDistrict = f.gu.includes(" ");
    const shared = (users.get(f.arcode) ?? 0) > 1;
    const row = { region: f.region, gu: f.gu, arcode: f.arcode, items: /** @type {T[]} */ ([]), mismatched: 0, unplaced: 0, fromCity: 0, cityProblem: /** @type {string | null} */ (null) };
    for (const it of f.items) {
      const fit = addressFit(f.gu, it.craddr);
      if (fit === "other") {
        if (!shared) row.mismatched++;
        continue;
      }
      if (fit === "unknown" && shared) {
        row.unplaced++;
        continue;
      }
      if (isDistrict) {
        if (taken.has(it.stcode)) continue;
        taken.add(it.stcode);
      }
      row.items.push(it);
    }
    rows.push(row);
  }
  // 제 번호로 받은 것이 먼저다 — 시 번호 몫은 모든 구를 담은 뒤에 더한다.
  for (const row of rows) {
    const city = row.gu.includes(" ") ? byKey.get(`${row.region}|${row.gu.split(" ")[0]}`) : undefined;
    if (!city || row.items.length === 0) continue;
    if (!city.items) row.cityProblem = "호출 실패";
    else if (city.items.length === 0) row.cityProblem = isExpectedZero(city.region, city.gu) ? null : "0건";
    else if (!city.items.some((it) => parseAddressGu(it.craddr).district)) row.cityProblem = "주소에 구 이름 없음";
    if (row.cityProblem || !city.items) continue;
    for (const it of city.items) {
      if (taken.has(it.stcode) || addressFit(row.gu, it.craddr) !== "match") continue;
      taken.add(it.stcode);
      row.items.push(it);
      row.fromCity++;
    }
  }
  return rows;
}
