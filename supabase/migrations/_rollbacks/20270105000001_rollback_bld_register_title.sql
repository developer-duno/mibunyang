-- ROLLBACK: 20270105000000_bld_register_title.sql (세션722 PR-A — 건축물대장 원문 표 · apartments 사용승인 칸 넷)
--
-- ⚠️ 이 파일은 **새 칸을 읽는 VIEW 마이그를 적용하지 않았을 때만** 쓴다. VIEW 가 새 칸을 쥐고 있으면(안쪽 SELECT * 포함) 여기의
--    DROP COLUMN 이 2BP01(다른 객체가 의존)로 막힌다 — 그때는 그 VIEW 의 되돌림을 먼저 실행한다.
-- ⚠️ bld_register_title 에 행이 하나라도 있으면 멈춘다 — 대장 원문을 지우기 전에 사본을 뜬다(그 뒤 표를 비우고 다시 실행).
-- ⚠️ apartments 에 use_approved_* 값이 하나라도 있으면 멈춘다 — DROP COLUMN 으로 사라진다. 먼저 사본
--    (select id, use_approved_on, use_approved_src, use_approved_checked_at, use_approved_basis … where 넷 중 하나라도 not null)을 파일로 뜨고 그 칸을 비운다.
-- 수집기(collect-building-register.mjs)가 이미 러너에 올라 있으면 표가 없어 첫 쓰기에서 실패한다(PGRST205) — 수집기를 되돌리는 PR 과 함께.
-- 적용: psql 또는 Dashboard SQL Editor(아래 BEGIN … COMMIT 이 한 덩어리).
-- 되돌린 뒤 권한 지문이 바뀐다 → node scripts/perm-baseline.mjs 미리보기 → 사장님 승인 → 기준선 재승인.

SET lock_timeout = '5s';
SET statement_timeout = '30s';
BEGIN;

DO $$
DECLARE
  has_rows boolean;
BEGIN
  -- 표·칸이 이미 없으면(두 번째 실행) 건너뛴다 — 정적 SELECT 는 없는 표·칸에서 계획 단계에 실패하므로 EXECUTE 로
  IF pg_catalog.to_regclass('public.bld_register_title') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.bld_register_title)' INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION 'rollback bld_register_title: bld_register_title has rows — copy them out first (대장 원문 사본)';
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'apartments' AND column_name = 'use_approved_on') THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.apartments WHERE use_approved_on IS NOT NULL OR use_approved_src IS NOT NULL OR use_approved_checked_at IS NOT NULL OR use_approved_basis IS NOT NULL)' INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION 'rollback bld_register_title: apartments has use_approved_* values — copy them out and clear first (사본)';
    END IF;
  END IF;
END $$;

ALTER TABLE public.apartments DROP CONSTRAINT IF EXISTS apartments_use_approved_on_src_check;
ALTER TABLE public.apartments DROP CONSTRAINT IF EXISTS apartments_use_approved_src_check;
ALTER TABLE public.apartments DROP COLUMN IF EXISTS use_approved_basis;
ALTER TABLE public.apartments DROP COLUMN IF EXISTS use_approved_checked_at;
ALTER TABLE public.apartments DROP COLUMN IF EXISTS use_approved_src;
ALTER TABLE public.apartments DROP COLUMN IF EXISTS use_approved_on;

DROP TABLE IF EXISTS public.bld_register_title;   -- 색인·시퀀스·FK 는 표와 함께 지워진다

COMMIT;
RESET statement_timeout;
RESET lock_timeout;

NOTIFY pgrst, 'reload schema';
