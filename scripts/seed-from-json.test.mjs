// @ts-check
import { it, expect, vi } from "vitest";

const upsertBatch = vi.hoisted(() => vi.fn(async (/** @type {string} */ _table, /** @type {any[]} */ _rows, /** @type {string} */ _key) => {}));

vi.mock("fs", async (original) => ({
  .../** @type {object} */ (await original()),
  readFileSync: () =>
    JSON.stringify({
      data: [
        { id: "unknown", name: "모름", region: "경기", units: 300, unsold: null, unsoldRate: null },
        { id: "zero", name: "완판", region: "경기", units: 300, unsold: 0, unsoldRate: 0 },
        { id: "left", name: "남음", region: "경기", units: 300, unsold: 72, unsoldRate: 24 },
      ],
    }),
}));
vi.mock("./collectors/_shared.mjs", () => ({
  loadEnv: () => {},
  ROOT: ".",
  log: () => {},
  logError: () => {},
  upsertBatch,
  getSupabase: () => ({
    from: () => ({ delete: () => ({ in: () => ({ is: () => ({ eq: async () => ({ error: null }) }) }) }) }),
  }),
}));

// 세션719 — 모르는 미분양 수를 0(다 팔림)으로 넣으면 거짓이 된다
it("모르는 미분양 수는 빈칸으로 넣는다 — 0 은 0 그대로", async () => {
  await import("./seed-from-json.mjs");
  await vi.waitFor(() => expect(upsertBatch).toHaveBeenCalledWith("trade_stats", expect.anything(), "apartment_id"));
  const rows = /** @type {any[]} */ (upsertBatch.mock.calls.find((c) => c[0] === "apartments")?.[1]);
  expect(rows.map((r) => [r.id, r.unsold, r.unsold_rate])).toEqual([
    ["unknown", null, null],
    ["zero", 0, 0],
    ["left", 72, 24],
  ]);
});
