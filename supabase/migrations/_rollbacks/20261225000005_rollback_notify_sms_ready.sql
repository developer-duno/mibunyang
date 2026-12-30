-- 되돌리기 — 20261225000004_notify_sms_ready.sql (그집얼마 세션578)
--
-- ⚠️ 순서 = 문자를 먼저 끈다(맥미니 .env.local 의 NOTIFY_LIVE_ON 을 false 로 + 예약 내리기 — .claude/ENV_VARS.md) → 코드 PR revert → 이 파일.
--   발송기가 도는 채로 권한을 걷으면 기록을 못 적어 그 회차가 실패한다(보내기 전에 기록부터 적으므로 문자는 안 나간다).
-- 되돌리는 것 = notification_logs 의 service_role 권한과 설명 글. anon·authenticated 권한은 되살리지 않는다(공개 열쇠로 읽힌다).
-- subscribers 의 service_role DELETE 는 남긴다 — 파기 작업(purge-old-consults.mjs)이 쓴다.
-- 표까지 없애려면 이 파일 뒤에 20260703000001_rollback_create_notification_logs.sql.

SET lock_timeout = '5s';

REVOKE ALL ON public.notification_logs FROM service_role;
DO $$
BEGIN
  EXECUTE pg_catalog.format(
    'REVOKE ALL ON SEQUENCE %s FROM service_role',
    pg_catalog.pg_get_serial_sequence('public.notification_logs', 'id')
  );
END $$;

COMMENT ON TABLE public.subscribers IS '분양 시작 알림 구독자. 휴대폰 + 관심지역 적재 → Phase 2 카카오 알림톡 발송';
COMMENT ON COLUMN public.subscribers.phone IS 'E.164 정규화 (+82 prefix). 동의/철회 이력 보존 (개인정보보호법)';
COMMENT ON COLUMN public.subscribers.consent_at IS NULL;
COMMENT ON COLUMN public.subscribers.consent_source IS NULL;
COMMENT ON COLUMN public.subscribers.opt_out_at IS '수신 거부 시각. NULL = active. 행 삭제 X (철회 이력 보존)';

RESET lock_timeout;

NOTIFY pgrst, 'reload schema';
