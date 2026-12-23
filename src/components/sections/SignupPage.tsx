import { memo, useEffect } from "react";
import type { CSSProperties } from "react";
import { C, F, R } from "@/theme";

type SignupPageProps = {
  /** 카카오 손님·관리자 공용 토큰 축 — 이미 로그인했으면 가입 단추 대신 안내만 보인다 */
  isLoggedIn: boolean;
  kakaoLoading: boolean;
  /** 카카오 로그인 하나가 가입이자 로그인이다 */
  onKakaoLogin: () => void;
  onBackToList: () => void;
};

/**
 * 받는 항목 표 — `public/privacy.html` 1항 가(회원)의 표와 뜻이 같아야 한다. 한쪽을 바꾸면 다른 쪽도 본다.
 * (카카오 동의항목 심사가 이 표의 수집 항목·조건을 본다)
 */
const ITEMS: { name: string; required: boolean; use: string }[] = [
  { name: "닉네임, 이메일", required: true, use: "회원가입, 로그인" },
  { name: "전화번호", required: true, use: "회원가입, 회원 확인, 연락" },
  { name: "카카오 회원번호, 가입 시각", required: true, use: "같은 회원 확인" },
  { name: "프로필 사진", required: false, use: "회원 프로필 표시" },
  { name: "광고 문자 받기", required: false, use: "가입한 뒤 따로 여쭙니다" },
];

const S: Record<string, CSSProperties> = {
  wrap: { maxWidth: 480, margin: "0 auto", padding: "12px 16px" },
  card: {
    background: C.card,
    border: `1px solid ${C.border}`,
    borderRadius: R.card,
    padding: 16,
    wordBreak: "keep-all",
  },
  title: { margin: "0 0 6px", fontSize: F.xxl, fontWeight: 800, color: C.text },
  lead: { margin: 0, fontSize: F.base, color: C.sub, lineHeight: 1.6 },
  table: { width: "100%", borderCollapse: "collapse", margin: "10px 0 12px", fontSize: F.base, lineHeight: 1.5 },
  th: {
    borderBottom: `1px solid ${C.borderStrong}`,
    textAlign: "left",
    padding: "8px 4px",
    fontSize: F.sm,
    fontWeight: 600,
    color: C.sub,
    whiteSpace: "nowrap",
  },
  td: {
    borderBottom: `1px solid ${C.border}`,
    textAlign: "left",
    padding: "8px 4px",
    fontWeight: 400,
    color: C.text,
    verticalAlign: "top",
  },
  primaryBtn: {
    width: "100%",
    minHeight: 48,
    padding: "12px 16px",
    border: "none",
    borderRadius: R.btn,
    fontFamily: "inherit",
    fontSize: F.md,
    fontWeight: 700,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  foot: { marginTop: 8, fontSize: F.sm, color: C.sub, lineHeight: 1.6 },
  loginLink: {
    background: "transparent",
    border: "none",
    minHeight: 36,
    padding: "0 6px",
    fontFamily: "inherit",
    fontSize: F.sm,
    fontWeight: 700,
    color: C.blue,
    textDecoration: "underline",
  },
};

/** 회원가입 화면 (주소 `/signup`) — 로그인하지 않아도, 단지 자료를 못 받아도 그대로 보인다 */
export const SignupPage = memo(function SignupPage({
  isLoggedIn,
  kakaoLoading,
  onKakaoLogin,
  onBackToList,
}: SignupPageProps) {
  // 목록을 내려 보다가 들어와도 제목부터 보이게.
  // 중괄호 필수 — 새 크롬은 scrollTo 가 Promise 를 돌려줘, 그대로 반환하면 정리 함수로 불려 화면이 죽는다
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  if (isLoggedIn) {
    return (
      <div style={S.wrap}>
        <div style={S.card}>
          <h1 style={S.title}>회원가입</h1>
          <p style={{ ...S.lead, marginBottom: 16 }}>이미 로그인되어 있습니다.</p>
          <button
            type="button"
            onClick={onBackToList}
            style={{ ...S.primaryBtn, background: C.blue, color: C.white, cursor: "pointer" }}
          >
            목록으로
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={S.wrap}>
      <div style={S.card}>
        <h1 style={S.title}>회원가입</h1>
        <p style={S.lead}>카카오 계정으로 바로 가입합니다. 가입하면 단지 점수와 상세 분석을 모두 볼 수 있어요.</p>
        <table style={S.table}>
          <thead>
            <tr>
              <th scope="col" style={S.th}>
                받는 항목
              </th>
              <th scope="col" style={S.th}>
                조건
              </th>
              <th scope="col" style={S.th}>
                쓰는 곳
              </th>
            </tr>
          </thead>
          <tbody>
            {ITEMS.map((it) => (
              <tr key={it.name}>
                <th scope="row" style={S.td}>
                  {it.name}
                </th>
                <td style={{ ...S.td, whiteSpace: "nowrap", fontWeight: 700, color: it.required ? C.red : C.sub }}>
                  {it.required ? "필수" : "선택"}
                </td>
                <td style={S.td}>{it.use}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button
          type="button"
          onClick={onKakaoLogin}
          disabled={kakaoLoading}
          style={{
            ...S.primaryBtn,
            // 카카오 노랑은 테마에 없다 — 로그인 카드(InfoPage)·로그인 안내 창과 같은 값
            background: kakaoLoading ? "#E5D85C" : "#FEE500",
            color: "#191919",
            cursor: kakaoLoading ? "default" : "pointer",
          }}
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path
              fillRule="evenodd"
              clipRule="evenodd"
              d="M9 1C4.58 1 1 3.79 1 7.21c0 2.17 1.44 4.08 3.62 5.18l-.93 3.4c-.08.3.26.54.52.36l4.07-2.68c.24.02.47.03.72.03 4.42 0 8-2.79 8-6.22S13.42 1 9 1z"
              fill="#191919"
            />
          </svg>
          {kakaoLoading ? "처리 중..." : "카카오로 회원가입"}
        </button>
        <div style={S.foot}>
          이미 회원이신가요?
          <button
            type="button"
            onClick={onKakaoLogin}
            disabled={kakaoLoading}
            style={{ ...S.loginLink, cursor: kakaoLoading ? "default" : "pointer" }}
          >
            로그인
          </button>
          <br />
          <a href="/privacy.html" target="_blank" rel="noopener noreferrer" style={{ color: C.blue }}>
            개인정보 처리방침
          </a>
          {" · "}탈퇴는 로그인한 뒤 도움말 창에서 할 수 있습니다.
        </div>
      </div>
    </div>
  );
});
