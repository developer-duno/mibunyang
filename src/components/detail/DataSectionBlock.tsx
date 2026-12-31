import { Fragment, memo, useState } from "react";
import { C, F } from "@/theme";
import { FIELD_META } from "@/constants/fieldMeta";
import { computeCompleteness } from "@/lib/completeness";
import { fieldsOf, dataValueColor } from "@/lib/dataSections";
import { HighlightField } from "./HighlightField";
import { CompletenessDonut } from "./CompletenessDonut";
import { HelpHint } from "@/components/HelpHint";
import { guUnsoldText } from "@/utils/unsoldFacts.mjs";
import { unsoldName, unsoldNoticeText } from "@/utils/unsoldState.mjs";
import type { Apt } from "@/types/scoring";
import type { DataSection } from "@/types/components/DataSections.types";

// 공공데이터 섹션 1개 = 자체 접힘 + 자체 박스 (세션 408 D2a — 구 DataSections 단일토글 해체).
// SchoolInfo/NearbyChildcareSection 과 byte-identical 박스 → 같은 탭 형제와 시각 일관.
// 헤더(제목+채움률 도넛+▼)는 항상 표시, 본문은 open 시. 기본 접힘(사장님 결정 — spec "기본 접힘+더보기").

const DSB_S: Record<string, import("react").CSSProperties> = {
  // SchoolInfo.tsx L26 / 구 DS_S.container 와 byte-identical
  container: {
    background: C.bg,
    borderRadius: 10,
    padding: "10px 12px",
    marginBottom: 10,
    border: `1px solid ${C.border}`,
  },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, cursor: "pointer" },
  title: { fontSize: F.sm, fontWeight: 700, color: C.sub },
  body: { marginTop: 8 },
  highlightRowBase: { display: "flex", flexWrap: "wrap", gap: 8 },
  grid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px 12px" },
  gridCell: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "3px 0" },
  gridLabel: { fontSize: F.xs, color: C.muted },
  gridValueBase: { fontSize: F.xs, fontWeight: 600 },
  subSectionTitle: {
    fontSize: F.sm,
    fontWeight: 700,
    color: C.sub,
    marginBottom: 4,
    paddingBottom: 4,
    borderBottom: `1px solid ${C.border}`,
  },
  link: { fontSize: F.sm, color: C.blue, fontWeight: 600, textDecoration: "underline" },
};

export const DataSectionBlock = memo(function DataSectionBlock({
  section,
  apt,
  defaultOpen = false,
}: {
  section: DataSection;
  apt: Apt;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const allFields = fieldsOf(section);
  const hasAny = allFields.some((f) => apt[f] != null);
  // 필드 전부 null 이면 섹션 자체를 안 그린다(세션595 D3) — 옛 판은 펼친 자리에 "데이터 수집 중..."을 띄웠다.
  //   우리 수집 상태를 손님에게 말하는 글이라 지웠다(옛 hideWhenEmpty 섹션만 숨기던 것을 전 섹션 기본으로).
  if (!hasAny) return null;
  const sectionPct = computeCompleteness(allFields, apt).pct;

  return (
    <div style={DSB_S.container}>
      <div
        onClick={() => setOpen((v) => !v)}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        style={DSB_S.head}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ ...DSB_S.title, display: "flex", alignItems: "center" }}>
            {section.title}
            {section.hint && <HelpHint text={section.hint} label={section.title} />}
          </span>
          <CompletenessDonut pct={sectionPct} size={40} label={section.title} />
        </div>
        <span
          style={{
            fontSize: F.sm,
            color: C.muted,
            transition: "transform .2s",
            transform: open ? "rotate(180deg)" : "rotate(0)",
            display: "inline-block",
          }}
        >
          ▼
        </span>
      </div>
      {open && (
        <div style={DSB_S.body}>
          {section.highlight && (
            <div style={{ ...DSB_S.highlightRowBase, marginBottom: section.grid ? 6 : 0 }}>
              {section.highlight.map((f) => (
                <HighlightField key={f} field={f} apt={apt} dataValueColor={dataValueColor} />
              ))}
            </div>
          )}
          {section.grid && (
            <div style={DSB_S.grid}>
              {section.grid.map((f) => {
                const meta = (
                  FIELD_META as Record<string, { label: string; fmt?: (_v: unknown, _apt: unknown) => unknown }>
                )[f];
                if (!meta) return null;
                const val = apt[f];
                // 이 단지의 수를 모르면 바로 아래에 그 시군구의 공식 합계를 한 줄로(세션719 👤 12-31)
                const guUnsold = f === "unsold" ? guUnsoldText(apt) : null;
                // 청약홈 수는 이름이 「추가 모집」이고 값에 출처까지 붙어 반 칸에 안 들어간다 → 가로 한 줄(👤 12-31 결정 ⑨)
                const recruit = f === "unsold" && unsoldNoticeText(apt) != null;
                return (
                  <Fragment key={f}>
                    <div style={recruit ? { ...DSB_S.gridCell, gridColumn: "1 / -1", gap: 8 } : DSB_S.gridCell}>
                      <span style={DSB_S.gridLabel}>{recruit ? `${unsoldName(apt)} 세대` : meta.label}</span>
                      <span
                        style={{
                          ...DSB_S.gridValueBase,
                          color: dataValueColor(f, val),
                          ...(recruit && { textAlign: "right" }),
                        }}
                      >
                        {String(meta.fmt ? meta.fmt(val, apt) : (val ?? ""))}
                      </span>
                    </div>
                    {guUnsold && (
                      <div data-testid="gu-unsold" style={{ ...DSB_S.gridCell, gridColumn: "1 / -1", gap: 8 }}>
                        <span style={DSB_S.gridLabel}>{guUnsold.label}</span>
                        <span style={{ ...DSB_S.gridValueBase, color: C.text, textAlign: "right" }}>
                          {guUnsold.value}
                        </span>
                      </div>
                    )}
                  </Fragment>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

// ── 부가블록 3종 (구 DataSections L273-299 — 자체 박스로 탭에 직접 배치) ──

// 주변 편의시설 상세 (→ 입지 탭)
export const NearbyFacilitiesBlock = memo(function NearbyFacilitiesBlock({ apt }: { apt: Apt }) {
  const facilities = (apt.nearbyFacilities as Array<{ name: string; dist: number }> | undefined) ?? [];
  if (facilities.length === 0) return null;
  return (
    <div style={DSB_S.container}>
      <div style={DSB_S.subSectionTitle}>주변 편의시설 상세</div>
      {facilities.slice(0, 8).map((f, i) => (
        <div key={i} style={DSB_S.gridCell}>
          <span style={DSB_S.gridLabel}>{f.name}</span>
          <span style={{ ...DSB_S.gridValueBase, color: f.dist <= 300 ? C.green : f.dist <= 700 ? C.blue : C.text }}>
            {f.dist}m
          </span>
        </div>
      ))}
    </div>
  );
});

// 층별 매매가 (시·군·구 전체 실거래) 블록은 세션675 👤 「같이 지우기」로 지웠다(시세 탭에 시·군·구 전체 값을 두지 않는다).

// 국토부 모집공고 원문 링크 (→ 분양 탭). 라벨 = "국토부 모집공고 원문" (PresaleInfo "청약홈 공고"와 차별화).
export const AnnouncementLink = memo(function AnnouncementLink({ apt }: { apt: Apt }) {
  if (!apt.announcementUrl) return null;
  return (
    <div style={DSB_S.container}>
      <a href={String(apt.announcementUrl)} target="_blank" rel="noopener noreferrer" style={DSB_S.link}>
        국토부 모집공고 원문 보기
      </a>
    </div>
  );
});
