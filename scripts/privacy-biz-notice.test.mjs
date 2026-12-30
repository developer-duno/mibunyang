// @ts-check
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * 업체 문의 개인정보 고지 정적 가드 (세션578 🔴0)
 *
 * ## 왜 필요한가
 *
 * `api/CLAUDE.md` 의 "알림에 개인정보를 싣는 결정 = 동의 문구와 privacy.html 이 같은 PR"
 * 규칙을 코드로 지킨다. `formatConsultAlert`(api/_lib/telegram.ts)가 회사명·담당자·연락처·
 * 이메일·문의 내용을 텔레그램(해외 서버)으로 실어 나르는데, 이 사실이 (a) 동의 문구
 * (`BIZ_CONSENT_TEXT`)와 (b) 개인정보 처리방침(`public/privacy.html`) 양쪽에 밝혀져 있지
 * 않으면 개인정보 국외 이전 고지 의무를 조용히 어기게 된다.
 *
 * 이 시험은 문구의 "뜻"이 아니라 **필수 단어가 소스에 실제로 박혀 있는지**만 본다 — 누군가
 * 나중에 이 문구를 손보다가 "텔레그램"·"해외 서버"·"국외 이전" 언급을 실수로 지우면 빨간불이
 * 켜진다.
 */

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\\/g, "/").replace(/\/$/, "");

const privacyHtml = readFileSync(`${REPO_ROOT}/public/privacy.html`, "utf8");
const bizInquirySrc = readFileSync(`${REPO_ROOT}/src/hooks/useBizInquiry.ts`, "utf8");

describe("privacy.html — 업체 문의 고지", () => {
  it("§1 표에 업체 문의 필수 수집 항목이 있다", () => {
    expect(privacyHtml).toContain("업체 문의: 회사명, 담당자 이름, 연락처, 문의 내용");
  });

  it("텔레그램 전달 사실이 2회 이상 등장한다(§3 보유기간 + §5 국외이전)", () => {
    const count = (privacyHtml.match(/텔레그램/g) ?? []).length;
    expect(count, `실제 등장 횟수 ${count}회 — §3(보유기간)·§5(위탁 및 국외 이전) 양쪽에 있어야 한다`).toBeGreaterThanOrEqual(2);
  });

  it("국외 이전 고지가 있다", () => {
    expect(privacyHtml).toContain("국외 이전");
  });

  it("시행일이 2026년 12월 31일로 갱신되어 있다", () => {
    expect(privacyHtml).toContain("시행일: 2026년 12월 31일");
  });
});

describe("privacy.html — 실제 처리와 맞는 글 (그집얼마 세션570)", () => {
  it("5항에 개인정보를 맡기는 국외 회사가 모두 있고, 「국외 이전은 하지 않습니다」는 없다", () => {
    const sec5 = privacyHtml.slice(privacyHtml.indexOf("<h2>5."), privacyHtml.indexOf("<h2>6."));
    for (const name of ["Vercel Inc.", "Upstash, Inc.", "Supabase Pte. Ltd.", "GitHub, Inc.", "Telegram Messenger Inc."]) {
      expect(sec5, `${name} 줄이 빠졌다`).toContain(`<strong>${name}</strong>`);
    }
    expect(sec5).toContain("접속 IP 주소는 약 5분");
    expect(privacyHtml).not.toContain("국외 이전은 하지 않습니다");
  });

  it("3항이 수신거부한 번호를 지운다고 약속한다 (purge-old-consults.mjs 의 purgeOptedOutSubscribers 와 짝)", () => {
    const sec3 = privacyHtml.slice(privacyHtml.indexOf("<h2>3."), privacyHtml.indexOf("<h2>4."));
    expect(sec3).toContain("수신을 거부하거나 파기를 요청할 때까지 보관");
    expect(sec3).toContain("거부하거나 요청하면 지체 없이 삭제");
  });

  it("분양 알림은 문자이고 광고성 정보라고 밝히며, 거부 방법에 080 번호가 있다 (그집얼마 세션578)", () => {
    expect(privacyHtml).not.toContain("알림톡");
    expect(privacyHtml).toContain("<td>분양 알림 신청: 휴대폰 번호, 관심 지역 또는 단지</td><td>고르신 지역·단지의 분양 시작 알림 문자(광고성 정보) 발송</td>");
    const sec2 = privacyHtml.slice(privacyHtml.indexOf("<h2>2."), privacyHtml.indexOf("<h2>3."));
    expect(sec2).toContain("문자(광고성 정보)");
    const sec3 = privacyHtml.slice(privacyHtml.indexOf("<h2>3."), privacyHtml.indexOf("<h2>4."));
    // 080 은 14일 안에 걸어야 적용되고 다음 회차에 지워진다 — 「언제든지」는 문자 속 주소에만 붙는다
    expect(sec3).toContain("080-500-4233</strong>은 문자를 받은 날부터 14일 안에 걸어야 거부가 적용되며, 전화로 거부한 번호는 다음 발송 회차(매주 월요일)에 문자를 보내기 전에 삭제합니다.");
    expect(sec3).toContain("「알림 그만 받기」 주소</strong>에서 언제든지 직접 거부할 수 있으며, 이때 번호를 바로 삭제합니다.");
  });

  it("5항에 문자를 보내는 솔라피(주)와 맡기는 정보·하는 일이 있다 (그집얼마 세션578)", () => {
    const sec5 = privacyHtml.slice(privacyHtml.indexOf("<h2>5."), privacyHtml.indexOf("<h2>6."));
    const item = /<li><strong>솔라피\(주\)<\/strong>[\s\S]*?<\/li>/.exec(sec5)?.[0] ?? "";
    expect(item).toContain("휴대폰 번호, 문자 글");
    expect(item).toContain("문자 보내기와 수신거부 접수");
  });

  it("5항의 GitHub 은 점검만 하고 문자를 보내지 않는다 (그집얼마 세션585 — notify-subscribers.workflow.test.mjs 와 짝)", () => {
    const sec5 = privacyHtml.slice(privacyHtml.indexOf("<h2>5."), privacyHtml.indexOf("<h2>6."));
    const item = /<li><strong>GitHub, Inc\.<\/strong>[\s\S]*?<\/li>/.exec(sec5)?.[0] ?? "";
    expect(item).toContain("휴대폰 번호와 관심 지역·단지"); // 점검 때도 신청 표를 읽는다
    expect(item).toContain("회사가 필요할 때만 하며, 문자는 보내지 않음");
    expect(privacyHtml).not.toMatch(/문자 보내기 요청|매주 알림 대상/);
  });

  it("1항에 카카오 회원번호와 분양 알림의 관심 단지가 있다", () => {
    const sec1 = privacyHtml.slice(privacyHtml.indexOf("<h2>1."), privacyHtml.indexOf("<h2>2."));
    expect(sec1).toContain("카카오 회원번호");
    expect(sec1).toContain("<td>필수</td><td>분양 알림 신청: 휴대폰 번호, 관심 지역 또는 단지</td>");
  });
});

describe("카카오 가입 — 전화번호 선택 (그집얼마 세션591 · 카카오 심사 = 화면·방침·신청의 필수/선택이 같아야 함)", () => {
  it("방침 1항 표에서 카카오계정 이메일은 필수, 전화번호는 선택이다", () => {
    const rows = [...privacyHtml.matchAll(/<tr><td>(필수|선택)<\/td><td>([^<]*카카오계정[^<]*)<\/td>/g)];
    expect(rows.map((r) => [r[1], r[2]])).toEqual([
      ["필수", "닉네임, 카카오계정(이메일)"],
      ["선택", "카카오계정(전화번호)"],
    ]);
  });

  it("방침 1항 회원 표의 필수 줄에는 전화번호가 없고, 선택 줄에는 한 번 있다 (카카오계정이라는 말이 없는 줄도)", () => {
    const member = privacyHtml.slice(privacyHtml.indexOf("가. 카카오 계정 간편 로그인"), privacyHtml.indexOf("나. 상담 신청"));
    const rows = [...member.matchAll(/<tr><td>(필수|선택)<\/td><td>([\s\S]*?)<\/td>/g)].map((r) => [r[1], r[2]]);
    const phoneRows = (/** @type {string} */ want) =>
      rows.filter(([kind, item]) => kind === want && /전화번호|휴대폰|연락처/.test(item)).map(([, item]) => item);
    expect(rows.filter(([kind]) => kind === "필수").length).toBeGreaterThan(0); // 표를 못 읽어 조용히 통과하지 않게
    expect(phoneRows("필수")).toEqual([]);
    expect(phoneRows("선택")).toEqual(["카카오계정(전화번호)"]);
  });

  it.each(["src/components/LoginPromptModal.tsx", "src/components/sections/InfoPage.tsx"])(
    "%s 의 가입 안내가 방침과 같다",
    (file) => {
      const src = readFileSync(`${REPO_ROOT}/${file}`, "utf8").replace(/\s+/g, " ");
      expect(src).toContain(
        "카카오 로그인 시 닉네임·이메일(필수), 전화번호·프로필 사진(선택)을 수집합니다. 전화번호는 회원 확인과 회원님께 드리는 연락에 사용되며, 광고 문자는 따로 동의하신 분께만 보냅니다."
      );
      expect(src).not.toContain("동의하지 않아도 이용할 수 있어요");
    }
  );
});

describe("useBizInquiry.ts — 동의 문구", () => {
  it("BIZ_CONSENT_TEXT 에 텔레그램(해외 서버) 전달 사실이 명시되어 있다", () => {
    const m = /export const BIZ_CONSENT_TEXT\s*=\s*\n?\s*"([^"]*)"/.exec(bizInquirySrc);
    expect(m, "BIZ_CONSENT_TEXT 상수를 소스에서 찾지 못했다 — 선언 형태가 바뀌었을 수 있다").not.toBeNull();
    const text = m?.[1] ?? "";
    expect(text).toContain("텔레그램(해외 서버)");
  });
});
