// @ts-check
/**
 * 분양 알림 문자를 보내는 곳은 맥미니 하나다(그집얼마 세션585). 요일·시각·`--live` 는 레포 밖(desktop_setting 의 scripts/mac-mibunyang)에
 * 있어 그쪽 시험(test.sh 의 notify)이 지킨다. 여기서는 레포 안에 두 번째로 보내는 길이 생기지 않는 것과, 안내 글이 그 예약을
 * 가리키는 것을 지킨다. 깃허브 쪽은 notify-subscribers.workflow.test.mjs.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { describe, it, expect } from "vitest";
import { EXTERNAL_API_COLLECTORS } from "./monitor-collectors.mjs";
import { holdRunLock } from "./notify-subscribers.mjs";

const read = (/** @type {string} */ name) => readFileSync(new URL(name, import.meta.url), "utf8");
/** 발송기를 부를 수 있는 파일 전부 — 자기 자신과 시험은 뺀다 */
const launchers = readdirSync(new URL(".", import.meta.url), { recursive: true })
  .map((f) => String(f).replace(/\\/g, "/"))
  .filter((f) => /\.(mjs|cjs|js|sh|bat|cmd|vbs|ps1|plist)$/.test(f) && !/\.test\.|(^|\/)node_modules\//.test(f) && f !== "notify-subscribers.mjs");

describe("보내는 곳은 맥미니 하나", () => {
  it("레포의 다른 실행 파일은 발송기를 돌리지 않는다 — 본체 예약용 파일도 없다", () => {
    expect(launchers).toContain("register-lh-sale-task.ps1"); // 대조 — 폴더를 제대로 훑었다
    expect(launchers).toContain("kosis-local-runner.mjs");
    // 주석에서 이름만 부르는 줄은 괜찮다
    const code = (/** @type {string} */ src) => src.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*|#|::|')/.test(l)).join("\n");
    expect(launchers.filter((f) => /notify-subscribers\.(mjs|bat|vbs)/.test(code(read(f))))).toEqual([]);
    expect(launchers.filter((f) => /notify-(subscribers|task)/.test(f))).toEqual([]);
    expect(JSON.stringify(JSON.parse(read("../package.json")).scripts)).not.toContain("notify-subscribers");
  });

  it("발송기가 스스로 스위치를 켜지 않는다 — 읽기만 한다", () => {
    const src = read("notify-subscribers.mjs");
    expect(src).toContain('env.NOTIFY_LIVE_ON === "true"');
    expect(src).not.toMatch(/env\.NOTIFY_LIVE_ON\s*(\|\||\?\?)?=(?!=)|env\[["']NOTIFY_LIVE_ON["']\]/);
  });

  it("발송 잠금은 진짜로 하나만 쥔다 — 놓으면 다시 쥘 수 있다", async () => {
    // 비어 있는 번호를 하나 빌린다 — 진짜 번호를 쓰면 같은 컴퓨터의 다른 시험과 부딪힌다
    const port = await new Promise((resolve) => {
      const s = createServer().listen(0, "127.0.0.1", () => {
        const { port: p } = /** @type {import("node:net").AddressInfo} */ (s.address());
        s.close(() => resolve(p));
      });
    });
    const first = await holdRunLock(port);
    if ("code" in first) throw new Error(first.code);
    expect(await holdRunLock(port)).toEqual({ code: "EADDRINUSE" });
    await first.release();
    const again = await holdRunLock(port);
    expect(again).toHaveProperty("release");
    if ("release" in again) await again.release();
  });

  it("예상 못 한 오류로 죽으면 알림이 불린다 — 맨 아래 배선", () => {
    // 발송기를 진짜로 띄울 수는 없어 글자로 본다
    expect(read("notify-subscribers.mjs")).toMatch(/main\(\)\.catch\(async \(err\) => \{\s*await reportCrash\(err\);\s*process\.exit\(1\);/);
  });

  it("안내 글이 같은 예약(매주 월 14:00 · --live)을 가리킨다", () => {
    const guide = read("CLAUDE.md").split(/\r?\n/).filter((l) => l.startsWith("- `notify-subscribers.mjs`"));
    expect(guide).toHaveLength(1);
    expect(guide[0]).toContain("맥미니 예약 `com.dduno.mibunyang-notify` 매주 월 14:00");
    expect(guide[0]).toContain("`run.sh notify` → 이 파일 `--live`");
    expect(EXTERNAL_API_COLLECTORS.find((c) => c.collector === "notify-subscribers")?.owner).toBe("분양 알림 발송기 (로컬 매주 월 14:00)");
  });
});
