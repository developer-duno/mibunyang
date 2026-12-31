import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { PresaleTimeline, logPos, fmtRate, STAGES, RENTAL_STAGE, isMoveInPast } from "./PresaleTimeline";
import { parseCompletionMonth } from "@/scoring/scorePrice";

/** 시험용 "지금" = 2026-10-15 12:00 KST (실제 시각에 기대지 않는다) */
const OCT_2026 = new Date(Date.UTC(2026, 9, 15, 3, 0, 0));

describe("logPos — 자릿수 눈금이 작은 값을 살려낸다", () => {
  it("1 이하는 0 (막대 없음)", () => {
    expect(logPos(0)).toBe(0);
    expect(logPos(1)).toBe(0);
    expect(logPos(-5)).toBe(0);
  });

  it("자릿수마다 같은 간격으로 늘어난다", () => {
    const p10 = logPos(10);
    const p100 = logPos(100);
    const p1000 = logPos(1000);
    expect(p100 - p10).toBeCloseTo(p1000 - p100, 6);
  });

  it("★ 최대치(437,995)가 있어도 중앙값(10.62)이 안 눌린다", () => {
    // 선형이면 10.62/437995 = 0.0024% → 폭 0. 로그면 눈에 보이는 폭이 남는다.
    const linear = 10.62 / 437995; // 선형 막대였다면 이 비율이 폭이 된다
    expect(linear).toBeLessThan(0.0001); // = 화면에서 사실상 0
    expect(logPos(10.62), "로그 눈금에서는 눈에 보이는 폭이 남아야 한다").toBeGreaterThan(0.15);
  });

  it("눈금 밖(1000만 대 1)도 1을 안 넘는다", () => {
    expect(logPos(1e9)).toBe(1);
  });
});

describe("fmtRate", () => {
  it("10 이상은 정수 + 천단위 쉼표", () => {
    expect(fmtRate(437995)).toBe("437,995");
    expect(fmtRate(10.62)).toBe("11");
  });
  it("10 미만은 소수 둘째까지 (0.01 같은 값이 0 으로 죽지 않게)", () => {
    expect(fmtRate(0.01)).toBe("0.01");
    expect(fmtRate(1.5)).toBe("1.5");
  });
});

describe("PresaleTimeline — 분양 정보 없는 절반은 안 그린다", () => {
  it("단계가 없으면 이유를 적고 그림을 안 그린다", () => {
    render(<PresaleTimeline stage={null} />);
    expect(screen.getByText(/분양 정보를 아직 모으지 못했어요/)).toBeInTheDocument();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("모르는 단계 이름이면 안 그린다 (없는 칸을 칠하지 않는다)", () => {
    render(<PresaleTimeline stage="알수없는단계" />);
    expect(screen.queryByRole("img")).toBeNull();
  });

  // 🔴 세션508 PR-3c C3 회귀 가드 — "단계 없음"이 경쟁률까지 지우면 안 된다.
  //    C3 가 competitionRate·Supply·Applicants 를 "분양 안전" 격자에서 빼 이 그림으로 옮겼는데,
  //    옛 코드는 `empty={idx < 0}` 하나로 본문 전체를 막았다. 라이브 실측 =
  //    **경쟁률 보유 779곳 중 582곳(74.7%)이 presaleStage 없음** → 그대로였으면 그 74.7% 에서
  //    청약 정보가 화면에서 통째로 사라졌다(옮겨온 자리가 안 그려지니 볼 곳이 없다).
  it("단계가 없어도 경쟁률이 있으면 그린다 (74.7% 가 이 상태 — 정보 소실 방지)", () => {
    render(
      <PresaleTimeline stage={null} competitionRate={34.29} competitionSupply={51} competitionApplicants={1749} />
    );
    expect(screen.queryByText(/분양 정보를 아직 모으지 못했어요/)).toBeNull();
    // fmtRate 는 10 이상을 정수로 반올림한다(34.29 → "34") — 위 fmtRate 단언과 같은 규약.
    expect(screen.getByText(/34 : 1/)).toBeInTheDocument();
    expect(screen.getByText(/1,749명 신청 \/ 잔여 51세대 모집/)).toBeInTheDocument();
  });

  it("단계도 경쟁률도 분양가도 없을 때만 '정보 없음'", () => {
    render(<PresaleTimeline stage={null} competitionRate={null} minPrice={null} maxPrice={null} />);
    expect(screen.getByText(/분양 정보를 아직 모으지 못했어요/)).toBeInTheDocument();
  });

  it("단계가 없어도 스크린리더에 경쟁률을 읽어 준다", () => {
    render(
      <PresaleTimeline stage={null} competitionRate={34.29} competitionSupply={51} competitionApplicants={1749} />
    );
    const label = screen.getByRole("img").getAttribute("aria-label") ?? "";
    expect(label).not.toBe("분양 정보가 없습니다.");
    expect(label).toContain("잔여세대 청약 경쟁률");
  });

  // 세션675 👤 「경쟁률 범위」 — 값은 청약홈 잔여세대 경쟁률 API 하나에서 온다(collect-applyhome.mjs). 「1순위」 금지.
  it("경쟁률 줄은 무엇의 경쟁률인지 밝힌다 — '잔여세대 청약 경쟁률' · '잔여 N세대 모집', '1순위' 없음", () => {
    const { container } = render(
      <PresaleTimeline stage={null} competitionRate={90} competitionSupply={39} competitionApplicants={3502} />
    );
    expect(screen.getByText(/잔여세대 청약 경쟁률/)).toBeInTheDocument();
    expect(screen.getByText(/3,502명 신청 \/ 잔여 39세대 모집/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/1순위/);
  });
});

describe("PresaleTimeline — 단계 표시", () => {
  it.each(STAGES)("%s 단계면 다섯 칸 모두 이름이 보이고 현재 단계 설명이 붙는다", (stage) => {
    render(<PresaleTimeline stage={stage} />);
    for (const s of STAGES) expect(screen.getByText(s)).toBeInTheDocument();
    expect(screen.getByRole("img")).toBeInTheDocument();
  });

  it("스크린리더에 몇 번째 단계인지 말해준다", () => {
    render(<PresaleTimeline stage="분양중" />);
    const label = screen.getByRole("img").getAttribute("aria-label") || "";
    expect(label).toContain("5칸 중 3번째");
    expect(label).not.toContain("점수");
  });
});

// 세션591 E3 — 옛 4칸 목록 밖이던 두 단계. 입주예정(사본 564곳)은 단계 그림이 통째로 사라졌고,
// 임대모집은 진행 순서에 끼지 않아 칸 대신 배지로 말한다.
describe("PresaleTimeline — 입주예정·임대모집 (세션591 E3)", () => {
  it("진행 순서는 분양계획 → 청약중 → 분양중 → 미분양 → 입주예정 다섯 칸이다", () => {
    expect([...STAGES]).toEqual(["분양계획", "청약중", "분양중", "미분양", "입주예정"]);
  });

  it("입주 시기가 앞으로 남은 입주예정이면 다섯째 칸이 지금 단계이고 설명 줄이 붙는다", () => {
    render(<PresaleTimeline stage="입주예정" moveIn="2027-06" completion="202706" now={OCT_2026} />);
    const label = screen.getByRole("img").getAttribute("aria-label") || "";
    expect(label).toContain("5칸 중 5번째, 입주예정");
    expect(screen.getByText("입주를 앞두고 있어요")).toBeInTheDocument();
  });

  it("임대모집이면 단계 칸 대신 '임대모집' 배지를 그린다 (칸 이름은 하나도 안 나온다)", () => {
    render(<PresaleTimeline stage={RENTAL_STAGE} />);
    expect(screen.getByTestId("presale-rental-badge")).toHaveTextContent("임대모집");
    for (const s of STAGES) expect(screen.queryByText(s)).toBeNull();
    expect(screen.queryByText(/분양 정보를 아직 모으지 못했어요/)).toBeNull();
    const label = screen.getByRole("img").getAttribute("aria-label") || "";
    expect(label).toContain("임대");
    expect(label).not.toContain("칸 중");
    expect(label).not.toContain("점수");
  });

  it("임대모집이어도 경쟁률이 있으면 배지와 경쟁률을 함께 그린다", () => {
    render(<PresaleTimeline stage={RENTAL_STAGE} competitionRate={3.5} />);
    expect(screen.getByTestId("presale-rental-badge")).toBeInTheDocument();
    expect(screen.getByText(/3.5 : 1/)).toBeInTheDocument();
  });

  it("임대모집은 진행 순서 목록에 들어 있지 않다", () => {
    expect((STAGES as readonly string[]).includes(RENTAL_STAGE)).toBe(false);
  });
});

describe("PresaleTimeline — 분양가 범위", () => {
  it("min<max 일 때만 범위 막대를 그린다", () => {
    render(<PresaleTimeline stage="분양중" minPrice={30000} maxPrice={70000} />);
    expect(screen.getByText("분양가 범위")).toBeInTheDocument();
    expect(screen.getByText("30,000만")).toBeInTheDocument();
  });

  it("min==max 면 범위가 아니라 안 그린다 (폭 0 막대는 거짓말)", () => {
    render(<PresaleTimeline stage="분양중" minPrice={50000} maxPrice={50000} />);
    expect(screen.queryByText("분양가 범위")).toBeNull();
  });

  it("이 평형 분양가가 범위 밖이면 표시선을 안 긋는다", () => {
    render(<PresaleTimeline stage="분양중" minPrice={30000} maxPrice={70000} aptPrice={90000} />);
    expect(screen.queryByText(/이 평형 분양가/)).toBeNull();
  });

  it("범위 안이면 표시선과 금액을 보여준다", () => {
    render(<PresaleTimeline stage="분양중" minPrice={30000} maxPrice={70000} aptPrice={50000} />);
    expect(screen.getByText(/이 평형 분양가 50,000만/)).toBeInTheDocument();
  });
});

describe("PresaleTimeline — 경쟁률", () => {
  it("0 이하면 경쟁률 줄을 안 그린다", () => {
    render(<PresaleTimeline stage="분양중" competitionRate={0} />);
    expect(screen.queryByText(/청약 경쟁률/)).toBeNull();
  });

  it("값이 있으면 자릿수 눈금과 함께 보여준다", () => {
    render(<PresaleTimeline stage="분양중" competitionRate={437995} />);
    expect(screen.getByText(/437,995 : 1/)).toBeInTheDocument();
    expect(screen.getByText("100만")).toBeInTheDocument(); // 눈금 끝
  });
});

// 세션508 PR-3c C3 — 신청수·모집세대 실값 병기. 이 그림이 옛 "분양 안전" 표의
// competitionSupply·competitionApplicants 를 흡수한 자리라, 렌더 레벨 단언이 여기 없으면
// "grid 에서 빼고 아무 데도 등재 안 함" 사고를 어떤 가드도 못 잡는다(플랜 §"남은 사각" 1).
describe("PresaleTimeline — 신청수·모집세대 병기 (세션508 PR-3c C3)", () => {
  it("경쟁률·신청수·모집세대가 모두 있으면 'N명 신청 / M세대 모집'을 함께 보여준다", () => {
    render(
      <PresaleTimeline stage="청약중" competitionRate={5.2} competitionSupply={300} competitionApplicants={1560} />
    );
    expect(screen.getByText(/1,560명 신청 \/ 잔여 300세대 모집/)).toBeInTheDocument();
  });

  it("모집세대가 없으면 병기 줄 자체를 생략한다 (반쪽 문장 금지)", () => {
    render(<PresaleTimeline stage="청약중" competitionRate={5.2} competitionApplicants={1560} />);
    expect(screen.queryByText(/명 신청/)).toBeNull();
  });

  it("신청수가 없으면 병기 줄 자체를 생략한다 (반쪽 문장 금지)", () => {
    render(<PresaleTimeline stage="청약중" competitionRate={5.2} competitionSupply={300} />);
    expect(screen.queryByText(/세대 모집/)).toBeNull();
  });

  it("둘 다 있어도 경쟁률이 0이면(막대 자체를 안 그리므로) 병기 줄도 없다", () => {
    render(<PresaleTimeline stage="청약중" competitionRate={0} competitionSupply={300} competitionApplicants={1560} />);
    expect(screen.queryByText(/명 신청/)).toBeNull();
  });

  it("스크린리더 설명에도 신청수·모집세대가 포함된다", () => {
    render(
      <PresaleTimeline stage="청약중" competitionRate={5.2} competitionSupply={300} competitionApplicants={1560} />
    );
    const label = screen.getByRole("img").getAttribute("aria-label") || "";
    expect(label).toContain("1,560명 신청");
    expect(label).toContain("잔여 300세대 모집");
  });
});

// 보완 G1(사장님 결정) — 입주 시기가 이미 지난 '입주예정' 단지는 단계 그림을 안 그린다(이번 PR 전과 같은 모습).
//   정적 사본 실측 꼴: presaleMoveIn "2026-09"(556곳) · "2030 미정"(8) / completion "202609"(557) · "2030 미"(3) · null(4).
describe("PresaleTimeline — 입주 시기가 지난 입주예정 (보완 G1)", () => {
  it("달 읽기는 parseCompletionMonth 를 그대로 쓴다 — 실제 꼴 '2026-09'·'202609' 둘 다 같은 달, '2030 미정'은 못 읽음", () => {
    expect(parseCompletionMonth("2026-09")).toBe(2026 * 12 + 8);
    expect(parseCompletionMonth("202609")).toBe(2026 * 12 + 8);
    expect(parseCompletionMonth("2030 미정")).toBeNull();
    expect(parseCompletionMonth("2030 미")).toBeNull();
  });

  it("isMoveInPast — 지난 달 true · 같은 달 false · 앞 달 false (지금 2026-10)", () => {
    expect(isMoveInPast("2026-09", null, OCT_2026)).toBe(true);
    expect(isMoveInPast("2026-10", null, OCT_2026)).toBe(false);
    expect(isMoveInPast("2026-11", null, OCT_2026)).toBe(false);
  });

  it("isMoveInPast — 입주 시기를 못 읽으면 준공월로: 준공월 지남 true · 둘 다 못 읽음/없음 false", () => {
    expect(isMoveInPast(null, "202609", OCT_2026)).toBe(true);
    expect(isMoveInPast("2030 미정", "202609", OCT_2026)).toBe(true);
    expect(isMoveInPast("2030 미정", "2030 미", OCT_2026)).toBe(false);
    expect(isMoveInPast(null, null, OCT_2026)).toBe(false);
    // 입주 시기가 읽히면 그것이 우선 — 준공월이 지났어도 입주 시기가 남았으면 false
    expect(isMoveInPast("2027-03", "202609", OCT_2026)).toBe(false);
  });

  it("지난 입주예정은 칸 이름·설명 줄이 없고 aria 에 '입주예정'·'칸 중'이 0, 범위·경쟁률은 그대로", () => {
    render(
      <PresaleTimeline
        stage="입주예정"
        moveIn="2026-09"
        completion="202609"
        now={OCT_2026}
        minPrice={95400}
        maxPrice={111500}
        competitionRate={80}
      />
    );
    for (const s of STAGES) expect(screen.queryByText(s)).toBeNull();
    expect(screen.queryByText("입주를 앞두고 있어요")).toBeNull();
    const label = screen.getByRole("img").getAttribute("aria-label") || "";
    expect(label).not.toContain("입주예정");
    expect(label).not.toContain("칸 중");
    expect(label).toContain("분양가");
    expect(screen.getByText("분양가 범위")).toBeInTheDocument();
    expect(screen.getByText(/80 : 1/)).toBeInTheDocument();
  });

  it("지난 입주예정 + 범위·경쟁률도 없으면 빈 상태(이번 PR 전과 같음)", () => {
    render(<PresaleTimeline stage="입주예정" moveIn="2026-09" now={OCT_2026} />);
    expect(screen.getByText(/분양 정보를 아직 모으지 못했어요/)).toBeInTheDocument();
  });

  it("같은 달 입주예정은 단계 그림을 그대로 그린다", () => {
    render(<PresaleTimeline stage="입주예정" moveIn="2026-10" now={OCT_2026} />);
    expect(screen.getByText("입주를 앞두고 있어요")).toBeInTheDocument();
  });

  it("지난 입주 시기라도 단계가 입주예정이 아니면 그대로 (다른 단계는 이 판정을 안 받는다)", () => {
    render(<PresaleTimeline stage="미분양" moveIn="2026-01" completion="202601" now={OCT_2026} />);
    expect(screen.getByText("네이버 분양 정보에 「미분양」으로 올라 있어요")).toBeInTheDocument();
  });
});

// 세션719 — 「미분양」은 우리가 확인한 사실이 아니라 네이버 분양 정보의 단계다. 언제 본 것인지(한국 달)를 붙인다.
describe("PresaleTimeline — 「미분양」 단계 풀이", () => {
  const HINT = "네이버 분양 정보에 「미분양」으로 올라 있어요";
  it.each([
    ["2026-12-20T03:00:00Z", `${HINT} (2026년 12월 확인)`],
    ["2026-11-30T14:59:59Z", `${HINT} (2026년 11월 확인)`], // 한국 11-30 23:59
    ["2026-11-30T15:00:00Z", `${HINT} (2026년 12월 확인)`], // 한국 12-01 00:00
    [null, HINT],
    [undefined, HINT],
    ["", HINT],
    ["모름", HINT],
  ])("본 시각 %s", (fetchedAt, text) => {
    render(<PresaleTimeline stage="미분양" fetchedAt={fetchedAt} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("다른 단계에는 달을 붙이지 않는다", () => {
    const { container } = render(<PresaleTimeline stage="분양중" fetchedAt="2026-12-20T03:00:00Z" />);
    expect(screen.getByText("청약이 끝나고 남은 물량을 팔고 있어요")).toBeInTheDocument();
    expect(container.textContent).not.toContain("확인)");
  });
});

// 보완 G2(사장님 결정) — 입주예정이면 '미분양' 칸만 회색. 다 팔린 단지도 미분양을 거친 것처럼 읽혔다.
describe("PresaleTimeline — 입주예정의 미분양 칸 (보완 G2)", () => {
  /** 칸마다 [막대 배경, 글자 색] — 칸 순서 = STAGES 순서 */
  const cells = (container: HTMLElement) =>
    STAGES.map((s) => {
      const labelEl = [...container.querySelectorAll<HTMLElement>("div")].find(
        (d) => d.textContent === s && d.children.length === 0
      );
      const bar = labelEl?.previousElementSibling as HTMLElement | null;
      return [bar?.style.background ?? "", labelEl?.style.color ?? ""];
    });
  const GRAY = "rgb(232, 234, 240)"; // C.border #E8EAF0 — 안 지나온 칸
  const PAST = "rgb(195, 214, 253)"; // C.blueBorder #C3D6FD — 지나온 칸
  const NOW = "rgb(37, 99, 235)"; // C.blue #2563EB — 지금 칸
  const MUTED = "rgb(107, 114, 128)"; // C.muted #6B7280

  it("입주예정 → 앞 3칸 지나온 색 · 미분양 칸 회색(글자도 흐린 색) · 다섯째 칸 지금 색", () => {
    const { container } = render(<PresaleTimeline stage="입주예정" moveIn="2027-06" now={OCT_2026} />);
    const c = cells(container);
    expect(c.map((x) => x[0])).toEqual([PAST, PAST, PAST, GRAY, NOW]);
    expect(c[3][1]).toBe(MUTED);
  });

  it("미분양 단계는 예전 그대로 — 앞 3칸 지나온 색 · 미분양 칸 지금 색 · 입주예정 칸 회색", () => {
    const { container } = render(<PresaleTimeline stage="미분양" />);
    expect(cells(container).map((x) => x[0])).toEqual([PAST, PAST, PAST, NOW, GRAY]);
  });
});
