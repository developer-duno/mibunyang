-- trade_stats.dong_sale_6m — 같은 동(읍·면은 읍·면 전체) 최근 6개월 아파트 매매 실거래 건수 (세션 578)
--
-- 배경: 상세 창 시세 탭의 「네이버 매물 현황」 줄은 네이버 옛 주소가 닫혀(2026-12-23) 새로 채워지지 않는다.
--   👤 결정 2026-12-25 「동네 실거래 수로 바꾸기」 — 우리가 이미 모으는 국토부 실거래(trade_deals)로 센다.
--   값 = scripts/collectors/_trade-scope.mjs dongSale6m:
--     {"n": 53, "dong": "장안동"} — n = 해제 안 된 매매 건수(면적·연식 거르지 않음 · 한국 날짜로 6개월 전 달의 1일부터).
--       동은 같은 법정동(bjd_code 10자리), 읍·면은 읍·면 전체(앞 8자리 — 거래는 리 단위로 온다) ·
--       dong = 가장 최근 거래의 동 이름(읍·면은 첫 낱말 · 없으면 null)
--     {"n": 0, …} — 그 시군구 매매 자료는 있는데 이 동만 0건(화면 「신고된 거래 없음」)
--     NULL — 모름(시군구 매매 자료 없음 · 그 시군구 매매의 어느 달이 덜 받아짐 · 법정동코드가 10자리가 아님) → 화면이 줄을 안 그린다
--   점수 계산은 이 칸을 읽지 않는다.
--
-- 채우는 주체: scripts/collectors/trade-stats.mjs (SCOPE_COLS 19개 중 하나).
--
-- ⚠️ 공유 DB: trade_stats 는 이 프로젝트 소유 표, 그집얼마가 칸을 하나씩 적어 읽는다(supabase/ownership.json).
--   칸 추가는 그쪽 조회를 깨지 않는다. 있던 칸·자료·타입·순서는 바꾸지 않는다.
--   권한: 기존 표에 칸 추가 → 표 권한을 그대로 따른다(GRANT 불필요 · 권한 기준선 영향 0).
--
-- ⚠️ 순서: 이 마이그 → VIEW 마이그(20261225000002) → 코드 합치기 → 수집기 1회(collect-trade-stats.yml) → 화면 자료 굽기.
--   칸 없이 코드가 먼저 돌면 trade-stats upsert 전체가 실패한다(PGRST204 — 없는 칸).
--   적용은 메인 세션이 supabase CLI 「supabase db query --linked --file」 단발로(db push 금지). 작업반은 실행하지 않는다.
--   ADD COLUMN(기본값 없음, NULL 허용)은 표를 다시 쓰지 않지만 잠금은 잠깐 필요하다 → lock_timeout 을 건다.
--
-- 적용 확인 쿼리(기대: 1행 · jsonb · YES · column_default 빈칸):
--   SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'trade_stats' AND column_name = 'dong_sale_6m';
--
-- ROLLBACK: _rollbacks/20261225000001_rollback_trade_stats_dong_sale_6m.sql

SET lock_timeout = '5s';

ALTER TABLE trade_stats
  ADD COLUMN IF NOT EXISTS dong_sale_6m JSONB;

COMMENT ON COLUMN trade_stats.dong_sale_6m IS
  '같은 동(읍·면은 읍·면 전체) 최근 6개월(한국 날짜로 6개월 전 달 1일부터) 아파트 매매 실거래 건수와 그 이름 {n, dong}. 동은 bjd_code 10자리, 읍·면은 앞 8자리로 묶는다. 해제 제외 · 면적·연식 거르지 않음. n=0 은 시군구 자료가 있는데 이 동만 없음, NULL 은 모름(자료 없음·덜 받음·법정동코드 없음). scripts/collectors/_trade-scope.mjs dongSale6m (세션 578)';

RESET lock_timeout;

NOTIFY pgrst, 'reload schema';
