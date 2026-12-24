// @ts-check
// 세션 578 — trade_stats.dong_sale_6m 칸 마이그와 apartments_flat 끝 칸 "dongSale6m" 마이그·되돌림 정적 가드.
// 막는 것: 직전 VIEW(20261104000000) 본문이 새 칸 말고 한 글자라도 달라짐 · 새 칸이 끝이 아닌 자리(CREATE OR REPLACE 42P16) ·
//   security_invoker 빠짐 · 되돌림이 권한(GRANT)을 안 되살림.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
// 이 PC 의 마이그 파일은 CRLF(autocrlf) — 줄바꿈을 LF 로 맞춰 읽는다(_view-range-sql.test.mjs 와 같은 이유)
const readLf = (/** @type {string} */ p) => readFileSync(new URL(`../supabase/migrations/${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const COL_NAME = "20261225000000_trade_stats_dong_sale_6m.sql";
const VIEW_NAME = "20261225000002_view_add_dong_sale_6m.sql";
const base = readLf("20261104000000_view_unsold_future_asof.sql");
const col = readLf(COL_NAME);
const colRollback = readLf("_rollbacks/20261225000001_rollback_trade_stats_dong_sale_6m.sql");
const sql = readLf(VIEW_NAME);
const rollback = readLf("_rollbacks/20261225000003_rollback_view_add_dong_sale_6m.sql");
/** 주석(-- …)을 걷어낸 본문 — 글자 가드가 주석 속 예시에 맞아 통과하지 않게 */
const code = (/** @type {string} */ s) => s.replace(/--[^\n]*/g, "");
/** 주석을 걷은 실행 문장을 빈칸 하나로 이어 `;` 로 나눈다 */
const statements = (/** @type {string} */ s) => code(s).split(";").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
/** VIEW 본문(CREATE … ) pso ON pso.bkey = a.bkey;)을 주석 걷고 줄 단위로 — 빈 줄은 뺀다 */
function viewLines(/** @type {string} */ s) {
  const start = s.indexOf("CREATE OR REPLACE VIEW apartments_flat");
  const endAnchor = ") pso ON pso.bkey = a.bkey;";
  const end = s.indexOf(endAnchor, start);
  if (start < 0 || end < 0) throw new Error("VIEW 본문 앵커를 못 찾음");
  return code(s.slice(start, end + endAnchor.length)).split("\n").map((l) => l.trim()).filter(Boolean);
}
const LAST_OLD = 'a.b_listed_as_of AS "unsoldListedAsOf"';
const NEW_LINE = 'ts.dong_sale_6m AS "dongSale6m"';

describe("20261225000000 칸 마이그 — 새 칸 하나만 더한다 (세션 578)", () => {
  it("실행 문장 = 잠금 한도 · ADD COLUMN 하나(JSONB · NOT NULL·기본값 없음) · 그 칸 COMMENT · RESET · NOTIFY", () => {
    const st = statements(col);
    expect(st[0]).toBe("SET lock_timeout = '5s'");
    expect(st[1]).toBe("ALTER TABLE trade_stats ADD COLUMN IF NOT EXISTS dong_sale_6m JSONB");
    expect(st[2]).toMatch(/^COMMENT ON COLUMN trade_stats\.dong_sale_6m IS '/);
    expect(st.slice(3)).toEqual(["RESET lock_timeout", "NOTIFY pgrst, 'reload schema'"]);
  });
  it("되돌림 = 그 칸만 지운다", () => {
    expect(statements(colRollback)).toEqual([
      "SET lock_timeout = '5s'",
      "ALTER TABLE trade_stats DROP COLUMN IF EXISTS dong_sale_6m",
      "RESET lock_timeout",
      "NOTIFY pgrst, 'reload schema'",
    ]);
  });
});

describe("20261225000002 VIEW 마이그 — 직전 판(20261104000000) 본문 + 끝 한 칸 (세션 578)", () => {
  it("본문(주석 제거) = 직전 판 + 끝 칸 뒤 쉼표 + 새 칸 한 줄 — 그 밖의 줄은 한 글자도 다르지 않다", () => {
    const old = viewLines(base);
    expect(old.length).toBeGreaterThan(200); // 추출기가 실제로 세고 있다(빈 배열끼리 같다는 거짓 초록 방지)
    const i = old.indexOf(LAST_OLD);
    expect(old[i + 1]).toBe("FROM deduped a"); // 직전 판의 마지막 칸이 맞다 → 새 칸이 맨 끝
    expect(viewLines(sql)).toEqual([...old.slice(0, i), `${LAST_OLD},`, NEW_LINE, ...old.slice(i + 1)]);
  });
  it("security_invoker 를 CREATE 에 직접 명시 · 잠금 한도 · DROP 없음 · 마지막은 NOTIFY pgrst", () => {
    expect(sql).toMatch(/CREATE OR REPLACE VIEW apartments_flat WITH \(security_invoker = on\) AS/);
    expect(code(sql)).toMatch(/^SET lock_timeout = '5s';/m);
    expect(code(sql)).not.toMatch(/\bDROP\b/i);
    expect(sql.trim().endsWith("NOTIFY pgrst, 'reload schema';")).toBe(true);
  });
  it("가장 새 view 마이그 · 칸 마이그가 앞 번호(VIEW 가 그 칸을 읽는다)", () => {
    const views = readdirSync(new URL("../supabase/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql") && f.includes("view") && !f.includes("rollback")).sort();
    expect(views[views.length - 1]).toBe(VIEW_NAME);
    expect(COL_NAME < VIEW_NAME).toBe(true);
  });
});

describe("20261225000003 VIEW 되돌림 — DROP + 직전 판 본문 + GRANT (세션 578)", () => {
  it("한 트랜잭션: BEGIN → DROP VIEW → 직전 판 본문 그대로 → GRANT 3역할 → COMMIT → NOTIFY", () => {
    const st = statements(rollback);
    expect(st.slice(0, 3)).toEqual(["SET lock_timeout = '5s'", "BEGIN", "DROP VIEW IF EXISTS apartments_flat"]);
    expect(st[3]).toMatch(/^CREATE OR REPLACE VIEW apartments_flat WITH \(security_invoker = on\) AS /);
    expect(st.slice(4)).toEqual([
      "GRANT SELECT ON apartments_flat TO anon, authenticated, service_role",
      "COMMIT",
      "NOTIFY pgrst, 'reload schema'",
    ]);
    expect(viewLines(rollback)).toEqual(viewLines(base));
    expect(code(rollback)).not.toContain("dong_sale_6m");
  });
});
