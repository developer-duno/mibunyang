# Supabase 데이터베이스 규칙

> 스키마/마이그레이션 수정 시 반드시 이 규칙을 따를 것.

## 테이블 (목록·소유 정본 = `supabase/ownership.json` — 표 수는 그 `tables`(`absent:true` = DB 에 없는 표)를 센다 · `node scripts/audit-shared-db-ownership.mjs --print <표>`, 세션617)

> ⚠️ 개수를 단정하지 말 것 — 마이그레이션 grep 으로는 못 센다(CREATE/DROP·rename 혼재). 존재 확인은
> `sb.from('<이름>').select('*').limit(1)` 의 에러 코드로(`PGRST205` = 없음). `{count:'exact', head:true}` 는
> **없는 표에도 error=none** 을 돌려주므로 쓰지 않는다. `notification_logs` 는 **운영 DB 에 없다**(세션 548 실측 — 마이그 `20260703000000` → `20261225000004` 차례로 적용 대기, 확인 = `node scripts/check-notification-logs.mjs`).

> schema.sql은 `apartments_flat` VIEW 포함. `api_quota_daily` VIEW는 migration `20260329100000_api_quota_log.sql`에만 존재(schema.sql snapshot 미동기, 운영에는 영향 없음).



| 테이블 | 설명 | 주요 수집기 |
|--------|------|-----------|
| apartments | 미분양 핵심 데이터 + 분양정보 19컬럼 | 청약홈, naver-presale |
| prices | 분양가 이력 (시계열) | 청약홈 |
| unsold_history | 미분양 추이 (시계열) | 청약홈 |
| trades | 실거래가 (매매/전세) | collect-trades |
| trade_deals | 실거래 원문 한 건 = 한 행(매매·전세·분양권 · aptSeq·지번·법정동코드·거래일·도로명·해제일 보존). **미분양 소유 · 공개 읽기 없음**(Service write 만) · (sgg_cd, deal_month, trade_type) 열쇠별 batch_id **교체 방식**(0건 응답은 안 지움, 읽을 땐 열쇠마다 **가장 새 완성 batch** = 행 수가 `batch_rows` 와 같은 것) · 그집얼마 영향 0(그집얼마는 trades 만 읽는다) · 감시 ⑯ · 세션589 | collect-trades(같은 회차·같은 응답으로 trades 와 함께) |
| apartment_trade_links | 우리 단지 ↔ 실거래 열쇠(`trade_deals.apt_seq` 또는 분양권 열쇠 `sgg_cd\|umd_nm\|jibun\|정리이름`) · status active/hold/rejected · **미분양 소유 · 공개 읽기 없음**(Service write 만) · 월 2회 배치(collect-trade-stats.yml 안, trade-stats 바로 앞) · method jibun+name/name/manual/bundle(같은 묶음 전파) · 사람 판정 = `docs/audits/trade-link-decisions.json` · 감시 ⑰(무성공 20일·형제 명단·hold 45일 명단) · 세션590 | assign-trade-links |
| trade_stats | 거래 통계 캐시 · 시세 비교 칸 `cmp_*`·`complex_*`·`dong_fact`(세션590·609 — `complex_src` 만 VIEW 미노출) · **범위 4칸(세션661, `20261026000000`, INTEGER 만원)**: `cmp_min`·`cmp_max` = 적정가(cmp_fair_price)와 같은 거래 집합의 최저·최고 · `complex_jeonse_min`·`complex_jeonse_max` = 전세가율과 같은 전세 집합의 최저·최고 · 화면 = 카드 칩·시세 탭 상자 · 면적별 표 `complex_table`·`complex_jeonse_table` = 시세 탭 평형별 표(세션662) · 범위 칸 첫 도입 VIEW `20261026000002_view_add_range_cols.sql`(롤백 `_rollbacks/20261026000003` · 지금 VIEW 정의는 아래 apartments_flat 행) · **`dong_sale_6m`(세션 578, `20261225000000`, JSONB `{n, dong}`)** = 같은 동(bjd_code 10자리 · 읍·면은 앞 8자리로 읍·면 전체) 최근 6개월(한국 날짜로 6개월 전 달 1일부터) 매매 실거래 건수 · 0건 = 시군구 자료는 있는데 이 동만 없음, NULL = 모름 · 화면 = 시세 탭 한 줄(`DongTradeLine`) | trade-stats |
| infra | 인프라 (병원/마트/어린이집/응급의료/경찰) | infra-kakao, childcare, emergency, police |
| schools | 학교 정보 | schools-neis |
| transport | 교통 정보 | transport-tago |
| builders | 건설사 재무 | dart-builders |
| regions | 지역 통계 (인구/이동/시장지표) | population, migration, market-stats |
| complexes | 네이버 단지 정보 | naver-collect.py |
| articles | 네이버 매물 정보 | naver-collect.py |
| complex_price_history | 네이버 시세 이력 | naver-collect.py |
| consults | 상담 신청 | api/consults.js |
| site_feedback | 손님 의견 보내기(세션575) — RLS 켬·정책 0·service_role S/I/U/D 만·bigserial 시퀀스 USAGE service_role 만·1년 파기 | api/feedback.ts, purge-old-consults.mjs |
| api_quota_log | API 쿼터 사용량 추적 | recordApiQuota() |
| presale_schedule_official | 청약홈 공식 분양일정 12종 + 규제 7종 — 한 공고가 **같은 묶음(`complex_key`) 여러 행**에 붙는 건 허용(상세 API 가 묶음 단위로 읽음) · **다른 묶음**에 붙은 행은 수집기가 정리(세션630 `planNoticeReconcile`, 감시 ⑳) | collect-applyhome-detail |
| applyhome_unit_supply | 청약홈 주택형별 공급 세대수 (`source` = apt/remndr/opt) | collect-applyhome-detail, collect-applyhome-remndr |
| applyhome_cancel_respl | 청약홈 취소후재공급 경쟁률 (유형별 6종 `by_type` JSONB) | collect-applyhome-remndr |
| **dev_plans** | 개발계획·개발축 원본 (세션511 신설). `source`(naver/vworld) × `kind`(road·rail·station·jigu / industrial_complex·lh_zone). `raw` JSONB 에 원본 보존(V-WORLD 는 폴리곤 포함) | naver-devplan |
| collector_runs | 수집기 실행 이력 (`collector`·`status`·`ok_count`/`fail_count`/`skip_count`·`finished_at`) — **모니터 전체가 이 표에 의존** | recordCollectorRun() |
| applyhome_events | 청약홈 경쟁률·접수 이벤트 (알림 발송기의 이벤트 소스) | collect-applyhome |
| subscribers | 분양 알림 구독자 — 거부하면 행을 **지운다**(그집얼마 세션578 · `opt_out_at` 은 옛 표시로 남김) · 광고 문자는 `consent_source = upcoming-page-ad-v1` 이고 동의 2년 안인 행에만 | api/subscribers |
| notification_logs | 분양 알림 발송 기록(운영 DB 적용 2026-12-25) — 구독자 행이 지워지면 CASCADE · **서비스 전용**: RLS 켬·정책 0·service_role S/I/U/D + 시퀀스 | notify-subscribers |
| market_stats_history | 시장 지표 시계열 | collect-market-stats |
| monitor_alert_state | 모니터 경보 dedup 상태 | monitor-collectors |
| monitor_daily_snapshot | 모니터 일일 스냅샷 (NULL 추세 비교용) | monitor-collectors |
| permission_baseline · permission_baseline_item | 권한 지문 기준선(승인 1회 = 1행 + 항목들) — **서비스 전용**: RLS 켬·정책 0·service_role 에 SELECT·INSERT 만 | `accept_permission_baseline()` (세션569) |
| unsold_gov_list | 지자체 단지별 미분양 명단 원문 한 줄 = 한 행(대구·충남 xlsx · 경기 OpenAPI 면적대 1줄 · `raw` JSONB 원문 보존) · (source, as_of, batch_id) 별 batch 교체(행 수 = `batch_rows` 인 batch 만 완성) · 비공개 = `hidden` + `unsold_units` NULL · **서비스 전용**: RLS 켬·정책 0·service_role S/I/U/D + 시퀀스 · 그집얼마 읽기 없음 · 세션687(마이그 `20261102000000`, 설계서 `docs/superpowers/plans/2026-11-01-govlist-unsold-source.md`) | collect-unsold-govlist(PR-2) |
| bld_register_title | 건축물대장 표제부 원문 한 줄 = 한 행(건축HUB `getBrTitleInfo` 78칸 전부 `raw` JSONB — 버리는 칸 없음) · `q_key`(물은 지번 `시군구\|법정동\|대지구분\|번\|지`) 별 batch 교체(행 수 = `batch_rows` 인 batch 만 완성) · `mgmBldrgstPk` 는 22자리가 있어 글자로 · **서비스 전용**: RLS 켬·정책 0·service_role S/I/U/D + 시퀀스 · 그집얼마 읽기 없음 · 세션722(마이그 `20270105000000`, 설계서 `docs/superpowers/plans/2026-12-31-facts-only-three-lanes.md`) | collect-building-register |
| applyhome_reoffer_notices | 청약홈 추가 모집 공고 원문 한 건 = 한 행(`channel` = `remndr` 무순위·불법행위 재공급 / `optl` 임의공급 · 응답 줄 통째 `raw` JSONB — 버리는 칸 없음) · 열쇠 (channel, house_manage_no) · 짝 칸(`apartment_id`·`match_*`)은 수집기가 안 쓴다 · **서비스 전용**: RLS 켬·정책 0·service_role S/I/U/D + 시퀀스 · 그집얼마 읽기 없음 · 세션723(마이그 `20270108000000`, 설계서 `docs/superpowers/specs/2027-01-01-applyhome-reoffer-notices-design.md` §2-1) | collect-applyhome-notices(`--apply` 일 때만 — `collect-applyhome.yml` 매일 11:30) · 짝 = assign-reoffer-match(PR-3 — 아직 없음) |
| applyhome_reoffer_cmpet | 위 공고의 경쟁률 주택형 한 줄 = 한 행(두 창구 · 줄 통째 `raw`) · 열쇠 (channel, house_manage_no, house_ty) · `shortfall` = 모자란 세대수(`(△N)` 의 N · 숫자면 0 · 못 읽는 꼴이면 줄을 넣지 않음) · 공고 행이 지워지면 CASCADE · `applyhome_events`(화면 「N회」·알림 문자의 재료)와 따로 둔다 · **서비스 전용**(위와 같음) · 세션723(마이그 `20270108000000`) | collect-applyhome-notices(위와 같음) |
| **apartments_flat** (VIEW) | dedup CTE + 7개 JOIN 평탄화 + presale 19컬럼 · **세션635 다)(`20261013000000_view_one_card_bundle.sql`)부터 같은 단지 묶음을 한 장으로** — 대표 D11(id·이름·점수) · 재료 행(나머지 칸·파생표·가격) · 세대수 D7 · 묶음 미분양 · `name` 회차·안내문 떼기(`_card-title.mjs`) · 새 칸 5(`complexKey`·`memberIds`·`materialId`·`noticeName`·`aliasIds`) 맨 끝 · 되돌리기 `_rollbacks/20261013000001` · **가장 새 정의 파일 = `20261225000002_view_add_dong_sale_6m.sql`(세션 578 — 아래 20261104000000 본문 + 맨 끝 새 칸 `dongSale6m` · 187 → 188칸 · 되돌림 `_rollbacks/20261225000003` = DROP VIEW + 20261104000000 본문 + GRANT · 운영 적용 여부는 칸 수로 확인: 188 이면 적용됨)** · 그 전 **`20261104000000_view_unsold_future_asof.sql`(운영 적용 2026-11-06 세션699 — 대시보드 SQL 창 · 리허설 전체 2,546행 같음)(세션697 — 아래 000002 본문 + 존중 조건 7곳에 「기준일 <= 오늘(KST)」 · 미래 기준일 applyhome·govlist 는 만료와 같은 길 · 187칸 그대로 · 되돌림 `_rollbacks/20261104000001` = 000002 본문)** · 그 전 **`20261102000002_view_unsold_govlist.sql`(세션687 PR-1, 184 → 187칸 — 묶음 미분양 순위 0 에 지자체 명단(govlist) 유효 6개월 · 순위 0 안 기준일 새 쪽 · 청약홈 값은 공급 × 2 ≥ 명단 총분양(`unsold_listed_total`)일 때만 명단 비공개를 이김 · 끝 새 칸 `unsoldSource`·`unsoldListedHidden`·`unsoldListedAsOf` · 되돌림 `_rollbacks/20261102000003` = DROP VIEW + 표·칸·CHECK 되돌림 + 20261031000000 본문 + GRANT)** · 그 전 `20261031000000_view_card_builder.sql`(세션676 PR-C, 184칸 그대로, 되돌림 `_rollbacks/20261031000001` = 20261026000002 본문) — `name` 끝 회차·공고 종류 낱말 떼기(`_card-title.mjs cardTitle`) · `builder` = 공고 시공사(`presale_schedule_official.constructor` — 재료 행 공고 → 비오피스텔 구성원 공고, 공동이면 「대표사 외 N」, 없으면 원표 값) · 부채비율 연결 = 대표사 DART 이름(`_card-builder.mjs` 이름 사전 3칸이 VIEW 안 VALUES) · 원표 `apartments.builder`·그집얼마 영향 0 | - |
| **api_quota_daily** (VIEW) | 일별 API 쿼터 합계 | - |

> **원문 보존 표는 원문 칸 목록을 종류별로 전부 적고, 버리는 칸마다 이유를 쓴다**(세션589 검사관 C1) — 옛 표를 베끼면
> 옛 표가 버린 것도 같이 버린다. `trade_deals` 1차 판이 `trades` 를 따라 분양권 해제일(`cdealDay`)·거래구분을 버렸고,
> 나중에 넣으려면 12개월 재수집이 또 필요했다. 원문 칸 목록 = `.omc/artifacts/session589/scope/07-raw-tags.log`(깃 밖).

### apartments 추가 컬럼 그룹

| 그룹 | 컬럼 수 | 수집기 |
|------|---------|--------|
| 건축 특성 | 4 (corridor_type, heat_fuel, avg_maintenance_cost, primary_direction) | molit-building-info, naver-collect |
| 청약 경쟁률 | 3 (competition_rate, competition_supply, competition_applicants — 세션568 실측 정정, 옛 표기 supply/applicants 는 없는 칸) | collect-applyhome |
| 지번 | 3 (bjd_code, lot_main, lot_sub) | reverse-geocode |
| 에너지 | 3 (elec_usage_kwh, gas_usage_mj, energy_collected_at) | collect-building-hub (공공/상업만) |
| 분양정보 | 19 (presale_min_price ~ presale_fetched_at) | naver-presale |
| 대기질 | 1 (air_quality JSONB) | collect-air-quality |
| 치안 | 1 (crime_safety_grade SMALLINT 1~5) | collect-crime-safety |
| 미분양 출처 | 1 (unsold_source TEXT — NULL·`kosis`·`applyhome`·`hold`, CHECK + hold 면 unsold·unsold_rate NULL 제약) | collect-unsold-kosis(`kosis`) · collect-applyhome-seed(`applyhome`) · 사람(`hold` = 자료 없음 확정, backfill-unsold-source 계획 파일로만 걸고 푼다 — 수집기 둘 다 덮지 않음) — **세션568**(마이그 20260924000200) · hold **세션570**(마이그 20260924000600). 판정 규칙 정본 = `scripts/collectors/collect-unsold-kosis.mjs` `shouldSkipKosisFill`·`planUnsoldUpdates` 머리말 · **세션687**: CHECK 에 `govlist`(지자체 단지별 미분양 명단 — 숫자 또는 비공개 등재면 unsold NULL) 추가(마이그 20261102000000 — 쓰는 곳 collect-unsold-govlist(PR-2), KOSIS 존중 규칙은 PR-4) |
| 지자체 명단 | 2 (unsold_listed_as_of DATE — 명단 등재 확인 기준월 · unsold_listed_total INTEGER > 0 — 명단 총분양 Σ, govlist 행에만. 세션687, 마이그 20261102000000) | collect-unsold-govlist(PR-2). VIEW 는 노출하지 않고 순위 판정에만 쓴다(`unsoldListedAsOf` 칸은 이긴 행의 unsold_listed_as_of) — 만료 6개월 = `_shared.mjs` `GOVLIST_EXPIRY_MONTHS`(VIEW 와 시험으로 맞댐) |
| 청약홈 값 만료 | 2 (unsold_as_of DATE — applyhome=값의 공고일 · hold=보류 결정일(감시 ⑫(e) 6개월 재검토) · govlist=명단 기준월 · competition_shortfall INTEGER ≥0 — 최신 경쟁률 회차 평형별 미달 합) | collect-applyhome-seed(`unsold_as_of`) · collect-applyhome(`competition_shortfall`, 0 이면 applyhome 값 0) · collect-unsold-kosis(공고일+6개월 지나면 KOSIS 로) — **세션569 C6**(마이그 20260924000500). VIEW 미노출 |
| 묶음 열쇠 | 1 (complex_key TEXT — 같은 단지 묶음 열쇠, NULL = 아직 안 채운 새 행 · 읽는 쪽은 `COALESCE(complex_key, id)`. 세션588) | assign-complex-keys(매일 굽기 앞 단계가 전 행을 다시 계산해 바뀐 행만 고친다 · 규칙 = `_same-complex.mjs` · 예외 = `docs/audits/same-complex-exceptions.json`). 세션635 다) 부터 VIEW 가 이 칸으로 묶음을 한 장으로 낸다(`COALESCE(complex_key, id)`) |
| SGIS 행정동 | 2 (sgis_emd_cd TEXT — SGIS 행정동 코드 8자리 = 시도2+시군구3+읍면동3, 시도 코드는 SGIS 자체(세종29·전남36)라 법정동 bjd_code 와 다른 체계 · CHECK 숫자 8자리 · 색인 · sgis_mapped_at TIMESTAMPTZ — 쓴 시각. NULL = 미매핑·좌표 없음·결과 없음. 세션614, 마이그 20261008000000) | sgis-map-emd(로컬 러너 매주 화요일 · 좌표로 rgeocodewgs84 1회 · 빈칸만 채움 · 시도 불일치면 안 씀). VIEW 미노출 |
| 사용승인 | 4 (use_approved_on DATE — 건축물대장으로 확인된 사용승인일 · use_approved_src TEXT — NULL·`bldrgst`, CHECK + 날짜가 있으면 필수 · use_approved_checked_at TIMESTAMPTZ — 마지막으로 대장을 본 때 · use_approved_basis JSONB — 근거·판정. 세션722, 마이그 20270105000000) | collect-building-register — 이름·세대 수까지 맞은 단지만 날짜를 쓴다 · 동마다 날짜가 갈리면 날짜는 비우고 출처만(「확인됨」 표시) · NULL 은 「아직 확인 못 함」이지 「안 지어졌다」가 아니다 · 근거 칸 `use_approved_basis` 는 `apartments` 의 공개 읽기 정책 때문에 공개 열쇠로 읽힌다(담는 것은 건물 이름·지번·판정뿐 — 개인정보 없음이라 받아들임 · 마이그 적용 전에 운영 권한을 한 번 확인) |
| 추가 모집 공고 | 3 (reoffer_notice_count INTEGER ≥ 0 — 그 행에 짝이 된 청약홈 추가 모집 공고 수 · reoffer_last_notice_on DATE — 가장 새 공고일 · reoffer_last_shortfall INTEGER ≥ 0 — 가장 새 공고의 주택형별 모자람 합, 0 = 접수가 다 참. 세션723, 마이그 20270108000000) | assign-reoffer-unsold `--only=counts`(PR-3b — 아직 없음, 지금은 전부 NULL) · NULL 은 「아직 계산 안 함 또는 모름」이지 0 이 아니다 · VIEW 미노출 |
| 입주 예정 달 | 1 (completion TEXT — **입주 예정 달**이지 준공·사용승인 사실이 아니다. 지어졌는지는 위 「사용승인」 칸으로) | collect-applyhome-seed · naver-presale · assign-completion |

### 칸 추가 뒤 확인 (세션568)

psql 로 `ADD COLUMN` 을 적용했으면 supabase-js 로 그 칸을 **한 번 조회**해 PostgREST 스키마 캐시가 새 칸을 아는지 본다
(2026-09-24 `unsold_source` 는 적용 직후 조회·UPDATE 가 바로 됐다 — 캐시가 자동 갱신됐지만, 안 되면 `NOTIFY pgrst, 'reload schema'`).
그 다음에야 그 칸을 쓰는 스크립트(backfill·수집기)를 돌린다.

### 트리거 — `updated_at` 자동 갱신 (init 마이그 `update_updated_at()`)

- `apartments`·`infra`·`schools`·`transport`·`builders` 등에 `BEFORE UPDATE … EXECUTE FUNCTION update_updated_at()` 가 걸려 있다.
- ⚠️ **`schools` 는 세션568 부터 `BEFORE UPDATE OF nearby_schools`**(마이그 20260924000300, 2026-09-24 09:39 KST 운영 적용) — 학교 목록을 **쓸 때만** 30일 재수집 시계가 간다. 그 전엔 점수만 다시 매기는 `rescaleOnly`·어린이집 수집기(`nearby_childcare`)가 쓸 때도 시계가 초기화돼 9/23 하루에 2,654행이 몰렸다. 열 지정 트리거는 그 열이 UPDATE 의 **SET 목록에 있을 때** 발화한다(값이 실제로 바뀌었는지 무관 — PostgreSQL CREATE TRIGGER 문서, `INSERT … ON CONFLICT DO UPDATE` 도 같은 기준).
- ⚠️ 다른 표는 여전히 "어떤 칸을 고쳐도" 갱신이다. `infra` 는 **실측으로 같은 함정이 확인됐다**(2026-10-31: 3,440행 중 3,255행이 `2026-10-18T13:59:24Z` 같은 초 — 남의 일괄 UPDATE · police·childcare·emergency·air-quality·그집얼마 배치가 같은 행을 UPDATE). 그래서 `infra-kakao` 의 30일 재확인이 사실상 꺼져 있었다 → **세션681 부터 infra-kakao 시계 = `kakao_updated_at`**(마이그 20261101000000 · 이 수집기만 씀 · NULL = 잰 적 없음 · `buildFreshIds`·`selectInfraTargets` 가 이 칸을 본다). 공유 표의 `updated_at` 은 "누가 마지막에 건드렸나"일 뿐이다.

---

## 시계열 테이블 스키마

### prices (분양가 이력)
```
id SERIAL PK, apartment_id TEXT FK, area REAL, supply_area REAL,
price INTEGER (만원), pp INTEGER (평당가), house_type TEXT,
supply_count INTEGER, recorded_at DATE
UNIQUE(apartment_id, house_type, recorded_at)
인덱스: idx_prices_apartment, idx_prices_latest(apartment_id, recorded_at DESC)
```

### unsold_history (미분양 추이)
```
id SERIAL PK, apartment_id TEXT FK, base_month TEXT ("202603"),
unsold_count INTEGER, post_completion_unsold INTEGER, change INTEGER,
recorded_at DATE
UNIQUE(apartment_id, base_month)
인덱스: idx_unsold_apartment, idx_unsold_month
```

### apartments 분양정보 컬럼 (19개)
```
presale_min_price INTEGER, presale_max_price INTEGER, presale_pp INTEGER,
presale_type TEXT, presale_stage TEXT, presale_stage_code TEXT,
presale_image_url TEXT, naver_presale_no TEXT, naver_presale_seq TEXT,
presale_general_supply INTEGER, presale_buildings INTEGER,
presale_parking INTEGER, presale_inquiry TEXT, presale_features TEXT,
presale_move_in TEXT, presale_recruit_date TEXT, presale_schedule JSONB,
presale_housing_type TEXT, presale_fetched_at TIMESTAMPTZ
```

---

## 공유 DB 규칙

인스턴스 `rwdtljipvmqpazrimyns`는 **mibunyang + naver-estate-web 공유**.

### 테이블 소유권 — 정본 = `supabase/ownership.json` (세션617)

> 이 자리에 있던 손으로 쓴 소유권 표는 지웠다 — 문서 13곳에 흩어진 소유권 서술 중 16곳이 이미 틀려 있었다
> (09-22 지도가 `naver-collect.py` 를 못 세어 "칸 분리" 라고 적었지만 실제로는 같은 칸 10개를 양쪽이 쓴다).
> **표·칸 이름을 여기 다시 적지 않는다.** 설계 = `docs/superpowers/specs/2026-10-09-shared-db-ownership-registry-design.md`.

- **무엇이 들었나**: 표마다 `owner`(mibunyang·그집얼마·shared·orphan)·`readers`(그 표를 읽는 상대 레포) · 공유 표는 칸별
  묶음(`columns.key`(열쇠 — 중립)·`mibunyang`·`그집얼마`·`contested`·`orphan`·`clock`) · `writers` = 파일 → 표 → 지금 쓰는 칸(기준선) ·
  `delete_allowed` · `known_conflicts`(C1~C5 — 알려진 충돌과 해소 트랙).
- **읽는 법**: `node scripts/audit-shared-db-ownership.mjs --print <표>`(그 표 항목 + 쓰는 파일) 또는
  `node -e "console.log(require('./supabase/ownership.json').tables['<표>'])"`. 그집얼마는 raw 주소로 읽는다(약 5분 캐시).
- **바꾸는 법**: 정본을 고치는 PR → CI `shared DB ownership audit` 이 코드·새 마이그와 대조 → 합치면
  `notify-sister.yml` 이 그집얼마에 통보 이슈(`cross-repo-notice`)를 자동으로 연다. 그집얼마가 자기 파일을 등록할 때도 이 레포에 PR.
- **읽기도 계약이다.** `readers` 가 있는 표는 쓰기 주체가 우리뿐이어도 칸을 지우거나 이름을 바꾸면 상대가 깨진다 —
  CI 감사 ④ 가 새 마이그의 `DROP COLUMN`·`RENAME`·`DROP TABLE` 을 막는다. 대시보드 손 DDL 은 감시 ⑲(월요일)가 잡는다.

### 컬럼명 정규화

DB는 naver-estate-web 기준 컬럼명으로 정규화됨:

| 의도 | 실제 DB 컬럼 |
|------|-------------|
| 위도/경도 | `latitude` / `longitude` |
| 총세대수 | `total_household_count` |
| 부동산유형 | `real_estate_type_code` |
| 난방방식/연료 | `heat_method_type` / `heat_fuel_type` |

인덱스: `idx_complexes_location ON complexes(latitude, longitude)`

---

## 마이그레이션 체크리스트

⚠️ 대상 = 정본 `supabase/ownership.json` 에서 `readers` 에 `그집얼마` 가 있거나 `owner` 가 `shared`·`그집얼마` 인 표 전부
(`node scripts/audit-shared-db-ownership.mjs --print <표>` 로 확인 — 세션617). 옛 판들이 표 목록을 손으로 적었다가
두 번 틀렸다(세션556·617).

해당 테이블 변경 시:

1. 상대 프로젝트의 SELECT 쿼리 / ORM 모델 검색
2. 양쪽 CLAUDE.md에 변경 내역 기록
3. **기존 컬럼 타입 변경/삭제 금지** (컬럼 추가만)
4. CREATE INDEX 시 upsert 성능 영향 고려
5. ALTER TABLE은 트래픽 저점(KST 02:00~03:00)에 실행

---

## 보안 표준 — VIEW·함수 신규 정의 시 (세션 276 박제)

Supabase Advisor `security_definer_view`(WARN)·`function_search_path_mutable`(ERROR)를
사전 차단하려면 신규 정의 시 아래를 의무 적용:

- **VIEW**: `CREATE VIEW name WITH (security_invoker = on) AS ...` — 미명시 시 기본값
  `off`(definer)라 anon 이 RLS 우회 조회. base 테이블 RLS 정책을 조회자 권한으로 평가.
- **함수**: `CREATE FUNCTION ... LANGUAGE plpgsql SET search_path = '' AS $$ ... $$;` —
  `''` 이 Supabase 권장값(`public, pg_temp` 아님). 본문이 public 테이블/함수를 무자격
  참조하면 깨지므로 스키마 한정자(`public.foo`) 명시. `NOW()` 등 pg_catalog 내장은 무관.
- 기존 VIEW 옵션 변경은 `ALTER VIEW name SET (security_invoker = on)` — `DROP VIEW` 는
  GRANT 권한을 동반 삭제하므로 옵션만 바꿀 땐 금지.
- 마이그 적용: `20260519130000_fix_security_definer.sql` 답습 (ALTER VIEW + CREATE OR
  REPLACE FUNCTION + `NOTIFY pgrst, 'reload schema';`). 트리거는 함수 OID 참조 →
  CREATE OR REPLACE FUNCTION 만으로 재바인딩 불필요.

---

## 마이그레이션 적용 (Dashboard 수동 또는 supabase CLI 단발 적용)

`apply-migration.yml` workflow 는 폐기됨 (세션 248).

### 방법 A — supabase CLI 단발 적용 (세션 274 답습, 로컬 작업 시 권장)

> ⚠ **이 PC 는 LINKED 가 아니다**(세션690 11/04 실측 — `supabase projects list` 에 ● 없음) → 방법 A 는 못 쓰고 **방법 B(Dashboard SQL Editor)** 로 적용했다. LINKED 로 만드는 것(`supabase link --project-ref rwdtljipvmqpazrimyns`, 비밀번호 입력)은 사장님 결정.

로컬에 `supabase` CLI 가 로그인 + 프로젝트 LINKED 돼 있으면 (`supabase projects list`
에 `rwdtljipvmqpazrimyns` ● LINKED):

```bash
# 적용 직전 상태 확인
supabase db query --linked --file /tmp/precheck.sql
# 신규 마이그만 단발 적용
supabase db query --linked --file supabase/migrations/<최신>.sql
```

> ⚠️ `supabase db push` 는 **금지**. push 는 마이그 히스토리상 미적용 마이그를 *전부*
> 재시도 → 과거의 깨진 마이그(예: 공유 테이블 부재로 실패한 `20260320170000`)까지
> 다시 돌려 실패. 신규 SQL 만 `db query --file` 로 직접 적용.
> 시뮬레이션이 필요하면 SQL 을 `BEGIN; ... ROLLBACK;` 으로 감싸 적용 후 검증 → DB 변경 0.
>
> ⚠️ **새 되돌리기(rollback) 파일은 `supabase/migrations/_rollbacks/` 에 둔다** (세션566). 본 폴더에 두면 번호가
> 가장 큰 파일이 되돌리기가 되어, 위·아래의 "`<최신>.sql` 적용" 절차가 **되돌리기를 적용**한다. 본 폴더에 남은 옛
> 되돌리기 12개는 최신 번호가 아니라 당장 위험은 없다(정리 후보).

### 방법 B — Dashboard SQL Editor 수동 실행

CLI 가 없거나 사용자가 직접 적용할 때:

1. Supabase Dashboard 접속 → 좌측 SQL Editor
2. `supabase/migrations/<최신>.sql` 본문 전체 복사 → 붙여넣기
3. 마지막 줄에 `NOTIFY pgrst, 'reload schema';` 추가 (마이그에 이미 있으면 생략)
4. Run 버튼 → 결과 확인 (에러 0건 + Success 응답)
5. 후속 collector 호출로 컬럼 채움 검증

> **사장님이 직접 붙여 넣는 리허설**(세션699): SQL 창은 마지막 문장 결과만 보여 줘 `BEGIN; … 탐침 …; ROLLBACK;` 의 탐침 값이 안 보인다 → 마이그 본문을 `DO $r$ … BEGIN <전 탐침>; EXECUTE $view$<본문 — 끝 세미콜론 뺌>$view$; <뒤 탐침>; RAISE EXCEPTION 'REHEARSAL_OK …%…', <값들>; END $r$;` 로 감싸 **일부러 낸 오류 문구에 측정값을 담는다**(오류라 전부 되돌림 보장 · 빨간 결과가 정상). 탐침 = 전후 행 해시 `md5(string_agg(f::text, '|' ORDER BY f::text))` · 칸 수 · `reloptions` · 바뀐 조건 글자 수(`pg_get_viewdef`). 예 = 이 PC `.omc/artifacts/session699/rehearsal.sql`(+ 만든 스크립트 `build_rehearsal.py`). 사장님 클립보드에 넣기 = PowerShell `Set-Clipboard -Value (Get-Content -Raw -Encoding UTF8 <파일>)`.

> **Claude 가 크롬 확장으로 이 화면을 조종할 때**(세션677 리허설·운영 적용 — 사장님 로그인 1회 뒤): ① `DROP` 같은 파괴 명령은 「Potential issue detected」 확인 창이 뜬다 → 창 안 「Run query」 단추를 눌러야 실행되고, 창이 뜬 채 다른 키를 치면 대시보드 단축키로 엉뚱한 화면으로 넘어간다 ② 결과 칸 값은 내려받기 대신 **칸 클릭 + ctrl+c → PowerShell `Get-Clipboard` 로 UTF-8 파일**에 받는다(132KB JSON 도 됨 · 콘솔 표시가 깨져 보여도 파일은 정상) ③ 끝나면 연 탭을 닫는다(닫기가 응답 없으면 사장님께) ④ (세션681 운영 적용) SQL 은 글자 입력 대신 `javascript_tool` 로 `monaco.editor.getModels()[0].setValue(sql)` 로 넣고 `find` 로 「Run」 단추를 찾아 클릭 → 3~4초 뒤 `get_page_text` 로 결과 표 글자를 읽는다(리허설 `BEGIN; … ROLLBACK;` 도 같은 길 · 긴 SQL 을 타이핑하면 자동완성이 끼어든다).

### 방법 C — Supabase MCP(`execute_sql`) — **사전 승인된 SQL 한 건**을 사장님이 자리에 없을 때 (세션653 2026-10-21 실사용)

사장님 휴대폰에서 OAuth 승인 한 번이면 이 대화의 Claude 가 SQL 을 직접 넣을 수 있다(VIEW 새 정의 25KB 를 이 길로 적용했다). **무인 쓰기 길이 아니다** — 검사관·리허설·사장님 승인을 이미 거친 **그 파일 하나**만, 되돌리기 SQL(`_rollbacks/…`)이 준비된 상태에서, 적용 뒤 권한 지문(`perm-baseline.mjs` 미리보기)까지 본다.
1. `authenticate` 도구 → 링크를 사장님께 → 조직 developer-duno's Org 선택 → Authorize → "페이지를 열 수 없음" 화면의 `http://localhost:<port>/callback?code=…` 주소 전체를 받아 `complete_authentication`.
   ⚠️ 첫 링크는 사장님이 붙여 넣기까지 걸린 시간에 **대기가 끝나 "진행 중인 흐름 없음"** 이 날 수 있다 — 새 링크를 만들어 **바로** 받는다(code 는 1회용). 연결은 이 대화 안에서만 유효, 끊기는 Supabase 계정 설정.
   ⚠️ 링크가 `{"message":"Unrecognized client_id"}` 를 내면 지난 등록이 낡은 것 — `authenticate` 를 다시 불러도 같은 링크만 나온다(세션699 11/06) → 사장님 `/mcp` 에서 supabase 재로그인(처방은 아직 미시험) 또는 방법 B(세션699 는 B 로 적용).
2. `list_projects` 로 **`rwdtljipvmqpazrimyns`(이름 naver-estate)** 를 확인한 뒤에만 `execute_sql(project_id=…)` — 같은 조직에 `sangga` 가 있다.
3. 적용 전 읽기 탐침 1회(칸 수·`reloptions`·행 수)로 도구 자체를 검증 → 파일 본문 그대로(`SET lock_timeout` 포함, 여러 문장 한 번에 됨) → 적용 뒤 같은 탐침 + PostgREST 경로(supabase-js `select("*")`) 재확인(스키마 캐시).
4. 이 길로 하는 **운영 쓰기도 전이표 승인·사본은 그대로**(data-changing-run-approval). `apply_migration` 은 쓰지 않는다(마이그 히스토리 표를 안 쓰는 레포 — `db push` 금지와 같은 이유).

### 공유 DB 컨텍스트

mibunyang ↔ naver-estate-web 공유 instance `rwdtljipvmqpazrimyns`. 어느 프로젝트
컨텍스트로 진입해도 동일 적용. 마이그 본문에 RLS/공용 테이블 영향 있으면 위 "공유 DB
규칙" 절 사전 확인 의무. 공용 테이블(정본 `owner: shared` 중 그집얼마가 RLS 를 만든 표) 의
RLS·정책은 **naver-estate-web 소유** (`V007`/`V001` 마이그) — mibunyang 에서 정책
생성 금지.

⚠️ **2026-06-02 (naver V031): 공유 4테이블(articles/complexes/trades/
complex_price_history) anon·authenticated SELECT 가 차단됨.** 외부가 공개 anon key 로
매물 전량을 긁어 공유 Supabase micro 인스턴스 RAM 을 압박(PostgREST 부하 1위 실증)한 것 +
B2B 모델 유출 봉합. mibunyang 은 공유 테이블을 **service_role(`SUPABASE_SERVICE_KEY`)
단독**으로만 접근하므로 영향 0 (collector `_shared.mjs` 확인). 혹 mibunyang 브라우저/anon
경로로 이 4테이블을 읽으려 하면 42501 로 막힘 — service_role 경유로 전환할 것. 차단 원본 =
naver-estate-web `backend/db/migrations/V031__revoke_anon_shared_tables.sql`.

⚠️ **이 DB 의 anon key 는 공개돼 있다 (세션566, 2026-09-23 실측).** 자매 그집얼마.com 로그인 화면 JS 에
실려 있다(그집얼마 로그인이 이 DB 의 Supabase Auth 를 쓴다). 그래서 **anon·authenticated 대상 정책은 전부
인터넷에 열린 것**으로 본다 — 새 표에 anon 쓰기 정책을 두지 말고, 쓰기는 API(service key) 경유로.
**새 표 마이그는 RLS 만으로 두지 않는다**: Supabase 는 public 새 표에 anon·authenticated 전권한을 기본으로 준다 →
`site_feedback`(`20260925000000`)·`trade_deals`(`20261003000000`) 꼴로 표·시퀀스 권한을 PUBLIC·anon·authenticated·service_role 에서
회수한 뒤 service_role 에 필요한 것만 다시 GRANT + 자체검사 DO 블록. 적용 뒤 권한 지문 기준선 재승인(`scripts/perm-baseline.mjs --make-expect` → `--accept --expect-file`).
**VIEW `apartments_flat` 에 칸을 붙이면 그날 밤 공개 자료에 실린다** — 매일 굽기(`collect-data.mjs --from-supabase-only`)가 VIEW 를
anon 키로 `select("*")` 해 `public/data/*.json` 에 쓴다. 화면·점수가 아직 안 쓰는 칸(예: `trade_stats` 새 칸 jsonb)은 VIEW 에 붙이지 않고,
읽기 시작하는 PR 에서 붙인다(세션590 시세 범위 좁히기 계획서 B1).
같은 날 보안 고문 경고 3건을 닫았다: `consults`·`subscribers` anon INSERT `true` 정책 삭제(우리 API 는
두 표 모두 service key 로 넣는다) · `pg_trgm` → `extensions` 스키마(자매 검색 색인
`idx_apartments_name_trgm` 은 그대로 동작 — 자매는 ILIKE 만 쓴다). 마이그 = `20260923000000~03`.

- **RLS 는 행만 막는다 — 칸은 GRANT 로.** "자기 행 수정" 정책이 있는 표에 권한 칸(role·status·결제·email)이 있으면
  칸 권한을 거둔다(그집얼마 `user_profiles` 실사고 → 그집얼마 V062). 정적 가드 = `scripts/_rls-anon-write-policy.test.mjs` —
  항상 참 쓰기 정책(로그인만 하면 참인 조건 포함)을 막고, **로그인 사용자·익명 쓰기 정책은 칸 권한을 확인한 뒤
  `CLIENT_WRITE_ALLOWLIST` 에 적어야 통과**한다(지금 0건).
- **SQL 함수에 `SET search_path` 를 붙이면 인라인이 꺼진다** — 행마다 불리는 헬퍼는 느려진다(그상가얼마 실측: 층대 가격
  함수 약 2배 · 검색 키 함수는 측정 잡음 ±25% 안에서 느려짐 → 둘 다 되돌림).
  보안 고문 경고를 없애기 전에 그 함수가 쓰이는 쿼리의 **전후 속도**를 잰다(결과 동일 검사만으로는 못 잡는다).
- **운영 표 4개(`collector_runs`·`api_quota_log`·`monitor_alert_state`·`monitor_daily_snapshot`)는 공개 열쇠로 못 읽는다**
  (세션567, 2026-09-24 적용 — `20260924000000` · anon 탐침 42501). 이 표는 **서비스 열쇠로만** 읽는다 —
  관리자 "수집기 상태" API 도 `getMibuyangSupabase()` 로 옮겼다(#588). 새 운영 표를 만들면 `"Public read"` 를 두지 않는다.
- **Supabase 는 public 표 전부에 anon·authenticated 권한(GRANT)을 기본으로 준다 — 실제 차단은 RLS 정책.**
  그래서 "권한이 있나"만 보는 감사는 거의 모든 표를 잡는다(세션567 감시 ⑩ 첫 실측 R1 280건). 판정은
  **권한 + 그 쓰기를 여는 정책**의 조합으로. 거의 모든 표의 `"Service write" FOR ALL`(roles = {public}) 정책은
  qual 이 정확히 `(auth.role() = 'service_role'::text)` 라 서비스 전용이다 — 부분 일치(`LIKE '%service_role%'`)로
  빼면 `… OR true` 같은 위험한 정책도 빠진다.

### SQL 적용·시험 (세션567 — 단위 시험·검사관이 놓친 오류 3개를 이것만 잡았다)

- **합치기 전 되돌림 시험 1회**(새 함수·권한/RLS 마이그): `\set ON_ERROR_STOP on` · `SET lock_timeout='2s';` ·
  `SET statement_timeout='30s';` · `BEGIN;` · `\i <파일>` · `SELECT <새 함수>();` · `ROLLBACK;` 뒤
  `to_regprocedure('<함수>()') is not null` = false(흔적 0) 확인. ⚠️ DROP POLICY·REVOKE 는 가장 강한 잠금(ACCESS EXCLUSIVE)을
  걸어 **잠금을 기다리는 동안 손님 조회도 막힌다** — `lock_timeout` 을 빼지 않는다. 트랜잭션 밖 동작(CONCURRENTLY 등)은 이 시험으로 못 본다.
  **생성은 되는데 호출할 때만 터지는 오류**가 있다(`aclexplode` 에 빈 0차원 배열 → "ACL arrays must be one-dimensional").
- **적용**: 파일에 BEGIN/COMMIT 이 없으면 `psql -X -v ON_ERROR_STOP=1 --single-transaction -f <파일>` — 끝의
  자체검사(`DO $$ … RAISE EXCEPTION $$`)가 실패하면 **전부 취소**된다(세션567 에 세 번 이렇게 멈췄고 흔적 0).
- `search_path = ''` 함수에서 **스키마를 붙이면 안 되는 것** = COALESCE·NULLIF·GREATEST·LEAST·CASE(문법 요소 —
  `pg_catalog.coalesce(` 는 "function does not exist"). 일반 함수는 붙여도 되고 안 붙여도 된다(pg_catalog 는 항상 먼저 검색 — PostgreSQL 문서 ddl-schemas).
- 자체검사는 **실제 DB 의 정책 모양**으로 시험한다(회수 마이그 첫 판이 서비스 전용 정책까지 "공개 정책 잔존"으로 잡아 취소됐다).
- 접속: 이 저장소엔 DB 접속 문자열이 없다. psql 경로(자매 backend `.env`)는 **사장님 명시 지시 때만** — 아니면
  위 되돌림 시험 SQL 을 사장님께 드려 Dashboard SQL Editor 에서 돌린다(ROLLBACK 이 있어 무해).
- 점검 함수 `public.audit_db_permissions()`(감시 ⑩ 재료, service_role 만 실행) — 주 1회 월요일 감시가 서비스 열쇠로 부른다.
- 권한 지문(세션569, 마이그 `20260924000400` · 되돌리기 `_rollbacks/20260924000401`): `permission_fingerprint()` = 권한 정의 전체 지문 ·
  `permission_drift_snapshot()` = 최신 기준선 대비 차이 · `accept_permission_baseline(p_expected_hash, p_note)` = 미리보기 해시와 같을 때만
  기준선 저장(다르면 `hash mismatch`) · `audit_db_permissions()` 는 같은 마이그로 교체(뷰 `security_invoker` 해석 수정 · 칸 단위 조회 권한).
  네 함수 모두 service_role 만 실행. 의도한 권한 변경 뒤 기준선 갱신 = `node scripts/perm-baseline.mjs`(미리보기 → 사장님 승인 → accept).

⚠️ **컴퓨트 한계 — Micro 인스턴스 hang (세션 460, 2026-06-29).** 공유 인스턴스(`t4g.micro`,
RAM 1GB)가 mibunyang + naver-estate-web 양쪽 collector + Vercel 동시 부하에서 일시 hang →
Cloudflare **522** 응답(약 2.5h). 진단 순서: ① status.supabase.com (전체 장애 여부) ② GitHub
Actions 같은 DB 읽는 워크플로(daily-deploy 등) 동반 실패 여부 ③ 대시보드 STATUS/CPU/RAM —
**전부 0% + Unhealthy = 인스턴스 hang**(디스크 초과 아님, Pro 플랜이라 무료티어 한도도 아님).
즉시 대응 = 대시보드 **Restart**(👤). 근본 해소 = 컴퓨트 **Micro→Small**(RAM 2GB, Pro 크레딧
적용 후 순 +$5/월) — 비용 공유라 협의 필요, 새벽 수집(KST 03~05:30) 피해 낮에 업그레이드.
DB 행수·연결수 등 휘발성 수치는 본문에 두지 않음(대시보드 Reports 실측).

### 사고 답습 (세션 245 → 247)

세션 245 가 `apply-migration.yml` workflow_dispatch run 25797316590 "success" 결과만 보고 "DDL 적용 완료" 박제 → 세션 247 수집 시점에 PG 42703 `column does not exist` 발견. 워크플로 본문 grep 결과 **실제 SQL 실행 0건**. `.claude/rules/workflow-name-hallucination.md` 룰 참조.
