// @ts-check
/**
 * 네이버 매물 창구(new.land.naver.com) 수집 스위치 — 여기 한 곳.
 *
 * 왜 껐나: 그 창구가 2026-12-23 에 닫혀(404) 부르면 늘 실패한다. 사장님 결정(2026-12-26) = 끄되 지우지 않는다(제휴 등으로 다시 쓸 수 있게).
 * 분양 정보(pre.land.naver.com · naver-presale.mjs)는 살아 있어 이 스위치와 무관하다.
 *
 * 꺼짐이면: run-naver-local.bat 1·2단계 건너뜀 · sync-naver-complex.mjs 는 매물 수(Phase 2)만 건너뜀 ·
 *   kosis-local-runner.mjs 20일 naver-devplan 건너뜀 · 감시 ⑤ 는 naver-collect·naver-devplan 의 미발화를 안 본다.
 * 다시 켜는 법: 아래 값을 true 로 바꿔 합치고 집 PC 본 폴더를 당겨 받는다. 켠 뒤 첫 회차 전에는 감시 ⑤ 가 그 둘을
 *   미발화로 한 번 알릴 수 있다(마지막 실행이 오래됐으니 맞는 알림) — 손으로 한 번 돌리면 그친다.
 *
 * bat 은 이 파일을 실행해 끝 코드로 읽는다: 0 = 켜짐 · 3 = 꺼짐(그 밖의 코드도 꺼짐으로 친다).
 */
/** @type {boolean} */
export const NAVER_LAND_ENABLED = false;

const argv1 = process.argv[1];
const isCLI = !!argv1 && import.meta.url.endsWith(argv1.replace(/\\/g, "/").split("/").pop() ?? "");
if (isCLI) {
  console.log(`[naver-land] NAVER_LAND_ENABLED=${NAVER_LAND_ENABLED}`);
  process.exitCode = NAVER_LAND_ENABLED ? 0 : 3;
}
