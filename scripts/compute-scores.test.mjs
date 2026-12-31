// @ts-check
/**
 * compute-scores.mjs 배선 가드 (세션 495).
 *
 * main() 을 실행하려면 Supabase·스코어링 엔진을 통째로 모킹해야 해서 비용이 크다.
 * 여기서 지키려는 건 로직이 아니라 **배선 두 가지**뿐이라 소스 직독으로 가드한다:
 *   1) collector_runs 기록 — 성공·실패·0건 세 경로 모두 recordCollectorRun 이 배선돼 있는가.
 *      (이 배선이 빠지면 점수 갱신이 며칠째 안 돼도 collector_runs·monitor 어디에도 신호가 없다 —
 *       세션 495 적대검증에서 "역대 0행" 으로 실측된 구멍.)
 *   2) isCLI 가드 — import 만으로 main() 이 돌아 실 DB 를 치는 회귀 방지.
 *
 * ⚠️ 소스 grep 가드는 주석·선언부에 매칭되면 통째로 무효다(guards-must-be-mutation-tested §소스 grep).
 *    주석을 걷어낸 사본에 검사하고, 패턴은 호출 문장 전체를 고정한다.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";

// main() 행동 시험(세션611 B1)용 — DB·환경·기록만 갈아 끼운다. 순수 함수 시험은 영향 없다(log 만 조용해짐).
const mocks = vi.hoisted(() => ({ sb: /** @type {any} */ (null), recordCollectorRun: /** @type {any} */ (null), engineSaw: { medians: /** @type {any[]} */ ([]), cats: /** @type {any[]} */ ([]) } }));
vi.mock("./collectors/_shared.mjs", async (importOriginal) => {
  const orig = /** @type {Record<string, unknown>} */ (await importOriginal());
  mocks.recordCollectorRun = vi.fn(async () => {});
  return {
    ...orig,
    loadEnv: () => {},
    getSupabase: () => mocks.sb,
    recordCollectorRun: mocks.recordCollectorRun,
    log: () => {},
    logError: () => {},
  };
});
vi.mock("@/scoring/engine", () => {
  const cat = { total: 50, subs: [{ name: "x" }], label: "보통" };
  return {
    computeRegionalMedians: (/** @type {any[]} */ apts) => { mocks.engineSaw.medians = apts; return {}; },
    calcCats: (/** @type {any} */ apt) => { mocks.engineSaw.cats.push(apt); return { price: cat, location: cat, product: cat, benefit: cat, risk: cat, future: cat }; },
  };
});
// 순수 함수만 골라 import — isCLI 가드가 있어 import 만으로 main() 이 돌지 않는다.
import {
  findStaleScoreIds,
  isStaleClearSafe,
  clearStaleScores,
  STALE_CLEAR_MAX_RATIO,
  UPDATE_CONCURRENCY,
  UPDATE_BATCH_DELAY_MS,
  CMP_SCOPE_MIN_FILL,
  assertCmpScopeReady,
  EXIT_CMP_NOT_READY,
  main,
} from "./compute-scores.mjs";

const src = readFileSync(new URL("./compute-scores.mjs", import.meta.url), "utf8")
  .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, " ")
  .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

describe("compute-scores — collector_runs 기록 배선 (세션 495)", () => {
  it("PHASE 상수가 monitor 라벨과 같은 'compute-scores' 다", () => {
    expect(src).toMatch(/const\s+PHASE\s*=\s*["']compute-scores["']/);
  });

  it("정상 종료 경로에서 reporter.summary() 를 기록한다", () => {
    expect(src).toMatch(/await\s+recordCollectorRun\(\s*PHASE\s*,\s*reporter\.summary\(\)\s*\)/);
  });

  it("데이터 로드 실패 경로도 status failure 로 기록하고 죽는다 (무기록 사망 금지)", () => {
    expect(src).toMatch(
      /await\s+recordCollectorRun\(\s*PHASE\s*,\s*\{\s*\.\.\.reporter\.summary\(\)\s*,\s*status:\s*["']failure["']/,
    );
  });

  it("DB UPDATE 실패 건수를 reporter 에 합산한다 (계산 성공 + 반영 전멸 = success 방지)", () => {
    expect(src).toMatch(/if\s*\(dbFailed\s*>\s*0\)\s*reporter\.fail\(dbFailed\)/);
  });

  it("isCLI 가드 — import 만으로 main() 이 실행되지 않는다", () => {
    expect(src).toMatch(/const\s+isCLI\s*=\s*argv1\s*&&/);
    expect(src).toMatch(/if\s*\(isCLI\)\s*main\(\)\.catch/);
  });
});

// ── 낡은 점수 정리 (세션502) ──────────────────────────────────
// 여기는 grep 이 아니라 **실제 함수를 돌려** 가드한다. 순수 함수라 모킹 비용이 0 이다.
describe("compute-scores — VIEW 밖 낡은 점수 정리 (세션502)", () => {
  describe("findStaleScoreIds", () => {
    it("VIEW 에 없는 id 만 골라낸다", () => {
      const viewIds = new Set(["a", "b"]);
      const scored = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
      expect(findStaleScoreIds(viewIds, scored)).toEqual(["c", "d"]);
    });

    it("전부 VIEW 안이면 빈 배열", () => {
      expect(findStaleScoreIds(new Set(["a", "b"]), [{ id: "a" }, { id: "b" }])).toEqual([]);
    });

    it("점수 보유 행이 없으면 빈 배열", () => {
      expect(findStaleScoreIds(new Set(["a"]), [])).toEqual([]);
    });

    // ⚠️ 이 케이스가 가드의 핵심이다. 기준을 "채점 성공한 행" 으로 바꾸면 검증 실패로 스킵된
    //    VIEW 내 단지의 기존 점수까지 지워져 화면에서 점수가 사라진다.
    it("VIEW 안이지만 이번에 채점이 스킵된 단지는 지우지 않는다", () => {
      const viewIds = new Set(["a", "skipped", "c"]); // VIEW 전량 (채점 성공 여부와 무관)
      const scored = [{ id: "a" }, { id: "skipped" }, { id: "c" }, { id: "outside" }];
      expect(findStaleScoreIds(viewIds, scored)).toEqual(["outside"]);
    });
  });

  describe("isStaleClearSafe", () => {
    it("세션502 실측값(579/2622 = 22%)은 안전 범위", () => {
      expect(isStaleClearSafe(579, 2622)).toBe(true);
    });

    it("한도 경계값은 통과시킨다", () => {
      expect(isStaleClearSafe(40, 100)).toBe(true);
      expect(STALE_CLEAR_MAX_RATIO).toBe(0.4);
    });

    // VIEW 조회가 일부만 돌아온 회차를 흉내낸다 — 멀쩡한 점수를 쓸어버리면 안 된다.
    it("한도를 넘으면 막는다 (부분 조회 사고 방어)", () => {
      expect(isStaleClearSafe(41, 100)).toBe(false);
      expect(isStaleClearSafe(2122, 2622)).toBe(false);
    });

    it("0건이거나 값이 이상하면 안전하지 않다고 본다", () => {
      expect(isStaleClearSafe(0, 0)).toBe(false);
      expect(isStaleClearSafe(-1, 100)).toBe(false);
      expect(isStaleClearSafe(NaN, 100)).toBe(false);
      expect(isStaleClearSafe(10, NaN)).toBe(false);
    });
  });

  // clearStaleScores 는 grep 이 아니라 가짜 클라이언트로 **실제 실행**해 가드한다.
  // (grep 만 두면 안전판 호출을 통째로 들어내도 초록불이 남는다 — 세션502 뮤테이션에서 실증.)
  describe("clearStaleScores (가짜 Supabase 로 실행)", () => {
    /**
     * `.from().select().not()` → selectAll 이 **고유키(id) 커서**로 페이지네이션
     * (`.order("id",{ascending:true}).limit(1000)` → 2페이지부터 `.gt("id", cursor)`).
     * `.from().update().in().select()` → 그대로 await.
     *
     * ⚠️ **`.range` 를 일부러 두지 않는다** (세션544). 호출이 무정렬 OFFSET 으로 되돌아가면
     * `range is not a function` 으로 시끄럽게 깨진다 — 조용히 통과하면 2,300행+ 에서 행이
     * 새고 그날 재계산에서 단지가 빠져도 아무도 모른다
     * (`unordered-pagination-loses-rows.md`, `collect-data.test.mjs` 선례).
     * @param {{ scored?: string[], updateError?: string|null }} cfg
     */
    function makeFake({ scored = [], updateError = null } = {}) {
      const PAGE = 1000;
      const log = {
        updatedBatches: /** @type {string[][]} */ ([]),
        patches: /** @type {any[]} */ ([]),
        orders: /** @type {any[][]} */ ([]),
        limits: /** @type {number[]} */ ([]),
        gts: /** @type {any[][]} */ ([]),
      };
      /** @param {string | null} afterId */
      const page = (afterId) => {
        const start = afterId == null ? 0 : scored.indexOf(afterId) + 1;
        return { data: scored.slice(start, start + PAGE).map((id) => ({ id })), error: null };
      };
      const build = () => {
        const st = { isUpdate: false, isCursor: false, cursor: /** @type {string|null} */ (null), ids: /** @type {string[]} */ ([]) };
        /** @type {any} */
        const b = {
          select: () => b,
          not: () => b,
          update: (/** @type {any} */ patch) => { st.isUpdate = true; log.patches.push(patch); return b; },
          in: (/** @type {string} */ _c, /** @type {string[]} */ vals) => {
            st.ids = vals; log.updatedBatches.push(vals); return b;
          },
          order: (/** @type {string} */ key, /** @type {any} */ opts) => {
            st.isCursor = true; log.orders.push([key, opts]); return b;
          },
          limit: (/** @type {number} */ n) => { log.limits.push(n); return b; },
          gt: (/** @type {string} */ key, /** @type {any} */ cursor) => {
            st.cursor = cursor; log.gts.push([key, cursor]); return b;
          },
          then: (/** @type {any} */ res, /** @type {any} */ rej) =>
            Promise.resolve(
              st.isUpdate && updateError
                ? { data: null, error: { message: updateError } }
                : st.isCursor
                  ? page(st.cursor)
                  : { data: st.ids.map((id) => ({ id })), error: null },
            ).then(res, rej),
        };
        return b;
      };
      return { from: () => build(), _log: log };
    }

    it("VIEW 밖 행만 비운다", async () => {
      const sb = makeFake({ scored: ["a", "b", "c", "outside"] });
      const failed = await clearStaleScores(sb, new Set(["a", "b", "c"]), { dryRun: false });
      expect(failed).toBe(0);
      expect(sb._log.updatedBatches).toEqual([["outside"]]);
      expect(sb._log.patches).toEqual([{ cats_cache: null }]);
    });

    it("지울 게 없으면 UPDATE 를 아예 안 친다", async () => {
      const sb = makeFake({ scored: ["a", "b"] });
      expect(await clearStaleScores(sb, new Set(["a", "b"]), { dryRun: false })).toBe(0);
      expect(sb._log.updatedBatches).toEqual([]);
    });

    // ⚠️ 핵심 안전판. VIEW 조회가 일부만 돌아온 회차를 흉내낸다 —
    //    이 가드가 없으면 멀쩡한 단지 점수를 통째로 지운다.
    it("안전 한도를 넘으면 지우지 않고 실패 1 을 돌려준다", async () => {
      const scored = Array.from({ length: 100 }, (_, i) => `id${i}`);
      const sb = makeFake({ scored });
      const failed = await clearStaleScores(sb, new Set(scored.slice(0, 50)), { dryRun: false });
      expect(failed).toBe(1); // collector_runs 에 실패로 남아야 사람이 본다
      expect(sb._log.updatedBatches).toEqual([]); // 한 건도 안 지웠다
    });

    // 아래 두 케이스는 안전 한도(40%) 안쪽으로 잡는다 — 넘기면 한도 가드가 먼저 걸려
    // dryRun·UPDATE 경로에 도달하지 못한다(테스트를 처음 쓸 때 실제로 여기 걸렸다).
    it("dryRun 이면 DB 를 건드리지 않는다", async () => {
      const scored = Array.from({ length: 10 }, (_, i) => `id${i}`);
      const sb = makeFake({ scored });
      expect(await clearStaleScores(sb, new Set(scored.slice(0, 9)), { dryRun: true })).toBe(0);
      expect(sb._log.updatedBatches).toEqual([]);
    });

    it("UPDATE 가 깨지면 그 건수를 실패로 돌려준다 (조용한 성공 금지)", async () => {
      const scored = Array.from({ length: 10 }, (_, i) => `id${i}`);
      const sb = makeFake({ scored, updateError: "RLS 거부" });
      expect(await clearStaleScores(sb, new Set(scored.slice(0, 8)), { dryRun: false })).toBe(2);
    });

    it("1,000행을 넘어도 전부 본다 (PostgREST 페이지 제한 회피)", async () => {
      const scored = Array.from({ length: 2500 }, (_, i) => `id${i}`);
      const sb = makeFake({ scored });
      // 뒤 500건만 VIEW 밖 → 20% 라 안전 한도 안
      await clearStaleScores(sb, new Set(scored.slice(0, 2000)), { dryRun: false });
      expect(sb._log.updatedBatches.flat()).toHaveLength(500);
      // ★ 세션544 — 고유키(id) 커서로 훑는다. 무정렬 OFFSET 이면 위 가짜가 TypeError 를 낸다.
      //   2,500행 = 1000 + 1000 + 500 → 3페이지, 2·3페이지는 직전 페이지 마지막 id 가 커서.
      expect(sb._log.orders).toEqual([
        ["id", { ascending: true }],
        ["id", { ascending: true }],
        ["id", { ascending: true }],
      ]);
      expect(sb._log.limits).toEqual([1000, 1000, 1000]);
      expect(sb._log.gts).toEqual([["id", "id999"], ["id", "id1999"]]);
    });
  });

  // 배선 가드 — 정리 단계가 main() 에 실제로 꽂혀 있고 기준이 "VIEW 전량" 인지.
  // 좌변까지 고정해 함수 선언부에 매칭되지 않게 한다(guards-must-be-mutation-tested §소스 grep).
  it("main() 이 VIEW 전량 id 로 정리를 호출하고 실패 건수를 dbFailed 에 합산한다", () => {
    expect(src).toMatch(
      /dbFailed\s*\+=\s*await\s+clearStaleScores\(\s*sb\s*,\s*new Set\(allApartments\.map\(\(a\)\s*=>\s*a\.id\)\)\s*\)/,
    );
  });
});

/**
 * cats_cache UPDATE 요청률 가드 (세션527).
 *
 * 이 루프는 단지 1곳당 요청 1개를 만든다(약 2,200건) — PostgREST 에 행마다 다른 값을 넣는 배치
 * UPDATE 문법이 없고, `upsert` 로 부분 필드만 보내는 우회는 **운영 DB 실측 결과 불가**하다
 * (INSERT 선시도 → `null value in column "name" violates not-null constraint` 로 전량 실패).
 * 그래서 요청 **수** 대신 **동시성·요청률**을 잠근다. 옛 값(동시 10·지연 0)은 초당 약 25회
 * (피크 32회) 버스트를 만들었고, 같은 시간대에 공유 Supabase 가 두 번(8/22·8/24) 죽었다.
 * ⚠️ 인과는 미확정 — 버스트와 크래시 사이 19분 공백이 설명되지 않았고 OOM 판정도 서버 로그가
 * 아닌 대시보드 판독이다. 이 가드의 근거는 "크래시 방지" 가 아니라 **"공유 자원에 초당 32회를
 * 쏠 이유가 없다"** 는 것이다.
 */
describe("compute-scores — DB 요청률 (세션527)", () => {
  it("동시 요청 수가 5 이하다", () => {
    expect(UPDATE_CONCURRENCY).toBeLessThanOrEqual(5);
    expect(UPDATE_CONCURRENCY).toBeGreaterThan(0);
  });

  it("배치 사이 지연이 있다 (버스트 방지)", () => {
    expect(UPDATE_BATCH_DELAY_MS).toBeGreaterThanOrEqual(100);
  });

  it("초당 요청률이 15회를 넘지 않는다 (동시성·지연 어느 쪽을 바꿔도 함께 검사)", () => {
    // 배치당 실측 소요 약 0.4초(2,211건/88초, 세션526 운영 로그) + 지연.
    const perBatchSec = 0.4 + UPDATE_BATCH_DELAY_MS / 1000;
    expect(UPDATE_CONCURRENCY / perBatchSec).toBeLessThanOrEqual(15);
  });

  it("UPDATE 루프가 상수를 실제로 쓴다 (하드코딩 회귀 방지)", () => {
    expect(src).toMatch(/const\s+BATCH\s*=\s*UPDATE_CONCURRENCY\s*;/);
  });

  it("UPDATE 루프가 배치 사이에 실제로 쉰다", () => {
    expect(src).toMatch(/if\s*\(i\s*>\s*0\)\s*await\s+sleep\(\s*UPDATE_BATCH_DELAY_MS\s*\)\s*;/);
  });
});

/**
 * 세션607 다) 보완(검사관 A🟠) — 점수 입력 칸(cmpScope)이 없거나 비면 굽지 않고 멈춘다.
 * 마이그 20261007000000 전에 합치거나 VIEW 를 롤백하면 전 단지 괴리도가 조용히 중립으로 구워지는 구멍.
 */
describe("compute-scores — 점수 입력 준비 확인 (세션607)", () => {
  const rowsWith = (/** @type {Array<string | null>} */ scopes) => scopes.map((s, i) => ({ id: `a${i}`, cmpScope: s }));

  it("0건이면 null — 0건 경로는 기존 처리(ok=0 기록 → monitor ②)", () => {
    expect(assertCmpScopeReady([])).toBeNull();
  });

  it("첫 행에 cmpScope 칸 자체가 없으면 '칸 없음' 으로 멈춘다(마이그 미적용·VIEW 롤백)", () => {
    const reason = assertCmpScopeReady([{ id: "a0", price: 50000 }, { id: "a1", price: 40000 }]);
    expect(reason).toContain("cmpScope 칸 없음");
    expect(reason).toContain("20261007000000");
  });

  it("채움률이 하한 미만이면 멈춘다 — 'none' 도 채움으로 센다", () => {
    // 10행 중 5행만 채움(50%) → 하한 80% 미만
    const reason = assertCmpScopeReady(rowsWith(["complex", "none", "dong_peer", "none", "none", null, null, null, null, null]));
    expect(reason).toContain("5/10");
    expect(reason).toContain("하한");
  });

  it("전부 'none' 이어도 채움 100% 라 통과 — 판정 결과가 '비교할 실거래 없음' 인 것은 정상", () => {
    expect(assertCmpScopeReady(rowsWith(Array(10).fill("none")))).toBeNull();
  });

  it("하한 경계 — 채움률이 정확히 하한이면 통과, 한 행 모자라면 멈춘다", () => {
    const n = 100;
    const atMin = Math.round(n * CMP_SCOPE_MIN_FILL);
    const at = rowsWith(Array.from({ length: n }, (_, i) => (i < atMin ? "complex" : null)));
    const below = rowsWith(Array.from({ length: n }, (_, i) => (i < atMin - 1 ? "complex" : null)));
    expect(assertCmpScopeReady(at)).toBeNull();
    expect(assertCmpScopeReady(below)).not.toBeNull();
  });

  it("하한은 0 보다 크고 1 이하다(0 이면 멈춤 장치가 꺼진다)", () => {
    expect(CMP_SCOPE_MIN_FILL).toBeGreaterThan(0);
    expect(CMP_SCOPE_MIN_FILL).toBeLessThanOrEqual(1);
  });

  it("main() 배선 — 로드 직후·UPDATE 전에 확인하고, 멈출 때 failure 기록 + exit 2(EXIT_CMP_NOT_READY, 세션611)", () => {
    expect(src).toMatch(
      /const\s+notReady\s*=\s*assertCmpScopeReady\(\s*allApartments\s*\)\s*;\s*if\s*\(\s*notReady\s*\)\s*\{\s*logError\([^)]*\)\s*;\s*await\s+recordCollectorRun\(\s*PHASE\s*,\s*\{\s*\.\.\.reporter\.summary\(\)\s*,\s*status:\s*["']failure["']\s*,\s*errorMessage:\s*notReady\s*\}\s*\)\s*;\s*process\.exit\(\s*EXIT_CMP_NOT_READY\s*\)/,
    );
    const checkAt = src.indexOf("assertCmpScopeReady(allApartments)");
    expect(checkAt).toBeGreaterThan(src.indexOf("allApartments.length === 0"));
    expect(checkAt).toBeLessThan(src.indexOf("calcCats(apt, ctx)"));
    expect(checkAt).toBeLessThan(src.indexOf('.update({ cats_cache: row.cats_cache })'));
  });

  it("F1 전용 종료 코드는 2 — 0·1 과 겹치면 daily-deploy 가 F1 과 다른 실패를 못 가른다(세션611)", () => {
    expect(EXIT_CMP_NOT_READY).toBe(2);
  });

  it("F1 밖의 실패(로드 실패·저장 실패·도중 예외)는 exit 1 — daily-deploy 가 배포를 멈추는 쪽(세션611)", () => {
    // 로드 실패: failure 기록 직후 exit 1
    expect(src).toMatch(
      /status:\s*["']failure["']\s*,\s*errorMessage:\s*error\.message\s*\}\s*\)\s*;\s*process\.exit\(1\)/,
    );
    // 도중 예외: main().catch → exit 1
    expect(src).toMatch(/main\(\)\.catch\([\s\S]*?process\.exit\(1\)/);
    // F1 코드는 F1 한 자리에서만 쓴다
    expect(src.match(/process\.exit\(\s*EXIT_CMP_NOT_READY\s*\)/g)).toHaveLength(1);
    // 로드 실패 · 저장 실패(B1) · 도중 예외
    expect(src.match(/process\.exit\(1\)/g)).toHaveLength(3);
    // 2 는 상수로만 — 리터럴 exit(2) 가 생기면 F1 아닌 실패가 배포를 통과한다
    expect(src.match(/process\.exit\(\s*2\s*\)/g)).toBeNull();
  });

  it("daily-deploy 배선 — compute-scores 단계는 exit 2(F1)만 통과, 그 밖 실패는 배포 멈춤(세션611 · 점수 섞임 방지)", () => {
    const yml = readFileSync(new URL("../.github/workflows/daily-deploy.yml", import.meta.url), "utf8");
    const stepAt = yml.indexOf("- name: Compute apartment scores (cats_cache)");
    expect(stepAt).toBeGreaterThan(-1);
    const nextStepAt = yml.indexOf("- name:", stepAt + 1);
    const step = yml.slice(stepAt, nextStepAt === -1 ? undefined : nextStepAt);
    // 단계 통째 통과(continue-on-error)는 저장 도중 죽은 날도 배포를 보내 점수가 섞인다
    expect(step).not.toMatch(/continue-on-error/);
    const runLine = step.split(/\r?\n/).find((l) => /^\s*run:/.test(l)) ?? "";
    expect(runLine).toContain("scripts/compute-scores.mjs");
    // exit 2 만 삼키고 그 밖은 같은 코드로 다시 죽는다 — 숫자는 상수와 묶는다
    expect(runLine.match(/-eq\s+\d+/g)).toEqual([`-eq ${EXIT_CMP_NOT_READY}`]);
    expect(runLine).toMatch(/\|\|\s*\{\s*rc=\$\?;/);
    expect(runLine).toMatch(/else\s+exit\s+"\$rc";/);
  });
});

/**
 * 세션611 B1 — 저장(UPDATE) 결과에 따른 main() 종료. 가짜 DB 로 실제 main() 경로를 돈다.
 * error 1건 이상 = 점수가 일부만 구워짐 → failure 기록 + exit 1(daily-deploy 가 배포를 멈춤).
 * error 없는 빈 응답(행 없음)만 = 화면 밖 행 → exit 0(배포 계속), 실패 수로만 센다.
 */
describe("compute-scores — 저장 실패 시 종료 (세션611 B1)", () => {
  /** @param {(id: string) => { data: unknown, error: unknown }} updateResult */
  const fakeSb = (updateResult) => {
    const flatRows = [
      { id: "a1", name: "단지1", cmpScope: "complex", unsold: 39, unsoldRate: 2.6, unsoldSource: "kosis" },
      { id: "a2", name: "단지2", cmpScope: "complex", unsold: 72, unsoldRate: 5, unsoldSource: "applyhome" },
    ];
    const build = (/** @type {string} */ table) => {
      const st = { isUpdate: false, id: "" };
      /** @type {any} */
      const b = {
        select: () => b, order: () => b, range: () => b, not: () => b, limit: () => b, gt: () => b, in: () => b,
        update: () => { st.isUpdate = true; return b; },
        eq: (/** @type {string} */ _k, /** @type {string} */ v) => { st.id = v; return b; },
        then: (/** @type {any} */ res, /** @type {any} */ rej) => {
          const out = table === "apartments_flat"
            ? { data: flatRows, error: null }
            : st.isUpdate ? updateResult(st.id) : { data: [], error: null };
          return Promise.resolve(out).then(res, rej);
        },
      };
      return b;
    };
    return { from: build };
  };

  afterEach(() => { vi.restoreAllMocks(); mocks.recordCollectorRun.mockClear(); mocks.engineSaw.cats = []; });

  it("세션719 — 추정한 미분양은 지역 중앙값 재료에도, 단지 채점에도 들어가지 않는다", async () => {
    mocks.sb = fakeSb((id) => ({ data: [{ id }], error: null }));
    await main();
    for (const seen of [mocks.engineSaw.medians, mocks.engineSaw.cats])
      expect(seen.map((a) => [a.id, a.unsold, a.unsoldRate, a.unsoldSource])).toEqual([
        ["a1", null, null, null],
        ["a2", 72, 5, "applyhome"],
      ]);
  });

  it("UPDATE error 1건 → failure 기록(저장 실패 1건) + exit 1", async () => {
    mocks.sb = fakeSb((id) => (id === "a2" ? { data: null, error: { message: "boom" } } : { data: [{ id }], error: null }));
    vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`__EXIT_${code}__`); });
    await expect(main()).rejects.toThrow("__EXIT_1__");
    const last = mocks.recordCollectorRun.mock.calls.at(-1);
    expect(last[1].status).toBe("failure");
    expect(last[1].errorMessage).toContain("저장 실패 1건");
    expect(last[1].fail).toBe(1 + 0); // 저장 실패 1 + 행 없음 0
  });

  it("배선 — 저장 실패 기록을 await 로 끝낸 뒤 exit 1(기록 전에 죽지 않게)", () => {
    expect(src.match(/await\s+recordCollectorRun\([^;]*저장 실패[^;]*\)\s*;\s*process\.exit\(1\)/g)).toHaveLength(1);
  });

  it("error 없는 빈 응답(행 없음)만 → exit 하지 않고 끝난다(배포 계속) · 실패 수로는 센다", async () => {
    mocks.sb = fakeSb((id) => (id === "a2" ? { data: [], error: null } : { data: [{ id }], error: null }));
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`__EXIT_${code}__`); });
    await expect(main()).resolves.toBeUndefined();
    expect(exitSpy).not.toHaveBeenCalled();
    const last = mocks.recordCollectorRun.mock.calls.at(-1);
    expect(last[1].errorMessage).toBeUndefined();
    expect(last[1].fail).toBe(1);
    expect(last[1].ok).toBe(2);
  });
});
