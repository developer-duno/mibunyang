-- 분양 알림 문자를 켤 준비 — notification_logs 권한 + subscribers 설명 (그집얼마 세션578)
--
-- 무엇:
--   ① notification_logs(20260703000000 이 만드는 표)의 권한을 지금 규칙에 맞춘다. 그 마이그에는 GRANT·REVOKE 가 없다 —
--      2026-10-30 부터 Supabase 는 새 public 표에 기본 권한을 주지 않아 service_role 도 못 쓰고, 그 전 기본값이면
--      anon·authenticated 에 권한이 붙는다. 표·시퀀스 권한을 네 역할에서 모두 회수한 뒤 service_role 에 필요한 것만 다시 준다
--      (unsold_gov_list·site_feedback 꼴).
--   ② subscribers 설명 글(COMMENT)을 지금 동작에 맞춘다 — 카카오 알림톡이 아니라 문자이고, 거부하면 행을 지운다.
--      칸은 하나도 지우거나 바꾸지 않는다(opt_out_at 은 옛 표시로 남는다). 거부 = DELETE 라 service_role 의 DELETE 를 명시한다.
--
-- ⚠️ 적용 순서: 20260703000000_create_notification_logs.sql → 이 파일. 거꾸로 하면 표가 없어 전부 취소된다.
--   적용: psql --single-transaction(파일 안에 BEGIN/COMMIT 없음) 또는 Dashboard SQL Editor — 끝의 자체검사가 어긋나면 전부 취소.
--   적용 뒤: 권한 지문 기준선 재승인(scripts/perm-baseline.mjs) · supabase/ownership.json 의 notification_logs "absent" 빼기.
-- 되돌리기: _rollbacks/20261225000005_rollback_notify_sms_ready.sql
-- 공유 DB: 두 표 다 미분양 소유 · 그집얼마가 읽지 않는다.

SET lock_timeout = '5s';

-- ── ① notification_logs 권한 ──────────────────────────────────────────────
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_logs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_logs TO service_role;

-- bigserial 시퀀스 — DEFAULT nextval() 은 넣는 역할에 USAGE 가 있어야 한다.
DO $$
BEGIN
  EXECUTE pg_catalog.format(
    'REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon, authenticated, service_role',
    pg_catalog.pg_get_serial_sequence('public.notification_logs', 'id')
  );
  EXECUTE pg_catalog.format(
    'GRANT USAGE, SELECT ON SEQUENCE %s TO service_role',
    pg_catalog.pg_get_serial_sequence('public.notification_logs', 'id')
  );
END $$;

-- ── ② subscribers — 거부하면 지운다 ───────────────────────────────────────
GRANT DELETE ON public.subscribers TO service_role;

COMMENT ON TABLE public.subscribers IS
  '분양 시작 알림 구독자(휴대폰 + 관심 지역·단지). 청약 접수 전에 광고성 정보 문자를 보낸다(scripts/notify-subscribers.mjs). 거부하면 행을 지운다 — 발송 기록 notification_logs 도 CASCADE 로 같이 지워진다';
COMMENT ON COLUMN public.subscribers.phone IS
  'E.164 정규화 (+82 prefix). 알림을 거부하면 같은 번호의 행을 모두 지운다(개인정보 처리방침 3항 「지체 없이 삭제」)';
COMMENT ON COLUMN public.subscribers.consent_at IS
  '동의 시각. 수신 동의는 2년마다 다시 확인해야 하므로(정보통신망법 시행령 제62조의3) 2년이 지난 행에는 보내지 않는다';
COMMENT ON COLUMN public.subscribers.consent_source IS
  '어떤 동의 글로 신청했나 — upcoming-page-ad-v1 = 개인정보 동의와 광고성 정보 수신 동의를 따로 받음(문자 대상) / upcoming-page = 옛 글(보내지 않음)';
COMMENT ON COLUMN public.subscribers.opt_out_at IS
  '옛 수신 거부 표시(2u 세션578 부터 쓰지 않음 — 거부하면 행을 지운다). 값이 있는 행은 purge-old-consults.mjs 가 다음 회차에 지운다';

-- ── 자체검사 — 하나라도 어긋나면 전부 취소 ─────────────────────────────────
DO $$
DECLARE
  t   text := 'public.notification_logs';
  seq text := pg_catalog.pg_get_serial_sequence('public.notification_logs', 'id');
  r   text;
  pv  text;
BEGIN
  -- ① anon·authenticated 는 표·칸·시퀀스 권한 0
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH pv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
      IF pg_catalog.has_table_privilege(r, t, pv) THEN
        RAISE EXCEPTION 'notify_sms_ready self-check: % has % on %', r, pv, t;
      END IF;
    END LOOP;
    IF pg_catalog.has_any_column_privilege(r, t, 'SELECT') THEN
      RAISE EXCEPTION 'notify_sms_ready self-check: % has column SELECT on %', r, t;
    END IF;
    FOREACH pv IN ARRAY ARRAY['USAGE', 'SELECT', 'UPDATE'] LOOP
      IF pg_catalog.has_sequence_privilege(r, seq, pv) THEN
        RAISE EXCEPTION 'notify_sms_ready self-check: % has % on sequence %', r, pv, seq;
      END IF;
    END LOOP;
  END LOOP;
  -- ② service_role 은 SELECT·INSERT·UPDATE·DELETE 만(TRUNCATE 없음) + 시퀀스 USAGE
  FOREACH pv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT pg_catalog.has_table_privilege('service_role', t, pv) THEN
      RAISE EXCEPTION 'notify_sms_ready self-check: service_role lacks % on %', pv, t;
    END IF;
  END LOOP;
  IF pg_catalog.has_table_privilege('service_role', t, 'TRUNCATE') THEN
    RAISE EXCEPTION 'notify_sms_ready self-check: service_role has TRUNCATE on %', t;
  END IF;
  IF NOT pg_catalog.has_sequence_privilege('service_role', seq, 'USAGE') THEN
    RAISE EXCEPTION 'notify_sms_ready self-check: service_role lacks USAGE on sequence %', seq;
  END IF;
  -- ③ RLS 켬 + 정책 0
  IF NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class c WHERE c.oid = t::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'notify_sms_ready self-check: RLS off on %', t;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policy po WHERE po.polrelid = t::pg_catalog.regclass) THEN
    RAISE EXCEPTION 'notify_sms_ready self-check: unexpected policy on %', t;
  END IF;
  -- ④ 구독자 행을 지우면 발송 기록도 지워진다(ON DELETE CASCADE)
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = t::pg_catalog.regclass
                    AND confrelid = 'public.subscribers'::pg_catalog.regclass
                    AND contype = 'f' AND confdeltype = 'c') THEN
    RAISE EXCEPTION 'notify_sms_ready self-check: subscriber_id CASCADE missing on %', t;
  END IF;
END $$;

RESET lock_timeout;

NOTIFY pgrst, 'reload schema';
