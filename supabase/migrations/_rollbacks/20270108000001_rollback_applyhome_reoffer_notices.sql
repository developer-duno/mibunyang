-- ROLLBACK: 20270108000000_applyhome_reoffer_notices.sql (세션723 PR-1 — 추가 모집 공고 · 경쟁률 원문 표 · apartments 추가 모집 칸 셋)
--
-- ⚠️ 굽기(collect-data.mjs)가 새 칸을 읽기 시작한 뒤(PR-3b 부터)에는 **그 PR 을 먼저 되돌린다** — 안 그러면 없는 칸을 읽다 굽기가 실패한다.
-- ⚠️ 이 마이그 **뒤에** apartments_flat VIEW 를 한 번이라도 다시 만들었으면(새 칸을 안 읽는 VIEW 라도 — 안쪽 SELECT * 가 새 칸을 쥔다)
--    이 파일의 DROP COLUMN 이 2BP01(다른 객체가 의존)로 막힌다. VIEW 를 옛 본문으로 다시 만드는 것만으로는 안 풀린다(그 SELECT * 가 또 쥔다)
--    → DROP VIEW → 칸 삭제 → VIEW 재생성 + GRANT 를 **한 트랜잭션**으로 묶는다(본보기 = _rollbacks/20261102000003 머리말).
-- ⚠️ 두 표에 행이 하나라도 있으면 멈춘다 — 공고 원문·짝을 지우기 전에 사본을 뜬다(그 뒤 표를 비우고 다시 실행).
--    비우기 = DELETE FROM public.applyhome_reoffer_notices 한 번(경쟁률도 CASCADE 로 함께 지워진다). 이 표만 TRUNCATE 하면 FK 때문에 거절된다.
-- ⚠️ apartments 에 reoffer_* 값이 하나라도 있으면 멈춘다 — DROP COLUMN 으로 사라진다. 먼저 사본
--    (select id, reoffer_notice_count, reoffer_last_notice_on, reoffer_last_shortfall … where 셋 중 하나라도 not null)을 파일로 뜨고 그 칸을 비운다.
-- 수집기(collect-applyhome-notices.mjs)·짝 도구가 이미 매일 돌고 있으면 표가 없어 실패한다(PGRST205) — 그 단계를 되돌리는 PR 과 함께.
-- 적용: psql 또는 Dashboard SQL Editor(아래 BEGIN … COMMIT 이 한 덩어리).
-- 되돌린 뒤 권한 지문이 바뀐다 → node scripts/perm-baseline.mjs 미리보기 → 사장님 승인 → 기준선 재승인.

SET lock_timeout = '5s';
SET statement_timeout = '30s';
BEGIN;

DO $$
DECLARE
  t        text;
  c        text;
  has_rows boolean;
BEGIN
  -- 세기 전에 잠근다 — 넣는 쪽이 확정하기 직전이면 0행으로 보고 지우게 된다. 차례는 넣는 쪽(경쟁률 → 공고 → 단지)과 같게.
  -- lock_timeout(위 5초)을 넘기면 전부 취소 — 잠시 뒤 다시 돌린다.
  -- 이 마이그의 적용(두 번째 적용 포함)·단지 지우기와 겹치면 `deadlock detected` 가 날 수 있다 — 진 쪽이 전부 취소된 것이니 다시 돌린다(겹치지 않게).
  FOREACH t IN ARRAY ARRAY['public.applyhome_reoffer_cmpet', 'public.applyhome_reoffer_notices', 'public.apartments'] LOOP
    IF pg_catalog.to_regclass(t) IS NOT NULL THEN
      EXECUTE pg_catalog.format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE', t);
    END IF;
  END LOOP;
  -- 표·칸이 이미 없으면(두 번째 실행) 건너뛴다 — 정적 SELECT 는 없는 표·칸에서 계획 단계에 실패하므로 EXECUTE 로
  FOREACH t IN ARRAY ARRAY['public.applyhome_reoffer_cmpet', 'public.applyhome_reoffer_notices'] LOOP
    IF pg_catalog.to_regclass(t) IS NOT NULL THEN
      EXECUTE pg_catalog.format('SELECT EXISTS (SELECT 1 FROM %s)', t) INTO has_rows;
      IF has_rows THEN
        RAISE EXCEPTION 'rollback applyhome_reoffer: % has rows — copy them out first (공고 원문 사본)', t;
      END IF;
    END IF;
  END LOOP;
  -- 새 칸은 하나씩 본다 — 일부만 남은 DB 에서도 값이 있으면 멈추고, 없으면 끝까지 되돌린다
  FOREACH c IN ARRAY ARRAY['reoffer_notice_count', 'reoffer_last_notice_on', 'reoffer_last_shortfall'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'apartments' AND column_name = c) THEN
      EXECUTE pg_catalog.format('SELECT EXISTS (SELECT 1 FROM public.apartments WHERE %I IS NOT NULL)', c) INTO has_rows;
      IF has_rows THEN
        RAISE EXCEPTION 'rollback applyhome_reoffer: apartments.% has values — copy them out and clear first (사본)', c;
      END IF;
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.apartments DROP CONSTRAINT IF EXISTS apartments_reoffer_last_shortfall_check;
ALTER TABLE public.apartments DROP CONSTRAINT IF EXISTS apartments_reoffer_notice_count_check;
ALTER TABLE public.apartments DROP COLUMN IF EXISTS reoffer_last_shortfall;
ALTER TABLE public.apartments DROP COLUMN IF EXISTS reoffer_last_notice_on;
ALTER TABLE public.apartments DROP COLUMN IF EXISTS reoffer_notice_count;

DROP TABLE IF EXISTS public.applyhome_reoffer_cmpet;     -- 자식 먼저(FK)
DROP TABLE IF EXISTS public.applyhome_reoffer_notices;   -- 색인·시퀀스·FK 는 표와 함께 지워진다

COMMIT;
RESET statement_timeout;
RESET lock_timeout;

NOTIFY pgrst, 'reload schema';
