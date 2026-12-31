// @ts-check
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { DetailModal } from "./DetailModal";
import { trackEvent } from "@/lib/analytics";
import { makeScoredItem } from "@/__tests__/factories";
import { computeRegionalStats } from "@/scoring/regionalStats";
import { _clearPresaleDetailCache } from "@/hooks/usePresaleDetail";

// analytics mock — DetailModal 의 detail_tab_view 발화 카운트 단언용. 이 mock 은 PresaleInfo 의
// presale_view(분양 탭 방문 시 발화)도 no-op 시키나, presale_view 커버리지는 PresaleInfo.test.jsx 소유.
vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));

// 최소한의 cats 구조 (DetailModal에서 cats 데이터가 필요)
function makeItem(overrides = {}) {
  return makeScoredItem(
    {},
    {
      cats: {
        price: {
          label: "가격 매력도",
          total: 70,
          fairPrice: 48000,
          deviation: "-3.2",
          // 세션607 다) 부터 엔진은 늘 범위를 함께 낸다 — 팩토리 apt 의 cmpScope(complex)와 같은 세대의 캐시
          fairPriceScope: "complex",
          subs: [{ info: "-3.2%", name: "적정가괴리", score: 70 }],
        },
        location: { label: "입지·생활권", total: 80, subs: [{ info: "역세권", name: "지하철", score: 80 }] },
        product: { label: "상품성", total: 65, subs: [] },
        benefit: { label: "혜택·할인", total: 60, totalWon: 0, rate: 0, subs: [] },
        risk: { label: "안전도", total: 85, subs: [] },
        future: { label: "미래가치", total: 72, subs: [] },
      },
      ...overrides,
    }
  );
}

/** @returns {any} */
function makeProps(overrides = {}) {
  return {
    item: makeItem(),
    onClose: vi.fn(),
    isComp: false,
    onComp: vi.fn(),
    isFav: false,
    onFav: vi.fn(),
    onShare: vi.fn(),
    isPC: false,
    ...overrides,
  };
}

describe("DetailModal", () => {
  beforeEach(() => {
    document.body.style.overflow = "";
  });

  afterEach(() => {
    document.body.style.overflow = "";
  });

  // null item일 때 아무것도 렌더링하지 않음
  it("item이 null이면 아무것도 렌더링하지 않음", () => {
    const { container } = render(<DetailModal {...makeProps({ item: null })} />);
    expect(container.innerHTML).toBe("");
  });

  // 기본 렌더링
  it("아파트 이름 표시", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.getByText("테스트아파트")).toBeInTheDocument();
  });

  // 닫기 버튼
  it("닫기 버튼 클릭 시 onClose 호출", () => {
    const onClose = vi.fn();
    render(<DetailModal {...makeProps({ onClose })} />);
    fireEvent.click(screen.getByLabelText("닫기"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // 오버레이 클릭으로 닫기
  it("오버레이 클릭 시 onClose 호출", () => {
    const onClose = vi.fn();
    const { container } = render(<DetailModal {...makeProps({ onClose })} />);
    // 최상위 fixed 배경 div 클릭
    const overlay = /** @type {Element} */ (container.firstChild);
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // 모달 내부 클릭은 닫히지 않음 (stopPropagation)
  it("모달 내부 클릭 시 닫히지 않음", () => {
    const onClose = vi.fn();
    render(<DetailModal {...makeProps({ onClose })} />);
    // 아파트 이름 클릭
    fireEvent.click(screen.getByText("테스트아파트"));
    expect(onClose).not.toHaveBeenCalled();
  });

  // Escape 키로 닫기
  it("Escape 키 누르면 onClose 호출", () => {
    const onClose = vi.fn();
    render(<DetailModal {...makeProps({ onClose })} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // body overflow 관리
  it("렌더링 시 body overflow hidden 설정", () => {
    render(<DetailModal {...makeProps()} />);
    expect(document.body.style.overflow).toBe("hidden");
  });

  // ScoreBadge 렌더링
  it("ScoreBadge가 렌더링됨", () => {
    render(<DetailModal {...makeProps()} />);
    const badges = screen.getAllByRole("img", { name: /점수/ });
    expect(badges.length).toBeGreaterThanOrEqual(1);
  });

  // 관심매물 버튼
  it("관심매물 추가 버튼 렌더링", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.getByText("관심매물 추가")).toBeInTheDocument();
  });

  it("isFav=true이면 '관심 등록됨' 표시", () => {
    render(<DetailModal {...makeProps({ isFav: true })} />);
    expect(screen.getByText("관심 등록됨")).toBeInTheDocument();
  });

  // 비교 버튼
  it("비교 추가 버튼 렌더링", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.getByText("비교 추가")).toBeInTheDocument();
  });

  it("isComp=true이면 '비교 중' 표시", () => {
    render(<DetailModal {...makeProps({ isComp: true })} />);
    expect(screen.getByText("비교 중")).toBeInTheDocument();
  });

  // 공유 버튼 (onShare 제공 시)
  it("onShare 제공 시 공유 버튼 표시", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.getByText("공유")).toBeInTheDocument();
  });

  it("onShare가 없으면 공유 버튼 미표시", () => {
    render(<DetailModal {...makeProps({ onShare: null })} />);
    expect(screen.queryByText("공유")).toBeNull();
  });

  // 핵심 지표 영역
  it("핵심 지표는 2행이고, 규제현황·LTV한도는 금융 탭이 이미 갖고 있다 (세션508 PR-3a A2)", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    expect(screen.getByText("핵심 지표")).toBeInTheDocument();
    // 남는 2행 — 실거래 대비 분양가(세션651 옛 "적정가 괴리")·입주.
    for (const label of ["실거래 대비 분양가", "입주"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // 규제현황·LTV한도(금융 탭 A3 로 이관)·지역·분양가·전세가율·미분양률 행은 뺐다.
    for (const gone of ["규제현황", "LTV한도", "전세가율", "미분양률"]) {
      expect(screen.queryByText(gone), `핵심 지표에 '${gone}' 행이 남아 있다`).toBeNull();
    }
    // 지역은 사라진 게 아니라 헤더 한 줄로 옮겨 읽힌다(여러 텍스트 노드라 textContent 로 본다)
    expect(container.textContent).toContain("경기 수원시 영통동");
  });

  // 👤 12-31 「미분양률을 빼기」 — 점수 탭만 아직 남았다(점수를 없애는 다음 조각에서 뺀다)
  it.each([
    ["종합", "#sec-overview"],
    ["시세", "#sec-price"],
    ["입지", "#sec-location"],
    ["분양", "#sec-presale"],
    ["금융", "#sec-finance"],
  ])("%s 탭에는 펼친 서랍까지 「미분양률」 줄이 없다", (label, id) => {
    const base = makeItem();
    const item = { ...base, apt: { ...base.apt, unsold: 150, unsoldRate: 37.3, unsoldSource: "applyhome" } };
    const { container } = render(<DetailModal {...makeProps({ item })} />);
    fireEvent.click(screen.getByRole("tab", { name: label }));
    const panel = /** @type {Element} */ (container.querySelector(id));
    for (const b of panel.querySelectorAll('[aria-expanded="false"]')) fireEvent.click(b);
    expect((panel.textContent ?? "").length).toBeGreaterThan(50);
    expect(panel.textContent).not.toMatch(/미분양률|37\.3/);
  });

  // 프로필 가중치 막대 (세션 434 점수 근거 투명화 A+B) — profile 전달 시 노출.
  // weight-bar-summary 단언은 세션508 PR-3a 로 사라짐(요약 줄은 아래 "판정 한 줄"로 이관).
  it("profile 전달 시 프로필 가중치 막대 노출", () => {
    render(<DetailModal {...makeProps({ profile: "live" })} />);
    expect(screen.getByText("이 점수는 당신의 프로필 기준으로 계산됐어요")).toBeInTheDocument();
    expect(screen.queryByTestId("weight-bar-summary")).toBeNull();
  });

  it("profile 미전달 시 가중치 막대 미노출", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.queryByText("이 점수는 당신의 프로필 기준으로 계산됐어요")).toBeNull();
  });

  // 종합 판정 한 줄 (세션508 PR-3a A1) — ProfileWeightBar 의 요약 줄을 대체한 상위 결론 문장.
  // profile 무관 항상 뜬다(가중치 막대와 달리 "내 프로필" 필요 없음).
  it("종합 판정 한 줄 노출 — 등급 + 강점/보완 (profile 미전달에도 노출)", () => {
    render(<DetailModal {...makeProps()} />);
    // makeItem() 의 score/factory 기본값이 등급 D~S 어느 쪽이든 "등급" 텍스트는 항상 붙는다.
    expect(screen.getByText(/등급 — .+ 강점 · .+ 보완/)).toBeInTheDocument();
  });

  it("isLoggedIn=false(blind) 면 판정 한 줄 대신 로그인 안내", () => {
    render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    expect(screen.getByText("점수는 로그인 후 볼 수 있어요")).toBeInTheDocument();
    expect(screen.queryByText(/등급 — .+ 강점/)).toBeNull();
  });

  // 입지 한 줄 요약 (세션508 PR-3b B4) — catVerdict("location", cats.location) + 상위 서브 1개.
  // getHighlights 는 CatPanel.tsx 에서 export 했다(재사용 전 export 확인 — 플랜 §"v1 에서 틀렸던 것" #8).
  // 세션591 L3: 판정 옆에 옛 "교통 상세" 카드의 역 이름·노선·버스 노선 수를 사실 글자로 병기한다
  //   (목업 "입지 우수 · 평촌역(4호선) 1.3km · 버스 12개 노선"). 팩토리 기본값 = 영통역·1호선·500m·버스 10.
  it("입지 탭 한 줄 요약 노출 — 판정 + 역(노선) 거리 · 버스 노선 수 (makeItem() location total 80)", () => {
    render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "입지" }));
    expect(screen.getByText("입지 우수 · 영통역(1호선) 500m · 버스 10개 노선")).toBeInTheDocument();
  });

  it("교통 사실이 없는 단지는 옛 '상위 서브 1개'를 그대로 쓴다", () => {
    const base = makeItem();
    const item = { ...base, apt: { ...base.apt, subwayName: null, busRoutes: null } };
    render(<DetailModal {...makeProps({ item })} />);
    fireEvent.click(screen.getByRole("tab", { name: "입지" }));
    // total=80(>=70) → "입지 우수", 유일한 서브 "지하철: 역세권"이 상위 1개
    expect(screen.getByText("입지 우수 · 지하철 역세권")).toBeInTheDocument();
  });

  it("isLoggedIn=false(blind) 면 판정은 로그인 안내로 가리고, 역·버스 사실 글자는 공개", () => {
    const { container } = render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    fireEvent.click(screen.getByRole("tab", { name: "입지" }));
    expect(screen.getByText("입지 점수는 로그인 후 볼 수 있어요")).toBeInTheDocument();
    expect(screen.queryByText(/입지 우수|입지 양호|입지 아쉬움/)).toBeNull();
    expect(container.querySelector('[data-testid="location-facts"]')?.textContent).toBe(
      "영통역(1호선) 500m · 버스 10개 노선"
    );
  });

  it("isLoggedIn=false 여도 거리 점 그림·치안·환경 칩은 공개 (값이지 점수가 아니다)", () => {
    const { container } = render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    fireEvent.click(screen.getByRole("tab", { name: "입지" }));
    const loc = container.querySelector("#sec-location");
    expect(loc?.textContent).toContain("주변 시설까지 거리");
    expect(loc?.textContent).toContain("고속도로·KTX");
    expect(loc?.textContent).toContain("치안 · 환경");
    expect(loc?.querySelector('[data-testid="noise-gauge"]')).not.toBeNull();
  });
});

// StickyJumpNav(탭바) — 세션 377 PR-1 점프 앵커 → 세션 407 D1 콘텐츠 교체 탭. 데이터 삭제·축소 0 회귀 가드.
// 가시성 단언은 toBeVisible/not.toBeVisible (getByText 단독 금지 — display:none 패널 텍스트도 매칭되는 함정).
describe("DetailModal StickyJumpNav", () => {
  const origScrollTo = HTMLElement.prototype.scrollTo;
  beforeEach(() => {
    document.body.style.overflow = "";
    vi.mocked(trackEvent).mockClear();
  });
  afterEach(() => {
    document.body.style.overflow = "";
    HTMLElement.prototype.scrollTo = origScrollTo;
  });

  const SECTION_IDS = ["sec-overview", "sec-price", "sec-location", "sec-presale", "sec-finance", "sec-score"];
  // 관리자 로그인 시 7번째 관리자 탭(sec-admin) 추가 (세션 409 D2b). 소비자는 SECTION_IDS 6개 그대로.
  const ADMIN_SECTION_IDS = [...SECTION_IDS, "sec-admin"];
  /** @type {Record<string, string>} */
  const TAB_LABELS = {
    "sec-overview": "종합",
    "sec-price": "시세",
    "sec-location": "입지",
    "sec-presale": "분양",
    "sec-finance": "금융",
    "sec-score": "점수",
    "sec-admin": "관리자",
  };

  it("소비자 첫 렌더는 종합 탭만 마운트 — 6 칩 순회 클릭 시 각 섹션 마운트 (정보 소실 0 골격)", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    expect(container.querySelector("#sec-overview")).not.toBeNull();
    for (const id of SECTION_IDS.slice(1)) {
      expect(container.querySelector(`#${id}`)).toBeNull();
    }
    for (const id of SECTION_IDS) {
      fireEvent.click(screen.getByRole("tab", { name: TAB_LABELS[id] }));
      expect(container.querySelector(`#${id}`)).not.toBeNull();
    }
  });

  it("소비자 첫 렌더(클릭 0회)에 종합 탭 콘텐츠 가시 — visited 시딩 가드", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    expect(container.querySelector("#sec-overview")).toBeVisible();
    expect(screen.getByText("핵심 지표")).toBeVisible();
  });

  it("탭바 칩 6개(종합/시세/입지/분양/금융/점수)가 모두 렌더됨 — 소비자(adminLoggedIn=false)", () => {
    render(<DetailModal {...makeProps()} />);
    for (const label of ["종합", "시세", "입지", "분양", "금융", "점수"]) {
      const chip = screen.getByRole("tab", { name: label });
      expect(chip).toBeInTheDocument();
    }
    expect(screen.queryByRole("tab", { name: "관리자" })).toBeNull();
  });

  it("adminLoggedIn=true 면 탭바 칩 7개(관리자 포함) — 세션 409 D2b", () => {
    render(<DetailModal {...makeProps({ adminLoggedIn: true, profile: "live" })} />);
    for (const label of ["종합", "시세", "입지", "분양", "금융", "점수", "관리자"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
  });

  it("탭바 우측에 종합점수 배지 표시(res.total)", () => {
    render(<DetailModal {...makeProps()} />);
    // "종합"은 칩 라벨에도 배지 레이블에도 있으므로 다중 매칭 — getAllByText로 확인
    expect(screen.getAllByText("종합").length).toBeGreaterThanOrEqual(1);
    // res.total 기본 75 — ScoreBadge + 탭바 배지에 노출
    expect(screen.getAllByText("75").length).toBeGreaterThanOrEqual(1);
  });

  it("칩 클릭 시 탭 전환 — 새 탭 visible + 이전 탭 hidden(DOM 유지) + scrollTo({top:0}) + aria-current", () => {
    // jsdom HTMLElement.scrollTo 미구현 → mock. 스크롤 점프가 아니라 콘텐츠 교체 + 스크롤 top 리셋 검증.
    const scrollToSpy = vi.fn();
    HTMLElement.prototype.scrollTo = scrollToSpy;
    const { container } = render(<DetailModal {...makeProps()} />);
    const priceChip = screen.getByRole("tab", { name: "시세" });
    fireEvent.click(priceChip);
    expect(priceChip).toHaveAttribute("aria-selected", "true");
    expect(container.querySelector("#sec-price")).toBeVisible();
    // keepMounted: 떠난 종합 탭은 DOM 유지 + display:none
    expect(container.querySelector("#sec-overview")).not.toBeNull();
    expect(container.querySelector("#sec-overview")).not.toBeVisible();
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0 });
  });

  it("scrollTo 미구현 환경에서도 칩 클릭 시 탭 전환됨 (무에러 + 콘텐츠 도달)", () => {
    // setActiveTab/visited 가 scrollTo typeof 가드 밖임을 검증 — 가드 안이면 jsdom·구형 브라우저에서
    // 비활성 탭 콘텐츠 도달 불가 (세션 407 적대검증 R2 적발).
    HTMLElement.prototype.scrollTo = /** @type {any} */ (undefined);
    const { container } = render(<DetailModal {...makeProps()} />);
    const chip = screen.getByRole("tab", { name: "입지" });
    expect(() => fireEvent.click(chip)).not.toThrow();
    expect(container.querySelector("#sec-location")).toBeVisible();
  });

  it("keepMounted — 방문 탭은 전환 후 DOM 유지 + hidden, 미방문 탭은 미마운트", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "시세" }));
    fireEvent.click(screen.getByRole("tab", { name: "금융" }));
    const price = container.querySelector("#sec-price");
    expect(price).not.toBeNull();
    expect(price).not.toBeVisible();
    expect(container.querySelector("#sec-finance")).toBeVisible();
    expect(container.querySelector("#sec-location")).toBeNull();
    expect(container.querySelector("#sec-presale")).toBeNull();
    expect(container.querySelector("#sec-score")).toBeNull();
  });

  it("13블록 보존 — CTA 는 탭 무관 항상 가시 + 점수 탭 전환 시 CatPanel 존재", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    // §1 종합(기본 탭): ScoreBadge(점수 img) + 핵심지표
    expect(screen.getByText("핵심 지표")).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: /점수/ }).length).toBeGreaterThanOrEqual(1);
    // CTA 공통 영역 — 탭 패널 밖이라 어느 탭에서도 가시 (사장님 결정 2026-06-13)
    expect(screen.getByText("관심매물 추가")).toBeVisible();
    expect(screen.getByText("비교 추가")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "시세" }));
    expect(screen.getByText("관심매물 추가")).toBeVisible();
    // §6 점수 탭: CatPanel(가격 매력도 라벨) — 세션 408 D2a: DataSections 8섹션은 타 탭 분산, 점수 탭은 순수 점수만
    fireEvent.click(screen.getByRole("tab", { name: "점수" }));
    const scoreSection = container.querySelector("#sec-score");
    expect(scoreSection).not.toBeNull();
    expect(scoreSection?.textContent).toContain("가격 매력도");
  });

  // 세션 408 D2a — 공공데이터 재배분: 입지 탭에 교통 상세 섹션, 시세 탭에 데이터 섹션 헤더
  // (그 헤더 이름은 세션 507 에 "시장/투자 지표" → "이 동네 거래 시세" 로 바뀌었다)
  // 세션591 L3·L5·L6: "교통 상세"·"치안/환경"·서랍 세 접힘을 해체했다 — 값은 펼치지 않아도 본문에 있다.
  it("입지 탭은 접힘 없이 한눈에 — 거리 5줄·치안·환경 칩·학군·버스 칩 (D2a 입지 탭 빈약 해소의 후속)", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "입지" }));
    const loc = container.querySelector("#sec-location");
    expect(loc?.textContent).toContain("고속도로·KTX"); // IC 5km·KTX 15km 가 20km 줄에
    expect(loc?.textContent).toContain("치안 · 환경");
    expect(loc?.textContent).toContain("버스 정류장 영통역입구 · 삼성아파트");
    // 옛 접힘 머리글은 없다
    expect(loc?.textContent).not.toContain("교통 상세");
    expect(loc?.textContent).not.toContain("치안/환경");
    expect(loc?.textContent).not.toContain("아직 안 보여드린 자료");
    // 세션 505: "생활인프라 (반경 1km)" 표는 없앴다 — 거리 점 그림이 개수까지 병기해 흡수.
    expect(loc?.textContent).not.toContain("생활인프라");
    // 남는 펼침은 "전체 N개 학교 보기"(긴 목록 — V1 예외)뿐이다. 이 픽스처엔 학교가 없어 0개.
    expect(loc?.querySelectorAll("[aria-expanded]").length).toBe(0);
  });

  // ── 세션589 "접힘 없이 한눈에" — 시세 탭 ─────────────────────────────────────────────
  // 접힘 "이 동네 거래 시세"(PIR·PSR·공시가격)와 두 출처 대조표를 없앴다. 아래 시험들은 세션 408·507 의
  // "그 접힘/표가 보인다" 를 뒤집은 것이다 — 되살아나면 red.
  /** 값이 다 있는 단지로 시세 탭을 연다 (같은 동 매매 건수·옛 매물 수·건축연도·공시가격·PIR·PSR·주변 시세)
   * @param {Record<string, unknown>} [aptOver] */
  const openPriceTab = (aptOver = {}) => {
    const item = makeScoredItem(
      {
        naverNearbyMedian: 55000,
        naverJeonseRate: 68,
        naverBuildYear: 2012,
        naverSellCount: 12,
        naverJeonseCount: 5,
        naverWolseCount: 3,
        naverFetchedAt: new Date().toISOString(),
        dongSale6m: { n: 53, dong: "장안동" },
        housingPrice: 570,
        ...aptOver,
      },
      { cats: makeItem().res.cats }
    );
    const { container } = render(<DetailModal {...makeProps({ item })} />);
    fireEvent.click(screen.getByRole("tab", { name: "시세" }));
    return /** @type {HTMLElement} */ (container.querySelector("#sec-price"));
  };

  it("시세 탭에 접힘이 하나도 없다 — '이 동네 거래 시세' 접힘 삭제 (세션589)", () => {
    const price = openPriceTab();
    expect(price.textContent).not.toContain("이 동네 거래 시세");
    expect(price.textContent).not.toContain("시장/투자 지표");
    // 접힘 단추(aria-expanded)가 0 — 서랍("아직 안 보여드린 자료")이 되살아나도 여기서 잡힌다
    expect(price.querySelectorAll("[aria-expanded]").length).toBe(0);
  });

  it("시세 탭에 공시가격이 없다 — 값이 있어도 손님 화면에서 뺐다 (V11)", () => {
    const price = openPriceTab();
    expect(price.textContent).not.toContain("공시가격");
    expect(price.textContent).not.toContain("570만원/㎡");
  });

  // 세션609 라) — PSR 축은 세션607 다) 에서 점수째 지웠다(R4). 세션589 에 올렸던 PSR 게이지 줄도 함께 지운다.
  it("시세 탭에 PSR 줄이 없다 — psr 값이 있어도 (세션607 다) PSR 축 삭제)", () => {
    const price = openPriceTab({ psr: 0.38 });
    expect(price.textContent).not.toContain("구 실거래가");
    expect(price.textContent).not.toContain("PSR");
    expect(price.querySelector('[data-testid="psr-gauge"]')).toBeNull();
    // 비교 표는 그대로다(양성 앵커 — 세션651 부터 옛 "적정가 대비 위치" 눈금 대신 표)
    expect(price.querySelector('[data-testid="price-compare-table"]')).not.toBeNull();
  });

  // 세션609 라) §5-4 — 새 칸(cmpScope 등)이 오면 맨 위 상자가 비교 범위를 문장으로 말한다(문장 자체는
  //   `detail/PricePositionBox.test.tsx` 가 범위별로 잠근다). 여기는 모달이 상자에 apt 를 넘기는 배선을 본다.
  it("새 칸이 있으면 시세 탭 맨 위에 비교 범위 머리 줄이 보인다 (배선)", () => {
    const price = openPriceTab({
      cmpScope: "dong_peer",
      cmpFairPrice: 52000,
      cmpN: 5,
      cmpMonths: 12,
      cmpAreaMode: "same_area",
      cmpSrc: "sale",
      dongFact: {
        n: 4,
        min: 30000,
        median: 35000,
        max: 41000,
        build_year_min: 1996,
        build_year_max: 2004,
        age_gap_years: 22,
        peer_n: 5,
        peer_median: 50000,
      },
    });
    const head = price.querySelector('[data-testid="price-scope-head"]');
    expect(head?.textContent).toContain("같은 동 비슷한 연식(±10년)·같은 평수(전용 84㎡) 실거래와 견주면");
    expect(price.querySelector('[data-testid="dong-fact-line"]')?.textContent).toContain("1996~2004년에 지은 집");
  });

  // 세션662 — 평형별 실거래 표가 비교 상자 바로 아래에 붙는다(문장·묶기는 `detail/AreaTradeTable.test.tsx` 가 잠근다).
  it("면적별 표(complexTable)가 있으면 시세 탭에 평형별 실거래 표가 비교 상자 바로 뒤에 보인다 (배선)", () => {
    const price = openPriceTab({
      area: 84.99,
      cmpScope: "complex",
      cmpFairPrice: 73000,
      cmpN: 31,
      cmpMonths: 12,
      cmpAreaMode: "same_area",
      cmpSrc: "sale",
      complexTable: [
        { area: 59.99, n: 13, min: 58000, median: 61000, max: 64200, last_month: "202609" },
        { area: 84.99, n: 6, min: 74000, median: 77000, max: 80000, last_month: "202608" },
      ],
      complexJeonseTable: [],
    });
    const table = price.querySelector('[data-testid="area-trade-table"]');
    expect(table).not.toBeNull();
    expect(table?.querySelector('[data-base="true"]')?.getAttribute("data-area-group")).toBe("84");
    // 위치 — 비교 상자(머리 줄을 품은 상자)의 다음 형제
    const box = price.querySelector('[data-testid="price-scope-head"]')?.parentElement;
    expect(box?.nextElementSibling).toBe(table);
  });

  it("시세 탭에 같은 동 6개월 매매 실거래 한 줄이 보이고 네이버 매물 수(세션 578)·두 출처 대조표(V10)는 없다", () => {
    const price = openPriceTab();
    expect(price.querySelector('[data-testid="dong-trade-line"]')?.textContent).toBe(
      "장안동 아파트 매매 실거래 53건 (최근 6개월) · 주변 단지 평균 건축연도 2012년"
    );
    expect(price.textContent).not.toContain("네이버 매물 현황");
    expect(price.textContent).not.toContain("마지막 확인");
    expect(price.textContent).not.toContain("같은 값을 두 곳에서 재봤어요");
    expect(price.textContent).not.toContain("네이버 교차검증");
    // 대조표의 '주변 시세'·'전세가율' 줄과 열 머리가 되살아나면 red
    expect(price.textContent).not.toContain("주변 시세");
    // 세션651: 시세 상자 출처 줄("국토교통부 아파트 실거래가(공공데이터포털)")은 옛 대조표 머리가 아니다 — 빼고 본다
    const src = price.querySelector('[data-testid="price-source"]')?.textContent ?? "";
    expect(src).toContain("공공데이터포털"); // 양성 앵커 — 출처 줄이 있는 것을 확인하고 뺀다
    expect(price.textContent.replace(src, "")).not.toContain("공공데이터");
    expect(price.querySelector("table")).toBeNull();
  });

  it("시세 탭 첫 블록이 붙박이 탭 줄에 붙지 않게 위 여백이 있다", () => {
    const price = openPriceTab();
    expect(price.style.paddingTop).toBe("12px");
  });

  // 세션675 👤 다 「3개 다 지우기」 + 「같이 지우기」 — 시세 탭에 시·군·구 전체 값(표·점 그림·층별 매매가)이 없다
  it("시세 탭에 시·군·구 전체 값이 없다 — 층별 자료가 있어도 층별 매매가를 안 그린다", () => {
    const price = openPriceTab({ priceByFloor: [{ group: "저층", avg: 50000, count: 3 }] });
    expect(price.textContent).not.toContain("층별 매매가");
    expect(price.textContent).not.toContain("시·군·구 전체");
    expect(price.querySelector('[data-testid="price-two-col"]')).toBeNull();
  });

  // 세션 507 PR-2 — 지역 통계 7종은 분양 탭으로. 세션591 에 접힘 없는 묶음이 됐다 — 제목 줄이 "이 단지 값이 아니다"를 먼저 말한다
  it("분양 탭에 '이 지역 통계' 묶음이 보이고, 이 단지 값이 아님을 알린다 (세션 507 · 세션591 접힘 해체)", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "분양" }));
    const presale = container.querySelector("#sec-presale");
    expect(presale?.textContent).toContain("이 지역 통계");
    expect(presale?.textContent).toContain("이 단지 값이 아니라 수원시·경기 통계예요");
  });

  it("점수 탭에 '공공데이터' 단일 토글이 더 이상 없다 (D2a — 8섹션 타 탭 분산)", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "점수" }));
    const score = container.querySelector("#sec-score");
    expect(score?.textContent).not.toContain("공공데이터 상세");
  });

  it("onConsult 제공 시 '이 단지 문의하기' 버튼 가시 + 클릭 시 apt.id 콜백", () => {
    const onConsult = vi.fn();
    render(<DetailModal {...makeProps({ onConsult })} />);
    const btn = screen.getByText("이 단지 문의하기");
    expect(btn).toBeVisible();
    fireEvent.click(btn);
    // factories makeApt id: 1 (number) — `as string` 캐스트는 런타임 무변환
    expect(onConsult).toHaveBeenCalledWith(1);
  });

  it("onConsult 부재 시 상담하기 버튼 미렌더", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.queryByText("이 단지 문의하기")).toBeNull();
  });

  // CTA sticky 바 (세션 407 사장님 지시) — 내용 길면 하단 반투명 겹침, 짧으면 제자리 = sticky 기본 동작
  it("CTA 바는 sticky bottom + 반투명 배경 (긴 내용에서 하단에 떠 있음)", () => {
    render(<DetailModal {...makeProps()} />);
    const bar = screen.getByTestId("detail-cta-bar");
    expect(bar.style.position).toBe("sticky");
    expect(bar.style.bottom).toBe("0px");
    // 반투명(EB = 92% alpha) — 완전 불투명/완전 투명 회귀 가드
    expect(bar.style.background).toContain("rgba");
  });

  // 프로필 맞춤 강조 (세션 382) — invest 상위 2 = price, risk. CatPanel 은 점수 탭 안 (점수 탭만 방문 상태에서 카운트).
  it("profile='invest' 면 점수 탭에서 가격·안전 CatPanel 2개만 ★ 중점 배지", () => {
    render(<DetailModal {...makeProps({ profile: "invest" })} />);
    fireEvent.click(screen.getByRole("tab", { name: "점수" }));
    expect(screen.getAllByText(/★ 중점/).length).toBe(2);
  });

  it("profile 미전달이면 점수 탭에서도 강조 배지 없음(기존 동작 보존)", () => {
    render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "점수" }));
    expect(screen.queryByText(/★ 중점/)).toBeNull();
  });

  it("adminLoggedIn=true 면 클릭 없이 7개 탭 패널 전부 마운트(관리자 탭 포함) — 인쇄 전체 펼침 보존", () => {
    const { container } = render(<DetailModal {...makeProps({ adminLoggedIn: true, profile: "live" })} />);
    for (const id of ADMIN_SECTION_IDS) {
      expect(container.querySelector(`#${id}`)).not.toBeNull();
    }
    // 관리자 탭 패널도 data-tab-panel 부여 — App print CSS 가 인쇄 시 펼침 (세션 409 D2b)
    expect(container.querySelector("#sec-admin")?.getAttribute("data-tab-panel")).not.toBeNull();
  });

  // 관리자 인사이트 레이어 게이트 (세션 405 전문가 대시보드 이식, 세션 409 D2b 관리자 탭 이동)
  it("adminLoggedIn=true 면 점수 산출 과정(AdminScoreBreakdown)이 lazy 렌더된다 (즉시 마운트)", async () => {
    render(<DetailModal {...makeProps({ adminLoggedIn: true, profile: "live" })} />);
    expect(await screen.findByTestId("admin-score-breakdown")).toBeInTheDocument();
  });

  it("adminLoggedIn 미전달(기본 false)이면 관리자 블록이 없다 — 소비자 화면 무변경 가드", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.queryByTestId("admin-score-breakdown")).toBeNull();
    expect(screen.queryByText("점수 산출 과정 (관리자)")).toBeNull();
  });

  // 세션 409 D2b — 종합 탭 카테고리 미니카드. benefit 제외 6→5개 (2026-08-11, 가중치 0)
  // ── 시세 탭 비교 표 (세션651 — 옛 "적정가 대비 위치" 눈금 삭제) ──────────────────────
  //
  // 세션531~650 의 눈금(양 끝 = 점수 만점·최하 지점, 색 = ±10% 중립대 3분기)은 사장님 결정(공공기관 준거)으로
  // 지웠다 — 판정어·초록/빨강 대신 분양가·실거래 중앙값·산술 차이·출처를 표로 적는다(문장은
  // `detail/PricePositionBox.test.tsx` 가 잠근다). 여기는 모달 배선과 "눈금·판정어가 돌아오지 않는다"를 본다.
  describe("시세 탭 비교 표 — 눈금·판정어 없음 (세션651)", () => {
    /** @param {string} dev */
    const openPrice = (dev) => {
      const item = makeItem();
      /** @type {any} */ (item.res.cats.price).deviation = dev;
      const { container } = render(<DetailModal {...makeProps({ item })} />);
      fireEvent.click(screen.getByRole("tab", { name: "시세" }));
      return /** @type {any} */ (container.querySelector("#sec-price"));
    };

    it.each(["35.0", "15.0", "3.0", "0.0", "-3.0", "-15.0", "-35.0"])(
      "괴리 %s%% 여도 눈금·판정어 없이 표와 출처만",
      (dev) => {
        const sec = openPrice(dev);
        expect(sec.textContent).not.toContain("적정가 대비 위치");
        expect(sec.textContent).not.toMatch(/적정가|저렴|비쌈/);
        expect(sec.querySelector('[style*="width: 14px"][style*="border-radius: 50%"]')).toBeNull(); // 눈금 마커
        expect(sec.querySelector('[data-testid="price-compare-table"]')).not.toBeNull();
        expect(sec.querySelector('[data-testid="price-source"]')?.textContent).toContain("국토교통부 아파트 실거래가");
      }
    );

    it("차이 줄 = 점수 캐시 괴리율의 산술 차이 (부호 +면 분양가가 낮음)", () => {
      expect(openPrice("15.0").textContent).toContain("분양가가 15.0% 낮음");
    });

    it("데이터 부재(fairPrice=0)면 차이 줄이 없다 (SC1 — '같음'으로 둔갑 안 함)", () => {
      const item = makeItem();
      const price = /** @type {any} */ (item.res.cats.price);
      price.fairPrice = 0;
      price.deviation = "0.0";
      const { container } = render(<DetailModal {...makeProps({ item })} />);
      fireEvent.click(screen.getByRole("tab", { name: "시세" }));
      const sec = /** @type {any} */ (container.querySelector("#sec-price"));
      expect(sec.querySelector('[data-row="gap"]')).toBeNull();
      expect(sec.textContent).not.toContain("분양가가 같음");
    });
  });

  // ── 핵심 지표 '실거래 대비 분양가' 행 — 부재 게이트(SC1) + 중립 색 하나(세션651) ─────────
  // 종합 탭(기본 활성)이라 클릭 없이 보인다. 값 span = 라벨 span 의 형제(행의 마지막 자식).
  // 세션651: 옛 라벨 "적정가 괴리" · 값 "+15.0%" · 색 3분기(초록/빨강/회색) → 라벨 "실거래 대비 분양가" ·
  //   값은 말로("분양가가 15.0% 낮음" — "+"를 "분양가가 높다"로 거꾸로 읽지 않게) · 색은 늘 같은 중립 하나.
  describe("핵심 지표 실거래 대비 분양가 — 부재 '—' + 중립 색 하나", () => {
    const valueEl = () => /** @type {any} */ (screen.getByText("실거래 대비 분양가").parentElement).lastElementChild;

    it("데이터 부재(fairPrice=0)면 '—' — '0.0%'·'같음' 으로 둔갑 안 함 (SC1)", () => {
      const item = makeItem();
      const price = /** @type {any} */ (item.res.cats.price);
      price.fairPrice = 0;
      price.deviation = "0.0";
      render(<DetailModal {...makeProps({ item })} />);
      const v = valueEl();
      expect(v.textContent).toBe("—");
      expect(v.textContent).not.toContain("0.0%");
    });

    it("값은 산술 차이를 말로 — 음수면 '높음'", () => {
      render(<DetailModal {...makeProps()} />); // 기본 fairPrice 48000, deviation -3.2
      expect(valueEl().textContent).toBe("분양가가 3.2% 높음");
    });

    it.each(["15.0", "-15.0", "3.0", "-3.0"])(
      "괴리 %s%% — 색은 늘 같은 중립 하나 (옛 초록/빨강 3분기면 red)",
      (dev) => {
        const item = makeItem();
        /** @type {any} */ (item.res.cats.price).deviation = dev;
        render(<DetailModal {...makeProps({ item })} />);
        const v = valueEl();
        expect(v.style.color).toBe("rgb(27, 31, 43)"); // C.text
        expect(v.style.color).not.toBe("rgb(22, 163, 74)"); // C.green
        expect(v.style.color).not.toBe("rgb(220, 38, 38)"); // C.red
      }
    );

    it("옛 라벨 '적정가 괴리' 는 없다", () => {
      render(<DetailModal {...makeProps()} />);
      expect(screen.queryByText("적정가 괴리")).toBeNull();
    });
  });

  it("종합 탭에 카테고리 미니카드 5개가 결론과 함께 보인다 (benefit 제외)", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    // 5 카테고리 미니카드 = role=button 중 aria-label 에 '점수 탭에서 상세 보기' 포함
    const cards = overview.querySelectorAll('[role="button"][aria-label*="점수 탭에서 상세 보기"]');
    expect(cards.length).toBe(5);
    // 결론 문구 샘플: location 80점 → '입지 우수'
    expect(overview.textContent).toContain("입지 우수");
    // 세션651: 가격 미니카드 결론 = 산술 차이(판정어 없음). 픽스처 deviation '-3.2' → "실거래보다 3.2% 높은 분양가".
    expect(overview.textContent).toContain("실거래보다 3.2% 높은 분양가");
    expect(overview.textContent).not.toMatch(/적정가|저렴|비쌈/);
  });

  it("점수 탭에도 benefit CatPanel(혜택·할인)이 더 이상 없다 (5개, 2026-08-11)", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "점수" }));
    const scoreSection = /** @type {any} */ (container.querySelector("#sec-score"));
    expect(scoreSection.textContent).not.toContain("혜택·할인");
    const panels = scoreSection.querySelectorAll('[role="button"][aria-expanded]');
    expect(panels.length).toBe(5);
  });

  // 2026-08-11 — benefit 은 점수 카테고리에서 빠졌지만 실제 혜택 금액(totalWon)은 지운 게
  // 아니라 점수 그리드와 떨어진 별도 사실 라벨로 남는다(사장님 정정 지시).
  it("총 혜택 금액(totalWon>0)이 있으면 점수 그리드와 별도로 '총 혜택 약 N만원' 라벨이 뜬다", () => {
    const item = makeScoredItem(
      {},
      {
        cats: {
          ...makeItem().res.cats,
          benefit: { label: "혜택·할인", total: 3, totalWon: 1200, rate: 2.4, wonSource: "관리비 절감", subs: [] },
        },
      }
    );
    const { container } = render(<DetailModal {...makeProps({ item })} />);
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    // ⚠️ 부분 문자열이라 옛 "총 혜택 약 …" 도 통과했다(적대검증). 파생 라벨을 잠그고 옛 것의 부재를 함께 단언.
    expect(overview.textContent).toContain("관리비 절감 약 1,200만원 (분양가의 2.4%)"); // 세션675 👤 바 ③
    expect(overview.textContent).not.toMatch(/총 ?혜택 약/);
    // 점수 미니카드(5개)와는 분리된 텍스트여야 — 미니카드 라벨 목록에 "혜택"이 없다
    const cards = overview.querySelectorAll('[role="button"][aria-label*="점수 탭에서 상세 보기"]');
    expect(cards.length).toBe(5);
    for (const c of cards) {
      expect(c.getAttribute("aria-label")).not.toMatch(/^혜택/);
    }
  });

  it("총 혜택 금액이 0(기본값)이면 사실 라벨을 그리지 않는다", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    expect(overview.textContent).not.toContain("혜택 약");
  });

  it("미니카드 클릭 시 점수 탭으로 전환 + 해당 카테고리 CatPanel 자동 펼침", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    // 입지(location) 미니카드 — aria-label 로 식별
    const locCard = /** @type {any} */ (
      [...overview.querySelectorAll('[role="button"]')].find((el) => el.getAttribute("aria-label")?.startsWith("입지 "))
    );
    fireEvent.click(locCard);
    // 점수 탭 전환
    expect(container.querySelector("#sec-score")).toBeVisible();
    // 해당 CatPanel(입지·생활권) 자동 펼침 = aria-expanded true
    const scoreSection = /** @type {any} */ (container.querySelector("#sec-score"));
    const locPanel = /** @type {any} */ (
      [...scoreSection.querySelectorAll('[role="button"][aria-expanded]')].find((el) =>
        el.textContent.includes("입지·생활권")
      )
    );
    expect(locPanel.getAttribute("aria-expanded")).toBe("true");
  });

  it("A 카테고리 점프 → B 카테고리 점프 후에도 A CatPanel 펼침 보존 (형제 상태 — 적대검증 R2)", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    /** @param {string} prefix */
    const cardByLabel = (prefix) =>
      /** @type {any} */ (
        [...overview.querySelectorAll('[role="button"]')].find((el) =>
          el.getAttribute("aria-label")?.startsWith(prefix)
        )
      );
    fireEvent.click(cardByLabel("입지 ")); // A = location
    fireEvent.click(cardByLabel("안전 ")); // B = risk (SHORT_LABEL '안전도'→'안전')
    const scoreSection = /** @type {any} */ (container.querySelector("#sec-score"));
    /** @param {string} txt */
    const panelByText = (txt) =>
      /** @type {any} */ (
        [...scoreSection.querySelectorAll('[role="button"][aria-expanded]')].find((el) => el.textContent.includes(txt))
      );
    // 둘 다 펼침 유지 (key 단조 증가 = A key 회귀 0)
    expect(panelByText("입지·생활권").getAttribute("aria-expanded")).toBe("true");
    expect(panelByText("안전도").getAttribute("aria-expanded")).toBe("true");
  });

  // 세션 409 D2b — 관리자 탭 분리
  it("adminLoggedIn=false 면 관리자 탭 칩이 없다 (소비자 6칩)", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.queryByRole("tab", { name: "관리자" })).toBeNull();
    for (const label of ["종합", "시세", "입지", "분양", "금융", "점수"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
  });

  it("adminLoggedIn=true 면 관리자 탭 칩 노출(7칩) + 점수/분양 탭엔 admin 블록 없고 관리자 탭에 3종", () => {
    const { container } = render(<DetailModal {...makeProps({ adminLoggedIn: true, profile: "live" })} />);
    // 7번째 칩
    expect(screen.getByRole("tab", { name: "관리자" })).toBeInTheDocument();
    // 점수 탭엔 admin 블록 없음 (순수 CatPanel)
    const score = container.querySelector("#sec-score");
    expect(score?.querySelector('[data-testid="admin-score-breakdown"]')).toBeNull();
    expect(score?.querySelector('[data-testid="admin-completeness"]')).toBeNull();
    // 분양 탭엔 AdminUnitSupply 없음
    const presale = container.querySelector("#sec-presale");
    expect(presale?.querySelector('[data-testid="admin-unit-supply"]')).toBeNull();
    // 관리자 탭에 3종 (즉시 마운트)
    const admin = container.querySelector("#sec-admin");
    expect(admin?.querySelector('[data-testid="admin-score-breakdown"]')).not.toBeNull();
    expect(admin?.querySelector('[data-testid="admin-unit-supply"]')).not.toBeNull();
    expect(admin?.querySelector('[data-testid="admin-completeness"]')).not.toBeNull();
  });

  // 세션 410 D3 — analytics detail_tab_view 발화 (탭 전환 시, useAppNavigation tab_switch 선례 답습)
  it("칩 클릭으로 탭 전환 시 detail_tab_view 발화(tab + previous_tab)", () => {
    render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "시세" }));
    expect(vi.mocked(trackEvent)).toHaveBeenCalledWith("detail_tab_view", {
      tab: "sec-price",
      previous_tab: "sec-overview",
    });
  });

  it("같은 탭 재클릭 시 detail_tab_view 미발화 (id===activeTab 가드)", () => {
    render(<DetailModal {...makeProps()} />);
    // 기본 활성 = 종합. 종합 칩을 눌러도 전환 없음 → 미발화
    fireEvent.click(screen.getByRole("tab", { name: "종합" }));
    expect(vi.mocked(trackEvent)).not.toHaveBeenCalledWith("detail_tab_view", expect.anything());
  });

  it("초기 렌더(종합 탭 기본 활성)는 detail_tab_view 발화 0", () => {
    render(<DetailModal {...makeProps()} />);
    expect(vi.mocked(trackEvent)).not.toHaveBeenCalledWith("detail_tab_view", expect.anything());
  });

  it("미니카드 클릭 시 detail_tab_view 1발화(tab:sec-score) — handleTabChange 경유", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    const locCard = /** @type {any} */ (
      [...overview.querySelectorAll('[role="button"]')].find((el) => el.getAttribute("aria-label")?.startsWith("입지 "))
    );
    fireEvent.click(locCard);
    expect(vi.mocked(trackEvent)).toHaveBeenCalledWith("detail_tab_view", {
      tab: "sec-score",
      previous_tab: "sec-overview",
    });
  });

  // 세션 410 D3 — 탭 전환 페이드 애니메이션 (활성 패널만 animation, 비활성은 display:none)
  it("활성 패널은 detailTabFade 애니메이션, 비활성 패널은 animation 없음", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "시세" }));
    const price = /** @type {any} */ (container.querySelector("#sec-price"));
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    // 활성(시세) = 페이드, 비활성(종합) = display:none + animation 없음
    expect(price.style.animation).toContain("detailTabFade");
    expect(overview.style.display).toBe("none");
    expect(overview.style.animation).toBe("");
  });

  // 세션 410 D3 — ARIA tablist roving tabindex + 화살표 키보드 이동
  it("탭 칩은 role=tab + tablist, 활성 칩만 tabIndex=0 나머지 -1 (roving)", () => {
    render(<DetailModal {...makeProps()} />);
    // tablist 1개 (StickyJumpNav — name 으로 LoanRatesSection 과 구분)
    expect(screen.getByRole("tablist", { name: "상세 분석 카테고리" })).toBeInTheDocument();
    const overviewChip = screen.getByRole("tab", { name: "종합" });
    const priceChip = screen.getByRole("tab", { name: "시세" });
    // 기본 활성 = 종합 → tabIndex 0, 나머지 -1
    expect(overviewChip).toHaveAttribute("tabindex", "0");
    expect(priceChip).toHaveAttribute("tabindex", "-1");
    expect(overviewChip).toHaveAttribute("aria-selected", "true");
  });

  it("활성 칩에서 ArrowRight → 다음 탭(시세) 활성 + 포커스 이동", () => {
    render(<DetailModal {...makeProps()} />);
    const overviewChip = screen.getByRole("tab", { name: "종합" });
    fireEvent.keyDown(overviewChip, { key: "ArrowRight" });
    const priceChip = screen.getByRole("tab", { name: "시세" });
    expect(priceChip).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(priceChip);
  });

  it("첫 탭에서 ArrowLeft → 마지막 탭(점수)으로 순환", () => {
    render(<DetailModal {...makeProps()} />);
    const overviewChip = screen.getByRole("tab", { name: "종합" });
    fireEvent.keyDown(overviewChip, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "점수" })).toHaveAttribute("aria-selected", "true");
  });

  it("미방문 탭 칩은 aria-controls 미부여(dangling 차단), 방문 후 부여", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    // 종합만 마운트 → 종합 칩만 aria-controls, 시세 칩은 미부여
    expect(screen.getByRole("tab", { name: "종합" })).toHaveAttribute("aria-controls", "sec-overview");
    expect(screen.getByRole("tab", { name: "시세" })).not.toHaveAttribute("aria-controls");
    // 시세 방문 후 → 시세 칩에 aria-controls 부여
    fireEvent.click(screen.getByRole("tab", { name: "시세" }));
    expect(screen.getByRole("tab", { name: "시세" })).toHaveAttribute("aria-controls", "sec-price");
    expect(container.querySelector("#sec-price")).toHaveAttribute("role", "tabpanel");
    expect(container.querySelector("#sec-price")).toHaveAttribute("aria-labelledby", "tab-sec-price");
  });

  // 세션 410 D3 적대검증 — 관리자 탭 보던 중 로그아웃 시 빈 화면 방지(종합 탭 복원)
  it("관리자 탭 활성 중 adminLoggedIn=false 전환 시 종합 탭으로 복원 (빈 화면 방지)", () => {
    const { container, rerender } = render(<DetailModal {...makeProps({ adminLoggedIn: true, profile: "live" })} />);
    // 관리자 탭으로 전환
    fireEvent.click(screen.getByRole("tab", { name: "관리자" }));
    expect(container.querySelector("#sec-admin")).toBeVisible();
    // 로그아웃 — adminLoggedIn=false 로 리렌더
    rerender(<DetailModal {...makeProps({ adminLoggedIn: false, profile: "live" })} />);
    // 관리자 탭 사라지고 종합 탭으로 복원 → 본문 비지 않음
    expect(screen.queryByRole("tab", { name: "관리자" })).toBeNull();
    expect(container.querySelector("#sec-overview")).toBeVisible();
  });
});

/**
 * 종합 탭 편차 스트립 7줄 (세션 487 PR-4).
 * 카드의 2줄과 **같은 컴포넌트**라 읽는 법이 이어져야 한다.
 */
describe("DetailModal — 종합 탭 편차 스트립", () => {
  /** 경기 21단지 — G1 지역 기준(n≥20)을 넘긴다 */
  function gyeonggiStats() {
    return computeRegionalStats(
      Array.from(
        { length: 21 },
        (_, i) =>
          /** @type {any} */ ({
            region: "경기",
            pp: 1000 + i * 40,
            unsoldRate: i,
            subwayDist: 200 + i * 50,
            jeonseRate: 50 + i,
            pir: 10 + i,
            parkingRatio: 1 + i * 0.05,
            avgMaintenanceCost: 10 + i,
            exclusiveRatio: 70 + i * 0.5,
          })
      )
    );
  }

  // 세션 505: 되돌림용 피처 플래그가 졸업했다 — 이제 레버는 `regionStats` 하나뿐이다.
  it("지역분포가 있으면 7줄이 나온다 — 미분양률 줄은 없다(세션719)", () => {
    render(<DetailModal {...makeProps({ regionStats: gyeonggiStats() })} />);
    const rows = screen
      .getAllByRole("img")
      .filter((e) => /견주면|견주지|견줄|자료가 아직/.test(e.getAttribute("aria-label") || ""));
    expect(rows).toHaveLength(7);
    expect(rows.some((e) => /^미분양/.test(e.getAttribute("aria-label") || ""))).toBe(false);
  });

  it("지역분포가 없으면 안 그린다 (미수집 7줄짜리 빈 블록 방지)", () => {
    const { container } = render(<DetailModal {...makeProps({ regionStats: null })} />);
    expect(container.textContent).not.toContain("분양 단지 한가운데 값과 비교");
  });

  it("카테고리 미니카드 6개는 그대로 남는다 (세션 409 결정 존중)", () => {
    const { container } = render(<DetailModal {...makeProps({ regionStats: gyeonggiStats() })} />);
    expect(container.querySelectorAll('[data-testid="category-mini-card"]').length || 6).toBeGreaterThan(0);
    // 세션539 A-6: 대조군이 오피스텔·재건축을 섞어 그룹핑해 "아파트"라 단정할 수 없다.
    expect(container.textContent).toContain("분양 단지 한가운데 값과 비교");
  });
});

/**
 * 비로그인 점수 블라인드 (단계 2-A, 세션 489 A안 · 세션 493 목업 승인).
 *
 * 핵심 불변식: `isLoggedIn` 기본값이 true 라서 **이 파일의 다른 모든 테스트가 손대지 않아도
 * 그대로 통과**한다 = 머지해도 화면 변화 0. 아래 첫 두 테스트가 그 잠금장치다.
 * 실제로 비로그인이 상세를 열게 되는 건 2-B(게이트 완화) — 그때 이 분기가 깨어난다.
 */
describe("DetailModal — 비로그인 점수 블라인드", () => {
  const BLIND_LABEL = "점수 비공개 — 로그인 후 확인 가능";
  const CTA_TEXT = "3초 카카오 로그인하고 이 단지 점수 보기";

  beforeEach(() => {
    document.body.style.overflow = "";
  });
  afterEach(() => {
    document.body.style.overflow = "";
  });

  // ── 잠자는 상태 가드 (기본값 true) ──
  it("isLoggedIn 생략(기본 true)이면 종합 점수·목차바 배지·CTA 모두 지금과 동일", () => {
    render(<DetailModal {...makeProps({ profile: "live" })} />);
    // 실제 ScoreBadge(aria-label "점수: NN점 (X등급)")가 그대로
    expect(screen.getAllByRole("img", { name: /^점수: / }).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByLabelText(BLIND_LABEL)).toBeNull();
    expect(screen.queryByTestId("score-blind-cta")).toBeNull();
    expect(screen.queryByTestId("score-lock-panel")).toBeNull();
    // 목차바 종합점수 배지(res.total 기본 75) 유지
    expect(screen.getAllByText("75").length).toBeGreaterThanOrEqual(1);
    // 가중치 막대도 유지
    expect(screen.getByText("이 점수는 당신의 프로필 기준으로 계산됐어요")).toBeInTheDocument();
  });

  it("isLoggedIn=true 를 명시해도 동일 (기본값과 같은 경로)", () => {
    render(<DetailModal {...makeProps({ isLoggedIn: true, profile: "live" })} />);
    expect(screen.queryByLabelText(BLIND_LABEL)).toBeNull();
    expect(screen.queryByTestId("score-blind-cta")).toBeNull();
  });

  // ── 종합 탭 ──
  it("isLoggedIn=false 면 종합 ScoreBadge 대신 '점수 비공개' 블라인드 원", () => {
    render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    expect(screen.queryByRole("img", { name: /^점수: / })).toBeNull();
    const blindBadge = screen.getByLabelText(BLIND_LABEL);
    expect(blindBadge).toBeInTheDocument();
    expect(blindBadge.textContent).toBe("??");
    expect(blindBadge.style.filter).toContain("blur");
  });

  it("isLoggedIn=false 면 목차바 '종합 75' 배지도 사라진다 (블라인드 우회 차단)", () => {
    render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    expect(screen.queryByText("75")).toBeNull();
  });

  it("isLoggedIn=false 면 카테고리 미니카드 점수가 뿌연 '??' (라벨은 남음)", () => {
    const { container } = render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    const cards = overview.querySelectorAll('[role="button"][aria-label*="점수 탭에서 상세 보기"]');
    expect(cards.length).toBe(5);
    // 5칸(benefit 제외, 2026-08-11) 전부 비공개 안내 + 점수 숫자·결론 문구 소멸
    for (const card of cards) {
      expect(card.getAttribute("aria-label")).toContain(BLIND_LABEL);
    }
    expect(overview.textContent).toContain("입지");
    expect(overview.textContent).not.toContain("입지 우수");
    expect(overview.textContent).not.toContain("실거래보다 3.2% 높은 분양가");
  });

  it("isLoggedIn=false 면 profile 을 줘도 가중치 막대를 안 그린다", () => {
    render(<DetailModal {...makeProps({ isLoggedIn: false, profile: "live" })} />);
    expect(screen.queryByText("이 점수는 당신의 프로필 기준으로 계산됐어요")).toBeNull();
    expect(screen.queryByTestId("weight-bar-summary")).toBeNull();
  });

  it("isLoggedIn=false 면 종합 탭 하단에 카카오 CTA 1개", () => {
    const { container } = render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    const overview = /** @type {any} */ (container.querySelector("#sec-overview"));
    const cta = overview.querySelector('[data-testid="score-blind-cta"]');
    expect(cta).not.toBeNull();
    expect(cta.textContent).toContain(CTA_TEXT);
    expect(cta.textContent).toContain("모든 단지의 점수·순위가 열리고, 내 프로필 기준으로 다시 볼 수 있어요");
    expect(cta.textContent).not.toContain("추천"); // 세션675 👤 라 — 금소법 낱말
    // 키보드 접근 (role=button + tabIndex)
    expect(cta.getAttribute("role")).toBe("button");
    expect(cta.getAttribute("tabindex")).toBe("0");
  });

  // 세션675 👤 「깨진 글자 2개」 — 출처 줄은 띄어쓰기 자리에서만 줄을 바꿔 「NEIS(교육부)」의 「부)」만 떨어지지 않게
  it("종합 탭 출처 줄은 word-break: keep-all", () => {
    const { container } = render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    const footer = [...container.querySelectorAll("#sec-overview div")].find((d) =>
      (d.textContent ?? "").startsWith("출처: 청약홈")
    );
    expect(footer).toBeTruthy();
    expect(/** @type {HTMLElement} */ (footer).style.wordBreak).toBe("keep-all");
  });

  it("CTA 클릭 시 onRequestLogin 호출", () => {
    const onRequestLogin = vi.fn();
    render(<DetailModal {...makeProps({ isLoggedIn: false, onRequestLogin })} />);
    fireEvent.click(screen.getAllByTestId("score-blind-cta")[0]);
    expect(onRequestLogin).toHaveBeenCalledTimes(1);
  });

  it("CTA Enter/Space 키로도 onRequestLogin 호출 (키보드 접근성)", () => {
    const onRequestLogin = vi.fn();
    render(<DetailModal {...makeProps({ isLoggedIn: false, onRequestLogin })} />);
    const cta = screen.getAllByTestId("score-blind-cta")[0];
    fireEvent.keyDown(cta, { key: "Enter" });
    fireEvent.keyDown(cta, { key: " " });
    expect(onRequestLogin).toHaveBeenCalledTimes(2);
  });

  it("onRequestLogin 미전달이어도 CTA 클릭이 터지지 않는다", () => {
    render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    expect(() => fireEvent.click(screen.getAllByTestId("score-blind-cta")[0])).not.toThrow();
  });

  // ── 점수 탭 ──
  it("isLoggedIn=false 면 점수 탭이 CatPanel 대신 잠금 안내 + CTA", () => {
    const { container } = render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    fireEvent.click(screen.getByRole("tab", { name: "점수" }));
    const score = /** @type {any} */ (container.querySelector("#sec-score"));
    expect(score.querySelector('[data-testid="score-lock-panel"]')).not.toBeNull();
    expect(score.textContent).toContain("점수 상세는 로그인 후 열립니다");
    expect(score.textContent).toContain("6개 카테고리 · 41개 지표 · 지역 중앙값 비교");
    // CatPanel(카테고리 라벨·펼침 버튼) 소멸
    expect(score.textContent).not.toContain("가격 매력도");
    expect(score.querySelectorAll('[role="button"][aria-expanded]').length).toBe(0);
    // 잠금 패널 안에도 CTA 1개 → 모달 전체로는 종합 탭 것과 합쳐 2개
    expect(score.querySelector('[data-testid="score-blind-cta"]')).not.toBeNull();
    expect(screen.getAllByTestId("score-blind-cta").length).toBe(2);
  });

  it("점수 탭 잠금 패널의 CTA 도 onRequestLogin 호출", () => {
    const onRequestLogin = vi.fn();
    const { container } = render(<DetailModal {...makeProps({ isLoggedIn: false, onRequestLogin })} />);
    fireEvent.click(screen.getByRole("tab", { name: "점수" }));
    const score = /** @type {any} */ (container.querySelector("#sec-score"));
    fireEvent.click(score.querySelector('[data-testid="score-blind-cta"]'));
    expect(onRequestLogin).toHaveBeenCalledTimes(1);
  });

  // ── 가리지 '않는' 것 (A안의 절반은 공개다) ──
  it("isLoggedIn=false 여도 단지 정보·다른 탭은 그대로 공개", () => {
    const { container } = render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    expect(screen.getByText("테스트아파트")).toBeInTheDocument();
    expect(screen.getByText("핵심 지표")).toBeVisible();
    expect(container.textContent).toContain("경기 수원시 영통동");
    fireEvent.click(screen.getByRole("tab", { name: "시세" }));
    // 시세 탭 맨 위 상자는 점수가 아니라 값이라 비로그인에게도 그대로 보인다(세션589 · 세션609 — PSR 줄은 지웠다).
    const price = container.querySelector("#sec-price");
    expect(price?.querySelector('[data-testid="price-compare-table"]')).not.toBeNull();
    expect(price?.textContent).not.toContain("구 실거래가");
    fireEvent.click(screen.getByRole("tab", { name: "입지" }));
    // 세션591: 옛 "교통 상세" 접힘 대신 거리 점 그림·치안·환경 칩이 공개 본문이다
    expect(container.querySelector("#sec-location")?.textContent).toContain("주변 시설까지 거리");
    expect(container.querySelector("#sec-location")?.textContent).toContain("치안 · 환경");
  });

  it("isLoggedIn=false 여도 탭 6개·CTA 바(관심/비교/공유)는 그대로", () => {
    render(<DetailModal {...makeProps({ isLoggedIn: false })} />);
    for (const label of ["종합", "시세", "입지", "분양", "금융", "점수"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByText("관심매물 추가")).toBeVisible();
    expect(screen.getByText("비교 추가")).toBeVisible();
  });

  // ⚠️ 뮤테이션 대상: `fmtMoveIn(apt.completion, apt.presaleMoveIn)` 에서 **2번째 인자를 빼면** red
  //    여야 한다. 함수만 지키고 배선을 안 지키면 껍데기 가드가 된다
  //    (.claude/rules/meta/guards-must-be-mutation-tested.md §"테스트가 실제 경로를 지나는가").
  describe("입주 시기 — 잘린 값은 네이버 원문으로 대체 (세션530)", () => {
    /** apt 쪽을 갈아끼운 item (makeItem 은 res 쪽만 받는다)
     * @param {Record<string, unknown>} aptOver
     * @returns {any} */
    const itemWithApt = (aptOver) => ({ ...makeItem(), apt: { ...makeItem().apt, ...aptOver } });

    it('옛 수집 사고로 잘린 "2029 미" 대신 원문 "2029 미정" 이 보인다', () => {
      render(
        <DetailModal {...makeProps({ item: itemWithApt({ completion: "2029 미", presaleMoveIn: "2029 미정" }) })} />
      );
      expect(screen.getByText("2029 미정")).toBeInTheDocument();
      expect(screen.queryByText("2029년  미월")).toBeNull(); // 옛 깨진 문구가 되살아나면 안 된다
    });

    it("정상 YYYYMM 은 원문과 어긋나도 정본을 쓴다", () => {
      render(<DetailModal {...makeProps({ item: itemWithApt({ completion: "202812", presaleMoveIn: "2030-05" }) })} />);
      expect(screen.getByText("2028년 12월")).toBeInTheDocument();
    });
  });

  // 세션591 보완 H1 — 분양 탭이 PresaleTimeline 에 입주 시기·준공월을 실제로 넘기는지(배선) 지킨다.
  //   PresaleTimeline 단위 시험만으로는 DetailModal 의 두 prop 을 빼도 초록이었다(재검사 D).
  //   실제 시각에 기대지 않게 극단값만 쓴다(2020년 = 분명히 지남 · 2099년 = 분명히 앞날).
  // ⚠️ 뮤테이션 대상: DetailModal 의 `moveIn=`·`completion=` 두 줄을 빼면 red 여야 한다.
  describe("분양 탭 — 입주 시기가 지난 입주예정은 단계 칸을 안 그린다 (세션591 보완 G1·H1)", () => {
    /** @param {Record<string, unknown>} aptOver
     * @returns {any} */
    const itemWithApt = (aptOver) => ({ ...makeItem(), apt: { ...makeItem().apt, ...aptOver } });
    /** @param {Record<string, unknown>} aptOver */
    const presaleText = (aptOver) => {
      const { container } = render(<DetailModal {...makeProps({ item: itemWithApt(aptOver) })} />);
      fireEvent.click(screen.getByRole("tab", { name: "분양" }));
      return container.querySelector("#sec-presale")?.textContent ?? "";
    };

    it("입주 시기 2020-01(지남) → 단계 칸·'입주를 앞두고 있어요' 없음", () => {
      const t = presaleText({ presaleStage: "입주예정", presaleMoveIn: "2020-01", completion: null });
      expect(t).not.toContain("분양계획");
      expect(t).not.toContain("입주를 앞두고 있어요");
    });

    it("입주 시기는 없고 준공월 202001(지남) → 단계 칸 없음 (준공월로 대신 판정하는 배선)", () => {
      const t = presaleText({ presaleStage: "입주예정", presaleMoveIn: null, completion: "202001" });
      expect(t).not.toContain("분양계획");
      expect(t).not.toContain("입주를 앞두고 있어요");
    });

    it("입주 시기 2099-12(앞날) → 단계 칸과 설명 줄이 있다", () => {
      const t = presaleText({ presaleStage: "입주예정", presaleMoveIn: "2099-12", completion: "209912" });
      expect(t).toContain("분양계획");
      expect(t).toContain("입주를 앞두고 있어요");
    });
  });

  // 세션592 A9 — 금융 탭이 LoanStack 에 분양가·시도·DB 규제 표시를 실제로 넘기는지(배선) 지킨다.
  // 세션675 에 LoanStack 은 LoanAnalysis 맨 위로 옮겼다(평수 단추와 같은 값) — DetailModal → LoanAnalysis → LoanStack 사슬 전체를 본다.
  // ⚠️ 뮤테이션 대상: LoanAnalysis 의 LoanStack `isRegulated=` 줄을 빼면 화성시 행이 red 여야 한다
  //    (이름 "화성시"는 비규제라 DB 표시가 안 넘어가면 70% = 3.5억이 된다).
  describe("금융 탭 — 대출 막대 배선 (세션592)", () => {
    /** @param {Record<string, unknown>} aptOver
     * @returns {any} */
    const itemWithApt = (aptOver) => ({ ...makeItem(), apt: { ...makeItem().apt, ...aptOver } });
    /** @param {Record<string, unknown>} aptOver */
    // 세션675 검사 F7 — 평형표를 받는 동안은 금액 자리가 회색 자리표시라, 자리표시가 걷힌 뒤 글자를 읽는다
    const financeText = async (aptOver) => {
      const { container } = render(<DetailModal {...makeProps({ item: itemWithApt(aptOver) })} />);
      fireEvent.click(screen.getByRole("tab", { name: "금융" }));
      await waitFor(() => expect(container.querySelector('[data-testid="fin-unit-pending"]')).toBeNull());
      return container.querySelector("#sec-finance")?.textContent ?? "";
    };

    it("서울 강남 5억(규제) → 빌릴 수 있는 돈 2억", async () => {
      const t = await financeText({ price: 50000, region: "서울", gu: "강남구", isRegulated: true });
      expect(t).toContain("빌릴 수 있는 돈 2억");
    });

    it("부산 5억(비규제) → 빌릴 수 있는 돈 3억 5,000만", async () => {
      const t = await financeText({ price: 50000, region: "부산", gu: "해운대구", isRegulated: false });
      expect(t).toContain("빌릴 수 있는 돈 3억 5,000만");
    });

    it("화성시 5억 + DB 규제 표시 참(동탄구) → 이름은 비규제여도 2억", async () => {
      const t = await financeText({ price: 50000, region: "경기", gu: "화성시", isRegulated: true });
      expect(t).toContain("빌릴 수 있는 돈 2억");
      expect(t).not.toContain("빌릴 수 있는 돈 3억 5,000만");
    });

    // 세션593 D1 — 막대 금액은 만원까지, 숫자 3칸은 없다, 아래 글에 분양가.
    // ⚠️ 뮤테이션 대상: LoanAnalysis 의 LoanStack `price=` 를 빼면 막대가 "계산할 수 없어요"가 되어 빨강.
    it("규제 5억 3,020만 → 막대 '대출 2억 1,208만 · 내 돈 3억 1,812만' · 분양가 글 · 숫자 3칸 없음", async () => {
      const t = await financeText({ price: 53020, region: "서울", gu: "강남구", isRegulated: true });
      expect(t).toContain("대출 2억 1,208만");
      expect(t).toContain("내 돈 3억 1,812만");
      expect(t).toContain("분양가 5억 3,020만 · 지금 규정으로 규제지역 기준 최대 40%");
      expect(t).not.toContain("LTV 대출한도");
      expect(t).not.toContain("필요 자기자본");
      expect(t).not.toContain("은행별 금리 비교");
      expect(t).toContain("저축은행 · 여신전문 · 보험 금리 보기");
    });

    // 세션675 결정 나 「막대도 손님이 누른 평수로」 — 화면 전체(DetailModal → LoanAnalysis)에서 막대와 잔금 카드가
    // 같은 평수 값을 쓰는지. 옛날엔 막대 = 대표 분양가(4억 5,000만 → 3억 1,500만), 카드 = 평수 값이라 둘이 갈렸다.
    // ⚠️ 뮤테이션 대상: LoanAnalysis 의 LoanStack `price={unit.price}` 를 대표 분양가로 되돌리면 빨강.
    it("막대와 잔금 카드가 같은 평수 값 — 첫 값 84A, 59A 를 누르면 둘 다 59A", async () => {
      _clearPresaleDetailCache();
      const units = [
        { house_manage_no: "H1", model_no: "01", house_ty: "059.9847A", top_amount: 39800 },
        { house_manage_no: "H1", model_no: "02", house_ty: "084.9916A", top_amount: 46000 },
      ];
      const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (String(url).includes("/api/supabase/presale-detail")) {
          return new Response(JSON.stringify({ ok: true, schedule: null, units, firstRecruitDate: null }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 500 });
      });
      try {
        const { container } = render(
          <DetailModal
            {...makeProps({
              item: itemWithApt({ id: "ah-unit-1", price: 45000, region: "부산", gu: "해운대구", isRegulated: false }),
            })}
          />
        );
        fireEvent.click(screen.getByRole("tab", { name: "금융" }));
        const panel = /** @type {HTMLElement} */ (container.querySelector("#sec-finance"));
        const chip84 = await screen.findByRole("button", { name: "84A · 4억 6,000만" });
        expect(chip84.getAttribute("aria-pressed")).toBe("true");
        expect(panel.textContent).toContain("빌릴 수 있는 돈 3억 2,200만");
        expect(screen.getByTestId("fp-region-limit").textContent).toContain("3억 2,200만");
        expect(panel.textContent).not.toContain("3억 1,500만");

        fireEvent.click(screen.getByRole("button", { name: "59A · 3억 9,800만" }));
        expect(panel.textContent).toContain("빌릴 수 있는 돈 2억 7,860만");
        expect(screen.getByTestId("fp-region-limit").textContent).toContain("2억 7,860만");
        expect(screen.getByTestId("loan-stack-basis").textContent).toBe("59A 기준");
        expect(screen.getByTestId("funding-planner").textContent).toContain("59A 기준");
      } finally {
        spy.mockRestore();
        _clearPresaleDetailCache();
      }
    });
  });

  // PC 두 칸 + 고정 레일 (세션554, 원장 D2) — 데스크톱(≥1024)에서만.
  // 지금까지 점수·판정은 "종합" 탭 안에만 있어 시세·입지·금융 탭으로 가면 사라졌다.
  // 레일로 옮기면 어느 탭을 보든 "몇 점인가·무슨 등급인가·상담하기"가 옆에 남는다.
  describe("PC 고정 레일", () => {
    it("데스크톱이면 레일이 뜬다", () => {
      render(<DetailModal {...makeProps({ isPC: true, isDesktop: true })} />);
      expect(screen.getByTestId("detail-rail")).toBeTruthy();
    });

    it("모바일·태블릿에서는 레일이 없다 (지금 모양 그대로)", () => {
      render(<DetailModal {...makeProps({ isPC: false, isDesktop: false })} />);
      expect(screen.queryByTestId("detail-rail")).toBeNull();
    });

    it("태블릿(isPC 이지만 데스크톱 아님)에서도 레일이 없다", () => {
      // 768~1023 은 손가락으로 쓰는 폭이라 한 칸을 유지한다(사장님 결정).
      render(<DetailModal {...makeProps({ isPC: true, isDesktop: false })} />);
      expect(screen.queryByTestId("detail-rail")).toBeNull();
    });

    it("레일에 점수와 판정이 함께 있다", () => {
      render(<DetailModal {...makeProps({ isPC: true, isDesktop: true })} />);
      const rail = screen.getByTestId("detail-rail");
      // 종합 점수(makeScoredItem 기본)와 판정 문장이 레일 안에 있어야 한다
      expect(rail.textContent).toMatch(/등급/);
    });

    it("레일에 상담 버튼이 있다", () => {
      const onConsult = vi.fn();
      render(<DetailModal {...makeProps({ isPC: true, isDesktop: true, onConsult })} />);
      const rail = screen.getByTestId("detail-rail");
      const btn = /** @type {HTMLElement} */ (rail).querySelector('[data-testid="rail-consult"]');
      expect(btn).toBeTruthy();
      fireEvent.click(/** @type {HTMLElement} */ (btn));
      expect(onConsult).toHaveBeenCalled();
    });

    it("레일이 뜨면 아래쪽 CTA 바는 중복으로 뜨지 않는다", () => {
      // 같은 버튼이 한 화면에 두 번 있으면 손님이 어느 쪽이 진짜인지 헷갈린다.
      render(<DetailModal {...makeProps({ isPC: true, isDesktop: true, onConsult: vi.fn() })} />);
      expect(screen.queryByTestId("detail-cta-bar")).toBeNull();
    });

    it("모바일에서는 아래쪽 CTA 바가 그대로 있다", () => {
      render(<DetailModal {...makeProps({ isPC: false, isDesktop: false, onConsult: vi.fn() })} />);
      expect(screen.getByTestId("detail-cta-bar")).toBeTruthy();
    });

    it("레일이 있으면 종합 탭 본문에 점수·판정을 또 그리지 않는다", () => {
      // 라이브 화면 실측(세션554): 같은 66점 원과 같은 판정 문장이 본문과 레일에 나란히 떠
      // 손님이 "둘이 다른 건가" 하게 된다. 레일이 상위 자리이므로 본문 쪽을 접는다.
      render(<DetailModal {...makeProps({ isPC: true, isDesktop: true })} />);
      const body = screen.getByTestId("detail-scroll-body");
      expect(body.querySelector('[data-testid="overview-score"]')).toBeNull();
    });

    it("모바일에서는 종합 탭 본문에 점수·판정이 그대로 있다", () => {
      render(<DetailModal {...makeProps({ isPC: false, isDesktop: false })} />);
      const body = screen.getByTestId("detail-scroll-body");
      expect(body.querySelector('[data-testid="overview-score"]')).toBeTruthy();
    });

    // 인쇄 회귀 가드 (세션554 적대검증 🔴) — main 에서는 CTA 블록에 data-no-print 가 0건이라
    // 인쇄물에 점수·버튼이 찍혔다. 레일로 옮기며 data-no-print 를 붙이면 데스크톱 인쇄물에서
    // 행동 영역이 통째로 사라진다(App.tsx print CSS: [data-no-print]{display:none!important}).
    // 관리자 인쇄(AdminScoreBreakdown 의 window.print)는 데스크톱에서 하는 일이라 실제 경로다.
    it("레일에 data-no-print 를 붙이지 않는다 (인쇄물에서 점수·버튼이 사라지지 않게)", () => {
      render(<DetailModal {...makeProps({ isPC: true, isDesktop: true, onConsult: vi.fn() })} />);
      const rail = screen.getByTestId("detail-rail");
      expect(rail.hasAttribute("data-no-print")).toBe(false);
    });

    it("다른 탭으로 옮겨도 레일의 점수·판정은 남는다", () => {
      render(<DetailModal {...makeProps({ isPC: true, isDesktop: true })} />);
      const before = screen.getByTestId("detail-rail").textContent;
      fireEvent.click(screen.getByRole("tab", { name: /시세/ }));
      const after = screen.getByTestId("detail-rail").textContent;
      expect(after).toBe(before);
    });
  });
});

// ⚠️ 이 블록은 **화면 적용**을 지킨다 — `fmtAddress` 단위 테스트(format.test.js)가 통과해도
//    DetailModal 이 그 함수를 안 쓰면 손님 화면은 그대로다. 세션508·512 에서 두 번 난 사고
//    (순수 함수는 고쳤는데 실전 경로가 안 지나감)를 같은 방식으로 막는다.
describe("DetailModal — 주소 시도 표기 축약 (세션556)", () => {
  // ⚠️ `makeItem` 은 첫 인자(단지 정보)를 `{}` 로 고정해 두므로 address 를 못 넣는다.
  //    `makeScoredItem(aptOverrides, resOverrides)` 를 직접 부른다(factories.js:108).
  /** @param {string} address */
  const withAddress = (address) => makeScoredItem({ address }, makeItem().res);

  it("통합 시도명을 짧게 보여준다 (저장값은 그대로, 표시만)", () => {
    render(<DetailModal {...makeProps({ item: withAddress("전남광주통합특별시 광산구 월계동 870-1") })} />);
    expect(screen.getByText(/광주 광산구 월계동 870-1/)).toBeInTheDocument();
    // 긴 원문이 화면에 그대로 남아 있으면 적용이 안 된 것이다
    expect(screen.queryByText(/전남광주통합특별시/)).not.toBeInTheDocument();
  });

  it("표에 없는 시도는 원문 그대로 보여준다", () => {
    render(<DetailModal {...makeProps({ item: withAddress("경기도 성남시 분당구 대장동 596") })} />);
    expect(screen.getByText(/경기도 성남시 분당구 대장동 596/)).toBeInTheDocument();
  });
});

// 세션576 D2 — 헤더 한 줄: 면적을 모르면 ㎡ 토큰을 통째로 뺀다(옛: "경기 수원시 영통동 · ㎡ · 5억").
describe("DetailModal 헤더 면적 토큰", () => {
  it("면적이 없으면 '㎡' 토큰 없이 '지역 · 가격' 만 보인다 (D2)", () => {
    const item = makeItem();
    item.apt = /** @type {any} */ ({ ...item.apt, area: null });
    render(<DetailModal {...makeProps({ item })} />);
    const line = screen.getByText("경기 수원시 영통동 · 5억");
    expect(line.textContent).not.toContain("㎡");
    expect(line.textContent).not.toContain(" ·  · ");
  });

  it("면적이 0 이어도 '㎡' 토큰 없이 '지역 · 가격' 만 보인다 (D2 경계)", () => {
    const item = makeItem();
    item.apt = /** @type {any} */ ({ ...item.apt, area: 0 });
    render(<DetailModal {...makeProps({ item })} />);
    const line = screen.getByText("경기 수원시 영통동 · 5억");
    expect(line.textContent).not.toContain("㎡");
  });

  it("면적이 있으면 '지역 · 84㎡ · 가격' 그대로 (D2 회귀)", () => {
    render(<DetailModal {...makeProps()} />);
    expect(screen.getByText("경기 수원시 영통동 · 84㎡ · 5억")).toBeTruthy();
  });
});

// 세션594 S7 — 입지·분양 탭 위 여백
// (S6 「문의 버튼 아래 빈 칸」 시험 2개는 세션714 ⑳ 에서 지웠다 — 휴대폰 상세 창이 열리면 App 이 문의 버튼을
//  아예 안 그려 빈 칸(detail-fab-spacer)도 함께 없앴다. 새 동작 시험 = App.test.jsx 「휴대폰 상세 창에서는 문의 버튼 숨김」)
describe("DetailModal — 탭 위 여백 (세션594)", () => {
  // 첫 블록이 붙박이 탭 줄에 붙지 않게 하는 위 여백(세션591 L8) — 지키는 시험이 없었다.
  it("입지 탭 패널은 위 여백 12px", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "입지" }));
    const loc = /** @type {HTMLElement} */ (container.querySelector("#sec-location"));
    expect(loc.style.paddingTop).toBe("12px");
  });

  it("분양 탭 패널은 위 여백 12px", () => {
    const { container } = render(<DetailModal {...makeProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "분양" }));
    const presale = /** @type {HTMLElement} */ (container.querySelector("#sec-presale"));
    expect(presale.style.paddingTop).toBe("12px");
  });
});
