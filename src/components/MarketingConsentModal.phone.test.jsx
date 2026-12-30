// @ts-check
/**
 * 환영 창의 번호 칸 (그집얼마 세션571 — 서버 스위치 KAKAO_PHONE_REQUIRED 가 켜져 「번호 필요」가 실린 회원만)
 * 번호 칸이 없는 지금 창은 MarketingConsentModal.test.jsx 가 그대로 본다.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { MarketingConsentModal } from "./MarketingConsentModal";

vi.mock("@vercel/analytics", () => ({ track: vi.fn() }));

const PHONE_ERROR = "휴대폰 번호를 다시 확인해 주세요. 예: 010-0000-0000";
const SAVE_ERROR = "저장하지 못했어요. 잠시 후 다시 눌러 주세요. 계속 안 되면 로그아웃한 뒤 다시 로그인해 주세요.";
const RED = "rgb(220, 38, 38)";

function open(overrides = {}) {
  const props = {
    open: true,
    needsPhone: true,
    onSubmit: vi.fn().mockResolvedValue(true),
    onLogout: vi.fn(),
    onLeave: vi.fn(),
    ...overrides,
  };
  const view = render(<MarketingConsentModal {...props} />);
  return { ...props, ...view };
}
const input = () => /** @type {HTMLInputElement} */ (screen.getByLabelText("휴대폰 번호 (필수)"));
const start = () => screen.getByRole("button", { name: "시작하기" });
/** @param {string} value */
const type = (value) => fireEvent.change(input(), { target: { value } });

describe("환영 창 — 번호 칸", () => {
  it("창 글이 정한 그대로다", () => {
    open();
    const dialog = screen.getByRole("dialog");
    for (const text of [
      "가입을 환영합니다!",
      "연락받으실 번호를 적고 시작해 주세요.",
      "휴대폰 번호 (필수)",
      "카카오 계정에 번호가 없어 직접 적어 주셔야 해요. 회원 확인과 연락에만 씁니다.",
      "(선택) 마케팅 정보 수신에 동의합니다.",
      "신규 분양 알림, 맞춤 추천, 이벤트 소식을 받습니다. 언제든 철회할 수 있어요.",
      "시작하기",
      "마케팅 정보 수신은 동의하지 않아도 이용할 수 있습니다.",
      "번호를 적고 싶지 않으신가요?",
    ]) {
      expect(dialog.textContent).toContain(text);
    }
    expect(dialog.textContent).not.toContain("가장 먼저 받아보시겠어요?");
    expect(dialog.textContent).not.toContain("동의 없이");
    expect(input().placeholder).toBe("010-0000-0000");
    expect(input().inputMode).toBe("tel");
  });

  it("번호 칸이 없는 창에는 번호 칸·나갈 길·바뀐 글이 하나도 없다", () => {
    open({ needsPhone: false });
    expect(screen.queryByLabelText("휴대폰 번호 (필수)")).toBeNull();
    expect(screen.queryByRole("button", { name: "로그아웃" })).toBeNull();
    expect(screen.getByRole("button", { name: "동의 없이 시작하기" })).toBeInTheDocument();
    expect(screen.getByRole("dialog").style.overflowY).toBe("");
  });

  it.each(["", "010-0000-000", "02-000-0000", "011-0000-0000"])(
    "틀린 번호 「%s」 는 저장 요청 없이 빨간 글과 빨간 테두리",
    (value) => {
      const { onSubmit } = open();
      type(value);
      expect(screen.queryByText(PHONE_ERROR)).toBeNull();
      const before = input().style.borderColor;
      fireEvent.click(start());

      expect(onSubmit).not.toHaveBeenCalled();
      expect(screen.getByRole("alert")).toHaveTextContent(PHONE_ERROR);
      expect(screen.getByRole("alert")).toHaveStyle({ color: RED });
      expect(input()).toHaveStyle({ borderColor: RED });
      expect(input()).toHaveFocus();
      expect(input()).toHaveStyle({ outlineColor: RED }); // 초점 테두리가 빨간 테두리를 덮지 않게
      expect(input()).toHaveAttribute("aria-invalid", "true");
      expect(before).not.toBe(input().style.borderColor);

      type("010-0000-0000"); // 고쳐 적으면 표시가 사라진다
      expect(screen.queryByRole("alert")).toBeNull();
      expect(input()).toHaveAttribute("aria-invalid", "false");
    }
  );

  it("바른 번호면 마케팅 선택과 함께 넘긴다", async () => {
    const { onSubmit } = open();
    type("010-0000-0000");
    fireEvent.click(screen.getByRole("checkbox"));
    await act(async () => void fireEvent.click(start()));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(true, "010-0000-0000");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("이미 마케팅에 동의한 회원이면 체크된 채로 시작한다 (번호만 적다가 동의가 거부로 바뀌지 않게)", async () => {
    const { onSubmit } = open({ initialConsent: true });
    expect(screen.getByRole("checkbox")).toBeChecked();
    type("01000000000");
    await act(async () => void fireEvent.click(start()));
    expect(onSubmit).toHaveBeenCalledWith(true, "01000000000");
  });

  it("저장이 안 되면 적은 번호를 둔 채 안내하고, 다시 누를 수 있다", async () => {
    const onSubmit = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    open({ onSubmit });
    type("010-0000-0000");
    await act(async () => void fireEvent.click(start()));
    expect(screen.getByRole("alert")).toHaveTextContent(SAVE_ERROR);
    expect(input().value).toBe("010-0000-0000");
    expect(input()).toHaveAttribute("aria-invalid", "false"); // 번호가 틀린 것은 아니다
    await act(async () => void fireEvent.click(start()));
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("맨 아래 줄의 로그아웃·회원 탈퇴는 누르는 높이 40px 이고, 저장하는 동안은 잠긴다", () => {
    const { onLogout, onLeave, onSubmit, rerender } = open();
    const [logout, leave] = ["로그아웃", "회원 탈퇴"].map((name) => screen.getByRole("button", { name }));
    expect(logout.style.minHeight).toBe("40px");
    expect(leave.style.minHeight).toBe("40px");
    fireEvent.click(logout);
    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(onLeave).not.toHaveBeenCalled();
    fireEvent.click(leave);
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();

    rerender(<MarketingConsentModal open needsPhone submitting {...{ onSubmit, onLogout, onLeave }} />);
    expect(logout).toBeDisabled();
    expect(leave).toBeDisabled();
    expect(screen.getByRole("button", { name: "처리 중..." })).toBeDisabled();
  });
});

describe("환영 창 — 작은 화면", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("창 밖이 스크롤되고, 자판이 가린 높이만큼 아래 여백이 늘었다가 돌아온다", async () => {
    const vv = Object.assign(new EventTarget(), { height: 568, scale: 1 });
    vi.stubGlobal("visualViewport", vv);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(568);
    open();
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.overflowY).toBe("auto");
    expect(dialog.style.paddingBottom).toBe("16px");
    vv.height = 308;
    act(() => void vv.dispatchEvent(new Event("resize")));
    await waitFor(() => expect(dialog.style.paddingBottom).toBe("276px"));
    Object.assign(vv, { height: 284, scale: 2 }); // 두 손가락으로 키운 것은 자판이 아니다
    act(() => void vv.dispatchEvent(new Event("resize")));
    await waitFor(() => expect(dialog.style.paddingBottom).toBe("16px"));
    vi.restoreAllMocks();
  });
});
