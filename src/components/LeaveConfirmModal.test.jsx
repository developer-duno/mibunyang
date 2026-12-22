// @ts-check
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LeaveConfirmModal } from "./LeaveConfirmModal";

/** @param {Record<string, unknown>} [over] */
const props = (over = {}) => ({ open: true, onClose: vi.fn(), onLeave: vi.fn(), ...over });

describe("LeaveConfirmModal", () => {
  it("닫혀 있으면 아무것도 안 그린다", () => {
    const { container } = render(<LeaveConfirmModal {...props({ open: false })} />);
    expect(container.innerHTML).toBe("");
  });

  // 사장님이 그림으로 정한 글 — 한 글자도 바꾸지 않는다
  it("확인 창 글이 정한 그대로다", () => {
    render(<LeaveConfirmModal {...props()} />);
    expect(screen.getByRole("dialog").textContent).toBe(
      "정말 탈퇴하시겠어요?" +
        "이름·이메일·전화번호 같은 회원 정보가 바로 지워지고 되돌릴 수 없어요." +
        "상담 신청과 보내 주신 의견은 개인정보 처리방침에 적힌 보관 기간이 지나면 지워집니다." +
        "누르시면 카카오에서 본인 확인을 한 번 거칩니다." +
        "탈퇴하기" +
        "그대로 이용하기"
    );
  });

  it("탈퇴하기만 onLeave 를 부르고, 그대로 이용하기는 닫기만 한다", () => {
    const p = props();
    render(<LeaveConfirmModal {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "그대로 이용하기" }));
    expect(p.onLeave).not.toHaveBeenCalled();
    expect(p.onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "탈퇴하기" }));
    expect(p.onLeave).toHaveBeenCalledTimes(1);
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it("카카오로 넘어가는 중이면 탈퇴하기를 다시 못 누른다", () => {
    render(<LeaveConfirmModal {...props({ loading: true })} />);
    expect(/** @type {HTMLButtonElement} */ (screen.getByRole("button", { name: "탈퇴하기" })).disabled).toBe(true);
  });
});
