// @ts-check
import { describe, it, expect } from "vitest";
import {
  pickEvents, addDays, normalizeRegionKey, matchPairs, dedupeByPhone, noticeKey,
  maskPhone, stopSignature, stopUrl, buildMessage, isNightKst, kstHour, hasLiveEnv, isLiveOn,
  e164ToLocal, rosterIds, makeBundleOf, filterConsented, AD_CONSENT_SOURCE,
  toSmsText, smsBytes, koreanDay, solapiAuth, readSolapiResult, recentPhones, rejectedAt, mayHaveGone, groupByPhone, listComplexes, buildBundleMessage,
} from "./notify-subscribers.mjs";

const TODAY = "2026-07-06";

/** @param {Partial<Record<string, string|null>>} o */
function schedRow(o = {}) {
  return {
    apartment_id: "ap-1", house_manage_no: "2026000001",
    special_receipt_bgnde: null, general_rank1_bgnde: null, pblanc_url: "https://apply/1",
    ...o,
  };
}

describe("addDays", () => {
  it("월 경계를 넘는다", () => {
    expect(addDays("2026-06-28", 7)).toBe("2026-07-05");
  });
  it("연 경계를 넘는다", () => {
    expect(addDays("2026-12-30", 7)).toBe("2027-01-06");
  });
});

describe("pickEvents — 접수 시작 내일~+7일, 미래만", () => {
  it("과거 접수일은 절대 포함하지 않는다 (늦은 알림 0·콜드스타트 차단)", () => {
    const rows = [schedRow({ special_receipt_bgnde: "2026-07-05" })];
    expect(pickEvents(rows, TODAY)).toHaveLength(0);
  });
  it("오늘 시작은 빼고 내일 시작은 넣는다 — 「시작됩니다」가 맞는 말이 되게", () => {
    expect(pickEvents([schedRow({ special_receipt_bgnde: TODAY })], TODAY)).toHaveLength(0);
    expect(pickEvents([schedRow({ special_receipt_bgnde: "2026-07-07" })], TODAY)).toHaveLength(1);
  });
  it("월요일 두 회차를 이으면 14일이 빠짐도 겹침도 없이 한 번씩 잡힌다", () => {
    const days = Array.from({ length: 16 }, (_, i) => addDays(TODAY, i)); // 07-06(월) ~ 07-21
    const caught = (/** @type {string} */ monday) => days.filter(
      (d) => pickEvents([schedRow({ special_receipt_bgnde: d })], monday).length === 1);
    expect(caught("2026-07-06")).toEqual(days.slice(1, 8)); // 07-07 ~ 07-13(다음 월요일)
    expect(caught("2026-07-13")).toEqual(days.slice(8, 15)); // 07-14 ~ 07-20
  });
  it("D+7 은 포함, D+8 은 제외한다", () => {
    const rows = [
      schedRow({ special_receipt_bgnde: "2026-07-13" }),
      schedRow({ apartment_id: "ap-2", special_receipt_bgnde: "2026-07-14" }),
    ];
    const events = pickEvents(rows, TODAY);
    expect(events).toHaveLength(1);
    expect(events[0]?.aptId).toBe("ap-1");
  });
  it("특별공급 시작일이 1순위보다 우선한다", () => {
    const rows = [schedRow({ special_receipt_bgnde: "2026-07-08", general_rank1_bgnde: "2026-07-10" })];
    expect(pickEvents(rows, TODAY)[0]?.receiptDate).toBe("2026-07-08");
  });
  it("특별공급이 없으면 1순위 시작일로 판정한다", () => {
    const rows = [schedRow({ general_rank1_bgnde: "2026-07-09" })];
    expect(pickEvents(rows, TODAY)[0]?.receiptDate).toBe("2026-07-09");
  });
  it("접수일이 둘 다 없으면 제외한다", () => {
    expect(pickEvents([schedRow()], TODAY)).toHaveLength(0);
  });
  it("apartment_id 또는 house_manage_no 없으면 제외한다", () => {
    const rows = [
      schedRow({ apartment_id: null, special_receipt_bgnde: "2026-07-08" }),
      schedRow({ house_manage_no: null, special_receipt_bgnde: "2026-07-08" }),
    ];
    expect(pickEvents(rows, TODAY)).toHaveLength(0);
  });
  it("같은 공고 중복 행은 빠른 접수일 1건으로 dedupe 한다", () => {
    const rows = [
      schedRow({ special_receipt_bgnde: "2026-07-10" }),
      schedRow({ special_receipt_bgnde: "2026-07-08" }),
    ];
    const events = pickEvents(rows, TODAY);
    expect(events).toHaveLength(1);
    expect(events[0]?.receiptDate).toBe("2026-07-08");
  });
  it("같은 단지 차수별 공고(house_manage_no 다름)는 별개 이벤트다", () => {
    const rows = [
      schedRow({ special_receipt_bgnde: "2026-07-08" }),
      schedRow({ house_manage_no: "2026000002", special_receipt_bgnde: "2026-07-09" }),
    ];
    expect(pickEvents(rows, TODAY)).toHaveLength(2);
  });
  it("특별공급이 과거여도 1순위가 윈도우 안이면 1순위 기준으로 알린다 (리뷰 P2-3)", () => {
    const rows = [schedRow({ special_receipt_bgnde: "2026-07-05", general_rank1_bgnde: "2026-07-08" })];
    const events = pickEvents(rows, TODAY);
    expect(events).toHaveLength(1);
    expect(events[0]?.receiptDate).toBe("2026-07-08");
  });
});

describe("normalizeRegionKey — REGION_MAP 정규화", () => {
  it("정식명을 약칭으로 통일한다", () => {
    expect(normalizeRegionKey("서울특별시")).toBe("서울");
    expect(normalizeRegionKey("강원도")).toBe("강원");
    expect(normalizeRegionKey("전라북도")).toBe("전북");
  });
  it("약칭은 그대로 둔다", () => {
    expect(normalizeRegionKey("서울")).toBe("서울");
  });
  it("미등재 표기는 null (전국 매칭으로 새지 않음)", () => {
    expect(normalizeRegionKey("서울시")).toBeNull();
    expect(normalizeRegionKey("")).toBeNull();
    expect(normalizeRegionKey(null)).toBeNull();
  });
});

describe("matchPairs — 단지/지역/전국 3분기", () => {
  const events = [{ aptId: "ap-1", houseNo: "h1", receiptDate: "2026-07-08", url: null }];
  const aptById = new Map([["ap-1", { name: "테스트단지", region: "서울" }]]);
  /** @param {Partial<{ id: number, phone: string, region: string|null, apartment_id: string|null }>} o */
  const sub = (o = {}) => ({ id: 1, phone: "+821011112222", region: null, apartment_id: null, ...o });

  it("단지 구독 = id 정확 일치만", () => {
    expect(matchPairs([sub({ apartment_id: "ap-1" })], events, aptById)).toHaveLength(1);
    expect(matchPairs([sub({ apartment_id: "ap-2" })], events, aptById)).toHaveLength(0);
  });
  it("지역 구독 = 정식명 구독과 약칭 단지 region 이 일치한다", () => {
    expect(matchPairs([sub({ region: "서울특별시" })], events, aptById)).toHaveLength(1);
    expect(matchPairs([sub({ region: "부산광역시" })], events, aptById)).toHaveLength(0);
  });
  it("둘 다 null = 전국 구독은 항상 매칭한다", () => {
    expect(matchPairs([sub()], events, aptById)).toHaveLength(1);
  });
  it("미등재 지역 표기는 매칭 0 (전국으로 새지 않음)", () => {
    expect(matchPairs([sub({ region: "서울시" })], events, aptById)).toHaveLength(0);
  });
  it("단지 구독 = 같은 묶음이면 매칭(세션635 다 — 옛 카드 id ah-2 로 구독, 공고는 ah-1)", () => {
    const subs = [{ id: 1, phone: "01000000000", region: null, apartment_id: "ah-2" }];
    const evs = [{ aptId: "ah-1", houseNo: "H", receiptDate: "2026-10-20", url: null }];
    const byId = new Map([["ah-1", { name: "하양", region: "경북" }]]);
    /** @param {string} id */
    const bundleOf = (id) => /** @type {Record<string, string>} */ ({ "ah-1": "K", "ah-2": "K" })[id] ?? id;
    expect(matchPairs(subs, evs, byId, bundleOf)).toHaveLength(1);
    expect(matchPairs(subs, evs, byId)).toHaveLength(0); // bundleOf 기본값 = id 정확 일치
  });
  it("로스터에 없는 단지 이벤트는 매칭하지 않는다", () => {
    const ev2 = [{ aptId: "ap-없음", houseNo: "h1", receiptDate: "2026-07-08", url: null }];
    expect(matchPairs([sub()], ev2, aptById)).toHaveLength(0);
  });
  it("단지 구독이 있으면 region 은 보지 않는다", () => {
    expect(matchPairs([sub({ apartment_id: "ap-2", region: "서울특별시" })], events, aptById)).toHaveLength(0);
  });
});

describe("dedupeByPhone — 같은 번호 다중 구독행이면 그 공고는 1건·로그 전 행", () => {
  const ev = { aptId: "ap-1", houseNo: "h1", receiptDate: "2026-07-08", url: null };
  it("같은 phone 두 구독행 → 1 발송 단위 + subRows 2", () => {
    const pairs = [
      { sub: { id: 1, phone: "+821011112222", region: "서울특별시", apartment_id: null }, ev },
      { sub: { id: 2, phone: "+821011112222", region: null, apartment_id: "ap-1" }, ev },
    ];
    const units = dedupeByPhone(pairs);
    expect(units).toHaveLength(1);
    expect(units[0]?.subRows.map((r) => r.id)).toEqual([1, 2]);
  });
  it("다른 공고면 단위가 갈린다", () => {
    const ev2 = { ...ev, houseNo: "h2" };
    const pairs = [
      { sub: { id: 1, phone: "+821011112222", region: null, apartment_id: null }, ev },
      { sub: { id: 1, phone: "+821011112222", region: null, apartment_id: null }, ev: ev2 },
    ];
    expect(dedupeByPhone(pairs)).toHaveLength(2);
  });
  it("한 공고가 단지 두 행에 붙어도 1건 — 같은 신청 행은 한 번만 적는다", () => {
    const s = { id: 1, phone: "+821000001111", region: null, apartment_id: null };
    const units = dedupeByPhone([{ sub: s, ev }, { sub: s, ev: { ...ev, aptId: "ap-2" } }]);
    expect(units).toHaveLength(1);
    expect(units[0]?.subRows).toEqual([{ id: 1, phone: "+821000001111" }]);
  });
});

describe("groupByPhone — 번호마다 한 통", () => {
  it("같은 번호의 공고를 모으고, 번호 차례는 처음 나온 차례", () => {
    /** @param {string} phone @param {string} houseNo */
    const n = (phone, houseNo) => ({ phone, ev: { aptId: "ap-1", houseNo, receiptDate: "2026-07-08", url: null }, subRows: [{ id: 1, phone }] });
    const units = groupByPhone([n("p2", "h1"), n("p1", "h1"), n("p2", "h2")]);
    expect(units.map((u) => [u.phone, u.notices.map((x) => x.ev.houseNo)])).toEqual([["p2", ["h1", "h2"]], ["p1", ["h1"]]]);
  });
});

describe("listComplexes — 한 통에 적을 단지", () => {
  const byId = new Map([
    ["ap-1", { name: "나마을", region: "경기" }], ["ap-2", { name: "가마을", region: "경기" }], ["ap-3", { name: "다마을", region: null }],
  ]);
  /** @param {string} aptId @param {string} houseNo @param {string} receiptDate */
  const ev = (aptId, houseNo, receiptDate) => ({ aptId, houseNo, receiptDate, url: null });
  /** @param {ReturnType<typeof listComplexes>} items */
  const brief = (items) => items.map((x) => [x.apt.name, x.ev.receiptDate]);
  const own = (/** @type {string} */ id) => id;

  it("날짜가 먼저, 같은 날은 이름 차례", () => {
    const evs = [ev("ap-3", "h3", "2026-12-28"), ev("ap-1", "h1", "2026-12-29"), ev("ap-2", "h2", "2026-12-29")];
    expect(brief(listComplexes(evs, byId, own))).toEqual([["다마을", "2026-12-28"], ["가마을", "2026-12-29"], ["나마을", "2026-12-29"]]);
  });
  it("같은 단지에 공고가 둘이면 한 번만, 빠른 날로", () => {
    const evs = [ev("ap-1", "h1", "2026-12-31"), ev("ap-1", "h2", "2026-12-29")];
    expect(brief(listComplexes(evs, byId, own))).toEqual([["나마을", "2026-12-29"]]);
  });
  it("id 가 달라도 같은 묶음(화면에서 한 카드)이면 한 번만", () => {
    const evs = [ev("ap-1", "h1", "2026-12-29"), ev("ap-2", "h2", "2026-12-31"), ev("ap-3", "h3", "2026-12-30")];
    expect(brief(listComplexes(evs, byId, (id) => (id === "ap-3" ? id : "K")))).toEqual([["나마을", "2026-12-29"], ["다마을", "2026-12-30"]]);
  });
});

describe("noticeKey — 전화번호 + 공고번호", () => {
  it("단지 id 가 달라도 공고번호가 같으면 같다 · 번호나 공고가 다르면 다르다", () => {
    expect(noticeKey("p1", "h1", "ap-1")).toBe(noticeKey("p1", "h1", "ap-2"));
    expect(noticeKey("p1", "h1", "ap-1")).not.toBe(noticeKey("p2", "h1", "ap-1"));
    expect(noticeKey("p1", "h1", "ap-1")).not.toBe(noticeKey("p1", "h2", "ap-1"));
  });
  it.each([null, undefined, ""])("공고번호가 없으면(%s) 단지 id 로 물러난다", (house) => {
    expect(noticeKey("p1", house, "ap-1")).not.toBe(noticeKey("p1", house, "ap-2"));
    expect(noticeKey("p1", house, "ap-1")).toBe(noticeKey("p1", house, "ap-1"));
  });
});

describe("maskPhone", () => {
  it("E.164 를 마스킹한다", () => {
    expect(maskPhone("+821012345678")).toBe("+8210****5678");
  });
  it("짧은 문자열은 전체 마스킹한다", () => {
    expect(maskPhone("+82")).toBe("****");
  });
});

describe("거부 주소 — 전화번호 대신 신청 번호 + 서명 (그집얼마 세션578)", () => {
  it("서명 = 고정 값(파이썬 hmac 으로 따로 셈 · api/subscribers.test.ts 와 같은 값)", () => {
    expect(stopSignature("test-opt-out-secret", 42)).toBe("2c232893106d9eacef05196f64d3909f");
  });
  it("주소 꼴 = /stop/<신청 번호>-<서명>", () => {
    expect(stopUrl("test-opt-out-secret", 42)).toBe(
      "https://미분양아파트.com/stop/42-2c232893106d9eacef05196f64d3909f",
    );
  });
  it("신청 번호나 비밀값이 다르면 서명도 다르다", () => {
    const base = stopSignature("s", 42);
    expect(stopSignature("s", 43)).not.toBe(base);
    expect(stopSignature("t", 42)).not.toBe(base);
  });
});

describe("e164ToLocal — 솔라피는 숫자만인 국내 번호를 받는다", () => {
  it.each([
    ["+821000000000", "01000000000"], ["010-0000-0000", "01000000000"], ["01000000000", "01000000000"],
  ])("%s → %s", (from, to) => {
    expect(e164ToLocal(from)).toBe(to);
  });
});

describe("filterConsented — 새 동의 글로 신청했고 2년이 안 된 사람만", () => {
  const now = new Date("2028-12-25T05:00:00Z");
  /** @param {string|null} consent_source @param {string|null} consent_at */
  const sub = (consent_source, consent_at) => ({ consent_source, consent_at });
  it("2년 되기 바로 전은 남고, 꼭 2년이 되면 빠진다", () => {
    const fresh = sub(AD_CONSENT_SOURCE, "2026-12-25T05:00:01+00:00");
    const old = sub(AD_CONSENT_SOURCE, "2026-12-25T05:00:00+00:00");
    expect(filterConsented([fresh, old], now)).toEqual({ eligible: [fresh], oldConsent: 0, expired: 1 });
  });
  it("옛 동의 글(upcoming-page)로 신청한 사람은 최근이라도 빠진다", () => {
    const r = filterConsented([sub("upcoming-page", "2028-12-24T00:00:00Z"), sub(null, "2028-12-24T00:00:00Z")], now);
    expect(r).toEqual({ eligible: [], oldConsent: 2, expired: 0 });
  });
  it("새 값의 글자 = 신청 API 가 적는 값(api/subscribers.test.ts 와 같은 글자)", () => {
    expect(AD_CONSENT_SOURCE).toBe("upcoming-page-ad-v1");
  });
  it("동의 시각을 모르면 보내지 않는다", () => {
    expect(filterConsented([sub(AD_CONSENT_SOURCE, null)], now).eligible).toEqual([]);
  });
});

describe("isNightKst — 야간 전송 금지 (KST 8~21시 밖)", () => {
  it.each([
    [7, true], [8, false], [14, false], [20, false], [21, true], [23, true], [0, true],
  ])("%i시 → %s", (hour, night) => {
    expect(isNightKst(/** @type {number} */ (hour))).toBe(night);
  });
  it("kstHour 는 0~23 을 반환한다", () => {
    const h = kstHour(new Date("2026-07-06T15:00:00+09:00"));
    expect(h).toBe(15);
  });
});

describe("hasLiveEnv — 실발송 게이트", () => {
  const full = {
    SOLAPI_API_KEY: "k", SOLAPI_API_SECRET: "s", SOLAPI_SENDER: "0212345678",
    SUBSCRIBERS_OPT_OUT_SECRET: "x",
  };
  it("4종 전부 있어야 true", () => {
    expect(hasLiveEnv(full)).toBe(true);
  });
  it.each(Object.keys(full))("%s 없으면 false", (key) => {
    const env = { ...full, [key]: "" };
    expect(hasLiveEnv(env)).toBe(false);
  });
});

describe("isLiveOn — 열쇠만으로는 켜지지 않는다", () => {
  const keys = {
    SOLAPI_API_KEY: "k", SOLAPI_API_SECRET: "s", SOLAPI_SENDER: "0212345678", SUBSCRIBERS_OPT_OUT_SECRET: "x",
  };
  it("스위치가 정확히 true + 열쇠 → 켜짐", () => {
    expect(isLiveOn({ ...keys, NOTIFY_LIVE_ON: "true" })).toBe(true);
  });
  it.each([undefined, "", "false", "TRUE", "1", " true"])("스위치 %j → 꺼짐", (v) => {
    expect(isLiveOn({ ...keys, NOTIFY_LIVE_ON: v })).toBe(false);
  });
  it("스위치만 있고 거부 주소 비밀값이 없으면 꺼짐", () => {
    expect(isLiveOn({ ...keys, NOTIFY_LIVE_ON: "true", SUBSCRIBERS_OPT_OUT_SECRET: "" })).toBe(false);
  });
});

describe("buildMessage — 사장님이 확인하신 견본 글자 그대로", () => {
  const stop = "https://미분양아파트.com/stop/42-abc";
  it("공고 주소가 있을 때", () => {
    const text = buildMessage({ receiptDate: "2026-12-29", url: "https://www.applyhome.co.kr/x" }, { name: "예시마을 1단지" }, stop);
    expect(text).toBe([
      "(광고) 미분양아파트",
      "예시마을 1단지 청약 접수가 12월 29일(화)에 시작됩니다.",
      "",
      "모집 공고",
      "https://www.applyhome.co.kr/x",
      "",
      "문의 010-9829-8888",
      "알림 그만 받기",
      "https://미분양아파트.com/stop/42-abc",
      "무료수신거부 080-500-4233",
    ].join("\n"));
  });
  it("공고 주소가 없으면 그 두 줄만 빠진다", () => {
    const text = buildMessage({ receiptDate: "2026-12-29", url: null }, { name: "예시마을 1단지" }, stop);
    expect(text).toBe([
      "(광고) 미분양아파트",
      "예시마을 1단지 청약 접수가 12월 29일(화)에 시작됩니다.",
      "",
      "문의 010-9829-8888",
      "알림 그만 받기",
      "https://미분양아파트.com/stop/42-abc",
      "무료수신거부 080-500-4233",
    ].join("\n"));
  });
  it("거부 주소가 없으면 글을 만들지 않는다", () => {
    expect(() => buildMessage({ receiptDate: "2026-12-29", url: null }, { name: "단지" }, "")).toThrow(/거부 주소/);
  });
  it("날짜 — 해가 바뀌어도 요일이 맞다", () => {
    expect(koreanDay("2027-01-01")).toBe("1월 1일(금)");
  });
});

describe("buildBundleMessage — 두 곳 이상", () => {
  const stop = "https://미분양아파트.com/stop/42-abc";
  const TAIL = "\n\n문의 010-9829-8888\n알림 그만 받기\nhttps://미분양아파트.com/stop/42-abc\n무료수신거부 080-500-4233";
  /** @param {string} id @param {string} name @param {string|null} region @param {string} receiptDate */
  const item = (id, name, region, receiptDate) => ({ ev: { aptId: id, houseNo: id, receiptDate, url: "https://apply/x" }, apt: { name, region } });

  it("사장님이 확인하신 견본 글자 그대로", () => {
    const text = buildBundleMessage([
      item("ap-1", "남한산성입구역한신더휴아르크엘", "경기", "2026-12-22"),
      item("ap-2", "힐스테이트고덕엘리스트A31BL", "경기", "2026-12-22"),
      item("ap-3", "힐스테이트고덕엘리스트A34BL", "경기", "2026-12-22"),
      item("ap-4", "수원당수B-3블록 공공분양", "경기", "2026-12-28"),
    ], stop);
    expect(text).toBe([
      "(광고) 미분양아파트",
      "곧 청약 접수를 시작하는 단지 4곳입니다.",
      "",
      "[12월 22일(화) 시작]",
      "남한산성입구역한신더휴아르크엘 (경기)",
      "https://미분양아파트.com/apt/ap-1",
      "힐스테이트고덕엘리스트A31BL (경기)",
      "https://미분양아파트.com/apt/ap-2",
      "힐스테이트고덕엘리스트A34BL (경기)",
      "https://미분양아파트.com/apt/ap-3",
      "",
      "[12월 28일(월) 시작]",
      "수원당수B-3블록 공공분양 (경기)",
      "https://미분양아파트.com/apt/ap-4",
      "",
      "문의 010-9829-8888",
      "알림 그만 받기",
      "https://미분양아파트.com/stop/42-abc",
      "무료수신거부 080-500-4233",
    ].join("\n"));
  });
  it("지역이 없으면 괄호를 빼고, 문자에 못 쓰는 글자는 바꾼다", () => {
    const text = buildBundleMessage([item("ap-1", "가마을", null, "2026-12-22"), item("ap-2", "나\u2013마을🏠", "서울", "2026-12-22")], stop);
    expect(text).toContain("\n가마을\nhttps://미분양아파트.com/apt/ap-1\n나-마을 (서울)\n");
  });
  it("꼭 2,000바이트는 그대로, 한 글자라도 넘으면 뒤쪽 단지부터 줄인다", () => {
    /** @param {number} pad */
    const build = (pad) => buildBundleMessage([
      item("ap-1", "가마을", "서울", "2026-12-22"), item("ap-2", "a".repeat(pad), "서울", "2026-12-23"),
    ], stop);
    const pad = 2000 - smsBytes(build(0));
    expect(smsBytes(build(pad))).toBe(2000);
    expect(build(pad)).not.toContain("외 1곳");
    expect(build(pad + 1)).toBe(
      "(광고) 미분양아파트\n곧 청약 접수를 시작하는 단지 2곳입니다.\n\n[12월 22일(화) 시작]\n가마을 (서울)\nhttps://미분양아파트.com/apt/ap-1"
      + `\n\n외 1곳\nhttps://미분양아파트.com/upcoming${TAIL}`,
    );
  });
  it("20곳이 넘쳐도 2,000바이트 안 · 적은 수 + 외 N곳 = 20 · 법이 정한 칸은 그대로", () => {
    const items = Array.from({ length: 20 }, (_, i) => item(`ap-60269${i + 10}`, `힐스테이트 고덕 엘리스트 센트럴파크 A${i + 10}BL`, "경기", `2026-12-${22 + Math.floor(i / 5)}`));
    const text = buildBundleMessage(items, stop);
    const shown = text.match(/\/apt\//g)?.length ?? 0;
    expect(smsBytes(text)).toBeLessThanOrEqual(2000);
    expect(smsBytes(text)).toBeGreaterThan(1850); // 한 곳(약 90바이트)을 더 넣을 자리가 없을 때까지 담는다
    expect(shown).toBeLessThan(20);
    expect(text).toContain("단지 20곳입니다.");
    expect(text).toContain(`\n외 ${20 - shown}곳\nhttps://미분양아파트.com/upcoming`);
    expect(text.startsWith("(광고) 미분양아파트\n")).toBe(true);
    expect(text.endsWith(TAIL)).toBe(true);
  });
  describe("단지를 정해 신청한 곳", () => {
    const items = Array.from({ length: 24 }, (_, i) => item(`ap-${i + 10}`, `힐스테이트 고덕 엘리스트 센트럴파크 A${i + 10}BL`, "경기", `2026-12-${22 + Math.floor(i / 6)}`));
    /** 글에 적힌 단지 차례 @param {string} text */
    const shownIds = (text) => [...text.matchAll(/\/apt\/(ap-\d+)/g)].map((m) => m[1]);
    const plain = shownIds(buildBundleMessage(items, stop));

    it("넘치면 고른 곳을 먼저(그 안에서는 날짜 차례), 지역 공고부터 줄인다", () => {
      const text = buildBundleMessage(items, stop, (id) => id === "ap-33" || id === "ap-20");
      const ids = shownIds(text);
      expect(ids.slice(0, 4)).toEqual(["ap-20", "ap-33", "ap-10", "ap-11"]);
      expect(text).toContain(`\n외 ${24 - ids.length}곳\n`);
      expect(smsBytes(text)).toBeLessThanOrEqual(2000);
      expect(ids.length).toBeGreaterThanOrEqual(plain.length - 1); // 날짜 제목이 늘어난 만큼만 덜 담는다
    });
    it("고른 곳이 없으면 앞에서부터 그대로", () => {
      expect(plain).toEqual(items.slice(0, plain.length).map((x) => x.ev.aptId));
    });
    it("넘치지 않으면 고른 곳이 있어도 날짜 차례 그대로", () => {
      const few = items.slice(0, 8);
      expect(buildBundleMessage(few, stop, (id) => id === "ap-17")).toBe(buildBundleMessage(few, stop));
    });
  });
  it("거부 주소가 없으면 글을 만들지 않는다", () => {
    expect(() => buildBundleMessage([item("ap-1", "가", null, "2026-12-22"), item("ap-2", "나", null, "2026-12-22")], "")).toThrow(/거부 주소/);
  });
});

describe("toSmsText · smsBytes — 문자에 못 쓰는 글자(완성형 한글 밖)", () => {
  it("쓸 수 있는 글자는 그대로 둔다", () => {
    const text = "e편한세상 Ⅱ·㎡ 「가」 A1~!\n둘째 줄";
    expect(toSmsText(text)).toBe(text);
  });
  it("비슷한 글자로 바꾸거나 뺀다", () => {
    expect(toSmsText("힐스\u00A0테이트\u2013더🏠 Ⓐ")).toBe("힐스 테이트-더 A");
  });
  it("영문 1 · 한글 2 바이트로 센다 (제목은 40바이트 안)", () => {
    expect(smsBytes("A1 가")).toBe(5);
    expect(smsBytes("(광고) 미분양아파트 청약 알림")).toBe(29);
  });
});

describe("solapiAuth — 솔라피 인증 머리말", () => {
  it("서명 = HMAC-SHA256(비밀값, date+salt) — 파이썬으로 따로 셈한 고정 값", () => {
    expect(solapiAuth("KEY", "SECRET", "2026-12-25T05:00:00.000Z", "0123456789abcdef0123456789abcdef")).toBe(
      "HMAC-SHA256 apiKey=KEY, date=2026-12-25T05:00:00.000Z, salt=0123456789abcdef0123456789abcdef, signature=f405a7bad540ca5f7afdc827834054a5cc3f9127cecafccb904025a94a9ca841",
    );
  });
  it("salt 는 부를 때마다 다르고 32자다", () => {
    const salt = () => /salt=([0-9a-f]+),/.exec(solapiAuth("k", "s"))?.[1] ?? "";
    expect(salt()).toHaveLength(32);
    expect(salt()).not.toBe(salt());
  });
});

// 응답 꼴 = https://solapi.com/developers/api/messages 의 예시에서 우리가 보는 칸만
describe("readSolapiResult — 접수됐다고 분명히 적혀 있을 때만 보냄", () => {
  /** @param {string} statusCode @param {string} statusMessage */
  const rejected = (statusCode, statusMessage) => ({
    groupInfo: { count: { total: 1, registeredFailed: 1, registeredSuccess: 0 } },
    failedMessageList: [{ to: "01000000000", from: "0212345678", type: "LMS", statusCode, statusMessage }],
    messageList: [],
  });
  it("2000 = 보냄", () => {
    const body = {
      groupInfo: { count: { total: 1, registeredFailed: 0, registeredSuccess: 1 } },
      failedMessageList: [],
      messageList: [{ messageId: "M4V", statusCode: "2000", statusMessage: "정상 접수" }],
    };
    expect(readSolapiResult(200, body)).toEqual({ sent: true });
  });
  it.each(["1061", "2061"])("%s = 080 거부", (code) => {
    expect(readSolapiResult(200, rejected(code, "수신거부"))).toMatchObject({ sent: false, refused: true, halt: undefined });
  });
  it.each(["1030", "2230"])("%s = 잔액 부족 → 회차 멈춤", (code) => {
    expect(readSolapiResult(200, rejected(code, "잔액 부족"))).toMatchObject({ sent: false, refused: false, halt: "잔액 부족" });
  });
  it("그 밖의 거절은 그 한 통만 실패 — 까닭에 전화번호를 남기지 않는다", () => {
    const r = readSolapiResult(200, rejected("1062", "발신번호 미등록 010-0000-0000"));
    expect(r).toMatchObject({ sent: false, refused: false, halt: undefined, reason: "1062 발신번호 미등록 (번호)" });
  });
  it.each([[401, expect.stringContaining("허용 IP")], [403, expect.stringContaining("허용 IP")], [402, "잔액 부족"], [400, undefined], [500, undefined]])(
    "HTTP %i → 멈춤 = %s", (status, halt) => {
      expect(readSolapiResult(status, { errorCode: "X", errorMessage: "m" })).toMatchObject({ sent: false, halt });
    });
  it.each([[null], [{}], [[]], [{ failedMessageList: [] }], [{ failedMessageList: [], messageList: [] }], [{ messageList: [{ statusCode: "2000" }] }]])(
    "모르는 꼴 %j = 실패", (body) => {
      expect(readSolapiResult(200, body).sent).toBe(false);
    });
});

describe("솔라피가 분명히 받지 않은 답(notAccepted) — 이것만 다시 보내도 된다", () => {
  const err = { errorCode: "TooManyRequests", message: "잦은 호출로 제한되었습니다." };
  const item = { statusCode: "1062", statusMessage: "발신번호 미등록" };
  it.each([
    [200, { failedMessageList: [item], messageList: [] }, true],
    [400, err, true], [401, err, true], [402, err, true], [403, err, true], [429, err, true], [499, err, true],
    [408, err, false], // 시간 초과
    [500, err, false], [502, null, false], [503, err, false],
    [429, null, false], [403, {}, false], // 솔라피가 아니라 사이의 서버가 답했을 수 있다
    [302, err, false],
    [200, { failedMessageList: [], messageList: [{ statusCode: "2230" }] }, false], // 실패 목록에 없으면 모른다
    [200, null, false], [200, {}, false], [200, { failedMessageList: [{}] }, false],
  ])("HTTP %i %j → %s", (status, body, want) => {
    const r = readSolapiResult(status, body);
    expect(r.sent).toBe(false);
    expect(Boolean(r.notAccepted)).toBe(want);
  });
});

describe("rejectedAt — 솔라피가 분명히 거절한 적 있는 번호와 마지막 거절 시각", () => {
  const phoneById = new Map([[1, "A"], [2, "A"], [3, "B"], [4, "C"]]);
  const NO = "접수 안 됨: 1062 발신번호 미등록";
  /** @param {number} id @param {string} status @param {string|null} fail_reason @param {string|null} [created_at] */
  const l = (id, status, fail_reason, created_at = "2026-12-28T05:00:00Z") => ({ subscriber_id: id, status, fail_reason, created_at });
  it("한 번호의 신청 행을 모두 보고 가장 늦은 때를 준다 · 시각을 모르면 1", () => {
    expect([...rejectedAt([
      l(1, "failed", NO, "2026-12-21T05:00:00Z"), l(2, "failed", NO, "2026-12-28T05:00:00Z"), l(1, "failed", NO, "2026-12-14T05:00:00Z"),
      l(3, "failed", NO, null),
    ], phoneById)]).toEqual([["A", 1798434000000], ["B", 1]]);
  });
  it("나갔는지 모르는 실패 · 보냄 · 모의 기록 · 모르는 신청 행은 거절이 아니다", () => {
    expect([...rejectedAt([
      l(1, "failed", "HTTP 500 InternalError"), l(2, "failed", null), l(3, "sent", null), l(4, "dry_run", null), l(9, "failed", NO),
    ], phoneById)]).toEqual([]);
  });
});

describe("recentPhones — 최근 144시간 안에 나갔거나 나갔을 수 있는 번호", () => {
  const now = new Date("2027-01-04T05:00:00Z");
  const phoneById = new Map([[1, "A"], [2, "A"], [3, "B"]]);
  /** @param {number} id @param {string} status @param {string|null} created_at @param {string|null} [fail_reason] */
  const l = (id, status, created_at, fail_reason = null) => ({ subscriber_id: id, status, created_at, fail_reason });
  const got = (/** @type {any[]} */ ...logs) => [...recentPhones(logs, phoneById, now)];
  it("꼭 144시간이면 지난 것, 1밀리초라도 모자라면 최근", () => {
    expect(got(l(1, "sent", "2026-12-29T05:00:00.000Z"))).toEqual([]);
    expect(got(l(1, "sent", "2026-12-29T05:00:00.001Z"))).toEqual(["A"]);
  });
  it("시각이 앞날이어도 최근으로 친다 — 조금 앞이든 144시간보다 멀든", () => {
    expect(got(l(1, "sent", "2027-01-04T05:00:01Z"))).toEqual(["A"]);
    expect(got(l(1, "sent", "2027-01-20T05:00:00Z"))).toEqual(["A"]);
  });
  it("시각을 모르면 최근으로 친다 · 모르는 신청 행은 세지 않는다", () => {
    expect(got(l(3, "sent", null), l(9, "sent", "2027-01-04T04:00:00Z"))).toEqual(["B"]);
  });
  it.each([
    ["sent", null, true], ["pending", null, true], ["failed", "HTTP 500 InternalError", true], ["failed", null, true],
    ["failed", "접수 안 됨: 1062 발신번호 미등록", false], ["dry_run", null, false],
  ])("%s(%s) → %s", (status, reason, want) => {
    expect(mayHaveGone({ status, fail_reason: reason })).toBe(want);
    expect(got(l(2, status, "2027-01-04T04:00:00Z", reason))).toEqual(want ? ["A"] : []);
  });
});

describe("rosterIds — 단지 정보를 읽을 id(세션635 다)", () => {
  it("이벤트 단지 ∪ 단지 구독자의 apartment_id(중복 없이) — 지역·전국 구독(null)은 빠진다", () => {
    const events = [{ aptId: "ah-1" }, { aptId: "ah-5" }];
    const subs = [{ apartment_id: "ah-2" }, { apartment_id: null }, { apartment_id: "ah-1" }];
    expect(rosterIds(events, subs)).toEqual(["ah-1", "ah-5", "ah-2"]);
  });
});

describe("makeBundleOf — 오피스텔 (오) 행은 묶음 매칭에서 빠진다(세션636 D9)", () => {
  const rows = [
    { id: "ah-1", name: "하양 아파트", complex_key: "K" },
    { id: "ah-2", name: "하양 아파트(2차)", complex_key: "K" },
    { id: "ah-7", name: "하양 아파트(오)", complex_key: "K" },
  ];
  const sub = (/** @type {string} */ aptId) => [{ id: 1, phone: "01000000000", region: null, apartment_id: aptId }];
  /** @param {string} aptId */
  const ev = (aptId) => [{ aptId, houseNo: "H", receiptDate: "2026-10-20", url: null }];
  const byId = new Map(rows.map((r) => [r.id, { name: r.name, region: "경북" }]));
  it("아파트 구독(ah-1) × 같은 열쇠의 (오) 공고(ah-7) → 매칭 0", () => {
    expect(matchPairs(sub("ah-1"), ev("ah-7"), byId, makeBundleOf(rows))).toHaveLength(0);
  });
  it("(오) 구독(ah-7) × 같은 열쇠의 아파트 공고(ah-1) → 매칭 0 · 같은 (오) id 끼리는 1", () => {
    expect(matchPairs(sub("ah-7"), ev("ah-1"), byId, makeBundleOf(rows))).toHaveLength(0);
    expect(matchPairs(sub("ah-7"), ev("ah-7"), byId, makeBundleOf(rows))).toHaveLength(1);
  });
  it("대조군: 아파트끼리 같은 열쇠(ah-2 구독 × ah-1 공고)는 1", () => {
    expect(matchPairs(sub("ah-2"), ev("ah-1"), byId, makeBundleOf(rows))).toHaveLength(1);
  });
});
