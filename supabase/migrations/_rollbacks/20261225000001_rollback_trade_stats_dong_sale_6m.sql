-- ROLLBACK: 20261225000000_trade_stats_dong_sale_6m.sql
--
-- trade_stats.dong_sale_6m 을 지운다.
-- ⚠️ 순서(역순 — 어긋나면 다음 trade-stats 회차 upsert 가 통째로 실패한다):
--   1) 코드 되돌림(화면 · 수집기 trade-stats.mjs SCOPE_COLS 19 → 18 · _trade-scope.mjs dongSale6m)이 합쳐진 뒤
--   → 2) VIEW 되돌림(_rollbacks/20261225000003 — VIEW 가 이 칸을 읽는 동안은 DROP COLUMN 이 의존 때문에 실패한다) → 3) 이 파일.
-- 칸을 지워도 원본은 잃지 않는다(다시 칸을 만들면 다음 trade-stats 회차가 trade_deals 에서 다시 센다).

SET lock_timeout = '5s';

ALTER TABLE trade_stats
  DROP COLUMN IF EXISTS dong_sale_6m;

RESET lock_timeout;

NOTIFY pgrst, 'reload schema';
