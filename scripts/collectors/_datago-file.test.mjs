// @ts-check
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./_shared.mjs", () => ({ fetchWithRetry: vi.fn() }));

const { parseDetailPk, resolveAtchFileId, resolveLatestFile, fileDownloadUrl } = await import("./_datago-file.mjs");
const fetchWithRetry = /** @type {import("vitest").Mock} */ (/** @type {unknown} */ ((await import("./_shared.mjs")).fetchWithRetry));

// 2026-12-26 에 받은 /data/3073746/fileData.do 와 selectFileDataDownload.do 응답에서 옮긴 글자.
const UDDI = "uddi:5f82ff99-7d19-4392-9497-b34767842922";
const PAGE = `
    <input type="hidden" id="publicDataDetailPk" name="publicDataDetailPk" value="${UDDI}" />
    <input type="hidden" id="publicDataPk" name="publicDataPk" value="3073746"  />
    <input type="hidden" id="updtDt" name="updtDt" value="2026-10-07 14:30:15.000"  />`;
const META = {
  dataSetFileDetailInfo: { publicDataPk: "3073746", publicDataDetailPk: UDDI, dataNm: "국토교통부_주택 공시가격 정보_20260101" },
  fileDetailSn: "1", dpk: UDDI, status: true, atchFileId: "FILE_000000007709942",
};
const page = (/** @type {string} */ html) => ({ ok: true, text: async () => html });
const meta = (/** @type {unknown} */ body) => ({ ok: true, json: async () => body });

beforeEach(() => { fetchWithRetry.mockReset(); });

describe("parseDetailPk — 안내 페이지에서 지금 판 식별자", () => {
  it("실제 페이지 글자에서 uddi 를 뽑는다", () => {
    expect(parseDetailPk(PAGE)).toBe(UDDI);
  });
  it("못 찾으면 던진다(오류 페이지·빈 값)", () => {
    expect(() => parseDetailPk("<html>점검 중</html>")).toThrow(/publicDataDetailPk/);
    expect(() => parseDetailPk(`<input name="publicDataDetailPk" value="" />`)).toThrow(/publicDataDetailPk/);
  });
});

describe("parseDetailPk — 여러 판이 섞인 페이지", () => {
  const OLD = "uddi:11111111-2222-3333-4444-555555555555";
  it("식별자 칸 앞에 있는 이력 링크의 옛 uddi 를 집지 않는다", () => {
    expect(parseDetailPk(`<a onclick="fileDetailObj.fn_fileDataDown('3073746', '${OLD}', '','1', '3')">2025</a>${PAGE}`)).toBe(UDDI);
  });
  it("서로 다른 식별자 칸이 둘이면 던진다(순서 무관), 같은 값 둘은 통과", () => {
    const old = PAGE.replace(UDDI, OLD);
    expect(() => parseDetailPk(old + PAGE)).toThrow(/2개/);
    expect(() => parseDetailPk(PAGE + old)).toThrow(/2개/);
    expect(parseDetailPk(PAGE + PAGE)).toBe(UDDI);
  });
});

describe("resolveAtchFileId — 응답이 물은 데이터셋의 것인가", () => {
  it("다른 데이터셋 번호가 오면 던진다", async () => {
    fetchWithRetry.mockResolvedValueOnce(meta({ ...META, dataSetFileDetailInfo: { ...META.dataSetFileDetailInfo, publicDataPk: "15067528" } }));
    await expect(resolveAtchFileId("3073746", UDDI)).rejects.toThrow(/다른 데이터셋\(15067528\)/);
  });
  it("그 칸이 없는 응답은 통과한다", async () => {
    fetchWithRetry.mockResolvedValueOnce(meta({ status: true, atchFileId: "FILE_X", fileDetailSn: "1" }));
    expect((await resolveAtchFileId("3073746", UDDI)).atchFileId).toBe("FILE_X");
  });
});

describe("resolveLatestFile — 페이지 → 파일 번호, 실패는 던진다", () => {
  it("페이지에서 읽은 식별자로 파일 번호를 묻는다", async () => {
    fetchWithRetry.mockResolvedValueOnce(page(PAGE)).mockResolvedValueOnce(meta(META));
    expect(await resolveLatestFile("3073746")).toEqual({
      atchFileId: "FILE_000000007709942", fileDetailSn: "1", name: "국토교통부_주택 공시가격 정보_20260101",
    });
    expect(fetchWithRetry.mock.calls[0][0]).toBe("https://www.data.go.kr/data/3073746/fileData.do");
    const [url, options] = fetchWithRetry.mock.calls[1];
    expect(url).toBe("https://www.data.go.kr/tcs/dss/selectFileDataDownload.do");
    expect(options.method).toBe("POST");
    expect(options.body.get("publicDataPk")).toBe("3073746");
    expect(options.body.get("publicDataDetailPk")).toBe(UDDI);
    expect(options.body.get("atchFileId")).toBe("");
  });
  it("페이지에 식별자가 없으면 파일 번호를 묻지도 않고 던진다", async () => {
    fetchWithRetry.mockResolvedValueOnce(page("<html></html>"));
    await expect(resolveLatestFile("3073746")).rejects.toThrow(/publicDataDetailPk/);
    expect(fetchWithRetry).toHaveBeenCalledTimes(1);
  });
  it("status 거짓·번호 없음이면 던진다", async () => {
    fetchWithRetry.mockResolvedValueOnce(meta({ ...META, status: false }));
    await expect(resolveAtchFileId("3073746", UDDI)).rejects.toThrow(/atchFileId/);
    fetchWithRetry.mockResolvedValueOnce(meta({ ...META, atchFileId: "" }));
    await expect(resolveAtchFileId("3073746", UDDI)).rejects.toThrow(/atchFileId/);
  });
});

describe("fileDownloadUrl", () => {
  it("파일 번호와 순번을 싣는다", () => {
    expect(fileDownloadUrl({ atchFileId: "FILE_000000007709942", fileDetailSn: "2" }))
      .toBe("https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId=FILE_000000007709942&fileDetailSn=2&insertDataPrcus=N");
  });
});
