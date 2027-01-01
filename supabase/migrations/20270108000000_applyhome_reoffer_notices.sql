-- 청약홈 「추가 모집」 공고 원문 표 둘 + apartments 「추가 모집 공고」 칸 셋 — PR-1 DB 그릇 (세션723 · 설계서 docs/superpowers/specs/2027-01-01-applyhome-reoffer-notices-design.md §2-1)
--
-- 무엇:
--   ① 새 표 applyhome_reoffer_notices — 추가 모집 공고 **원문 한 건 = 한 행**. 창구 둘(무순위 getRemndrLttotPblancDetail · 임의공급 getOPTLttotPblancDetail)을 같이 담는다.
--      응답 줄은 raw JSONB 에 통째로 넣고(버리는 칸 없음 — 원문 보존 규칙 supabase/CLAUDE.md), 셈·짝에 쓰는 칸만 따로 뽑아 둔다. 열쇠 = (channel, house_manage_no).
--   ② 새 표 applyhome_reoffer_cmpet — 그 공고의 경쟁률 **주택형 한 줄 = 한 행**(getRemndrLttotPblancCmpet · getOPTLttotPblancCmpet). ① 의 자식 — 공고가 지워지면 함께 지워진다.
--      있던 applyhome_events 에 넣지 않는 까닭 = 그 표의 줄 수가 곧 화면 「N회」이고 분양 알림 문자의 재료다(설계서 §2-2).
--   ③ apartments 새 칸 3(전부 NULL 허용 · 기본값 없음 — 표를 다시 쓰지 않는다):
--      reoffer_notice_count INTEGER   = 그 행에 짝이 된 추가 모집 공고 수
--      reoffer_last_notice_on DATE    = 가장 새 공고일
--      reoffer_last_shortfall INTEGER = 가장 새 공고의 주택형별 모자람 합(0 = 접수가 다 참)
--      NULL = 아직 계산 안 함 또는 모름 — 0 과 다르다.
--
-- 쓰는 곳: 아직 없다 — 이 마이그 시점에는 표는 빈 채로, 새 칸은 전부 NULL 로 시작한다(손님 화면 변화 0).
--   ①·② 원문 = scripts/collectors/collect-applyhome-notices.mjs(PR-2) · ① 의 짝 칸 넷과 apartment_id = assign-reoffer-match.mjs(PR-3) · ③ = assign-reoffer-unsold.mjs --only=counts(PR-3b).
-- 보안: 이 DB 의 anon key 는 공개돼 있다(supabase/CLAUDE.md) → 두 표 모두 RLS 켬·정책 0, anon·authenticated 권한 전부 회수,
--   service_role 에 SELECT·INSERT·UPDATE·DELETE + 시퀀스 USAGE·SELECT 만 다시 준다(bld_register_title 꼴).
--   원문에는 사업자 전화번호 등이 공고 그대로 들어 있다 — 두 표는 서비스 전용이라 공개 열쇠로 읽히지 않는다.
--   apartments 새 칸 셋은 그 표의 공개 읽기 정책을 그대로 따른다 — 담는 것은 공고 수·날짜·세대 수뿐이라 받아들인다.
-- 공유 DB: apartments 는 그집얼마가 읽는 표(ownership.json tables.apartments readers 그집얼마) — 칸 **추가**만(기존 칸·값 의미 불변).
--   정본(ownership.json) PR 로 notify-sister 통보.
-- 적용 순서: 이 파일 하나. 다른 새 마이그(20270105000000 건축물대장)의 표·칸에 기대지 않는다 — 그 마이그가 아직이어도 적용된다.
--   적용 시각은 KST 02~03시(apartments ALTER — 굽기·증분 수집·네이버 러너를 피한다). 단 apartments 를 고치는 수집과 겹치는 날은 피한다 —
--   매달 2일 02시(environment) · 8·22일 01시(trade-stats) · 4일 03시(noxious). 깃허브 예약이라 늦게 시작할 수도 있다.
--   적용: psql --single-transaction(파일 안에 BEGIN/COMMIT 없음) 또는 Dashboard SQL Editor — 끝의 자체검사가 어긋나면 전부 취소. `db push` 금지.
--   적용 뒤: supabase-js(service_role)로 applyhome_reoffer_notices · applyhome_reoffer_cmpet select("*").limit(1) 1회씩(PGRST205 아님) ·
--   apartments select("reoffer_notice_count, reoffer_last_notice_on, reoffer_last_shortfall").limit(1) 1회 ·
--   node scripts/perm-baseline.mjs 미리보기 → 사장님 승인 → 기준선 재승인.
--
-- 적용 확인:
--   SELECT column_name, data_type FROM information_schema.columns WHERE table_name='apartments' AND column_name LIKE 'reoffer\_%';
--     (기대: reoffer_notice_count integer · reoffer_last_notice_on date · reoffer_last_shortfall integer)
--   SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('applyhome_reoffer_notices', 'applyhome_reoffer_cmpet');   (기대: 둘 다 t)
--
-- ROLLBACK: _rollbacks/20270108000001_rollback_applyhome_reoffer_notices.sql

SET lock_timeout = '5s';
SET statement_timeout = '30s';

-- ── ① 공고 원문 표 ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.applyhome_reoffer_notices (
  id               bigserial   PRIMARY KEY,
  channel          text        NOT NULL,
  house_manage_no  text        NOT NULL,
  pblanc_no        text        NOT NULL,
  kind             text        NOT NULL,
  notice_on        date        NOT NULL,
  total_supply     integer     NOT NULL,
  house_nm         text,
  supply_addr      text,
  sido_nm          text,
  receipt_begin_on date,
  receipt_end_on   date,
  raw              jsonb       NOT NULL,
  first_seen_at    timestamptz NOT NULL DEFAULT pg_catalog.now(),
  fetched_at       timestamptz NOT NULL DEFAULT pg_catalog.now(),
  raw_changed_at   timestamptz,
  apartment_id     text        REFERENCES public.apartments(id) ON DELETE SET NULL,   -- 단지가 지워져도 원문 행은 남긴다
  match_tier       text,
  match_method     text,
  match_basis      jsonb,
  matched_at       timestamptz,
  CONSTRAINT applyhome_reoffer_notices_key UNIQUE (channel, house_manage_no),
  CONSTRAINT applyhome_reoffer_notices_channel_check CHECK (channel IN ('remndr', 'optl')),
  CONSTRAINT applyhome_reoffer_notices_house_manage_no_check CHECK (house_manage_no ~ '^[0-9]{10}$'),
  CONSTRAINT applyhome_reoffer_notices_kind_check CHECK (kind IN ('remndr', 'illegal_resupply', 'optl')),
  CONSTRAINT applyhome_reoffer_notices_total_supply_check CHECK (total_supply >= 0),
  CONSTRAINT applyhome_reoffer_notices_match_tier_check CHECK (match_tier IS NULL OR match_tier IN ('ok', 'needs_review', 'none'))
);

COMMENT ON TABLE public.applyhome_reoffer_notices IS
  '청약홈 추가 모집 공고 원문(세션723) — 공고 한 건 = 한 행 · 무순위·임의공급 두 창구 · 열쇠 (channel, house_manage_no). 미분양 소유 · service_role 전용(RLS 켬·정책 0) · 그집얼마 읽기 없음 · 쓰는 곳 collect-applyhome-notices.mjs(원문) · assign-reoffer-match.mjs(짝)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.channel IS
  '받은 창구 — remndr=getRemndrLttotPblancDetail(무순위·불법행위 재공급) · optl=getOPTLttotPblancDetail(임의공급)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.house_manage_no IS '주택관리번호 숫자 10자리 — 원문 HOUSE_MANAGE_NO';
COMMENT ON COLUMN public.applyhome_reoffer_notices.pblanc_no IS '공고번호 — 원문 PBLANC_NO(임의공급은 주택관리번호와 같다)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.kind IS
  '공고 종류 — 원문 HOUSE_SECD 04=remndr(무순위) · 06=illegal_resupply(불법행위 재공급) · 11=optl(임의공급). 그 밖의 코드는 넣지 않고 센다';
COMMENT ON COLUMN public.applyhome_reoffer_notices.notice_on IS '모집공고일 — 원문 RCRIT_PBLANC_DE(YYYY-MM-DD 또는 YYYYMMDD 두 꼴만 푼다)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.total_supply IS '공고에 적힌 공급 세대수 — 원문 TOT_SUPLY_HSHLDCO';
COMMENT ON COLUMN public.applyhome_reoffer_notices.house_nm IS '주택명 — 원문 HOUSE_NM';
COMMENT ON COLUMN public.applyhome_reoffer_notices.supply_addr IS '공급 위치 — 원문 HSSPLY_ADRES';
COMMENT ON COLUMN public.applyhome_reoffer_notices.sido_nm IS '공급 지역 이름 — 원문 SUBSCRPT_AREA_CODE_NM';
COMMENT ON COLUMN public.applyhome_reoffer_notices.receipt_begin_on IS '접수 시작일 — 원문 SUBSCRPT_RCEPT_BGNDE(못 풀면 NULL)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.receipt_end_on IS '접수 끝일 — 원문 SUBSCRPT_RCEPT_ENDDE(못 풀면 NULL)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.raw IS '응답 줄 통째(무순위 26칸 · 임의공급 25칸 — 버리는 칸 없음)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.first_seen_at IS '이 공고를 처음 본 때';
COMMENT ON COLUMN public.applyhome_reoffer_notices.fetched_at IS '마지막으로 받은 때';
COMMENT ON COLUMN public.applyhome_reoffer_notices.raw_changed_at IS '원문이 달라진 때(정정 공고) — NULL = 처음 본 뒤로 그대로';
COMMENT ON COLUMN public.applyhome_reoffer_notices.apartment_id IS '짝이 된 우리 단지 — 수집 단계는 쓰지 않는다. NULL = 아직 안 맞춰 봤거나 짝 없음, 또는 짝이던 단지가 지워짐(match_tier 는 그대로 남는다 — 짝 단계가 ok 이면서 단지가 빈 줄을 다시 맞춘다)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.match_tier IS '짝 등급 — ok · needs_review(검수할 것) · none(짝 없음). NULL = 아직 안 맞춰 봄';
COMMENT ON COLUMN public.applyhome_reoffer_notices.match_method IS '짝을 찾은 길 — id(번호 직결) · name(이름·지역) · decision(판정 파일)';
COMMENT ON COLUMN public.applyhome_reoffer_notices.match_basis IS '짝 판정의 근거';
COMMENT ON COLUMN public.applyhome_reoffer_notices.matched_at IS '그 짝이 처음 붙은 때 — 같은 짝이 유지되면 고치지 않는다';

CREATE INDEX IF NOT EXISTS applyhome_reoffer_notices_apartment_idx ON public.applyhome_reoffer_notices (apartment_id);   -- FK 지우기 검사·단지별 조회
CREATE INDEX IF NOT EXISTS applyhome_reoffer_notices_notice_on_idx ON public.applyhome_reoffer_notices (notice_on DESC);
CREATE INDEX IF NOT EXISTS applyhome_reoffer_notices_review_idx ON public.applyhome_reoffer_notices (match_tier) WHERE match_tier = 'needs_review';

-- ── ② 경쟁률 표(① 의 자식) ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.applyhome_reoffer_cmpet (
  id              bigserial   PRIMARY KEY,
  channel         text        NOT NULL,
  house_manage_no text        NOT NULL,
  house_ty        text        NOT NULL,
  supply          integer     NOT NULL,
  applicants      integer,
  shortfall       integer     NOT NULL DEFAULT 0,
  tycd            text,
  raw             jsonb       NOT NULL,
  fetched_at      timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT applyhome_reoffer_cmpet_key UNIQUE (channel, house_manage_no, house_ty),   -- 앞 두 칸이 FK 지우기 검사의 색인도 된다
  CONSTRAINT applyhome_reoffer_cmpet_notice_fkey FOREIGN KEY (channel, house_manage_no)
    REFERENCES public.applyhome_reoffer_notices (channel, house_manage_no) ON DELETE CASCADE
);

COMMENT ON TABLE public.applyhome_reoffer_cmpet IS
  '청약홈 추가 모집 경쟁률 원문(세션723) — 주택형 한 줄 = 한 행 · 무순위·임의공급 두 창구 · applyhome_reoffer_notices 의 자식. 미분양 소유 · service_role 전용(RLS 켬·정책 0) · 그집얼마 읽기 없음 · 쓰는 곳 collect-applyhome-notices.mjs';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.channel IS
  '받은 창구 — remndr=getRemndrLttotPblancCmpet · optl=getOPTLttotPblancCmpet';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.house_manage_no IS '주택관리번호 — 원문 HOUSE_MANAGE_NO. 공고 원문이 표에 없는 줄은 넣지 않고 센다';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.house_ty IS '주택형 — 원문 HOUSE_TY(앞뒤 공백 뗌)';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.supply IS '공급 세대수 — 원문 SUPLY_HSHLDCO';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.applicants IS '접수 건수 — 원문 REQ_CNT(콤마를 떼고 숫자가 아니면 NULL)';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.shortfall IS '모자란 세대수 — 원문 CMPET_RATE 가 (△N) 꼴이면 N · 숫자면 0 · 그 밖의 꼴은 수집기가 그 줄을 넣지 않는다';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.tycd IS '무순위 공고 유형 코드 — 원문 REMNDR_HSHLD_PBLANC_TYCD(임의공급에는 없는 칸이라 NULL)';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.raw IS '응답 줄 통째(무순위 7칸 · 임의공급 6칸 — 버리는 칸 없음)';
COMMENT ON COLUMN public.applyhome_reoffer_cmpet.fetched_at IS '마지막으로 받은 때';

-- RLS 켬 + 정책 0 → anon/authenticated 는 0행. service_role 은 BYPASSRLS 라 정책 없이 읽고 쓴다.
ALTER TABLE public.applyhome_reoffer_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.applyhome_reoffer_cmpet ENABLE ROW LEVEL SECURITY;

-- 네 역할 전부 회수한 뒤 service_role 에 SELECT·INSERT·UPDATE·DELETE 만 다시 준다.
REVOKE ALL ON public.applyhome_reoffer_notices FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.applyhome_reoffer_notices TO service_role;
REVOKE ALL ON public.applyhome_reoffer_cmpet FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.applyhome_reoffer_cmpet TO service_role;

-- bigserial 시퀀스도 회수 — DEFAULT nextval() 은 넣는 역할에 USAGE 가 있어야 하므로 service_role 에만 다시 준다.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.applyhome_reoffer_notices', 'public.applyhome_reoffer_cmpet'] LOOP
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated, service_role',
      pg_catalog.pg_get_serial_sequence(t, 'id')
    );
    EXECUTE pg_catalog.format(
      'GRANT USAGE, SELECT ON SEQUENCE %s TO service_role',
      pg_catalog.pg_get_serial_sequence(t, 'id')
    );
  END LOOP;
END $$;

-- ── ③ apartments 새 칸 3(기본값 없음 · NULL 허용 → 표를 다시 쓰지 않는다) ──────────────────────────
ALTER TABLE public.apartments ADD COLUMN IF NOT EXISTS reoffer_notice_count integer;
ALTER TABLE public.apartments ADD COLUMN IF NOT EXISTS reoffer_last_notice_on date;
ALTER TABLE public.apartments ADD COLUMN IF NOT EXISTS reoffer_last_shortfall integer;
ALTER TABLE public.apartments DROP CONSTRAINT IF EXISTS apartments_reoffer_notice_count_check;
ALTER TABLE public.apartments ADD CONSTRAINT apartments_reoffer_notice_count_check
  CHECK (reoffer_notice_count IS NULL OR reoffer_notice_count >= 0);
ALTER TABLE public.apartments DROP CONSTRAINT IF EXISTS apartments_reoffer_last_shortfall_check;
ALTER TABLE public.apartments ADD CONSTRAINT apartments_reoffer_last_shortfall_check
  CHECK (reoffer_last_shortfall IS NULL OR reoffer_last_shortfall >= 0);

COMMENT ON COLUMN public.apartments.reoffer_notice_count IS
  '이 행에 짝이 된 청약홈 추가 모집 공고 수(세션723). NULL = 아직 계산 안 함 또는 모름 — 0 회가 아니다';
COMMENT ON COLUMN public.apartments.reoffer_last_notice_on IS
  '이 행에 짝이 된 추가 모집 공고 가운데 가장 새 공고일(세션723). NULL = 아직 계산 안 함 또는 모름';
COMMENT ON COLUMN public.apartments.reoffer_last_shortfall IS
  '가장 새 추가 모집 공고의 주택형별 모자람 합(세션723) — 0 = 접수가 다 참 · NULL = 아직 계산 안 함 또는 경쟁률을 모름. reoffer_last_notice_on 의 공고를 가리키므로 미분양 수의 공고일과 같을 때만 함께 읽는다';

-- ── 자체검사 — 하나라도 어긋나면 전부 취소 ─────────────────────────────────
DO $$
DECLARE
  t   text;
  seq text;
  r   text;
  pv  text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.applyhome_reoffer_notices', 'public.applyhome_reoffer_cmpet'] LOOP
    -- ① anon·authenticated 는 표 권한·칸 권한 0
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      FOREACH pv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
        IF pg_catalog.has_table_privilege(r, t, pv) THEN
          RAISE EXCEPTION 'applyhome_reoffer self-check: % has % on %', r, pv, t;
        END IF;
      END LOOP;
      FOREACH pv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
        IF pg_catalog.has_any_column_privilege(r, t, pv) THEN
          RAISE EXCEPTION 'applyhome_reoffer self-check: % has column % on %', r, pv, t;
        END IF;
      END LOOP;
    END LOOP;
    -- ② service_role 은 SELECT·INSERT·UPDATE·DELETE 만
    FOREACH pv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
      IF NOT pg_catalog.has_table_privilege('service_role', t, pv) THEN
        RAISE EXCEPTION 'applyhome_reoffer self-check: service_role lacks % on %', pv, t;
      END IF;
    END LOOP;
    FOREACH pv IN ARRAY ARRAY['TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
      IF pg_catalog.has_table_privilege('service_role', t, pv) THEN
        RAISE EXCEPTION 'applyhome_reoffer self-check: service_role has % on %', pv, t;
      END IF;
    END LOOP;
    -- ③ RLS 켬 + 정책 0
    IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = t::pg_catalog.regclass) THEN
      RAISE EXCEPTION 'applyhome_reoffer self-check: RLS off on %', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_policy po WHERE po.polrelid = t::pg_catalog.regclass) THEN
      RAISE EXCEPTION 'applyhome_reoffer self-check: unexpected policy on %', t;
    END IF;
    -- ④ 시퀀스: anon·authenticated 권한 0, service_role 은 USAGE 있음(없으면 INSERT 가 실패한다)
    seq := pg_catalog.pg_get_serial_sequence(t, 'id');
    IF seq IS NULL THEN
      RAISE EXCEPTION 'applyhome_reoffer self-check: serial sequence not found on %', t;
    END IF;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      FOREACH pv IN ARRAY ARRAY['USAGE', 'SELECT', 'UPDATE'] LOOP
        IF pg_catalog.has_sequence_privilege(r, seq, pv) THEN
          RAISE EXCEPTION 'applyhome_reoffer self-check: % has % on sequence %', r, pv, seq;
        END IF;
      END LOOP;
    END LOOP;
    IF NOT pg_catalog.has_sequence_privilege('service_role', seq, 'USAGE') THEN
      RAISE EXCEPTION 'applyhome_reoffer self-check: service_role lacks USAGE on sequence %', seq;
    END IF;
  END LOOP;
  -- ⑤ apartments 새 칸 3 — 형식 · NULL 허용 · 기본값 없음까지
  IF (SELECT pg_catalog.count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'apartments'
         AND is_nullable = 'YES' AND column_default IS NULL
         AND ((column_name = 'reoffer_notice_count' AND data_type = 'integer')
           OR (column_name = 'reoffer_last_notice_on' AND data_type = 'date')
           OR (column_name = 'reoffer_last_shortfall' AND data_type = 'integer'))) <> 3 THEN
    RAISE EXCEPTION 'applyhome_reoffer self-check: apartments new columns missing or wrong type';
  END IF;
  -- ⑥ CHECK 제약이 실제로 있다 — apartments 2 · 공고 표 5
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.apartments'::pg_catalog.regclass AND contype = 'c'
         AND conname IN ('apartments_reoffer_notice_count_check', 'apartments_reoffer_last_shortfall_check')) <> 2 THEN
    RAISE EXCEPTION 'applyhome_reoffer self-check: apartments reoffer constraints missing';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.applyhome_reoffer_notices'::pg_catalog.regclass AND contype = 'c'
         AND conname IN ('applyhome_reoffer_notices_channel_check', 'applyhome_reoffer_notices_house_manage_no_check',
                         'applyhome_reoffer_notices_kind_check', 'applyhome_reoffer_notices_total_supply_check',
                         'applyhome_reoffer_notices_match_tier_check')) <> 5 THEN
    RAISE EXCEPTION 'applyhome_reoffer self-check: applyhome_reoffer_notices constraints missing';
  END IF;
  -- ⑦ FK 둘 — 경쟁률 → 공고(함께 지움) · 공고 → apartments(비움)
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = 'public.applyhome_reoffer_cmpet'::pg_catalog.regclass AND contype = 'f'
                    AND confrelid = 'public.applyhome_reoffer_notices'::pg_catalog.regclass AND confdeltype = 'c') THEN
    RAISE EXCEPTION 'applyhome_reoffer self-check: applyhome_reoffer_cmpet FK (ON DELETE CASCADE) missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = 'public.applyhome_reoffer_notices'::pg_catalog.regclass AND contype = 'f'
                    AND confrelid = 'public.apartments'::pg_catalog.regclass AND confdeltype = 'n') THEN
    RAISE EXCEPTION 'applyhome_reoffer self-check: applyhome_reoffer_notices.apartment_id FK (ON DELETE SET NULL) missing';
  END IF;
  -- ⑧ 열쇠(UNIQUE) 둘 — 없으면 수집기의 덮어쓰기(upsert)가 실패한다
  IF (SELECT pg_catalog.count(*) FROM pg_catalog.pg_constraint
       WHERE contype = 'u'
         AND ((conrelid = 'public.applyhome_reoffer_notices'::pg_catalog.regclass AND conname = 'applyhome_reoffer_notices_key')
           OR (conrelid = 'public.applyhome_reoffer_cmpet'::pg_catalog.regclass AND conname = 'applyhome_reoffer_cmpet_key'))) <> 2 THEN
    RAISE EXCEPTION 'applyhome_reoffer self-check: unique keys missing';
  END IF;
END $$;

RESET statement_timeout;
RESET lock_timeout;

NOTIFY pgrst, 'reload schema';
