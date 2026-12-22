import { track } from "@vercel/analytics";

/**
 * 벤더 격리 래퍼 — @vercel/analytics 의존성을 이 파일에 한정.
 * 정적 함수이므로 useCallback 의존성 배열에 추가 불필요.
 * props 의 unknown 값은 string 으로 normalize (vercel/analytics AllowedPropertyValues 정합).
 */
type TrackValue = string | number | boolean | null | undefined;

export function trackEvent(name: string, props?: Record<string, unknown>): void {
  if (!name) return;
  try {
    if (props) {
      const normalized: Record<string, TrackValue> = {};
      for (const [k, v] of Object.entries(props)) {
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null) {
          normalized[k] = v;
        } else if (v !== undefined) {
          normalized[k] = String(v);
        }
      }
      track(name, normalized);
    } else {
      track(name);
    }
  } catch (e) {
    console.warn("[analytics]", e);
  }
}

/**
 * 방문 통계·속도 측정이 보내기 직전에 부르는 함수(`beforeSend`) — 주소에서 `?` 뒤와 `#` 뒤를 전부 뗀다.
 * 손님의 예산 범위(bmin·bmax)나 카카오 로그인 일회용 코드(code)가 밖으로 나가지 않게 한다.
 * 주소를 읽을 수 없으면 null 을 돌려줘 그 신호를 아예 보내지 않는다. 이름·칸 등 나머지는 그대로 둔다.
 */
export function stripUrlBeforeSend<T extends { url: string }>(event: T): T | null {
  try {
    const url = new URL(event.url);
    url.search = "";
    url.hash = "";
    return { ...event, url: url.href };
  } catch {
    return null;
  }
}
