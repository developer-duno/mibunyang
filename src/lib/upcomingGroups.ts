// 곧 분양 카드 시간축 그룹핑 (세션 469 PR2)
// 벤치마킹 확정안: 큰 월 그리드 대신 "D-day 임박 → N월 예정" 아젠다 리스트.
// 데이터가 월-only(YYYY-MM, 일자 미상)가 많아 거짓 날짜 없이 "N월 예정" 그룹으로 표현.

import type { UpcomingApt } from "@/types/upcoming";

/** recruitDate 가 월-only(YYYY-MM / YYYY.MM, 일자 없음)인지 */
export function isMonthOnly(recruitDate: string | null | undefined): boolean {
  if (!recruitDate || typeof recruitDate !== "string") return false;
  return /^\d{4}[.-]\d{2}$/.test(recruitDate.trim());
}

/** recruitDate → "YYYY-MM" 월 키. 파싱 불가면 null. (일자 있으면 앞 7자, 월-only면 그대로) */
export function monthKey(recruitDate: string | null | undefined): string | null {
  if (!recruitDate || typeof recruitDate !== "string") return null;
  const s = recruitDate.trim().replace(/\./g, "-");
  const m = s.match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : null;
}

/** "YYYY-MM" → "N월 예정" 라벨 (연도가 올해와 다르면 "YYYY년 N월 예정") */
export function monthLabel(key: string, thisYear: number): string {
  const [y, mo] = key.split("-");
  const month = Number(mo);
  return Number(y) === thisYear ? `${month}월 예정` : `${y}년 ${month}월 예정`;
}

/**
 * 월-only 카드의 칩 글자 — 모집 시작 묶음이면 "N월 모집 시작"(올해가 아니면 "YYYY년 N월 모집 시작"), 그 밖은 "N월 예정".
 * 월-only 가 아니면 null. started 는 groupUpcoming 이 낸 묶음에서 받는다(여기서 날짜를 다시 판정하지 않는다 · 그집얼마 세션 551).
 * scripts/postbuild-prerender.mjs upcomingLineParts 의 chip 이 같은 글자다.
 */
export function monthChipLabel(
  recruitDate: string | null | undefined,
  started: boolean,
  thisYear: number
): string | null {
  const key = isMonthOnly(recruitDate) ? monthKey(recruitDate) : null;
  if (!key) return null;
  const [y, mo] = key.split("-");
  if (!started) return `${Number(mo)}월 예정`;
  return `${Number(y) === thisYear ? "" : `${y}년 `}${Number(mo)}월 모집 시작`;
}

export interface UpcomingGroup {
  /** "imminent" = D-day 임박(일정 확정) / "month:YYYY-MM" = 월 예정 / "started" = 모집 시작함 / "etc" = 미상 */
  key: string;
  label: string;
  items: UpcomingApt[];
}

/**
 * 모집 시작 묶음 안 정렬 키 — 내림차순으로 놓으면 최근 모집이 먼저(그집얼마 세션 551).
 * 일자 있음 = "YYYY-MM-DD", 월만 있음(또는 일자를 못 읽음) = "YYYY-MM-00" → 같은 달 안에서 일자 있는 단지 뒤.
 * 키가 같으면 원래 순서(안정 정렬). scripts/postbuild-prerender.mjs 에 같은 사본이 있다(같음 시험 = upcomingStatic.test.jsx).
 */
function startedSortKey(recruitDate: string | null | undefined, mk: string): string {
  const s = String(recruitDate ?? "")
    .trim()
    .replace(/\./g, "-");
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : `${mk}-00`;
}

/**
 * 카드 items 를 시간축 그룹으로 나눈다.
 * - 임박 그룹: 일자 확정(monthOnly 아님) + 오늘~7일 이내(D-7 이상). 임박 순(가까운 날 먼저).
 * - 월 그룹: 이번 달 이후의 월(월-only 포함, 일자가 오늘 이후인 것). 오름차순.
 * - 모집 시작 그룹(그집얼마 세션 551): 이번 달보다 앞선 달(월-only 포함) + 일자가 오늘보다 앞선 날(같은 달이어도).
 *   지난 달을 「N월 예정」으로 부르지 않는다. 최근 모집 먼저(startedSortKey 내림차순). 월 그룹 뒤 · 미정 앞.
 * - 기타 그룹: 날짜 파싱 불가(미정 등). 원래 순서.
 * @param items /api/upcoming 카드 배열
 * @param today 기준일 (테스트 주입용)
 */
export function groupUpcoming(items: UpcomingApt[], today: Date = new Date()): UpcomingGroup[] {
  const todayMid = new Date(today);
  todayMid.setHours(0, 0, 0, 0);
  const thisMonthKey = `${todayMid.getFullYear()}-${String(todayMid.getMonth() + 1).padStart(2, "0")}`;
  const todayKey = `${thisMonthKey}-${String(todayMid.getDate()).padStart(2, "0")}`;
  const thisYear = todayMid.getFullYear();

  const imminent: Array<{ apt: UpcomingApt; days: number }> = [];
  const byMonth = new Map<string, UpcomingApt[]>();
  const started: Array<{ apt: UpcomingApt; sortKey: string }> = [];
  const etc: UpcomingApt[] = [];

  for (const apt of items) {
    const rd = apt.presaleRecruitDate;
    const mk = monthKey(rd);
    if (!mk) {
      etc.push(apt);
      continue;
    }
    // 지난 달(월-only 포함) 또는 오늘보다 앞선 날 → 모집 시작 그룹. 이번 달 월-only("-00" 키)는 아직 지난 것이 아니다.
    const sortKey = startedSortKey(rd, mk);
    if (mk < thisMonthKey || (!sortKey.endsWith("-00") && sortKey < todayKey)) {
      started.push({ apt, sortKey });
      continue;
    }
    // 일자 확정 + 임박(오늘~7일) → 임박 그룹
    if (!isMonthOnly(rd)) {
      const d = new Date(String(rd).replace(/\./g, "-"));
      if (!isNaN(d.getTime())) {
        d.setHours(0, 0, 0, 0);
        const days = Math.round((d.getTime() - todayMid.getTime()) / 86400000);
        if (days >= 0 && days <= 7) {
          imminent.push({ apt, days });
          continue;
        }
      }
    }
    byMonth.set(mk, [...(byMonth.get(mk) ?? []), apt]);
  }

  const groups: UpcomingGroup[] = [];
  if (imminent.length) {
    imminent.sort((a, b) => a.days - b.days);
    groups.push({ key: "imminent", label: "🔥 청약 임박", items: imminent.map((x) => x.apt) });
  }
  // 월 그룹: 이번 달 이후 오름차순(지난 달은 위에서 모집 시작 그룹으로 빠졌다)
  for (const k of [...byMonth.keys()].sort()) {
    groups.push({ key: `month:${k}`, label: `📆 ${monthLabel(k, thisYear)}`, items: byMonth.get(k) ?? [] });
  }
  if (started.length) {
    started.sort((a, b) => (a.sortKey < b.sortKey ? 1 : a.sortKey > b.sortKey ? -1 : 0));
    groups.push({ key: "started", label: "🏠 모집 시작한 분양 중", items: started.map((x) => x.apt) });
  }
  if (etc.length) {
    groups.push({ key: "etc", label: "📋 일정 미정", items: etc });
  }
  return groups;
}
