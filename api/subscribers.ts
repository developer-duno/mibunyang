// /api/subscribers - 분양 시작 알림 신청 (POST) + 거부 = 신청 지우기 (DELETE · 문자 속 /stop/<신청 번호>-<서명> 화면이 부름)
// spec: docs/superpowers/specs/2026-05-02-upcoming-presale-page-design.md
// ⚠️ 세션539 E-3 정정 — 이 줄은 예전엔 "RLS: anon-only INSERT, service_role-only
//   SELECT/UPDATE"라 적혀 있었는데 실제 동작과 달랐다. handlePost/handleDelete 는 둘 다
//   getMibuyangSupabase()(SUPABASE_SERVICE_KEY = service_role, RLS 우회)로 접근한다 — 이
//   경로에 anon 클라이언트는 관여하지 않는다. migration 20260502200000_create_subscribers.sql
//   의 anon INSERT 정책은 **이 경로에서는 죽은 정책**이다(다른 접근 경로가 생기지 않는 한).
//   공개 POST 가 service_role 로 쓰는 것 자체는 의도된 아키텍처 결정이라 바꾸지 않는다
//   (docs/superpowers/specs/2026-09-02-session539-audit-plan.md D-3) — 애플리케이션 검증
//   (PHONE_RE/REGION_RE/APT_ID_RE+consent)이 방어선이다.

import crypto from "crypto";
import { getMibuyangSupabase } from "./_lib/supabase.js";
import { withHandler } from "./_lib/handler.js";

/** 010 은 뒤 8자리만, 011·016~019 는 7~8자리 — 신청 화면 `SubscribeForm.tsx` 의 `PHONE_RE` 와 같은 식 */
const PHONE_RE = /^(?:010-?\d{4}|01[16-9]-?\d{3,4})-?\d{4}$/;
const REGION_RE = /^[가-힣]{2,15}$/;
/** 신청 화면이 「전국」을 고른 것을 알리는 값 — 저장은 지금처럼 region = null(발송기가 전국으로 읽는다) */
const NATIONWIDE = "전국";
const APT_ID_RE = /^[a-z]+-\d+$/i;
const SUBSCRIBER_CONFLICT_TARGET = "phone,region_key,gu_key,apartment_key";
/** 광고성 정보 수신 동의를 따로 받은 신청(그집얼마 세션578) — 발송기 `AD_CONSENT_SOURCE` 와 같은 값. 옛 "upcoming-page" 신청에는 보내지 않는다 */
const AD_CONSENT_SOURCE = "upcoming-page-ad-v1";
/** 문자 속 거부 주소의 `<신청 번호>-<서명 32자>` */
const STOP_TOKEN_RE = /^(\d{1,18})-([0-9a-f]{32})$/;

const shared = { method: ["POST", "DELETE"], cors: {} };
const subscribe = withHandler({ ...shared, rateLimit: "subscribers", handler: { POST: handlePost } });
/** 거부 단추는 신청과 횟수를 따로 센다 — 여럿이 한 IP 를 쓰는 휴대폰에서 남의 신청 때문에 거부가 막히지 않게(그집얼마 세션578) */
const stop = withHandler({ ...shared, rateLimit: "subscribers_stop", handler: { DELETE: handleDelete } });

export default function handler(req: any, res: any) {
  return req.method === "DELETE" ? stop(req, res) : subscribe(req, res);
}

async function handlePost(req: any, res: any) {
  const { phone, region, gu, apartment_id, consent, ad_consent } = req.body || {};
  const regionValue = normalizeOptionalString(region);
  const guValue = normalizeOptionalString(gu);
  const apartmentIdValue = normalizeOptionalString(apartment_id);

  if (consent !== true) {
    return res.status(400).json({ ok: false, error: "개인정보 동의가 필요합니다" });
  }
  if (ad_consent !== true) {
    return res.status(400).json({ ok: false, error: "광고성 정보 수신 동의가 필요합니다" });
  }
  if (!phone || typeof phone !== "string" || !PHONE_RE.test(phone.trim())) {
    return res.status(400).json({ ok: false, error: "올바른 휴대폰 번호를 입력해주세요" });
  }
  // 아무것도 안 고른 신청을 전국으로 받지 않는다(그집얼마 세션578) — 옛 화면이 보내는 region:null 도 여기서 막힌다
  if (!regionValue && !apartmentIdValue) {
    return res.status(400).json({ ok: false, error: "관심 지역을 골라 주세요" });
  }
  if (regionValue && (typeof regionValue !== "string" || !REGION_RE.test(regionValue))) {
    return res.status(400).json({ ok: false, error: "올바른 지역을 선택해주세요" });
  }
  if (guValue && (typeof guValue !== "string" || !REGION_RE.test(guValue))) {
    return res.status(400).json({ ok: false, error: "올바른 시군구를 선택해주세요" });
  }
  if (apartmentIdValue && (typeof apartmentIdValue !== "string" || !APT_ID_RE.test(apartmentIdValue))) {
    return res.status(400).json({ ok: false, error: "올바른 단지 ID가 아닙니다" });
  }

  const e164 = normalizeToE164(phone);
  if (!e164) {
    return res.status(400).json({ ok: false, error: "휴대폰 번호 정규화 실패" });
  }

  try {
    const sb = getMibuyangSupabase();
    const consentAt = new Date().toISOString();
    const { error } = await sb
      .from("subscribers")
      .upsert(
        {
          phone: e164,
          region: regionValue === NATIONWIDE ? null : regionValue,
          gu: guValue,
          apartment_id: apartmentIdValue,
          consent_at: consentAt,
          consent_source: AD_CONSENT_SOURCE,
          opt_out_at: null,
        },
        { onConflict: SUBSCRIBER_CONFLICT_TARGET }
      );

    if (error) {
      console.error("[/api/subscribers POST] supabase error:", error.message);
      return res.status(500).json({ ok: false, error: "구독 신청 실패" });
    }

    // 화면이 「언제 동의하셨습니다」를 알려 준다(정보통신망법 시행령 제62조의2)
    return res.status(200).json({ ok: true, consent_at: consentAt });
  } catch (e) {
    console.error("[/api/subscribers POST] handler error:", e instanceof Error ? e.message : e);
    return res.status(500).json({ ok: false, error: "서버 오류" });
  }
}

async function handleDelete(req: any, res: any) {
  const { token } = req.body || {};
  const m = typeof token === "string" ? STOP_TOKEN_RE.exec(token) : null;
  if (!m) {
    return res.status(400).json({ ok: false, code: "bad_link", error: "주소가 올바르지 않습니다" });
  }
  const [, id, provided] = m;

  const secret = process.env.SUBSCRIBERS_OPT_OUT_SECRET;
  if (!secret) {
    console.error("[/api/subscribers DELETE] SUBSCRIBERS_OPT_OUT_SECRET 환경변수 미설정");
    return res.status(500).json({ ok: false, error: "서버 설정 오류" });
  }
  if (!crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(stopSignature(secret, id)))) {
    return res.status(401).json({ ok: false, code: "bad_link", error: "주소가 올바르지 않습니다" });
  }

  try {
    const sb = getMibuyangSupabase();
    const { data, error: findError } = await sb.from("subscribers").select("phone").eq("id", id).maybeSingle();
    if (findError) {
      console.error("[/api/subscribers DELETE] supabase error:", findError.message);
      return res.status(500).json({ ok: false, error: "거부 처리 실패" });
    }
    if (!data) {
      return res.status(404).json({ ok: false, code: "gone", error: "이미 지워진 신청입니다" });
    }

    // 같은 번호의 신청은 한 번에 모두 지운다. 발송 기록(notification_logs)은 FK CASCADE 로 같이 지워진다.
    const { error } = await sb.from("subscribers").delete().eq("phone", data.phone);
    if (error) {
      console.error("[/api/subscribers DELETE] supabase error:", error.message);
      return res.status(500).json({ ok: false, error: "거부 처리 실패" });
    }

    return res.status(200).json({ ok: true, processed_at: new Date().toISOString() });
  } catch (e) {
    console.error("[/api/subscribers DELETE] handler error:", e instanceof Error ? e.message : e);
    return res.status(500).json({ ok: false, error: "서버 오류" });
  }
}

/**
 * 거부 주소의 서명 — `scripts/notify-subscribers.mjs` 의 `stopSignature` 와 같은 식이어야 한다(양쪽 시험이 같은 고정 값으로 잠금).
 * 앞머리 글은 같은 비밀값을 다른 데 쓰더라도 서명이 섞이지 않게 한다.
 */
export function stopSignature(secret: string, id: string): string {
  return crypto.createHmac("sha256", secret).update(`subscriber-stop:v1:${id}`).digest("hex").slice(0, 32);
}

export function normalizeToE164(phone: unknown): string | null {
  if (!phone || typeof phone !== "string") return null;
  const digits = phone.replace(/\D/g, "");
  if (!/^010\d{8}$/.test(digits) && !/^01[16-9]\d{6,8}$/.test(digits)) return null;
  return `+82${digits.slice(1)}`;
}

function normalizeOptionalString(value: unknown): string | null | unknown {
  if (value == null) return null;
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed || null;
}
