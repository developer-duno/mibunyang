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

const regionSelect = () => screen.getByRole("combobox", { name: "관심 지역" });
const submit = () => fireEvent.click(screen.getByRole("button", { name: /알림 받기/ }));
/** 지역만 빼고 다 채운다 */
const fillExceptRegion = () => {
  fireEvent.change(screen.getByPlaceholderText("010-1234-5678"), { target: { value: "010-1234-5678" } });
  fireEvent.click(privacyBox());
  fireEvent.click(adBox());
};
const accept = () =>
  /** @type {import('vitest').Mock} */ (globalThis.fetch).mockResolvedValue({
    ok: true,
    json: async () => ({ ok: true, consent_at: "2026-12-24T15:30:00.000Z" }),
  });
const sentBody = () => JSON.parse(/** @type {any} */ (globalThis.fetch).mock.calls.at(-1)[1].body);

describe("SubscribeForm — 관심 지역", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  it("처음엔 고르지 않은 상태 · 첫 줄 「지역을 골라 주세요」 다음이 전국·시도", () => {
    render(<SubscribeForm />);
    expect(regionSelect()).toHaveValue("");
    expect(regionSelect()).toHaveAttribute("aria-required", "true");
    const options = [...regionSelect().querySelectorAll("option")].map((o) => o.textContent);
    expect(options.slice(0, 3)).toEqual(["지역을 골라 주세요", "전국", "서울특별시"]);
    expect(options).toHaveLength(19);
    expect(regionSelect().closest("label")?.textContent).toMatch(/^관심 지역 \*/);
  });

  it("안 고르고 누르면 알려 주고 보내지 않는다", async () => {
    render(<SubscribeForm />);
    fillExceptRegion();
    submit();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("관심 지역을 골라 주세요"));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(["전국", "부산광역시"])("고른 지역(%s)을 그대로 보낸다", async (region) => {
    accept();
    render(<SubscribeForm />);
    fillExceptRegion();
    fireEvent.change(regionSelect(), { target: { value: region } });
    submit();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ region, apartment_id: null });
  });

  it("지역을 고른 적 없이 단지만 정해도 신청된다", async () => {
    accept();
    render(<SubscribeForm defaultApt="ap-1" />);
    fillExceptRegion();
    submit();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ region: null, apartment_id: "ap-1" });
  });

  it("단지를 정하면 지역 칸 대신 한 줄 · 골라 둔 지역은 보내지 않는다 · 단지가 풀리면 지역 칸이 다시 나온다", async () => {
    accept();
    const onSuccess = vi.fn();
    const { rerender } = render(<SubscribeForm onSuccess={onSuccess} />);
    expect(screen.queryByText("고르신 단지의 알림만 받습니다.")).not.toBeInTheDocument();
    fireEvent.change(regionSelect(), { target: { value: "부산광역시" } });
    rerender(<SubscribeForm defaultApt="ap-1" onSuccess={onSuccess} />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText("고르신 단지의 알림만 받습니다.")).toBeInTheDocument();
    fillExceptRegion();
    submit();
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ region: null, apartment_id: "ap-1" });
    rerender(<SubscribeForm onSuccess={onSuccess} />);
    expect(regionSelect()).toBeInTheDocument();
    expect(screen.queryByText("고르신 단지의 알림만 받습니다.")).not.toBeInTheDocument();
  });
});

describe("SubscribeForm — 단지를 고른 뒤", () => {
  it("단지 이름을 적고, 앞서 뜬 지역 안내를 지우며, 지역으로 돌아가는 단추가 있다", async () => {
    const onClearApt = vi.fn();
    const { rerender } = render(<SubscribeForm onClearApt={onClearApt} />);
    fillExceptRegion();
    submit();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("관심 지역을 골라 주세요"));
    expect(screen.queryByRole("button", { name: "지역으로 받기" })).not.toBeInTheDocument();
    rerender(<SubscribeForm defaultApt="ap-1" defaultAptName="예시마을 1단지" onClearApt={onClearApt} />);
    expect(screen.getByText(/「예시마을 1단지」 알림만 받습니다\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("관심 지역을 골라 주세요")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "지역으로 받기" }));
    expect(onClearApt).toHaveBeenCalledTimes(1);
  });

  it("신청을 마쳐 단지가 풀려도 완료 글은 남는다", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, consent_at: "2026-12-25T05:00:00.000Z" }),
    });
    const { rerender } = render(<SubscribeForm defaultApt="ap-1" />);
    fillExceptRegion();
    submit();
    await screen.findByText(/알림 신청을 마쳤습니다/);
    rerender(<SubscribeForm />);
    expect(screen.getByText(/알림 신청을 마쳤습니다/)).toBeInTheDocument();
  });
});

describe("SubscribeForm — 휴대폰 알림 신청", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  it("머리 아래 글이 문자·광고성 정보라고 알린다 (카카오 알림톡이라는 말은 없다)", () => {
    const { container } = render(<SubscribeForm />);
    expect(container.textContent).toContain(
      "관심 지역이나 단지의 청약 접수가 시작되기 전에 문자로 알려드립니다. 일주일에 한 번, 한 통에 모아 보냅니다. 이 문자는 광고성 정보라 (광고) 표시가 붙습니다."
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

  it.each([
    ["010-000-0001", false],
    ["0100000001", false],
    ["010-0000-0001", true],
    ["011-000-0001", true],
    ["01900000001", true],
  ])("서버와 같은 자릿수 — %s 를 보내나 %s", async (phone, ok) => {
    accept();
    render(<SubscribeForm defaultApt="ap-1" />);
    fillExceptRegion();
    const input = screen.getByPlaceholderText("010-1234-5678");
    fireEvent.change(input, { target: { value: phone } });
    expect(input).toHaveAttribute("aria-invalid", String(!ok));
    submit();
    await screen.findByText(ok ? /알림 신청을 마쳤습니다/ : /올바른 휴대폰 번호/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(ok ? 1 : 0);
  });

  it("정상 입력 + 동의 → fetch 호출 + 성공 메시지", async () => {
    /** @type {import('vitest').Mock} */ (globalThis.fetch).mockResolvedValueOnce({
      ok: true,
      // 서버 시각 = 한국으로는 12월 25일 0시 30분 (UTC 날짜로 적으면 24일이 된다)
      json: async () => ({ ok: true, consent_at: "2026-12-24T15:30:00.000Z" }),
    });

    render(<SubscribeForm />);
    fillExceptRegion();
    fireEvent.change(regionSelect(), { target: { value: "서울특별시" } });
    submit();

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
    fillExceptRegion();
    fireEvent.change(regionSelect(), { target: { value: "서울특별시" } });
    submit();

    await waitFor(() => {
      expect(screen.getByText(/Rate limit/)).toBeInTheDocument();
    });
  });

  it("단지 신청이 실패하면 그 전에 골라 둔 지역은 남는다", async () => {
    /** @type {import('vitest').Mock} */ (globalThis.fetch).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ ok: false, error: "Rate limit" }),
    });
    const { rerender } = render(<SubscribeForm />);
    fireEvent.change(regionSelect(), { target: { value: "부산광역시" } });
    rerender(<SubscribeForm defaultApt="ap-1" />);
    fillExceptRegion();
    submit();
    await screen.findByText(/Rate limit/);
    rerender(<SubscribeForm />);
    expect(regionSelect()).toHaveValue("부산광역시");
  });

  it("aria-required + aria-invalid 접근성 속성 존재", () => {
    render(<SubscribeForm />);
    const phoneInput = screen.getByPlaceholderText("010-1234-5678");
    expect(phoneInput).toHaveAttribute("aria-required", "true");
    expect(phoneInput).toHaveAttribute("aria-invalid", "false");
  });
});
