// @ts-check
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AdminHelpGuide } from "./AdminHelpGuide";

function makeProps(overrides = {}) {
  return { open: true, onClose: vi.fn(), ...overrides };
}

describe("AdminHelpGuide", () => {
  // open=false이면 아무것도 렌더링하지 않는다
  it("open=false → null", () => {
    const { container } = render(<AdminHelpGuide {...makeProps({ open: false })} />);
    expect(container.innerHTML).toBe("");
  });

  // open=true이면 제목을 표시한다
  it("open=true → 관리자 도움말 제목 표시", () => {
    render(<AdminHelpGuide {...makeProps()} />);
    expect(screen.getByText("관리자 도움말")).toBeTruthy();
  });

  // 세션719: 국토교통부 합계는 매월(kosis-local-runner 9일), 청약홈은 매일(collect-applyhome.yml)
  it("미분양 현황 수집 주기 — 매월 합계와 청약홈 매일을 갈라 적는다", () => {
    const { container } = render(<AdminHelpGuide {...makeProps()} />);
    expect(container.textContent).toContain("미분양 현황: 매월(국토교통부 합계)·청약홈 매일 /");
  });

  // 닫기 버튼 클릭 시 onClose 호출
  it("닫기 버튼 클릭 → onClose 호출", () => {
    const onClose = vi.fn();
    render(<AdminHelpGuide {...makeProps({ onClose })} />);
    fireEvent.click(screen.getByText("닫기"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
