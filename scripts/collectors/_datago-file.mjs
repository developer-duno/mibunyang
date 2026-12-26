// @ts-check
/**
 * data.go.kr 파일데이터 받기 공용 — 「지금 올라와 있는 판」의 파일 번호를 매번 물어본다.
 *
 *   ① 안내 페이지(/data/{pk}/fileData.do)  → publicDataDetailPk(`uddi:…`)
 *   ② POST selectFileDataDownload.do       → atchFileId · 판 이름(…_20260101)
 *   ③ GET fileDownload.do                  → 파일(받기는 부르는 쪽이 한다 — 크기·형식이 저마다 다르다)
 *
 * `uddi:…` 도 새 판이 올라오면 바뀐다. 옛 `uddi:` 로 ②를 부르면 **오류 없이 옛 판 번호**가 온다
 * (2026-12-26 실측 · 15067528 버스정류장: 옛 uddi → 20251031 판, 지금 uddi → 20261109 판).
 */
import { fetchWithRetry } from "./_shared.mjs";

const BASE = "https://www.data.go.kr";
// 빈 User-Agent 는 포털이 연결을 끊는다(ECONNRESET).
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

/**
 * 안내 페이지 HTML 에서 지금 판의 식별자를 뽑는다. 못 찾으면 던진다.
 * @param {string} html
 * @returns {string}
 */
export function parseDetailPk(html) {
  const hit = html.match(/name="publicDataDetailPk"\s+value="(uddi:[^"\s]+)"/);
  if (!hit) throw new Error("data.go.kr 안내 페이지에서 publicDataDetailPk(uddi:…)를 못 찾음 — 화면 구조 변경 또는 오류 페이지");
  return hit[1];
}

/**
 * ② 식별자 → 파일 번호. `name` 은 포털이 적은 판 이름(없으면 빈 글자).
 * @param {string} publicDataPk
 * @param {string} publicDataDetailPk
 * @returns {Promise<{ atchFileId: string, fileDetailSn: string, name: string }>}
 */
export async function resolveAtchFileId(publicDataPk, publicDataDetailPk) {
  const res = await fetchWithRetry(
    `${BASE}/tcs/dss/selectFileDataDownload.do`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": USER_AGENT },
      body: new URLSearchParams({
        publicDataPk,
        publicDataDetailPk,
        atchFileId: "",
        fileDetailSn: "1",
        publicDataTyCode: "PR0051",
      }),
      signal: AbortSignal.timeout(20000),
    },
    3,
  );
  const json = await res.json();
  if (!json?.status || !json?.atchFileId) {
    throw new Error(`atchFileId resolve 응답 이상: ${JSON.stringify(json).slice(0, 200)}`);
  }
  return {
    atchFileId: json.atchFileId,
    fileDetailSn: String(json.fileDetailSn ?? "1"),
    name: String(json.dataSetFileDetailInfo?.dataNm ?? ""),
  };
}

/**
 * ①+② 데이터셋 번호 → 지금 올라와 있는 판의 파일 번호. 어느 단계든 못 알아내면 던진다(박아 둔 번호로 돌아가지 않는다).
 * @param {string} publicDataPk
 * @returns {Promise<{ atchFileId: string, fileDetailSn: string, name: string }>}
 */
export async function resolveLatestFile(publicDataPk) {
  const res = await fetchWithRetry(
    `${BASE}/data/${publicDataPk}/fileData.do`,
    { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(20000) },
    3,
  );
  return resolveAtchFileId(publicDataPk, parseDetailPk(await res.text()));
}

/**
 * ③ 받기 주소.
 * @param {{ atchFileId: string, fileDetailSn: string }} ref
 * @returns {string}
 */
export function fileDownloadUrl({ atchFileId, fileDetailSn }) {
  return `${BASE}/cmm/cmm/fileDownload.do?atchFileId=${encodeURIComponent(atchFileId)}&fileDetailSn=${encodeURIComponent(fileDetailSn)}&insertDataPrcus=N`;
}
