// @ts-check
/**
 * 분양 알림 워크플로가 지켜야 할 것(2u 세션578) — 스위치 · 시험 칸 · 겹침 막기 · 입력 넘기는 길.
 * 발송기 코드의 시험으로는 안 보이는 자리라 파일을 읽어 본다.
 */
import { readFileSync } from "node:fs";
import * as yaml from "js-yaml";
import { describe, it, expect } from "vitest";

const wf = /** @type {any} */ (yaml.load(
  readFileSync(new URL("../.github/workflows/notify-subscribers.yml", import.meta.url), "utf8"),
));
const steps = /** @type {any[]} */ (wf.jobs.notify.steps);
const send = steps.find((s) => String(s.run).includes("notify-subscribers.mjs"));

describe("notify-subscribers.yml", () => {
  it("스위치는 저장소 변수에서만 온다", () => {
    expect(send.env.NOTIFY_LIVE_ON).toBe("${{ vars.NOTIFY_LIVE_ON }}");
  });

  it("회차는 겹치지 않는다 — 묶음 이름이 고정이고, 도는 회차를 끊지 않고 기다린다", () => {
    expect(wf.concurrency).toEqual({ group: "notify", "cancel-in-progress": false });
  });

  it("손 입력은 셸 글자에 끼우지 않고 env 로 넘긴다", () => {
    for (const s of steps) expect(String(s.run ?? "")).not.toContain("${{");
    expect(send.env).toMatchObject({
      EVENT_NAME: "${{ github.event_name }}",
      INPUT_TEST: "${{ github.event.inputs.test }}",
      INPUT_LIVE: "${{ github.event.inputs.live }}",
    });
  });

  it("test 칸은 시험 1통(--test)이고 live 보다 먼저다 · --live 는 정기 실행이거나 live 칸일 때만", () => {
    const code = send.run.split("\n").map((/** @type {string} */ l) => l.trim())
      .filter((/** @type {string} */ l) => l && !l.startsWith("#"));
    expect(code).toEqual([
      'FLAGS=""',
      'if [ "$INPUT_TEST" = "true" ]; then',
      'FLAGS="--test"',
      'elif [ "$EVENT_NAME" = "schedule" ] || [ "$INPUT_LIVE" = "true" ]; then',
      'FLAGS="--live"',
      "fi",
      "node scripts/notify-subscribers.mjs $FLAGS",
    ]);
  });

  it("손 실행의 두 칸은 비워 두면 보내지 않는 쪽이다", () => {
    const { live, test } = wf.on.workflow_dispatch.inputs;
    expect([live.default, test.default]).toEqual(["false", "false"]);
  });
});
