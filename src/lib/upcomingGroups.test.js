// @ts-check
import { describe, it, expect } from "vitest";
import { isMonthOnly, monthKey, monthLabel, monthChipLabel, groupUpcoming } from "./upcomingGroups";

describe("isMonthOnly", () => {
  it("YYYY-MM (하이픈 월-only) → true", () => {
    expect(isMonthOnly("2026-04")).toBe(true);
  });
  it("YYYY.MM (점 월-only) → true", () => {
    expect(isMonthOnly("2026.04")).toBe(true);
  });
  it("YYYY-MM-DD (일자 있음) → false", () => {
    expect(isMonthOnly("2026-04-05")).toBe(false);
  });
  it("null/미정 → false", () => {
    expect(isMonthOnly(null)).toBe(false);
    expect(isMonthOnly("미정")).toBe(false);
  });
});

describe("monthKey", () => {
  it("일자 있는 날짜 → 앞 YYYY-MM", () => {
    expect(monthKey("2026-04-05")).toBe("2026-04");
  });
  it("월-only(점) → YYYY-MM 정규화", () => {
    expect(monthKey("2026.04")).toBe("2026-04");
  });
  it("파싱 불가 → null", () => {
    expect(monthKey("하반기")).toBeNull();
    expect(monthKey(null)).toBeNull();
  });
});

describe("monthLabel", () => {
  it("올해면 'N월 예정'", () => {
    expect(monthLabel("2026-04", 2026)).toBe("4월 예정");
  });
  it("다른 해면 'YYYY년 N월 예정'", () => {
    expect(monthLabel("2027-03", 2026)).toBe("2027년 3월 예정");
  });
});

describe("monthChipLabel — 월-only 카드 칩", () => {
  it("모집 시작 묶음: 올해 「N월 모집 시작」 · 다른 해 「YYYY년 N월 모집 시작」", () => {
    expect(monthChipLabel("2026-02", true, 2026)).toBe("2월 모집 시작");
    expect(monthChipLabel("2021.11", true, 2026)).toBe("2021년 11월 모집 시작");
  });
  it("그 밖의 묶음: 이번 달·미래(다른 해도) 「N월 예정」 그대로", () => {
    expect(monthChipLabel("2026-07", false, 2026)).toBe("7월 예정");
    expect(monthChipLabel("2027-03", false, 2026)).toBe("3월 예정");
  });
  it("일자 있음·미정·빈값 → 칩 없음", () => {
    expect(monthChipLabel("2026-02-03", true, 2026)).toBeNull();
    expect(monthChipLabel("미정", false, 2026)).toBeNull();
    expect(monthChipLabel(null, false, 2026)).toBeNull();
  });
});

describe("groupUpcoming", () => {
  const today = new Date(2026, 6, 3); // 2026-07-03

  it("일자 확정 + 7일 이내 → 청약 임박 그룹, 임박 순 정렬", () => {
    const items = [
      { id: "a", presaleRecruitDate: "2026-07-08" }, // D-5
      { id: "b", presaleRecruitDate: "2026-07-04" }, // D-1
    ];
    const groups = groupUpcoming(/** @type {any} */ (items), today);
    expect(groups[0].key).toBe("imminent");
    expect(groups[0].label).toContain("청약 임박");
    expect(groups[0].items.map((x) => x.id)).toEqual(["b", "a"]); // 가까운 날 먼저
  });

  it("월-only 는 임박 그룹에 안 들어가고 월 그룹으로", () => {
    const items = [{ id: "m", presaleRecruitDate: "2026-07" }];
    const groups = groupUpcoming(/** @type {any} */ (items), today);
    expect(groups.find((g) => g.key === "imminent")).toBeUndefined();
    const monthGroup = groups.find((g) => g.key === "month:2026-07");
    expect(monthGroup).toBeTruthy();
    expect(monthGroup?.items[0].id).toBe("m");
  });

  // 그집얼마 세션 551 — 사장님 결정 「가 · 한 묶음 · 최근 순」. 옛 단언(지난 달도 month: 묶음)은 이 결정으로 정정.
  it("지난 모집은 「모집 시작한 분양 중」 한 묶음 · 최근 먼저 · 미래 달 뒤 · 미정 앞", () => {
    const items = [
      { id: "none", presaleRecruitDate: "미정" },
      { id: "old", presaleRecruitDate: "2017-12-20" },
      { id: "may-month", presaleRecruitDate: "2026.05" },
      { id: "may-1", presaleRecruitDate: "2026-05-01" },
      { id: "fut-next-year", presaleRecruitDate: "2027-03" },
      { id: "this-month-only", presaleRecruitDate: "2026-07" },
      { id: "yesterday", presaleRecruitDate: "2026.07.02" },
      { id: "may-30-a", presaleRecruitDate: "2026-05-30" },
      { id: "may-30-b", presaleRecruitDate: "2026-05-30" },
      { id: "today", presaleRecruitDate: "2026-07-03" },
      { id: "june-month", presaleRecruitDate: "2026-06" },
      { id: "this-month-later", presaleRecruitDate: "2026-07-20" },
    ];
    const groups = groupUpcoming(/** @type {any} */ (items), today);
    expect(groups.map((g) => [g.key, g.label, g.items.map((x) => x.id)])).toEqual([
      ["imminent", "🔥 청약 임박", ["today"]],
      ["month:2026-07", "📆 7월 예정", ["this-month-only", "this-month-later"]],
      ["month:2027-03", "📆 2027년 3월 예정", ["fut-next-year"]],
      [
        "started",
        "🏠 모집 시작한 분양 중",
        // 같은 날은 원래 순서(a→b) · 월만 있는 것은 그 달 안에서 일자 있는 것 뒤
        ["yesterday", "june-month", "may-30-a", "may-30-b", "may-1", "may-month", "old"],
      ],
      ["etc", "📋 일정 미정", ["none"]],
    ]);
  });

  it("파싱 불가 날짜 → 일정 미정 그룹 (맨 끝)", () => {
    const items = [
      { id: "ok", presaleRecruitDate: "2026-08" },
      { id: "none", presaleRecruitDate: "미정" },
    ];
    const groups = groupUpcoming(/** @type {any} */ (items), today);
    const last = groups[groups.length - 1];
    expect(last.key).toBe("etc");
    expect(last.items[0].id).toBe("none");
  });

  it("일자 있지만 8일 이후 → 임박 아니라 월 그룹", () => {
    const items = [{ id: "far", presaleRecruitDate: "2026-07-20" }]; // D-17
    const groups = groupUpcoming(/** @type {any} */ (items), today);
    expect(groups.find((g) => g.key === "imminent")).toBeUndefined();
    expect(groups.find((g) => g.key === "month:2026-07")).toBeTruthy();
  });

  it("빈 배열 → 빈 그룹", () => {
    expect(groupUpcoming([], today)).toEqual([]);
  });

  it("오늘(D-0) 청약도 임박 그룹", () => {
    const items = [{ id: "t", presaleRecruitDate: "2026-07-03" }];
    const groups = groupUpcoming(/** @type {any} */ (items), today);
    expect(groups[0].key).toBe("imminent");
  });
});
