// @ts-check
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";
import { PIPELINE_TOTAL_STEPS } from "./record-pipeline-run.mjs";
import { DAY_TABLE } from "./kosis-local-runner.mjs";
import { NAVER_LAND_ENABLED } from "./collectors/_naver-land.mjs";

// run-naver-local.bat 정적 가드(세션570). Windows 예약 작업이 이 파일을 그대로 실행하므로
// ① CRLF 가 깨지면 스케줄러 발화가 실패하고(세션400·470 재발) ② 완주 기록 호출이 빠지면
// 감시 ⑤(naver-pipeline stale 4)·⑬(failure)이 다시 눈을 감는다. 문자열로 모양을 고정한다.
// ⚠️ 실제 cmd.exe 동작(지연 확장·인자 전달)은 이 시험으로 못 본다 — 세션570 에서 가짜 단계로
//    6경우를 cmd.exe 에 직접 돌려 확인했다(보고서). 이 가드는 그 모양이 무너지지 않게만 지킨다.

const BAT_PATH = fileURLToPath(new URL("./run-naver-local.bat", import.meta.url));
const raw = readFileSync(BAT_PATH);
const text = raw.toString("latin1");
const lines = text.split("\r\n");
const RECORD = "call node scripts\\record-pipeline-run.mjs";

describe("run-naver-local.bat — 줄바꿈·글자", () => {
  it("모든 줄바꿈이 CRLF(바이트로 판정 — LF 수 = CR+LF 수)", () => {
    let lf = 0;
    let crlf = 0;
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === 0x0a) {
        lf++;
        if (i > 0 && raw[i - 1] === 0x0d) crlf++;
      }
    }
    expect(lf).toBeGreaterThan(50);
    expect(crlf).toBe(lf);
  });

  it("ASCII 만(한글 주석은 chcp 65001 과 겹쳐 cmd 가 줄을 잘못 읽는다)", () => {
    expect([...raw].every((b) => b < 0x80)).toBe(true);
  });
});

// 세션612·615 주기 다이어트: 두 워크플로의 요일을 글자로 고정한다(감시·문서가 이 요일을 전제).
// incremental = 화·금 05:30 KST(월·목 러너가 만든 새 단지 다음 날 — 금요일이 빠지면 목요일 단지의 학교 칸이
//   다음 화요일까지 빈다. 교통·편의시설은 그집얼마 세션570 부터 집 PC 러너 화·금 — 아래 묶음이 두 곳을 맞댄다) · nearby = 수 05:30 KST(입력을 화요일 어린이집 러너가 채운 다음 날).
describe("수집 워크플로 cron 요일 (세션615)", () => {
  const cronOf = (/** @type {string} */ name) => {
    const yml = readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), "utf8");
    return [...yml.matchAll(/^\s*-\s*cron:\s*'([^']+)'/gm)].map((m) => m[1]);
  };

  it("collect-naver-listings-incremental.yml = '30 20 * * 1,4' 하나(KST 화·금 05:30)", () => {
    expect(cronOf("collect-naver-listings-incremental.yml")).toEqual(["30 20 * * 1,4"]);
  });

  it("collect-nearby-childcare.yml = '30 20 * * 2' 하나(KST 수 05:30)", () => {
    expect(cronOf("collect-nearby-childcare.yml")).toEqual(["30 20 * * 2"]);
  });
});

// 그집얼마 세션570 2단계: 교통·편의시설은 집 PC 러너, 학교는 GitHub. 한쪽만 바뀌면 「아무 데서도 안 돎」이나 「두 배로 돎」이 조용히 생긴다.
describe("교통·편의시설 = 집 PC 러너 · 학교 = GitHub (그집얼마 세션570)", () => {
  const YML = "../.github/workflows/collect-naver-listings-incremental.yml";

  /** yml 의 job 목록 — yaml 을 풀어서 본다. @param {string} text @returns {any[]} */
  const jobsOf = (text) => Object.values(/** @type {any} */ (yaml.load(text, { schema: yaml.FAILSAFE_SCHEMA }))?.jobs ?? {});
  /** 셸 주석 줄(#)을 뺀 `run:` 글자(없으면 빈 글자). @param {any} step @returns {string} */
  const runOf = (step) => (typeof step?.run === "string" ? step.run : "").split("\n").filter((/** @type {string} */ l) => !/^\s*#/.test(l)).join("\n").trim();
  /**
   * yml 의 모든 단계 `run:` 글자 — yaml 을 풀어서 보므로 yml 주석은 안 걸리고, 셸 주석 줄(#)도 뺀다.
   * @param {string} text
   * @returns {string[]}
   */
  const runTexts = (text) => jobsOf(text).flatMap((j) => (Array.isArray(j?.steps) ? j.steps : [])).map(runOf).filter((r) => r !== "");
  const ymlText = readFileSync(fileURLToPath(new URL(YML, import.meta.url)), "utf8");
  const runs = runTexts(ymlText);
  /** 이 수집기를 어디서 도나 — github = 이 yml 의 run 에 있음 · homePc = 러너 표의 요일(0=일..6=토). */
  const whereRuns = (/** @type {string} */ script) => ({
    github: runs.some((r) => r.includes(script)),
    homePc: DAY_TABLE.filter((e) => e.script === script).map((e) => e.dow),
  });

  it("교통·편의시설은 이 yml 에 없고 러너 표 화(2)·금(5)에 있다", () => {
    for (const script of ["transport-tago.mjs", "infra-kakao.mjs"]) {
      expect(whereRuns(script), `${script} — github 이 true 면 두 배로 돌고, homePc 에 요일이 빠지면 그날 아무 데서도 안 돈다`).toEqual({
        github: false,
        homePc: [2, 5],
      });
    }
  });

  it("학교는 이 yml 에 있고 러너 표엔 없다", () => {
    expect(whereRuns("schools-neis.mjs"), "학교는 집 PC 에 SCHOOLINFO_KEY 가 없어 GitHub 에서만 돈다").toEqual({ github: true, homePc: [] });
  });

  // 검사 rv-mb2 🟡3: 글자만 찾으면 `if: false`·`echo schools-neis.mjs`·`--dry-run` 으로 꺼도, `npm run`·`gh workflow run`·러너로 돌려 불러도 초록이었다.
  //   그래서 단계 목록과 명령 글자를 통째로 고정한다 — 단계를 더하거나 명령을 바꾸는 PR 은 이 시험을 같이 고치며 「두 곳에서 도나」를 다시 본다.
  it("이 yml 의 단계는 다섯 개뿐이고, 수집 단계는 학교 하나 · 명령 글자까지 그대로", () => {
    const jobs = jobsOf(ymlText);
    expect(jobs).toHaveLength(1);
    const steps = /** @type {any[]} */ (jobs[0].steps);
    expect(steps.map((s) => (s.uses ? String(s.uses).split("@")[0] : s.name))).toEqual([
      "actions/checkout",
      "actions/setup-node",
      "Install dependencies",
      "Validate secrets",
      "Collect schools (incremental)",
    ]);
    expect(runOf(steps[2])).toBe("npm ci");
    expect(runOf(steps[4]), "학교가 이 명령 그대로 돈다(--dry-run·echo 면 안 돈다)").toBe("node scripts/collectors/schools-neis.mjs --limit 1200");
    expect(runOf(steps[3]), "열쇠 확인 단계는 다른 프로그램을 부르지 않는다").not.toMatch(/\b(node|npm|npx|gh|curl|bash|sh)\b/);
  });

  it("job 과 단계에 if 가 없다 — 조건으로 조용히 꺼지지 않게", () => {
    for (const j of jobsOf(ymlText)) {
      expect(j.if, "job").toBeUndefined();
      for (const s of j.steps) expect(s.if, s.name ?? s.uses).toBeUndefined();
    }
  });

  it("run 추출기 — yml 주석·셸 주석의 이름은 안 세고 실제 명령만 센다", () => {
    const sample = (/** @type {string} */ body) => `# transport-tago.mjs\njobs:\n  a:\n    steps:\n      - run: |\n${body}\n`;
    expect(runTexts(sample("          # node x/transport-tago.mjs\n          echo hi")).join()).not.toContain("transport-tago");
    expect(runTexts(sample("          node x/transport-tago.mjs")).join()).toContain("transport-tago");
  });
});

// 그집얼마 세션585: 청약홈 새 단지 등록·좌표 받기·주소 채우기는 맥미니 러너 표(매일)에만 있다. 등록은 collect-applyhome.yml, 좌표·주소는 collect-naver-listings.yml 과
//   backfill-new-apartments.yml 두 곳에서 돌았으므로, 파일 이름을 못 박지 않고 **예약(schedule)이 있는 워크플로 전부**를 훑는다.
describe("새 단지 등록·좌표 받기·주소 채우기 = 맥미니 러너 매일 · GitHub 예약엔 없음 (그집얼마 세션585)", () => {
  const DIR = fileURLToPath(new URL("../.github/workflows/", import.meta.url));
  /** 주석 줄(#)을 뺀 글자 — run·matrix cmd·`gh workflow run <파일>` 어느 꼴로 불러도 이름이 남는다. @param {string} text */
  const code = (text) => text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join("\n");
  const all = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).map((name) => {
    const text = readFileSync(`${DIR}/${name}`, "utf8");
    const on = /** @type {any} */ (yaml.load(text, { schema: yaml.FAILSAFE_SCHEMA }))?.on;
    const triggers = on != null && typeof on === "object" ? Object.keys(on) : [on].flat();
    return { name, body: code(text), triggers, scheduled: triggers.includes("schedule") };
  });
  /** 이 이름이 나오는 워크플로 파일들. @param {string} word @param {boolean} scheduled */
  const usedIn = (word, scheduled) => all.filter((w) => w.scheduled === scheduled && w.body.includes(word)).map((w) => w.name);

  it("★ 셋 다 러너 표에 매일 한 줄씩 있고, 예약 워크플로 어디에도 없다", () => {
    for (const word of ["collect-applyhome-seed", "geocode-missing", "reverse-geocode"]) {
      expect(DAY_TABLE.filter((e) => e.script === `${word}.mjs`).map((e) => e.daily), `${word} 가 표에 없으면 아무 데서도 안 돈다`).toEqual([true]);
      expect(usedIn(word, true), `${word} 를 부르는 예약 워크플로 — 있으면 두 곳에서 돈다`).toEqual([]);
    }
  });

  it("훑는 눈이 멀지 않았다 — 예약 yml 이 20개 넘고, 남긴 것(경쟁률·전용률·학교 도보거리·손 실행 yml 둘)은 제자리에서 보인다", () => {
    expect(all.filter((w) => w.scheduled).length).toBeGreaterThan(20);
    expect(usedIn("collectors/collect-applyhome.mjs", true)).toEqual(["collect-applyhome.yml"]);
    expect(usedIn("collectors/calc-exclusive-ratio.mjs", true)).toContain("collect-naver-listings.yml");
    expect(usedIn('cmd: "calc-school-walk"', true)).toEqual(["backfill-new-apartments.yml"]);
    expect(usedIn("geocode-missing", false)).toEqual(["geocode-missing.yml"]);
    expect(usedIn("reverse-geocode", false)).toEqual(["reverse-geocode.yml"]);
  });

  // 예약만 보면 다른 워크플로 뒤에 저절로 붙는 길(workflow_run)이나 손 실행 yml 에 끼워 넣은 등록 단계를 놓친다(검사 rv1).
  it("★ 셋을 부르는 워크플로는 손 실행 둘뿐이고, 그 둘의 방아쇠도 손 실행만이다", () => {
    const callers = all.flatMap((w) => {
      const calls = ["collect-applyhome-seed", "geocode-missing", "reverse-geocode"].filter((word) => w.body.includes(word));
      return calls.length > 0 ? [[w.name, calls, w.triggers]] : [];
    });
    expect(callers).toEqual([
      ["geocode-missing.yml", ["geocode-missing"], ["workflow_dispatch"]],
      ["reverse-geocode.yml", ["reverse-geocode"], ["workflow_dispatch"]],
    ]);
  });

  it("사라진 단계·잡을 가리키는 조건이 남아 있지 않다", () => {
    for (const w of all) expect(w.body, w.name).not.toMatch(/steps\.(geocode|seed|reverse)\.|phase1-coords/);
  });
});

describe("run-naver-local.bat — 완주 기록 호출(naver-pipeline)", () => {
  const idx = (/** @type {(l: string) => boolean} */ pred) => lines.findIndex(pred);

  it("start 는 정확히 1회, 로그 start 줄 바로 다음 구간(1단계 전)에 있다", () => {
    const starts = lines.filter((l) => l.trim() === `${RECORD} start >> "%LOG%" 2>&1`);
    expect(starts).toHaveLength(1);
    const logStart = idx((l) => l.includes("naver collect start"));
    const recStart = idx((l) => l.trim().startsWith(`${RECORD} start`));
    const step1 = idx((l) => l.includes("=== 1/5"));
    expect(logStart).toBeGreaterThanOrEqual(0);
    expect(recStart).toBeGreaterThan(logStart);
    expect(recStart).toBeLessThan(step1);
  });

  it("done 은 정확히 1회, naver collect done 줄 앞이고 기록명·경고 인자를 넘긴다", () => {
    const dones = lines.filter((l) => l.trim().startsWith(`${RECORD} done`));
    expect(dones).toHaveLength(1);
    expect(dones[0]).toContain("--collector=naver-pipeline");
    expect(dones[0]).toContain("--ok=!OK_STEPS!");
    expect(dones[0]).toContain("--skip=!WARN!");
    expect(dones[0]).toContain('"--warn=!WARN_NAMES!"');
    const done = idx((l) => l.trim().startsWith(`${RECORD} done`));
    const logDone = idx((l) => l.includes("naver collect done"));
    expect(done).toBeGreaterThanOrEqual(0);
    expect(done).toBeLessThan(logDone);
    // done 직전에 OK_STEPS 계산
    expect(lines.slice(0, done).some((l) => l.trim() === "set /a OK_STEPS=5-WARN")).toBe(true);
  });

  // 세션612 결정 ⑧: 점수 굽기는 매일 03:00 daily-deploy 만 한다. 러너가 월·목 08:00 에 다시 구우면
  // 낮 동안 화면 정적 파일과 DB 점수가 갈라진다(점수 섞임 창). 단계 수는 기록기 상수와 묶는다.
  it("점수 굽기 단계가 없고, 단계 표시 수 = 기록기 PIPELINE_TOTAL_STEPS(5)", () => {
    expect(text.includes("compute-scores")).toBe(false);
    const markers = lines.filter((l) => /^echo === \d\/\d /.test(l.trim()));
    expect(markers.map((l) => l.trim().match(/=== (\d)\/(\d)/)?.slice(1).join("/"))).toEqual([
      "1/5",
      "2/5",
      "3/5",
      "4/5",
      "5/5",
    ]);
    expect(PIPELINE_TOTAL_STEPS).toBe(markers.length);
  });

  it("failed 호출 수 = exit /b 1 수, 그리고 각 failed 는 바로 다음 줄이 exit /b 1", () => {
    const exits = lines.map((l, i) => [l.trim(), i]).filter(([l]) => l === "exit /b 1");
    const faileds = lines.map((l, i) => [l.trim(), i]).filter(([l]) => String(l).startsWith(`${RECORD} failed`));
    expect(exits.length).toBe(2);
    expect(faileds.length).toBe(exits.length);
    for (const [, i] of faileds) expect(lines[Number(i) + 1].trim()).toBe("exit /b 1");
    expect(faileds.map(([l]) => String(l).match(/--step=(\d)/)?.[1])).toEqual(["2", "5"]);
  });

  // 그집얼마 세션573: 네이버 옛 매물 창구가 닫혀(404) 1단계가 늘 실패해도 살아 있는 분양 정보(3단계)는 받아야 한다.
  // 2단계는 건너뛴다 — 옛 매물로 돌면 naver_fetched_at 에 오늘 날짜가 찍힌다.
  it("1단계가 실패하면 멈추지 않고 2단계만 건너뛴다", () => {
    const at = (/** @type {(l: string) => boolean} */ pred, from = 0) => lines.findIndex((l, i) => i >= from && pred(l.trim()));
    const py = at((l) => l.startsWith("%PY_CMD% "));
    expect(lines[py - 1].trim(), "표시는 수집 명령 앞에서 지운다(명령과 판정 사이에 set 이 끼지 않게)").toBe("set STEP1_FAILED=0");
    const judge = at((l) => !l.startsWith("REM "), py + 1);
    expect(lines[judge].trim()).toBe("if errorlevel 1 (");
    const close = at((l) => l === ")", judge);
    const block = lines.slice(judge + 1, close).map((l) => l.trim());
    expect(block).toContain("set STEP1_FAILED=1");
    expect(block).not.toContain("exit /b 1");
    const step2 = at((l) => l.startsWith("echo === 2/5"));
    expect(lines.slice(close, step2).some((l) => l.trim() === "verify >nul"), "2단계가 1단계 실패를 물려받지 않게").toBe(true);
    const skip = at((l) => l === 'if "!STEP1_FAILED!"=="1" (', step2);
    const other = at((l) => l === ") else (", skip);
    const sync = at((l) => l.startsWith("call node scripts/collectors/sync-naver-complex.mjs"));
    expect(skip).toBeGreaterThan(step2);
    expect(other).toBeGreaterThan(skip);
    expect(sync).toBe(other + 1);
  });

  // 2026-12-26: 닫힌 네이버 매물 창구는 스위치(collectors/_naver-land.mjs)로 1·2단계를 건너뛴다 — 경고로 세지 않는다.
  it("스위치가 꺼짐이면 1·2단계 명령에 닿기 전에 3단계로 뛰고, 그 길엔 경고·실패 기록이 없다", () => {
    const at = (/** @type {string} */ s) => {
      expect(lines.filter((l) => l.trim() === s), s).toHaveLength(1);
      return lines.findIndex((l) => l.trim() === s);
    };
    const read = at('call node scripts\\collectors\\_naver-land.mjs >> "%LOG%" 2>&1 && set NAVER_LAND=1');
    expect(lines[read - 1].trim(), "못 읽으면 꺼짐").toBe("set NAVER_LAND=0");
    expect(lines[read + 1].trim()).toBe('if "%NAVER_LAND%"=="0" (');
    const close = lines.findIndex((l, i) => i > read && l.trim() === ")");
    const block = lines.slice(read + 2, close).map((l) => l.trim());
    expect(block.at(-1)).toBe("goto after_naver_land");
    expect(block.slice(0, -1).every((l) => l.startsWith("echo ")), block.join(" / ")).toBe(true);
    expect(block.join("\n")).not.toMatch(/WARN|ERROR/);
    const step1 = lines.findIndex((l) => l.startsWith("echo === 1/5"));
    const sync = lines.findIndex((l) => l.trim().startsWith("call node scripts/collectors/sync-naver-complex.mjs"));
    const label = at(":after_naver_land");
    expect(close).toBeLessThan(step1);
    expect(sync).toBeLessThan(label);
    expect(lines[label + 1], "3단계(분양 정보)는 꺼져도 돈다").toMatch(/^echo === 3\/5 /);
  });

  it("꺼짐이면 완주 기록의 ok 에서 건너뛴 두 단계를 뺀다(done 바로 앞)", () => {
    const ok = lines.findIndex((l) => l.trim() === "set /a OK_STEPS=5-WARN");
    expect(lines[ok + 1].trim()).toBe('if "%NAVER_LAND%"=="0" set /a OK_STEPS-=2');
    expect(lines[ok + 2].trim().startsWith(`${RECORD} done`)).toBe(true);
  });

  it("스위치 파일의 끝 코드 — bat 이 읽는 값: 켜짐 0 · 꺼짐 3", () => {
    const res = spawnSync(process.execPath, [fileURLToPath(new URL("./collectors/_naver-land.mjs", import.meta.url))], { encoding: "utf8" });
    expect(res.stdout).toContain(`NAVER_LAND_ENABLED=${NAVER_LAND_ENABLED}`);
    expect(res.status).toBe(NAVER_LAND_ENABLED ? 0 : 3);
  }, 30_000);

  it("경고(non-fatal) 블록마다 WARN 누적 — 경고 줄 수 = 누적 수", () => {
    const warnEcho = lines.filter((l) => l.includes("WARNING:") && l.includes("non-fatal"));
    const incs = lines.filter((l) => l.trim() === "set /a WARN+=1");
    expect(warnEcho).toHaveLength(4);
    expect(incs).toHaveLength(warnEcho.length);
    expect(lines.some((l) => l.trim() === "set WARN=0")).toBe(true);
    // 누적 이름까지 고정 — 이름이 빠지면 아침 브리핑이 어느 단계인지 못 말한다
    const names = lines.map((l) => l.trim().match(/^set "WARN_NAMES=!WARN_NAMES!,([\w-]+)"$/)?.[1]).filter(Boolean);
    expect(names).toEqual(["naver-collect", "sync-naver", "naver-presale", "molit-units"]);
    // 지연 확장이 켜져 있어야 블록 안 !WARN_NAMES! 누적이 동작한다
    expect(lines.some((l) => l.trim() === "setlocal enabledelayedexpansion")).toBe(true);
  });
});
