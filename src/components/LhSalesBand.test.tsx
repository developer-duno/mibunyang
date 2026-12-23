import { StrictMode } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LhSalesBand } from "./LhSalesBand";

const reply = (status: number, json: unknown) =>
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: status === 200, status, json: async () => json }));
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const ok = (dates: string[]) => ({ ok: true, notices: dates.map((noticeDate, i) => ({ id: String(i), noticeDate })) });

afterEach(() => vi.unstubAllGlobals());

describe("LhSalesBand", () => {
  it("공고 수와 가장 최근 공고일을 적고, 누르면 연다", async () => {
    reply(200, ok(["2026-06-10", "2026-12-15", "2026-09-30"]));
    const onOpen = vi.fn();
    render(
      <StrictMode>
        <LhSalesBand onOpen={onOpen} />
      </StrictMode>
    );
    await userEvent.click(await screen.findByRole("button", { name: "LH 선착순 공고 3개 · 가장 최근 12월 15일" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["0건", 200, ok([])],
    ["서버 실패", 502, { ok: false }],
    ["모양이 다른 답", 200, { ok: true, data: [] }],
  ])("%s이면 아무것도 안 그린다", async (_n, status, json) => {
    reply(status, json);
    const { container } = render(<LhSalesBand onOpen={vi.fn()} />);
    expect(container).toBeEmptyDOMElement(); // 받는 중
    await flush();
    expect(fetch).toHaveBeenCalledWith("/api/lh/sales");
    expect(container).toBeEmptyDOMElement();
  });
});
