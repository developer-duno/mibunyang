import { memo, useState } from "react";
import type { ReactNode } from "react";
import { C, F } from "@/theme";
import { SkeletonList } from "@/components/primitives";
import { fmtAddress, fmtPriceRange } from "@/lib/format";
import type { UseLhSalesReturn } from "@/hooks/useLhSales";
import type { LhComplex, LhNews, LhNewsKind, LhNotice, LhPartial, LhRange } from "@/types/lhSales";

const COMPLEX_SHOWN = 3;
const NEWS_SHOWN = 5;

const NEWS_LABEL: Record<LhNewsKind, string> = { start: "판매 시작", end: "판매 종료", list: "남은 집 목록" };
const NEWS_COLOR: Record<LhNewsKind, string> = { start: C.indigo, end: C.red, list: C.muted };

const PARTIAL_TEXT: Record<LhPartial, string> = {
  detail: "일부 공고의 단지 정보",
  supply: "일부 공고의 세대수",
  myhome: "금액과 다른 기관 공고",
  news: "최근 판매 소식",
};

const dot = (iso: string) => iso.replaceAll("-", ".");
const area2 = (n: number) => String(Math.floor(n * 100) / 100);
const fmtAreaRange = (r: LhRange | null) => {
  if (!r) return null;
  const [lo, hi] = [area2(r.min), area2(r.max)];
  return `전용 ${lo === hi ? lo : `${lo}~${hi}`}㎡`;
};
const areaOf = (list: LhComplex[]): LhRange | null => {
  const ok = list.flatMap((c) => (c.area ? [c.area] : []));
  return ok.length ? { min: Math.min(...ok.map((a) => a.min)), max: Math.max(...ok.map((a) => a.max)) } : null;
};
const priceText = (r: LhRange | null) => (r ? fmtPriceRange(r.min, r.max) : null);
const join = (parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(" · ");
const moveInText = (c: LhComplex) => c.moveIn && `${dot(c.moveIn)} 입주`;

const muted = { fontSize: F.xs, color: C.muted, marginTop: 2 } as const;
const moreButton = {
  padding: "6px 12px",
  minHeight: 36,
  marginTop: 6,
  background: C.card,
  border: `1px solid ${C.border}`,
  borderRadius: 8,
  color: C.text,
  fontFamily: "inherit",
  fontSize: F.xs,
  fontWeight: 700,
  cursor: "pointer",
} as const;

function LinkOut({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        display: "inline-flex",
        alignItems: "center",
        minHeight: 36,
        color: C.blue,
        fontSize: F.sm,
        fontWeight: 700,
      }}
    >
      {children}
    </a>
  );
}

function NoticeCard({ notice: n }: { notice: LhNotice }) {
  const [open, setOpen] = useState(false);
  const { complexes } = n;
  const first = complexes[0];
  const name = first?.name ?? n.title;
  const many = complexes.length > 1;
  const shown = open ? complexes : complexes.slice(0, COMPLEX_SHOWN);
  const price = priceText(n.price);

  return (
    <article
      aria-label={name}
      style={{ padding: "10px 12px", background: C.card, border: `1px solid ${C.border}`, borderRadius: 10 }}
    >
      <div style={{ fontSize: F.base, fontWeight: 700, color: C.text }}>
        {name}
        {many && ` 외 ${complexes.length - 1}곳`}
        {n.agency !== "LH" && <span style={{ fontSize: F.xs, color: C.muted }}> {n.agency}</span>}
      </div>
      <div style={muted}>
        {join([n.regions.join("·"), fmtAreaRange(areaOf(complexes)), !many && first && moveInText(first)])}
      </div>
      <div style={{ fontSize: F.sm, fontWeight: 700, color: C.indigo, marginTop: 4 }}>
        {join([
          n.units != null ? `이번 공고 ${n.units.toLocaleString()}세대` : "세대수는 공고문에서 확인",
          price ?? "금액은 공고문에서 확인",
        ])}
      </div>
      {price && <div style={muted}>마이홈에 적힌 금액 · 계약금+중도금+잔금</div>}
      <div style={muted}>
        {join([
          n.closeDate ? `${dot(n.closeDate)}까지` : "마감일은 공고문에서 확인",
          n.title.includes("선착순") && "선착순",
          n.contractStart && `계약 ${dot(n.contractStart)}부터`,
        ])}
      </div>

      {many && (
        <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, borderTop: `1px solid ${C.border}` }}>
          {shown.map((c, i) => (
            <li key={`${c.name}-${c.address}-${i}`} style={{ paddingTop: 6 }}>
              <div style={{ fontSize: F.sm, fontWeight: 700, color: C.text }}>{c.name ?? c.address}</div>
              <div style={muted}>
                {join([fmtAreaRange(c.area), c.units != null && `${c.units}세대`, priceText(c.price), moveInText(c)])}
              </div>
              {c.name && c.address && <div style={muted}>{fmtAddress(c.address)}</div>}
            </li>
          ))}
        </ul>
      )}
      {!many && first?.address && <div style={muted}>{fmtAddress(first.address)}</div>}
      {many && !open && complexes.length > COMPLEX_SHOWN && (
        <button type="button" onClick={() => setOpen(true)} style={moreButton}>
          {complexes.length - COMPLEX_SHOWN}곳 더 보기
        </button>
      )}

      <div style={{ ...muted, marginTop: 8 }}>
        {(n.correcting || n.corrected) && <b>{n.correcting ? "정정 중" : "정정 공고"} · </b>}
        {n.title}
      </div>
      <div style={muted}>{join([`공고일 ${dot(n.noticeDate)}`, n.phone && `문의 ${n.phone}`])}</div>
      {n.guide && <div style={muted}>{n.guide}</div>}
      {n.url && <LinkOut href={n.url}>{n.agency === "LH" ? "LH 공고 보기" : "공고 보기"}</LinkOut>}
    </article>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ marginTop: 20 }}>
      <h2 style={{ fontSize: F.base, fontWeight: 800, color: C.text, margin: "0 0 8px" }}>{title}</h2>
      {children}
    </section>
  );
}

function NewsList({ news }: { news: LhNews[] }) {
  const [open, setOpen] = useState(false);
  const shown = open ? news : news.slice(0, NEWS_SHOWN);
  return (
    <>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {shown.map((n) => (
          <li key={n.id} style={{ padding: "8px 0", borderBottom: `1px solid ${C.border}`, fontSize: F.sm }}>
            <div style={{ fontSize: F.xs, color: C.muted }}>
              {dot(n.date)} · <b style={{ color: NEWS_COLOR[n.kind] }}>{NEWS_LABEL[n.kind]}</b>
            </div>
            {n.url ? (
              <a href={n.url} target="_blank" rel="noopener noreferrer" style={{ color: C.text }}>
                {n.title}
              </a>
            ) : (
              n.title
            )}
          </li>
        ))}
      </ul>
      {!open && news.length > NEWS_SHOWN && (
        <button type="button" onClick={() => setOpen(true)} style={moreButton}>
          소식 {news.length - NEWS_SHOWN}개 더 보기
        </button>
      )}
    </>
  );
}

const cards = { display: "flex", flexDirection: "column", gap: 8 } as const;

/** 지역 칩으로 거른 공고. 「전국」이면 그대로 */
export const byLhRegion = (list: LhNotice[], region: string): LhNotice[] =>
  region === "전국" ? list : list.filter((n) => n.regions.includes(region));

interface LhSalesListProps {
  sales: UseLhSalesReturn;
  region: string;
}

/** 「LH 선착순」 탭 본문 — LH 공고 카드 · 다른 기관 · 최근 판매 소식 */
export const LhSalesList = memo(function LhSalesList({ sales, region }: LhSalesListProps) {
  const { data, error, refetch } = sales;

  if (error) {
    return (
      <div role="alert" style={{ padding: 24, textAlign: "center", background: C.redLight, borderRadius: 10 }}>
        <div style={{ fontSize: F.base, color: C.red }}>LH 공고를 불러오지 못했습니다</div>
        <button type="button" onClick={refetch} style={moreButton}>
          다시 시도
        </button>
      </div>
    );
  }
  if (!data) return <SkeletonList count={6} />;

  const notices = byLhRegion(data.notices, region);
  const others = byLhRegion(data.others, region);
  return (
    <div>
      <div style={{ fontSize: F.xs, color: C.muted, marginBottom: 8 }}>
        <div>LH 공고 기준 · 이미 팔린 집이 있을 수 있어요</div>
        <div>정확한 금액은 공고문에서 확인하세요</div>
        {data.partial.length > 0 && (
          <div role="status" style={{ color: C.amberText, fontWeight: 700 }}>
            지금 불러오지 못한 것: {data.partial.map((p) => PARTIAL_TEXT[p]).join(", ")}
          </div>
        )}
      </div>

      {notices.length === 0 ? (
        <div style={{ padding: 32, textAlign: "center", color: C.muted, fontSize: F.base }}>
          {region === "전국" ? "지금 나온" : `${region}에 지금 나온`} LH 선착순 공고가 없습니다.
        </div>
      ) : (
        <div style={cards}>
          {notices.map((n) => (
            <NoticeCard key={n.id} notice={n} />
          ))}
        </div>
      )}

      {others.length > 0 && (
        <Section title="다른 기관의 선착순 공고">
          <div style={cards}>
            {others.map((n) => (
              <NoticeCard key={n.id} notice={n} />
            ))}
          </div>
        </Section>
      )}

      {!data.partial.includes("news") && (
        <Section title="최근 판매 소식">
          {data.news.length ? (
            <NewsList news={data.news} />
          ) : (
            <div style={{ fontSize: F.sm, color: C.muted }}>최근 30일 동안 올라온 소식이 없습니다.</div>
          )}
        </Section>
      )}
    </div>
  );
});
