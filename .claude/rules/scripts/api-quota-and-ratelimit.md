---
paths:
  - "scripts/collectors/_molit-api.mjs"
  - "scripts/collectors/_shared.mjs"
  - "scripts/collectors/naver-*.mjs"
  - "scripts/collectors/naver-collect.py"
  - "scripts/collectors/molit-*.mjs"
---

> scripts/CLAUDE.md 에서 분리(세션568 문서 다이어트). 원본 그대로, 로딩 방식만 변경.

## data.go.kr API 쿼터 분배

일일 한도: **창구(서비스)별 하루 10,000회** — MOLIT_KEY 하나를 mibunyang + naver-estate-web 이 같이 쓰지만, 한도는 키 전체가 아니라 창구마다 따로 센다(근거: 조사 2차 A7 응답 헤더 실측 2026-10-02 — 실거래 매매 `RTMSDataSvcAptTradeDev`·전월세 `RTMSDataSvcAptRent`·분양권 `RTMSDataSvcSilvTrade` 가 각각 `limit 10000`·남은 수 따로. 그집얼마는 다른 매매 창구 `RTMSDataSvcAptTrade` 를 쓴다). 그래서 아래 일자별 합계는 **같은 창구끼리만** 더해야 한다. 실거래 12개월 재수집 = 약 210 구 × 12 = 창구당 2,520콜(세션589 화성 4코드 반영).

- 세션 576 `/api/lh/sales`(하루 최대, 5분 캐시로 계산): LH 상세·공급 각 약 4,000 · LH 목록·공지 약 600 · **마이홈(HWSPR02) 약 290~600 / 한도 1,000**. 캐시를 5분보다 줄이지 말 것

> ⚠️ 아래 "실행 주체" 열은 세션 515 에 바뀌었다 — 국토부(1613000) 의존 5종은 GH 워크플로가 아니라
> **집서버 로컬 러너**(`kosis-local-runner.mjs`)가 돌린다. 발화일은 그대로라 쿼터 계산은 불변이다.

| 일자 | 실행 주체 | 추정 호출 |
|------|-----------|----------|
| 매월 9일 | collect-unsold-kosis (로컬 러너 — `kosis-local-runner.mjs` DAY_TABLE `day: 9`, 세션567 정정: 옛 표기 "1일") | ~1 |
| 매월 5일 | population + population-sex-age (로컬 러너, 세션550 이전), market-stats(로컬 러너 6일) | ~100 |
| 매월 6일 | collect-trades (로컬 러너) | 1,500~3,500 (세션92: 지방 8개 region 확장 시 +500~1,500) |
| 매월 6일 + 월/목 08:00 후 | molit-units (로컬 러너 + 네이버 파이프라인) | 50~300 (+post-naver-collect 시 추가) |
| **매월 10일** | **building-info (로컬 러너)** | 옛 표기 ~8,500 은 **낡은 숫자** — 그집얼마 인계 실측 **366콜**(`kosis-local.log` 2026-09-10 회차, 옛 코드 값). 세션589 부터 강원·전북이 처음 들어와 최대 약 +218콜 |
| 매월 11일 | housing-permits (로컬 러너, KOSIS) | ~100 |
| 매월 15~19일 | maintenance (로컬 러너, `--limit=300 --budget-min=40` — `--limit` 은 짝이 붙은 단지 수, 그집얼마 창 5분 전부터 멈춤, 세션589) | 최대 ~1,800/회차(K-apt 1.5초 간격이라 40분이면 약 1,600콜) |
| **토요일** | naver-estate-web public_data | ~3,600 |

**위험일**:
- ~~매월 10일이 토요일 → 12,100 > 10,000~~ — **세션603 폐기.** data.go.kr 한도는 서비스(창구)별 10,000 이고(그집얼마 인계 09-27, 응답 헤더 `x-ratelimit-*` 실측), 그집얼마 토요일 실거래가는 RTMS 창구, building-info 는 K-apt 단지 창구(`AptListService4`·`AptBasisInfoServiceV5`)라 합산되지 않는다. 러너의 `skipIfDow: 6`(10일)·11일 보충 줄 삭제.
- ~~매월 10일이 월/목 → ~8,800~9,100~~ — **낡음.** building-info 실측 366회(2026-09-10 회차, `kosis-local.log`) — 전 단지 재조회가 아니라 빈 칸만 채우는 지금 구조에선 수백 회 수준. 다만 K-apt 창구는 속도 제한(0.3초 간격 33콜째부터 약 10분 04)이 있다 — 그집얼마 인계 10-01 · `collect-maintenance` 1.5초 간격 참고.
- **매월 6일 (세션92 이후)**: 지방 8개 region(강원/충북/충남/전북/전남/경북/경남/제주) 확장으로 collect-trades 최대 ~5,000회 가능. 여전히 10일보다 여유 있음 — 단 dry-run 실측 후 9,000 초과 시 `kosis-local-runner.mjs` DAY_TABLE 2분할 고려(metro 6일 / rural 20일).

### 쿼터 로깅

9개 수집기 완료 시 `recordApiQuota(collector, apiName, callCount)` → `api_quota_log` 테이블.
조회: `SELECT * FROM api_quota_daily WHERE log_date = CURRENT_DATE;`


---

## API Rate Limit 정리

| API | 수집기 | 간격 | 재시도 | 429 처리 |
|-----|--------|------|--------|---------|
| 네이버 부동산 | naver-collect.py | 5초 (`thr()` 기본값, 세션 118 IP 쿨다운 상향) | 3회 | JWT 리셋 + 5*(i+1)초 |
| 네이버 부동산 | naver-listings.mjs | 5초 | 5회 | JWT 리셋 + [10,20,40,60,120]초 |
| 네이버 분양 | naver-presale.mjs | 2초 | 3회 | [5,10,20]초 |
| 네이버 개발계획 | naver-devplan.mjs | 5초 | 3회 (429 전용 [30,60,120]초) | ⚠️ **세션 쿠키 필수**(세션516): 쿠키 없는 요청은 "Rate limit exceeded" 거짓 문구로 **즉답 429** — 진짜 rate limit 아님. `ensureNaverSession()` 이 JWT+쿠키를 한 캐시로 관리 |
| data.go.kr | molit-* | 0.4초(`REQUEST_DELAY` — 건축HUB 공용) · **K-apt 3종(목록·기본정보·관리비)은 1.5초**(`KAPT_MIN_INTERVAL_MS`, 세션589 — 0.3초면 33번째 콜부터 약 10분간 K-apt 전체가 04) | 3회 (기본) | NonRetryableError / 지수 백오프. **결과 코드가 00·03 이 아니면 `KaptResultError`**(03 = 자료 없음만 빈 결과): 01·02·04·05·99 = 3초·10초 뒤 두 번 다시 부르고 그래도 같으면 회차 중단 · 10·11 = 그 단지만 실패(연속 5건이면 중단) · 그 밖 = 즉시 중단 — 출처 그집얼마 `kapt_api.py:150-156`, `collector_runs.error_message` 머리말 `KAPT_RESULT_<코드>`. 결과 코드가 아닌 실패(재시도 소진·시간 초과·HTML·JSON 깨짐)도 실패로 세고 연속 5건이면 `KAPT_FETCH_FAIL` 로 중단(세션589 보완). **그집얼마(naver-estate-web)가 같은 열쇠로 K-apt 를 쓰는 창** = `_match-gates.mjs SIBLING_KAPT_WINDOWS_KST`(KST 06:20~08:25·12:40~15:15·21:00~23:30·매월 21일 14:50~21:00 — 출처 그집얼마 인계 2026-10-01·10-02 추가분, 확인 2026-10-02 · **임시 15:00~20:45 = 2026-10-02~10-08**(`from`/`until`) — 출처 그집얼마 세션427 회신 2026-10-02, 관리비 옛 행 재수집 일회성 약 52,605콜 "나흘 안팎", 만료 뒤 상수에서 지운다). ⚠️ **자매 레포 일정 상수는 출처·확인일을 옆에 적고, 인계를 받을 때마다 grep 해 맞춘다.** molit-units 는 시작 때와 시도 목록마다, 관리비·건물정보는 시작 때와 단지마다 창 시작 5분 전부터 멈춘다(`SIBLING_KAPT_WINDOW` — 감시 ⑮). 쿼터 기록은 던진 호출도 1회로 세고 일시 재시도로 더 나간 호출(`kaptTransientRetryCount`)을 더한다(세션589 후속). ⚠️ collect-maintenance `fetchBassInfo`·관리비 호출은 8s/1회 override(세션 451, 위 MOLIT 모듈 절) |
| Kakao Places | infra-kakao | 세마포어 5개 | fetchWithRetry | 지수 백오프 |
| DART | dart-builders | fetchWithRetry | 3회 | 지수 백오프 |
| Supabase | upsertBatch | 100ms/배치 | 3회 | (attempt+1)^2초 |

> 버스 정류장은 **외부 API 호출이 0** 이라 이 표에 없다 — 아래 절 참조(회차당 파일 1회 다운로드).
