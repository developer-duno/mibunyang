import { memo } from "react";
import { C, F } from "@/theme";
import type { Apt } from "@/types/scoring";

/**
 * NaverListingLine — 네이버 매물 현황 **사실 한 줄** (세션589, 사장님 결정 V10).
 *
 * ## 무엇을 대체했나
 *
 * 옛 `SourceComparison`("같은 값을 두 곳에서 재봤어요" 3열 표, 세션 507)을 없앤 자리다.
 * 그 표의 '주변 시세' 줄은 **구 전체 12개월 매매 중위(면적 무관)** 와 네이버 주변 중위를 나란히 놓았는데,
 * 면적이 섞인 값은 손님 판단에 도움이 안 되고 두 수는 재는 대상도 달라 "같은 값"이 아니었다.
 * '전세가율' 줄은 위 비교 상자(`PricePositionBox`)가 이 단지 값(`complexJeonseRate`)으로 이미 말한다
 * (옛 면적별 막대 `PriceTable` 은 세션675 👤 다 「3개 다 지우기」로 지웠다).
 * 그래서 비교는 걷어내고, 따로 판단을 요구하지 않는 **사실**만 남겼다 — 매물 개수와 주변 단지 건축연도.
 *
 * 값이 있는 조각만 적고, 하나도 없으면 상자를 안 그린다(확인 날짜만 있는 상자는 말할 게 없다).
 *
 * ## 매물 수는 확인한 지 30일까지만 (2u 세션574, 사장님 결정 2026-12-24 「가」)
 *
 * `naverFetchedAt` = 매물을 마지막으로 확인한 시각(수집 작업이 돈 시각이 아니다). 그 시각이 없거나 못 읽거나
 * 30일이 지났으면 매물 수·날짜·머리 「네이버 매물 현황」을 숨기고 건축연도만 남긴다.
 * 정적 본문 사본 = `utils/aptStaticBody.mjs` naverListingTextNode — 같이 고친다(같음 시험이 맞댄다).
 */

/** 매물 수를 보여 주는 기간(일) — 정적 본문 `NAVER_LISTING_SHOW_DAYS` 와 같은 값(aptStaticBody.test.jsx 가 맞댄다) */
export const NAVER_LISTING_SHOW_DAYS = 30;

/** 매물 수 3종 — `field: "…"` 꼴은 `lib/tabExtraFields.test.ts` 가 소스 대조에 쓴다 */
const COUNT_PARTS: ReadonlyArray<{ field: string; label: string }> = [
  { field: "naverSellCount", label: "매매" },
  { field: "naverJeonseCount", label: "전세" },
  { field: "naverWolseCount", label: "월세" },
];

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

/** 매물을 마지막으로 확인한 시각 → "8/1". 없거나 읽을 수 없거나 30일이 지났으면 null(정확히 30일·미래 시각은 보인다). */
function confirmedText(raw: unknown, now: Date): string | null {
  if (raw == null) return null;
  const d = new Date(String(raw));
  if (Number.isNaN(d.getTime())) return null;
  if (now.getTime() - d.getTime() > NAVER_LISTING_SHOW_DAYS * 86_400_000) return null;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** `now` = 30일 판정 기준 시각(시험 주입용 · 기본 현재) */
export const NaverListingLine = memo(function NaverListingLine({ apt, now = new Date() }: { apt: Apt; now?: Date }) {
  const counts = COUNT_PARTS.map((c) => ({ ...c, value: apt[c.field] })).filter((c) => c.value != null);
  const confirmed = confirmedText(apt.naverFetchedAt, now);
  const showCounts = counts.length > 0 && confirmed != null;
  const buildYear = apt.naverBuildYear;
  if (!showCounts && buildYear == null) return null;

  return (
    <div style={S.container} data-testid="naver-listing-line">
      {showCounts && (
        <>
          <span style={S.head}>네이버 매물 현황</span>{" "}
          {counts.map((c) => `${c.label} ${String(c.value)}건`).join(" · ")}
          <span style={S.date}> ({confirmed} 마지막 확인)</span>
        </>
      )}
      {showCounts && buildYear != null && " · "}
      {buildYear != null && `주변 단지 평균 건축연도 ${String(buildYear)}년`}
    </div>
  );
});
