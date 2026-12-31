# 컴포넌트 규칙

> UI 컴포넌트 수정 시 반드시 이 규칙을 따를 것.

## memo() 컴포넌트

> ⚠️ **개수는 휘발성 = 드리프트 단골** (세션 452·456 교훈). 아래 숫자는 박제값이 아니라 참고용 —
> 진실의 원천은 실측: `grep -lE "memo\(function|= memo" src/components/<그룹>/*.tsx | grep -v test | wc -l`.
> 컴포넌트가 늘면 숫자만 고치지 말고 이 실측 명령으로 확인. (2026-06-29 세션456 실측 반영)

| 그룹 | 개수 | 위치 | 컴포넌트 |
|------|------|------|---------|
| 소비자 | 20+2(세션575) | `src/components/` | CatPanel, AptCard, CompareSheet, ShareSheet, ConsultForm, DetailModal, LoginPromptModal, **FeedbackFab·FeedbackForm**(세션577부터 "문의" 버튼·"문의하기" 모달 — 의견 탭은 로그인 필수·업체 문의 탭은 로그인 불필요, z 310, 지도 탭 미렌더, 휴대폰(!isPC) 상세 모달 열리면 미렌더 — 입구는 상세 아래 「이 단지 문의하기」(세션714 ⑳ · 옛 CTA 바 위 131px·세션594 S6 빈 칸 폐지), 종류 기본 선택 없음, 세션575), LineChart, RegionChipBar(지역 칩+★관심지역, 세션 406), PresaleResultList(분양결과 — 잔여세대 경쟁률, "1순위" 표기 금지, 세션 406), **HelpHint**(제목 옆 ? 도움말 — Tooltip+IconHelp 재사용, `<HelpHint text label/>` 한 줄로 어느 탭이든 재사용, 세션 411), primitives.tsx 내부(Bar/ScoreBadge/Radar/EmphasisBadge/Skeleton 3종) |
| 홈 | 7 | `home/` | HomePage, WidgetCard, MapEntryWidget(M2: 로그인 시 MapView compact 미니지도 임베드 + 뷰포트 진입 lazy), UpcomingWidget(세션 415 빈상태 정리 — 완전빈 단일안내/부분빈 "임박한 청약은 없어요"), TopPicksWidget, MarketSummaryWidget(지역 막대 = 시도별 공식 미분양 세대수 `sidoUnsold`, 세션719 · 세션 415 칸별 클릭 동선 — onCellNav prop, nav 있는 칸만 button, home_market_nav 계측), **RecentlyViewedWidget**(최근 본 단지 가로 스크롤 위젯 — localStorage·MAX_RECENT 8·rank=0 순위배지 숨김·삭제단지 스킵·지우기 버튼, 세션 429) (세션 404 M1 신설, 세션 406 표 등재) |
| 섹션 | 14 | `sections/` | HeaderSection, SearchFilterBar, AptListSection(내부 2개), AdminLoginForm, InfoPage, BottomNav, **MapView**(카카오 지도 패스스루 — `<KakaoMapView {...props}/>` memo 래퍼. 세션 435~448 네이버/카카오 provider 토글이 있었으나 세션 449에 네이버 전면 제거[v3 POI API 부재·두 SDK 버그표면 2배]. App·MapEntryWidget 의 import 경로·번들 청크 분리·MapView.test.jsx 보존 위해 파일 유지, 세션 449), **KakaoMapView**(구 MapView 본문 — 점 보기 마커+클러스터+색칠/인프라+현위치+GPS 자동 동네, 세션 435 분리), **InfraOverlay**(지도 위 주변시설 아이콘 토글 — 8 카테고리[지하철·병원·마트·학교·학원·편의점·약국·카페], 카카오 Places categorySearch 실시간, **단지 선택 시 그 단지 좌표 기준** 검색·미선택 시 화면중앙 폴백, 카테고리 단일출처 `infraCategories.ts`, 카카오 전용, 세션 448), SelectedAptCard (+ 비-memo 헬퍼 `markerSvg.ts`[buildMarkerSvg·shortPrice·MARKER_* 상수·**MY_LOCATION_DOT_SVG**(현위치 파란점, 세션 448 4곳→1), import.meta.env 0 순수 모듈 — 세션 416 분리]·`kakaoMapHelpers.ts`[KAKAO_KEY·SDK·getKakaoMaps]·**`mapShared.tsx`**[지도 공용 표현계층 — `MapShell`(forwardRef 루트 div+높이 3분기 calc+border/radius fullscreen 분기+error 오버레이, mapRef 위임)·`MyLocationButton`(memo, 📍 현위치 버튼), 카카오 지도 껍데기 추출, SDK 로직 무관, 세션 448]) |
| 상세 | 32(세션678 실측 · `ls detail/*.tsx` 시험 제외 · `PriceTable` 은 세션675 PR-B 에서 지움) | `detail/` | **PricePositionBox**(시세 탭 맨 위 비교 상자 — 범위 머리 줄·비교 표·동네 사실·출처, 세션589·609·651·661), **AreaTradeTable**(그 바로 아래 「이 단지 평형별 실거래」 표, 세션662), PriceChart, UnsoldChart, SchoolInfo, PresaleInfo, LoanAnalysis, LoanRatesSection, **DataSectionBlock**(공공데이터 섹션 1개=자체 접힘+자체 박스+부가블록 3종, 세션 408 D2a — 구 DataSections 해체), **SourceComparison**(시세 탭 "같은 값을 두 곳에서 재봤어요" — 공공↔네이버 4행 대조표+매물 칩+각주. `_fallback*` 폴백이면 우리 열 "미수집"[같은 네이버 값 두 열 = 거짓 상호검증 차단]. 차이 색 중립, 세션 507 PR-2), **RegionStats**(분양 탭 "이 지역 통계" 묶음 — 세션 507 PR-2 서랍을 세션591 에 접힘 없이: 제목 줄 "이 단지 값이 아니라 {gu}·{region} 통계예요" · MarketStatsCharts 작은 추이 칸 5개(기준 연·월, 초기분양율만 분기) · 눈금 4개[계약해제율·주택보급률·인구 증감·6개월 거래 — 세 점은 `scoringTiers` 상수에서] · 작은 글자 한 줄[순이동·출산율·의사수·병상수, `constants/regionStatsFields` REGION_STATS_ROWS], 줄마다 동네 접두, 도넛 없음[도넛=단지 채움률 기호라 지역값에 오용 금지]), **BuilderCard**(분양 탭 시공사 — 이름 칩 + 부채비율 눈금[`BUILDER_DEBT_TIERS`], 신용등급 칩은 세션591 사장님 결정으로 뺌[부채비율 계산값]), **CategoryMiniCard**(종합 탭 카테고리 요약 미니카드 — 점수+등급+결론 1줄[catVerdict]+탭하면 점수 탭 자동 펼침, 세션 409 D2b), **ProfileWeightBar**(종합 탭 "왜 이 점수인지" 가중치 막대 — getTopCats 상위3 카테고리 가중치% 가로막대[기여분 숫자 미표시·비중만], 세션 434. 강점/보완 1줄은 세션508 PR-3a 로 `aptVerdict`[종합 탭 판정 한 줄]로 이관), HighlightField, **TransportCard**(입지 탭 교통 상세 카드 — subwayName·subwayLines·busRoutes·busStopNames·icDist·ktxDist 6필드, 기본 접힘, 센티널 문구는 `FIELD_META.fmt` 재사용, 세션508 PR-3b B1 — `InfrastructureSection` 폐지[죽은 코드, pairs 실사용 0]를 대체), **BuildingInfoCard**(종합 탭 "건물 정보" 카드 — maxFloor·corridorType·heatFuel·primaryDirection·floorAreaRatio·buildingCoverageRatio·layout 7필드, 기본 접힘. 7필드가 전부 비면 카드 자체를 안 그림[hasAny]. `floors`(층수 범위 문자열)는 카드에서 뺐다 — maxFloor 와 갱신 주기가 달라 어긋나는 306곳(18.1%), `INTERNAL_ONLY_FIELDS` 로 이동(관리자 표에는 그대로). ⚠️ **`layout` 만 `FIELD_META.fmt` 재사용 금지** — 그 fmt 는 `${v} (${sc}점)` 로 점수를 문자열에 박아, 비로그인이 도달하는 종합 탭에서 쓰면 점수 블라인드가 우회된다(전용 `fmtLayout`). 향 색은 `dataValueColor` 규칙 답습, 세션508 PR-3c-2), AdminScoreBreakdown, AdminUnitSupply, **AdminDataAudit**(138필드 표+관리자 완성도+fullFields 토글 — 세션 408. 세션 409 D2b 로 AdminScoreBreakdown·AdminUnitSupply 와 함께 관리자 탭[sec-admin]으로 이동) (관리자 인사이트 — 세션 405 전문가 대시보드 이식, adminLoggedIn 게이트+lazy) |
| 필터 | 8 | `filters/` | FilterButton, FilterDropdown, RegionPanel, BudgetPanel, AreaPanel, SortPanel, DetailPanel, PresetPanel |
| 관리자 | 7 | `admin/` | AdminDashboard, AdminHelpGuide, AdminConsults, WeightEditor, WeightTable, ScoreBreakdownPreview + 1 (단, `admin/` 폴더에는 memo 아닌 **CollectorMonitoring/StatsSection/UserCard/UserList 4개** 추가 존재) |

> **전문가 그룹(`expert/` 9개)은 세션 405 에 폐지** — 자료는 상세 모달 관리자 인사이트(AdminScoreBreakdown·AdminUnitSupply·AdminDataAudit 138필드 표[세션 408 D2a 로 구 DataSections adminMode 분리])와 AdminConsults/AdminHelpGuide 로 이식. 결정 문서: `docs/superpowers/specs/2026-06-12-expert-role-abolition-decision.md` |
| 아이콘 | 1 | `icons.tsx` | 내부 공용 memo 1개 (IconClose 등 9개 아이콘은 순수 SVG 함수, memo 래핑 안 함) |

- 반드시 `memo(function Name(...) { ... })` 패턴 유지
- memo 효과를 위해 콜백은 `useCallback`으로 안정화 필수

---

## 접근성 규칙

- ARIA 속성 제거 금지 (role, aria-pressed, aria-selected, aria-current, aria-live)
- 터치 타겟: 필터/정렬 버튼 minHeight 36px+, 네비 버튼 minHeight 44px+
  - ⚠️ 36px 는 **터치(모바일·태블릿) 기준**. 데스크톱(isDesktop ≥1024, 마우스)만 32px 납작 허용 — 정렬칩·상세토글·시공사 select 가 `isDesktop ? 32 : 36` (세션 483, 세션 481 목업 "PC만 납작" 합의). 태블릿(isPC 768~1023)은 터치라 36 유지.
- 폰트 크기: 최소 10px (8px 금지)
- 색상 대비: C.muted = `#6B7280` (WCAG AA 4.6:1) — 더 밝은 색 변경 금지
- 키보드 접근: 카드 `tabIndex={0}`, `role="button"`, `onKeyDown` 유지

## 크로스브라우저 규칙

- `100dvh` 사용 (`100vh` 금지 — iOS Safari 주소창)
- `inset: 0` 금지 → `top:0; right:0; bottom:0; left:0` (Safari <14.1)
- SVG 텍스트: `dy="0.35em"` 사용 (`dominantBaseline` 금지 — Firefox <128)
- iOS Safe Area: 하단 네비 + Toast에 `env(safe-area-inset-bottom)` 필수

---

## 관리자 인사이트 규칙 (세션 405 — 구 전문가 페이지 규칙 승계)

- 모든 신규 블록은 `adminLoggedIn` 게이트 + lazy import — 소비자 화면/번들 영향 0 (게이트 가드 테스트 의무)
- 모든 필드 개별 표시 필수 (AdminDataAudit, fieldMeta.ts `FIELD_SECTIONS` 9섹션 전수 — 정확한 개수·섹션 구성은 fieldMeta.ts 가 진실의 원천, 박제 금지)
- 스코어링 중간 계산 과정 투명 표시 (AdminScoreBreakdown — 적정가 과정·기여도·가중 합계)
- catKeys는 `orderedCatEntries(res.cats)` 로 추출 — 필드 목록을 손으로 적지 않는다는 **기존 취지는 그대로**이고, 거기에 표시 순서만 `CAT_DISPLAY_ORDER`(`constants/catOrder.ts`)로 고정한다. `Object.keys(res.cats)` 직접 사용 금지 — 그 순서는 서버 `catsCache` 의 JSON 직렬화 부산물이라 수집기 변경만으로 화면이 조용히 뒤집혔다(세션 487). 존재하지 않는 카테고리는 자동으로 빠지고, `catOrder.test.ts` 가 6개 전량·중복 0 을 잠근다.
- 관리자 "수집기 상태"(`admin/CollectorMonitoring.tsx`) 마커 색(세션571) — `collectorLabels.ts` `describeRunMarker` 가 `error_message` 마커를 푼다: `WARN_STEPS`·`REGION_UNRESOLVED`·`APPLYHOME_NO_DATE` = 노랑(warn), `STEP_FAILED`·그 밖 = 빨강. success + warn 마커면 배지 "성공(경고)". 마커 형식의 정본 = `scripts/record-pipeline-run.mjs`·`scripts/collectors/_shared.mjs`.

---

## 주요 컴포넌트 구조

### App.tsx

Hook + useMemo + 콜백 + 탭 라우팅 + isDesktop prop 스레딩 + trackEvent

### 섹션 컴포넌트 (`sections/`)

| 컴포넌트 | 줄 | 역할 |
|---------|-----|------|
| HeaderSection | ~370 | 데스크톱: 상단 바 60px + 손님 네비 4개 / 모바일: 화이트 헤더 + HelpModal(= InfoPage, 세션577) |
| SignupPage | ~160 | 회원가입 화면(주소 `/signup` · 비로그인 머리 칸 「회원가입」 단추가 입구, 로그인하면 단추 대신 v3.0). 받는 항목 표는 `public/privacy.html` 1항 가와 뜻이 같아야 한다 — 카카오 동의항목 심사가 이 표를 본다 |
| SearchFilterBar | ~590 | 드롭다운 오케스트레이터 (7개 FilterButton[지역/금액/면적/정렬/추천/상세/**검색**] + 패널 + 칩 + undo). 검색=단지명·지역 input(세션 419, `searchMatch.ts` 부분일치, 펼쳐지는 드롭다운, 활성판정 trim·표시 raw, 칩 "검색: X ✕") |
| AptListSection | 53 | 카드 그리드 (isDesktop 3컬럼/isPC 2컬럼) · 「미분양 기록만」이 켜졌을 때 안내 한 줄(`unsoldRecordOnly`, 세션719) |
| KakaoMapView | ~290 | Kakao Map (마커+클러스터+현위치+인프라). `MapView` 는 이 컴포넌트로 패스스루(세션 449). 마커 SVG는 `markerSvg.ts buildMarkerSvg`(세션 416 분리 — 둥근 말풍선+흰 테두리+도형 그림자 rgba(0,0,0,0.22), 가격배지/무가격핀, selected 인자로 강조 1.15배). M2 prop 3종: `height`·`compact`(위젯 모드 — 컨트롤 숨김+휠줌 차단)·`onSelect`(선택 미러, ref 격리 — 마커 effect deps 추가 금지). **M3 prop 2종(세션 413)**: `getViewport`·`onViewportChange`. `didFitRef=false` 첫 마커 fit 1회(전국 리셋 억제). **선택 마커 강조(세션 416)**: `markerByIdRef`(apt.id→marker) 마커 effect 매 run 재채움[stale 차단]+강조 effect `deps=[selected]`만[전체 재생성 회피]+`__normalImage` 보관[복원]+`setImage` 강조+`setZIndex(50)`+`clusterer.redraw()`[복원/강조 실제 시만, setImage auto-redraw 미보장]. 전국뷰(레벨≥5)=클러스터 묶임이라 강조는 줌인 시 보임. 미니지도(MapEntryWidget)는 의도적 미연결(idle 오염 회귀 방지). **세션 417 prop 3종**: `deferredRegion`·`deferredGu`(지역/시군구 변경 시 그 지역 단지로 자동 클로즈업 — 마커 effect 내 didFitRef 옆 `else if` 분기, `prevRegionRef`/`prevGuRef` "직전과 다를 때만" fit[정렬/예산엔 발화 0=수동 위치 보존], setBounds padding 40/24/40/24+과도줌 클램프 시도 `REGION_FIT_MIN_LEVEL=8`/구 `GU_FIT_MIN_LEVEL=4`[클러스터 경계 5보다 아래=개별 마커 풀림], "전체"는 fit 안 함. 원시 filterRegion/Gu 아닌 deferred[stale 회피]. 미니지도엔 미연결)·`fullscreen`(전체화면 — border:none+radius0, 높이 calc 불변[필터바 위 그대로=잘림 방지]. App 지도 탭 div `width:100vw+marginLeft:calc(-50vw+50%)` 풀블리드+index.html `html,body overflow-x:hidden`[가로 스크롤바 방지]). **마커 클릭 1단계화(세션 417)**: click=`setSelected`(강조)+`onDetailRef.current`(바로 상세) 둘 다. `onDetailRef` 미러(onSelectRef 답습)=마커 effect deps 오염 0. **세션 503(2-B)**: 비로그인도 마커 클릭으로 상세가 그대로 열린다(점수만 블라인드) — 옛 "비로그인→로그인 모달" 게이트는 폐지 |
| BottomNav | ~90 | 하단 네비 (isDesktop → null) — 손님 4탭(목록·지도·📅 곧 분양·문의), 세션577 |

> **production 콘솔 노이즈 진단 (세션446 — 재조사 금지, 실증 완료)**: 콘솔의 ① "화면마커/클러스터원/1초 FPS"(`[네이버지도 성능]`) 로그 도배와 ② CSP `'unsafe-eval'` 차단 에러는 **둘 다 우리 코드가 아니라 브라우저 확장 프로그램이 주입한 스크립트** 출처다. 실증: 우리 번들 3개(`index`·`vendor`·`rolldown-runtime`)+`index.html` 인라인+카카오 SDK(`kakao.min.js`) **전수 grep 0건** — "화면마커"·"requestAnimationFrame FPS 측정"·`eval(`·`new Function(` 모두 0. 콘솔의 VM369~ 번호 = 동적 주입 특징. 그 주입 스크립트가 네이버지도 DOM(당시 NaverMapView 클러스터 `width:44px;border-radius:50%`)을 세며 eval 로 FPS 측정 → 우리 CSP 가 eval 을 막아 ② 에러 발생(= **CSP 가 외부 주입을 정상 차단** = 보안 작동). **결정 = 손대지 않음**: 우리 코드 결함 0, 손님 브라우저엔 안 뜸(특정 확장 설치 사용자만), `'unsafe-eval'` 추가는 보안 약화라 금지. 확인법 = 시크릿 모드(확장 off)에서 로그 사라짐. (세션 449에 NaverMapView 자체를 제거 — 이 확장 노이즈는 외부 확장 출처라 우리 코드와 무관했고, 네이버 DOM 이 없어진 지금은 그 확장이 무엇을 세는지만 바뀔 뿐 결론[손대지 않음]은 동일.) ⚠️ **세션446 본인 착시 2회**(처음 "카카오 SDK 로그"로 오판) — `.claude/rules/meta/tool-output-illusion-guard.md` §"grep 0건 출처 추측 금지" 답습.

### 상세 컴포넌트 (`detail/`)

| 컴포넌트 | 줄 | 역할 |
|---------|-----|------|
| DetailModal | ~390 | 모달 컨테이너 (isDesktop 760px, ARIA dialog). 세션 407 D1: 콘텐츠 교체 탭(activeTab+visited keepMounted, 관리자=전 패널 마운트) + CTA sticky bottom 바. 세션 408 D2a: 공공데이터 8섹션 주제별 탭 분산. 세션 409 D2b: 종합 탭에 CategoryMiniCard 6개(점수+결론, 클릭 시 점수 탭 해당 카테고리 자동 펼침 — jumpSeqs[k] 단조 증가 key 로 1개만 리마운트). 관리자 인사이트 3종을 **관리자 탭(sec-admin)**으로 분리(sections useMemo, 소비자 6탭/관리자 7탭). **세션 410 D3**: 탭 전환 페이드(panelStyle animation + FADE_KEYFRAMES `<style>` + print CSS 무효화 + reduced-motion) + **ARIA tablist 정석 role=tab**(패널 role=tabpanel+aria-labelledby, isMounted 조건부 aria-controls) + analytics(handleTabChange 에서 `detail_tab_view {tab,previous_tab}`) + 관리자 로그아웃 시 빈 화면 fallback(sections.some(activeTab)). CatPanel 은 점수 탭에서 순수 점수만 |
| PriceChart | 43 | 분양가 추이 SVG (usePriceHistory + siblingIds) |
| UnsoldChart | 45 | 미분양 추이 SVG (useUnsoldHistory + siblingIds) — 지자체 명단(`unsoldSource==='govlist'`)이고 수를 아는 단지만(세션719 — 다른 출처의 이력은 통계청 비례배분이 섞였다) |
| PresaleInfo | 130 | 네이버 분양정보 (가격카드/일정/링크/Analytics) |
| DataSectionBlock | ~120 | 공공데이터 섹션 1개 렌더(자체 접힘 더보기 + 자체 박스 + 부가블록 3종 NearbyFacilities/PriceByFloor/AnnouncementLink). 섹션 정의·fieldsOf·dataValueColor 는 `@/lib/dataSections`(4그룹 상수 OVERVIEW/LOCATION/PRICE/PRESALE). 세션 408 D2a 로 구 DataSections.tsx(152줄, 단일 토글 8섹션) 해체 |
| CategoryMiniCard | ~70 | 종합 탭 카테고리 요약 미니카드 — 점수+등급(gr)+결론 1줄(`@/constants/catVerdict` catVerdict). 클릭 시 점수 탭 해당 카테고리 자동 펼침(DetailModal jumpSeqs key). 강조=테두리+"중점" 칩(★ 없음). 세션 409 D2b |
| AdminDataAudit | ~115 | 관리자: 138필드 전수 표(FIELD_SECTIONS 9섹션 fullFields 토글) + 관리자 기준 완성도 + ★중점 강조. 구 DataSections adminMode 분리(세션 408 D2a). 세션 409 D2b 로 관리자 탭(sec-admin) 소속 |
| AdminScoreBreakdown | 150 | 관리자: 적정가 산출 과정·가중치 기여도·최종 가중 합계·도시등급·인쇄 (구 ExpertScoreBreakdown+Summary 이식, 세션 405) |
| AdminUnitSupply | 76 | 관리자: 동/호수 3칸 + 청약홈 평형별 공급 표 (구 ExpertUnitPlaceholder 이식, usePresaleDetail units 유일 소비처) |

### 프리미티브 (`primitives.tsx`)

| 컴포넌트 | 역할 |
|---------|------|
| Bar | 수평 프로그레스 바 |
| ScoreBadge | 원형 점수 인디케이터 (SVG circle) |
| LineChart | 시계열 SVG 라인 차트 (다중 라인, 터치 툴팁 3초 auto-dismiss) |
| Radar | 6점 레이더 차트 |
| EmphasisBadge | 프로필 상위 카테고리 "★ 중점" 배지 (CatPanel·ExpertFieldTable 공용, `background?` 옵셔널) |

### AptCard

- `isDesktop`: shadowMd, borderRadius 16, fontSize 16
- `isFav`: 관심매물 하이라이트 (border 색상)
- `moveInDone` (준공 + 미분양 0): opacity 0.55. **판정은 `unsold`(수) 기준**(세션 445) — `unsoldRate`(%)는 100% 초과 폭발값이 null 로 무력화돼 있을 수 있어, 미분양 단지가 "입주완료"로 둔갑하던 회귀 방지(classify.ts:33·hideNoUnsold 필터와 일치)
- **칩은 `src/constants/cardChips.ts` 가 단일 출처**(세션 510 PR-4). 카드는 만들어진 칩을 층별로 그리기만 하고, **조건·문구·성격·순서를 이 파일에 다시 적지 않는다.** 옛 구조는 25종이 JSX 안에 흩어져 ①몇 개가 뜨는지 아무도 못 셌고 ②무엇이 강점인지 코드가 몰랐다(2026-08-10 운영 n=1,646 실측: 한 장에 중앙 11개·최대 16개).
  - 층: `status`(분양단계·입주상태) · `core`(가격 판정·입지·안전등급) — 둘 다 상한 없음 / `good`·`bad` — **각 2개까지** / `hidden` — 나머지 전부, "지표 N개 더"로 그 자리에서 펼침. **정보를 지우지 않는다.**
  - 재측정: 첫눈에 보이는 칩 중앙 **7개**(최대 9), 접힘 중앙 3개(최대 7).
  - 순서는 **점수 엔진이 실제 깎는 폭**에서 나왔다. 심각도로 계급을 자르고 같은 계급 안에서만 희소성으로 겨룬다 — **곱하면** 드문 항목이 치명적 항목을 밀어낸다(학군C 7.5 > 적정가비쌈 4.3). 임계값 근거(학군 A=84.4%·향 남쪽 93% 등 라이브 분포)는 그 파일 주석과 세션 423~444 이력에 있다.
  - 색은 `AptCard.tsx` 의 `TONE_STYLE` 한 곳에서만 테마 색으로 옮긴다(상수 파일은 테마를 모른다).
  - 상호배타 규칙은 그대로: 혐오 안심(>1km)↔경고 / 치안 우수(≤2)↔위험(≥4), 3등급은 둘 다 미표시.
- **세션 510 이 함께 고친 거짓 3건** (전부 손님이 보고 있던 것):
  ① **같은 값 두 번** — 회색 `적정가 +18.8%`(`price.subs[0].info`)와 초록 `적정가보다 19% 저렴`(`deviation`)이 **같은 숫자**였다(값이 있는 1,525곳 전부 일치 실측). 문장형 하나만 남기고 `fairPrice > 0` 게이트를 붙였다(`catVerdict.ts` 와 같은 규약 — 데이터 부재 분기만 fairPrice=0 을 내므로 deviation 만으로는 진짜 0% 괴리와 구분 불가. 이 게이트로 떨어지는 실제 판정은 **0곳**).
  ② **전세가율 색이 점수와 반대** — `≥70 초록`이었는데 점수 곡선(`scorePrice.ts:196~199`)은 70~80 이 정점이고 80 초과는 급락한다(90%↑ 서브 평균 5.5점). 초록 칩 677곳 중 **310곳(45.8%)이 80 초과**라 화면은 강점이라 말하고 점수는 깎고 있었다 → `70~80 초록 / >80 주황`.
  ③ **미입주가 약점으로 분류돼 접힘** — 입주 상태 세 형제 중 하나만 `bad` 라 상한에 밀려 **666곳(40.5%)에서 사라졌다**. 셋 다 `status` 로(색만 주황).
- ⚠️ 옛 문구 "주변대비"는 **거짓 라벨**이었다(세션 487 정정) — `deviation` 은 적정가와의 괴리이지 주변 단지 비교가 아니다. 진짜 지역 대비는 편차 스트립이 담당한다.
- ⚠️ 아직 안 고친 것 — **혐오시설 빨강 933곳 중 890곳(95.4%)이 점수 감점 0**이다. `brands.ts NOXIOUS_PENALTY` 7키와 `noxious.mjs` 수집 카테고리 10종의 교집합이 3종뿐이라, 공장(1,097곳)·장례식장(794곳)은 경고만 뜨고 점수는 안 깎인다. 점수 재계산이 걸려 별도 PR.
- **`discountPct > 0` 칩은 운영 1,646곳 중 0곳** — 렌더 경로가 한 번도 도달하지 않는다. 값이 채워지면 저절로 살아나므로 조건은 남겨 뒀다.
- **혜택 금액 라벨은 손으로 적지 않는다 (세션 512)** — 옛 문구 "총 혜택 약 N만원"은 거짓이었다. 금액이 있는 548곳이 **전부 `관리비 절감` 단독**인데(나머지 5종은 1,646곳 전량 미수집) "혜택을 다 따져본 결과"로 읽혔다. 이제 `scoreBenefit` 이 `wonSource` 를 파생해 내려준다 — 단일 항목이면 그 이름, 둘 이상이면 "혜택 합계". `AptCard`·`DetailModal` 은 `res.cats.benefit?.wonSource || "혜택"` 로 받아 쓰기만 한다. **다른 혜택이 채워지면 라벨이 저절로 따라간다.**
- `isLoggedIn` 블라인드(점수 계열만, 정책 api/CLAUDE.md "점수 블라인드"): 종합 ScoreBadge→`??` div / 카테고리 점수숫자→blur+`??` / **카테고리 Bar→aria-hidden 회색 placeholder**(세션 420, Bar 컴포넌트 불변=호출처만) / **"안전 N등급"→"안전 ?등급"**(세션 420). 적정가·입지·deviation 배지는 점수 아니라 노출 유지. **스크린리더 정합(세션 463)**: 원형 `??` div = `role="img"`+aria-label "점수 비공개 — 로그인 후 확인 가능"(비로그인 스크린리더가 물음표만 듣던 공백 해소), blur `??` 숫자 span = 비로그인 시 aria-hidden(장식 반복 — 정책 설명은 원형 1회).

---

## 반응형 레이아웃

| 브레이크포인트 | 플래그 | 컨테이너 | 카드 그리드 | 네비게이션 |
|--------------|-------|---------|-----------|----------|
| <768px | 모바일 | 520px | 1컬럼 | 하단 BottomNav |
| 768~1023px | isPC | 960px | 2컬럼 (gap 16px) | 하단 BottomNav |
| 1024px+ | isDesktop | 1200px | 3컬럼 (gap 20px) | 상단 고정 바 60px |

- `useResponsive()` → `{ isPC, isDesktop }` (150ms 디바운스)
- isDesktop prop: App → HeaderSection, BottomNav, SearchFilterBar, AptListSection→AptCard, DetailModal, CompareSheet, MapView
- 롤백: useResponsive에서 `isDesktop: false` 고정 시 즉시 복원

## 데스크톱 키보드/테마

- 키보드 단축키: 1~5 프로필, Ctrl+Z undo, Ctrl+Shift+Z redo, Escape 모달닫기
- 헤더 화이트 테마: C.borderStrong("#D1D5DB"), 모바일 borderBottom 1.5px

## 세션576 (2026-09-26) — 면적·주차 표시 규칙
- **면적 없음 판정 한 곳** `src/lib/area.ts hasKnownArea(area)`(null·0·음수 = 없음, 점수 엔진 `_noArea` 와 동일) — `LoanAnalysis` 는(옛 `PriceTable` 도 그랬다 — 세션675 PR-B 에서 지움) 면적 없으면 표를 거르지 않고 "전체 면적", `DetailModal` 헤더는 ㎡ 토큰을 뺀다(D2 #627). 전세 표 라벨은 전세 표 자신의 필터 여부(E4).
- **주차대수 0 = 원천 미기재** → `PresaleInfo` 줄 숨김, `fieldMeta.presaleParking` "미수집"(D5 #629). 실측 주차 비율이 없으면 편차 막대·점수 탭 모두 「미수집」(추정은 세션719 에 뺐다). memo 비교는 `deviationInputsEqual`.
- 화면 결함 지시서를 쓸 땐 **그 문구를 그리는 부품**을 먼저 확정한다(`fieldMeta` 표는 `tabExtraFields` 가 편차 필드를 빼서 손님 종합 탭에 안 그려짐 — 관리자 감사 화면 전용). 정본 = `.claude/WORK_RULES.md` Plan 절.

## 세션577 (2026-09-26) — 메뉴 정리 · 문의 창구 통합 (A-12)
| 자리 | 지금 |
|---|---|
| 손님 메뉴(`HeaderSection` 데스크톱·`BottomNav` 휴대폰, **같은 배열**) | 목록 · 지도 · 📅 곧 분양(깃발 ON) · 문의. 홈·비교·상담·정보 삭제. 비교 = 목록 안 "N개 비교 보기" 버튼. 관리자 = 관리자·소비자뷰·지도·(곧 분양·PC)/(로그아웃·휴대폰), 홈 없음. `isFeatureHome` 은 두 파일이 더 안 읽는다(`HomePage`·`tab === "home"` 분기는 한 달 뒤 삭제까지 남음) |
| 메뉴 "문의"(k=`inquiry`) | 탭이 아니라 문의 모달 열기(`useAppNavigation onOpenInquiry`) — aria-current 없음 |
| `FeedbackForm` = "문의하기" 모달 | 탭 2개 같은 크기: `의견 보내기`(기본 · 로그인 필수 · 비로그인은 "카카오 로그인하고 의견 보내기") · `🏢 업체 문의`(시행사·분양업체 · 로그인 불필요 · 상태/전송 = `hooks/useBizInquiry.ts` → POST /api/consults consultType "업체문의", 회사·이메일·단지는 message 첫 줄들) |
| `FeedbackFab` | 글자 "문의", aria-label·title "문의하기" |
| `HelpModal`(헤더 ? 패널) | 본문 = `InfoPage` 그대로(소개·가이드·엔진·FAQ·로그인/로그아웃·마케팅 동의·관리자 로그인 링크 → 패널 닫고 관리자 로그인 화면). 정보 탭은 없다 |
| `InfoPage` | 옛 상담 진입 카드·`onConsultClick` 삭제. 가이드 "상담 신청" 절 → "문의" 절 |
| 상세 `DetailModal` 버튼 | "이 단지 문의하기" — `onConsult` 이름은 그대로, App 이 문의 모달을 연다(상세는 닫지 않음, z 340 > 300). 상담 탭·`ConsultForm` 렌더는 App 에서 빠졌다(파일은 한 달 뒤 삭제까지 남음) |
| 착지 | 로그인 직후·관리자 로그아웃·관리자 로그인 화면 "뒤로" = 목록 |

## 세션591 (2026-10-04) — 접힘 안의 값을 본문으로 올릴 때 (상세 탭 시각화 #675·#676 검사에서)
- **새로 꺼내는 값마다 실데이터 분포 1회** — 단위(월/분기)·기준 시점·낡은 값 개수를 운영 자료로 센다(분기 자료를 "2026.02 기준"으로 · 입주 시기 지난 '입주예정' 30곳에 "입주를 앞두고 있어요").
- **지운 접힘의 이름("서랍" 등)을 가리키는 손님 도움말·시험 제목·문서를 grep** 한다(두 PR 연속으로 남았다).
- **부품이 다른 부품에 넘기는 값은 넘기는 쪽 수준 시험 1건** — 받는 부품 단위 시험만으로는 넘기는 줄을 지워도 초록이다(`DetailModal` → `PresaleTimeline`).
- 계산해 붙인 값은 그 이름으로 그리지 않는다 — "신용등급" 은 부채비율 계산값이라 분양 탭에서 뺐다(카드·점수 탭 정리는 BACKLOG A-10 세션591 후속).

## 세션635 (2026-10-14) — 한 단지 = 한 장 다)
- `DetailModal` 재공고 배지 = `siblingIds` 중 **청약홈 공고(`ah-`) 수**(2 이상일 때만 — 네이버 행은 공고가 아니다) · 제목 아래 `공고명: {noticeName}`(카드 제목과 다를 때만 — 카드 제목은 회차·안내문을 뗀 이름) · 최근 본 단지(`RecentlyViewedWidget`·`HomePage`)도 거르기 전에 `idAlias` 로 대표 id 로 바꾼다(같은 카드는 하나만).

## 세션662 (2026-10-26) — 시세 탭 평형별 표
- `detail/AreaTradeTable` + `lib/areaGroups.ts groupAreaRows` — 묶기 = 매매·전세 면적(둘째 반올림)을 합쳐 오름차순, 직전과 1㎡ 이내면 한 줄(사슬), 이름 = 가장 작은 면적 정수부 · ★ = `apt.area` 둘째 반올림과 1㎡ 이내 면적의 줄(여럿이면 가장 가까운 줄), 위 상자 범위 없음(`effectiveScope`)이면 ★ 끔 · 숨김 = 위 상자와 정말 같을 때만(같은 단지·같은 면적·범위 있음·줄 1개·★·매매 면적 1개) · 전세만 있는 평형도 줄(매매 "—"), 표 전체에 전세가 없으면 전세 칸을 빼고 2칸 꼴 · 상세 창에서 단지를 바꿀 때 옛 버킷이 붙지 않게 `detail.id === apt.id` 일 때만 병합본을 넘긴다.

## 세션671 (2026-10-28) — 상세 맨 아래 경로 줄 + 같은 구 가까운 단지 칩 (PR-S3 #832)
- **계산은 한 곳** `src/utils/nearbyComplexes.mjs` — 앱 상세 창(`detail/NearbyBlock`)과 정적 단지 장(`scripts/postbuild-prerender.mjs` `buildAptHtml`)이 같이 import 한다(복사 금지 — 두 화면이 같은 단지·같은 순서·같은 글자여야 한다). 묶음 = 같은 (시도, 구), 구가 빈 단지는 시도 전체(`nearbyGroup`) · 같은 단지 묶음은 뺌(`sameBundle`) · 미분양 기록이 있는 단지(`inUnsoldList`) 먼저, 그다음 가까운 순, 같으면 id 순 · 최대 `NEARBY_MAX` 6개 · 허브 판정(시도·`badDirName`)과 「전체 보기」 N 도 여기(`buildNearbyBlock`).
- **자리**: `DetailModal` 모든 탭 공통 — 탭 패널(관리자 포함) 뒤, 문의 여백·CTA 바 앞(`nearbyIndex` 가 있을 때만). 칩 칸 = 휴대폰 2열 · PC(`isDesktop`) 3열. 이 블록의 링크는 마지막 포커서블이 아니다(포커스 트랩 불변식 — 시험 `DetailModal.nearby.test.jsx`).
- **누르기**: 칩을 그냥 누르면 `onOpenApt` 로 화면 안 상세를 바꾸고, 수정 키(Ctrl·Cmd·Shift·Alt)·가운데 클릭은 브라우저 기본(새 탭). 경로 줄·전체 보기는 보통 링크.
- **App**: 후보 색인 = 필터 **전** 전체 목록 `useMemo(createNearbyIndex(apartments))` — 필터로 숨은 단지(미분양 0)도 칩 후보 · `DetailModal key={detail.detailAptId}` 라 칩으로 바꾸면 창을 새로 띄운 것과 같다(종합 탭·맨 위·펼침 닫힘). 그래서 뒤로 가서 앞 단지로 돌아와도 종합 탭·맨 위다.
- 남은 후속(칩 클릭 출처 기록 없음 · 앱↔정적 목록 정리 차이 · `buildAptHtml` 은 `nearby` 없이 부르면 조용히 칩 없음)은 BACKLOG S3 후속 줄.

## 세션675~677 (2026-10-30~31) — 금융 탭·다른 탭·카드 제목/시공사 (PR-A #838 · PR-B #839 · PR-C #840)
- **지운 것**: PR-A = `api/finlife/rent-loans.ts`·`hooks/useRentLoanRates.ts`(전세대출 금리) · PR-B = `detail/PriceTable`·`charts/AreaPriceScatter`·`charts/StepBars`(그 구 전체 값 표·그림 — 이 단지 값이 아니라서). 코드 실사용 0 · 남은 이름 흔적(`.vercelignore:26` · `docs/prompts/cache-key-and-visual-verification.md:244`)은 BACKLOG A-27 · `PriceTable` 을 부르는 주석 4곳은 「지웠다」로 이미 고침.
- **금융 탭(PR-A)**: `FundingPlanner`·`LoanAnalysis`·`BankLoanBlocks` — 금융사 종류별 안내 · 평수 단추 맨 위 · 법률 접힘 기준일. 문구 잠금 시험 = `detail/FinanceTabWording.test.tsx`.
- **다른 탭(PR-B)**: 「미수집」이 거짓이던 자리 고침(입지 「500m 안에 없음」 등) · 카드 공고 배지 「공고 N」 · 시세 탭 맨 위 상세 묶음 불러오기 상태 한 줄(단지를 바꾸면 `setPricesLoading(false)` 로 끝냄 — H2).
- **카드 제목·시공사(PR-C)**: 화면이 받는 `name`·`builder` 는 VIEW `apartments_flat`(`supabase/migrations/20261031000000_view_card_builder.sql`)가 만든다 — 제목 끝 회차·공고 종류 낱말 떼기 · 시공사 = 공고 시공사, 공동이면 「대표사 외 N」(꼬리 「등」·「컨소시엄」이면 「대표사 외」) · 원표 `apartments.builder` 와 다를 수 있다. 같은 규칙이 여러 곳에 있다 — VIEW SQL 글자는 `scripts/collectors/_card-builder.mjs`·`_card-title.mjs` 가 만들고(마이그 본문과 같은지 잠금 = `scripts/_view-card-builder-sql.test.mjs`), 꼬리 떼기 쌍둥이가 `scripts/collectors/_shared.mjs`·`src/constants/brands.ts`(`stripBuilderTail`·`consortiumRep`)에 있다 → 하나를 바꾸면 전부. 공동 시공이면 `BuilderCard` 부채비율 칩과 점수 탭 숫자 줄(`scoring/scoreRisk.ts`)만 「대표사 부채비율」(👤 D6·D9 — 일반 설명 글은 그대로).
- `LhSalesBand`(첫 화면 한 줄 띠)·`LhSalesList`(「곧 분양」의 「LH 선착순」 탭) — 자료 = `useLhSales`(`/api/lh/sales`). 띠는 로딩·실패·0건이면 그리지 않는다(세션 576)
