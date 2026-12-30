# API 규칙

> Vercel Serverless Functions 수정 시 반드시 이 규칙을 따를 것.

## JavaScript null 비교 함정

```js
null <= 5   // true (null → 0 강제 변환)
null < 50   // true
```

API에서 null 반환 시 **위험 단지가 안전하게 표시됨**. `sanitize()` 필수:
- 위험 필드 null → 비관적 기본값 (pir:10, psr:1.5 등)
- **단 `unsoldRate` 는 null 보존**(세션 445): `unsoldRate > 100 → null` 무력화(청약홈 회차 폭발값) + `?? 50` 폴백 제거. null = "미분양률 미확인" → 점수 엔진(scoreRisk)이 units≤1 과 동일하게 중립(UNSOLD_UNKNOWN_SCORE) 처리. 4 emit point(clampUnsoldRate·collect-data·api·VIEW) + fmtUnsoldRate 전부 `>100` 단일 경계.
- **단 `hugGuarantee` 도 null 보존**(세션 508): `?? false` 제거. 수집률 0%(builders.hug_guarantee 32개사 전부 null)인데 false 로 굳히면 전 단지가 "보증 없음"이 되어 scoreRisk finSc 가 +40 위험(안전점수 약 -6.8)을 물린다. null = "모름" → 엔진이 무페널티, `=== false`(확인된 무보증)만 +40. 화면 표기도 fieldMeta 에서 "없음"이 아니라 "미수집".
- **단 `loanFree` 도 null 보존**(세션 508, hugGuarantee 와 동형): `?? false` 제거. 수집률 0%(혜택 9종 전부 미수집, 세션488 감사)인데 false 로 굳히면 전 단지가 대출위험 +15 를 물린다. null = "모름" → 엔진이 무페널티, `=== false`(확인된 유이자)만 +15.
- **단 `builderDebtRatio` 도 null 보존**(세션 508): `?? 250` 제거. 연속 구간 필드라 미수집을 최악 구간(+20)으로 채점하고 있었다 — 채워진 값의 중앙값(171.9%)이 정확히 "주의(+10)" 구간이라 그쪽을 중립값으로 쓴다. `scoreRisk` 가 null=BUILDER_DEBT_UNKNOWN_ADJ(+10) 처리.
- 혜택 필드 null → 0
- 문자열 키 null → 최저 등급
- presale 19필드: `?? null` (정보성, 스코어링 미사용)

## 한글 텍스트 주의

- UTF-8 BOM (`\uFEFF`) → BRAND_TIER/REGIONS 조회 실패 가능
- NFC/NFD 정규화 → macOS 한글 비교 실패 가능
- 빌더명 변형 → `_shared.mjs`의 BUILDER_ALIASES 별칭 해소

---

## Supabase 연동

- 읽기: `SUPABASE_ANON_KEY` — `api/_lib/supabase.js`
- 쓰기: `SUPABASE_SERVICE_KEY` — `scripts/collectors/_shared.mjs`
- `apartments_flat` VIEW: 7개 테이블 JOIN 평탄화
- RLS: anon = 읽기, service_role = 읽기+쓰기
- 응답 형식: `{ ok: true, data: [...], count: N, fetchedAt: "..." }`

## withHandler 래퍼

```js
export default withHandler({
  method: "POST",           // "GET", "POST", ["GET","POST"]
  cors: {},                 // 생략 = CORS 미적용
  rateLimit: "login",       // rateLimit.js LIMITS 키, 생략 = 미적용
  admin: true,              // verifyAdminToken, 생략 = 미적용
  handler: async (req, res) => { /* ... */ },
});
```

**미들웨어 순서**: CORS → Method(405) → RateLimit(429) → Admin(401) → Dispatch

| 패턴 | 설정 | 사용처 |
|------|------|--------|
| C (method only) | `{ method: "GET", handler }` | supabase/*, kakao, neis, dart, kosis, applyhome |
| B (admin) | `{ method: "GET", admin: true, handler }` | admin/users, admin/review |
| A (CORS+RL) | `{ method: "POST", cors: {}, rateLimit: "login", handler }` | auth/login, auth/verify, auth/kakao |
| Mixed | `{ method: ["GET","POST"], handler: { POST, GET } }` | consults, feedback(POST 손님 Bearer JWT / GET·PATCH·DELETE 관리자, 세션575) |

---

## 시계열 API

| 엔드포인트 | 테이블 | 캐싱 |
|-----------|--------|------|
| `GET /api/supabase/prices` | prices | s-maxage=3600 |
| `GET /api/supabase/unsold-history` | unsold_history | s-maxage=3600 |

- 파라미터: `apartment_id` (단일) 또는 `apartment_ids` (쉼표 구분, 최대 20개)
- ID 검증: `api/_lib/apartmentValidation.js` — `parseApartmentIds()` + `/^ah-\d+$/` 패턴
- 에러 응답: `{ ok: false, error: "메시지" }` (400/500)
- RLS: "Public read" 정책 (인증 불필요)
- `GET /api/supabase/presale-detail`(세션630): 그 단지의 `complex_key` 를 1회 읽어 **같은 묶음 행 전부**에서 일정 최신 1행(빈 날짜는 뒤로)·평형((공고번호, 모델번호) 한 벌)을 읽는다(열쇠 없으면 자기 id 만 · `(오)` 행은 서로 안 섞음 — 오피스텔 카드는 자기 id 만, 아파트 카드는 묶음에서 `(오)` 행을 뺌) — 수집기가 같은 묶음 동점 공고를 id 작은 행에 붙여도 카드(다른 행)에 일정이 뜨게. 응답 꼴 불변 · 세션659: 칸 `firstRecruitDate`(묶음 안 가장 이른 모집공고일, 없으면 null — 금융 탭 잔금 계획의 경과규정 갈래) 추가
- 세션635 다): `GET /api/supabase/apartments` 는 묶음 칸 5개(`complexKey`·`memberIds`·`materialId`·`noticeName`·`aliasIds` — 정보성, 배열 칸은 배열 아니면 null)를 통과 · `unsold-history` 는 복수 id 응답을 **한 달 한 값**으로 접는다(`mergeMonthlyRows` — 요청 순서 첫 id(재료 행) 값, 없으면 최댓값 · `prices` 는 회차별 행이라 그대로) · `/api/upcoming` 은 `memberIds` 포함으로 묻고 칸 없음 오류면 빼고 처음부터 다시, 지난 공고 교차 검증은 구성원 id 전부(200개씩)·카드 모집일보다 이전 공고 제외

## 인증 시스템 (세션 405 — 관리자+손님 2축)

- PBKDF2 해싱 (`api/_lib/auth.ts`, 레거시 SHA-256 자동 마이그레이션)
- HMAC-SHA256 JWT
- **비밀번호 로그인 = 관리자 전용** — `isAdminEmail()` (ADMIN_EMAIL env, timingSafeEqual 단일 출처. login/verify refresh/kakao 공유). 비admin = generic 401
- 가입(signup) 폐지 — 관리자 계정 생성/재설정은 `scripts/create-admin-user.mjs` (수동 1회성)
- 관리자 API 가드: `api/_lib/adminAuth.ts` — `verifyAdminToken`(withHandler `admin:true` 미들웨어용, generic 401) / `requireAdminGate`(세션 447 — consults 처럼 **단계별 응답**(401 인증/토큰/로그아웃 + 403 Forbidden)을 노출해야 하는 핸들러용 discriminated 결과)
- 의견 보내기(`api/feedback.ts`, 세션575): POST = 손님 `Authorization: Bearer <authToken>` → `verifyToken` → refresh 거부 → `isBlacklisted` → `kv.get(user:email)` → `isUserAccessDenied` 403 → kind 4종(`src/constants/feedbackKinds.ts`, `.js` 확장자로 import)·message 1~1000·`consent===true`·`ID_PATTERN` 재사용 → service key insert `site_feedback` → `api/_lib/telegram.ts sendTelegram`(HTML 이스케이프·`AbortSignal.timeout(15s)`·throw 없음·**이름·이메일은 알림에 넣지 않는다**) 실패해도 201. GET/PATCH(없는 id 404)/DELETE = `requireAdminGate`. rateLimit 키 `feedback: 5`(fail-open — 인증 뒤 쓰기). env `TELEGRAM_BOT_TOKEN`·`TELEGRAM_CHAT_ID`(production 만, 없으면 알림 skip).
- 업체 문의(세션577 A-12): POST /api/consults `consultType: "업체문의"`(로그인 불필요, 문의 모달 🏢 탭) — 회사·이메일·단지는 `message` 첫 줄들(표 컬럼 추가 없음). 저장 뒤 `api/_lib/telegram.ts formatConsultAlert`(담당자·연락처 포함, HTML escape) 로 텔레그램 알림 — feedback.ts 패턴(await, 실패해도 201). 다른 유형은 알림 0. 내용 하한 10자는 서버에서도(#637, 마지막 문단 기준). ⚠️ **알림에 개인정보를 싣기로 한 결정은 동의 문구(`useBizInquiry.ts`)와 `public/privacy.html` 을 같은 PR 에서 맞춘다** — 세션577 은 코드만 먼저 나가 고지가 비었다(검사관 C 🔴, 다음 세션 1순위)
- 상담 열람(GET /api/consults) = role admin 단독(`requireAdminGate`로 게이트, 세션 447). **페이지네이션(세션 425)**: `offset`/`limit` 쿼리(기본 50/상한 100) — `api/_lib/validators.ts parsePagination(query,{defaultLimit,maxLimit})` 공용 헬퍼(세션 447, admin/users 와 공유). `.range(offset, offset+limit-1)` + `.order("submitted_at",desc).order("id",desc)` tiebreaker. 응답 `count`(전체)=`count ?? 0` 폴백(supabase count=number|null). 프론트 AdminConsults "더 보기"로 append + id dedup

---

## 네이버 부동산 API 연동

참조: `scripts/collectors/naver-collect.py` (Python), `naver-listings.mjs` (Node.js)

### 엔드포인트

| URL | 용도 | 인증 |
|-----|------|------|
| `new.land.naver.com/api/search?query=` | 키워드 검색 | 없음 |
| `/api/complexes/{id}` | 단지 상세 | JWT + Referer |
| `/api/articles/complex/{id}` | 단지별 매물 | JWT + Referer |
| `/api/articles/{no}` | 매물 상세 | JWT + Referer |
| `/api/complexes/{id}/prices` | 시세 이력 | JWT + Referer |

### JWT 토큰
- 추출: 단지 페이지 HTML 정규식 `/"token":"(eyJ[A-Za-z0-9._-]+)"/`
- 유효기간: 3000초 (50분), 캐시 후 만료 전 갱신
- 401/403 시 자동 재발급
- **Referer 헤더 필수** — 없으면 403

### Rate Limiting
- 요청 간 1.0초 간격 (throttle)
- 페이지네이션 간 1.5초
- 재시도: 최대 3회, 지수 백오프 [3, 5, 10초]
- 429: 세션 리셋 + 백오프

### 핵심 규칙
- 면적 변환: `M2_TO_PYEONG = 3.3058`
- 분양권 판별: `realEstateTypeCode` in ["ABYG", "PRE"]
- 소프트 삭제: `is_active=FALSE` (DELETE 금지)
- 페이지네이션: `isMoreData=false`까지 반복 (페이지 수 가정 금지)

---

## 인증/세션

- admin 토큰 TTL 1h. 프론트 verify 폴링 15분 주기
- 토큰 블랙리스트: KV `bl:{hash}`, fail-open (만료가 2차 방어선)
- 로그아웃: 서버 토큰 무효화 + 프론트 sessionStorage 삭제
- 카카오 신규 사용자: role:"user", status:"approved" (승인 불필요)
- 카카오 KV: `user:{email}` + `kakao:{kakaoId}→email` 역참조 (TTL 90일). 막힌(정지·거절·대기) 회원의 로그인은 403 이고 역참조를 새 이메일로 바꾸지 않는다 — 이때와 관리자가 정지·거절할 때 역참조의 만료를 없앤다(이메일로 찾은 막힌 회원은 `kakaoId` 연동 저장 뒤 역참조를 적는다 · 만료되면 이메일을 바꿔 새 회원으로 들어온다). 단 찾은 막힌 기록에 다른 `kakaoId` 가 있으면 남의 것이라 403 만 하고 그 기록은 건드리지 않으며, 역참조는 지금 이메일로 90일
- 회원 탈퇴 `POST /api/auth/kakao-leave`(그집얼마 세션571): 카카오를 `prompt=login` 으로 한 번 더 거쳐 받은 인가 코드 + 지금 토큰 → 기록의 `kakaoId` 와 같을 때만 ① `v1/user/unlink` → ② `user:`·`kakao:`·`users:*` 5집합 삭제(MULTI · 상태 4집합을 훑어 같은 `kakaoId` 의 옛 이메일 기록까지 — 단 막힌(정지·거절·대기) 기록·관리자 이메일은 남기고, 역참조가 그것을 가리킬 때만 역참조도 남김) → 토큰 무효. ①이 실패하면 삭제 0. 코드 교환·주소 검증은 `api/_lib/kakaoOAuth.ts` 를 로그인과 같이 쓴다. ⚠️ `user:{email}` 에 새 칸·새 집합을 만들면 여기 삭제 목록도 같이 고치고, 이미 있는 회원의 `user:` 저장은 `{ xx: true }`(있을 때만 쓰기)로 — 겹친 탈퇴가 지운 기록을 되살리지 않게
- 가입 직후 번호 칸(그집얼마 세션571 · 스위치 env `KAKAO_PHONE_REQUIRED=true`, 기본 꺼짐): 새 가입인데 카카오가 번호를 안 주면 기록에 `needsPhone: true` → 로그인·verify·refresh 응답의 `user.needsPhone` 에 실림(`api/_lib/phoneRequired.ts needsPhone()` 단일 출처 — 관리자·번호 있는 회원 제외, 꺼져 있으면 칸 자체가 없음) → `POST /api/auth/kakao-consent` 의 `phone` 으로 저장(`src/constants/phoneNumber.ts` 를 화면과 같이 써서 확인, 카카오 꼴 `+82 10-…` + `phoneSource: "manual"`, 표시는 지움). 묻지 않은 회원·번호가 있는 회원의 `phone` 은 무시, 막힌 회원은 403. 나중에 카카오가 번호를 주면 손 번호를 덮는다. 화면 창으로만 막고 번호 없는 회원의 다른 API 는 막지 않는다.
- 카카오 탭 라우팅: role="admin"→admin, 그 외 전부 일반 손님(home/list — 레거시 expert record 도 user 정규화, 세션 405)

## 비로그인 블라인드 정책

> ⚠️ **블라인드 = UX 로그인 유도이지 서버측 데이터 보호가 아님 (세션 442 보안 감사 #4).**
> `GET /api/supabase/apartments` 는 인증 없이(`rateLimit:"proxy"` 만) `catsCache`(점수)와 전체
> 상세를 반환한다. 클라의 "??" 블러는 브라우저가 이미 받은 데이터 위 표시 처리일 뿐, `curl`·
> DevTools 로 우회 가능하다. 이는 의도된 제품 결정(점수는 공개, 로그인은 UX 유인) — 노출 데이터는
> 공개 부동산 분석값이라 비밀·PII 아님. **점수/상세를 진짜로 보호해야 하면** 이 엔드포인트에 JWT
> 게이트를 걸고 미인증 응답에서 `catsCache` 등 점수 필드를 strip 해야 한다(현재 미적용).

- AptCard: 점수 블러("??") + 지도 LoginPromptModal (상세는 세션 503 부터 비로그인도 열림)
- CompareSheet: 점수 "??" 텍스트 치환 (CSS blur 아닌 DOM 미노출), export/공유 숨김
- LoginPromptModal Analytics: trigger prop (detail/map), 4개 이벤트
- **상세는 비로그인에게 열려 있고 점수만 가린다 (세션 503, 단계 2-B)** — 신규 상세 진입 경로는
  `detail.handleOpenDetail` 을 그냥 쓰면 된다. 로그인 유도는 상세 안 CTA(`onRequestLogin`)가 맡는다.
  - ⚠️ **게이트를 되살리지 말 것.** 구글봇은 언제나 비로그인이라 게이트가 있으면 색인할 내용이 0 이 되고,
    sitemap 을 늘려도 통째로 헛수고가 된다. 회귀 가드 = `useLoginGate.test.js` "handleDetailGated 가 없다".
  - 점수를 진짜로 보호해야 할 때가 오면 게이트 부활이 아니라 **위 문단대로 API 응답에서 점수 필드를
    strip** 하는 쪽으로 간다(화면 가림은 우회 가능, 서버 strip 은 아님).
  - ~~세션 413 "모든 상세 진입 경로가 handleDetailGated 수렴 = 비로그인 시 LoginPromptModal"~~ 폐지.
    그때 막았던 3 구멍(`?detail=` 딥링크·지도 탭·분양결과)은 이제 **막을 대상이 아니라 열어야 할 입구**다.
- `api/lh/sales.ts`(세션 576): LH·마이홈 공공 창구를 손님 요청 때 바로 읽는다(DB 저장 0 · 한 번에 약 31번 부름 · s-maxage 5분이 하루 한도를 지킨다). 목록 기간 칸 = `PAN_ST_DT`·`PAN_ED_DT`(YYYYMMDD), 공지는 `SCH_ST_DT`·`SCH_ED_DT`(YYYY-MM-DD) — 틀려도 오류 없이 일부만 온다 · Vercel 의 `MOLIT_KEY` 는 2026-12-24 에 지금 쓰는 값으로 바꿨다(옛 값이면 모든 창구가 403) — 열쇠를 갈면 집 PC·GitHub·Vercel 세 곳을 같이
