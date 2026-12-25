/**
 * SubscribeForm props 타입 분할 (M3a a-1, SubscribeForm 154줄 분할 강제).
 *
 * SubscribeForm.jsx L11: memo(function SubscribeForm({ defaultRegion, defaultApt, onSuccess }))
 */

export interface SubscribeFormProps {
  defaultRegion?: string;
  defaultApt?: string;
  /** 고른 단지 이름 — 없으면 이름 없이 적는다 */
  defaultAptName?: string;
  /** 단지 고르기를 풀고 지역 칸으로 돌아가기 */
  onClearApt?: () => void;
  onSuccess?: () => void;
}
