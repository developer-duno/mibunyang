// @vitest-environment node
/**
 * supabase/apartments.ts 테스트 — sanitize 함수 null 기본값, 필터링, 캐시 헤더, 배치 페이지네이션
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

// rateLimit 모킹 — withHandler의 checkRateLimit 경로 우회
vi.mock('../_lib/rateLimit.js', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ limited: false }),
}));

// Supabase 모킹 — 배치 페이지네이션을 위해 range 호출마다 다른 결과 반환 가능
const mockQuery = {
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  range: vi.fn().mockReturnThis(),
  not: vi.fn().mockReturnThis(),
  order: vi.fn().mockReturnThis(),
  limit: vi.fn().mockReturnThis(),
  single: vi.fn(),
};

vi.mock('../_lib/supabase.js', () => ({
  getSupabase: () => ({
    from: vi.fn((table) => {
      if (table === 'apartments') {
        return {
          select: vi.fn().mockReturnValue({
            not: vi.fn().mockReturnValue({
              order: vi.fn().mockReturnValue({
                limit: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValue({ data: { updated_at: '2025-01-01T00:00:00Z' } }),
                }),
              }),
            }),
          }),
        };
      }
      return mockQuery;
    }),
  }),
}));

const { default: handlerImport } = await import('./apartments.js');
const handler = handlerImport as any;

/** res 목 객체 팩토리 */
function makeRes() {
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    end: vi.fn(),
  };
  return res as any;
}

/** req 목 객체 팩토리 */
function makeReq(query: any = {}) {
  return { method: 'GET', query, headers: {} };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handler', () => {
  // 에러: GET 이외 메서드
  it('GET이 아닌 메서드는 405를 반환한다', async () => {
    const res = makeRes();
    await handler({ method: 'POST', query: {}, headers: {} }, res);
    expect(res.status).toHaveBeenCalledWith(405);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
  });

  // 정상: 데이터 반환 및 캐시 헤더
  it('정상 응답 시 Cache-Control 헤더를 설정한다', async () => {
    mockQuery.select.mockReturnThis();
    mockQuery.range.mockResolvedValue({ data: [], error: null, count: 0 });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', expect.stringContaining('s-maxage=60'));
    expect(res.status).toHaveBeenCalledWith(200);
  });

  // 에러: Supabase 에러
  it('Supabase 에러 시 500을 반환한다', async () => {
    mockQuery.range.mockResolvedValue({ data: null, error: { message: 'DB error' }, count: null });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.status).toHaveBeenCalledWith(500);
  });

  // 정상: region/gu 필터 적용
  it('region/gu 쿼리 파라미터로 필터링한다', async () => {
    mockQuery.range.mockResolvedValue({ data: [], error: null, count: 0 });
    const res = makeRes();
    await handler(makeReq({ region: '경기', gu: '화성시' }), res);
    expect(mockQuery.eq).toHaveBeenCalledWith('region', '경기');
    expect(mockQuery.eq).toHaveBeenCalledWith('gu', '화성시');
  });

  // 정상: 명시적 limit/offset → 단일 쿼리 경로
  it('limit/offset 파라미터를 안전하게 처리한다 (단일 쿼리)', async () => {
    mockQuery.range.mockResolvedValue({ data: [], error: null, count: 0 });
    const res = makeRes();
    await handler(makeReq({ limit: '50', offset: '10' }), res);
    expect(mockQuery.range).toHaveBeenCalledWith(10, 59); // offset=10, limit=50 → range(10, 59)
  });

  // 정상: 음수/비정상 limit 처리
  it('비정상 limit은 최소 1로 클램핑한다', async () => {
    const res = makeRes();
    await handler(makeReq({ limit: '-5' }), res);
    expect(mockQuery.range).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('array query values return 400 before querying', async () => {
    const res = makeRes();
    await handler(makeReq({ limit: ['1', '2'] }), res);
    expect(mockQuery.range).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
  });

  // 배치 페이지네이션: 1000개 이하 → 단일 배치
  it('1000개 이하 데이터는 단일 배치로 반환한다', async () => {
    const rows = Array.from({ length: 800 }, (_, i) => ({ id: i + 1, name: `apt${i}`, region: '경기' }));
    mockQuery.range.mockResolvedValueOnce({ data: rows, error: null, count: 800 });
    const res = makeRes();
    await handler(makeReq(), res);
    // range는 첫 배치만 호출 (0, 999)
    expect(mockQuery.range).toHaveBeenCalledTimes(1);
    expect(mockQuery.range).toHaveBeenCalledWith(0, 999);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data.length).toBe(800);
    expect(res.json.mock.calls[0][0].count).toBe(800);
  });

  // 배치 페이지네이션: 1500개 → 2배치
  it('1000개 초과 데이터는 배치 페이지네이션으로 전체를 반환한다', async () => {
    const batch1 = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, name: `apt${i}`, region: '경기' }));
    const batch2 = Array.from({ length: 500 }, (_, i) => ({ id: i + 1001, name: `apt${i + 1000}`, region: '경기' }));
    mockQuery.range
      .mockResolvedValueOnce({ data: batch1, error: null, count: 1500 }) // 첫 배치 (count 포함)
      .mockResolvedValueOnce({ data: batch2, error: null }); // 두 번째 배치
    const res = makeRes();
    await handler(makeReq(), res);
    expect(mockQuery.range).toHaveBeenCalledTimes(2);
    expect(mockQuery.range).toHaveBeenNthCalledWith(1, 0, 999);
    expect(mockQuery.range).toHaveBeenNthCalledWith(2, 1000, 1999);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data.length).toBe(1500);
    expect(res.json.mock.calls[0][0].count).toBe(1500);
  });

  // 배치 에러 시 부분 데이터 반환 (graceful degradation)
  it('배치 에러 시 첫 배치 데이터만이라도 반환한다', async () => {
    const batch1 = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, name: `apt${i}`, region: '경기' }));
    mockQuery.range
      .mockResolvedValueOnce({ data: batch1, error: null, count: 1500 })
      .mockResolvedValueOnce({ data: null, error: { message: 'timeout' } });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.status).toHaveBeenCalledWith(200);
    // 첫 배치 1000개는 반환
    expect(res.json.mock.calls[0][0].data.length).toBe(1000);
  });
});

describe('sanitize (null → 기본값)', () => {
  // sanitize 함수를 간접 테스트 (handler를 통해)
  it('위험 필드 null → 비관적 기본값, 혜택 필드 null → 0/false', async () => {
    const nullRow = {
      id: 1, name: '테스트아파트', region: '경기',
      // 나머지 모두 null/undefined
    };
    mockQuery.range.mockResolvedValue({ data: [nullRow], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);

    const responseData = res.json.mock.calls[0][0].data[0];

    // 비관적 기본값 (위험 필드)
    // 세션508: builderDebtRatio 는 250 폴백 제거, null 보존(모름=중립, scoreRisk 가 처리).
    expect(responseData.builderDebtRatio).toBeNull();
    expect(responseData.supplyRatio).toBe(150);
    expect(responseData.pir).toBe(10);
    expect(responseData.psr).toBe(1.5);
    expect(responseData.jeonseRate).toBeNull(); // 구 전세가율 폐지(세션648) — 가짜 40 기본값 없음
    expect(responseData.subwayDist).toBe(9999);
    expect(responseData.icDist).toBe(99);
    expect(responseData.ktxDist).toBe(99);
    expect(responseData.dataReliability).toBe(30);
    expect(responseData.schoolScore).toBe(50);

    // 낙관적 기본값 (혜택 필드 → 0/false)
    // 세션508: loanFree 는 false 폴백 제거, null 보존(모름=무페널티, scoreRisk 가 처리).
    //   optionFree/balconyFree/contractDiscount 는 스코어링 미사용 정보성 필드라 그대로 false 유지.
    expect(responseData.discountPct).toBe(0);
    expect(responseData.loanFree).toBeNull();
    expect(responseData.optionFree).toBe(false);
    expect(responseData.balconyFree).toBe(false);
    expect(responseData.cashback).toBe(0);
    expect(responseData.optionValue).toBe(0);
    expect(responseData.balconyValue).toBe(0);
    expect(responseData.contractDiscount).toBe(false);

    // 배열 기본값
    expect(responseData.benefits).toEqual([]);
    expect(responseData.noxious).toEqual([]);
    expect(responseData.nearbySchools).toEqual([]);
    expect(responseData.nearbyChildcare).toEqual([]);
    expect(responseData.nearbyFacilities).toEqual([]);
    expect(responseData.priceByArea).toEqual([]);
  });

  // unsoldRate 특수 로직: units <= 1이면 null
  it('units <= 1이면 unsoldRate는 null이다', async () => {
    const row = { id: 1, name: 'Test', region: '경기', units: 1, unsold: 0, unsoldRate: 50 };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.json.mock.calls[0][0].data[0].unsoldRate).toBeNull();
  });

  // 세션 446: 무력화 대상은 unsoldRate(률)뿐. unsold(세대수)는 raw 보존 (collect-data·VIEW 와 동일).
  it('unsoldRate > 100%이면 unsoldRate만 null, unsold(세대수)는 raw 보존', async () => {
    const row = { id: 1, name: 'Test', region: '경기', units: 100, unsold: 200, unsoldRate: 200, unsoldSource: 'applyhome' };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.unsoldRate).toBeNull();
    expect(d.unsold).toBe(200);
  });

  // 세션 446: 회차 폭발 패턴(용인 칸타빌 — units=회차 공급분 17, unsold=단지 전체 미분양 39).
  //   unsoldRate(130%)는 무력화(null)되지만 unsold(39 세대)는 raw 보존 → '미분양만 보기'에서
  //   사라지거나 '입주완료' 둔갑하던 잠복 P1 차단 (세션445 AptCard moveInDone 함정과 동형).
  it('회차 폭발 단지도 unsold(세대수)는 raw 보존 (입주완료 둔갑·미분양만보기 누락 방지)', async () => {
    const row = { id: 1, name: 'Test', region: '경기', units: 17, unsold: 39, unsoldRate: 130, unsoldSource: 'applyhome' };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.unsoldRate).toBeNull();
    expect(d.unsold).toBe(39);
  });

  // 세션 445: 100% 이하는 그대로 (?? 50 폴백 제거 — raw 값 정직 통과). 100 정확히는 유지.
  it('unsoldRate 100 이하는 그대로 통과한다 (?? 50 폴백 제거)', async () => {
    const row = { id: 1, name: 'Test', region: '경기', units: 100, unsold: 30, unsoldRate: 30, unsoldSource: 'applyhome' };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.json.mock.calls[0][0].data[0].unsoldRate).toBe(30);
  });

  // 세션719(👤 12-31): 통계청 비례배분 추정은 API 응답에서도 지운다.
  it('추정한 미분양(kosis)은 수·률·출처를 비워서 내보낸다', async () => {
    const row = { id: 1, name: 'Test', region: '경기', units: 100, unsold: 39, unsoldRate: 39, unsoldSource: 'kosis' };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.json.mock.calls[0][0].data[0]).toMatchObject({ unsold: null, unsoldRate: null, unsoldSource: null });
  });

  // 세션 445: units>1 인데 raw unsoldRate 가 null 이면 null 유지 (예전엔 50 으로 채웠음 → 점수 임의 등급).
  it('units>1 + unsoldRate null이면 null 유지 (50 폴백 안 함)', async () => {
    const row = { id: 1, name: 'Test', region: '경기', units: 100, unsold: 10, unsoldRate: null };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.json.mock.calls[0][0].data[0].unsoldRate).toBeNull();
  });

  // _fallback 플래그 테스트
  it('null 필드에 _fallback 플래그가 true로 설정된다', async () => {
    const row = { id: 1, name: 'Test', region: '경기', pir: null, psr: null };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d._fallbackPir).toBe(true);
    expect(d._fallbackPsr).toBe(true);
  });

  // 교통 상세 필드: subwayName, subwayLines, busStopNames가 sanitize에 포함되는지 검증
  it('교통 상세 필드가 API 응답에 포함된다 (subwayName, subwayLines, busStopNames)', async () => {
    const row = {
      id: 1, name: 'Test', region: '경기',
      subwayName: '강남역', subwayLines: '2호선,신분당선', busStopNames: '강남역사거리,역삼동주민센터',
    };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.subwayName).toBe('강남역');
    expect(d.subwayLines).toBe('2호선,신분당선');
    expect(d.busStopNames).toBe('강남역사거리,역삼동주민센터');
  });

  // 교통 상세 필드 null → null 기본값 (비관적이 아닌 nullable)
  it('교통 상세 필드 null → null 반환', async () => {
    const row = { id: 1, name: 'Test', region: '경기' };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.subwayName).toBeNull();
    expect(d.subwayLines).toBeNull();
    expect(d.busStopNames).toBeNull();
  });

  // 신규 필드 5건 (address, roadAddress, district, avgMaintenanceCost, primaryDirection)
  it('신규 5개 필드가 값 있을 때 정상 통과한다', async () => {
    const row = {
      id: 1, name: 'Test', region: '경기',
      address: '경기도 화성시 동탄면 123',
      roadAddress: '경기도 화성시 동탄대로 456',
      district: '동탄2신도시',
      avgMaintenanceCost: 15,
      primaryDirection: '남향',
    };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.address).toBe('경기도 화성시 동탄면 123');
    expect(d.roadAddress).toBe('경기도 화성시 동탄대로 456');
    expect(d.district).toBe('동탄2신도시');
    expect(d.avgMaintenanceCost).toBe(15);
    expect(d.primaryDirection).toBe('남향');
  });

  // 신규 5개 필드 null → null 기본값
  it('신규 5개 필드 null → null 반환', async () => {
    const row = { id: 1, name: 'Test', region: '경기' };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.address).toBeNull();
    expect(d.roadAddress).toBeNull();
    expect(d.district).toBeNull();
    expect(d.avgMaintenanceCost).toBeNull();
    expect(d.primaryDirection).toBeNull();
  });

  // 네이버 폴백: nearbyMedian이 null이면 naverNearbyMedian 사용
  it('nearbyMedian null 시 naverNearbyMedian으로 폴백한다', async () => {
    const row = { id: 1, name: 'Test', region: '경기', nearbyMedian: null, naverNearbyMedian: 50000 };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.nearbyMedian).toBe(50000);
    expect(d._fallbackNearbyMedian).toBe(true);
  });

  // KOSIS 시장 통계 5개 필드 — 정보성 ?? null
  it('KOSIS 시장 통계 필드가 값 전달 및 null 기본값 동작', async () => {
    const row = { id: 1, name: 'Test', region: '경기', priceIndex: 232.0, avgPriceSqm: 7312, newSupply: 3279, initialSaleRate: 80.1, landCostRatio: 40, housingSupplyLevel: 99.4 };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    // 값이 있을 때 그대로 전달
    expect(d.priceIndex).toBe(232.0);
    expect(d.avgPriceSqm).toBe(7312);
    expect(d.newSupply).toBe(3279);
    expect(d.initialSaleRate).toBe(80.1);
    expect(d.landCostRatio).toBe(40);
    // 주택보급률 (세션 457) — 정보성 ?? null, 점수 미반영
    expect(d.housingSupplyLevel).toBe(99.4);
  });

  it('KOSIS 시장 통계 null → null 기본값', async () => {
    const row = { id: 1, name: 'Test', region: '경기' };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.priceIndex).toBeNull();
    expect(d.avgPriceSqm).toBeNull();
    expect(d.newSupply).toBeNull();
    expect(d.initialSaleRate).toBeNull();
    expect(d.landCostRatio).toBeNull();
    expect(d.housingSupplyLevel).toBeNull();
  });

  // 세션 508: hugGuarantee 는 null 보존 (수집률 0% — `?? false` 로 굳히면 전 단지가 "보증 없음"이 되어
  //   scoreRisk 에서 +40 위험 페널티를 먹는다. unsoldRate 세션445 선례와 같은 결).
  it('hugGuarantee null → false 로 강제되지 않고 null 보존', async () => {
    const row = { id: 1, name: 'Test', region: '경기' }; // hugGuarantee 부재 = 미수집
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.hugGuarantee).toBeNull();
    expect(d.hugGuarantee).not.toBe(false);
    // 대조군: 같은 sanitizeTransaction 블록의 isRegulated 는 기존대로 false 강제 유지
    //   (dsr40pass 는 세션513에 null 보존으로 바뀌었다 — 아래 전용 테스트 참조)
    expect(d.isRegulated).toBe(false);
  });

  // 세션607(시세 비교 범위 좁히기 다): 가격 점수 입력 9칸은 화이트리스트에 있어야 라이브 API 에서도 점수에 닿는다.
  //   값은 그대로, 없으면 null(기본값을 지어 넣으면 없는 비교가 생긴다).
  it('시세 비교 범위 9칸 — 값은 그대로 통과 · 없으면 null', async () => {
    const scoped = {
      cmpScope: 'complex', cmpFairPrice: 61000, cmpN: 4, cmpMonths: 12, cmpAreaMode: 'same_area', cmpSrc: 'sale',
      complexJeonseRate: 72.5, complexJeonseN: 3, complexSaleN: 5,
    };
    mockQuery.range.mockResolvedValue({ data: [{ id: 1, name: 'A', region: '경기', ...scoped }, { id: 2, name: 'B', region: '경기' }], error: null, count: 2 });
    const res = makeRes();
    await handler(makeReq(), res);
    const [a, b] = res.json.mock.calls[0][0].data;
    for (const [k, v] of Object.entries(scoped)) {
      expect(a[k], k).toBe(v);
      expect(b[k], k).toBeNull();
    }
  });

  // 세션661: 실거래 범위 4칸도 같은 규칙 — 값은 그대로, 없으면 null(0 을 지어 넣으면 "0원~0원" 이라는 없는 범위)
  it('실거래 범위 4칸 — 값은 그대로 통과 · 없으면 null', async () => {
    const ranged = { cmpMin: 58000, cmpMax: 64200, complexJeonseMin: 31000, complexJeonseMax: 36000 };
    mockQuery.range.mockResolvedValue({ data: [{ id: 1, name: 'A', region: '경기', ...ranged }, { id: 2, name: 'B', region: '경기' }], error: null, count: 2 });
    const res = makeRes();
    await handler(makeReq(), res);
    const [a, b] = res.json.mock.calls[0][0].data;
    for (const [k, v] of Object.entries(ranged)) {
      expect(a[k], k).toBe(v);
      expect(b[k], k).toBeNull();
    }
  });

  // 세션 513: recentTrades6m·dsr40pass 도 null 보존 (hugGuarantee 세션508 선례와 동형).
  //   `?? 0`/`?? false` 는 "안 재봤다"를 "재봤더니 0건/미통과"로 굳혀 화면에 거짓을 낸다.
  it('recentTrades6m null → 0 으로 강제되지 않고 null 보존', async () => {
    const row = { id: 1, name: 'Test', region: '경기' }; // recentTrades6m 부재 = 미수집
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.recentTrades6m).toBeNull();
    expect(d.recentTrades6m).not.toBe(0);
  });

  it('recentTrades6m 0 은 그대로 0 (?? 는 0 을 삼키지 않는다)', async () => {
    const row = { id: 1, name: 'Test', region: '경기', recentTrades6m: 0 };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.json.mock.calls[0][0].data[0].recentTrades6m).toBe(0);
  });

  it('dsr40pass null → false 로 강제되지 않고 null 보존', async () => {
    const row = { id: 1, name: 'Test', region: '경기' }; // dsr40pass 부재 = 산출 불가
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.dsr40pass).toBeNull();
    expect(d.dsr40pass).not.toBe(false);
  });

  it('dsr40pass 값이 있으면 그대로 전달 (true/false)', async () => {
    for (const v of [true, false]) {
      const row = { id: 1, name: 'Test', region: '경기', dsr40pass: v };
      mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res.json.mock.calls[0][0].data[0].dsr40pass).toBe(v);
    }
  });

  it('hugGuarantee 값이 있으면 그대로 전달 (true/false)', async () => {
    for (const v of [true, false]) {
      const row = { id: 1, name: 'Test', region: '경기', hugGuarantee: v };
      mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
      const res = makeRes();
      await handler(makeReq(), res);
      expect(res.json.mock.calls[0][0].data[0].hugGuarantee).toBe(v);
    }
  });

  // 리팩토링 회귀 방어: sanitize()가 모든 필드를 반환하는지 전수 검증
  it('sanitize()는 전체 필드를 반환한다 (리팩토링 회귀 방어)', async () => {
    const row = { id: 1, name: 'X', region: '경기' };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];

    const expectedKeys = [
      // _fallback 10개(구 전세가율 플래그는 세션648 폐지)
      '_fallbackPir', '_fallbackPsr', '_fallbackSupplyRatio',
      '_fallbackUnsoldRate', '_fallbackBuilderDebt', '_fallbackDataReliability',
      '_fallbackNearbyMedian', '_fallbackNearbyBuildYear', '_fallbackAvgFloor',
      '_fallbackCancelRatio6m',
      // 기본 + 위치
      'id', 'name', 'dong', 'gu', 'region', 'address', 'roadAddress', 'district',
      'lat', 'lng', 'builder', 'avgMaintenanceCost', 'primaryDirection',
      'heatFuel', 'corridorType', 'buildingCoverageRatio', 'layout', 'floors',
      'units', 'unsold', 'unsoldRate', 'updatedAt', 'completion', 'heating',
      'maxFloor', 'parkingRatio', 'floorAreaRatio', 'exclusiveRatio',
      'energyGrade', 'greenBldg', 'quakeDesign', 'hasPool', 'announcementUrl',
      // 혜택
      'discountPct', 'loanFree', 'loanFreePct', 'optionFree', 'optionValue',
      'balconyFree', 'balconyValue', 'cashback', 'contractDiscount', 'benefits',
      // 미래가치 + 환경
      'transitDev', 'devDist', 'cityDev', 'industryDev',
      'view', 'sunlight', 'noise', 'noxious', 'noxiousDist',
      // 분양가
      'area', 'price', 'pp',
      // 인프라
      'hospital', 'hospitalDist', 'mart', 'conv', 'cafe', 'culture', 'bank',
      'pharmacy', 'martDist', 'convDist', 'parkDist', 'cafeDist', 'cultureDist',
      'bankDist', 'pharmacyDist', 'park', 'subwayDist', 'nearbyFacilities',
      'childcare', 'childcareDist', 'emergency', 'emergencyDist', 'police', 'policeDist',
      // 대기질/치안/학군
      'airQuality', 'crimeSafetyGrade', 'schoolScore', 'schoolGrade', 'nearbySchools', 'nearbyChildcare',
      // 교통
      'busRoutes', 'icDist', 'ktxDist', 'subwayName', 'subwayLines', 'busStopNames',
      // 건설사/지역
      'builderDebtRatio', 'builderCreditGrade',
      'popGrowth', 'netMigration', 'supplyRatio',
      // KOSIS 통계
      'priceIndex', 'avgPriceSqm', 'newSupply', 'initialSaleRate', 'landCostRatio', 'housingSupplyLevel',
      // 공시가격 (세션 505) — sanitize 는 허용목록이라, 이 줄이 빠지면 VIEW 에 값이 있어도 응답에서 사라진다
      'housingPrice',
      // 청약 경쟁률
      'competitionRate', 'competitionSupply', 'competitionApplicants',
      // 무순위 이벤트
      'unsoldEventCount', 'lastUnsoldEventAt',
      // 실거래
      'nearbyMedian', 'recentTrades6m', 'nearbyBuildYear', 'avgFloor', 'floorRange',
      'jeonseRate', 'pir', 'psr', 'cancelRatio6m',
      // 규제/보증
      'isRegulated', 'dsr40pass', 'hugGuarantee',
      // 시세 배열
      'priceByArea', 'rentByArea', 'jeonseByArea', 'priceByFloor',
      // 메타
      'dataReliability',
      // 네이버 교차검증
      'naverNearbyMedian', 'naverNearbyAvg', 'naverJeonseRate', 'naverSellCount',
      'naverJeonseCount', 'naverWolseCount', 'naverBuildYear', 'naverAvgFloor',
      'naverSchoolWalkMin', 'naverNearbyCount', 'naverFetchedAt',
      // 건축HUB 에너지
      'elecUsageKwh', 'gasUsageMj', 'energyCollectedAt',
      // 스코어링 캐시
      'catsCache',
      // 분양정보 19개
      'presaleMinPrice', 'presaleMaxPrice', 'presalePp', 'presaleType',
      'presaleStage', 'presaleStageCode', 'presaleImageUrl', 'naverPresaleNo',
      'naverPresaleSeq', 'presaleGeneralSupply', 'presaleBuildings', 'presaleParking',
      'presaleInquiry', 'presaleFeatures', 'presaleMoveIn', 'presaleRecruitDate',
      'presaleSchedule', 'presaleHousingType', 'presaleFetchedAt',
    ];
    for (const key of expectedKeys) {
      expect(d).toHaveProperty(key);
    }
    expect(d).not.toHaveProperty('_fallbackJeonseRate'); // 구 전세가율 폐지(세션648)
  });
});

// 세션635 다: VIEW 가 새로 내는 묶음 칸 5개는 정보성(점수 미사용) — sanitize 가 그대로 통과시킨다.
//   허용목록이라 이 줄이 빠지면 VIEW 에 값이 있어도 응답에서 사라지고, 화면은 옛 규칙으로 다시 묶는다.
describe('sanitize — 한 단지 = 한 장 묶음 칸 통과(세션635 다)', () => {
  it('complexKey·memberIds·materialId·noticeName·aliasIds 를 그대로 낸다', async () => {
    const row = {
      id: 'ah-1', name: '하양', region: '경북',
      complexKey: 'K', memberIds: ['ah-1', 'ap-9'], materialId: 'ap-9', noticeName: '하양(2차)', aliasIds: ['ah-1', 'ah-7', 'ap-9'],
    };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.complexKey).toBe('K');
    expect(d.memberIds).toEqual(['ah-1', 'ap-9']);
    expect(d.materialId).toBe('ap-9');
    expect(d.noticeName).toBe('하양(2차)');
    expect(d.aliasIds).toEqual(['ah-1', 'ah-7', 'ap-9']);
  });
  it('칸이 없으면(옛 VIEW) memberIds·aliasIds·complexKey 는 null', async () => {
    mockQuery.range.mockResolvedValue({ data: [{ id: 'ah-1', name: '하양', region: '경북' }], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.memberIds).toBeNull();
    expect(d.aliasIds).toBeNull();
    expect(d.complexKey).toBeNull();
  });
});

// 세션689 PR-3 — 미분양 상태 칸 3(VIEW 20261102000002 끝 3줄)을 허용목록이 통과시킨다. 줄을 빼면 이 응답에서 칩·상세 「비공개」가 사라져 red.
describe('sanitize — 지자체 명단 상태 칸 통과(세션689)', () => {
  it('unsoldSource·unsoldListedHidden·unsoldListedAsOf 를 그대로 낸다', async () => {
    const row = {
      id: 'ah-2025910146', name: '두류', region: '대구', unsold: null, unsoldRate: null,
      unsoldSource: 'govlist', unsoldListedHidden: true, unsoldListedAsOf: '2026-09-30',
    };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.unsoldSource).toBe('govlist');
    expect(d.unsoldListedHidden).toBe(true);
    expect(d.unsoldListedAsOf).toBe('2026-09-30');
  });
  it('칸이 없으면(옛 VIEW) 출처·기준월 null · 비공개 false(화면 = 지금 그대로)', async () => {
    mockQuery.range.mockResolvedValue({ data: [{ id: 'ah-1', name: 'X', region: '대구' }], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    expect(d.unsoldSource).toBeNull();
    expect(d.unsoldListedHidden).toBe(false);
    expect(d.unsoldListedAsOf).toBeNull();
  });
});

// 세션 578 — 같은 동 최근 6개월 매매 건수: 값은 그대로, 없으면 null(0 이나 빈 객체로 지어내지 않는다)
describe('같은 동 6개월 매매 dongSale6m (세션 578)', () => {
  it.each([
    ['건수', { n: 53, dong: '장안동' }, { n: 53, dong: '장안동' }],
    ['0건', { n: 0, dong: null }, { n: 0, dong: null }],
    ['모름(null)', null, null],
    ['칸 없음(옛 VIEW)', undefined, null],
  ])('%s', async (_label, value, want) => {
    const row = { id: 'ah-1', name: 'X', region: '서울', ...(value === undefined ? {} : { dongSale6m: value }) };
    mockQuery.range.mockResolvedValue({ data: [row], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    expect(res.json.mock.calls[0][0].data[0].dongSale6m).toEqual(want);
  });
});

// 세션607 다) 보완(검사관 A M12 · 사장님 결정 B4) — VIEW 마이그 파일을 직접 읽는 정적 가드.
//   VIEW 별칭 하나가 오타면 그 칸은 화이트리스트에서 늘 undefined → null 이 되어 점수가 조용히 중립이 된다.
//   주석(-- …)은 걷어내고 본다 — 머리말에 칸 이름·옛 식이 설명으로 적혀 있어 그대로 세면 무효다.
//   세션609 라): 화면 칸 3개(dongFact·complexTable·complexJeonseTable)가 끝에 붙어 9 → 12. `dong_fact` 는
//   `cmp_`·`complex_` 접두가 아니라 정규식에 `dong_` 를 더했다(빠뜨리면 11 로 세어 빨강).
//   세션661: 실거래 범위 4칸(cmpMin·cmpMax·complexJeonseMin·complexJeonseMax)이 끝에 붙어 12 → 16. 읽는 VIEW 파일 = 20261026000002.
//   세션 578: 같은 동 6개월 매매(dongSale6m)가 끝에 붙어 16 → 17. 칸 이름에 숫자가 있어 정규식 글자 묶음에 0-9 를 더했다(빠뜨리면 16).
describe('VIEW 마이그(최신 20261225000002) ↔ 라이브 API 화이트리스트 (세션607 정적 가드)', () => {
  const stripSql = (p: string) =>
    readFileSync(new URL(p, import.meta.url), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.replace(/--.*$/, ''))
      .join('\n');
  // 세션661: 최신 VIEW 파일을 읽는다(20261013 본문 + 끝 4칸). 롤백은 거래 범위 칸을 처음 넣은 20261007 판의 것 그대로(그 칸이 하나도 없는 판).
  // 세션676 PR-C: 최신 VIEW = 20261031000000(20261026000002 본문 + 제목·시공사 — 아래 칸 별칭·신뢰도 식은 그대로)
  // 세션687 PR-1: 최신 VIEW = 20261102000002(20261031000000 본문 + 묶음 미분양 govlist 순위·끝 새 칸 3 — 아래 칸 별칭·신뢰도 식은 그대로)
  // 세션 578: 최신 VIEW = 20261225000002(20261104000000 본문 + 끝 새 칸 dongSale6m)
  const mig = stripSql('../../supabase/migrations/20261225000002_view_add_dong_sale_6m.sql');
  const rollback = stripSql('../../supabase/migrations/_rollbacks/20261007000001_rollback_view_add_trade_scope.sql');
  // 세션661 범위 칸의 롤백 = 20261013 본문 재생성(기존 12칸은 있고 새 4칸만 없다)
  const rangeRollback = stripSql('../../supabase/migrations/_rollbacks/20261026000003_rollback_view_add_range_cols.sql');
  const RANGE_ALIASES = ['cmpMin', 'cmpMax', 'complexJeonseMin', 'complexJeonseMax'];
  const aliasesOf = (sql: string) =>
    [...sql.matchAll(/\bts\.(?:cmp_|complex_|dong_)[a-z0-9_]+\s+AS\s+"([A-Za-z0-9]+)"/g)].map((m) => m[1]);
  const count = (sql: string, needle: string) => sql.split(needle).length - 1;

  it('마이그가 내보내는 별칭 17개(점수 입력 9 + 라) 화면 3 + 실거래 범위 4 + 같은 동 6개월 1) = 화이트리스트가 받는 17칸 (집합·개수 둘 다)', async () => {
    const viewAliases = aliasesOf(mig);
    expect(viewAliases).toHaveLength(17);
    expect(viewAliases).toContain('dongSale6m');
    for (const a of RANGE_ALIASES) expect(viewAliases).toContain(a);
    // 화이트리스트 이름은 실제 sanitize 출력에서 읽는다(소스 문자열이 아니라 동작)
    mockQuery.range.mockResolvedValue({ data: [{ id: 1, name: 'A', region: '경기' }], error: null, count: 1 });
    const res = makeRes();
    await handler(makeReq(), res);
    const d = res.json.mock.calls[0][0].data[0];
    // complexKey 는 묶음 열쇠(세션635)이지 거래 범위 칸이 아니라 마이그 별칭 대조에서 뺀다
    const whitelist = Object.keys(d).filter((k) => /^(cmp|complex|dong)[A-Z]/.test(k) && k !== 'complexKey');
    expect(whitelist).toHaveLength(17);
    expect(new Set(viewAliases)).toEqual(new Set(whitelist));
  });

  it('롤백 파일(20261007 판)에는 그 17칸이 없다', () => {
    expect(aliasesOf(rollback)).toHaveLength(0);
    for (const a of aliasesOf(mig)) expect(count(rollback, `"${a}"`), a).toBe(0);
  });

  it('범위 칸 롤백(20261026000003)에는 새 4칸(과 그 뒤에 생긴 dongSale6m)만 없다 — 기존 12칸은 그대로(20261013 본문 재생성)', () => {
    const rb = aliasesOf(rangeRollback);
    expect(rb).toHaveLength(12);
    for (const a of RANGE_ALIASES) expect(count(rangeRollback, `"${a}"`), a).toBe(0);
    for (const a of aliasesOf(mig).filter((x) => !RANGE_ALIASES.includes(x) && x !== 'dongSale6m')) expect(rb, a).toContain(a);
  });

  it('dataReliability 는 새 비교 칸을 센다 — 옛 칸(nearby_median·jeonse_rate) 0건, 롤백엔 옛 식 1건씩', () => {
    expect(count(mig, 'ts.nearby_median IS NOT NULL')).toBe(0);
    expect(count(mig, 'ts.jeonse_rate IS NOT NULL')).toBe(0);
    expect(count(mig, "ts.cmp_scope IN ('complex', 'dong_peer') THEN 15")).toBe(1);
    expect(count(mig, 'ts.complex_jeonse_rate IS NOT NULL THEN 10')).toBe(1);
    expect(count(rollback, 'ts.nearby_median IS NOT NULL')).toBe(1);
    expect(count(rollback, 'ts.jeonse_rate IS NOT NULL')).toBe(1);
  });

  // 세션609(재검사 🟡3): 신뢰도 식은 "합계 100" 이 머리말 약속인데 시험이 없었다 — 한 항만 바뀌어도
  //   LEAST(100, …) 가 넘침을 조용히 깎아 화면엔 티가 안 난다. 앵커를 못 찾으면 실패한다(조용한 통과 금지).
  const reliabilityWeights = (sql: string) => {
    const startAnchor = 'GREATEST(0, LEAST(100, (';
    const endAnchor = '))) AS "dataReliability"';
    expect(count(sql, startAnchor)).toBe(1);
    const start = sql.indexOf(startAnchor);
    const end = sql.indexOf(endAnchor, start);
    expect(end).toBeGreaterThan(start);
    const block = sql.slice(start + startAnchor.length, end);
    return [...block.matchAll(/\bTHEN\s+(\d+)\b/g)].map((m) => Number(m[1]));
  };

  it('dataReliability 식 — 항 9개·합 100 (마이그·롤백 둘 다)', () => {
    for (const [name, sql] of [
      ['마이그', mig],
      ['롤백', rollback],
    ] as const) {
      const w = reliabilityWeights(sql);
      expect(w, name).toHaveLength(9);
      expect(w.reduce((s, x) => s + x, 0), name).toBe(100);
    }
  });
});
