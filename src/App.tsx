// App.tsx — useDataPipeline + useAppNavigation 추출로 520줄 → ~250줄
import { useState, useEffect, useRef, useCallback, useMemo, useTransition, Suspense } from "react";
import { PROFILES } from "@/constants/profiles";
import { isFeatureUpcoming } from "@/constants/featureFlags";
import { LANDING_TAB } from "@/constants/landing";
import { HomePage } from "@/components/home/HomePage";
import { lazyNamed } from "@/utils/lazyNamed";
import { C, F } from "@/theme";
import type { Profile } from "@/types/scoring";
import type { CustomWeights } from "@/types/admin";
import type { UpcomingApiResponse } from "@/types/upcoming";

const CompareSheet = lazyNamed(() => import("@/components/CompareSheet"), "CompareSheet");
const DetailModal = lazyNamed(() => import("@/components/DetailModal"), "DetailModal");
const AdminDashboard = lazyNamed(() => import("@/components/admin/AdminDashboard"), "AdminDashboard");
const MapView = lazyNamed(() => import("@/components/sections/MapView"), "MapView");
const UpcomingPage = lazyNamed(() => import("@/components/UpcomingPage"), "UpcomingPage");
const FeedbackForm = lazyNamed(() => import("@/components/FeedbackForm"), "FeedbackForm");
import { useToast } from "@/hooks/useToast";
import { useFilterSort } from "@/hooks/useFilterSort";
import { useComparison } from "@/hooks/useComparison";
import { useFavorites } from "@/hooks/useFavorites";
import { useRecentlyViewed } from "@/hooks/useRecentlyViewed";
import { useDetailModal } from "@/hooks/useDetailModal";
import { useAuth } from "@/hooks/useAuth";
import { useAdminMode } from "@/hooks/useAdminMode";
import { useApartmentData } from "@/hooks/useApartmentData";
import { useShare } from "@/hooks/useShare";
import { useResponsive } from "@/hooks/useResponsive";
import { useDataPipeline, VISIBLE_PAGE_SIZE } from "@/hooks/useDataPipeline";
import { useRegionalStats } from "@/hooks/useRegionalStats";
import { createNearbyIndex } from "@/utils/nearbyComplexes.mjs";
import { useAppNavigation } from "@/hooks/useAppNavigation";
import { useKakaoAuth, isLeaveReturn } from "@/hooks/useKakaoAuth";
import { useLoginGate } from "@/hooks/useLoginGate";
import { useShareCallbacks } from "@/hooks/useShareCallbacks";
import { useKakaoCallbackEffect } from "@/hooks/useKakaoCallbackEffect";
import { useUrlSync } from "@/hooks/useUrlSync";
import { useMarketingConsent } from "@/hooks/useMarketingConsent";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";
import { useFeedback, buildFeedbackContext, feedbackContextLabel } from "@/hooks/useFeedback";
import { useBizInquiry } from "@/hooks/useBizInquiry";
import { useDirectDetailEntry } from "@/hooks/useDirectDetailEntry";
import { useRegionHubExit } from "@/hooks/useRegionHubExit";
import { buildRegionPath, isOnRegionHub, parseRegionPath, type RegionHub } from "@/lib/regionPath";
import { isSignupPath } from "@/lib/signupPath";

import { ShareSheet } from "@/components/ShareSheet";
import { LoginPromptModal } from "@/components/LoginPromptModal";
import { FeedbackFab } from "@/components/FeedbackFab";
import { MarketingConsentModal } from "@/components/MarketingConsentModal";
import { LeaveConfirmModal } from "@/components/LeaveConfirmModal";
import { BottomNav } from "@/components/sections/BottomNav";
import { HeaderSection } from "@/components/sections/HeaderSection";
import { AdminLoginForm } from "@/components/sections/AdminLoginForm";
import { SignupPage } from "@/components/sections/SignupPage";
import { SearchFilterBar } from "@/components/sections/SearchFilterBar";
import { LhSalesBand } from "@/components/LhSalesBand";
import { AptListSection } from "@/components/sections/AptListSection";
import { trackEvent } from "@/lib/analytics";
import { getAuthToken } from "@/lib/authToken";

export default function App() {
  // ── useState + useTransition ──
  const [profile, setProfileRaw] = useState<Profile>(() => {
    try {
      const v = localStorage.getItem("mibunyang_profile");
      return v && v in PROFILES ? (v as Profile) : "live";
    } catch {
      return "live";
    }
  });
  const [isPending, startTransition] = useTransition();
  const setProfile = useCallback(
    (k: Profile) => {
      startTransition(() => setProfileRaw(k));
      try {
        localStorage.setItem("mibunyang_profile", k);
      } catch {
        /* noop: localStorage 쿼터/접근 실패 무시 */
      }
      trackEvent("profile_change", { profile: k });
    },
    [startTransition]
  );
  const [customWeights, setCustomWeights] = useState<CustomWeights>(() => {
    try {
      const v = localStorage.getItem("mibunyang_customWeights");
      return v ? JSON.parse(v) : {};
    } catch {
      return {};
    }
  });
  const saveCustomWeights = useCallback((cw: CustomWeights) => {
    setCustomWeights(cw);
    try {
      localStorage.setItem("mibunyang_customWeights", JSON.stringify(cw));
    } catch {
      /* noop: localStorage 쿼터/접근 실패 무시 */
    }
  }, []);
  // 지역 허브 `/region/{시도}[/{구}]` 로 들어온 손님(세션669 결정 30·33) — 정적 허브 장과 같은 목록을 보도록
  // 숨김을 끄고 시작한다. 떠나면(useRegionHubExit) 허브를 지우고 숨김을 다시 켠다.
  const [regionHub, setRegionHub] = useState<RegionHub | null>(() => parseRegionPath(window.location.pathname));
  const [hideNoUnsold, setHideNoUnsold] = useState(() => regionHub == null);
  const toggleHideNoUnsold = useCallback(() => setHideNoUnsold((v) => !v), []);
  // useToast 박힘 자리: useState 직후 + 다른 hook 호출보다 위 (L67 useEffect 의 showToast 참조 TDZ 방지)
  const { toast, showToast } = useToast();

  // § 5-5 + 홈 위젯: /api/upcoming 전체 응답 보관 (헤더 라벨 + 곧분양 위젯 공유, fetch 1회 불변)
  const [upcomingData, setUpcomingData] = useState<UpcomingApiResponse | null>(null);
  const [upcomingError, setUpcomingError] = useState(false);
  const [upcomingRetryTick, setUpcomingRetryTick] = useState(0);
  useEffect(() => {
    if (!isFeatureUpcoming()) return;
    let cancelled = false;
    setUpcomingError(false); // retry 시 스켈레톤 복귀 (retry 는 error 상태=data null 에서만 발화 — data 리셋 불필요)
    fetch("/api/upcoming")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled) return;
        if (!j?.ok) {
          setUpcomingError(true);
          return;
        } // HTTP 에러·ok:false 통일 — 헤더 count 는 기존과 동일 null 유지
        setUpcomingData(j as UpcomingApiResponse);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setUpcomingError(true);
        // upcomingData = null 유지 → HeaderSection 옵셔널 prop 호환, 헤더 라벨만 fallback
        if (import.meta.env.DEV) {
          console.warn("[App] /api/upcoming fetch 실패, 헤더 라벨 fallback", err);
        }
        trackEvent("upcoming_fetch_error", {
          message: err instanceof Error ? err.message : String(err),
        });
        showToast("곧 분양 데이터 임시 사용 불가");
      });
    return () => {
      cancelled = true;
    };
  }, [showToast, upcomingRetryTick]);
  const retryUpcoming = useCallback(() => setUpcomingRetryTick((t) => t + 1), []);
  const upcomingCount = upcomingData
    ? (upcomingData.totals?.plan || 0) + (upcomingData.totals?.apply || 0) + (upcomingData.totals?.sale || 0)
    : null;
  const [tab, setTab] = useState(() => {
    if (window.location.pathname.startsWith("/oauth/kakao/callback")) return "kakaoCallback";
    if (isSignupPath(window.location.pathname)) return "signup";
    if (window.location.pathname.startsWith("/upcoming")) {
      // Feature Flag OFF 시 메인으로 fallback (URL도 /로 정리)
      if (!isFeatureUpcoming()) {
        try {
          window.history.replaceState(null, "", "/");
        } catch {
          /* noop */
        }
        return LANDING_TAB;
      }
      return "upcoming";
    }
    // 토큰 키 자동 이관(구 expertToken → authToken, 세션 426) + 8e2b5b7 이전 sessionStorage 잔재까지 getAuthToken 이 처리
    const token = getAuthToken();
    if (!token) return LANDING_TAB;
    const role = localStorage.getItem("userRole");
    if (role === "admin") return "admin";
    return LANDING_TAB;
  });
  // ── 커스텀 훅 13개 ──
  const { isPC, isDesktop } = useResponsive();
  // useToast 는 useState 직후 자리로 이동 (L67 useEffect showToast 참조 TDZ 방지)
  const { favoriteIds, favoriteSet, setFavoriteIds, toggleFavorite } = useFavorites(showToast);
  // 최근 본 단지 — useDetailModal 앞 선언(TDZ): recordView 를 상세 진입 단일 지점에 주입
  const { recentIds, recordView, clearRecent } = useRecentlyViewed(showToast);
  const detail = useDetailModal(tab, recordView);
  const closeDetail = useCallback(() => detail.setDetailAptId(null), [detail]);
  const {
    filterRegion,
    filterGu,
    sortKey,
    setSortKey,
    handleRegionChange,
    handleGuChange,
    budgetMin,
    handleBudgetMinChange,
    budgetMax,
    handleBudgetMaxChange,
    handleBudgetReset,
    showFavOnly,
    toggleFavOnly,
    areaMin,
    handleAreaMinChange,
    areaMax,
    handleAreaMaxChange,
    unitsMin,
    handleUnitsMinChange,
    unitsMax,
    handleUnitsMaxChange,
    handleAreaUnitsReset,
    moveInFilter,
    handleMoveInChange,
    minScore,
    handleMinScoreChange,
    builderTier,
    handleBuilderTierChange,
    benefitOnly,
    toggleBenefitOnly,
    subwayOnly,
    toggleSubwayOnly,
    schoolGoodOnly,
    toggleSchoolGoodOnly,
    dsrPassOnly,
    toggleDsrPassOnly,
    nonRegulatedOnly,
    toggleNonRegulatedOnly,
    crimeSafeOnly,
    toggleCrimeSafeOnly,
    childcareGoodOnly,
    toggleChildcareGoodOnly,
    parkingGoodOnly,
    toggleParkingGoodOnly,
    hospitalNearOnly,
    toggleHospitalNearOnly,
    parkNearOnly,
    toggleParkNearOnly,
    searchQuery,
    handleSearchChange,
    getShareURL,
    handleResetAll,
    applyPreset,
    customPresets,
    saveCustomPreset,
    deleteCustomPreset,
    undo,
    redo,
    canUndo,
    canRedo,
    isSortPending,
  } = useFilterSort({ onFilterChange: closeDetail, regionHub });
  const { compIds, setCompIds, showComp, showCompOpen, setShowCompOpen, toggleComp } = useComparison(showToast);
  const auth = useAuth(showToast);
  const kakao = useKakaoAuth(showToast);
  const admin = useAdminMode(showToast);

  // 로그인 여부 파생 (카카오 또는 관리자 — 같은 authToken 축)
  const isLoggedIn = auth.loggedIn;
  const {
    apartments,
    loading: dataLoading,
    error: dataError,
    retry: retryData,
    dataUpdatedAt,
    idAlias,
  } = useApartmentData();
  // 편차 스트립용 지역 분포 (세션 487) — useDataPipeline 의 needsFallback 게이트와 무관하게 상시 계산.
  // 운영에선 catsCache 가 다 차 있어 그 게이트가 거의 안 열린다.
  const regionStats = useRegionalStats(apartments);
  // 상세 창 맨 아래 "같은 구 가까운 단지" 후보 색인(세션671 PR-S3) — 필터·정렬·프로필 전의 전체 목록으로 한 번만.
  // 목록(apartments)이 바뀔 때만 다시 만든다 → 손님이 필터를 바꿔도 칩은 그대로(허브·정적 장과 같은 목록).
  const nearbyIndex = useMemo(() => createNearbyIndex(apartments), [apartments]);
  const { openShareSheet, closeShareSheet, shareKakao, shareSMS, shareCopy, shareSheetOpen, isMobile } =
    useShare(showToast);

  // ── 데이터 파이프라인 ──
  const {
    guOptions,
    scored,
    filtered,
    visible,
    visibleCount,
    setVisibleCount,
    scoredMap,
    compItems,
    pw,
    activeFilterCount,
    regionOptions,
    filterOptionCounts,
    dataFreshnessText,
    isFilterPending,
    deferredRegion,
    deferredGu,
  } = useDataPipeline({
    apartments,
    profile,
    customWeights,
    filterRegion,
    filterGu,
    sortKey,
    moveInFilter,
    builderTier,
    showFavOnly,
    favoriteSet,
    budgetMin,
    budgetMax,
    areaMin,
    areaMax,
    unitsMin,
    unitsMax,
    minScore,
    benefitOnly,
    subwayOnly,
    schoolGoodOnly,
    dsrPassOnly,
    nonRegulatedOnly,
    crimeSafeOnly,
    childcareGoodOnly,
    parkingGoodOnly,
    hospitalNearOnly,
    parkNearOnly,
    searchQuery,
    hideNoUnsold,
    compIds,
    dataUpdatedAt,
  });

  // ── 로그인 유도 모달 (LoginPromptModal 관련 3 state + 3 핸들러) ──
  // 세션 503(2-B): 상세 진입 게이트 폐지 — 비로그인도 상세를 열고 점수만 블라인드(2-A).
  // 로그인 유도는 상세 안 CTA(onRequestLogin)와 지도 탭 게이트(loginTrigger="map") 두 곳만 남는다.
  const {
    showLoginPrompt,
    setShowLoginPrompt,
    loginTrigger,
    setLoginTrigger,
    handleKakaoFromPrompt,
    requestLoginForDetail,
    closeLoginPrompt,
  } = useLoginGate({ kakao });

  // ── 문의하기 (세션574 의견 → 세션577 A-12 통합) — 메뉴 "문의"·떠 있는 버튼·상세 "이 단지 문의하기" 가 연다.
  //    의견 탭(로그인 필수 — 비로그인은 탭 안 버튼이 로그인 안내 "feedback" 문구로) + 업체 문의 탭(useBizInquiry). ──
  const requestLoginForFeedback = useCallback(() => {
    setLoginTrigger("feedback");
    setShowLoginPrompt(true);
  }, [setLoginTrigger, setShowLoginPrompt]);
  const detailAptName = detail.detailAptId ? scoredMap.get(detail.detailAptId)?.apt.name : null;
  const feedbackContext = useMemo(
    () =>
      buildFeedbackContext(tab, showComp, detail.detailAptId ? { id: detail.detailAptId, name: detailAptName } : null),
    [tab, showComp, detail.detailAptId, detailAptName]
  );
  const feedback = useFeedback({ showToast, onLoginRequired: requestLoginForFeedback, context: feedbackContext });
  const biz = useBizInquiry({
    showToast,
    open: feedback.open,
    context: feedbackContext,
    onSent: feedback.closeFeedback,
  });

  // ── 지도 뷰포트 보존 (M3) — 탭 전환/언마운트 간 center/level 유지 ──
  // useRef 라 리렌더 0. getViewport 는 MapView 마운트 시 1회 호출(render 중 ref 접근 회피),
  // handleViewportChange 는 idle 시 끌어올림. 둘 다 안정 콜백이라 MapView memo 재생성 0.
  // ⚠️ 홈 미니지도(MapEntryWidget)에는 의도적으로 미연결 — compact 모드(setZoomable(false))라
  // 능동 조작 화면이 아니고, 연결 시 미니지도 첫 fit(전국)이 idle 로 이 ref 를 덮어써 지도 탭
  // 보존값을 오염시키는 회귀가 생김. 보존 대상은 사용자가 직접 조작하는 지도 탭 한정.
  const mapViewportRef = useRef<{ lat: number; lng: number; level: number } | null>(null);
  const getMapViewport = useCallback(() => mapViewportRef.current, []);
  const handleViewportChange = useCallback((v: { lat: number; lng: number; level: number }) => {
    mapViewportRef.current = v;
  }, []);

  // ── 탭 전환/인증 네비게이션 ──
  const { handleAdminLogin, handleLogout, handleNavClick } = useAppNavigation({
    tab,
    setTab,
    auth,
    admin,
    compIds,
    setShowCompOpen,
    showToast,
    isLoggedIn,
    onLoginRequired: () => {
      setLoginTrigger("map");
      setShowLoginPrompt(true);
    },
    onOpenInquiry: feedback.openFeedback,
  });
  // 첫 화면 띠 → 「LH 선착순」 탭. 주소를 먼저 바꿔야 useUrlSync 가 `/upcoming` 으로 덮지 않고, 화면이 stage 를 읽는다
  const openLhSales = useCallback(() => {
    try {
      window.history.pushState(null, "", "/upcoming?stage=lh");
    } catch {
      /* noop */
    }
    handleNavClick("upcoming");
  }, [handleNavClick]);

  // ── 마케팅 수신 동의 모달 (카카오 신규 가입 직후) + 도움말 패널 토글 (D3) ──
  const { consentOpen, consentSubmitting, consentMarketing, openConsent, submitConsent, initConsent } =
    useMarketingConsent(showToast);
  // 도움말(?) 패널 = InfoPage (세션 577 — 정보 탭 폐지). HeaderSection 이 memo 라 콜백을 고정한다.
  const goAdminLogin = useCallback(() => setTab("adminLogin"), []);
  const kakaoLoginFromHelp = useCallback(() => kakao.initKakaoLogin(null), [kakao]);
  const toggleMarketingConsent = useCallback(
    () => submitConsent(consentMarketing !== true),
    [submitConsent, consentMarketing]
  );

  // ── 회원 탈퇴 확인 창 (도움말 패널의 "회원 탈퇴") ──
  const [leaveOpen, setLeaveOpen] = useState(false);
  const openLeave = useCallback(() => setLeaveOpen(true), []);
  const closeLeave = useCallback(() => setLeaveOpen(false), []);
  // ── 가입 직후 번호 칸 — 로그인·자동 확인 답에 「번호 필요」가 실린 동안 환영 창을 띄운다 ──
  // 로그아웃·탈퇴로 authUser 가 비면 저절로 닫힌다. 카카오에서 돌아와 처리하는 동안(로그인·탈퇴)에는 띄우지 않는다.
  // 저장한 뒤에는 저장 전에 떠난 확인 답이 늦게 와도 다시 띄우지 않는다.
  const [phoneSaved, setPhoneSaved] = useState(false);
  const askPhone =
    auth.authUser?.needsPhone === true && isLoggedIn && !admin.adminLoggedIn && !phoneSaved && tab !== "kakaoCallback";
  const submitWelcome = useCallback(
    async (consent: boolean, phone?: string) => {
      const saved = await submitConsent(consent, phone);
      if (saved && phone) setPhoneSaved(true);
      return saved;
    },
    [submitConsent]
  );

  // 콜백이 탈퇴 표시를 바로 지우므로 첫 그리기 때 한 번만 읽어 둔다
  const [leaveReturning] = useState(isLeaveReturn);

  // ── 카카오 OAuth 콜백 useEffect ──
  useKakaoCallbackEffect({
    tab,
    kakao,
    auth,
    admin,
    detail,
    recordView,
    setTab,
    showToast,
    onNeedsMarketingConsent: openConsent,
    onConsentLoaded: initConsent,
  });

  // ── containerMaxWidth ──
  const containerMaxWidth = admin.adminLoggedIn && tab === "admin" ? 1200 : isDesktop ? 1200 : isPC ? 960 : 520;

  // ── 공유 콜백 3종 (scoredMapRef 내부 관리) ──
  const { handleShareDetail, handleShareCompare, handleShareFilters } = useShareCallbacks({
    scoredMap,
    profile,
    compIds,
    compItems,
    openShareSheet,
    getShareURL,
    filterRegion,
    budgetMin,
    budgetMax,
    areaMin,
    areaMax,
    unitsMin,
    unitsMax,
    moveInFilter,
    minScore,
    builderTier,
    benefitOnly,
    isLoggedIn,
  });

  // ── 데스크톱 키보드 단축키 ──
  useKeyboardShortcuts({ isDesktop, setProfile, canUndo, canRedo, undo, redo, detail });

  // ── 독립 useEffect: print CSS ──
  useEffect(() => {
    const style = document.createElement("style");
    style.id = "print-styles";
    style.textContent = `@media print { nav[aria-label] { display: none !important; } [data-no-print] { display: none !important; } [data-sidebar] { display: none !important; } [data-print-content] { flex: none !important; width: 100% !important; overflow: visible !important; height: auto !important; } [data-print-stack] { display: block !important; height: auto !important; } [data-print-content] [data-tab-panel] { display: block !important; animation: none !important; opacity: 1 !important; } * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } }`;
    document.head.appendChild(style);
    return () => {
      const el = document.getElementById("print-styles");
      if (el) el.remove();
    };
  }, []);

  // ── 지역 허브를 떠나는 순간(지역·구를 바꿈·탭을 바꿈) — 허브 지움 + 숨김 다시 켬 + 주소 `/` (세션669) ──
  useRegionHubExit({ regionHub, setRegionHub, setHideNoUnsold, filterRegion, filterGu, tab });
  const regionHubPath =
    regionHub && isOnRegionHub(regionHub, filterRegion, filterGu)
      ? buildRegionPath(regionHub.region, regionHub.gu)
      : null;

  // ── 독립 useEffect 3개 (URL 동기화 + dedup 정리) — useUrlSync 추출 (세션 485) ──
  useUrlSync({
    tab,
    setTab,
    setProfile,
    detailAptId: detail.detailAptId,
    openDetail: detail.handleOpenDetail,
    closeDetail: detail.handleCloseDetail,
    setCompIds,
    setShowCompOpen,
    apartments,
    dataLoading,
    dataError,
    setFavoriteIds,
    showToast,
    idAlias,
    regionHubPath,
  });

  // 단지 주소로 바로 들어오면 단지 상세만 — 뒤 화면(필터 막대·탭 내용)을 안 그린다(세션641 「단지 페이지만」)
  const directEntry = useDirectDetailEntry({
    detailAptId: detail.detailAptId,
    dataLoading,
    dataError,
    found: detail.detailAptId ? scoredMap.has(detail.detailAptId) : false,
  });

  // 문의 버튼(FeedbackFab)을 그리는 조건 — 관리자 대시보드·지도 탭에서는 숨김(세션574 사장님 결정).
  // 휴대폰(!isPC)에서 상세 창이 열려 있으면 숨김 — 상세 창 아래 「이 단지 문의하기」가 같은 문의 창의 입구다
  // (A-26 ⑳ · 세션714 사장님 결정 — 떠 있는 버튼이 탭 맨 아래 줄을 덮던 일을 버튼째 없앰 · 옛 세션594 S6 빈 칸 대체).
  // 번호가 목록에 있을 때만 숨긴다 — 없는 단지 주소(`/apt/없는번호`)는 창이 안 뜨고 목록이 보이므로 버튼이 있어야 한다(세션715).
  const fabVisible =
    tab !== "admin" && tab !== "map" && !(detail.detailAptId && scoredMap.has(detail.detailAptId) && !isPC);

  // 상세 창 로딩 뼈대 — DetailModal(lazy) 받는 중 + 단지 주소 직접 진입의 데이터 받는 중(세션641) 두 자리가 함께 쓴다
  const detailSkeleton = (
    <div
      data-testid="detail-skeleton"
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        background: "rgba(0,0,0,0.5)",
        zIndex: 1000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          background: C.card,
          borderRadius: 16,
          padding: 32,
          width: isDesktop ? 760 : "90%",
          maxHeight: "80vh",
          animation: "skeleton-pulse 1.5s ease-in-out infinite",
        }}
      >
        <div style={{ height: 20, width: "50%", background: C.slate100, borderRadius: 4, marginBottom: 16 }} />
        <div style={{ height: 14, width: "70%", background: C.slate100, borderRadius: 4, marginBottom: 12 }} />
        <div style={{ height: 200, background: C.slate100, borderRadius: 8 }} />
      </div>
    </div>
  );

  // ── JSX ──
  return (
    <div
      style={{
        background: isDesktop ? C.white : C.bg,
        minHeight: "100dvh",
        maxWidth: containerMaxWidth,
        margin: "0 auto",
        fontFamily: "'Pretendard Variable','Noto Sans KR',-apple-system,BlinkMacSystemFont,sans-serif",
        fontSize: isDesktop ? 14 : 13,
        color: C.text,
        paddingBottom: isDesktop ? 24 : 70,
        paddingTop: isDesktop ? 64 : 0,
        transition: "max-width .3s",
      }}
    >
      <HeaderSection
        profile={profile}
        onProfileChange={setProfile}
        apartmentCount={apartments.length}
        isDesktop={isDesktop}
        tab={tab}
        onNavClick={handleNavClick}
        adminLoggedIn={admin.adminLoggedIn}
        isLoggedIn={isLoggedIn}
        containerMaxWidth={containerMaxWidth}
        upcomingCount={upcomingCount}
        onAdminLoginClick={goAdminLogin}
        onKakaoLogin={kakaoLoginFromHelp}
        kakaoLoading={kakao.kakaoLoading}
        onLogout={handleLogout}
        consentMarketing={consentMarketing}
        consentSubmitting={consentSubmitting}
        onToggleMarketingConsent={toggleMarketingConsent}
        onLeaveClick={openLeave}
        demoteTitle={directEntry || tab === "signup"}
      />

      {/* 회원가입 화면은 단지 자료를 쓰지 않으므로 자료 상태(로딩·실패)도 안 알린다 */}
      {dataLoading && tab !== "signup" && (
        <div style={{ textAlign: "center", padding: "6px", fontSize: 11, color: C.muted }}>데이터 로딩 중...</div>
      )}
      {dataError && tab !== "signup" && (
        <div
          style={{
            textAlign: "center",
            padding: "8px 16px",
            fontSize: 12,
            color: "#991B1B",
            background: "#FEF2F2",
            borderRadius: 8,
            margin: "8px 16px 0",
          }}
        >
          데이터 로딩 실패: {dataError}
          <button
            onClick={retryData}
            style={{
              marginLeft: 8,
              padding: "4px 12px",
              fontSize: 11,
              fontWeight: 700,
              color: C.white,
              background: C.blue,
              border: "none",
              borderRadius: 4,
              cursor: "pointer",
            }}
          >
            다시 시도
          </button>
        </div>
      )}

      {!directEntry && (tab === "list" || tab === "map") && (
        <div style={{ padding: isDesktop ? "0 24px" : "0 16px" }}>
          {tab === "list" && !regionHub && isFeatureUpcoming() && <LhSalesBand onOpen={openLhSales} />}
          <SearchFilterBar
            filterRegion={filterRegion}
            onRegionChange={handleRegionChange}
            regionOptions={regionOptions}
            filterGu={filterGu}
            onGuChange={handleGuChange}
            guOptions={guOptions}
            budgetMin={budgetMin}
            onBudgetMinChange={handleBudgetMinChange}
            budgetMax={budgetMax}
            onBudgetMaxChange={handleBudgetMaxChange}
            onBudgetReset={handleBudgetReset}
            sortKey={sortKey}
            onSortChange={setSortKey}
            searchQuery={searchQuery}
            onSearchChange={handleSearchChange}
            isDesktop={isDesktop}
            isPC={isPC}
            showFavOnly={showFavOnly}
            onToggleFavOnly={toggleFavOnly}
            favCount={favoriteIds.length}
            areaMin={areaMin}
            onAreaMinChange={handleAreaMinChange}
            areaMax={areaMax}
            onAreaMaxChange={handleAreaMaxChange}
            unitsMin={unitsMin}
            onUnitsMinChange={handleUnitsMinChange}
            unitsMax={unitsMax}
            onUnitsMaxChange={handleUnitsMaxChange}
            onAreaUnitsReset={handleAreaUnitsReset}
            moveInFilter={moveInFilter}
            onMoveInChange={handleMoveInChange}
            minScore={minScore}
            onMinScoreChange={handleMinScoreChange}
            builderTier={builderTier}
            onBuilderTierChange={handleBuilderTierChange}
            benefitOnly={benefitOnly}
            onToggleBenefitOnly={toggleBenefitOnly}
            subwayOnly={subwayOnly}
            onToggleSubwayOnly={toggleSubwayOnly}
            schoolGoodOnly={schoolGoodOnly}
            onToggleSchoolGoodOnly={toggleSchoolGoodOnly}
            dsrPassOnly={dsrPassOnly}
            onToggleDsrPassOnly={toggleDsrPassOnly}
            nonRegulatedOnly={nonRegulatedOnly}
            onToggleNonRegulatedOnly={toggleNonRegulatedOnly}
            crimeSafeOnly={crimeSafeOnly}
            onToggleCrimeSafeOnly={toggleCrimeSafeOnly}
            childcareGoodOnly={childcareGoodOnly}
            onToggleChildcareGoodOnly={toggleChildcareGoodOnly}
            parkingGoodOnly={parkingGoodOnly}
            onToggleParkingGoodOnly={toggleParkingGoodOnly}
            hospitalNearOnly={hospitalNearOnly}
            onToggleHospitalNearOnly={toggleHospitalNearOnly}
            parkNearOnly={parkNearOnly}
            onToggleParkNearOnly={toggleParkNearOnly}
            hideNoUnsold={hideNoUnsold}
            onToggleHideNoUnsold={toggleHideNoUnsold}
            activeFilterCount={activeFilterCount}
            filteredLength={filtered.length}
            scoredLength={scored.length}
            onShareFilters={handleShareFilters}
            onResetAll={handleResetAll}
            onApplyPreset={applyPreset}
            customPresets={customPresets}
            onSavePreset={saveCustomPreset}
            onDeletePreset={deleteCustomPreset}
            onUndo={undo}
            onRedo={redo}
            canUndo={canUndo}
            canRedo={canRedo}
            filterOptionCounts={filterOptionCounts ?? undefined}
            showToast={showToast}
          />
        </div>
      )}

      {directEntry ? null : tab === "home" ? (
        <HomePage
          scored={scored}
          filtered={filtered}
          pw={pw}
          upcomingData={upcomingData}
          upcomingError={upcomingError}
          onRetryUpcoming={retryUpcoming}
          isLoggedIn={isLoggedIn}
          isDesktop={isDesktop}
          isPC={isPC}
          dataLoading={dataLoading}
          dataFreshnessText={dataFreshnessText}
          onNavClick={handleNavClick}
          onBudgetNav={(minEok, maxEok) => {
            // 현황판 가격대 → 예산 필터(억 단위, BudgetPanel 과 같은 단위)를 걸고 목록으로
            handleBudgetMinChange(minEok == null ? "" : String(minEok));
            handleBudgetMaxChange(maxEok == null ? "" : String(maxEok));
            handleNavClick("list");
          }}
          onRegionNav={(region) => {
            // 현황판 지역 막대 → 그 지역으로 필터(구는 handleRegionChange 가 초기화)
            handleRegionChange(region);
            handleNavClick("list");
          }}
          onDetail={detail.handleOpenDetail}
          onFav={toggleFavorite}
          favoriteSet={favoriteSet}
          onComp={toggleComp}
          compIds={compIds}
          recentIds={recentIds}
          scoredMap={scoredMap}
          idAlias={idAlias}
          onClearRecent={clearRecent}
        />
      ) : tab === "list" ? (
        <div style={{ padding: isDesktop ? "0 24px" : "0 16px" }}>
          {compIds.length >= 2 && (
            <button
              onClick={() => {
                const wasOpen = showComp;
                setShowCompOpen(!showCompOpen);
                if (wasOpen) window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              style={{
                width: "100%",
                background: showComp ? C.indigo : "transparent",
                color: showComp ? C.white : C.indigo,
                border: `1.5px solid ${C.indigo}`,
                borderRadius: 8,
                padding: "12px",
                fontSize: 13,
                fontWeight: 700,
                cursor: "pointer",
                marginBottom: 10,
                transition: "all .2s",
              }}
            >
              {compIds.length}개 비교 {showComp ? "닫기" : "보기"}
            </button>
          )}
          {showComp && (
            <Suspense
              fallback={
                <div
                  style={{
                    background: C.card,
                    border: `1px solid ${C.border}`,
                    borderRadius: 12,
                    padding: 24,
                    animation: "skeleton-pulse 1.5s ease-in-out infinite",
                  }}
                >
                  <div
                    style={{ height: 16, width: "40%", background: C.slate100, borderRadius: 4, marginBottom: 16 }}
                  />
                  <div style={{ height: 120, background: C.slate100, borderRadius: 4 }} />
                </div>
              }
            >
              <CompareSheet
                items={compItems}
                onShare={handleShareCompare}
                onClose={() => setShowCompOpen(false)}
                profile={profile}
                isDesktop={isDesktop}
                isLoggedIn={isLoggedIn}
                showToast={showToast}
              />
            </Suspense>
          )}
          <AptListSection
            key={filterRegion}
            visible={visible}
            filteredLength={filtered.length}
            visibleCount={visibleCount}
            onLoadMore={() => {
              setVisibleCount((v) => v + VISIBLE_PAGE_SIZE);
              trackEvent("load_more", { visible_count: visibleCount + VISIBLE_PAGE_SIZE });
            }}
            onDetail={detail.handleOpenDetail}
            onFav={toggleFavorite}
            onComp={toggleComp}
            favoriteSet={favoriteSet}
            compIds={compIds}
            pw={pw}
            profile={profile}
            isPC={isPC}
            isDesktop={isDesktop}
            isPending={isPending || isFilterPending || isSortPending}
            budgetMin={budgetMin}
            budgetMax={budgetMax}
            filterRegion={filterRegion}
            regionStats={regionStats}
            moveInFilter={moveInFilter}
            builderTier={builderTier}
            minScore={minScore}
            searchQuery={searchQuery}
            onResetSearch={() => handleSearchChange("")}
            onResetBudget={handleBudgetReset}
            onResetRegion={() => handleRegionChange("전체")}
            dataLoading={dataLoading}
            dataFreshnessText={dataFreshnessText}
            onResetAll={handleResetAll}
            isLoggedIn={isLoggedIn}
          />
        </div>
      ) : tab === "map" ? (
        // 지도 탭 전체화면(세션 417) — root maxWidth(containerMaxWidth) 안에 갇히던 지도를 화면 꽉 채움.
        // width 100vw + margin-left calc 로 중앙 기준 전체폭 복원(root 는 헤더·BottomNav 공유라 안 건드림).
        // 헤더(데스크톱 fixed 60px)·BottomNav 는 유지 — 지도가 그 사이 전체 영역을 채움(MapView 높이 calc).
        <div style={{ width: "100vw", marginLeft: "calc(-50vw + 50%)" }}>
          <Suspense
            fallback={
              <div style={{ padding: 40, textAlign: "center", fontSize: 13, color: C.muted }}>지도 로딩 중...</div>
            }
          >
            <MapView
              filtered={filtered}
              onDetail={detail.handleOpenDetail}
              isPC={isPC}
              isDesktop={isDesktop}
              getViewport={getMapViewport}
              onViewportChange={handleViewportChange}
              deferredRegion={deferredRegion}
              deferredGu={deferredGu}
              fullscreen
            />
          </Suspense>
        </div>
      ) : tab === "adminLogin" ? (
        <AdminLoginForm auth={auth} onLogin={handleAdminLogin} onBack={() => setTab("list")} />
      ) : tab === "signup" ? (
        <SignupPage
          isLoggedIn={isLoggedIn}
          kakaoLoading={kakao.kakaoLoading}
          onKakaoLogin={kakaoLoginFromHelp}
          onBackToList={() => setTab("list")}
        />
      ) : tab === "admin" ? (
        admin.adminLoggedIn ? (
          <Suspense
            fallback={
              <div style={{ padding: 40, textAlign: "center", fontSize: 13, color: C.muted }}>
                관리자 패널 로딩 중...
              </div>
            }
          >
            <AdminDashboard
              admin={admin}
              onLogout={handleLogout}
              profile={profile}
              setProfile={setProfile}
              customWeights={customWeights}
              saveCustomWeights={saveCustomWeights}
              scored={scored}
              showToast={showToast}
            />
          </Suspense>
        ) : null
      ) : tab === "upcoming" ? (
        <Suspense
          fallback={
            <div style={{ padding: 40, textAlign: "center", fontSize: 13, color: C.muted }}>
              분양예정 페이지 로딩 중...
            </div>
          }
        >
          <UpcomingPage
            onOpenDetail={detail.handleOpenDetail}
            onBackToMain={() => {
              setTab(LANDING_TAB);
              try {
                window.history.pushState(null, "", "/");
              } catch {
                /* noop */
              }
            }}
            scored={scored}
            dataLoading={dataLoading}
          />
        </Suspense>
      ) : tab === "kakaoCallback" ? (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "40dvh" }}>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: C.text, marginBottom: 8 }}>
              {leaveReturning ? "탈퇴 처리 중..." : "카카오 로그인 처리 중..."}
            </div>
            <div style={{ fontSize: 12, color: C.muted }}>잠시만 기다려주세요</div>
          </div>
        </div>
      ) : null}

      {/* 상세 분석 모달 */}
      {(detail.detailAptId || directEntry) &&
        (() => {
          const item = detail.detailAptId ? scored.find((x) => x.apt.id === detail.detailAptId) : undefined;
          // 단지 주소로 바로 들어와 데이터를 받는 중이면(상세 id 가 아직 안 정해졌어도) 빈 화면 대신 상세 창 로딩 뼈대(세션641)
          if (!item || !detail.detailAptId) return directEntry ? detailSkeleton : null;
          return (
            <Suspense fallback={detailSkeleton}>
              {/* key = 단지 id(세션671 PR-S3) — 맨 아래 칩으로 다른 단지로 바꾸면 창을 새로 띄운 것과 같은 상태
                  (종합 탭·스크롤 맨 위·펼침 닫힘·상세 자료 새로 받기)가 되게 한다. 주소는 useUrlSync 가 그대로 push. */}
              <DetailModal
                key={detail.detailAptId}
                item={item}
                onClose={detail.handleCloseDetail}
                isComp={compIds.includes(detail.detailAptId)}
                onComp={toggleComp}
                isFav={favoriteSet.has(detail.detailAptId)}
                onFav={toggleFavorite}
                onShare={handleShareDetail}
                isPC={isPC}
                isDesktop={isDesktop}
                onConsult={feedback.openFeedback}
                profile={profile}
                adminLoggedIn={admin.adminLoggedIn}
                regionStats={regionStats}
                isLoggedIn={isLoggedIn}
                // 지금 보고 있는 단지를 적어둔 채 로그인 모달을 연다 — 카카오는 전체 페이지
                // 리다이렉트라 여기서 안 적으면 돌아왔을 때 이 단지로 못 돌아온다.
                onRequestLogin={() => requestLoginForDetail(item.apt.id as string)}
                nearbyIndex={nearbyIndex}
                onOpenApt={detail.handleOpenDetail}
              />
            </Suspense>
          );
        })()}

      {/* 문의 버튼 — 관리자 대시보드·지도 탭에서는 숨김(지도는 현위치·선택 단지 카드와 겹침, 사장님 결정) (세션574) · 휴대폰 상세 창 열림도 숨김(세션714 ⑳) */}
      {fabVisible && <FeedbackFab onClick={feedback.openFeedback} isDesktop={isDesktop} />}
      {feedback.open && (
        <Suspense fallback={null}>
          <FeedbackForm
            open={feedback.open}
            onClose={feedback.closeFeedback}
            kind={feedback.kind}
            onKindChange={feedback.setKind}
            message={feedback.message}
            onMessageChange={feedback.setMessage}
            consent={feedback.consent}
            onConsentChange={feedback.setConsent}
            submitting={feedback.submitting}
            canSubmit={feedback.canSubmit}
            onSubmit={feedback.submit}
            contextLabel={feedbackContextLabel(feedbackContext)}
            isPC={isPC || isDesktop}
            isLoggedIn={isLoggedIn}
            onLoginRequest={feedback.requestLogin}
            biz={biz}
          />
        </Suspense>
      )}

      {/* 로그인 유도 모달 */}
      <LoginPromptModal
        open={showLoginPrompt}
        onClose={closeLoginPrompt}
        onKakaoLogin={handleKakaoFromPrompt}
        kakaoLoading={kakao.kakaoLoading}
        trigger={loginTrigger}
      />

      {/* 마케팅 수신 동의 모달 (카카오 신규 가입 직후) */}
      <MarketingConsentModal
        open={consentOpen || askPhone}
        onSubmit={submitWelcome}
        submitting={consentSubmitting}
        needsPhone={askPhone}
        initialConsent={consentMarketing === true}
        onLogout={handleLogout}
        onLeave={openLeave}
      />

      {/* 회원 탈퇴 확인 — 도움말 패널은 transform 이 걸려 있어 그 안에 두면 화면 전체를 못 덮는다 */}
      <LeaveConfirmModal
        open={leaveOpen && isLoggedIn && !admin.adminLoggedIn}
        onClose={closeLeave}
        onLeave={kakao.initKakaoLeave}
        loading={kakao.kakaoLoading}
      />

      {/* 토스트 */}
      <ShareSheet
        open={shareSheetOpen}
        onKakao={shareKakao}
        onSMS={shareSMS}
        onCopy={shareCopy}
        onClose={closeShareSheet}
        isMobile={isMobile}
        isPC={isPC}
      />

      {toast && (
        <div
          role="status"
          aria-live="polite"
          data-no-print
          style={{
            position: "fixed",
            bottom: isDesktop ? "24px" : "calc(76px + env(safe-area-inset-bottom, 0px))",
            left: "50%",
            transform: "translateX(-50%)",
            background: C.text,
            color: C.white,
            padding: "12px 24px",
            borderRadius: 10,
            fontSize: 13,
            fontWeight: 600,
            zIndex: 400,
            boxShadow: "0 4px 16px rgba(0,0,0,0.25)",
            whiteSpace: "nowrap",
          }}
        >
          {toast}
        </div>
      )}

      {/* 사업자 정보 */}
      <footer
        data-no-print
        style={{
          textAlign: "center",
          padding: isDesktop ? "16px 12px 24px" : "16px 12px 72px",
          fontSize: F.micro,
          color: C.muted,
          lineHeight: 1.6,
          letterSpacing: -0.2,
        }}
      >
        {/* 주소 = 그집얼마.com · 그상가얼마.com 을 컴퓨터가 쓰는 꼴(퓨니코드)로 적은 것 (2u 세션569) */}
        {/* 자매 사이트 링크 — 사장님 결정 2026-10-05(2u 세션432 인계, 문구 그대로) */}
        <nav aria-label="함께 보면 좋은 사이트" style={{ marginBottom: 6 }}>
          함께 보면 좋은 사이트{" "}
          <a href="https://xn--2i0b17tjtjo6d.com" target="_blank" rel="noopener noreferrer" style={{ color: C.muted }}>
            그집얼마(아파트 매물·시세)
          </a>
          {" | "}
          <a
            href="https://xn--o39a90bi5t73ggug.com"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: C.muted }}
          >
            그상가얼마(상가 공간분석 · 준비 중)
          </a>
        </nav>
        이로움기획 | 대표 김상원 | 사업자등록번호 267-02-01775
        <br />
        대전광역시 유성구 계룡로38번길 92, 201호 (구암동, 황제빌라)
        <br />
        <a href="tel:010-9829-8888" style={{ color: C.muted, textDecoration: "none" }}>
          전화 010-9829-8888
        </a>
        {" | "}
        <a href="mailto:kyh11kyh@gmail.com" style={{ color: C.muted, textDecoration: "none" }}>
          이메일 kyh11kyh@gmail.com
        </a>
      </footer>

      {/* 하단 네비 */}
      <BottomNav
        tab={tab}
        adminLoggedIn={admin.adminLoggedIn}
        onNavClick={handleNavClick}
        containerMaxWidth={containerMaxWidth}
        isDesktop={isDesktop}
      />
    </div>
  );
}
