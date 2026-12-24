// @vitest-environment node
// 견본 = 2026-12-24 실제 답을 쓰는 칸만 남겨 줄인 것(살아 있던 14줄 + 그 마이홈 줄 + 다른 기관 줄)
import { describe, it, expect } from "vitest";
import sample from "./lhSales.fixture.json";
import {
  buildComplexes, buildLhNotices, buildNews, buildOthers, classifyNews, isOpenSale, kstDate, mergeCorrections,
  cleanTitle, myhomeByPanId, pickOpenSales, readList, readMyhome, regionOf, shortGuide, toIsoDate,
} from "./lhSales";
import type { LhBundle, Row } from "./lhSales";
import type { LhNotice } from "../../src/types/lhSales";

const TODAY = "2026-12-24";
const MYHOME = sample.myhome as Row[];
const bundles = (myhome = MYHOME): LhBundle[] => {
  const by = myhomeByPanId(myhome);
  return sample.list.map((x) => ({
    row: x.row, detail: x.detail as Row, supply: x.supply as Row, myhome: by.get(x.row.PAN_ID) ?? [],
  }));
};
const find = (list: LhNotice[], word: string) => {
  const n = list.find((x) => x.title.includes(word));
  if (!n) throw new Error(`견본에 ${word} 없음`);
  return n;
};
const row = (over: Row = {}): Row => ({
  PAN_NM: "예시권 잔여세대 선착순 일반매각 공고", PAN_SS: "공고중", CLSG_DT: "2027.01.31", AIS_TP_CD_NM: "분양주택", ...over,
});
const notice = (over: Partial<LhNotice>): LhNotice => ({
  id: "1", agency: "LH", title: "공고", corrected: false, correcting: false, correctionReason: null, noticeDate: "2026-12-01", closeDate: "2027-01-31",
  contractStart: null, contractEnd: null, phone: null, guide: null, url: null, regions: [], complexes: [], units: null, price: null, ...over,
});

describe("날짜", () => {
  it("한국 자정을 넘기면 날짜가 바뀐다", () => {
    expect(kstDate(new Date("2026-12-23T14:59:59Z"))).toBe("2026-12-23");
    expect(kstDate(new Date("2026-12-23T15:00:00Z"))).toBe("2026-12-24");
  });
  it("창구 날짜 두 꼴을 읽고, 「기한 없음」 표시와 이상한 값은 null", () => {
    expect(toIsoDate("2026.12.15")).toBe("2026-12-15");
    expect(toIsoDate("20261215")).toBe("2026-12-15");
    expect(toIsoDate("9999.12.31")).toBeNull();
    expect(toIsoDate("")).toBeNull();
  });
});

describe("readList — 실패와 0건을 섞지 않는다", () => {
  const sent = { PAN_ST_DT: "20241224", PAN_ED_DT: "20261224" };
  const Y = { resHeader: [{ SS_CODE: "Y" }] };
  const answer = (sch: Row, body: Row) => [{ dsSch: [sch] }, { ...Y, ...body }];
  it("진짜 0건은 빈 배열(실제 신혼희망 0건 답 = Y + 빈 목록)", () => {
    expect(readList(answer(sent, { dsList: [] }), sent)).toEqual([]);
  });
  it("결과 표시가 Y 가 아니면 빈 목록이 와도 던진다", () => {
    expect(() => readList(answer(sent, { dsList: [], resHeader: [{ SS_CODE: "N" }] }), sent)).toThrow("정상");
    expect(() => readList([{ dsSch: [sent] }, { dsList: [] }], sent)).toThrow("정상");
  });
  it("창구가 다른 기간으로 답하면 던진다", () => {
    expect(() => readList(answer({ ...sent, PAN_ST_DT: "20261024" }, { dsList: [row()] }), sent)).toThrow();
    expect(() => readList(answer({}, { dsList: [row()] }), sent)).toThrow();
  });
  it("목록 칸이 아예 없으면 던진다(공지 창구가 날짜 꼴을 못 읽을 때의 답)", () => {
    expect(() => readList(answer(sent, { resHeader: [{ SS_CODE: "Y" }] }), sent)).toThrow();
    expect(() => readList({ error: "x" }, sent)).toThrow();
  });
  it("총 개수보다 적게 오면 던진다", () => {
    expect(() => readList(answer(sent, { dsList: [row({ ALL_CNT: "2" })] }), sent)).toThrow();
  });
});

describe("readMyhome", () => {
  it("정상 답이 아니면 던진다", () => {
    expect(() => readMyhome({ response: { header: { resultCode: "22" }, body: {} } })).toThrow();
    expect(() => readMyhome(null)).toThrow();
  });
  it("한 줄이면 객체로 와도 배열로 읽는다", () => {
    const r = readMyhome({ response: { header: { resultCode: "00" }, body: { totalCount: "1", item: { hsmpNm: "가" } } } });
    expect(r).toEqual({ items: [{ hsmpNm: "가" }], total: 1 });
  });
});

describe("isOpenSale — 고르는 기준", () => {
  it.each(["선착순 공고", "잔여세대 공고", "일반매각 공고", "동·호지정 공고", "추가 입주자모집공고"])("%s 는 고른다", (PAN_NM) => {
    expect(isOpenSale(row({ PAN_NM }), TODAY)).toBe(true);
  });
  it("처음 모집하는 공고는 뺀다", () => {
    expect(isOpenSale(row({ PAN_NM: "수원당수 B-3블록 공공분양주택 입주자모집공고" }), TODAY)).toBe(false);
  });
  it("「접수마감」은 뺀다", () => {
    expect(isOpenSale(row({ PAN_SS: "접수마감" }), TODAY)).toBe(false);
  });
  it("마감일 당일까지 보이고 다음 날 빠진다", () => {
    expect(isOpenSale(row({ CLSG_DT: "2026.12.24" }), TODAY)).toBe(true);
    expect(isOpenSale(row({ CLSG_DT: "2026.12.23" }), TODAY)).toBe(false);
  });
  it("마감일이 없거나 「기한 없음」이면 보인다", () => {
    for (const CLSG_DT of ["", undefined, "9999.12.31"]) expect(isOpenSale(row({ CLSG_DT }), TODAY)).toBe(true);
    expect(isOpenSale(row({ CLSG_DT: "", PAN_SS: "접수마감" }), TODAY)).toBe(false);
  });
  it.each<[Row, boolean]>([
    [{ PAN_NM: "[취소공고]예시권 잔여세대 선착순 공고" }, false],
    [{ PAN_NM: "[정정공고] (공고취소) 예시권 잔여세대 선착순 공고" }, false],
    [{ PAN_NM: "[입주자모집공고 취소] 예시권 잔여세대" }, false],
    [{ PAN_SS: "공고취소" }, false],
    [{ PAN_NM: "[계약취소주택] 예시권 선착순 공고" }, true],
    [{ PAN_NM: "취소세대 잔여분 선착순 공고" }, true],
    [{ PAN_NM: "【취소공고】예시권 잔여세대 선착순 공고" }, false],
    [{ PAN_NM: "[취소후재공급] 예시권 선착순 공고" }, true],
    [{ PAN_NM: "[취소 후 재공급] 예시권 선착순 공고" }, true],
    [{ PAN_NM: "취소·해약세대 선착순 공고" }, true],
    [{ PAN_NM: "[취소ㆍ해약세대] 예시권 선착순 공고" }, true],
    [{ PAN_NM: "[취소후재공급] 예시권 선착순 공고", PAN_SS: "공고취소" }, false],
  ])("취소된 공고만 뺀다 %o → %s", (over, open) => {
    expect(isOpenSale(row(over), TODAY)).toBe(open);
  });
  it("임대는 빼되, 임대였던 집을 파는 공고는 남긴다", () => {
    expect(isOpenSale(row({ AIS_TP_CD_NM: "행복주택(신혼희망)" }), TODAY)).toBe(false);
    expect(isOpenSale(row({ PAN_NM: "국민임대주택 잔여세대 예비입주자 모집" }), TODAY)).toBe(false);
    expect(isOpenSale(row({ PAN_NM: "창원시 매입임대 잔여주택 일반매각 공고" }), TODAY)).toBe(true);
  });
});

describe("견본 14줄 → 공고", () => {
  const out = buildLhNotices(bundles());
  it("정정 공고를 합쳐 11개, 최근 공고부터", () => {
    expect(sample.list.every((x) => isOpenSale(x.row, TODAY))).toBe(true);
    expect(sample.list).toHaveLength(14);
    expect(out).toHaveLength(11);
    expect(out.map((n) => n.noticeDate)).toEqual(out.map((n) => n.noticeDate).sort().reverse());
    expect(out.filter((n) => n.price)).toHaveLength(10);
  });
  it("정정은 가장 최근 것을 쓴다(대전대동2 687 → 659세대)", () => {
    expect(find(out, "대전대동2")).toMatchObject({
      id: "0000061234", corrected: true, noticeDate: "2026-12-15", closeDate: "2027-11-30", units: 659,
      price: { min: 28750, max: 28750 }, phone: "042-477-7555", regions: ["대전"], contractStart: "2026-12-21",
    });
    expect(find(out, "대전대동2").title.startsWith("[정정공고]")).toBe(false);
  });
  it("단지마다 면적·세대수·입주·금액을 제 줄에서 찾는다(포항 세 곳)", () => {
    const n = find(out, "포항권");
    expect(n.units).toBe(37);
    expect(n.price).toEqual({ min: 12550, max: 17500 });
    expect(n.complexes.find((c) => c.name === "포항금호어울림")).toEqual({
      name: "포항금호어울림", address: "경상북도 포항시 북구 우창동로 157", region: "경북",
      area: { min: 84.814, max: 84.951 }, units: 14, moveIn: "2020-04", price: { min: 17500, max: 17500 },
    });
  });
  it("금액이 없으면 null(경산)", () => {
    expect(find(out, "경산진량")).toMatchObject({ price: null, units: 15 });
  });
  it("이름이 전혀 달라도 단지가 하나뿐이면 짝짓는다(대구노원한신더휴 ↔ 대구노원1)", () => {
    const only = buildLhNotices(bundles([]));
    expect(find(only, "대구노원").units).toBe(19);
  });
  it("동 이름만 다른 세 줄은 한 곳 — 공고 이름의 「7개단지」와 맞고 57세대를 세 번 세지 않는다", () => {
    const b = bundles().find((x) => x.row.PAN_ID === "2015122300019178") as LhBundle;
    for (const complexes of [find(out, "7개단지").complexes, buildComplexes(b.detail, b.supply, [])]) {
      expect(complexes).toHaveLength(7);
      expect(complexes.find((c) => c.name === "문화그린빌")?.units).toBe(57);
    }
  });
  it("정정으로 줄어든 세대수는 마이홈 값을 쓴다(덕진리버빌 공급 33 · 마이홈 31)", () => {
    expect(find(out, "7개단지").complexes.find((c) => c.name === "덕진리버빌")?.units).toBe(31);
  });
  it("정정 공고인데 마이홈이 0세대면 세대수는 모르는 것 — 앞 공고 숫자(공급 합 109)로 메우지 않는다. 금액은 남는다", () => {
    const n = find(out, "전북권 임대주택");
    expect(n.complexes).toHaveLength(6);
    expect(n.complexes.map((c) => c.units)).toEqual(Array(6).fill(null));
    expect(n).toMatchObject({ corrected: true, units: null, price: { min: 5080, max: 7950 } });
  });
  it("정정이 아닌 공고는 마이홈이 0세대면 공급 합을 쓴다", () => {
    const zero = MYHOME.map((m) => ({ ...m, sumSuplyCo: 0 }));
    expect(find(buildLhNotices(bundles(zero)), "포항권").units).toBe(37);
  });
  it("모르는 단지가 하나라도 섞이면 공고 합계는 null — 일부만 더하지 않는다", () => {
    const one = MYHOME.map((m) => (m.hsmpNm === "금암행복빌" ? { ...m, sumSuplyCo: 0 } : m));
    const n = find(buildLhNotices(bundles(one)), "7개단지");
    expect(n.complexes.filter((c) => c.units == null)).toHaveLength(1);
    expect(n.units).toBeNull();
  });
  it("이름이 같아도 시도가 다르면 다른 공고다", () => {
    const [b] = bundles();
    const other = { ...b, row: { ...b.row, PAN_ID: "9", CNP_CD_NM: "충청남도" } };
    expect(buildLhNotices([b, other]).map((n) => n.id).sort()).toEqual(["0000061234", "9"]);
  });
  it("상세 주소 칸으로 넘어간 번지를 붙인다", () => {
    expect(find(out, "전북권 임대주택").complexes.find((c) => c.name === "더푸른채")?.address).toBe(
      "전북특별자치도 전주시 완산구 강당2길 35-61"
    );
  });
});

describe("mergeCorrections", () => {
  const complex = { name: "가단지", address: "대전광역시 동구 1", region: "대전", area: null, units: null, moveIn: null, price: null };
  it("없는 상세·금액만 앞 공고에서 채우고, 세대수는 옮기지 않는다", () => {
    const [n, ...rest] = mergeCorrections([
      notice({ id: "1", phone: "042-000-0000", complexes: [{ ...complex, units: 687, price: { min: 100, max: 100 } }] }),
      notice({ id: "2", noticeDate: "2026-12-15", corrected: true, complexes: [complex] }),
    ]);
    expect(rest).toEqual([]);
    expect(n).toMatchObject({ id: "2", phone: "042-000-0000", price: { min: 100, max: 100 }, units: null });
  });
  it("새 공고의 상세가 통째로 없으면 앞 공고 단지를 쓰되 세대수는 비운다", () => {
    const [n] = mergeCorrections([
      notice({ id: "1", complexes: [{ ...complex, units: 687 }] }),
      notice({ id: "2", noticeDate: "2026-12-15", regions: ["대전"] }),
    ]);
    expect(n.complexes).toEqual([complex]);
    expect(n.units).toBeNull();
  });
  it("새 공고에 있는 값은 앞 공고가 덮지 않는다", () => {
    const [n] = mergeCorrections([
      notice({ id: "1", complexes: [{ ...complex, price: { min: 100, max: 100 } }] }),
      notice({ id: "2", noticeDate: "2026-12-15", complexes: [{ ...complex, price: { min: 90, max: 90 } }] }),
    ]);
    expect(n.price).toEqual({ min: 90, max: 90 });
  });
  it("이름이나 기관이 다르면 합치지 않는다", () => {
    expect(mergeCorrections([notice({ title: "가" }), notice({ title: "나" }), notice({ title: "가", agency: "도시공사" })])).toHaveLength(3);
  });
  it("같은 날 올라온 정정은 번호가 큰 것이 나중", () => {
    expect(mergeCorrections([notice({ id: "myhome-1443" }), notice({ id: "myhome-1525" })])[0].id).toBe("myhome-1525");
  });
});

describe("「정정공고중」 = 밀려난 옛 공고", () => {
  const bundle = (over: Row): LhBundle => ({ row: row({ CNP_CD_NM: "대전광역시", ...over }), detail: {}, supply: {}, myhome: [] });
  const old = { PAN_ID: "1", PAN_SS: "정정공고중", PAN_NT_ST_DT: "2026.12.10" };

  it.each(["[정정공고]", "[정정]", "(정정공고)", "[정정공고(2차)]", "(정정공고(2차)) ", "[2차 정정공고]", "[정정공고][정정공고]", "【정정공고】", "[긴급정정공고]", "[긴급 정정공고] ",
    "[정정공고 : 공급세대수 변경 및 계약체결 일정 연기에 따른 내용 정정]", "(정정공고 : 공급세대수 변경(12세대) 및 계약체결 일정 연기에 따른 정정)"])(
    "「%s」 꼴도 옛 공고와 한 묶음 — 새 공고만 보인다",
    (mark) => {
      expect(cleanTitle(`${mark}가 공고`)).toBe("가 공고");
      const title = `${mark}예시권 잔여세대 선착순 일반매각 공고`;
      const out = buildLhNotices([bundle(old), bundle({ PAN_ID: "2", PAN_NM: title, PAN_NT_ST_DT: "2026.12.10" })]);
      expect(out.map((n) => [n.id, n.corrected, n.correcting])).toEqual([["2", true, false]]);
    }
  );
  it("제목 전체가 괄호 안이면 이름을 비우지 않는다", () => {
    expect(cleanTitle("[정정공고 : 가 잔여세대 선착순 공고]")).toBe("[정정공고 : 가 잔여세대 선착순 공고]");
  });
  it("날짜가 옛 공고 쪽이 늦게 적혀도 새 공고를 쓴다", () => {
    const out = buildLhNotices([bundle({ ...old, PAN_NT_ST_DT: "2026.12.20" }), bundle({ PAN_ID: "2", PAN_NM: `[정정]${row().PAN_NM}`, PAN_NT_ST_DT: "2026.12.15" })]);
    expect(out.map((n) => n.id)).toEqual(["2"]);
  });
  it("짝을 못 찾으면 보이되 「정정 중」이고, 고친 공고로 치지 않는다", () => {
    expect(buildLhNotices([bundle(old)])).toMatchObject([{ id: "1", corrected: false, correcting: true }]);
  });
  it("새 정정 공고가 이미 닫혔으면 옛 공고도 뺀다. 더 오래된 같은 이름 공고가 닫힌 것은 상관없다", () => {
    const rows = (date: string) => [
      bundle(old).row,
      bundle({ PAN_ID: "2", PAN_NM: `[정정공고]${row().PAN_NM}`, PAN_NT_ST_DT: date, PAN_SS: "접수마감" }).row,
    ];
    expect(pickOpenSales(rows("2026.12.15"), TODAY)).toEqual([]);
    expect(pickOpenSales(rows("2025.12.15"), TODAY).map((n) => n.PAN_ID)).toEqual(["1"]);
  });
  it("밀려나지 않은 보통 공고는 같은 이름의 새 공고가 닫혀도 보인다", () => {
    const list = [bundle({ ...old, PAN_SS: "공고중" }).row, bundle({ PAN_ID: "2", PAN_NT_ST_DT: "2026.12.15", PAN_SS: "접수마감" }).row];
    expect(pickOpenSales(list, TODAY).map((n) => n.PAN_ID)).toEqual(["1"]);
  });
  it("마감일을 모르면 null 로 둔다", () => {
    expect(buildLhNotices([bundle({ CLSG_DT: "9999.12.31" })])[0].closeDate).toBeNull();
  });
});

describe("다른 기관", () => {
  it("LH 를 빼고 정정을 합쳐 두 곳, 기관 이름을 붙인다", () => {
    const out = buildOthers(MYHOME, TODAY);
    expect(out.map((n) => [n.agency, n.regions, n.units, n.corrected])).toEqual([
      ["광주광역시도시공사", ["광주"], 1, true],
      ["강원개발공사", ["강원"], 60, false],
    ]);
  });
  it("마감일이 없으면 보이고, 취소된 공고는 뺀다", () => {
    const own = MYHOME.filter((m) => m.suplyInsttNm === "강원개발공사");
    expect(buildOthers(own.map((m) => ({ ...m, endDe: "" })), TODAY)).toMatchObject([{ closeDate: null }]);
    expect(buildOthers(own.map((m) => ({ ...m, sttusNm: "공고취소" })), TODAY)).toEqual([]);
  });
  it("마감이 지나면 빠진다", () => {
    expect(buildOthers(MYHOME, "2027-01-01").map((n) => n.agency)).toEqual(["광주광역시도시공사"]);
  });
});

describe("판매 소식", () => {
  it.each([
    ["광주전남혁신 빛가람LH3단지 일반매각 공고 종료 안내", "end"],
    ["청주지북 B1블록 공공분양 선착순 동호지정 계약 및 분양유치금 중단 안내", "end"],
    ["[선착순 동호지정 마감게시]양주회천 A24블록 공공분양주택 선착순 동호지정 마감", "end"],
    ["울산다운2 A-9BL 신혼희망타운 잔여세대 공급중단 안내", "end"],
    ["원주무실 A-2블록 공공분양 잔여세대 현장방문 선착순 동호지정 개시", "start"],
    ["광주전남혁신 빛가람LH3단지 일반매각 공고 잔여세대 목록(2026.12.16 기준)", "list"],
    ["의정부우정 A-1블록 공공분양주택 계약가능세대현황 게시('26.12.16 현재)", "list"],
    ["의정부우정 점포겸용 단독주택용지 개찰결과 게시", null],
    ["[서류제출안내] 경기남부권(안성) 공가세대 일반매각 당첨자 서류제출 안내", null],
    ["원주무실 A-2블록 선착순 동호추첨 결과 안내", null],
    ["[동호지정 순번발표] 의정부우정 A-1블록 공공분양주택 동호지정 순번발표", null],
    ["(12.01)울산태화강변A-2BL 공공분양 잔여세대 추가 입주자모집공고 접수결과", null],
    ["[접수마감게시]경기남부권(안성) 공가세대 일반매각 무순위 청약 접수마감 게시", null],
    ["서귀포성산 단지내 희망상가 선착순 수의계약 공급 공고(1호) 종료 안내", null],
    ["병점복합타운 도시지원시설용지 선착순 수의계약 마감 안내", null],
  ])("%s → %s", (title, kind) => {
    expect(classifyNews(title)).toBe(kind);
  });
  const news = (over: Row): Row => ({
    BBS_SN: "1", BBS_TL: "가단지 일반매각 공고 종료 안내", BBS_WOU_DTTM: "2026.12.23", AIS_TP_CD_NM: "분양주택",
    LINK_URL: "http://apply.lh.or.kr/x?bbsSn=1", ...over,
  });
  it("임대 공지와 기간 밖 공지를 빼고 주소는 https 로", () => {
    const out = buildNews(
      [news({}), news({ BBS_SN: "2", AIS_TP_CD_NM: "국민임대" }), news({ BBS_SN: "3", BBS_WOU_DTTM: "2026.11.23" })],
      "2026-11-24"
    );
    expect(out).toEqual([
      { id: "1", title: "가단지 일반매각 공고 종료 안내", date: "2026-12-23", kind: "end", url: "https://apply.lh.or.kr/x?bbsSn=1" },
    ]);
  });
  it("날짜만 바꿔 되풀이한 목록 글은 가장 최근 것 하나만", () => {
    const out = buildNews(
      ["09", "16", "02"].map((d) => news({ BBS_SN: d, BBS_TL: `가단지 잔여세대 목록(2026.12.${d} 기준)`, BBS_WOU_DTTM: `2026.12.${d}` })),
      "2026-11-24"
    );
    expect(out.map((n) => n.id)).toEqual(["16"]);
  });
});

describe("작은 것들", () => {
  it("통합된 전남광주는 시군구로 가르고, 못 가르면 null", () => {
    expect(regionOf("전남광주통합특별시 광산구 선운로 34")).toBe("광주");
    expect(regionOf("전남광주통합특별시 나주시 빛가람로 1")).toBe("전남");
    expect(regionOf("전남광주통합특별시 첨단3지구")).toBeNull();
    expect(regionOf("강원특별자치도 정선군")).toBe("강원");
    expect(regionOf("전국")).toBeNull();
  });
  it("안내 글은 기호를 떼고 120자에서 끊는다", () => {
    expect(shortGuide("◆ 가나다 \r\n\r\n- 라마바")).toBe("가나다 라마바");
    expect(shortGuide("가".repeat(300))).toBe(`${"가".repeat(120)}…`);
    expect(shortGuide("")).toBeNull();
  });
  it("자료가 하나도 없으면 지어내지 않는다", () => {
    expect(buildComplexes({}, {}, [])).toEqual([]);
    expect(buildComplexes({ dsSbd: [{ LGDN_ADR: "" }] }, {}, [])).toEqual([
      { name: null, address: null, region: null, area: null, units: null, moveIn: null, price: null },
    ]);
  });
});
