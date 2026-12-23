import { memo } from "react";
import { C, F } from "@/theme";
import { useLhSales } from "@/hooks/useLhSales";

/** 첫 화면 위쪽 한 줄 — LH 선착순 공고 수와 가장 최근 공고일. 로딩·실패·0건이면 아무것도 안 그린다 */
export const LhSalesBand = memo(function LhSalesBand({ onOpen }: { onOpen: () => void }) {
  const { data } = useLhSales();
  if (!data?.notices.length) return null;
  const latest = data.notices.reduce((max, n) => (n.noticeDate > max ? n.noticeDate : max), "");
  const [, month, day] = latest.split("-").map(Number);
  return (
    <button
      type="button"
      onClick={onOpen}
      style={{
        width: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        padding: "10px 12px",
        marginTop: 8,
        minHeight: 44,
        background: C.indigoLight,
        border: `1px solid ${C.purpleBorder}`,
        borderRadius: 10,
        color: C.indigo,
        fontFamily: "inherit",
        fontSize: F.sm,
        fontWeight: 700,
        textAlign: "left",
        cursor: "pointer",
      }}
    >
      <span>
        LH 선착순 공고 {data.notices.length}개{month && day ? ` · 가장 최근 ${month}월 ${day}일` : ""}
      </span>
      <span aria-hidden>›</span>
    </button>
  );
});
