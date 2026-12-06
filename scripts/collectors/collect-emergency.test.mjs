// @ts-check
import { describe, it, expect } from "vitest";
import { haversine, matchNearest, fetchEmergencyList } from "./collect-emergency.mjs";

// 응급의료기관 수집기 테스트 — haversine 거리 계산 + 최근접 매칭 로직

describe("haversine", () => {
  // 정상: 서울시청↔강남역 약 5.3km
  it("서울시청↔강남역 거리 계산", () => {
    const dist = haversine(37.5666, 126.9784, 37.4979, 127.0276);
    expect(dist).toBeGreaterThan(5);
    expect(dist).toBeLessThan(9);
  });

  // 정상: 동일 좌표 → 0
  it("동일 좌표는 0km", () => {
    expect(haversine(37.5, 127.0, 37.5, 127.0)).toBe(0);
  });
});

describe("matchNearest", () => {
  const facilities = [
    { name: "A응급실", type: "권역응급의료센터", lat: 37.57, lng: 126.98 },
    { name: "B응급실", type: "지역응급의료기관", lat: 37.50, lng: 127.03 },
    { name: "C응급실", type: "지역응급의료기관", lat: 35.10, lng: 129.03 }, // 부산 (먼 거리)
  ];

  // 정상: 가까운 시설 매칭 + 최근접 name/type 노출
  it("서울 단지는 A/B 응급실 2개 매칭 (10km 이내) + 최근접 name/type", () => {
    const apt = { lat: 37.55, lng: 127.00 };
    const result = matchNearest(/** @type {any} */ (apt), facilities);
    expect(result.count).toBe(2); // A, B만 10km 이내
    expect(result.dist).toBeGreaterThan(0);
    expect(result.dist).toBeLessThan(5000); // 5km 이내
    // 신규: 최근접 1건 name/type 노출 (A/B 중 가까운 시설)
    expect(["A응급실", "B응급실"]).toContain(result.name);
    expect(result.type).toBeTruthy();
  });

  // 에러: 빈 시설 목록 → null name/type
  it("시설 0건 시 Infinity 거리 + null name/type", () => {
    const result = matchNearest(/** @type {any} */ ({ lat: 37.5, lng: 127.0 }), []);
    expect(result.count).toBe(0);
    expect(result.dist).toBe(Infinity);
    expect(result.name).toBeNull();
    expect(result.type).toBeNull();
  });

  // 정상: 동일 좌표 시 정확한 시설명 매칭
  it("B응급실 동일 좌표 시 dist=0 + name 정확 매칭", () => {
    const apt = { lat: 37.50, lng: 127.03 }; // B 동일 좌표
    const result = matchNearest(/** @type {any} */ (apt), facilities);
    expect(result.dist).toBe(0);
    expect(result.name).toBe("B응급실");
    expect(result.type).toBe("지역응급의료기관");
  });

  // 정상: 부산 단지는 C 만 최근접 (10km 이내)
  it("부산 단지는 C응급실 최근접 (count=1, 동일 좌표 dist=0)", () => {
    const apt = { lat: 35.10, lng: 129.03 }; // C 동일 좌표
    const result = matchNearest(/** @type {any} */ (apt), facilities);
    expect(result.count).toBe(1); // C 만 10km 이내
    expect(result.name).toBe("C응급실");
    expect(result.type).toBe("지역응급의료기관");
    expect(result.dist).toBe(0);
  });
});

// 세션 548 — 목록 받기 실패·오류 봉투·덜 받음은 「0건」이 아니다(던져서 infra 를 덮지 않는다).
describe("fetchEmergencyList 실패 판정", () => {
  /** 시설 줄 n 개(start 부터) — noCoord 면 좌표 빈 줄 */
  const items = (/** @type {number} */ n, start = 0, noCoord = false) =>
    Array.from({ length: n }, (_, i) =>
      `<item><dutyName>병원${start + i}</dutyName><dutyEmclsName>지역응급의료기관</dutyEmclsName>`
      + `<wgs84Lat>${noCoord ? "" : 37.5}</wgs84Lat><wgs84Lon>${noCoord ? "" : 127.0}</wgs84Lon></item>`).join("");
  /** 정상 봉투(resultCode 00) */
  const ok = (/** @type {string} */ body, /** @type {number} */ total) =>
    `<response><header><resultCode>00</resultCode><resultMsg>NORMAL SERVICE.</resultMsg></header>`
    + `<body><items>${body}</items><numOfRows>100</numOfRows><totalCount>${total}</totalCount></body></response>`;
  /** pageNo → 응답 XML 표. 없는 쪽은 던짐(시험이 너무 많이 부르면 드러나게) */
  const fake = (/** @type {Record<number, string>} */ pages) => {
    /** @type {number[]} */
    const calls = [];
    const fetcher = async (/** @type {string} */ url) => {
      const page = Number(/pageNo=(\d+)/.exec(url)?.[1]);
      calls.push(page);
      const xml = pages[page];
      if (xml === undefined) throw new Error(`예상 밖 쪽 ${page}`);
      return { text: async () => xml };
    };
    return { fetcher, calls };
  };

  // 정상: 2쪽 다 받음(좌표 없는 줄은 걸러도 받은 줄로 센다)
  it("정상 — 150건을 두 쪽에 다 받으면 성공, 좌표 없는 줄은 시설에서만 빠진다", async () => {
    const { fetcher, calls } = fake({ 1: ok(items(100), 150), 2: ok(items(48, 100) + items(2, 148, true), 150) });
    const r = await fetchEmergencyList(fetcher);
    expect(calls).toEqual([1, 2]);
    expect(r.totalCount).toBe(150);
    expect(r.received).toBe(150);
    expect(r.facilities.length).toBe(148);
  });

  // 0건: 정상 코드 + totalCount 0 — 전국 응급실 0곳은 있을 수 없으니 덮지 않고 실패
  it("정상 코드 + totalCount 0 이면 던진다(빈 목록으로 덮지 않음)", async () => {
    const { fetcher } = fake({ 1: ok("", 0) });
    await expect(fetchEmergencyList(fetcher)).rejects.toThrow("전체 0건");
  });

  // 봉투 오류: 첫 쪽이 HTTP 200 + resultCode 22(한도 초과)
  it("첫 쪽 오류 봉투(resultCode 22) 면 던진다", async () => {
    const env = `<response><header><resultCode>22</resultCode><resultMsg>LIMITED NUMBER OF SERVICE REQUESTS EXCEEDS ERROR.</resultMsg></header></response>`;
    const { fetcher } = fake({ 1: env });
    await expect(fetchEmergencyList(fetcher)).rejects.toThrow("resultCode 22");
  });

  // 봉투 오류: 공공데이터포털 공통 봉투(returnReasonCode 30 = 키 미등록)
  it("공통 오류 봉투(returnReasonCode 30) 면 던진다", async () => {
    const env = `<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`;
    const { fetcher } = fake({ 1: env });
    await expect(fetchEmergencyList(fetcher)).rejects.toThrow("resultCode 30");
  });

  // 봉투 오류: 2쪽이 오류 봉투 — 1쪽 100줄만으로 덮지 않음
  it("중간 쪽 오류 봉투면 던진다(앞 쪽만으로 덮지 않음)", async () => {
    const env = `<response><header><resultCode>22</resultCode><resultMsg>LIMITED</resultMsg></header><body><items>${items(3)}</items><totalCount>250</totalCount></body></response>`;
    const { fetcher } = fake({ 1: ok(items(100), 250), 2: env });
    await expect(fetchEmergencyList(fetcher)).rejects.toThrow("2쪽 오류 봉투");
  });

  // 모양 모름: resultCode 도 item 도 없음
  it("resultCode·item 둘 다 없으면 「모양 모름」으로 던진다", async () => {
    const { fetcher } = fake({ 1: "<html>점검 중</html>" });
    await expect(fetchEmergencyList(fetcher)).rejects.toThrow("모양 모름");
  });

  // 덜 받음: 2쪽이 정상 코드인데 빈 쪽 — 받은 줄 100 < 전체 250
  it("중간 쪽이 빈 쪽이면 덜 받음으로 던진다", async () => {
    const { fetcher } = fake({ 1: ok(items(100), 250), 2: ok("", 250) });
    await expect(fetchEmergencyList(fetcher)).rejects.toThrow("받은 줄 100 / 전체 250");
  });

  // 덜 받음: 뒤 쪽이 totalCount 를 줄여 말해도 첫 쪽 값으로 고정
  it("뒤 쪽 totalCount 가 줄어도 첫 쪽 값(250)으로 대조한다", async () => {
    const { fetcher } = fake({ 1: ok(items(100), 250), 2: ok(items(50, 100), 150), 3: ok("", 150) });
    await expect(fetchEmergencyList(fetcher)).rejects.toThrow("받은 줄 150 / 전체 250");
  });

  // 세션548 검사 🟡: 잠깐 오류 코드(_molit-api 기준 01·02·04·05·99)는 같은 쪽을 3초·10초 쉬고 다시 부른다
  const codeEnv = (/** @type {string} */ c) => `<response><header><resultCode>${c}</resultCode><resultMsg>X</resultMsg></header></response>`;
  /** 차례로 답하는 가짜 — 부른 쪽 번호와 쉰 시간을 적는다 */
  const seq = (/** @type {string[]} */ answers) => {
    /** @type {number[]} */
    const calls = [];
    /** @type {number[]} */
    const waits = [];
    const fetcher = async (/** @type {string} */ url) => {
      calls.push(Number(/pageNo=(\d+)/.exec(url)?.[1]));
      const xml = answers.length > 1 ? answers.shift() : answers[0];
      return { text: async () => xml ?? "" };
    };
    const wait = async (/** @type {number} */ ms) => { waits.push(ms); };
    return { fetcher, wait, calls, waits };
  };

  it("잠깐 오류(04) 한 번 뒤 정상이면 성공 — 같은 쪽을 3초 쉬고 다시", async () => {
    const s = seq([codeEnv("04"), ok(items(5), 5)]);
    const r = await fetchEmergencyList(s.fetcher, s.wait);
    expect(s.calls).toEqual([1, 1]);
    expect(s.waits).toEqual([3000]);
    expect(r.facilities.length).toBe(5);
    expect(r.apiCalls).toBe(2);
  });

  it("계속 잠깐 오류(04)면 세 번 부른 뒤 던진다", async () => {
    const s = seq([codeEnv("04")]);
    await expect(fetchEmergencyList(s.fetcher, s.wait)).rejects.toThrow("resultCode 04");
    expect(s.calls).toEqual([1, 1, 1]);
    expect(s.waits).toEqual([3000, 10000]);
  });

  it("영구 오류(30 키 미등록)는 다시 안 부르고 바로 던진다", async () => {
    const s = seq([`<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`]);
    await expect(fetchEmergencyList(s.fetcher, s.wait)).rejects.toThrow("resultCode 30");
    expect(s.calls).toEqual([1]);
    expect(s.waits).toEqual([]);
  });

  // 좌표 있는 시설 0건 — 받은 줄은 다 있어도 쓸 게 없으면 덮지 않음
  it("받은 줄이 전부 좌표 없음이면 던진다", async () => {
    const { fetcher } = fake({ 1: ok(items(5, 0, true), 5) });
    await expect(fetchEmergencyList(fetcher)).rejects.toThrow("좌표 있는 시설 0건");
  });
});
