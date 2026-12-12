/**
 * UpcomingCardList + UpcomingCard 컴포넌트 props 타입 (M3e).
 *
 * UpcomingCardList.jsx L45:
 *   memo(function UpcomingCardList({ items, onSubscribe, onOpenDetail, isMobile }))
 * UpcomingCard.jsx L69 (내부):
 *   memo(function UpcomingCard({ apt, onSubscribe, onOpenDetail, isMobile }))
 */
import type { UpcomingApt } from "@/types/upcoming";

export interface UpcomingCardListProps {
  items: UpcomingApt[];
  onSubscribe?: (_aptId: string) => void;
  onOpenDetail?: (_aptId: string) => void;
  isMobile: boolean;
}

export interface UpcomingCardProps {
  apt: UpcomingApt;
  /** 월-only 단지의 월 칩 글자(monthChipLabel 결과) — 일자가 있거나 미정이면 null */
  monthChip: string | null;
  onSubscribe?: (_aptId: string) => void;
  onOpenDetail?: (_aptId: string) => void;
  isMobile: boolean;
}

/**
 * computeDday 함수 반환 — D-day 라벨 + 색.
 */
export interface DdayInfo {
  label: string;
  color: string;
}
