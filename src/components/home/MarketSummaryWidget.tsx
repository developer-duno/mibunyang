import { memo, useMemo, useState } from "react";
import { C, F } from "@/theme";
import { WidgetCard } from "./WidgetCard";
import { inUnsoldList, officialUnsoldSource } from "@/utils/unsoldFacts.mjs";
import type { ScoredApt } from "@/types/hooks";

/** 가격대 칸 클릭 = 그 예산으로 목록 보기. 억 단위(BudgetPanel 과 같은 단위). */
export type BudgetNav = { minEok: number | null; maxEok: number | null };

type MarketSummaryWidgetProps = {
  scored: ScoredApt[];
  dataFreshnessText: string | null;
  /** 가격대 클릭 — 예산 필터를 걸고 목록으로. 미전달 시 정적(테스트 호환) */
  onBudgetNav?: (_label: string, _nav: BudgetNav) => void;
  /** 지역 막대 클릭 — 그 지역으로 필터를 걸고 목록으로. 미전달 시 막대는 정적 */
  onRegionNav?: (_region: string) => void;
};

/**
 * 가격대 구간 — 경계는 **BudgetPanel 의 프리셋(3/5/7/10억)과 같다.**
 * 현황판에서 넘어간 손님이 목록의 예산 프리셋 버튼과 같은 경계를 보게 하려는 것이다.
 * 경계를 따로 정하면 "현황판은 8억인데 목록 버튼은 7억"처럼 두 화면이 다른 말을 한다.
 *
 * ⚠️ 중위값을 내지 않는다. 전국 중위 하나는 p10~p90 이 2.9배(1,461~4,288만원/평) 퍼진 것을
 * 숨기고, 그 숫자가 자기 얘기인 손님이 거의 없다. 손님의 물음은 "전국이 대체로 얼마냐"가
 * 아니라 **"내 예산에 뭐가 몇 개 있냐"** 라서, 구간별 개수가 그 물음에 바로 답한다.
 * 덤으로 총액은 기준이 하나뿐이라(손님이 실제로 내는 돈) 면적 기준 혼재 문제도 없다.
 *
 * 실측(2026-09-20 라이브 1,829곳): 184 / 819 / 477 / 236 / 113 — 한 구간이 비지 않는다.
 */
const BUDGET_BANDS: Array<{ label: string; minEok: number | null; maxEok: number | null }> = [
  { label: "3억 미만", minEok: null, maxEok: 3 },
  { label: "3~5억", minEok: 3, maxEok: 5 },
  { label: "5~7억", minEok: 5, maxEok: 7 },
  { label: "7~10억", minEok: 7, maxEok: 10 },
  { label: "10억 이상", minEok: 10, maxEok: null },
];

/** 만원 단위 가격 → 억 */
const EOK = 10000;

/**
 * 처음에 보여줄 지역 수. 17개를 다 펼치면 현황판이 휴대폰 화면의 73%(1,171px)를 먹어
 * 홈의 다른 위젯(추천·지도·최근 본)이 한참 아래로 밀린다(세션552 화면 실측).
 * 미분양이 많은 5곳이 이 위젯의 요지라 그것만 먼저 보이고, 나머지는 눌러서 편다.
 */
const REGION_PREVIEW_N = 5;

export type BudgetBucket = { label: string; count: number; minEok: number | null; maxEok: number | null };

/**
 * 가격대별 단지 수. 가격 없는 단지는 어느 구간에도 넣지 않는다(억지로 채우지 않는다).
 * 새 수집 0: 이미 로드된 scored 를 클라이언트에서 집계한다(원장 Q5 "집계만").
 *
 * ⚠️ **여기서 센 수는 그 칸을 눌렀을 때 목록에 뜨는 수와 같아야 한다.** 세션552 적대검증이
 * 다섯 칸 전부 어긋난 것을 실측으로 잡았다(3~5억 819 표시 → 729 노출, 3억미만 184 → 219로
 * 되레 증가). 원인이 셋이었고 그 셋을 여기서 맞춘다:
 *
 *   ① **모집단** — 목록은 `hideNoUnsold` 기본 켜짐이라 `unsold > 0` 인 1,691곳만 보여준다
 *      (세션689: + 명단 등재·수 비공개 — 판정은 목록과 같은 `countsAsUnsold`).
 *      위젯이 전체 1,895곳을 세면 손님이 본 수보다 적게 나온다 → 같은 조건으로 센다.
 *   ② **경계** — 목록 필터는 `<= max`(폐구간)인데 위젯이 `< hi`(반개구간)였다. 정확히
 *      3·5·7·10억인 단지(실측 4+2+1곳)가 어긋난다 → 목록과 같은 폐구간으로 맞춘다.
 *      그래서 위 칸의 `min` 은 아래 칸의 `max` 와 겹치는데, 목록이 그렇게 동작하므로
 *      **위젯이 목록을 따라간다**(겹치는 소수 단지는 두 칸에 모두 셈 — 목록도 그렇다).
 *   ③ **가격 없음** — 목록 필터의 `price ?? 0` 이 가격 미상 66곳을 0원으로 쳐서 상한 필터를
 *      통과시켰다. 그건 목록 쪽 결함이라 `filterEngine` 에서 함께 고쳤다(같은 PR).
 */
export function buildBudgetBuckets(scored: ScoredApt[]): BudgetBucket[] {
  return BUDGET_BANDS.map((b) => {
    const lo = b.minEok == null ? -Infinity : b.minEok * EOK;
    const hi = b.maxEok == null ? Infinity : b.maxEok * EOK;
    const count = scored.filter((s) => {
      const p = s.apt.price;
      // 가격이 없거나 0 이하면 제외 — "3억 미만"에 쓸어 담지 않는다
      if (typeof p !== "number" || !Number.isFinite(p) || p <= 0) return false;
      // 목록의 기본값(hideNoUnsold)과 같은 모집단 — 목록 필터와 **같은 함수**라 칸의 수 = 눌렀을 때 목록 수
      if (!inUnsoldList(s.apt)) return false;
      return p >= lo && p <= hi; // 폐구간 — filterEngine 과 같은 잣대
    }).length;
    return { label: b.label, count, minEok: b.minEok, maxEok: b.maxEok };
  });
}

export type RegionBar = { region: string; unsold: number };

/**
 * 시도별 미분양 세대수(국토교통부 공식 합계) — 많은 순. 값은 굽기가 그 시도의 모든 카드에 똑같이 붙인 `sidoUnsold` 다.
 * 단지 미분양률의 중위를 쓰지 않는다 — 단지 수를 아는 곳이 지역마다 두어 곳뿐이라 지역을 대표하지 못한다(세션719).
 * 칸이 없는 옛 자료면 빈 배열(= 막대를 그리지 않는다).
 */
export function buildRegionBars(scored: ScoredApt[]): RegionBar[] {
  const byRegion = new Map<string, number>();
  for (const { apt } of scored) {
    if (apt.region && apt.sidoUnsold != null) byRegion.set(apt.region, apt.sidoUnsold);
  }
  return [...byRegion].map(([region, unsold]) => ({ region, unsold })).sort((a, b) => b.unsold - a.unsold);
}

/**
 * 시장 현황판 (PR-5) — 가격대별 단지 수 + 시도별 미분양 세대수 막대.
 * 점수 파생 금지(비로그인 공개 정책). 이미 로드된 scored 를 클라이언트 집계, 새 fetch 0.
 */
export const MarketSummaryWidget = memo(function MarketSummaryWidget({
  scored,
  dataFreshnessText,
  onBudgetNav,
  onRegionNav,
}: MarketSummaryWidgetProps) {
  const buckets = useMemo(() => buildBudgetBuckets(scored), [scored]);
  const bars = useMemo(() => buildRegionBars(scored), [scored]);

  const [regionsOpen, setRegionsOpen] = useState(false);
  const shownBars = regionsOpen ? bars : bars.slice(0, REGION_PREVIEW_N);

  const maxBucket = useMemo(() => buckets.reduce((m, b) => (b.count > m ? b.count : m), 0), [buckets]);
  const maxUnsold = bars[0]?.unsold ?? 0; // 많은 순이라 첫 막대가 가장 길다
  const unsoldSource = useMemo(
    () => officialUnsoldSource(scored.find((s) => s.apt.guUnsoldMonth)?.apt.guUnsoldMonth),
    [scored]
  );

  const bucketInner = (b: BudgetBucket) => (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 6 }}>
        <span style={{ fontSize: F.sm, fontWeight: 700, color: C.text }}>{b.label}</span>
        <span style={{ fontSize: F.sm, fontWeight: 800, color: C.text }}>{b.count.toLocaleString()}곳</span>
      </div>
      <div style={{ background: C.slate100, borderRadius: 4, height: 6, overflow: "hidden", marginTop: 3 }}>
        <div
          style={{
            width: `${maxBucket > 0 ? (b.count / maxBucket) * 100 : 0}%`,
            height: "100%",
            background: C.indigo,
            borderRadius: 4,
          }}
        />
      </div>
    </>
  );

  const barRow = (b: RegionBar) => (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 6 }}>
        <span style={{ fontSize: F.sm, fontWeight: 700, color: C.text }}>{b.region}</span>
        <span style={{ fontSize: F.xs, color: C.text, fontWeight: 700 }}>{b.unsold.toLocaleString("ko-KR")}세대</span>
      </div>
      <div style={{ background: C.slate100, borderRadius: 4, height: 6, overflow: "hidden", marginTop: 3 }}>
        <div
          style={{
            width: `${maxUnsold > 0 ? (b.unsold / maxUnsold) * 100 : 0}%`,
            height: "100%",
            background: C.blue,
            borderRadius: 4,
          }}
        />
      </div>
    </>
  );

  return (
    <WidgetCard title="📊 시장 현황판">
      <div>
        <div style={{ fontSize: F.xs, color: C.muted, marginBottom: 6 }}>가격대별 단지 수 (분양가 기준)</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {buckets.map((b) =>
            onBudgetNav ? (
              <button
                key={b.label}
                onClick={() => onBudgetNav(b.label, { minEok: b.minEok, maxEok: b.maxEok })}
                aria-label={`${b.label} ${b.count}곳 — 이 가격대 목록 보기`}
                style={{
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  background: "transparent",
                  border: "none",
                  padding: "4px 2px",
                  cursor: "pointer",
                  minHeight: 40,
                }}
              >
                {bucketInner(b)}
              </button>
            ) : (
              <div key={b.label} style={{ padding: "4px 2px" }}>
                {bucketInner(b)}
              </div>
            )
          )}
        </div>
      </div>

      {bars.length > 0 && (
        <div style={{ marginTop: 4 }}>
          <div style={{ fontSize: F.xs, color: C.muted, marginBottom: 6 }}>시도별 미분양 세대수 · {unsoldSource}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {shownBars.map((b) =>
              onRegionNav ? (
                <button
                  key={b.region}
                  onClick={() => onRegionNav(b.region)}
                  aria-label={`${b.region} 미분양 ${b.unsold.toLocaleString("ko-KR")}세대 — ${b.region} 목록 보기`}
                  style={{
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    background: "transparent",
                    border: "none",
                    padding: "4px 2px",
                    cursor: "pointer",
                    minHeight: 40,
                  }}
                >
                  {barRow(b)}
                </button>
              ) : (
                <div key={b.region} style={{ padding: "4px 2px" }}>
                  {barRow(b)}
                </div>
              )
            )}
          </div>
          {bars.length > REGION_PREVIEW_N && (
            <button
              onClick={() => setRegionsOpen((v) => !v)}
              aria-expanded={regionsOpen}
              style={{
                marginTop: 8,
                background: "transparent",
                border: "none",
                color: C.blue,
                fontSize: F.sm,
                fontWeight: 700,
                cursor: "pointer",
                padding: "6px 2px",
                minHeight: 36,
              }}
            >
              {regionsOpen ? "접기 ▲" : "지역 " + (bars.length - REGION_PREVIEW_N) + "개 더 보기 ▾"}
            </button>
          )}
        </div>
      )}

      <div style={{ fontSize: F.xs, color: C.muted, marginTop: 2 }}>
        전국 {scored.length.toLocaleString()}개 단지 · {dataFreshnessText ?? "갱신일 정보 없음"}
      </div>
    </WidgetCard>
  );
});
