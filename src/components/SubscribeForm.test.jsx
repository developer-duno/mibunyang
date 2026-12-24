// @ts-check
// SubscribeForm 단위 테스트 — 휴대폰 정규식 + 동의 둘(개인정보·광고성 정보) + 완료 글의 동의 날짜
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { SubscribeForm } from "./SubscribeForm";

vi.mock("@/lib/analytics", () => ({ trackEvent: vi.fn() }));

const privacyBox = () =>
  screen.getByRole("checkbox", {
    name: "(필수) 개인정보 수집·이용에 동의합니다. 휴대폰 번호와 관심 지역·단지를 알림 문자를 보내는 데 쓰고, 알림을 거부하면 바로 지웁니다(080 전화로 거부하시면 다음 월요일까지).",
  });
const adBox = () =>
  screen.getByRole("checkbox", {
    name: "(필수) 광고성 정보 수신에 동의합니다. 분양 시작 알림을 문자로 받으며, 언제든지 무료로 거부할 수 있습니다.",
  });

describe("SubscribeForm — 휴대폰 알림 신청", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  it("머리 아래 글이 문자·광고성 정보라고 알린다 (카카오 알림톡이라는 말은 없다)", () => {
    const { container } = render(<SubscribeForm />);
    expect(container.textContent).toContain(
      "관심 지역이나 단지의 청약 접수가 시작되기 전에 문자로 알려드립니다. 이 문자는 광고성 정보라 (광고) 표시가 붙습니다."
    );
    expect(container.textContent).not.toContain("알림톡");
  });

  it("동의하지 않을 수 있고 그러면 문자를 못 받는다고 동의 칸 아래에 알린다", () => {
    render(<SubscribeForm />);
    const note = screen.getByText("동의하지 않으셔도 됩니다. 다만 알림 문자는 받으실 수 없습니다.");
    expect(adBox().compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      note.compareDocumentPosition(screen.getByRole("button", { name: /알림 받기/ })) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it.each([
    { privacy: false, ad: false, text: "개인정보 수집·이용 동의와 광고성 정보 수신 동의에 체크해 주세요" },
    { privacy: false, ad: true, text: "개인정보 수집·이용 동의에 체크해 주세요" },
    { privacy: true, ad: false, text: "광고성 정보 수신 동의에 체크해 주세요" },
  ])("빠진 동의를 알려 주고 보내지 않는다 — $text", async ({ privacy, ad, text }) => {
    render(<SubscribeForm />);
    fireEvent.change(screen.getByPlaceholderText("010-1234-5678"), { target: { value: "010-1234-5678" } });
    if (privacy) fireEvent.click(privacyBox());
    if (ad) fireEvent.click(adBox());
    fireEvent.click(screen.getByRole("button", { name: /알림 받기/ }));
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(text);
    });
    expect(screen.getByRole("status").textContent).toBe(text);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("잘못된 휴대폰 형식 → '올바른 휴대폰 번호' 메시지", async () => {
    render(<SubscribeForm />);
    fireEvent.change(screen.getByPlaceholderText("010-1234-5678"), { target: { value: "02-123-4567" } });
    fireEvent.click(privacyBox());
    fireEvent.click(adBox());
    fireEvent.click(screen.getByRole("button", { name: /알림 받기/ }));
    await waitFor(() => {
      expect(screen.getByText(/올바른 휴대폰 번호/)).toBeInTheDocument();
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("정상 입력 + 동의 → fetch 호출 + 성공 메시지", async () => {
    /** @type {import('vitest').Mock} */ (globalThis.fetch).mockResolvedValueOnce({
      ok: true,
      // 서버 시각 = 한국으로는 12월 25일 0시 30분 (UTC 날짜로 적으면 24일이 된다)
      json: async () => ({ ok: true, consent_at: "2026-12-24T15:30:00.000Z" }),
    });

    render(<SubscribeForm />);
    fireEvent.change(screen.getByPlaceholderText("010-1234-5678"), { target: { value: "010-1234-5678" } });
    fireEvent.click(privacyBox());
    fireEvent.click(adBox());
    fireEvent.click(screen.getByRole("button", { name: /알림 받기/ }));

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith(
        "/api/subscribers",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining("010-1234-5678"),
        })
      );
    });
    const sent = JSON.parse(/** @type {any} */ (globalThis.fetch).mock.calls[0][1].body);
    expect(sent).toMatchObject({ consent: true, ad_consent: true });
    await waitFor(() => {
      expect(
        screen.getByText(
          "알림 신청을 마쳤습니다. 미분양아파트에서 보내는 광고성 정보 수신에 2026년 12월 25일 동의하셨습니다."
        )
      ).toBeInTheDocument();
    });
    expect(privacyBox()).not.toBeChecked();
    expect(adBox()).not.toBeChecked();
  });

  it("API 실패 → 에러 메시지", async () => {
    /** @type {import('vitest').Mock} */ (globalThis.fetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ ok: false, error: "Rate limit" }),
    });

    render(<SubscribeForm />);
    fireEvent.change(screen.getByPlaceholderText("010-1234-5678"), { target: { value: "010-1234-5678" } });
    fireEvent.click(privacyBox());
    fireEvent.click(adBox());
    fireEvent.click(screen.getByRole("button", { name: /알림 받기/ }));

    await waitFor(() => {
      expect(screen.getByText(/Rate limit/)).toBeInTheDocument();
    });
  });

  it("aria-required + aria-invalid 접근성 속성 존재", () => {
    render(<SubscribeForm />);
    const phoneInput = screen.getByPlaceholderText("010-1234-5678");
    expect(phoneInput).toHaveAttribute("aria-required", "true");
    expect(phoneInput).toHaveAttribute("aria-invalid", "false");
  });
});
