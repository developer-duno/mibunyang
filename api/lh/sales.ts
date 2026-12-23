// GET /api/lh/sales — LH 선착순(남은 집) 공고를 손님이 볼 때마다 창구에서 바로 받아 보여 준다(DB 저장 없음).
//
// 창구는 전부 공공데이터포털(apis.data.go.kr) · 열쇠 MOLIT_KEY. 하루 한도 = LH 창구마다 10,000 · 마이홈 1,000
// (2u·상가 레포와 같은 열쇠). 한 번에 약 31번 부르고 아래 s-maxage 5분이 그 횟수를 막는다 — 짧게 줄이지 말 것.
//
// ⚠️ 함정(2026-12-24 실측)
// - 목록의 기간 칸(PAN_ST_DT·PAN_ED_DT)은 YYYYMMDD, 공지의 기간 칸(SCH_ST_DT·SCH_ED_DT)은 YYYY-MM-DD 다.
//   목록은 칸 이름이나 꼴이 틀리면 오류 없이 최근 두 달치만, 공지는 목록 칸을 빼고 준다 → readList 가 둘 다 실패로 친다.
// - NOW_HSH_CNT 는 「이번 공고에 나온 세대수」다. 남은 집 수가 아니다.
// - 첨부 내려받기 주소(lhFile.do)는 robots 금지라 부르지도 걸지도 않는다.

import { withHandler } from "../_lib/handler.js";
import { mapWithConcurrency } from "../_lib/concurrency.js";
import {
  addDays, buildLhNotices, buildNews, buildOthers, flatten, isOpenSale, kstDate, myhomeByPanId, readList, readMyhome,
} from "../_lib/lhSales.js";
import type { Row } from "../_lib/lhSales.js";
import type { LhPartial, LhSalesResponse } from "../../src/types/lhSales.js";

const BASE = "https://apis.data.go.kr/";
const LIST = "B552555/lhLeaseNoticeInfo1/lhLeaseNoticeInfo1";
const DETAIL = "B552555/lhLeaseNoticeDtlInfo1/getLeaseNoticeDtlInfo1";
const SUPPLY = "B552555/lhLeaseNoticeSplInfo1/getLeaseNoticeSplInfo1";
const NEWS = "B552555/lhNoticeInfo1/getNoticeInfo1";
const MYHOME = "1613000/HWSPR02/ltRsdtRcritNtcList";

/** 05 분양주택 · 39 신혼희망타운 */
const KINDS = ["05", "39"];
const LIST_DAYS = 730;
const NEWS_DAYS = 30;
const CALL_TIMEOUT_MS = 8000;
/** 함수 한도 30초(vercel.json) 안에서 끝낸다 */
const TOTAL_BUDGET_MS = 25000;
const CONCURRENCY = 10;
const MYHOME_PAGE = 100;

type Get = (_path: string, _query: Record<string, string>) => Promise<unknown>;

/** 창구 한 곳을 부른다. 한 번 실패하면 시간이 남는 동안 한 번 더. 오류 글에는 주소(열쇠가 들어 있다)를 싣지 않는다 */
function makeGet(key: string, deadline: number): Get {
  return async (path, query) => {
    for (let attempt = 1; ; attempt++) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error("시간 초과");
      try {
        const res = await fetch(`${BASE}${path}?${new URLSearchParams({ serviceKey: key, ...query })}`, {
          signal: AbortSignal.timeout(Math.min(CALL_TIMEOUT_MS, left)),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (err) {
        if (attempt >= 2) throw new Error(err instanceof Error && /^HTTP \d+$/.test(err.message) ? err.message : "응답 없음");
      }
    }
  };
}

const compact = (iso: string): string => iso.replaceAll("-", "");

async function getNotices(get: Get, today: string): Promise<Row[]> {
  const sent = { PAN_ST_DT: compact(addDays(today, -LIST_DAYS)), PAN_ED_DT: compact(today) };
  const lists = await Promise.all(
    KINDS.map(async (kind) => {
      const query = { ...sent, UPP_AIS_TP_CD: kind };
      return readList(await get(LIST, { PG_SZ: "1000", PAGE: "1", ...query }), query);
    })
  );
  // 분양주택 두 해치가 통째로 비는 일은 없다 — 창구가 빈 답을 준 것이라 「공고 없음」으로 보이면 안 된다
  if (!lists[0].length) throw new Error("분양주택 목록이 비어서 옴");
  return lists.flat().filter((n) => isOpenSale(n, today));
}

async function getMyhome(get: Get): Promise<Row[]> {
  const items: Row[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = readMyhome(await get(MYHOME, { numOfRows: String(MYHOME_PAGE), pageNo: String(page) }));
    items.push(...r.items);
    if (items.length >= r.total) return items;
  }
  throw new Error("마이홈 목록이 잘려서 옴");
}

async function getNews(get: Get, today: string) {
  const since = addDays(today, -NEWS_DAYS);
  const sent = { SCH_ST_DT: since, SCH_ED_DT: today };
  return buildNews(readList(await get(NEWS, { PG_SZ: "1000", PAGE: "1", ...sent }), sent), since);
}

export async function collectLhSales(key: string, now: Date): Promise<LhSalesResponse> {
  const today = kstDate(now);
  const get = makeGet(key, Date.now() + TOTAL_BUDGET_MS);
  const partial = new Set<LhPartial>();
  /** 곁 자료 — 실패하면 빈 값으로 두고 무엇이 빠졌는지 적는다 */
  const side = async <T>(name: LhPartial, job: Promise<T>, empty: T): Promise<T> => {
    try {
      return await job;
    } catch (err) {
      console.error(`[lh/sales] ${name}:`, err instanceof Error ? err.message : err);
      partial.add(name);
      return empty;
    }
  };

  const [list, myhome, news] = await Promise.all([
    getNotices(get, today),
    side<Row[]>("myhome", getMyhome(get), []),
    side("news", getNews(get, today), []),
  ]);

  const calls = list.flatMap((row) => [{ row, name: "detail" as const, path: DETAIL }, { row, name: "supply" as const, path: SUPPLY }]);
  const answers = await mapWithConcurrency(calls, CONCURRENCY, ({ row, name, path }) => {
    const query = Object.fromEntries(
      ["SPL_INF_TP_CD", "CCR_CNNT_SYS_DS_CD", "PAN_ID", "UPP_AIS_TP_CD", "AIS_TP_CD"].map((k) => [k, String(row[k] ?? "")])
    );
    const read = async (): Promise<Row> => {
      const o = flatten(await get(path, query));
      // 정상 답에는 늘 결과 표시가 있다. 자료가 없는 유형(050)은 표시만 오고 목록 칸이 없다
      if ((o.resHeader as Row[] | undefined)?.[0]?.SS_CODE !== "Y") throw new Error("답이 정상이 아님");
      return o;
    };
    return side<Row>(name, read(), {});
  });

  const byPan = myhomeByPanId(myhome);
  const notices = buildLhNotices(
    list.map((row, i) => ({
      row,
      detail: answers[i * 2],
      supply: answers[i * 2 + 1],
      myhome: byPan.get(String(row.PAN_ID)) ?? [],
    }))
  );
  return { ok: true, fetchedAt: now.toISOString(), notices, others: buildOthers(myhome, today), news, partial: [...partial] };
}

async function getSales(_req: unknown, res: any) {
  const key = process.env.MOLIT_KEY;
  res.setHeader("Cache-Control", "no-store");
  if (!key) return res.status(500).json({ ok: false, error: "LH 공고 자료 열쇠가 없습니다" });
  try {
    const body = await collectLhSales(key, new Date());
    res.setHeader(
      "Cache-Control",
      // 빠진 자료가 있어도 5분을 지킨다 — 1분으로 줄이면 마이홈이 계속 실패하는 날 재시도까지 하루 1,000번을 넘는다
      body.partial.length ? "public, s-maxage=300" : "public, s-maxage=300, stale-while-revalidate=600"
    );
    return res.status(200).json(body);
  } catch (err) {
    console.error("[lh/sales]", err instanceof Error ? err.message : err);
    return res.status(502).json({ ok: false, error: "LH 공고를 불러오지 못했습니다" });
  }
}

export default withHandler({ method: "GET", cors: {}, rateLimit: "proxy", handler: getSales });
