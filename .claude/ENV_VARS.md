# 환경변수

> 발급처별 상세 + 공식 명세 URL = [API_REGISTRY.md](API_REGISTRY.md). 본 표는 변수명 + 용도 + 필수 여부 빠른 검색용.

## DB / 인증

| 변수 | 용도 | 필수 | 비고 |
|------|------|------|------|
| `SUPABASE_URL` | DB 연결 | O | Vercel + .env.local |
| `SUPABASE_ANON_KEY` | 읽기 전용 | O | API 레이어 |
| `SUPABASE_SERVICE_KEY` | 쓰기 | O | GitHub Secrets / 로컬만 |
| `KAKAO_REST_API_KEY` | 카카오 OAuth (서버) | O | VITE_KAKAO_JS_KEY와 분리 |
| `VITE_KAKAO_REST_API_KEY` | 카카오 OAuth authorize client_id (프론트) | O | `useKakaoAuth.ts:12`. **production만 설정** — preview/git 배포엔 없어 "카카오 로그인을 사용할 수 없습니다"(정상, 버그 아님) |
| `VITE_KAKAO_JS_KEY` | 카카오 (프론트) | O | 공개 키 |
| `KAKAO_REDIRECT_URI` | OAuth 콜백 URL | O | `https://미분양아파트.com/oauth/kakao/callback`. **정식 도메인 = `미분양아파트.com`**(xn--hg3bi2ac4o1ig57cnoa.com)만 카카오 콘솔 등록 → **카카오 로그인은 이 도메인에서만**. `mibunyang-peach.vercel.app`(vercel 기본 alias)는 미등록=KOE006(비로그인 검증만). 세션 416 박제 |
| `VITE_KAKAO_PHONE_SCOPE` | 카카오 전화번호 scope 토글 (프론트) | - | `true` 일 때만 authorize scope 에 `phone_number` 추가. **카카오 비즈앱 심사+동의항목 활성화 후에만 켤 것** — 심사 전 켜면 카카오 에러. 기본 미설정=OFF=기존 동작. 가이드: `docs/kakao-phone-consent-setup.md`. 세션 427 |
| `KAKAO_PHONE_REQUIRED` | 가입 직후 번호 칸 스위치 (서버) | - | 정확히 `true` 일 때만 켜짐, **기본 미설정=꺼짐**. 켜면 그 뒤 새로 가입했는데 카카오가 번호를 안 준 회원에게만 환영 창에서 번호를 받는다(이미 있던 회원은 안 물음). 다른 값(`1`·`TRUE`)은 꺼짐. 그집얼마 세션571 |
| `VITE_USE_SUPABASE` | DB 모드 전환 | - | `true` → Supabase, 아니면 로컬 JSON |

## data.go.kr (공공데이터포털) — 발급처 1

| 변수 | 쓰는 수집기 | 필수 | 비고 |
|------|------|------|------|
| `MOLIT_KEY` | molit-units / molit-building-info / collect-maintenance / collect-trades / collect-building-hub / collect-applyhome / collect-emergency / housing-permits | O | 일일 10,000건 공유 |
| `AIRKOREA_KEY` | collect-air-quality | - | 별도 쿼터, MOLIT_KEY와 분리 |
| `MOIS_POP_KEY` | population | O (population 활성 시) | 행정안전부 인구·세대현황 |
| `MOIS_SEX_AGE_KEY` | population-sex-age | O (population-sex-age 활성 시) | 행정안전부 성별·연령별 인구 |
| ~~`TAGO_KEY`~~ | (없음) | **불필요** | 세션 498(PR #337)에 버스 자료를 TAGO API → data.go.kr 정적 파일로 전환. `transport-tago.mjs` 의 `TAGO_KEY` 참조 0건(세션 548 실측). 새 환경을 꾸릴 때 발급받을 필요 없다 |

## KOSIS — 발급처 2 (회원당 인증키 1개)

| 변수 | 쓰는 수집기 | 필수 | 비고 |
|------|------|------|------|
| `KOSIS_KEY` | collect-housing-supply-ratio / collect-market-stats / collect-unsold-kosis / collect-fertility-rate / collect-jeonse-price-index / collect-sale-price-index / collect-medical-access / collect-regional-economy / housing-permits (+ `collect-data.mjs`) | O (KOSIS 활성 시) | 모든 통계표 공용. 세션 548 실측 목록 — 단정 전 `grep -lE 'process\.env\.KOSIS_KEY\b' scripts/collectors/*.mjs` |
| `KOSIS_MIGRATION_KEY` | migration / collect-avg-income (+ `data-fill.mjs` envKeys) | O (migration 활성 시) | 별도 발급 키 (세션 232) |

> ⚠️ **두 KOSIS 키는 GitHub Actions 에서 쓰이지 않는다** (세션 288~289: kosis.kr 이 해외 IP 를 차단 → KOSIS 수집기 전부를
> 로컬 러너 `scripts/kosis-local-runner.mjs` 로 이전. 세션 548 실측 = 워크플로 yml 의 `KOSIS_*` 주입 0건).
> 즉 이 키들은 **`.env.local` 에만 있으면 된다** — GitHub Secret 을 새로 등록하거나 회전할 때 빠뜨려도 수집은 안 멈춘다.

## info.childcare.go.kr — 발급처 3 (data.go.kr 아님)

| 변수 | 쓰는 수집기 | 필수 | 비고 |
|------|------|------|------|
| `CHILDCARE_API_KEY` | childcare-info | O | cpmsapi021 시군구 집계 |
| `CHILDCARE_BASIC_API_KEY` | childcare-detail | O | cpmsapi030 어린이집 70 필드 상세 |
| `CHILDCARE_JEJU_KEY` | childcare-info-jeju | O | cpmsapi017 제주시·서귀포시 (cpmsapi021 미보유 보완) |

## Kakao Developers — 발급처 4

| 변수 | 쓰는 수집기 | 필수 | 비고 |
|------|------|------|------|
| `KAKAO_KEY` | collect-childcare / collect-police / environment / geocode-missing / infra-kakao / noxious / reverse-geocode / schools-neis / transport-tago | O (인프라 수집 활성 시) | 카카오 로컬 API REST 키 |
| `KAKAO_REST_KEY` | (미사용·폐기) | - | 코드 사용처 0 — noise-estimate 도 KAKAO_KEY 사용 (세션 494 인벤토리 실측) |

## 기타 단일 발급처

| 변수 | 쓰는 수집기 | 필수 | 비고 |
|------|------|------|------|
| `FINLIFE_API_KEY` | finlife (금감원 금리) | - | 미등록 시 빈 배열 |
| `NEIS_KEY` | schools-neis | - | 나이스 교육정보 개방포털 |
| `SCHOOLINFO_KEY` | schools-neis | - | 학교알리미 학생수(학군 밀도 보정 ±5 원점수). ⚠️ **운영 워크플로 2개(`collect-schools.yml`·`collect-naver-listings-incremental.yml`)에만 있고 로컬 `.env.local` 엔 없다** — 없으면 같은 단지 학군 점수가 달라진다(세션567 실측 63 vs 68). 그래서 로컬 **실제 쓰기**는 시작 전에 멈춘다(`--dry-run`·`--rescale-only`·CI 는 그대로). 학교 점수 반영은 `collect-schools.yml`(`ids` 입력)로 |
| `DART_KEY` | dart-builders | O (DART 활성 시) | OpenDART 시공사 신용 |
| `SGIS_CONSUMER_KEY` | sgis-map-emd (`_sgis-api.mjs`) | O (SGIS 매핑 활성 시) | SGIS(국가데이터처) 오픈API 서비스 ID — 인증 토큰 발급용. 이름은 그집얼마·그상가얼마와 같게 합의(세션614). 키 하나를 세 레포가 공용 · 일일 5만 회(공식 두 페이지 상충 — 미확인) |
| `SGIS_CONSUMER_SECRET` | sgis-map-emd (`_sgis-api.mjs`) | O (SGIS 매핑 활성 시) | SGIS 오픈API 보안키 — `SGIS_CONSUMER_KEY` 와 짝. 없으면 수집기가 시작 전에 exit 1 |

## 솔라피 분양 알림 문자 — 맥미니 `.env.local` 에만 (그집얼마 세션585)

> `scripts/notify-subscribers.mjs` 가 읽는다. 넣는 파일 = 맥미니 `~/services/mibunyang/.env.local`(다른 집 수집이 읽는 그 파일 · 본체 것과 따로다). 값은 사장님이 직접 넣는다. **따옴표 없이** 적는다(`loadEnv` 는 따옴표를 떼지 않는다). 본체와 깃허브에는 넣지 않는다 — 보내는 곳은 한 곳.

| 변수 | 용도 | 필수 | 비고 |
|------|------|------|------|
| `SOLAPI_API_KEY` · `SOLAPI_API_SECRET` | 솔라피 발송 열쇠 | O | 열쇠의 허용 IP 에 집의 바깥 인터넷 주소를 직접 적는다(모든 IP 허용은 안 됨 — [공지](https://solapi.com/notices/20261109-230704)). 권한을 골라 만든다면 셋: `message:send-lms`(장문 보내기) · `block:read`(080 거부 목록) · `cash:read`(잔액) — 하나라도 빠지면 403([문서](https://solapi.com/developers/api/authority)) |
| `SOLAPI_SENDER` | 등록된 발신번호 | O | |
| `SUBSCRIBERS_OPT_OUT_SECRET` | 문자 속 「알림 그만 받기」 주소의 서명 | O | **Vercel 의 값과 같아야 한다** — 다르면 문자 속 거부 주소가 전부 안 열린다. 구하는 법은 아래 |
| `NOTIFY_TEST_PHONE` | 견본 문자를 받을 번호 | 시험 때만 | `--test` 는 스위치가 꺼져 있어도 한 통이 실제로 나간다 |
| `NOTIFY_LIVE_ON` | 실제 발송 스위치 | - | 글자 그대로 `true` 일 때만 켜짐, 그 밖은 꺼짐(모의 기록만). 켜고 끄기는 사장님이 `.env.local` 에 직접 |
| `NOTIFY_SITE_BASE` | 거부 주소의 도메인 | - | 넣지 않는다 — 비면 코드 기본값 `https://미분양아파트.com` |

같이 쓰는 이름: `SUPABASE_URL` · `SUPABASE_SERVICE_KEY` · `TELEGRAM_BOT_TOKEN` · `TELEGRAM_CHAT_ID`(없으면 멈춤 알림이 조용히 안 간다).

- **집의 바깥 인터넷 주소 보기** = 맥미니와 같은 공유기에 물린 컴퓨터의 크롬에서 `checkip.amazonaws.com`. 바뀌었으면 솔라피 콘솔 「API Key 관리」에서 그 열쇠의 허용 IP 를 고친다(2차 인증). 집 주소인데 해외로 막히면(`OverseasAccessBlocked`) 맥미니의 VPN 을 끄고, 그래도면 콘솔 「회원정보 → 해외 IP 발송 예외 허용」([공지](https://solapi.com/notices/20261110-114341)).
- **`SUBSCRIBERS_OPT_OUT_SECRET` 구하기** = Vercel 프로젝트의 환경 변수에서 값을 볼 수 있으면 그 값을 옮긴다. 볼 수 없는 종류면 새 값을 만들어 Vercel 과 맥미니에 같이 넣고 Vercel 을 다시 배포한다 — 이미 나간 문자의 거부 주소는 그때부터 안 열리므로 첫 발송 전에만.
- **값이 같은지 보기** = 견본 문자 속 거부 주소를 열어 단추까지 누른다. 「이미 지워진 신청입니다」면 같고, 「주소가 올바르지 않습니다」면 다르다.
- **문자 끄기** = `.env.local` 의 그 줄을 `NOTIFY_LIVE_ON=false` 로 바꾼다. 줄을 지우거나 값을 비우면 같은 폴더 `.env` 에 `true` 가 있을 때 그 값이 살아난다(회차는 돌며 모의 기록만 남기고, 080 으로 거부한 번호의 신청은 계속 지운다). **회차까지 멈추기** = 맥에서 `rm ~/services/mibunyang-mac/ON.notify`.
- **PR 을 되돌리는 차례** = 문자 끄기 → 회차 멈추기 → 예약 내리기(맥에서 `launchctl bootout gui/$(id -u)/com.dduno.mibunyang-notify`) → PR 되돌리기. PR 부터 되돌리면 깃허브의 월요일 14:00 예약이 살아나 두 곳에서 같이 돈다.
- **손으로 돌릴 때** = 발송 회차가 도는 중이면 둘째는 한 통도 안 보내고 그만둔다(한 컴퓨터 안에서만 — 본체 등 다른 컴퓨터에서 돌리지 않는다).

## MCP 서버 운영 메모 (세션 439 감사 기록)

- **프로젝트 `.mcp.json`** = `supabase-readonly`(HTTP, read_only) 1개만. MCP 최소주의 — "신기해서 붙인 도구" 0.
- **`settings.local.json` `disabledMcpjsonServers`** = `["vercel", "supabase", "supabase-readonly"]` 로 셋 다 **개인 로컬에서 비활성**. 이유:
  - **CLI 우선 원칙** (`.claude/rules/mcp-vs-cli.md`, 글로벌) — Supabase/Vercel 조회·배포는 로컬 CLI(`npx supabase`·`npx vercel`·`gh`)가 MCP 보다 정확. `.env`/앱에 인증 context 이미 잡힘.
  - 세션 38 사고 답습: Supabase MCP 가 organization 첫 프로젝트만 반환해 30분 헛다리 → 사장님 "mcp 보다 cli 가 낫지 않아?" 지적.
- **DB 조회는 코드로**: `getSupabase()` (`scripts/collectors/_shared.mjs`) + service key 로 직접 쿼리하는 패턴이 표준. read_only MCP 는 필요 시 local 에서 다시 켤 수 있게 `.mcp.json` 에 정의만 보존.
- **마이그레이션 적용**: Dashboard SQL Editor 수동 실행이 표준 (`.claude/rules/workflows/workflow-name-hallucination.md`). CLI `supabase db push` 는 `settings.json` deny.
