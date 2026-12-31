// @vitest-environment node
// @ts-check
// 세션719 — 미분양 「사실」만 남기는 규칙. 시각은 모두 인자로 넣는다.
import { describe, it, expect } from "vitest";
import {
  guUnsoldText,
  hideEstimatedUnsold,
  inUnsoldList,
  knownUnsoldCount,
  latestReofferById,
  reofferYearOf,
  unsoldLine,
  unsoldRecordOf,
} from "./unsoldFacts.mjs";
import { unsoldFieldLabel, unsoldName, unsoldNoticeText } from "./unsoldState.mjs";

/** 한국 시각으로 적은 순간. @param {string} s */
const kst = (s) => new Date(`${s}+09:00`);
const NOW = kst("2026-12-31T09:00:00");

/** @param {string} id @param {string} no @param {Array<[string, string]>} [lines] [공급, 신청] */
const event = (id, no, lines = [["10", "3"]]) => ({
  apartment_id: id,
  house_manage_no: no,
  raw_response: lines.map(([SUPLY_HSHLDCO, REQ_CNT]) => ({ SUPLY_HSHLDCO, REQ_CNT })),
});

describe("hideEstimatedUnsold — 추정한 수만 지운다", () => {
  /** @type {Array<[string, any, boolean]>} [뜻, 단지, 지워지나] */
  const cases = [
    ["통계청 비례배분 1 이상", { unsold: 39, unsoldRate: 2.6, unsoldSource: "kosis" }, true],
    ["통계청 비례배분 0", { unsold: 0, unsoldRate: 0, unsoldSource: "kosis" }, true],
    ["출처 빈칸 1 이상", { unsold: 12, unsoldRate: 3, unsoldSource: null }, true],
    ["출처 빈칸 0 = 완판 확인", { unsold: 0, unsoldRate: 0, unsoldSource: null }, false],
    ["허용 목록에 없는 새 출처", { unsold: 7, unsoldRate: 1, unsoldSource: "new-source" }, true],
    ["청약홈", { unsold: 72, unsoldRate: 5, unsoldSource: "applyhome" }, false],
    ["지자체 명단", { unsold: 20, unsoldRate: 4, unsoldSource: "govlist" }, false],
    ["보류", { unsold: null, unsoldRate: null, unsoldSource: "hold" }, false],
  ];
  it.each(cases)("%s", (_name, apt, hidden) => {
    const full = { id: "a", name: "가", ...apt };
    const out = hideEstimatedUnsold(full);
    if (hidden) expect(out).toEqual({ id: "a", name: "가", unsold: null, unsoldRate: null, unsoldSource: null });
    else expect(out).toBe(full); // 지울 것이 없으면 같은 객체
  });

  it("입력 객체는 바꾸지 않는다", () => {
    const apt = { unsold: 39, unsoldRate: 2.6, unsoldSource: "kosis" };
    hideEstimatedUnsold(apt);
    expect(apt.unsold).toBe(39);
  });
});

describe("knownUnsoldCount — 줄을 세워도 되는 수", () => {
  /** @type {Array<[string, any, number | null]>} */
  const cases = [
    ["청약홈 수", { unsold: 1187, unsoldSource: "applyhome" }, 1187],
    ["지자체 명단 수", { unsold: 14, unsoldSource: "govlist" }, 14],
    ["명단 미등재 0", { unsold: 0, unsoldSource: "govlist" }, 0],
    ["완판 확인 0", { unsold: 0, unsoldSource: null }, 0],
    ["통계청 비례배분", { unsold: 900, unsoldSource: "kosis" }, null],
    ["통계청 비례배분 0", { unsold: 0, unsoldSource: "kosis" }, null],
    ["출처를 모르는 수", { unsold: 12 }, null],
    ["모름", { unsold: null, unsoldSource: null }, null],
    ["명단 비공개는 수가 있어도", { unsold: 30, unsoldSource: "govlist", unsoldListedHidden: true }, null],
  ];
  it.each(cases)("%s", (_name, apt, want) => {
    expect(knownUnsoldCount(apt)).toBe(want);
  });

  it("1 이상이면 상세 「미분양 세대」 글자와 같은 수다", () => {
    const apt = { unsold: 1187, unsoldSource: "govlist" };
    expect(unsoldFieldLabel(apt.unsold, apt)).toBe("1,187세대");
    expect(knownUnsoldCount(apt)).toBe(1187);
  });
});

// 👤 12-31 결정 ⑨ — 그집얼마(naver-estate-web #1004 `mb-unsold-label.ts`)와 글자까지 같아야 한다
describe("청약홈 수의 글자 — 이름 · 출처 · 한 줄", () => {
  const recruit = { unsold: 187, unsoldSource: "applyhome", unsoldNoticeAsOf: "2026-09-22" };

  it("공고 달을 알면 적고(앞 0 없이), 모르거나 꼴이 깨졌으면 달만 뺀다", () => {
    expect(unsoldName(recruit)).toBe("추가 모집");
    expect(unsoldNoticeText(recruit)).toBe("청약홈 2026년 9월 공고");
    expect(unsoldLine(recruit)).toBe("추가 모집 187세대 · 청약홈 2026년 9월 공고");
    expect(unsoldLine({ ...recruit, unsoldNoticeAsOf: "2026-12-01" })).toBe(
      "추가 모집 187세대 · 청약홈 2026년 12월 공고"
    );
    for (const bad of [null, undefined, "", "2026-13-01", "202609"])
      expect(unsoldLine({ ...recruit, unsoldNoticeAsOf: bad })).toBe("추가 모집 187세대 · 청약홈 공고");
  });

  it("천 단위 쉼표 · 상세 값은 이름 없이 같은 글자", () => {
    const big = { ...recruit, unsold: 1187 };
    expect(unsoldLine(big)).toBe("추가 모집 1,187세대 · 청약홈 2026년 9월 공고");
    expect(unsoldFieldLabel(1187, big)).toBe("1,187세대 · 청약홈 2026년 9월 공고");
  });

  it("시도 명단 수는 지금 글자 그대로 — 공고일이 섞여 와도 읽지 않는다", () => {
    const listed = { unsold: 25, unsoldSource: "govlist", unsoldNoticeAsOf: "2026-09-22" };
    expect(unsoldName(listed)).toBe("미분양");
    expect(unsoldNoticeText(listed)).toBeNull();
    expect(unsoldLine(listed)).toBe("미분양 25세대");
    expect(unsoldFieldLabel(25, listed)).toBe("25세대");
  });

  it.each([
    ["청약홈 0", { unsold: 0, unsoldSource: "applyhome" }],
    ["모름", { unsold: null, unsoldSource: null }],
    ["추정", { unsold: 900, unsoldSource: "kosis" }],
    ["출처를 모르는 수", { unsold: 12 }],
    ["명단 비공개", { unsold: null, unsoldSource: "govlist", unsoldListedHidden: true }],
  ])("%s — 한 줄도 출처도 없다", (_name, apt) => {
    expect(unsoldLine(apt)).toBeNull();
    expect(unsoldNoticeText(apt)).toBeNull();
    expect(unsoldName(apt)).toBe("미분양");
  });
});

describe("unsoldRecordOf — 첫 목록에 넣는 근거", () => {
  const none = latestReofferById([]);
  const unknown = { id: "a", unsold: null, completion: "202506" };

  it("단지 수·명단 비공개는 fact", () => {
    expect(unsoldRecordOf({ id: "a", unsold: 3 }, none, NOW)).toBe("fact");
    expect(unsoldRecordOf({ id: "a", unsold: null, unsoldListedHidden: true }, none, NOW)).toBe("fact");
  });

  it("완판 확인(0)이면 다시 모집·네이버 단계가 있어도 기록 없음", () => {
    const events = latestReofferById([event("a", "2026930001")]);
    const apt = { ...unknown, unsold: 0, presaleStage: "미분양", presaleFetchedAt: "2026-12-20T00:00:00Z" };
    expect(unsoldRecordOf(apt, events, NOW)).toBeNull();
  });

  it("묶음의 다른 구성원에 붙은 다시 모집도 그 카드의 기록이다", () => {
    const events = latestReofferById([event("b", "2026930001")]);
    expect(unsoldRecordOf({ ...unknown, memberIds: ["a", "b"] }, events, NOW)).toBe("reoffer");
    expect(unsoldRecordOf(unknown, events, NOW)).toBeNull();
  });

  /** @type {Array<[string, Array<[string, string]>, "reoffer" | null]>} */
  const rounds = [
    [
      "모든 주택형이 다 참",
      [
        ["10", "10"],
        ["5", "80"],
      ],
      null,
    ],
    [
      "한 주택형만 남음",
      [
        ["10", "10"],
        ["5", "4"],
      ],
      "reoffer",
    ],
    ["신청 빈칸은 0", [["10", ""]], "reoffer"],
    ["쉼표 든 수", [["1,000", "1,200"]], null],
    [
      "공급 수를 모르는 줄",
      [
        ["10", "10"],
        ["", "9"],
      ],
      "reoffer",
    ],
    ["줄이 없음", [], "reoffer"],
  ];
  it.each(rounds)("다시 모집 회차 — %s", (_name, lines, expected) => {
    expect(unsoldRecordOf(unknown, latestReofferById([event("a", "2026930001", lines)]), NOW)).toBe(expected);
  });

  it("가장 최근 공고만 본다 — 옛 공고가 남았어도 최근 공고가 다 찼으면 기록 없음", () => {
    const rows = [event("a", "2026930009", [["5", "9"]]), event("a", "2026930001", [["10", "1"]])];
    expect(unsoldRecordOf(unknown, latestReofferById(rows), NOW)).toBeNull();
    expect(unsoldRecordOf(unknown, latestReofferById([...rows].reverse()), NOW)).toBeNull();
  });

  it("새해 — 지난해 공고는 6월 30일(한국)까지 기록이고 7월 1일에 빠진다", () => {
    const events = latestReofferById([event("a", "2026930001")]);
    const at = (/** @type {string} */ s) => unsoldRecordOf(unknown, events, kst(s));
    expect(at("2027-01-01T00:00:00")).toBe("reoffer");
    expect(at("2027-06-30T23:59:59")).toBe("reoffer");
    expect(at("2027-07-01T00:00:00")).toBeNull();
    expect(unsoldRecordOf(unknown, latestReofferById([event("a", "2025930001")]), NOW)).toBeNull();
  });

  it("네이버 「미분양」 단계 — 2026-12 뒤에 봤고 여섯 달 안이며 준공 2024-01 뒤일 때만", () => {
    const naver = { ...unknown, presaleStage: "미분양", presaleFetchedAt: "2026-12-10T03:00:00Z" };
    const at = (/** @type {any} */ over, now = NOW) => unsoldRecordOf({ ...naver, ...over }, none, now);
    expect(at({})).toBe("naver");
    expect(at({}, kst("2027-06-10T12:00:00"))).toBe("naver");
    expect(at({}, kst("2027-06-11T00:00:00"))).toBeNull();
    expect(at({ presaleFetchedAt: "2026-11-30T14:59:59Z" })).toBeNull(); // 한국 11-30
    expect(at({ presaleFetchedAt: "2026-11-30T15:00:00Z" })).toBe("naver"); // 한국 12-01
    expect(at({ presaleFetchedAt: null })).toBeNull();
    expect(at({ completion: "202312" })).toBeNull();
    expect(at({ completion: "202401" })).toBe("naver");
    expect(at({ completion: null })).toBeNull();
    expect(at({ presaleStage: "분양중" })).toBeNull();
  });
});

describe("reofferYearOf — 마지막 다시 모집의 해", () => {
  it("묶음 전체에서 가장 큰 공고 번호의 해, 없거나 꼴이 어긋나면 null", () => {
    const events = latestReofferById([event("a", "2024930001"), event("b", "2026930001"), event("c", "X1")]);
    expect(reofferYearOf({ id: "a", memberIds: ["a", "b"] }, events)).toBe(2026);
    expect(reofferYearOf({ id: "a" }, events)).toBe(2024);
    expect(reofferYearOf({ id: "z" }, events)).toBeNull();
    expect(reofferYearOf({ id: "c" }, events)).toBeNull();
  });
});

describe("inUnsoldList — 첫 목록 한 판정", () => {
  it("굽기가 붙인 칸이 있으면 그 칸으로만 정한다", () => {
    expect(inUnsoldList({ unsold: null, unsoldRecord: "naver" })).toBe(true);
    expect(inUnsoldList({ unsold: null, unsoldRecord: null })).toBe(false);
  });
  it("칸이 없는 옛 자료는 옛 규칙", () => {
    expect(inUnsoldList({ unsold: 5 })).toBe(true);
    expect(inUnsoldList({ unsold: null, unsoldListedHidden: true })).toBe(true);
    expect(inUnsoldList({ unsold: 0 })).toBe(false);
    expect(inUnsoldList(null)).toBe(false);
  });
});

describe("guUnsoldText — 단지 수를 모를 때만 시군구 공식 합계", () => {
  const apt = { unsold: null, gu: "평택시", guUnsold: 3125, guUnsoldPlace: "평택시", guUnsoldMonth: "202610" };
  it("승인한 글자 그대로", () => {
    expect(guUnsoldText(apt)).toEqual({
      label: "평택시 전체 미분양",
      value: "3,125세대 · 국토교통부 2026년 10월",
      chip: "평택시 전체 미분양 3,125세대 (10월)",
    });
  });
  it("달을 모르면 달만 뺀다", () => {
    expect(guUnsoldText({ ...apt, guUnsoldMonth: null })).toEqual({
      label: "평택시 전체 미분양",
      value: "3,125세대 · 국토교통부",
      chip: "평택시 전체 미분양 3,125세대",
    });
  });
  it("구 합계 0 도 사실이라 적는다", () => {
    expect(guUnsoldText({ ...apt, guUnsold: 0 })?.chip).toBe("평택시 전체 미분양 0세대 (10월)");
  });
  it("이름은 단지의 구가 아니라 합계가 가리키는 곳이다 — 구를 모르는 세종도 나온다", () => {
    const suwon = { ...apt, gu: "수원시 권선구", guUnsold: 14, guUnsoldPlace: "수원시" };
    expect(guUnsoldText(suwon)?.chip).toBe("수원시 전체 미분양 14세대 (10월)");
    expect(guUnsoldText({ ...apt, gu: null, guUnsold: 43, guUnsoldPlace: "세종시" })).toMatchObject({
      label: "세종시 전체 미분양",
      value: "43세대 · 국토교통부 2026년 10월",
    });
  });
  it("단지 수·완판 확인·명단 비공개·합계 이름 모름·합계 없음이면 없다", () => {
    for (const over of [
      { unsold: 3 },
      { unsold: 0 },
      { unsoldListedHidden: true },
      { guUnsoldPlace: null },
      { guUnsold: null },
    ])
      expect(guUnsoldText({ ...apt, ...over })).toBeNull();
    expect(guUnsoldText(null)).toBeNull();
  });
});
