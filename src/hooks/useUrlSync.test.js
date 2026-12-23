import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useUrlSync } from "./useUrlSync";
import { buildIdAlias } from "@/lib/dedup";

const apartments = [
  { id: "ah-1", name: "하양", memberIds: ["ah-1", "ah-2", "ap-9"] },
  { id: "ah-5", name: "다른", memberIds: ["ah-5"] },
];
const idAlias = buildIdAlias(apartments);
const base = () => ({
  tab: "home",
  setTab: vi.fn(),
  setProfile: vi.fn(),
  detailAptId: null,
  openDetail: vi.fn(),
  closeDetail: vi.fn(),
  setCompIds: vi.fn((f) => f),
  setShowCompOpen: vi.fn(),
  apartments,
  dataLoading: false,
  dataError: null,
  setFavoriteIds: vi.fn(),
  showToast: vi.fn(),
  idAlias,
});

describe("useUrlSync — 옛 id 넘김(세션635 다)", () => {
  it("관심매물의 구성원 id 는 지우지 않고 카드 id 로 바꾼다 — 정리 토스트는 모르는 id(ah-999) 1개만 센다", () => {
    const p = base();
    renderHook(() => useUrlSync(p));
    const updater = p.setFavoriteIds.mock.calls.at(-1)[0];
    expect(updater(["ah-2", "ah-5", "ah-999"])).toEqual(["ah-1", "ah-5"]);
    expect(p.showToast).toHaveBeenCalledWith(expect.stringContaining("1개가 정리"));
  });
  it("같은 카드로 모이는 중복은 하나만 남긴다", () => {
    const p = base();
    renderHook(() => useUrlSync(p));
    const updater = p.setFavoriteIds.mock.calls.at(-1)[0];
    expect(updater(["ah-1", "ah-2", "ap-9"])).toEqual(["ah-1"]);
  });
  it("딥링크 /apt/ah-2 는 목록이 들어온 뒤 한 번만 카드 ah-1 을 열고 주소를 /apt/ah-1 로 바꾼다", () => {
    window.history.replaceState(null, "", "/apt/ah-2");
    const p = { ...base(), apartments: [], dataLoading: true, idAlias: new Map() };
    const { rerender } = renderHook((props) => useUrlSync(props), { initialProps: p });
    expect(p.openDetail).not.toHaveBeenCalled(); // 목록 전엔 옛 id 로 열지 않는다
    rerender({ ...p, apartments, dataLoading: false, idAlias });
    expect(p.openDetail).toHaveBeenCalledTimes(1);
    expect(p.openDetail).toHaveBeenCalledWith("ah-1");
    expect(window.location.pathname).toBe("/apt/ah-1");
    rerender({ ...p, apartments, dataLoading: false, idAlias });
    expect(p.openDetail).toHaveBeenCalledTimes(1); // 다시 렌더해도 한 번만
    window.history.replaceState(null, "", "/");
  });
});

describe("useUrlSync — 지역 허브(세션669)", () => {
  const GURO = "/region/%EC%84%9C%EC%9A%B8/%EA%B5%AC%EB%A1%9C%EA%B5%AC";
  it("허브에 머무는 중 상세를 열면 /apt/{id}, 닫으면 / 가 아니라 그 허브 경로로", () => {
    window.history.replaceState(null, "", GURO);
    const p = { ...base(), tab: "list", regionHubPath: GURO };
    const { rerender } = renderHook((props) => useUrlSync(props), { initialProps: p });
    rerender({ ...p, detailAptId: "ah-1" });
    expect(window.location.pathname).toBe("/apt/ah-1");
    rerender({ ...p, detailAptId: null });
    expect(window.location.pathname).toBe(GURO);
    window.history.replaceState(null, "", "/");
  });
  it("허브가 아니면(regionHubPath null) 상세를 닫으면 예전대로 /", () => {
    window.history.replaceState(null, "", "/");
    const p = { ...base(), tab: "list", regionHubPath: null };
    const { rerender } = renderHook((props) => useUrlSync(props), { initialProps: p });
    rerender({ ...p, detailAptId: "ah-1" });
    rerender({ ...p, detailAptId: null });
    expect(window.location.pathname).toBe("/");
  });
  it("17종 밖 시도의 /region 주소는 / 로 바꾸고 쿼리는 남긴다", () => {
    window.history.replaceState(null, "", "/region/%EC%95%88%EC%8B%AC%EB%89%B4%ED%83%80%EC%9A%B4?sort=price");
    renderHook(() => useUrlSync({ ...base(), tab: "list" }));
    expect(window.location.pathname + window.location.search).toBe("/?sort=price");
    window.history.replaceState(null, "", "/");
  });
  it("올바른 허브 주소는 그대로 둔다", () => {
    window.history.replaceState(null, "", GURO);
    renderHook(() => useUrlSync({ ...base(), tab: "list", regionHubPath: GURO }));
    expect(window.location.pathname).toBe(GURO);
    window.history.replaceState(null, "", "/");
  });
});

describe("useUrlSync — 회원가입 화면 /signup", () => {
  beforeEach(() => window.history.replaceState(null, "", "/"));
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });
  const mount = (over) => {
    const p = { ...base(), tab: "list", ...over };
    return { p, ...renderHook((props) => useUrlSync(props), { initialProps: p }) };
  };
  /** 브라우저 뒤로·앞으로 — 주소가 먼저 바뀌고 popstate 가 온다 */
  const pop = (path) =>
    act(() => {
      window.history.replaceState(null, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

  it("단추로 들어가면 /signup, 나가면 / — 기록은 한 칸씩만 쌓인다", () => {
    const push = vi.spyOn(window.history, "pushState");
    const { p, rerender } = mount();
    rerender({ ...p, tab: "signup" });
    expect(window.location.pathname).toBe("/signup");
    rerender({ ...p, tab: "list" });
    expect(window.location.pathname).toBe("/");
    expect(push.mock.calls.map((c) => c[2])).toEqual(["/signup", "/"]);
  });

  it.each(["/signup?x=1", "/signup/"])("%s 로 바로 들어오면 주소를 건드리지 않는다", (url) => {
    window.history.replaceState(null, "", url);
    const push = vi.spyOn(window.history, "pushState");
    mount({ tab: "signup" });
    expect(window.location.pathname + window.location.search).toBe(url);
    expect(push).not.toHaveBeenCalled();
  });

  it("곧 분양 ↔ 회원가입을 오가면 가운데 / 가 끼지 않는다", () => {
    const push = vi.spyOn(window.history, "pushState");
    const { p, rerender } = mount();
    rerender({ ...p, tab: "upcoming" });
    rerender({ ...p, tab: "signup" });
    rerender({ ...p, tab: "upcoming" });
    expect(push.mock.calls.map((c) => c[2])).toEqual(["/upcoming", "/signup", "/upcoming"]);
  });

  it("앞으로 가기로 /signup 이 되면 회원가입 탭으로", () => {
    const { p } = mount();
    pop("/signup");
    expect(p.setTab.mock.calls).toEqual([["signup"]]);
  });

  it.each([
    ["/", "list"],
    ["/?region=%EC%84%9C%EC%9A%B8", "list"],
    ["/upcoming", "upcoming"],
  ])("회원가입에서 뒤로 가 주소가 %s 면 %s 탭으로", (url, tab) => {
    window.history.replaceState(null, "", "/signup");
    const { p } = mount({ tab: "signup" });
    pop(url);
    expect(p.setTab.mock.calls).toEqual([[tab]]);
    expect(p.openDetail).not.toHaveBeenCalled();
  });

  it("목록에서 단추로 들어간 뒤 뒤로 가도 목록 탭으로 — 뒤로가기 처리가 옛 탭을 기억하고 있지 않다", () => {
    const { p, rerender } = mount();
    rerender({ ...p, tab: "signup" });
    pop("/");
    expect(p.setTab.mock.calls).toEqual([["list"]]);
    expect(p.closeDetail).not.toHaveBeenCalled();
  });

  it("회원가입에서 단지 주소로 돌아가면 탭이 바뀐 뒤에 그 단지를 한 번 연다", () => {
    window.history.replaceState(null, "", "/signup");
    const { p, rerender } = mount({ tab: "signup" });
    pop("/apt/ah-1");
    expect(p.setTab.mock.calls).toEqual([["list"]]);
    expect(p.openDetail).not.toHaveBeenCalled(); // 탭이 바뀌면서 상세가 닫히므로 아직 열지 않는다
    rerender({ ...p, tab: "list" });
    expect(p.openDetail.mock.calls).toEqual([["ah-1"]]);
    expect(window.location.pathname).toBe("/apt/ah-1");
    rerender({ ...p, tab: "map" });
    expect(p.openDetail).toHaveBeenCalledTimes(1);
  });

  it("회원가입이 아닌 탭의 뒤로가기는 예전 그대로 — 탭은 안 바꾸고 상세만 열고 닫는다", () => {
    const { p } = mount({ tab: "upcoming" });
    pop("/apt/ah-5");
    expect(p.openDetail.mock.calls).toEqual([["ah-5"]]);
    pop("/");
    expect(p.closeDetail).toHaveBeenCalledTimes(1);
    expect(p.setTab).not.toHaveBeenCalled();
  });
});
