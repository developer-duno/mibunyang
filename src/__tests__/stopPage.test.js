// @ts-check
// 분양 알림 거부 화면(public/stop.html + stop.js) — 처음 · 끝남 · 잘못된 주소 · 이미 지워짐 · 실패 (그집얼마 세션578)
// 정적 장이라 파일을 그대로 읽어 jsdom 에 올리고 스크립트를 돌린다.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { screen, waitFor, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";

const html = readFileSync("public/stop.html", "utf8");
const script = readFileSync("public/stop.js", "utf8");
const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));

const PATH = "/stop/42-2c232893106d9eacef05196f64d3909f";
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const text = () => /** @type {HTMLElement} */ (document.getElementById("text")).textContent;
const button = () => screen.queryByRole("button", { name: "그만 받기" });

/** @param {string} path */
function open(path) {
  window.history.replaceState(null, "", path);
  document.body.innerHTML =
    /<body>([\s\S]*)<\/body>/.exec(html)?.[1].replace(/<noscript>[\s\S]*?<\/noscript>/, "") ?? "";
  new Function(script)();
}

/** @param {any} body @param {number} [status] */
const reply = (body, status = 200) =>
  /** @type {import("vitest").Mock} */ (globalThis.fetch).mockResolvedValueOnce({
    ok: status < 400,
    status,
    json: async () => body,
  });

describe("분양 알림 그만 받기 화면", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  it("처음 — 여는 것만으로는 서버를 부르지 않는다", () => {
    open(PATH);
    expect(title()).toBe("분양 알림을 그만 받으시겠어요?");
    expect(text()).toBe("누르시면 저장된 휴대폰 번호와 관심 지역을 지웁니다.");
    expect(button()).not.toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("끝남 — 누르면 주소의 값으로 지우고, 서버가 준 처리 날짜(한국)를 보여 준다", async () => {
    open(PATH);
    // 한국으로는 12월 25일 0시 30분
    reply({ ok: true, processed_at: "2026-12-24T15:30:00.000Z" });
    fireEvent.click(/** @type {HTMLElement} */ (button()));
    await waitFor(() => expect(title()).toBe("알림을 껐습니다"));
    const [url, init] = /** @type {any} */ (globalThis.fetch).mock.calls[0];
    expect([url, init.method, JSON.parse(init.body)]).toEqual([
      "/api/subscribers",
      "DELETE",
      { token: "42-2c232893106d9eacef05196f64d3909f" },
    ]);
    expect(text()).toBe("저장된 번호를 지웠습니다. 다시 받고 싶으시면 분양 예정 화면에서 새로 신청해 주세요.");
    expect(screen.getByText("미분양아파트 광고성 정보 수신 거부 · 2026년 12월 25일 처리")).toBeVisible();
    expect(button()).toBeNull();
  });

  it.each(["/stop/", "/stop/42", "/stop/abc-123", "/stop.html"])(
    "잘못된 주소(%s) — 단추 없이 전화 거부를 알린다",
    (path) => {
      open(path);
      expect(title()).toBe("주소가 올바르지 않습니다");
      expect(text()).toContain("080-500-4233");
      expect(button()).toBeNull();
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  );

  it("서명이 틀렸다는 답도 잘못된 주소로 보인다", async () => {
    open(PATH);
    reply({ ok: false, code: "bad_link" }, 401);
    fireEvent.click(/** @type {HTMLElement} */ (button()));
    await waitFor(() => expect(title()).toBe("주소가 올바르지 않습니다"));
  });

  it("이미 지워진 신청", async () => {
    open(PATH);
    reply({ ok: false, code: "gone" }, 404);
    fireEvent.click(/** @type {HTMLElement} */ (button()));
    await waitFor(() => expect(title()).toBe("이미 지워진 신청입니다"));
    expect(button()).toBeNull();
  });

  it.each([
    ["서버 오류", () => reply({ ok: false, error: "서버 오류" }, 500)],
    ["너무 잦은 요청", () => reply({ ok: false, error: "x" }, 429)],
    ["끊김", () => /** @type {any} */ (globalThis.fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"))],
  ])("실패(%s) — 지웠다고 말하지 않고 다시 누를 수 있다", async (_name, arrange) => {
    open(PATH);
    arrange();
    fireEvent.click(/** @type {HTMLElement} */ (button()));
    await waitFor(() => expect(title()).toBe("알림을 끄지 못했습니다"));
    expect(text()).toContain("문자를 받은 날부터 14일 안이면 무료 전화 080-500-4233");
    expect(button()).not.toBeNull();
    expect(button()).toBeEnabled();
  });

  it("검색에 안 나오고, 주소가 다른 곳에 전해지지 않으며, /stop/ 주소가 이 장으로 온다", () => {
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(html).toContain('<meta name="referrer" content="no-referrer" />');
    // Vercel 은 위에서부터 첫 규칙을 쓴다 — 전부 index.html 로 보내는 규칙보다 앞이어야 한다
    expect(vercel.rewrites).toEqual([
      { source: "/stop/:token", destination: "/stop.html" },
      { source: "/(.*)", destination: "/index.html" },
    ]);
  });
});
