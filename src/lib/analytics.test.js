// @ts-check
import { describe, it, expect, vi } from "vitest";

// @vercel/analytics 모킹
vi.mock("@vercel/analytics", () => ({
  track: vi.fn(),
}));

import { track } from "@vercel/analytics";
import { trackEvent, stripUrlBeforeSend } from "./analytics";

// Analytics 래퍼 테스트
describe("trackEvent", () => {
  it("정상: 이벤트명과 props를 track()에 전달", () => {
    trackEvent("tab_switch", { tab: "map", previous_tab: "list" });
    expect(track).toHaveBeenCalledWith("tab_switch", { tab: "map", previous_tab: "list" });
  });

  it("에러: name이 falsy이면 track() 호출하지 않음", () => {
    /** @type {import('vitest').Mock} */ (track).mockClear();
    trackEvent(/** @type {string} */ (/** @type {unknown} */ (null)), { foo: "bar" });
    trackEvent("", {});
    trackEvent(/** @type {string} */ (/** @type {unknown} */ (undefined)));
    expect(track).not.toHaveBeenCalled();
  });

  it("에러: track()이 throw해도 앱이 크래시하지 않음", () => {
    /** @type {import('vitest').Mock} */ (track).mockImplementationOnce(() => {
      throw new Error("network");
    });
    expect(() => trackEvent("test_event", {})).not.toThrow();
  });
});

// 보내기 직전에 주소의 ? 뒤와 # 뒤를 떼는지
describe("stripUrlBeforeSend", () => {
  it.each([
    ["? 뒤", "https://example.com/?bmin=30000&bmax=50000&code=TESTCODE", "https://example.com/"],
    ["# 뒤", "https://example.com/apt/12#token=abc", "https://example.com/apt/12"],
    ["? 와 # 둘 다", "https://example.com/apt/12?code=TESTCODE#a?b=1", "https://example.com/apt/12"],
    ["뗄 것이 없는 주소", "https://example.com/apt/12", "https://example.com/apt/12"],
  ])("%s", (_label, url, expected) => {
    expect(stripUrlBeforeSend({ type: "pageview", url })?.url).toBe(expected);
  });

  it("주소 말고 다른 칸(이름·값·경로)은 그대로 두고, 받은 객체를 고치지 않는다", () => {
    const event = {
      type: "event",
      url: "https://example.com/?code=TESTCODE",
      route: "/",
      payload: { name: "tab_switch", data: { tab: "map" } },
    };
    const before = structuredClone(event);
    expect(stripUrlBeforeSend(event)).toEqual({ ...before, url: "https://example.com/" });
    expect(event).toEqual(before);
  });

  it.each([
    ["빈 글자", ""],
    ["앞부분이 없는 주소", "/?code=TESTCODE"],
    ["깨진 주소", "http://?code=TESTCODE"],
    ["주소 없음", undefined],
  ])("읽을 수 없는 주소(%s)는 null — 그 신호를 보내지 않는다", (_label, url) => {
    expect(stripUrlBeforeSend(/** @type {{ url: string }} */ ({ url }))).toBeNull();
  });
});
