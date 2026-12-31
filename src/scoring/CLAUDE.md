# 스코어링 엔진 규칙

> 스코어링 모듈 수정 시 반드시 이 규칙을 따를 것.

## on-demand 1개로 전량 이관 (세션568)

이 디렉토리의 상세 규칙(파일 구조·함수 시그니처·가중치 합계·클램핑·PIR 구간·적정가
(같은 단지 → 같은 동 또래, 세션607 — 옛 폴백 삭제)·연식/신축 계수(세션607 부터 미사용)·괴리도·scoreFuture 3축·서브지표 점수 테이블·null 처리)은
**전부 [.claude/rules/scoring/scoring-engine.md](../../.claude/rules/scoring/scoring-engine.md)** 로 옮겼다
(`paths: src/scoring/**`, `src/constants/{scoringTiers,brands,profiles}*` — 이 디렉토리를 수정·조회할 때 자동 로드).

⚠️ 파일을 안 읽고 `node -e` 로 DB 만 만지는 세션에서는 안 불려온다 — 해당하면 직접 Read.

## 세션719 (2026-12-31) — 추정한 숫자를 쓰지 않는다
- 주차: 실측 `parkingRatio` 가 없으면 모름(`_noParking` → `PARKING_UNKNOWN_SCORE` · info 「미수집」). 옛 추정 산식(`parkingEstimate.ts` — 세션576)은 지웠다.
- 미분양: `compute-scores.mjs` 가 지역 중앙값을 내기 **전에** `hideEstimatedUnsold`(`src/utils/unsoldFacts.mjs`)로 거른다 — 통계청 비례배분 단지는 `unsoldRate` 모름 = `UNSOLD_UNKNOWN_SCORE`.

## 세션607 (2026-10-07) — 가격 점수 입력 교체

- `scorePrice` 의 괴리도·전세가율 입력은 VIEW 새 칸 `cmpFairPrice`·`cmpScope`·`cmpSrc`·`cmpN`·`cmpMonths`·`cmpAreaMode`·`complexJeonseRate`(+ 건수 2칸) **뿐**이다 — 옛 `nearbyMedian`·`priceByArea`·`avgPriceSqm`·`presalePp`·`jeonseRate`·`psr` 는 점수 입력 아님. 가중치 = `PRICE_SUB_WEIGHTS`(scoringTiers.ts). 상세 = scoring-engine.md 「적정가 = 같은 단지 → 같은 동 또래 실거래」.
