// @ts-check
/**
 * 분양 알림 문자를 집 컴퓨터에서 돌리는 세 파일(2u 세션585) — 등록 .ps1 → .vbs → .bat → 발송기.
 * 돌려 보면 문자가 나갈 수 있는 자리라 글자로만 지킨다.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const raw = (/** @type {string} */ name) => readFileSync(new URL(name, import.meta.url));
const ps1 = raw("register-notify-task.ps1").toString("utf8");
const vbs = raw("notify-subscribers.vbs").toString("utf8");
const bat = raw("notify-subscribers.bat").toString("utf8");
/** 주석을 뺀 줄 @param {string} src @param {RegExp} comment */
const code = (src, comment) => src.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !comment.test(l));

describe("등록 스크립트", () => {
  const lines = code(ps1, /^\uFEFF?#/);

  it("매주 월요일 14:00 하나뿐이다", () => {
    expect(lines.filter((l) => l.includes("New-ScheduledTaskTrigger")))
      .toEqual(["$Trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At 2:00PM"]);
  });

  it("창 없이 .vbs 를 부르고, 앞 회차가 돌면 새로 시작하지 않는다", () => {
    expect(lines).toContain('$ScriptPath = Join-Path $PSScriptRoot "notify-subscribers.vbs"');
    expect(ps1).toContain('-Execute "wscript.exe" -Argument "//B //Nologo `"$ScriptPath`""');
    expect(ps1).toContain("-MultipleInstances IgnoreNew");
    expect(ps1).not.toContain("RestartCount"); // 실패했다고 저절로 다시 보내지 않는다
  });

  it("작업 이름이 감시가 가리키는 이름과 같다", () => {
    const name = /\$TaskName = "([^"]+)"/.exec(ps1)?.[1];
    expect(name).toBe("MibunyangNotifySubscribers");
    expect(raw("monitor-collectors.mjs").toString("utf8")).toContain(`schtasks /query /tn ${name}`);
  });

  it("PowerShell 5.1 이 한글을 읽게 BOM 이 있다", () => {
    expect([...raw("register-notify-task.ps1").subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });
});

describe("부르는 길", () => {
  it(".vbs 는 .bat 를 창 없이(0) 끝까지 기다리며(True) 부른다", () => {
    expect(vbs).toContain('"\\notify-subscribers.bat""", 0, True)');
  });

  it(".bat 은 발송기를 --live 로 한 번만 부른다 — 스위치가 없으면 발송기가 모의 기록으로 내린다", () => {
    expect(code(bat, /^::/).filter((l) => l.includes("node ")))
      .toEqual(["node scripts\\notify-subscribers.mjs --live >> notify-subscribers.log 2>&1"]);
  });

  it(".bat 의 줄 끝은 모두 CRLF 다 — LF 면 cmd 가 한글 주석을 명령으로 잘못 읽는다", () => {
    expect(bat.match(/\n/g)?.length).toBeGreaterThan(5);
    expect(bat.match(/(?<!\r)\n/g)).toBeNull();
  });

  it("세 파일 어디에도 발송 스위치의 이름이 없고, .bat 은 환경 변수를 정하지 않는다", () => {
    for (const src of [ps1, vbs, bat]) expect(src).not.toContain("NOTIFY_LIVE_ON");
    expect(bat).not.toMatch(/^\s*set(x|local)?\b/im);
  });
});
