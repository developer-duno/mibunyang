/**
 * LH 선착순 공고 도메인 타입 — `/api/lh/sales` 응답과 화면·감시기가 같이 쓴다.
 * 자료에 없는 값은 null 로 둔다(지어내지 않는다).
 */

export interface LhRange {
  min: number;
  max: number;
}

export interface LhComplex {
  name: string | null;
  address: string | null;
  /** 17지역 약칭("경북"). 못 가르면 null */
  region: string | null;
  /** 전용면적 ㎡ */
  area: LhRange | null;
  /** 「이번 공고에 나온 세대수」 — 남은 집 수가 아니다 */
  units: number | null;
  /** 입주 시기 "YYYY-MM" */
  moveIn: string | null;
  /** 마이홈에 적힌 금액(계약금+중도금+잔금), 만원 */
  price: LhRange | null;
}

export interface LhNotice {
  id: string;
  /** 공급 기관 — LH 공고는 "LH" */
  agency: string;
  title: string;
  /** 정정 공고인가 */
  corrected: boolean;
  /** 정정에 밀려난 옛 공고인데 새 공고를 못 찾음 — 「정정 중」으로 보인다 */
  correcting: boolean;
  correctionReason: string | null;
  noticeDate: string;
  /** 마감일. 안 적혔거나 「기한 없음」이면 null */
  closeDate: string | null;
  contractStart: string | null;
  contractEnd: string | null;
  phone: string | null;
  guide: string | null;
  url: string | null;
  regions: string[];
  complexes: LhComplex[];
  /** 단지 세대수 합 — 한 곳이라도 모르면 null */
  units: number | null;
  price: LhRange | null;
}

/** start = 판매 시작 · end = 중단·종료·마감 · list = 남은 집 목록 */
export type LhNewsKind = "start" | "end" | "list";

export interface LhNews {
  id: string;
  title: string;
  date: string;
  kind: LhNewsKind;
  url: string | null;
}

/** 이번 응답에서 빠진 자료 */
export type LhPartial = "detail" | "supply" | "myhome" | "news";

export interface LhSalesResponse {
  ok: true;
  fetchedAt: string;
  notices: LhNotice[];
  /** LH 가 아닌 기관 */
  others: LhNotice[];
  news: LhNews[];
  partial: LhPartial[];
}
