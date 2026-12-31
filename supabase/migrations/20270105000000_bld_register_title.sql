-- 건축물대장 표제부 원문 표 + apartments 「사용승인」 칸 넷 — PR-A 「건축물대장 그릇」 DB (세션722 · 설계서 docs/superpowers/plans/2026-12-31-facts-only-three-lanes.md §3-1·§3-2)
--
-- 무엇:
--   ① 새 표 bld_register_title — 건축물대장 표제부(국토교통부 건축HUB getBrTitleInfo) **원문 한 줄 = 한 행**.
--      응답 한 줄의 78칸 전부를 raw JSONB 에 넣고(버리는 칸 없음 — 원문 보존 규칙 supabase/CLAUDE.md), 게이트·판정에 쓰는 칸만 따로 뽑아 둔다.
--      조회 한 번(지번 하나, 여러 쪽이면 끝까지) = batch 하나. 새 batch 를 다 넣고 행 수 = batch_rows 로 완성을 확인한 뒤 옛 batch 를
--      지운다(unsold_gov_list 꼴) — 읽는 쪽은 그 열쇠(q_key)의 가장 새 완성 batch 만.
--   ② apartments 새 칸 4(전부 NULL 허용 · 기본값 없음):
--      use_approved_on DATE               = 대장으로 확인된 사용승인일(저장 게이트를 다 지난 단지만)
--      use_approved_src TEXT              = 'bldrgst' 하나 — 「대장으로 사용승인이 확인됨」 표시(동마다 날짜가 갈려 날짜를 비운 행에도 쓴다)
--      use_approved_checked_at TIMESTAMPTZ = 마지막으로 대장을 본 때(줄 없음·안 맞음도 — 다시 볼 간격을 잰다)
--      use_approved_basis JSONB           = 맞춰 본 근거와 판정
--   completion 은 그대로 둔다(뜻 = 입주 예정 달 — 「지어졌다」의 증거가 아니다).
--
-- 쓰는 곳: scripts/collectors/collect-building-register.mjs 만. 이 마이그 시점에는 러너에 올라 있지 않다 — 표는 빈 채로, 새 칸은 전부 NULL 로 시작한다.
-- 보안: 이 DB 의 anon key 는 공개돼 있다(supabase/CLAUDE.md) → RLS 켬·정책 0, anon·authenticated 권한 전부 회수,
--   service_role 에 SELECT·INSERT·UPDATE·DELETE + 시퀀스 USAGE·SELECT 만 다시 준다(unsold_gov_list 꼴).
--   ⚠️ 2026-10-30 부터 Supabase 는 새 public 표에 기본 권한을 주지 않는다 — 그래서 GRANT 를 빠뜨리면 service_role 도 못 쓴다.
--   원문 표와 달리 apartments 에 붙는 새 칸 넷은 그 표의 공개 읽기 정책을 그대로 따른다 — 근거 칸 use_approved_basis 도 공개 열쇠로 읽힌다.
--   담는 것은 건물 이름·지번·판정뿐(개인정보 없음)이라 받아들인다. 적용 전에 운영 권한을 한 번 확인한다:
--     SELECT policyname, roles, cmd, qual FROM pg_policies WHERE tablename = 'apartments';
-- 공유 DB: apartments 는 그집얼마가 읽는 표(ownership.json tables.apartments readers 그집얼마) — 칸 **추가**만(기존 칸·값 의미 불변).
--   정본(ownership.json) PR 로 notify-sister 통보.
-- 적용 순서: 이 파일 하나(VIEW 는 뒤 PR). 적용 시각은 KST 02~03시(apartments ALTER — 굽기·증분 수집·네이버 러너를 피한다).
--   적용: psql --single-transaction(파일 안에 BEGIN/COMMIT 없음) 또는 Dashboard SQL Editor — 끝의 자체검사가 어긋나면 전부 취소. `db push` 금지.
--   적용 뒤: supabase-js(service_role)로 apartments select("use_approved_on, use_approved_src, use_approved_checked_at, use_approved_basis").limit(1) 1회 ·
--   bld_register_title select("*").limit(1) 1회(PGRST205 아님) · node scripts/perm-baseline.mjs 미리보기 → 사장님 승인 → 기준선 재승인.
--
-- 적용 확인:
--   SELECT column_name, data_type FROM information_schema.columns WHERE table_name='apartments' AND column_name LIKE 'use\_approved\_%';
--     (기대: use_approved_on date · use_approved_src text · use_approved_checked_at timestamp with time zone · use_approved_basis jsonb)
--   SELECT relrowsecurity FROM pg_class WHERE relname='bld_register_title';   (기대: t)
--
-- ROLLBACK: _rollbacks/20270105000001_rollback_bld_register_title.sql

SET lock_timeout = '5s';
SET statement_timeout = '30s';

-- ── ① 새 표 ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bld_register_title (
  id              bigserial   PRIMARY KEY,
  batch_id        text        NOT NULL,          -- 조회 한 번(같은 지번 재조회 교체의 열쇠)
  row_no          integer     NOT NULL,          -- 그 batch 안 원문 줄 번호(쪽을 이어 1부터)
  batch_rows      integer     NOT NULL CHECK (batch_rows > 0),   -- 그 batch 가 넣으려던 행 수 — 실제 행 수가 같아야 완성
  q_key           text        NOT NULL,          -- 우리가 물은 열쇠 = 시군구|법정동|대지구분|번|지
  q_sigungu_cd    text        NOT NULL,          -- 시군구 코드 5자리
  q_bjdong_cd     text        NOT NULL,          -- 법정동 코드 5자리
  q_plat_gb_cd    text        NOT NULL,          -- 0 대지(수집기는 0 으로만 부른다) · 1 산 · 2 블록
  q_bun           text        NOT NULL,          -- 본번 4자리(0 채움)
  q_ji            text        NOT NULL,          -- 부번 4자리(0 채움)
  q_lot_src       text        NOT NULL CHECK (q_lot_src IN ('apartments', 'trade_deals', 'govlist')),   -- 물은 지번의 출처
  apartment_id    text        REFERENCES public.apartments(id) ON DELETE SET NULL,   -- 누구 때문에 물었나 — 단지가 지워져도 원문 행은 남긴다
  raw             jsonb       NOT NULL,          -- 응답 한 줄의 칸 전부(버리는 칸 없음)
  mgm_bldrgst_pk  text,                          -- 관리건축물대장PK(22자리가 있어 글자로)
  bld_nm          text,                          -- 건물명
  dong_nm         text,                          -- 동명칭
  main_atch_gb    text,                          -- 주부속구분(주건축물·부속건축물)
  regstr_kind     text,                          -- 대장종류(표제부·일반건축물)
  main_purps      text,                          -- 주용도
  etc_purps       text,                          -- 기타용도
  hhld_cnt        integer     CHECK (hhld_cnt IS NULL OR hhld_cnt >= 0),   -- 세대수
  use_apr_day     date,                          -- 사용승인일(원문이 8자리 날짜가 아니면 NULL — 원문은 raw 에)
  plat_plc        text,                          -- 대지위치
  new_plat_plc    text,                          -- 도로명대지위치
  fetched_at      timestamptz NOT NULL DEFAULT pg_catalog.now(),   -- 받은 때
  CONSTRAINT bld_register_title_batch_row_key UNIQUE (q_key, batch_id, row_no)
);

COMMENT ON TABLE public.bld_register_title IS
  '건축물대장 표제부 원문(세션722) — 원문 한 줄 = 한 행. 미분양 소유 · service_role 전용(RLS 켬·정책 0) · 그집얼마 읽기 없음 · q_key(물은 지번) 별 batch 교체(행 수 = batch_rows 인 batch 만 완성) · 쓰는 곳 scripts/collectors/collect-building-register.mjs';
COMMENT ON COLUMN public.bld_register_title.q_key IS
  '우리가 물은 지번 열쇠(시군구|법정동|대지구분|번|지) — 응답의 지번(raw 의 bun·ji)과 다를 수 있어 따로 둔다';
COMMENT ON COLUMN public.bld_register_title.raw IS
  '응답 한 줄의 칸 전부(2026-12-31 실측 78칸 — 주차·용적률·층수·내진 포함, 버리는 칸 없음). mgmBldrgstPk 는 숫자로 오지만 22자리가 있어 글자로 담는다';

CREATE INDEX IF NOT EXISTS bld_register_title_apartment_idx ON public.bld_register_title (apartment_id);   -- FK 지우기 검사·단지별 조회

-- RLS 켬 + 정책 0 → anon/authenticated 는 0행. service_role 은 BYPASSRLS 라 정책 없이 읽고 쓴다.
ALTER TABLE public.bld_register_title ENABLE ROW LEVEL SECURITY;

-- 네 역할 전부 회수한 뒤 service_role 에 SELECT·INSERT·UPDATE·DELETE(옛 batch 교체)만 다시 준다.
REVOKE ALL ON public.bld_register_title FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bld_register_title TO service_role;

-- bigserial 시퀀스도 회수 — DEFAULT nextval() 은 넣는 역할에 USAGE 가 있어야 하므로 service_role 에만 다시 준다.
DO $$
BEGIN
  EXECUTE pg_catalog.format(
    'REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated, service_role',
    pg_catalog.pg_get_serial_sequence('public.bld_register_title', 'id')
  );
  EXECUTE pg_catalog.format(
    'GRANT USAGE, SELECT ON SEQUENCE %s TO service_role',
    pg_catalog.pg_get_serial_sequence('public.bld_register_title', 'id')
  );
END $$;

-- ── ② apartments 새 칸 4(기본값 없음 · NULL 허용 → 표를 다시 쓰지 않는다) ──────────────────────────
ALTER TABLE public.apartments ADD COLUMN IF NOT EXISTS use_approved_on date;
ALTER TABLE public.apartments ADD COLUMN IF NOT EXISTS use_approved_src text;
ALTER TABLE public.apartments ADD COLUMN IF NOT EXISTS use_approved_checked_at timestamptz;
ALTER TABLE public.apartments ADD COLUMN IF NOT EXISTS use_approved_basis jsonb;
ALTER TABLE public.apartments DROP CONSTRAINT IF EXISTS apartments_use_approved_src_check;
ALTER TABLE public.apartments ADD CONSTRAINT apartments_use_approved_src_check
  CHECK (use_approved_src IS NULL OR use_approved_src IN ('bldrgst'));
-- 날짜가 있으면 출처도 있어야 한다. 거꾸로(출처만 있고 날짜 없음)는 허용 — 동마다 날짜가 갈린 단지(dates_split).
ALTER TABLE public.apartments DROP CONSTRAINT IF EXISTS apartments_use_approved_on_src_check;
ALTER TABLE public.apartments ADD CONSTRAINT apartments_use_approved_on_src_check
  CHECK (use_approved_on IS NULL OR use_approved_src IS NOT NULL);

COMMENT ON COLUMN public.apartments.use_approved_on IS
  '건축물대장으로 확인된 사용승인일(세션722) — 이름·세대 수까지 맞은 단지만. NULL 은 「아직 확인 못 함」이지 「안 지어졌다」가 아니다. completion(입주 예정 달)과 다른 칸';
COMMENT ON COLUMN public.apartments.use_approved_src IS
  '사용승인 확인 출처 — bldrgst=건축물대장 표제부. 「대장으로 사용승인이 확인됨」 표시라 동마다 날짜가 갈려 use_approved_on 을 비운 행(dates_split)에도 쓴다';
COMMENT ON COLUMN public.apartments.use_approved_checked_at IS
  '마지막으로 건축물대장을 본 때 — 줄 없음·안 맞음도 여기 남겨 다시 볼 간격을 잰다(collect-building-register.mjs)';
COMMENT ON COLUMN public.apartments.use_approved_basis IS
  '건축물대장과 맞춰 본 근거 — 판정(ok/no_rows/no_apt_rows/other_building/needs_review/dates_split) · 대장 건물 이름 · 세대 수 합 · 동 수 · 동별 날짜의 가장 이른 날·늦은 날·가짓수 · 쓴 지번의 출처와 열쇠 · 이름 닮음 · batch_id';

-- ── 자체검사 — 하나라도 어긋나면 전부 취소 ─────────────────────────────────
DO $$
DECLARE
  t   text := 'public.bld_register_title';
  seq text;
  r   text;
  pv  text;
BEGIN
  -- ① anon·authenticated 는 표 권한·칸 SELECT 권한 0
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH pv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
      IF pg_catalog.has_table_privilege(r, t, pv) THEN
        RAISE EXCEPTION 'bld_register_title self-check: % has % on %', r, pv, t;
      END IF;
    END LOOP;
    IF pg_catalog.has_any_column_privilege(r, t, 'SELECT') THEN
      RAISE EXCEPTION 'bld_register_title self-check: % has column SELECT on %', r, t;
    END IF;
  END LOOP;
  -- ② service_role 은 SELECT·INSERT·UPDATE·DELETE 만(TRUNCATE 없음)
  FOREACH pv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT pg_catalog.has_table_privilege('service_role', t, pv) THEN
      RAISE EXCEPTION 'bld_register_title self-check: service_role lacks % on %', pv, t;
    END IF;
  END LOOP;
  IF pg_catalog.has_table_privilege('service_role', t, 'TRUNCATE') THEN
    RAISE EXCEPTION 'bld_register_title self-check: service_role has TRUNCATE on %', t;
  END IF;
  -- ③ RLS 켬 + 정책 0
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = t::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'bld_register_title self-check: RLS off on %', t;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policy po WHERE po.polrelid = t::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'bld_register_title self-check: unexpected policy on %', t;
  END IF;
  -- ④ 시퀀스: anon·authenticated 권한 0, service_role 은 USAGE 있음(없으면 INSERT 가 실패한다)
  seq := pg_catalog.pg_get_serial_sequence('public.bld_register_title', 'id');
  IF seq IS NULL THEN
    RAISE EXCEPTION 'bld_register_title self-check: serial sequence not found';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH pv IN ARRAY ARRAY['USAGE', 'SELECT', 'UPDATE'] LOOP
      IF pg_catalog.has_sequence_privilege(r, seq, pv) THEN
        RAISE EXCEPTION 'bld_register_title self-check: % has % on sequence %', r, pv, seq;
      END IF;
    END LOOP;
  END LOOP;
  IF NOT pg_catalog.has_sequence_privilege('service_role', seq, 'USAGE') THEN
    RAISE EXCEPTION 'bld_register_title self-check: service_role lacks USAGE on sequence %', seq;
  END IF;
  -- ⑤ apartments 새 칸 4 — 형식까지
  IF (SELECT pg_catalog.count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'apartments'
         AND ((column_name = 'use_approved_on' AND data_type = 'date')
           OR (column_name = 'use_approved_src' AND data_type = 'text')
           OR (column_name = 'use_approved_checked_at' AND data_type = 'timestamp with time zone')
           OR (column_name = 'use_approved_basis' AND data_type = 'jsonb'))) <> 4 THEN
    RAISE EXCEPTION 'bld_register_title self-check: apartments new columns missing or wrong type';
  END IF;
  -- ⑥ apartments 제약 2개가 실제로 있다
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.apartments'::pg_catalog.regclass
         AND conname IN ('apartments_use_approved_src_check', 'apartments_use_approved_on_src_check')) <> 2 THEN
    RAISE EXCEPTION 'bld_register_title self-check: use_approved constraints missing';
  END IF;
END $$;

RESET statement_timeout;
RESET lock_timeout;

NOTIFY pgrst, 'reload schema';
