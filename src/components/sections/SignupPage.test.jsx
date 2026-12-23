// @ts-check
import { StrictMode } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { SignupPage } from "./SignupPage";

const props = (over = {}) => ({
  isLoggedIn: false,
  kakaoLoading: false,
  onKakaoLogin: vi.fn(),
  onBackToList: vi.fn(),
  ...over,
});

describe("SignupPage — 회원가입 화면", () => {
  afterEach(() => vi.restoreAllMocks());

  it("제목 h1 하나 · 설명 글 · 표 다섯 줄(항목·필수/선택·쓰는 곳)이 순서대로 보인다", () => {
    render(<SignupPage {...props()} />);
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["회원가입"]);
    expect(
      screen.getByText("카카오 계정으로 바로 가입합니다. 가입하면 단지 점수와 상세 분석을 모두 볼 수 있어요.")
    ).toBeInTheDocument();
    const rows = screen.getAllByRole("row").map((r) => Array.from(r.children).map((c) => c.textContent));
    expect(rows).toEqual([
      ["받는 항목", "조건", "쓰는 곳"],
      ["닉네임, 이메일", "필수", "회원가입, 로그인"],
      ["전화번호", "필수", "회원가입, 회원 확인, 연락"],
      ["카카오 회원번호, 가입 시각", "필수", "같은 회원 확인"],
      ["프로필 사진", "선택", "회원 프로필 표시"],
      ["광고 문자 받기", "선택", "가입한 뒤 따로 여쭙니다"],
    ]);
  });

  it("개인정보 처리방침은 새 창으로 열리고 탈퇴 안내가 보인다", () => {
    render(<SignupPage {...props()} />);
    const link = screen.getByRole("link", { name: "개인정보 처리방침" });
    expect(link).toHaveAttribute("href", "/privacy.html");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/탈퇴는 로그인한 뒤 도움말 창에서 할 수 있습니다\./)).toBeInTheDocument();
    expect(screen.getByText(/이미 회원이신가요\?/)).toBeInTheDocument();
  });

  it.each(["카카오로 회원가입", "로그인"])("「%s」 단추는 카카오 로그인을 한 번 부른다", (name) => {
    const p = props();
    render(<SignupPage {...p} />);
    fireEvent.click(screen.getByRole("button", { name }));
    expect(p.onKakaoLogin).toHaveBeenCalledTimes(1);
    expect(p.onBackToList).not.toHaveBeenCalled();
  });

  it("처리 중에는 「처리 중...」이고 두 단추 다 눌리지 않는다", () => {
    const p = props({ kakaoLoading: true });
    render(<SignupPage {...p} />);
    expect(screen.queryByText("카카오로 회원가입")).toBeNull();
    for (const name of ["처리 중...", "로그인"]) {
      const btn = screen.getByRole("button", { name });
      expect(btn).toBeDisabled();
      fireEvent.click(btn);
    }
    expect(p.onKakaoLogin).not.toHaveBeenCalled();
  });

  it("이미 로그인했으면 가입 단추·표 대신 안내와 「목록으로」만 있다", () => {
    const p = props({ isLoggedIn: true });
    render(<SignupPage {...p} />);
    expect(screen.getByText("이미 로그인되어 있습니다.")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["목록으로"]);
    fireEvent.click(screen.getByRole("button", { name: "목록으로" }));
    expect(p.onBackToList).toHaveBeenCalledTimes(1);
    expect(p.onKakaoLogin).not.toHaveBeenCalled();
  });

  // 새 크롬의 scrollTo 는 Promise 를 돌려준다 — effect 가 그대로 반환하면 정리할 때 "destroy is not a function" 으로 화면이 죽는다
  it("scrollTo 가 Promise 를 돌려주는 브라우저에서도 들어오고 나갈 때 죽지 않고, 맨 위로 올린다", () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => /** @type {any} */ (Promise.resolve()));
    const { unmount } = render(
      <StrictMode>
        <SignupPage {...props()} />
      </StrictMode>
    );
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    expect(() => unmount()).not.toThrow();
  });
});
