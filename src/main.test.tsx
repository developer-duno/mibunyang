import { describe, it, expect, vi, beforeAll } from "vitest";

type BeforeSend = (_event: { type: string; url: string }) => { url: string } | null;
const seen = vi.hoisted((): Record<"analytics" | "speed", unknown[]> => ({ analytics: [], speed: [] }));

vi.mock("@/App", () => ({ default: () => null }));
vi.mock("@vercel/analytics/react", () => ({
  Analytics: (props: { beforeSend?: BeforeSend }) => {
    seen.analytics.push(props.beforeSend);
    return null;
  },
}));
vi.mock("@vercel/speed-insights/react", () => ({
  SpeedInsights: (props: { beforeSend?: BeforeSend }) => {
    seen.speed.push(props.beforeSend);
    return null;
  },
}));

// 앱 시작점이 두 측정 도구에 「주소 뒤 떼기」를 실제로 넘기는지
describe("main — 측정 도구 연결", () => {
  beforeAll(async () => {
    document.body.innerHTML = '<div id="root"></div>';
    await import("./main");
    await vi.waitFor(() => expect(seen.speed).not.toHaveLength(0));
  });

  it.each([
    ["방문 통계", seen.analytics],
    ["속도 측정", seen.speed],
  ])("%s 의 beforeSend 가 ? 뒤와 # 뒤를 뗀다", (_label, passed) => {
    const beforeSend = passed[0] as BeforeSend | undefined;
    expect(beforeSend).toBeTypeOf("function");
    expect(beforeSend?.({ type: "x", url: "https://example.com/a?code=TESTCODE#h" })?.url).toBe(
      "https://example.com/a"
    );
    expect(beforeSend?.({ type: "x", url: "읽을 수 없는 주소" })).toBeNull();
  });
});
