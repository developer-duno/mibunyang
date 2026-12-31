// @ts-check
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { NearbyBlock } from "./NearbyBlock";
import { createNearbyIndex } from "@/utils/nearbyComplexes.mjs";

/** @param {string} id @param {number} km @param {Record<string, unknown>} o */
const apt = (id, km, o) => ({
  id,
  name: `단지${id}`,
  region: "서울",
  gu: "구로구",
  lat: 37.5 + km / 111.195,
  lng: 126.88,
  ...o,
});

// 세션719 — 미분양 수를 모르면 칩에서 그 조각을 통째로 뺀다(정적 장 글자 `meta` 와 같다)
describe("NearbyBlock — 칩 글자", () => {
  it("수를 알면 「거리 · 미분양 N세대」, 모르면 거리만", () => {
    const list = /** @type {any[]} */ ([
      apt("s", 0, { unsold: 1 }),
      apt("known", 1.7, { unsold: 72 }),
      apt("unknown", 0.5, { unsold: null }),
      apt("sold", 0.9, { unsold: 0 }),
    ]);
    render(<NearbyBlock apt={list[0]} index={createNearbyIndex(list)} />);
    const texts = screen.getAllByTestId("detail-nearby-chip").map((c) => c.lastElementChild?.textContent);
    expect(texts).toEqual(["1.7km · 미분양 72세대", "0.5km", "0.9km · 분양 완료"]);
  });
});
