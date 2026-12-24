import { memo } from "react";
import { C, F } from "@/theme";
import type { Apt } from "@/types/scoring";

/**
 * DongTradeLine — 같은 동 최근 6개월 아파트 매매 실거래 건수 **사실 한 줄** (세션 578, 👤 결정 2026-12-25
 * 「동네 실거래 수로 바꾸기」).
 *
 * ## 무엇을 대체했나
 *
 * 옛 `NaverListingLine`(네이버 매물 현황 · 확인 30일까지만 표시) 자리다. 네이버 옛 주소가 닫혀 매물 수가 새로
 * 채워지지 않아, 우리가 직접 모으는 국토부 실거래로 셀 수 있는 사실로 바꿨다. 그 앞에는 두 출처 대조표가 있었다
 * (세션589 에 걷어냄) — '주변 시세'·'전세가율' 비교를 여기에 되살리지 않는다.
 *
 * 값 = `apt.dongSale6m`(`scripts/collectors/_trade-scope.mjs` dongSale6m, 상세 꾸러미 전용) — 동은 그 동,
 * 읍·면은 읍·면 전체를 6개월 전 달 1일부터 센 수라 이름도 「진접읍」처럼 읍·면까지만 온다.
 * 0건은 「신고된 거래 없음」, 모름(null·깨진 값)이면 건수를 말하지 않는다. 건축연도도 없으면 상자를 안 그린다.
 * 정적 본문 사본 = `utils/aptStaticBody.mjs` dongTradeTextNode — 같이 고친다(같음 시험이 맞댄다).
 */
const S = {
  // DataSectionBlock 의 DSB_S.container 와 같은 박스 (같은 탭 형제와 시각 일관)
  container: {
    background: C.bg,
    borderRadius: 10,
    padding: "10px 12px",
    marginBottom: 10,
    border: `1px solid ${C.border}`,
    fontSize: F.sm,
    color: C.sub,
    lineHeight: 1.6,
  },
  head: { fontWeight: 700, color: C.text },
  date: { color: C.muted },
} as const;

export const DongTradeLine = memo(function DongTradeLine({ apt }: { apt: Apt }) {
  const n = apt.dongSale6m?.n;
  const known = typeof n === "number" && Number.isInteger(n) && n >= 0;
  const buildYear = apt.naverBuildYear;
  if (!known && buildYear == null) return null;

  return (
    <div style={S.container} data-testid="dong-trade-line">
      {known && (
        <>
          <span style={S.head}>{apt.dongSale6m?.dong || "같은 동"} 아파트 매매 실거래</span>{" "}
          {n > 0 ? `${n.toLocaleString("ko-KR")}건` : "신고된 거래 없음"}
          <span style={S.date}> (최근 6개월)</span>
        </>
      )}
      {known && buildYear != null && " · "}
      {buildYear != null && `주변 단지 평균 건축연도 ${String(buildYear)}년`}
    </div>
  );
});
