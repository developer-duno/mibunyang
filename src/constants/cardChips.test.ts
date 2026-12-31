import { describe, it, expect } from "vitest";
import { buildCardChips, splitCardChips, CHIP_ORDER, GOOD_CHIP_MAX, BAD_CHIP_MAX, hasRange } from "./cardChips";
import type { CardChip } from "./cardChips";
import { NOXIOUS_PENALTY } from "@/constants/brands";
import { FIELD_META } from "@/constants/fieldMeta";
import { fmtMoveIn } from "@/lib/format";
import type { Apt } from "@/types/scoring";
import type { ScoringResult } from "@/types/components";

// 카드 칩 단일 출처 (세션 510, 재설계 PR-4).
// 이 테스트가 지키는 것은 두 가지다:
//   ① `AptCard.tsx` 에 흩어져 있던 25개 칩 조건이 **뜻을 바꾸지 않고** 옮겨졌는가
//   ② 상한을 걸어도 **정보가 사라지지 않는가** (잘린 것은 전부 hidden 으로 간다)

const NOW = "202608";

function mkRes(over: Record<string, unknown> = {}): ScoringResult {
  const cat = (total: number, extra: Record<string, unknown> = {}) => ({ total, subs: [], ...extra });
  return {
    total: 70,
    cats: {
      price: cat(70, {
        subs: [{ info: "+18.8%" }],
        fairPrice: 94500,
        deviation: 18.8,
        fairPriceScope: "complex",
        fairPriceSrc: "sale",
        fairPriceN: 5,
      }),
      location: cat(70, { subs: [{ info: "지하철 777m" }] }),
      product: cat(70),
      benefit: cat(70),
      risk: cat(70),
      future: cat(70),
      ...over,
    },
  } as unknown as ScoringResult;
}

function mkApt(over: Record<string, unknown> = {}): Apt {
  return { id: "x-1", name: "테스트단지", ...over } as unknown as Apt;
}

/** 기본 옵션 — 운영 화면과 같은 상태(로그인 + 편차 스트립 켜짐) */
const OPTS = { isLoggedIn: true, showDeviation: true, nowYm: NOW };

const build = (
  aptOver: Record<string, unknown> = {},
  res = mkRes(),
  opts: Parameters<typeof buildCardChips>[2] = OPTS
) => buildCardChips(mkApt(aptOver), res, opts);

const idsOf = (chips: readonly CardChip[]) => chips.map((c) => c.id);
const find = (chips: readonly CardChip[], id: string) => chips.find((c) => c.id === id);

/** 비교 칩 재료(엔진 점수와 같은 출처 `apt.cmp*`) — 같은 단지 매매 12건·12개월 */
const CMP = { cmpFairPrice: 78000, cmpN: 12, cmpMonths: 12, cmpAreaMode: "same_area" };

describe("buildCardChips — 늘 보이는 핵심 값(core)", () => {
  it("가격 비교·입지·안전 등급 3개는 core 층에 들어간다", () => {
    const chips = build(CMP);
    expect(find(chips, "priceCompare")?.layer).toBe("core");
    expect(find(chips, "locationInfo")?.layer).toBe("core");
    expect(find(chips, "riskGrade")?.layer).toBe("core");
  });

  it("같은 값을 두 번 쓰지 않는다 — 회색 '적정가 +18.8%' 칩은 없어졌다", () => {
    // subs[0].info 와 deviation 은 같은 숫자다(2026-08-10 실측: 값이 있는 1,525곳 전부 일치).
    const chips = build(CMP);
    expect(find(chips, "fairPrice")).toBeUndefined();
    expect(chips.filter((c) => c.id.startsWith("price"))).toHaveLength(1);
  });

  it("가격 데이터가 없으면(fairPrice=0) 판정 대신 안내 문구가 그 자리를 지킨다", () => {
    // 데이터 부재 분기만 정확히 fairPrice=0 + deviation="0.0" 을 낸다 — deviation 만 보면
    // 진짜 0% 괴리와 구분되지 않아 "적정가 수준"이라는 거짓말이 된다.
    // 세션607 보완(B1): 옛 픽스처엔 fairPriceScope 칸이 없었다 — 이제 그 꼴은 "옛 캐시"라 칩을 비운다(아래 시험).
    //   새 엔진은 데이터 부재일 때 늘 'none' 을 내므로 그 값을 넣는다(단언 자체는 그대로).
    const res = mkRes({
      price: {
        total: 70,
        subs: [{ info: "데이터 부재", detail: "시세 미수집" }],
        fairPrice: 0,
        deviation: "0.0",
        fairPriceScope: "none",
      },
    });
    const chips = build({}, res);
    expect(find(chips, "priceCompare")).toBeUndefined();
    expect(find(chips, "fairPriceDetail")?.text).toBe("시세 미수집");
    expect(find(chips, "fairPriceDetail")?.layer).toBe("core");
  });

  it("세션607 보완(B1) — 옛 점수 캐시(fairPriceScope 칸 없음)면 detail 폴백 칩도 그리지 않는다", () => {
    // 전환 직후 03:00 재계산 전의 캐시는 옛 원문(`+18.8% (±10% 적정 · …)`·시도 평균 안내)을 detail 로 들고 있다.
    const oldDetail = "+18.8% (±10% 적정 · 인근 실거래 중위가 기준)";
    const stale = mkRes({
      price: { total: 70, subs: [{ info: "+18.8%", detail: oldDetail }], fairPrice: 94500, deviation: 18.8 },
    });
    const staleChips = build({}, stale);
    expect(find(staleChips, "fairPriceDetail")).toBeUndefined();
    expect(staleChips.some((c) => c.text.includes(oldDetail))).toBe(false);
    // 같은 detail 이라도 새 캐시('none')면 기존대로 안내 칩을 둔다
    const fresh = mkRes({
      price: {
        total: 70,
        subs: [{ info: "데이터 부재", detail: "비교할 실거래가 아직 없어요 (중립 35점)" }],
        fairPrice: 0,
        deviation: "0.0",
        fairPriceScope: "none",
      },
    });
    expect(find(build({}, fresh), "fairPriceDetail")?.text).toBe("비교할 실거래가 아직 없어요 (중립 35점)");
  });

  it("괴리 0 이어도(fairPrice 있음) 칩은 같은 꼴 — 판정어 없이 비교 사실만", () => {
    const res = mkRes({
      price: { total: 70, subs: [{ info: "0.0%" }], fairPrice: 50000, deviation: 0, fairPriceScope: "complex" },
    });
    expect(find(build({ ...CMP, cmpFairPrice: 50000 }, res), "priceCompare")?.text).toBe(
      "이 단지 실거래 중앙 5억 (12건·12개월)"
    );
  });

  it("비로그인이면 안전 등급이 물음표로 가려진다 (점수 블라인드 정책)", () => {
    const chips = build({}, mkRes(), { ...OPTS, isLoggedIn: false });
    expect(find(chips, "riskGrade")?.text).toBe("안전 ?등급");
  });

  it("로그인이면 실제 등급 문자가 나온다", () => {
    const chips = build({}, mkRes({ risk: { total: 85, subs: [] } }));
    expect(find(chips, "riskGrade")?.text).toBe("안전 A등급");
  });
});

describe("buildCardChips — 실거래 비교 칩 priceCompare (세션536 · 607 · 651 W1)", () => {
  // 세션651(사장님 결정 — 공공기관 준거): 판정 칩 3종(priceCheap·priceExpensive·priceFair)을 칩 하나로.
  //   판정어("적정가·저렴·비쌈·수준")·초록/빨강·굵게·차이 % 없이 **무엇과 · 중앙값 · 건수·기간**만 적는다.
  const priceRes = (extra: Record<string, unknown>) =>
    mkRes({
      price: {
        total: 70,
        subs: [{ info: "x", detail: "비교할 실거래가 아직 없어요 (중립 35점)" }],
        fairPrice: 78000,
        deviation: 19,
        ...extra,
      },
    });

  it("같은 단지 매매면 '이 단지 실거래 중앙 X (N건·M개월)' — plain·core·굵게 없음", () => {
    const chip = find(build(CMP, priceRes({ fairPriceScope: "complex", fairPriceSrc: "sale" })), "priceCompare");
    expect(chip?.text).toBe("이 단지 실거래 중앙 7억 8,000만 (12건·12개월)");
    expect(chip?.tone).toBe("plain");
    expect(chip?.layer).toBe("core");
    expect(chip?.bold).toBeFalsy();
  });

  it("같은 단지 분양권이면 '이 단지 분양권 거래 중앙 …'", () => {
    const chips = build(CMP, priceRes({ fairPriceScope: "complex", fairPriceSrc: "presale" }));
    expect(find(chips, "priceCompare")?.text).toBe("이 단지 분양권 거래 중앙 7억 8,000만 (12건·12개월)");
  });

  it("같은 동 또래면 '같은 동 또래 실거래 중앙 …'", () => {
    const chips = build(CMP, priceRes({ fairPriceScope: "dong_peer", fairPriceSrc: "sale" }));
    expect(find(chips, "priceCompare")?.text).toBe("같은 동 또래 실거래 중앙 7억 8,000만 (12건·12개월)");
  });

  it("㎡당 환산이면 괄호에 '·㎡당 환산'", () => {
    const chips = build({ ...CMP, cmpAreaMode: "per_m2" }, priceRes({ fairPriceScope: "complex" }));
    expect(find(chips, "priceCompare")?.text).toBe("이 단지 실거래 중앙 7억 8,000만 (12건·12개월·㎡당 환산)");
  });

  it("건수·기간 칸이 없으면 괄호 토막을 뺀다(0 으로 적지 않는다)", () => {
    const chips = build({ cmpFairPrice: 78000 }, priceRes({ fairPriceScope: "complex" }));
    expect(find(chips, "priceCompare")?.text).toBe("이 단지 실거래 중앙 7억 8,000만");
  });

  it("차이 %·판정어·초록/빨강은 어떤 괴리에서도 칩에 없다 (옛 문구로 되돌리면 red)", () => {
    for (const deviation of [35, 19, 10.1, 3, 0, -3, -10.1, -40]) {
      for (const fairPriceScope of ["complex", "dong_peer"]) {
        const chips = build(CMP, priceRes({ fairPriceScope, deviation }));
        const chip = find(chips, "priceCompare");
        const tag = `${fairPriceScope} ${deviation}`;
        expect(chip, tag).toBeDefined();
        expect(chip?.text, tag).not.toMatch(/적정가|저렴|비쌈|수준|%/);
        expect(chip?.tone, tag).toBe("plain");
        for (const old of ["priceCheap", "priceExpensive", "priceFair"]) expect(find(chips, old), tag).toBeUndefined();
      }
    }
  });

  it("범위 none(또는 범위 없음 — 옛 catsCache)이면 비교 칩을 그리지 않는다", () => {
    for (const extra of [{ fairPriceScope: "none" }, {}, { fairPriceFromAreaBucket: true }]) {
      expect(find(build(CMP, priceRes(extra)), "priceCompare"), JSON.stringify(extra)).toBeUndefined();
    }
  });

  it("옛 근거 문구(평형·지역 평균·인근·면적 미상)는 어느 범위에서도 나오지 않는다", () => {
    for (const extra of [
      { fairPriceScope: "complex", fairPriceSrc: "sale" },
      { fairPriceScope: "complex", fairPriceSrc: "presale" },
      { fairPriceScope: "dong_peer" },
    ]) {
      const t = find(build({ ...CMP, area: null }, priceRes(extra)), "priceCompare")?.text ?? "";
      expect(t).not.toMatch(/비슷한 평형|지역 평균|인근|면적 미상/);
    }
  });

  // ⚠️ 뮤테이션 대상: priceBasisLabel 을 안 부르거나 범위 게이트(isJudgedScope)를 빼면 위가 red 여야 한다
  // (.claude/rules/meta/guards-must-be-mutation-tested.md).
});

describe("buildCardChips — 상태(status) 층", () => {
  it("분양 단계와 입주 예정은 상태 층이라 상한에 안 걸린다", () => {
    const chips = build({ presaleStage: "분양중", completion: "202812" });
    expect(find(chips, "presaleStage")?.layer).toBe("status");
    expect(find(chips, "moveInSoon")?.layer).toBe("status");
  });

  it("준공이 지났는데 미분양이 0이면 입주완료, 남았으면 미입주 — 둘 다 상태 층", () => {
    // 미입주를 약점으로 두면 상한 2칸을 더 급한 위험에 내주고 접힌다(운영 666곳·40.5%가 그랬다).
    // 입주 상태 세 형제는 같은 축이라 한 층에 둔다. 색만 주황으로 남긴다.
    expect(find(build({ completion: "202401", unsold: 0 }), "moveInDone")?.layer).toBe("status");
    const late = find(build({ completion: "202401", unsold: 12 }), "moveInLate");
    expect(late?.layer).toBe("status");
    expect(late?.tone).toBe("amber");
  });

  it("미분양 판정은 unsold(집 수)로 한다 — unsoldRate 가 null 이어도 미입주로 남는다", () => {
    // unsoldRate 는 100% 초과 폭발값이 null 로 무력화돼 있을 수 있다(세션 445).
    // 그 null 을 보고 판정하면 미분양 단지가 "입주완료"로 둔갑한다.
    const chips = build({ completion: "202401", unsold: 30, unsoldRate: null });
    expect(find(chips, "moveInDone")).toBeUndefined();
    expect(find(chips, "moveInLate")).toBeDefined();
  });

  it("준공이 지났는데 unsold 를 모르면(null) 입주완료·미입주 둘 다 단정하지 않고 날짜만 보여준다 (백로그 A-10 2차 E1, 세션573)", () => {
    // unsold 가 null 인데 ?? 0 으로 보면 "입주완료"로 둔갑한다(라이브 24곳 실사고).
    const chips = build({ completion: "202401", unsold: null });
    expect(find(chips, "moveInDone")).toBeUndefined();
    expect(find(chips, "moveInLate")).toBeUndefined();
    const unknown = find(chips, "moveInUnknown");
    expect(unknown).toBeDefined();
    expect(unknown?.text).toBe(fmtMoveIn("202401", undefined));
    expect(unknown?.text).not.toContain("입주완료");
    expect(unknown?.text).not.toContain("미입주");
    expect(unknown?.tone).toBe("plain");
    expect(unknown?.layer).toBe("status");
  });

  it("unsold 가 undefined(필드 자체 없음)여도 같은 미상 처리 — 0 으로 보지 않는다", () => {
    const chips = build({ completion: "202401" });
    expect(find(chips, "moveInUnknown")).toBeDefined();
    expect(find(chips, "moveInDone")).toBeUndefined();
  });

  it("세션719 — 수를 모르면 준공 날짜 칩 바로 옆에 구 합계 한 칩, 수를 알면(0 포함) 없다", () => {
    const gu = { gu: "강동구", guUnsold: 185, guUnsoldPlace: "강동구", guUnsoldMonth: "202610", completion: "202401" };
    const chips = build({ ...gu, unsold: null });
    const ids = idsOf(chips);
    expect(ids.indexOf("guUnsold")).toBe(ids.indexOf("moveInUnknown") + 1);
    expect(find(chips, "guUnsold")).toEqual({
      id: "guUnsold",
      text: "강동구 전체 미분양 185세대 (10월)",
      tone: "plain",
      layer: "status",
    });
    for (const over of [
      { unsold: 0 },
      { unsold: 7 },
      { unsold: null, unsoldListedHidden: true },
      { unsold: null, guUnsold: null },
    ])
      expect(find(build({ ...gu, ...over }), "guUnsold")).toBeUndefined();
  });

  it("미분양 미상이어도 준공이 아직 안 지났으면 입주예정 그대로(변경 없음)", () => {
    const chips = build({ completion: "209912", unsold: null });
    expect(find(chips, "moveInSoon")).toBeDefined();
    expect(find(chips, "moveInUnknown")).toBeUndefined();
  });

  // ⚠️ 뮤테이션 대상: `completionChip(fmtMoveIn(...))` 배선을 원값으로 되돌리면 red 여야 한다.
  //    함수(fmtMoveIn)만 지키고 배선을 안 지키면 껍데기 가드가 된다
  //    (.claude/rules/meta/guards-must-be-mutation-tested.md §"테스트가 실제 경로를 지나는가").
  describe("잘린 입주 시기는 네이버 원문으로 대체해 보여준다 (세션530)", () => {
    it('옛 수집 사고로 잘린 "2029 미" 대신 원문 "2029 미정" 이 칩에 찍힌다', () => {
      const chip = find(build({ completion: "2029 미", presaleMoveIn: "2029 미정" }), "moveInSoon");
      expect(chip?.text).toBe("입주예정 2029 미정");
      expect(chip?.text).not.toContain("2029 미 "); // 잘린 값이 그대로 새면 안 된다
    });

    it("정상 YYYYMM 은 원문과 어긋나도 정본을 쓴다", () => {
      // 운영 236곳이 어긋나 있다(입주예정일 연기 등) — 화면은 정본을 따른다
      const chip = find(build({ completion: "202812", presaleMoveIn: "2030-05" }), "moveInSoon");
      expect(chip?.text).toBe("입주예정 2028년 12월");
    });

    it("원문이 없으면 저장된 값을 그대로 (지어내지 않는다)", () => {
      expect(find(build({ completion: "미정" }), "moveInSoon")?.text).toBe("입주예정 미정");
    });
  });
});

describe("buildCardChips — 강점/약점 판정", () => {
  it("가격 비교 칩은 괴리 부호와 무관하게 하나만 뜨고 core 라 접히지 않는다", () => {
    for (const [deviation, fairPriceScope] of [
      [19, "complex"],
      [-12, "dong_peer"],
    ] as const) {
      const chips = build(
        CMP,
        mkRes({ price: { total: 70, subs: [{ info: "x" }], fairPrice: 78000, deviation, fairPriceScope } })
      );
      expect(chips.filter((c) => c.id.startsWith("price")).map((c) => c.id)).toEqual(["priceCompare"]);
      expect(splitCardChips(chips).core.map((c) => c.id)).toContain("priceCompare");
    }
  });

  // 세션651(사장님 결정): 전세가율 칩은 색·강약 없이 회색 사실 칩 하나 + 산식. 옛 id 셋(jeonseHigh 초록·
  //   jeonseTooHigh/jeonseLow 주황)은 없어졌다 — 전세가율이 몇 %면 좋은지 공공기관 기준이 없다(점수 곡선은 그대로).
  it("전세가율은 값과 무관하게 칩 하나 'jeonseRate' — plain·neutral (옛 강점/약점 칩으로 되돌리면 red)", () => {
    for (const v of [30, 44, 60, 72, 80, 80.1, 92, 130]) {
      const chips = build({ complexJeonseRate: v, complexJeonseN: 5, complexSaleN: 8 });
      const jeonse = chips.filter((c) => c.id.startsWith("jeonse"));
      expect(
        jeonse.map((c) => c.id),
        String(v)
      ).toEqual(["jeonseRate"]);
      expect(jeonse[0].tone, String(v)).toBe("plain");
      expect(jeonse[0].layer, String(v)).toBe("neutral");
      expect(jeonse[0].text, String(v)).toBe(`전세가율 ${v}% · 전세 가운데값 ÷ 매매 가운데값 (전세 5건 · 매매 8건)`);
    }
  });

  it("전세가율 건수 칸이 없으면 비율만", () => {
    expect(find(build({ complexJeonseRate: 72 }), "jeonseRate")?.text).toBe("전세가율 72%");
  });

  // 세션609 라 — 칩 소스는 같은 단지 전세가율(complexJeonseRate). 없으면 칩이 없다(옛 구 jeonseRate 로 대신하지 않는다).
  it("전세가율 칩 소스 = complexJeonseRate — 있음/없음/옛 jeonseRate 만 있음", () => {
    const ids = (chips: ReturnType<typeof build>) => chips.map((c) => c.id).filter((id) => id.startsWith("jeonse"));
    expect(ids(build({ complexJeonseRate: null }))).toEqual([]);
    expect(ids(build({ jeonseRate: 72 }))).toEqual([]);
    expect(ids(build({ jeonseRate: 92, complexJeonseRate: 60 }))).toEqual(["jeonseRate"]);
  });

  it("옛 전세가율 칩 id 는 순서표에도 없다", () => {
    for (const id of ["jeonseHigh", "jeonseTooHigh", "jeonseLow"]) expect(CHIP_ORDER[id]).toBeUndefined();
  });

  it("주차는 1.5 이상 강점 / 1 미만 약점 / 사이는 회색", () => {
    expect(find(build({ parkingRatio: 1.6 }), "parkingHigh")?.layer).toBe("good");
    expect(find(build({ parkingRatio: 0.8 }), "parkingLow")?.layer).toBe("bad");
    expect(find(build({ parkingRatio: 1.2 }), "parking")?.layer).toBe("neutral");
  });

  it("전용률 80 이상만 강점, 미만은 회색", () => {
    expect(find(build({ exclusiveRatio: 82 }), "exclusiveHigh")?.layer).toBe("good");
    expect(find(build({ exclusiveRatio: 77 }), "exclusiveRatio")?.layer).toBe("neutral");
  });

  // 세션 — 전용률 0% 는 물리적으로 불가능한 sentinel(미수집, fieldMeta.ts exclusiveRatio 와 같은
  // 경계). 0 이 그대로 새면 "전용률 0%" 회색칩이 뜬다. ⚠️ 뮤테이션 대상: `exclRatio > 0` 가드를
  // 지우면 이 테스트가 red 여야 한다.
  it("전용률 0 은 미수집 sentinel — 칩 자체가 뜨지 않는다", () => {
    const chips = build({ exclusiveRatio: 0 });
    expect(find(chips, "exclusiveRatio")).toBeUndefined();
    expect(find(chips, "exclusiveHigh")).toBeUndefined();
  });

  it("초등 도보 5분 이내만 강점, 6분부터는 회색", () => {
    expect(find(build({ naverSchoolWalkMin: 4 }), "schoolWalkNear")?.layer).toBe("good");
    expect(find(build({ naverSchoolWalkMin: 9 }), "schoolWalk")?.layer).toBe("neutral");
  });

  it("북쪽 계열 향만 약점 — 남향·동향은 칩 자체가 없다", () => {
    expect(find(build({ primaryDirection: "북동향" }), "northFacing")?.layer).toBe("bad");
    expect(find(build({ primaryDirection: "남향" }), "northFacing")).toBeUndefined();
    expect(find(build({ primaryDirection: "동향" }), "northFacing")).toBeUndefined();
  });

  // 세션524 — 게이트가 C → D 로 옮겨졌다. 상대 척도에서 C 는 39.8%(흔한 중간)이고
  // 바닥은 D(9.6%)다. C 에 칩이 붙으면 열 곳 중 네 곳이 경고를 달아 경고가 소음이 된다.
  it("학군은 D 만 약점 — A·B·C 는 칩이 없다", () => {
    expect(find(build({ schoolGrade: "D" }), "schoolLow")).toBeDefined();
    expect(find(build({ schoolGrade: "D" }), "schoolLow")?.text).toBe("학군 D");
    for (const g of ["A", "B", "C"]) expect(find(build({ schoolGrade: g }), "schoolLow")).toBeUndefined();
    // 옛 게이트로 되돌리면 C 가 칩을 만든다 — 그 회귀를 여기서 잡는다.
    expect(find(build({ schoolGrade: "C" }), "schoolC")).toBeUndefined();
  });

  // 세션592 사장님 결정: 등급은 부채비율 계산값이라 글자를 부채비율 숫자로. 뜨는 곳은 옛 "등급이 A- 밖" =
  //   부채비율 150% 초과와 같다(정적 사본 332곳 같음). 경계는 점수표 `BUILDER_DEBT_TIERS[0].max`.
  describe("시공사 부채비율 칩 (옛 '시공사 신용', 세션592)", () => {
    it("150% 초과일 때만 빨강 약점 — 경계 150 은 칩 없음, 150.1 은 칩", () => {
      expect(find(build({ builderDebtRatio: 150 }), "builderCredit")).toBeUndefined();
      expect(find(build({ builderDebtRatio: 100 }), "builderCredit")).toBeUndefined();
      const c = find(build({ builderDebtRatio: 150.1 }), "builderCredit");
      expect(c).toMatchObject({ text: "시공사 부채비율 150.1%", tone: "red", layer: "bad" });
    });

    it("글자 = '시공사 부채비율 {값}' — 값 형식은 분양 탭 눈금(FIELD_META.builderDebtRatio.fmt)과 같다", () => {
      for (const v of [277.7, 157.6, 551, 200]) {
        expect(find(build({ builderDebtRatio: v }), "builderCredit")?.text).toBe(
          `시공사 부채비율 ${FIELD_META.builderDebtRatio.fmt(v)}`
        );
      }
    });

    it("등급 글자(A·BBB·CCC)는 칩에 안 나오고, 등급만 있고 부채비율이 없으면 칩이 없다", () => {
      expect(find(build({ builderCreditGrade: "CCC" }), "builderCredit")).toBeUndefined();
      const c = find(build({ builderCreditGrade: "B", builderDebtRatio: 277.7 }), "builderCredit");
      expect(c?.text).not.toMatch(/\b(A|A-|BBB|BB|B|CCC)\b/);
    });

    it("부채비율 미수집(null·폴백 표식)이면 칩이 없다", () => {
      expect(find(build({ builderDebtRatio: null }), "builderCredit")).toBeUndefined();
      expect(find(build({ builderDebtRatio: 400, _fallbackBuilderDebt: true }), "builderCredit")).toBeUndefined();
    });
    // 세션676 PR-C(👤 D6): 공동 시공이면 이 숫자는 대표사 한 곳의 값 → 「대표사 부채비율」. 혼자면 그대로.
    it("공동 시공(builder 「대표사 외 N」)이면 '대표사 부채비율 {값}%' · 혼자·꼬리 다른 꼴이면 '시공사 부채비율'", () => {
      expect(find(build({ builder: "현대건설 외 2", builderDebtRatio: 210 }), "builderCredit")?.text).toBe(
        "대표사 부채비율 210%"
      );
      expect(find(build({ builder: "현대건설", builderDebtRatio: 210 }), "builderCredit")?.text).toBe(
        "시공사 부채비율 210%"
      );
      expect(find(build({ builder: "지에스건설(주) 등", builderDebtRatio: 210 }), "builderCredit")?.text).toBe(
        "시공사 부채비율 210%"
      );
      expect(find(build({ builder: null, builderDebtRatio: 210 }), "builderCredit")?.text).toBe("시공사 부채비율 210%");
    });
    // 세션677 👤 D8: 공고 꼬리가 「등」「컨소시엄」(수 모름)이면 VIEW 「GS건설 외」 — 여럿이 지은 것이라 대표사 글자
    it("「GS건설 외」(숫자 없음)도 '대표사 부채비율 {값}%'", () => {
      expect(find(build({ builder: "GS건설 외", builderDebtRatio: 210 }), "builderCredit")?.text).toBe(
        "대표사 부채비율 210%"
      );
    });
  });

  it("DSR 통과는 true 일 때만 — false·null 은 칩이 없다", () => {
    expect(find(build({ dsr40pass: true }), "dsrPass")).toBeDefined();
    expect(find(build({ dsr40pass: false }), "dsrPass")).toBeUndefined();
    expect(find(build({ dsr40pass: null }), "dsrPass")).toBeUndefined();
  });
});

describe("buildCardChips — 상호배타 규칙", () => {
  // 세션539 A-3②: 예전엔 거리(>1000m)만 보고 "안심"을 판정해, 감점 대상 시설(NOXIOUS_PENALTY)이
  // 있어도 1km 밖이면 초록 "안심" 칩을 달았다. 그런데 감점은 거리와 무관하게 계속된다
  // (scoreLocation.ts:135-139 — 500m 이상이면 반감될 뿐 0이 되지 않는다). 감점 대상이 하나라도
  // 있으면 거리와 무관하게 "안심"을 달지 않는다 — 감점 없는 시설만 멀면 안심이다.
  it("혐오시설: 감점 대상이 없고 1km 밖이면 안심 — 감점 대상이 있으면 거리와 무관하게 경고", () => {
    // 감점 없는 시설(공장)은 멀면 안심(강점), 가까우면 회색 사실 칩(경고 아님)
    const safe = build({ noxious: ["공장"], noxiousDist: 1500 });
    expect(idsOf(safe)).toContain("noxiousSafe");
    expect(idsOf(safe)).not.toContain("noxiousNear");

    // 감점 있는 시설(소각장)은 1km 밖이라도 안심이 아니다 — 감점이 반감될 뿐 사라지지 않는다
    const farPenalized = build({ noxious: ["소각장"], noxiousDist: 1500 });
    expect(idsOf(farPenalized)).not.toContain("noxiousSafe");
    expect(idsOf(farPenalized)).toContain("noxiousNear");

    const near = build({ noxious: ["소각장"], noxiousDist: 300 });
    expect(idsOf(near)).toContain("noxiousNear");
    expect(idsOf(near)).not.toContain("noxiousSafe");
  });

  // 세션539 실측 재현 — 신진주역세권 데시앙(noxious=["장례식장","고압선","공장"], noxiousDist=1197)이
  // 고압선(감점 대상) 감점을 실제로 받으면서 초록 "혐오시설 안심(1km+)" 강점 칩을 달고 있었다.
  it("감점 없는 시설과 섞여 있어도 감점 대상이 하나면 안심 칩을 달지 않는다 (세션539 실측 재현)", () => {
    const mixed = build({ noxious: ["장례식장", "고압선", "공장"], noxiousDist: 1197 });
    expect(idsOf(mixed)).not.toContain("noxiousSafe");
    expect(idsOf(mixed)).toContain("noxiousNear");
  });

  // 세션510 ①-2: 빨간 경고는 **점수를 깎는 시설**에만 붙인다.
  // 옛 카드는 무엇이든 하나만 잡히면 빨강이었는데, 실측 1,119곳 중 감점을 받는 건 56곳(5.0%)뿐이라
  // 나머지 1,063곳에서 화면과 점수가 서로 다른 말을 하고 있었다.
  describe("혐오시설 경고는 점수를 깎는 것만 빨강 (세션510)", () => {
    it("감점 있는 시설(소각장·화장장·교도소)이면 빨간 약점", () => {
      const c = find(build({ noxious: ["소각장"], noxiousDist: 300 }), "noxiousNear");
      expect(c?.tone).toBe("red");
      expect(c?.layer).toBe("bad");
    });

    it("감점 없는 시설(공장·장례식장)이면 회색 사실 칩 — 정보는 지우지 않는다", () => {
      const c = find(build({ noxious: ["공장", "장례식장"], noxiousDist: 300 }), "noxiousFact");
      expect(c?.tone).toBe("plain");
      expect(c?.layer).toBe("neutral");
      // 뭉뚱그린 "혐오시설 2건" 대신 실제 이름을 적는다
      expect(c?.text).toBe("공장·장례식장");
      expect(find(build({ noxious: ["공장"], noxiousDist: 300 }), "noxiousNear")).toBeUndefined();
    });

    it("섞여 있으면 감점 있는 쪽을 앞세워 빨강으로", () => {
      const c = find(build({ noxious: ["공장", "소각장", "장례식장"], noxiousDist: 300 }), "noxiousNear");
      expect(c?.tone).toBe("red");
      expect(c?.text).toBe("소각장 등 3곳");
    });

    it("셋 이상 회색이면 '외 N' 으로 줄인다", () => {
      const c = find(build({ noxious: ["공장", "장례식장", "축산시설", "매립지"], noxiousDist: 300 }), "noxiousFact");
      expect(c?.text).toBe("공장·장례식장 외 2");
    });

    it("판정 근거는 점수 쪽 표를 그대로 읽는다 — 화면이 목록을 따로 들지 않는다", () => {
      // 이 단언이 red 가 되면 화면과 점수가 갈라진 것이다.
      for (const k of Object.keys(NOXIOUS_PENALTY)) {
        expect(find(build({ noxious: [k], noxiousDist: 300 }), "noxiousNear")?.tone).toBe("red");
      }
    });
  });

  it("혐오시설 목록이 비면 안심도 경고도 안 뜬다", () => {
    const chips = build({ noxious: [], noxiousDist: 1500 });
    expect(idsOf(chips)).not.toContain("noxiousSafe");
    expect(idsOf(chips)).not.toContain("noxiousNear");
  });

  it("치안: 5등급 위험 / 4등급 주의 / 3등급 무표시 / 2등급 이하 우수", () => {
    expect(idsOf(build({ crimeSafetyGrade: 5 }))).toContain("crimeDanger");
    expect(idsOf(build({ crimeSafetyGrade: 4 }))).toContain("crimeCaution");
    const mid = idsOf(build({ crimeSafetyGrade: 3 }));
    expect(mid).not.toContain("crimeDanger");
    expect(mid).not.toContain("crimeCaution");
    expect(mid).not.toContain("crimeGood");
    expect(idsOf(build({ crimeSafetyGrade: 2 }))).toContain("crimeGood");
  });
});

describe("buildCardChips — 편차 스트립과 겹치지 않게", () => {
  it("스트립이 떠 있으면 역세권 칩을 만들지 않는다 (같은 정보 두 번 금지)", () => {
    const chips = build({ subwayDist: 400, subwayName: "아라역" }, mkRes(), { ...OPTS, showDeviation: true });
    expect(idsOf(chips)).not.toContain("subwayNear");
    expect(idsOf(chips)).not.toContain("subwayDist");
  });

  it("스트립이 꺼져 있으면 역세권 칩이 살아난다", () => {
    const opts = { ...OPTS, showDeviation: false };
    expect(find(build({ subwayDist: 400, subwayName: "아라역" }, mkRes(), opts), "subwayNear")?.text).toBe(
      "아라역 400m 역세권"
    );
    expect(find(build({ subwayDist: 1200 }, mkRes(), opts), "subwayDist")?.layer).toBe("neutral");
  });

  it("센티널(9000 이상)은 거리 칩을 만들지 않는다", () => {
    const chips = build({ subwayDist: 9999 }, mkRes(), { ...OPTS, showDeviation: false });
    expect(idsOf(chips)).not.toContain("subwayDist");
    expect(idsOf(chips)).not.toContain("subwayNear");
  });
});

describe("buildCardChips — 교통호재는 가까울 때만", () => {
  it("2km 이내만 뜬다 — 멀거나 '없음'이면 안 뜬다", () => {
    expect(find(build({ transitDev: "GTX-B 인천대입구역", devDist: 1.2 }), "transitDev")?.text).toBe(
      "🚆 GTX-B 인천대입구역"
    );
    expect(idsOf(build({ transitDev: "GTX-B 인천대입구역", devDist: 5 }))).not.toContain("transitDev");
    expect(idsOf(build({ transitDev: "없음", devDist: 1 }))).not.toContain("transitDev");
  });
});

// 좌표 자리표시 의심(세션568) — 좌표로 잰 값(지하철·교통호재·혐오시설)으로 틀린 강점/약점을
// 주장하지 않는다. ⚠️ 뮤테이션 대상: cardChips.ts 의 `!coordUnknown &&` 를 지우면 아래가 전부 red.
describe("buildCardChips — coordShared=true 면 좌표 파생 칩을 만들지 않는다 (세션568)", () => {
  it("역세권 칩을 만들지 않는다 (편차 스트립 꺼진 상태에서도)", () => {
    const opts = { ...OPTS, showDeviation: false };
    const chips = build({ coordShared: true, subwayDist: 400, subwayName: "아라역" }, mkRes(), opts);
    expect(idsOf(chips)).not.toContain("subwayNear");
    expect(idsOf(chips)).not.toContain("subwayDist");
    // 대조군 — coordShared 만 빼면 정상적으로 칩이 뜬다(칩 자체가 사라진 게 아니라 조건 때문임을 확인)
    const control = build({ coordShared: false, subwayDist: 400, subwayName: "아라역" }, mkRes(), opts);
    expect(idsOf(control)).toContain("subwayNear");
  });

  it("교통호재 칩을 만들지 않는다", () => {
    const chips = build({ coordShared: true, transitDev: "GTX-B 인천대입구역", devDist: 1.2 });
    expect(idsOf(chips)).not.toContain("transitDev");
    const control = build({ coordShared: false, transitDev: "GTX-B 인천대입구역", devDist: 1.2 });
    expect(idsOf(control)).toContain("transitDev");
  });

  it("혐오시설 안심·경고 칩을 만들지 않는다", () => {
    // "공장"은 NOXIOUS_PENALTY 미등재(감점 0) — noxiousSafe 판정 조건(penalized.length===0)을
    // 충족시켜 "안심" 대조군을 만들 수 있다.
    const safe = build({ coordShared: true, noxious: ["공장"], noxiousDist: 2000 });
    expect(idsOf(safe)).not.toContain("noxiousSafe");
    const near = build({ coordShared: true, noxious: ["소각장"], noxiousDist: 100 });
    expect(idsOf(near)).not.toContain("noxiousNear");
    expect(idsOf(near)).not.toContain("noxiousFact");
    // 대조군 — coordShared 만 빼면 정상적으로 칩이 뜬다
    expect(idsOf(build({ coordShared: false, noxious: ["공장"], noxiousDist: 2000 }))).toContain("noxiousSafe");
  });

  // 보완(사장님 지적, 세션568-2) — 학군도 1km 반경 학교 목록(좌표 기반)이라 같은 원칙.
  it("학교 관련 칩(초등도보·학군D)을 만들지 않는다", () => {
    const walk = build({ coordShared: true, naverSchoolWalkMin: 3 });
    expect(idsOf(walk)).not.toContain("schoolWalkNear");
    expect(idsOf(walk)).not.toContain("schoolWalk");
    const low = build({ coordShared: true, schoolGrade: "D" });
    expect(idsOf(low)).not.toContain("schoolLow");
    // 대조군 — coordShared 만 빼면 정상적으로 칩이 뜬다
    expect(idsOf(build({ coordShared: false, naverSchoolWalkMin: 3 }))).toContain("schoolWalkNear");
    expect(idsOf(build({ coordShared: false, schoolGrade: "D" }))).toContain("schoolLow");
  });
});

describe("buildCardChips — 청약 경쟁률", () => {
  it("청약 진행/예정 단계 + 경쟁률 양수일 때만 뜬다 (미분양 단계 제외)", () => {
    expect(idsOf(build({ presaleStage: "분양중", competitionRate: 8.6 }))).toContain("competition");
    expect(idsOf(build({ presaleStage: "미분양", competitionRate: 8.6 }))).not.toContain("competition");
    expect(idsOf(build({ presaleStage: "분양중", competitionRate: 0 }))).not.toContain("competition");
  });
});

describe("buildCardChips — 추가 모집은 청약홈(ah-) 단지만", () => {
  it("ah- 로 시작하는 id 만 — 다른 출처는 0 의 뜻이 '정보 없음'이라 판단 불가", () => {
    expect(idsOf(buildCardChips(mkApt({ id: "ah-9", unsoldEventCount: 2 }), mkRes(), OPTS))).toContain("unsoldEvent");
    expect(idsOf(buildCardChips(mkApt({ id: "nv-9", unsoldEventCount: 2 }), mkRes(), OPTS))).not.toContain(
      "unsoldEvent"
    );
  });
});

// 👤 12-31 「미분양률을 빼기」 — 비율이 얼마든 칩을 만들지 않는다
describe("buildCardChips — 미분양률 칩은 없다", () => {
  it.each([30, 45, 100, 818.2])("비율 %s%% 여도 비율이 없을 때와 칩이 똑같다", (unsoldRate) => {
    const apt = { completion: "202401", unsold: 30, unsoldSource: "applyhome" };
    const chips = build({ ...apt, unsoldRate });
    expect(chips).toEqual(build({ ...apt, unsoldRate: null }));
    expect(chips.filter((c) => /미분양.*%/.test(c.text))).toEqual([]);
  });
});

// 세션689 PR-3(설계서 govlist §6 · 👤 Q4·Q7) — 지자체 명단 등재·수 비공개 칩
describe("buildCardChips — 명단 등재·수 비공개 칩 (세션689)", () => {
  const HIDDEN = { id: "ah-2025910146", region: "대구", unsold: null, unsoldRate: null, unsoldSource: "govlist" };
  it("VIEW unsoldListedHidden 이 참이면 주황 약점 칩 하나 — 「미분양 수 비공개 · 대구시 9월 명단」", () => {
    const chips = build({ ...HIDDEN, unsoldListedHidden: true, unsoldListedAsOf: "2026-09-30" });
    expect(chips.filter((c) => c.id === "unsoldListedHidden")).toEqual([
      { id: "unsoldListedHidden", text: "미분양 수 비공개 · 대구시 9월 명단", tone: "amber", layer: "bad" },
    ]);
  });
  it("칸이 없거나 false 면 칩 없음(운영 DB 적용 전 화면 그대로)", () => {
    for (const v of [undefined, null, false, "true"])
      expect(idsOf(build({ ...HIDDEN, unsoldListedHidden: v }))).not.toContain("unsoldListedHidden");
  });
  it("상태 칩은 손대지 않는다 — 준공 지난 비공개 단지는 날짜만(moveInUnknown)", () => {
    const st = build({
      ...HIDDEN,
      unsoldListedHidden: true,
      unsoldListedAsOf: "2026-09-30",
      completion: "202601",
    }).filter((c) => c.layer === "status");
    expect(st.map((c) => [c.id, c.text])).toEqual([["moveInUnknown", "2026년 01월"]]);
  });
  it("순서 = 계급 3(감점 0) 안 — 복도식 뒤 · LPG·추가 모집 앞(👤 Q4)", () => {
    expect(CHIP_ORDER.unsoldListedHidden).toBeGreaterThan(CHIP_ORDER.corridor);
    expect(CHIP_ORDER.unsoldListedHidden).toBeGreaterThan(CHIP_ORDER.noxiousNear); // 계급 2 보다 뒤
    expect(CHIP_ORDER.unsoldListedHidden).toBeLessThan(CHIP_ORDER.heatLpg);
    expect(CHIP_ORDER.unsoldListedHidden).toBeLessThan(CHIP_ORDER.unsoldEvent);
  });
  it("두류 꼴 — 약점 2칸이 차면 「추가 모집」이 접힘으로 밀린다(목업과 같음 · 지우지 않음)", () => {
    const s = splitCardChips(
      build({
        ...HIDDEN,
        unsoldListedHidden: true,
        unsoldListedAsOf: "2026-09-30",
        unsoldEventCount: 2,
        heatFuel: "LPG",
      })
    );
    expect(s.bad.map((c) => c.id)).toEqual(["unsoldListedHidden", "heatLpg"]);
    expect(s.hidden.map((c) => c.id)).toContain("unsoldEvent");
  });
});

// 비율 칩을 뺀 자리(세션722) — 「미분양많은순」으로 세워도 카드에 그 수가 없던 것
describe("buildCardChips — 확인된 세대수 칩", () => {
  const chipOf = (over: Record<string, unknown>) => find(build(over), "unsoldCount");
  it("청약홈은 「추가 모집」, 명단은 「미분양」 — 빨간 약점 칩 하나(출처·달은 상세에만)", () => {
    expect(chipOf({ unsold: 1187, unsoldSource: "applyhome", unsoldNoticeAsOf: "2026-09-22" })).toEqual({
      id: "unsoldCount",
      text: "추가 모집 1,187세대",
      tone: "red",
      layer: "bad",
    });
    expect(chipOf({ unsold: 25, unsoldSource: "govlist" })?.text).toBe("미분양 25세대");
  });
  it.each([
    ["청약홈 0", { unsold: 0, unsoldSource: "applyhome" }],
    ["완판 확인", { unsold: 0, unsoldSource: null }],
    ["모름", { unsold: null }],
    ["추정", { unsold: 900, unsoldSource: "kosis" }],
    ["출처를 모르는 수", { unsold: 12 }],
    ["명단 비공개", { unsold: null, unsoldSource: "govlist", unsoldListedHidden: true }],
  ])("%s — 칩 없음", (_name, over) => {
    expect(chipOf(over)).toBeUndefined();
  });
  it("다른 약점이 상한만큼 있어도 접히지 않는다 — 시공사 부채비율·치안보다 앞", () => {
    const bad = (id: string): CardChip => ({ id, text: id, tone: "red", layer: "bad" });
    const s = splitCardChips(["crimeDanger", "builderCredit", "unsoldCount"].map(bad));
    expect(idsOf(s.bad)).toEqual(["unsoldCount", "builderCredit"]);
  });
  it("스위치를 끄면 이 칩만 통째로 빠진다", () => {
    const over = { unsold: 187, unsoldSource: "applyhome", heatFuel: "LPG" };
    const off = build(over, mkRes(), { ...OPTS, showUnsoldCount: false });
    expect(off).toEqual(build(over).filter((c) => c.id !== "unsoldCount"));
    expect(idsOf(build(over))).toContain("unsoldCount");
  });
  it("「추가 모집 N세대」가 뜨면 「추가 모집」 칩은 없다 — 명단 수·수 모름·스위치 끔이면 그대로 나온다", () => {
    const ids = (over: Record<string, unknown>, opts = {}) =>
      idsOf(build({ id: "ah-9", unsoldEventCount: 2, ...over }, mkRes(), { ...OPTS, ...opts })).filter((id) =>
        ["unsoldCount", "unsoldEvent"].includes(id)
      );
    const recruit = { unsold: 187, unsoldSource: "applyhome" };
    expect(ids(recruit)).toEqual(["unsoldCount"]);
    expect(ids(recruit, { showUnsoldCount: false })).toEqual(["unsoldEvent"]);
    expect(ids({ unsold: 25, unsoldSource: "govlist" })).toEqual(["unsoldCount", "unsoldEvent"]);
    expect(ids({ unsold: 0, unsoldSource: "applyhome" })).toEqual(["unsoldEvent"]);
    expect(ids({ unsold: null, unsoldSource: null })).toEqual(["unsoldEvent"]);
  });
  it("구 합계 칩과 한 카드에 같이 뜨지 않는다 — 수를 알면 단지 수, 모르면 구 합계", () => {
    const gu = { guUnsold: 185, guUnsoldPlace: "강동구", guUnsoldMonth: "202610", unsoldSource: "applyhome" };
    const both = (over: Record<string, unknown>) =>
      idsOf(build({ ...gu, ...over })).filter((id) => id === "unsoldCount" || id === "guUnsold");
    expect(both({ unsold: 187 })).toEqual(["unsoldCount"]);
    expect(both({ unsold: null, unsoldSource: null })).toEqual(["guUnsold"]);
  });
});

describe("splitCardChips — 상한을 걸어도 정보가 사라지지 않는다", () => {
  const many = build({
    // 강점 3개 (+ 전세가율은 세션651 부터 회색 사실 칩)
    complexJeonseRate: 75,
    parkingRatio: 1.8,
    exclusiveRatio: 85,
    dsr40pass: true,
    // 약점 4개
    corridorType: "복도식",
    heatFuel: "LPG",
    schoolGrade: "D",
    primaryDirection: "북향",
    // 회색 1개 + 상태 1개
    naverSchoolWalkMin: 12,
    presaleStage: "분양중",
  });

  it("강점·약점은 상한만큼만 보인다", () => {
    const s = splitCardChips(many);
    expect(s.good).toHaveLength(GOOD_CHIP_MAX);
    expect(s.bad).toHaveLength(BAD_CHIP_MAX);
  });

  it("보이는 것 + 접힌 것 = 전체. 하나도 안 사라진다", () => {
    const s = splitCardChips(many);
    const shown = [...s.status, ...s.core, ...s.good, ...s.bad];
    expect([...shown, ...s.hidden]).toHaveLength(many.length);
    // 같은 칩이 두 곳에 동시에 들어가지도 않는다
    const allIds = [...shown, ...s.hidden].map((c) => c.id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("회색 정보는 전부 접힌다 — 보이는 쪽에 neutral 이 남으면 안 된다", () => {
    const s = splitCardChips(many);
    const shown = [...s.status, ...s.core, ...s.good, ...s.bad];
    expect(shown.filter((c) => c.layer === "neutral")).toHaveLength(0);
    expect(s.hidden.some((c) => c.id === "schoolWalk")).toBe(true);
  });

  it("상태·핵심 값은 상한 밖이라 잘리지 않는다", () => {
    const s = splitCardChips(many);
    // 순서 고정: 가격 → 입지 → 안전. 카드 30장을 훑을 때 자리가 안 바뀌어야 학습된다
    expect(s.core.map((c) => c.id)).toEqual(["priceCompare", "locationInfo", "riskGrade"]);
    expect(s.status.map((c) => c.id)).toContain("presaleStage");
    expect(s.hidden.some((c) => c.layer === "core" || c.layer === "status")).toBe(false);
  });
});

describe("splitCardChips — 강점이 모자라도 빈칸을 만들지 않는다", () => {
  it("강점 0개면 good 은 빈 배열 (837곳·50.9% 가 강점 2개 미만, 2026-08-10 n=1,646)", () => {
    const s = splitCardChips(build({ corridorType: "복도식" }));
    expect(s.good).toHaveLength(0);
    expect(s.bad.length).toBeGreaterThan(0);
  });

  it("강점 1개면 1개만 — 회색으로 메우지 않는다", () => {
    const s = splitCardChips(build({ dsr40pass: true, naverSchoolWalkMin: 12 }));
    expect(s.good.map((c) => c.id)).toEqual(["dsrPass"]);
  });
});

describe("splitCardChips — 흔한 경고가 진짜 위험을 밀어내지 않는다", () => {
  it("점수를 실제로 깎는 약점이, 엔진에 연결도 안 된 약점보다 먼저 보인다", () => {
    // 복도식·LPG난방은 scoring/ 어디에도 등장하지 않는다(감점 0). 흔하기로는 LPG(18.1%)가
    // 시공사 부채비율(15.3%)과 비슷하지만, 점수를 깎는 쪽이 먼저다.
    const s = splitCardChips(
      build({ builderDebtRatio: 171.9, crimeSafetyGrade: 5, corridorType: "복도식", heatFuel: "LPG" })
    );
    expect(s.bad.map((c) => c.id)).toEqual(["builderCredit", "crimeDanger"]);
    expect(s.hidden.map((c) => c.id)).toEqual(expect.arrayContaining(["corridor", "heatLpg"]));
  });

  it("감점 2위인 학군D 가, 흔하기만 한 혐오시설·추가모집보다 먼저 보인다", () => {
    // 혐오시설은 56.7% 가 다는데 감점은 −0.12, 추가모집은 47.0% 인데 감점 0 이다.
    // 학군D 는 9.6% 뿐이지만 감점 −3.43 으로 2위다. 흔한 것이 치명적인 것을 밀어내면 안 된다.
    const s = splitCardChips(
      buildCardChips(
        mkApt({
          id: "ah-3",
          schoolGrade: "D",
          noxious: ["소각장"], // 감점 있는 시설이라야 빨간 약점으로 잡힌다(세션510 ①-2)
          noxiousDist: 300,
          unsoldEventCount: 4,
          crimeSafetyGrade: 4,
        }),
        mkRes(),
        OPTS
      )
    );
    expect(s.bad.map((c) => c.id)[0]).toBe("schoolLow");
    expect(s.hidden.map((c) => c.id)).toEqual(expect.arrayContaining(["noxiousNear", "unsoldEvent"]));
  });

  it("치안위험이 치안주의보다 앞선다 (같은 축의 더 심한 쪽)", () => {
    expect(CHIP_ORDER.crimeDanger).toBeLessThan(CHIP_ORDER.crimeCaution);
  });

  it("돈으로 환산되는 강점(할인·교통호재)이 취향 강점(전용률)보다 앞선다 — 전세가율은 회색이라 접힌다", () => {
    const s = splitCardChips(
      build({ discountPct: 5, exclusiveRatio: 88, complexJeonseRate: 75, transitDev: "GTX-A 동탄역", devDist: 1 })
    );
    expect(s.good.map((c) => c.id)).toEqual(["discount", "transitDev"]);
    expect(s.hidden.map((c) => c.id)).toEqual(expect.arrayContaining(["jeonseRate", "exclusiveHigh"]));
  });

  it("순서표에 없는 칩도 떨어지지 않는다 — 맨 뒤로 갈 뿐", () => {
    const unknown: CardChip[] = [
      { id: "존재하지않는칩", text: "x", tone: "green", layer: "good" },
      { id: "discount", text: "할인 5%", tone: "green", layer: "good" },
      { id: "또다른미등록", text: "y", tone: "green", layer: "good" },
    ];
    const s = splitCardChips(unknown);
    expect(s.good.map((c) => c.id)).toEqual(["discount", "존재하지않는칩"]);
    expect(s.hidden.map((c) => c.id)).toEqual(["또다른미등록"]);
  });
});

describe("CHIP_ORDER — 순서표 자체의 건전성", () => {
  it("순서 값이 중복되지 않는다 (중복이면 정렬이 입력 순서에 기대게 된다)", () => {
    const vals = Object.values(CHIP_ORDER);
    expect(new Set(vals).size).toBe(vals.length);
  });

  it("약점은 전부 강점보다 앞 번호다 (두 무리가 섞이면 순서표를 읽기 어려워진다)", () => {
    const bads = ["builderCredit", "crimeDanger", "noxiousNear", "corridor", "northFacing"];
    const goods = ["discount", "transitDev", "dsrPass", "crimeGood", "exclusiveHigh"];
    for (const k of [...bads, ...goods]) expect(CHIP_ORDER[k], `${k} 가 순서표에 없다`).toBeTypeOf("number");
    const worstBad = Math.max(...bads.map((k) => CHIP_ORDER[k]));
    const bestGood = Math.min(...goods.map((k) => CHIP_ORDER[k]));
    expect(worstBad).toBeLessThan(bestGood);
  });

  it("순서표의 모든 키가 실제로 만들어지는 칩 id 다 (오타·삭제된 칩이 남지 않게)", () => {
    // 이 가드가 없으면 칩을 지우거나 이름을 바꿔도 순서표에 유령 키가 남고,
    // 그 키를 쓰는 테스트는 undefined 를 비교하며 조용히 통과한다.
    const everyId = new Set<string>();
    const variants: Array<Record<string, unknown>> = [
      { discountPct: 5, complexJeonseRate: 75, parkingRatio: 1.8, exclusiveRatio: 88, naverSchoolWalkMin: 3 },
      { complexJeonseRate: 40, parkingRatio: 0.7, exclusiveRatio: 60, naverSchoolWalkMin: 20 },
      { complexJeonseRate: 92 },
      { corridorType: "복도식", heatFuel: "LPG", schoolGrade: "D", primaryDirection: "북향" },
      { builderDebtRatio: 171.9, crimeSafetyGrade: 5 },
      { crimeSafetyGrade: 4 },
      { crimeSafetyGrade: 1, noxious: ["장례식장"], noxiousDist: 1500, dsr40pass: true },
      { noxious: ["소각장"], noxiousDist: 200, id: "ah-1", unsoldEventCount: 3 },
      { region: "대구", unsoldListedHidden: true, unsoldListedAsOf: "2026-09-30" }, // 세션689 명단 비공개
      { unsold: 187, unsoldSource: "applyhome" },
      { noxious: ["공장"], noxiousDist: 200 }, // 감점 없는 쪽(noxiousFact) 도 만들어지는지
      { transitDev: "GTX-A 동탄역", devDist: 1, presaleStage: "분양중", competitionRate: 9 },
      { subwayDist: 300, subwayName: "아라역" },
      { subwayDist: 2000 },
    ];
    for (const v of variants) {
      for (const showDeviation of [true, false]) {
        for (const c of buildCardChips(mkApt(v), mkRes(), { ...OPTS, showDeviation })) everyId.add(c.id);
      }
    }
    for (const k of Object.keys(CHIP_ORDER)) expect(everyId, `순서표의 '${k}' 를 만드는 칩이 없다`).toContain(k);
  });
});

// 세션661(사장님 결정 ② 「범위로」 · 설계서 v2 §4-2) — 범위가 있으면 중앙값 대신 최저~최고
describe("buildCardChips — 실거래 범위 칩 (세션661)", () => {
  const priceRes = (extra: Record<string, unknown> = {}) =>
    mkRes({
      price: {
        total: 70,
        subs: [{ info: "x" }],
        fairPrice: 61000,
        deviation: 5,
        fairPriceScope: "complex",
        fairPriceSrc: "sale",
        ...extra,
      },
    });
  const RANGED = {
    cmpScope: "complex",
    cmpFairPrice: 61000,
    cmpMin: 58000,
    cmpMax: 64200,
    cmpN: 13,
    cmpMonths: 12,
    cmpAreaMode: "same_area",
  };

  it("범위 있음 — 「이 단지 실거래 5.8억~6.4억 (13건·12개월)」 · plain·core·판정어 없음", () => {
    const chip = find(build(RANGED, priceRes()), "priceCompare");
    expect(chip?.text).toBe("이 단지 실거래 5.8억~6.4억 (13건·12개월)");
    expect(chip?.text).toMatch(/\d+(\.\d)?억(~\d+(\.\d)?억)? \(\d+건·\d+개월/); // e2e 와 같은 정규식
    expect([chip?.tone, chip?.layer]).toEqual(["plain", "core"]);
    expect(chip?.text).not.toMatch(/중앙|적정가|저렴|비쌈|수준|%/);
  });

  it("㎡당 환산 · 같은 동 또래도 같은 꼴", () => {
    expect(find(build({ ...RANGED, cmpAreaMode: "per_m2" }, priceRes()), "priceCompare")?.text).toBe(
      "이 단지 실거래 5.8억~6.4억 (13건·12개월·㎡당 환산)"
    );
    expect(
      find(build({ ...RANGED, cmpScope: "dong_peer" }, priceRes({ fairPriceScope: "dong_peer" })), "priceCompare")?.text
    ).toBe("같은 동 또래 실거래 5.8억~6.4억 (13건·12개월)");
  });

  it("표시 글자가 같으면 하나만 — 57,600~58,400 → 「5.8억」", () => {
    expect(find(build({ ...RANGED, cmpMin: 57600, cmpMax: 58400 }, priceRes()), "priceCompare")?.text).toBe(
      "이 단지 실거래 5.8억 (13건·12개월)"
    );
  });

  it("범위 없음(반영 전 · null · 한쪽만) — 지금 문장 그대로 「… 중앙 X (N건·M개월)」", () => {
    for (const r of [
      { cmpMin: undefined, cmpMax: undefined },
      { cmpMin: null, cmpMax: null },
      { cmpMin: 58000, cmpMax: null },
    ]) {
      expect(find(build({ ...RANGED, ...r }, priceRes()), "priceCompare")?.text, JSON.stringify(r)).toBe(
        "이 단지 실거래 중앙 6억 1,000만 (13건·12개월)"
      );
    }
  });

  it("반대 방향 — 범위 none 이면 cmpMin·cmpMax 가 있어도 hasRange 거짓", () => {
    expect(hasRange({ cmpScope: "none", cmpMin: 58000, cmpMax: 64200 } as unknown as Apt)).toBe(false);
    expect(hasRange({ cmpScope: null, cmpMin: 58000, cmpMax: 64200 } as unknown as Apt)).toBe(false);
    expect(hasRange({ cmpScope: "complex", cmpMin: 58000, cmpMax: 64200 } as unknown as Apt)).toBe(true);
    expect(hasRange({ cmpScope: "dong_peer", cmpMin: 58000, cmpMax: 64200 } as unknown as Apt)).toBe(true);
    // 점수 캐시가 판정(complex)이어도 칸이 none 이면 칩은 옛 문장
    expect(find(build({ ...RANGED, cmpScope: "none" }, priceRes()), "priceCompare")?.text).toBe(
      "이 단지 실거래 중앙 6억 1,000만 (13건·12개월)"
    );
  });
});
