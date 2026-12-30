---
paths:
  - "scripts/collectors/molit-units.mjs"
  - "scripts/collectors/naver-presale.mjs"
  - "scripts/collectors/collect-applyhome-seed.mjs"
  - "scripts/collectors/_shared.mjs"
---

> scripts/CLAUDE.md 에서 분리(세션568 문서 다이어트). 원본 그대로, 로딩 방식만 변경.

## units 보정 파이프라인

`apartments.unit_source` 필드로 세대수 출처 추적:

| 출처 | 값 | 보정 | 주기 | 상태 |
|------|-----|------|------|------|
| 청약홈 API | `"applyhome"` | 기본 (부정확할 수 있음) | 주간 | 활성 |
| 국토부 공동주택 API | `"molit"` | 1차 + 2차 보정 | 매월 + post-naver-collect 시 | 활성 |
| 네이버 부동산 | `"naver"` | (옛 2차 보정) | - | **폐기(세션89 IP 차단 → 세션233 파일 영구 삭제)** |

세션89부터 naver-units가 집 서버 IP Rate Limit으로 연속 실패 → `post-naver-collect.sh` 2/4 단계를 molit-units로 교체. **세션233에서 `naver-units.mjs/.test.mjs/.yml` 3 파일 영구 삭제** (1년+ 미사용 + 사용자 cmd 수동 실행 사고 차단). 복구 의무 시 git history `346446a` 이전 커밋 참조.

보정 대상: `units <= 1` 또는 `unsold_rate >= 100%`인 단지.
보정 시 `unsold_rate` 재계산: `ROUND(unsold / new_units * 100, 1)`.

⚠️ **`unit_source = "molit"` 은 "국토부가 확인한 값"이 아니다**(세션587) — 국토부 단지 목록과 **이름 맞추기**(`_molit-api.mjs` `findBestMatch`, 하한 0.5 + 같은 구 가산 0.15)로 고른 단지의 값이라, 아직 목록에 없는 분양 중(준공 전) 단지에는 같은 구의 **이웃 단지 세대수·최고층·주차**가 붙는다(김해 안동 에피트 ← 김해삼계동일스위트 299, 유사도 0.50). 10/01 의심 82행. 세대수를 고르거나 비교할 땐 네이버 분양 총세대수를 앞세우고(설계서 `2026-10-01-one-complex-one-card.md` D7·§4-6), 이 수집기의 맞추기 기준을 바꾸기 전엔 그 82행 명단(BACKLOG A-14)부터 본다.

**번호 주인 네이버 행의 세대수 따라가기(세션635)**: `naver-presale.mjs` `unitsFollowUpdate` — `ap-<자기 번호>` 행이고 `unit_source = "naver_presale"` 인데 네이버 단지 표 총세대수와 다르면 그 값으로 따라간다(주인이 아닌 행·다른 출처는 그대로). 쓰기는 `--follow-units` 인자가 있을 때만 — 없으면 `[세대수 따라감 후보]` 로그 + `collector_runs.error_message` 의 `UNITS_FOLLOW_CANDIDATES n` 만 남긴다(러너에 인자를 넣는 것은 첫 회차 후보 명단 승인 뒤 별도 PR).

**신규 ah-* seeding (세션 466)**: `collect-applyhome-seed.mjs` (맥미니 러너 `kosis-local-runner.mjs` 매일 05:30 맨 앞 — 그집얼마 세션585 · 옛 collect-applyhome.yml 앞단)가
`getRemndrLttotPblancDetail` 로스터 부재 + 공고일≥since(기본 2026-03-14) 공고를 INSERT. 현행 API 에
REMNDR_HSHLDCO 부재라 **unsold = 회차 공급분, units·unsold_rate = null**(세션656 사장님 결정 "전부 빈칸").
옛 방식(units=unsold=회차분·rate 100 → molit-units 가 정정)은 분양 중 단지가 국토부 목록에 없어 안 고쳐져
카드에 "세대수 1" 이 떴고, 처음 분양 공고 총공급으로 채우는 안은 재개발·재건축(조합원 몫 빠짐 — 120 중 118 작음)과
차수 분할 공고 때문에 버렸다. 빈칸은 molit-units 대상이 아니다(`.or(units.lte.1,…)` 는 NULL 을 안 잡음) — 같은 묶음
네이버 행이 있으면 VIEW 가 그 세대수를 쓰고, `naver-presale.mjs` 가 빈칸이면 네이버 총세대수로 채운다(그때 미분양률은
다시 계산하지 않는다 — 후속). 등록 전 좌표 정밀 중복 게이트(이름 유사도 0.85 + region + 좌표 500m — 사장님 결정)로
기존 ap-*/ah-* 물리 중복 차단.

**세대수 필드 = kaptdaCnt·hoCnt 중 작은 쪽, 하나만 1보다 크면 그것**(`_molit-api.mjs` `pickHouseholds()` —
`molit-units` 세대수 · `molit-building-info` 주차 비율의 분모 · `collect-maintenance` 세대당 관리비의 분모가 함께 쓴다):
국토부 `getAphusBassInfoV5` 응답의 `kaptdaCnt`(공동주택 세대수)는 겹치는 면적 구간의 합으로 와서 부풀 때가 있다
(2026-12-23 실측: 송도글로벌파크베르디움 `kaptdaCnt` 2306.0 · `hoCnt` 1153 · 실제 1153 / 부푼 단지 36곳 중 35곳이
`hoCnt` = 그집얼마 DB 세대수 · `kaptdaCnt` 가 원래 맞던 76곳도 75곳이 같고 1곳은 `hoCnt` 가 더 컸다 — 작게 온 곳 0).
거꾸로 임의공급·계약취소·블록 단위 등 특수 물량은 `kaptdaCnt=0` 이고 `hoCnt`(호수)만 채워져 온다(세션 444). 둘 다 1 이하면
세대수 없음. 0 일 때 `hoCnt` 를 안 쓰면 청약홈 "이번 회차 잔여공급분"(units=4·11 등 소량)이 분모로 남아
`unsold/units` 가 818%·7100% 로 폭발한다(사장님 지적).
단, **이름 매칭 실패분**(원주혁신도시·세종 블록 등 ~46건)은 hoCnt 폴백으로도 못 풀어 화면측
`fmtUnsoldRate`(100% 초과 → "100%+" 캡, 손님 화면 AptCard·DetailModal)로 방어. 관리자
AdminUnitSupply 는 raw 진단값 유지.

**세션 445 — 100% 초과 무력화(null) + 점수 배선**: 화면 캡(`fmtUnsoldRate`)은 문자열만 고쳐
점수·중위값·정렬은 폭발값을 그대로 썼다(7% 저미분양 단지가 최고 위험으로 오채점). 회차 통합은
데이터상 대부분 불가(52건 중 37건 진짜 세대수 신호 0, dedup 정규화가 같은 단지를 분리)라
**왜곡 무력화**로 처방: `_shared.mjs clampUnsoldRate(rate)`(>100 → null, 100 이하 유지)를 단일
경계로 4 emit point 통일 — `collect-data.mjs`(정적 JSON emit 2곳)·`api/supabase/apartments.ts`
(라이브 API)·VIEW 마이그(`20260627000000`, `CASE WHEN unsold_rate>100 THEN NULL`)·화면 캡.
점수는 `engine.ts` sanitize 가 unsoldRate null 을 지역 중위값으로 되채우지 않고(`num(apt.unsoldRate,
null)`) `scoreRisk` 가 `units≤1 || unsoldRate==null → UNSOLD_UNKNOWN_SCORE`(중립) 처리.
**미분양 단지 여부 판정**(classify 미입주·hideNoUnsold 필터·AptCard moveInDone)은 unsoldRate(%)가
아니라 **`unsold`(수)** 로 — 클램프 null 단지가 목록서 사라지거나 입주완료로 둔갑하던 회귀 방지.
**⚠️ production 점수는 cats_cache precompute → VIEW 마이그 적용 후 daily-deploy 의
`compute-scores → collect-data --from-supabase-only` 1회 실행으로 자동 정합**(별 절차 불필요).
