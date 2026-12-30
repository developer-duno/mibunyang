/**
 * 옛 대표 주소(www)의 기기 저장값(즐겨찾기·로그인 등)을 새 대표 주소로 한 번 옮긴다 (그집얼마 세션584).
 *
 * 기기 저장소는 주소마다 따로라, 주소를 바꾸면 즐겨찾기가 사라지고 로그인이 풀린 것처럼 보인다.
 * 숨은 틀로 www 의 `public/move-storage.html` 을 불러 값을 받아 저장하고, 옮긴 것이 있으면 한 번 새로 고친다.
 * 화면 그리기 **전에** 부른다 — 화면이 뜨면서 저장하는 기본값과 원래 있던 값을 갈라야 한다. 기다리지는 않는다.
 */

const NEW_ORIGIN = "https://xn--hg3bi2ac4o1ig57cnoa.com";
const OLD_ORIGIN = "https://www.xn--hg3bi2ac4o1ig57cnoa.com";
const DONE_KEY = "moved_from_www";
const FAV_KEY = "mibunyang_fav";
const CONSENT_KEY = "mibunyang_consent_marketing";
const TOKEN_KEYS = ["authToken", "expertToken", "refreshToken"];
const LOGIN_KEYS = [...TOKEN_KEYS, "userRole"];
const ANSWER_TIMEOUT_MS = 5000;
const CLEAR_TIMEOUT_MS = 1000;

type Values = Record<string, string>;

/** 화면이 뜨기만 해도 저장되는 빈 목록은 「값 없음」으로 본다 */
const isEmpty = (value: string | null | undefined) => !value || value === "[]" || value === "{}";

/** 즐겨찾기 읽기 — 옛 모양(배열)도 받는다(useFavorites 와 같은 두 모양) */
function parseFavorites(raw: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    if (Array.isArray(parsed)) {
      const addedAt = new Date().toISOString();
      return Object.fromEntries(parsed.map((id) => [String(id), { memo: "", tags: [], addedAt }]));
    }
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 두 주소의 즐겨찾기를 합친다(같은 단지는 새 주소 쪽 메모를 남김). 더할 것이 없으면 null */
function mergeFavorites(current: string | null, old: string): string | null {
  const mine = parseFavorites(current);
  const theirs = parseFavorites(old);
  if (Object.keys(theirs).every((id) => id in mine)) return null;
  return Object.keys(mine).length === 0 ? old : JSON.stringify({ ...theirs, ...mine });
}

/** 로그인 키를 한 묶음으로 저장한다. 하나라도 실패하면 전부 되돌리고 false */
function saveLogin(values: Values): boolean {
  try {
    for (const key of LOGIN_KEYS) {
      if (values[key]) localStorage.setItem(key, values[key]);
      else localStorage.removeItem(key);
    }
    return true;
  } catch {
    for (const key of LOGIN_KEYS) localStorage.removeItem(key);
    return false;
  }
}

/** 로그인 밖의 값을 저장한다. 바뀐 것이 있으면 true */
function saveOthers(values: Values, existing: Set<string>): boolean {
  let changed = false;
  for (const [key, value] of Object.entries(values)) {
    if (LOGIN_KEYS.includes(key) || isEmpty(value)) continue;
    try {
      const current = localStorage.getItem(key);
      const next = key === FAV_KEY ? mergeFavorites(current, value) : existing.has(key) ? null : value;
      if (next === null || next === current) continue;
      localStorage.setItem(key, next);
      // 새로 고친 화면이 올 때까지 살아 있는 옛 화면이 빈 목록으로 덮어쓰지 않게, 듣고 있는 훅에 새 값을 알린다
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: next }));
      changed = true;
    } catch {
      /* 저장소가 가득 참 — 이 값만 건너뛴다 */
    }
  }
  return changed;
}

export function moveStorageFromWww(reload: () => void = () => window.location.reload()): void {
  if (window.location.origin !== NEW_ORIGIN) return;
  // 카카오에서 돌아온 화면은 일회용 코드를 쓰는 중이라 새로 고치면 로그인이 깨진다 → 다음에 열 때 옮긴다
  if (window.location.pathname.startsWith("/oauth/kakao/callback")) return;

  let existing: Set<string>;
  try {
    if (localStorage.getItem(DONE_KEY)) return;
    existing = new Set(Object.keys(localStorage).filter((key) => !isEmpty(localStorage.getItem(key))));
  } catch {
    return; // 저장소를 못 쓰는 기기
  }

  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.src = `${OLD_ORIGIN}/move-storage.html`;
  const send = (type: string) => frame.contentWindow?.postMessage({ type }, OLD_ORIGIN);

  let values: Values | null = null;
  let loginMoved = false;

  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("message", onMessage);
    frame.remove();
  };

  const finish = () => {
    stop();
    try {
      // 표시가 남지 않으면 새로 고침이 되풀이될 수 있어 여기서 그만둔다
      localStorage.setItem(DONE_KEY, "1");
      if (localStorage.getItem(DONE_KEY) !== "1") return;
    } catch {
      return;
    }
    const othersMoved = saveOthers(values ?? {}, existing);
    if (loginMoved || othersMoved) reload();
  };

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== OLD_ORIGIN || event.source !== frame.contentWindow) return;
    if (event.data?.type === "move-storage:values" && !values) {
      const received: Values = { ...event.data.values };
      values = received;
      const loggedInHere = TOKEN_KEYS.some((key) => localStorage.getItem(key));
      // 마케팅 동의는 로그인한 사람의 것이라, 여기 다른 로그인이 있으면 섞지 않는다
      if (loggedInHere) delete received[CONSENT_KEY];
      if (!TOKEN_KEYS.some((key) => received[key])) return finish();
      if (!loggedInHere) {
        loginMoved = saveLogin(received);
        if (!loginMoved) return finish();
      }
      // www 의 로그인을 지웠다는 답까지 기다린다 — 먼저 새로 고치면 틀이 사라져 지우지 못한다
      clearTimeout(timer);
      timer = setTimeout(finish, CLEAR_TIMEOUT_MS);
      send("move-storage:received");
    } else if (event.data?.type === "move-storage:cleared" && values) {
      finish();
    }
  };

  let timer = setTimeout(stop, ANSWER_TIMEOUT_MS);
  window.addEventListener("message", onMessage);
  frame.addEventListener("load", () => send("move-storage:ask"));
  document.body.appendChild(frame);
}
