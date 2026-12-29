// @ts-check
/**
 * 깃허브에서는 분양 알림 문자가 나가지 않는다(2u 세션585) — 보내는 곳은 집 컴퓨터 하나(notify-subscribers.local-task.test.mjs).
 * 두 곳에서 같이 돌면 같은 문자가 두 번 나간다. 발송기 코드의 시험으로는 안 보이는 자리라 워크플로 파일을 읽어 본다.
 */
import { readdirSync, readFileSync } from "node:fs";
import * as yaml from "js-yaml";
import { describe, it, expect } from "vitest";

const DIR = new URL("../.github/workflows/", import.meta.url);
/** 주석은 읽을 때 빠진다 — 실제로 도는 칸만 본다. */
const all = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).map((file) => ({
  file, wf: /** @type {any} */ (yaml.load(readFileSync(new URL(file, DIR), "utf8"))),
}));
const wf = all.find((w) => w.file === "notify-subscribers.yml")?.wf;

describe("notify-subscribers.yml — 문자를 보내지 않는 점검만", () => {
  it("예약이 없고 손으로만 돌리며, 발송을 고르는 칸이 없다", () => {
    expect(wf.on).toEqual({ workflow_dispatch: null });
  });

  it("발송기는 --dry-run 하나로만 부른다", () => {
    const runs = wf.jobs.notify.steps.map((/** @type {any} */ s) => String(s.run ?? "").trim())
      .filter((/** @type {string} */ r) => r.includes("notify-subscribers"));
    expect(runs).toEqual(["node scripts/notify-subscribers.mjs --dry-run"]);
  });

  it("넘기는 이름은 DB 와 텔레그램뿐이다 — 솔라피 열쇠도 스위치도 없다", () => {
    const names = [wf.env, wf.jobs.notify.env, ...wf.jobs.notify.steps.map((/** @type {any} */ s) => s.env)]
      .flatMap((env) => Object.keys(env ?? {}));
    expect([...new Set(names)].sort()).toEqual(["SUPABASE_SERVICE_KEY", "SUPABASE_URL", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"]);
  });

  it("회차는 겹치지 않는다 — 묶음 이름이 고정이고, 도는 회차를 끊지 않고 기다린다", () => {
    expect(wf.concurrency).toEqual({ group: "notify", "cancel-in-progress": false });
  });
});

describe("다른 워크플로도 문자를 보내지 않는다", () => {
  it("발송기를 부르는 워크플로는 하나뿐이고, 솔라피 열쇠·스위치를 넘기는 곳은 없다", () => {
    expect(all.length).toBeGreaterThan(20); // 폴더를 못 읽어 조용히 통과하지 않게
    const has = (/** @type {RegExp} */ re) => all.filter((w) => re.test(JSON.stringify(w.wf))).map((w) => w.file);
    expect(has(/notify-subscribers\.mjs/)).toEqual(["notify-subscribers.yml"]);
    expect(has(/SOLAPI_|NOTIFY_LIVE_ON|NOTIFY_TEST_PHONE/)).toEqual([]);
  });

  it("감시의 「미발화」 목록에 없다 — 예약이 없는 워크플로를 남기면 거짓 경보가 난다", () => {
    const watched = all.find((w) => w.file === "monitor-collectors.yml")?.wf.on.workflow_run.workflows;
    expect(watched).toContain("Daily Data Refresh"); // 대조
    expect(watched).not.toContain(wf.name);
  });
});
