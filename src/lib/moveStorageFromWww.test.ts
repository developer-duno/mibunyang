// 기기 저장값 옮기기(그집얼마 세션584) — 부르는 쪽(moveStorageFromWww.ts)과 www 쪽 실제 파일(public/move-storage.js)을 이어서 돌린다.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { moveStorageFromWww } from "./moveStorageFromWww";

declare const jsdom: { reconfigure: (_: { url: string }) => void };

const NEW = "https://xn--hg3bi2ac4o1ig57cnoa.com";
const OLD = "https://www.xn--hg3bi2ac4o1ig57cnoa.com";
const DONE = "moved_from_www";
const script = readFileSync("public/move-storage.js", "utf8");

type Store = Record<string, string>;
type Listener = (_: { origin: string; source: unknown; data: unknown }) => void;

const fav = (memo: string) => ({ memo, tags: [], addedAt: "2026-12-01T00:00:00.000Z" });
const frame = () => document.querySelector("iframe");
const reload = vi.fn();

/** www 쪽 창 — 실제 move-storage.js 를 가짜 창에서 돌린다. posts = 부모에게 보낸 것 */
function openWww(store: Store, parentPost: (_data: any, _target: string) => void) {
  const listeners: Listener[] = [];
  const parent = { postMessage: parentPost };
  const fakeWindow = {
    parent,
    addEventListener: (_type: string, fn: Listener) => listeners.push(fn),
    localStorage: {
      getItem: (k: string) => store[k] ?? null,
      removeItem: (k: string) => delete store[k],
    },
  };
  new Function("window", script)(fakeWindow);
  return { parent, tell: (e: Parameters<Listener>[0]) => listeners.forEach((fn) => fn(e)) };
}

function answer(data: unknown, origin = OLD, source: unknown = frame()?.contentWindow) {
  window.dispatchEvent(new MessageEvent("message", { data, origin, source: source as Window }));
}

/** 숨은 틀이 다 열린 순간 — 두 창을 실제 주고받기로 잇는다. dropCleared = 「지웠다」 답이 안 오는 경우 */
function frameLoads(store: Store, { dropCleared = false } = {}) {
  const el = frame()!;
  const www = openWww(store, (data, target) => {
    if (target !== window.location.origin) return;
    if (dropCleared && data.type === "move-storage:cleared") return;
    answer(data, OLD, el.contentWindow);
  });
  vi.spyOn(el.contentWindow!, "postMessage").mockImplementation(((data: unknown, target: string) => {
    if (target === OLD) www.tell({ origin: window.location.origin, source: www.parent, data });
  }) as any);
  el.dispatchEvent(new Event("load"));
}

const visit = (store: Store, opts?: { dropCleared?: boolean }) => {
  moveStorageFromWww(reload);
  if (frame()) frameLoads(store, opts);
};

describe("moveStorageFromWww — www 저장값을 새 주소로 옮기기", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    jsdom.reconfigure({ url: `${NEW}/` });
    localStorage.clear();
    document.body.innerHTML = "";
    reload.mockReset();
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("첫 화면(main.tsx)이 화면을 그리기 전에 부른다", () => {
    const main = readFileSync("src/main.tsx", "utf8");
    const call = main.search(/^moveStorageFromWww\(\);/m);
    expect(call).toBeGreaterThan(-1);
    expect(call).toBeLessThan(main.indexOf("createRoot("));
  });

  it("옮긴 값은 새로 고치기 전에 떠 있는 화면에도 알린다 — 옛 화면이 빈 목록으로 덮어쓰지 않게", () => {
    const heard: string[] = [];
    const listen = (e: StorageEvent) => heard.push(`${e.key}=${e.newValue}`);
    window.addEventListener("storage", listen);
    reload.mockImplementation(() => heard.push("새로 고침"));
    const favs = JSON.stringify({ "ah-1": fav("메모") });
    visit({ mibunyang_fav: favs });
    window.removeEventListener("storage", listen);
    expect(heard).toEqual([`mibunyang_fav=${favs}`, "새로 고침"]);
  });

  it("새 손님 — 옮길 것이 없으면 새로 고치지 않고, 다음부터는 묻지도 않는다", () => {
    visit({ mibunyang_fav: "{}", mibunyang_comp: "[]" });
    expect(reload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DONE)).toBe("1");
    expect(frame()).toBeNull();
    moveStorageFromWww(reload);
    expect(frame()).toBeNull();
  });

  it("옛 손님 — 전부 옮기고 한 번만 새로 고친다. www 에서는 로그인만 지운다", () => {
    const store: Store = {
      mibunyang_fav: JSON.stringify({ a1: fav("역 앞") }),
      mibunyang_fav_backup: '["a1"]',
      mibunyang_comp: '["a1"]',
      mibunyang_recent: '["a2"]',
      mibunyang_profile: "invest",
      mibunyang_customWeights: '{"price":3}',
      mibunyang_sort: "price",
      mibunyang_favRegions: '["대전"]',
      mibunyang_consults: '[{"id":1}]',
      mibunyang_consent_marketing: "true",
      mibunyang_custom_presets: '[{"name":"내 조건"}]',
      authToken: "T",
      refreshToken: "R",
      userRole: "user",
      other_key: "남의 값",
    };
    const all = { ...store };
    visit(store);
    const { other_key: _other, ...expected } = all;
    expect({ ...localStorage }).toEqual({ ...expected, [DONE]: "1" });
    expect(reload).toHaveBeenCalledTimes(1);
    const { authToken: _t, refreshToken: _r, userRole: _u, ...left } = all;
    expect(store).toEqual(left);

    visit(store);
    expect(frame()).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("둘 다 있음 — 즐겨찾기는 합치고(겹치면 새 주소 것), 나머지는 새 주소 것을 지킨다", () => {
    localStorage.setItem("mibunyang_fav", JSON.stringify({ a1: fav("새 메모"), a3: fav("") }));
    localStorage.setItem("mibunyang_profile", "live");
    visit({
      mibunyang_fav: JSON.stringify({ a1: fav("옛 메모"), a2: fav("옛것") }),
      mibunyang_profile: "invest",
    });
    expect(JSON.parse(localStorage.getItem("mibunyang_fav")!)).toEqual({
      a1: fav("새 메모"),
      a2: fav("옛것"),
      a3: fav(""),
    });
    expect(localStorage.getItem("mibunyang_profile")).toBe("live");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("즐겨찾기 옛 모양(배열)도 합친다", () => {
    localStorage.setItem("mibunyang_fav", JSON.stringify({ a1: fav("새 메모") }));
    visit({ mibunyang_fav: '["a1","a2"]' });
    const merged = JSON.parse(localStorage.getItem("mibunyang_fav")!);
    expect(Object.keys(merged).sort()).toEqual(["a1", "a2"]);
    expect(merged.a1).toEqual(fav("새 메모"));
    expect(merged.a2).toMatchObject({ memo: "", tags: [] });
  });

  it("더할 즐겨찾기가 없으면 새로 고치지 않는다", () => {
    localStorage.setItem("mibunyang_fav", JSON.stringify({ a1: fav("새 메모"), a2: fav("") }));
    visit({ mibunyang_fav: JSON.stringify({ a1: fav("옛 메모") }) });
    expect(reload).not.toHaveBeenCalled();
    expect(localStorage.getItem(DONE)).toBe("1");
  });

  it("화면이 뜨면서 저장한 값은 「원래 있던 값」으로 치지 않는다", () => {
    moveStorageFromWww(reload);
    localStorage.setItem("mibunyang_fav", "{}");
    localStorage.setItem("mibunyang_sort", "total");
    frameLoads({ mibunyang_fav: JSON.stringify({ a1: fav("") }), mibunyang_sort: "price" });
    expect(localStorage.getItem("mibunyang_sort")).toBe("price");
    expect(JSON.parse(localStorage.getItem("mibunyang_fav")!)).toEqual({ a1: fav("") });
  });

  it("지난번에 못 옮기고 남은 빈 목록([]·{})은 옮기기를 막지 않는다", () => {
    localStorage.setItem("mibunyang_comp", "[]");
    localStorage.setItem("mibunyang_customWeights", "{}");
    visit({ mibunyang_comp: '["a1"]', mibunyang_customWeights: '{"price":3}' });
    expect(localStorage.getItem("mibunyang_comp")).toBe('["a1"]');
    expect(localStorage.getItem("mibunyang_customWeights")).toBe('{"price":3}');
  });

  it("새 주소에 이미 로그인 — 로그인·마케팅 동의를 섞지 않고 www 의 로그인만 지운다", () => {
    localStorage.setItem("authToken", "NEW");
    const store: Store = {
      authToken: "OLD",
      refreshToken: "OLD-R",
      userRole: "admin",
      mibunyang_consent_marketing: "true",
    };
    visit(store);
    expect({ ...localStorage }).toEqual({ authToken: "NEW", [DONE]: "1" });
    expect(store).toEqual({ mibunyang_consent_marketing: "true" });
    expect(reload).not.toHaveBeenCalled();
  });

  it("로그인은 한 묶음 — 새 주소에 남은 역할 글자는 www 것으로 바뀐다", () => {
    localStorage.setItem("userRole", "admin");
    visit({ authToken: "OLD" });
    expect(localStorage.getItem("authToken")).toBe("OLD");
    expect(localStorage.getItem("userRole")).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("로그인을 저장하다 실패하면 묶음째 되돌리고 www 의 로그인은 남긴다", () => {
    const store: Store = { authToken: "T", refreshToken: "R" };
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === "refreshToken") throw new DOMException("가득 참", "QuotaExceededError");
      real.call(this, k, v);
    });
    visit(store);
    expect(localStorage.getItem("authToken")).toBeNull();
    expect(store).toEqual({ authToken: "T", refreshToken: "R" });
    expect(reload).not.toHaveBeenCalled();
  });

  it("www 가 「지웠다」고 답하기 전에는 기다리고, 1초가 지나면 새로 고친다", () => {
    visit({ authToken: "T" }, { dropCleared: true });
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("시간 초과 — 5초 안에 답이 없으면 표시 없이 그만두고 다음에 다시 묻는다", () => {
    moveStorageFromWww(reload);
    vi.advanceTimersByTime(4999);
    expect(frame()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(frame()).toBeNull();
    expect(localStorage.getItem(DONE)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    visit({ mibunyang_profile: "invest" });
    expect(localStorage.getItem("mibunyang_profile")).toBe("invest");
  });

  it("가짜 답 — 보낸 주소나 창이 다르면 받지 않는다", () => {
    moveStorageFromWww(reload);
    const data = { type: "move-storage:values", values: { authToken: "EVIL", mibunyang_profile: "invest" } };
    answer(data, "https://evil.example");
    answer(data, OLD, window);
    expect(localStorage.length).toBe(0);
    expect(frame()).not.toBeNull();
    answer(data); // 양성 대조 — 주소와 창이 맞으면 받는다
    expect(localStorage.getItem("mibunyang_profile")).toBeNull(); // 로그인이 있어 www 의 「지웠다」를 기다리는 중
    expect(localStorage.getItem("authToken")).toBe("EVIL");
  });

  it("카카오에서 돌아온 화면에서는 하지 않고, 다음 화면에서 한다", () => {
    jsdom.reconfigure({ url: `${NEW}/oauth/kakao/callback?code=x&state=y` });
    moveStorageFromWww(reload);
    expect(frame()).toBeNull();
    jsdom.reconfigure({ url: `${NEW}/apt/a1` });
    moveStorageFromWww(reload);
    expect(frame()?.getAttribute("src")).toBe(`${OLD}/move-storage.html`);
  });

  it.each([`${OLD}/`, "http://localhost:5173/", "https://mibunyang-peach.vercel.app/"])(
    "새 대표 주소가 아니면(%s) 아무것도 하지 않는다",
    (url) => {
      jsdom.reconfigure({ url });
      moveStorageFromWww(reload);
      expect(frame()).toBeNull();
    }
  );

  it("저장소를 못 쓰는 기기 — 오류 없이 넘어간다", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new DOMException("막힘", "SecurityError");
      },
    });
    expect(() => moveStorageFromWww(reload)).not.toThrow();
    expect(frame()).toBeNull();
  });

  it.each([
    [
      "저장이 오류를 낼 때",
      () => {
        throw new DOMException("가득 참", "QuotaExceededError");
      },
    ],
    ["저장이 조용히 안 될 때", () => undefined],
  ])("옮겼다는 표시를 못 남기면(%s) 새로 고치지 않는다", (_name, onDone) => {
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === DONE) return onDone();
      real.call(this, k, v);
    });
    expect(() => visit({ mibunyang_profile: "invest", authToken: "T" })).not.toThrow();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("public/move-storage.js — www 쪽 파일", () => {
  const ask = { type: "move-storage:ask" };
  const received = { type: "move-storage:received" };

  it("새 대표 주소의 부모 창이 아니면 값을 주지도 지우지도 않는다", () => {
    const store: Store = { authToken: "T", mibunyang_fav: "{}" };
    const post = vi.fn();
    const www = openWww(store, post);
    for (const origin of ["https://evil.example", OLD, `${NEW}.evil.example`, "null"]) {
      www.tell({ origin, source: www.parent, data: ask });
      www.tell({ origin, source: www.parent, data: received });
    }
    www.tell({ origin: NEW, source: { postMessage: post }, data: ask }); // 부모가 아닌 창
    expect(post).not.toHaveBeenCalled();
    expect(store).toEqual({ authToken: "T", mibunyang_fav: "{}" });

    www.tell({ origin: NEW, source: www.parent, data: ask }); // 양성 대조
    expect(post).toHaveBeenCalledWith({ type: "move-storage:values", values: store }, NEW);
  });
});
