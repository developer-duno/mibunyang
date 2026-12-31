import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { UnsoldEventCard } from "./UnsoldEventCard";
import { makeApt } from "@/__tests__/factories";
import type { Apt } from "@/types/scoring";

// factories.js 는 plain .js(타입 미검사)라 makeApt() 반환값이 Apt 와 구조적으로 어긋난다
// (예: id 기본값이 number). .tsx 파일은 JSDoc `@type` 캐스트를 적용 안 해서(그건 @ts-check
// .js 전용) `as unknown as Apt` 로 명시 캐스트한다 — ExtraFieldsAccordion.test.tsx 의 apt()
// 헬퍼와 같은 패턴.
function apt(overrides: Record<string, unknown> = {}): Apt {
  return makeApt(overrides) as unknown as Apt;
}

/**
 * UnsoldEventCard — 세션508 PR-3c C1 · 세션719: 「마지막」은 다시 모집의 해(`reofferYear`)만 적는다.
 * 옛 재료 `lastUnsoldEventAt` 은 첫 분양 공고일이라, 값이 있어도 화면에 나오면 안 된다.
 */
describe("UnsoldEventCard — ah- 게이트", () => {
  it("id가 ah- 로 시작 안 하면 렌더하지 않는다 (비-ah 1,066건/52.2%는 구조적으로 늘 0)", () => {
    const { container } = render(
      <UnsoldEventCard apt={apt({ id: "molit-123", unsoldEventCount: 3, lastUnsoldEventAt: "2026-03-15" })} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("id가 ah- 로 시작하면 렌더한다", () => {
    const { container } = render(
      <UnsoldEventCard apt={apt({ id: "ah-123", unsoldEventCount: 0, lastUnsoldEventAt: null })} />
    );
    expect(container.firstChild).not.toBeNull();
  });
});

describe("UnsoldEventCard — 횟수와 마지막 해", () => {
  const FIRST_NOTICE = "2023-03-15";

  it("횟수·해가 다 있으면 승인한 글자 그대로", () => {
    const { container } = render(
      <UnsoldEventCard
        apt={apt({ id: "ah-1", unsoldEventCount: 2, reofferYear: 2026, lastUnsoldEventAt: FIRST_NOTICE })}
      />
    );
    expect(container.textContent).toContain("추가 모집 2회 · 마지막 2026년");
    expect(container.textContent).not.toContain("2023");
  });

  it("해를 모르면 「마지막」 절만 뺀다 — 첫 분양 공고일로 메우지 않는다", () => {
    for (const reofferYear of [null, undefined]) {
      const { container, unmount } = render(
        <UnsoldEventCard apt={apt({ id: "ah-2", unsoldEventCount: 2, reofferYear, lastUnsoldEventAt: FIRST_NOTICE })} />
      );
      expect(container.textContent).toContain("추가 모집 2회");
      expect(container.textContent).not.toContain("마지막");
      expect(container.textContent).not.toContain("2023");
      unmount();
    }
  });

  it("횟수가 0 이면 「—」 — 0회로 우기지 않는다", () => {
    const { container } = render(<UnsoldEventCard apt={apt({ id: "ah-4", unsoldEventCount: 0, reofferYear: null })} />);
    expect(container.textContent).toContain("추가 모집 —");
    expect(container.textContent).not.toContain("마지막");
  });
});

describe("UnsoldEventCard — 라벨 (손님 어휘, 관리자 용어 금지)", () => {
  it("라벨은 '추가 모집'이다 ('무순위 공고' 아님)", () => {
    const { container } = render(
      <UnsoldEventCard apt={apt({ id: "ah-5", unsoldEventCount: 1, lastUnsoldEventAt: "2026-01-01" })} />
    );
    expect(container.textContent).toContain("추가 모집");
    expect(container.textContent).not.toContain("무순위");
  });
});
