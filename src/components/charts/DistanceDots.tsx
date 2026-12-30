import { memo } from "react";
import { C, F } from "@/theme";
import { ChartFrame } from "./ChartFrame";
import {
  isSentinel,
  SENTINEL_RADIUS_KM,
  COUNT_SEARCH_RADIUS_M,
  KAKAO_INFRA_DIST_FIELDS,
  type SentinelField,
} from "@/constants/sentinels";
import { DISTANCE_AXES, distanceItemKey, type DistanceItem } from "@/constants/distanceAxes";
import { schoolsOf, nearestSchoolDistance } from "@/lib/nearbySchools";
import type { Apt } from "@/types/scoring";

/**
 * 주변 시설까지 거리를 한눈에 — 점 하나가 시설 하나다. **왼쪽일수록 가깝다**.
 *
 * ## 왜 축을 나누나 (실측 근거, 2026-08-03 1,581행)
 *
 * 거리의 최댓값이 필드마다 자릿수가 다르다:
 *   카페 499m · 편의점 491m · 약국 498m / 병원 989m · 마트 999m · 공원 998m ·
 *   은행 998m · 문화 997m · 어린이집 983m / 경찰 2,971m · 지하철 9,484m /
 *   **응급의료 69,072m**
 * 하나의 축에 다 올리면 69km 짜리 하나 때문에 나머지 전부가 왼쪽 끝에 뭉쳐 **아무것도
 * 구분이 안 된다**. 그래서 자릿수가 비슷한 것끼리 묶어 축을 나눈다.
 *
 * ## 세션591 — 5줄로 (입지 탭 "접힘 없이 한눈에")
 *
 * - 초·중·고 가장 가까운 학교 → "걸어서 갈 만한 거리"(0~1km) 줄 — 학군 카드의 3줄을 옮겼다.
 * - `icDist`·`ktxDist` → **따로 한 줄 "고속도로·KTX"(0~20km)**(사장님 결정 L1). 단위가 km 라
 *   ×1000 해 m 축에 올린다 — 옛 주석이 "넣으려면 km 전용 축을 따로 만들어야 한다"던 그 축이다.
 *   99 는 "모름"이 아니라 **수집기가 20km 를 찾아봤는데 없던 것**이라 점 대신 "20km 안에 없음"
 *   (결정 L2). 지하철 9999 도 같은 원칙으로 "10km 안에 없음". 반경은 `SENTINEL_RADIUS_KM`.
 * - 옛 "안 보여드린 자료 4개" 서랍 → 새 줄 "개발 사업지까지"(0~5km). 이름이 없는 줄은 안 그린다.
 * - 좌표 공유 단지(`coordShared`)는 점을 하나도 안 그린다 — 전부 이 단지 좌표로 잰 값이라 이 단지
 *   것이 아니다. 학군·교통 카드와 같은 "위치 확인 중" 사실 한 줄(경고문 아님, 세션568-3).
 *
 * ## 일부러 뺀 것
 *
 * - `noxiousDist` — **멀수록 좋은** 유일한 필드다. "왼쪽일수록 가깝다=좋다" 규칙과
 *   방향이 반대라 같은 그림에 섞으면 정반대로 읽힌다. 치안·환경 칩이 이름과 함께 다룬다.
 */

// 축 정의(`DISTANCE_AXES`)는 `@/constants/distanceAxes` 에 있다 — 서랍(`lib/tabExtraFields`)이
// "이 그림이 이미 보여준 필드"를 세야 하는데, lib 이 components 를 import 하면 방향이 뒤집힌다.

const ROW_H = 22;
/** 개발 사업지의 이름 줄 높이(한 줄) */
const NAME_H = 16;
/**
 * 이름은 2줄까지(세션594 S10) — 옛 한 줄 말줄임은 터치 화면에서 전체 이름을 볼 길이 없었다(title 은 마우스 전용).
 * 짧은 이름은 한 줄(NAME_H) 그대로라 행 높이가 전과 같다.
 */
const NAME_MAX_LINES = 2;
// 세션 505 에 62 → 84. 라벨이 "병원"에서 "병원 12곳"으로 길어졌다 — 62 로 두면 개수가 잘린다.
const LABEL_W = 84;
const VALUE_W = 62;
/**
 * 줄 하나(이름 · 막대 · 값)의 최대 폭 — 세션675 👤 「점 그림 뜻·간격」. 막대가 flex:1 이라 넓은 화면(상세 창 760)에서는
 * 이름과 값이 약 550px 떨어져 어느 값이 어느 줄인지 눈으로 잇기 어려웠다. 휴대폰(390)은 이보다 좁아 그대로다.
 */
export const DOTS_MAX_W = 480;
/** 그림 위 한 줄 — 축 방향(왼쪽 = 0) 그대로. 축 밖 값(속 빈 주황 점)이 있을 때만 뒤 절을 붙인다 */
export const DOTS_LEGEND = "점이 왼쪽에 있을수록 가까워요";
export const DOTS_LEGEND_OVER = "속 빈 주황 점은 줄 끝보다 먼 곳";

/** m 를 사람이 읽는 말로 — 1km 넘으면 km */
export function fmtDist(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1).replace(/\.0$/, "")}km` : `${Math.round(m)}m`;
}

/** 쓸 수 있는 거리인가 — null·NaN·센티널 제외 (단위 변환 전 원래 값으로 본다) */
function usable(field: string, raw: unknown): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  if (isSentinel(field, n)) return null;
  return n;
}

/**
 * 센티널이면 "N km 안에 없음" — 수집기가 그 반경을 찾아봤는데 없던 것.
 *
 * ⚠️ 교통 자료 행 자체가 없는 단지(세션591 보완 F8 — 정적 JSON 1곳 = ah-2026910248)는 VIEW 가 지하철만
 * 9999 로 채우고 IC·KTX 는 null 로 둔다. 찾아본 적이 없으니 "10km 안에 없음"은 거짓이다 — 같은 수집기가
 * 함께 쓰는 IC·KTX 가 둘 다 null 이면 지하철 9999 도 "미수집"으로 본다(null 반환 → 화면은 "미수집").
 */
function outOfRange(field: string, value: unknown, row: Record<string, unknown>): string | null {
  if (value == null || !isSentinel(field, value)) return null;
  if (field === "subwayDist" && row.icDist == null && row.ktxDist == null) return null;
  return `${SENTINEL_RADIUS_KM[field as SentinelField]}km 안에 없음`;
}

/**
 * 쓸 수 있는 개수인가 — null·0·NaN 은 안 적는다.
 *
 * 0 을 "0곳"으로 적지 않는 이유: 수집이 안 된 것과 정말 한 곳도 없는 것을 이 값만으로는
 * 가를 수 없다. 그런데 바로 옆에 거리 값이 있으면 "0곳인데 200m"라는 모순된 줄이 된다.
 * 그래서 확실할 때만 병기하고, 아니면 옛 라벨 그대로 둔다.
 */
function usableCount(raw: unknown): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

/** "고양덕은 도시개발사업 0.3km" → 이름 "고양덕은 도시개발사업" · 300m. 끝에 km 가 없으면 이름만 */
const KM_TAIL_RE = /^(.*?)\s*(\d+(?:\.\d+)?)\s*km\s*$/i;
export function parseKmText(raw: unknown): { name: string | null; m: number | null } {
  if (typeof raw !== "string" || !raw.trim()) return { name: null, m: null };
  const t = raw.trim();
  const mm = KM_TAIL_RE.exec(t);
  if (!mm) return { name: t, m: null };
  const km = Number(mm[2]);
  return { name: mm[1].trim() || null, m: Number.isFinite(km) ? km * 1000 : null };
}

type Row = {
  key: string;
  label: string;
  /** 개발 사업지의 이름(라벨 아래 작은 글씨) */
  name: string | null;
  /** 거리(m) */
  v: number | null;
  /** 센티널 — 점 대신 적는 글자 */
  out: string | null;
  /** 그릴 줄인가(`onlyWhenPresent` 축에서 이름·거리가 다 없으면 false) */
  present: boolean;
  /** 찾아본 적이 없는 줄 — 축과 상관없이 안 그린다(세션675 B16: 개수도 거리도 null) */
  hidden?: boolean;
};

/**
 * 거리 null 인 개수 칸 시설 줄의 처리(세션675 B16) — 개수 0 + 반경 있음 = 「{반경} 안에 없음」 ·
 * 개수 null(안 찾아봄)이나 반경 없는 필드(응급의료) = 줄을 안 그림 · 개수 > 0 = 옛 「미수집」 그대로(모순이라 판정 안 함).
 */
function noneWithin(it: DistanceItem, raw: Record<string, unknown>): { out: string | null; hidden: boolean } {
  if (!it.countField) return { out: null, hidden: false };
  // B16c — 카카오 8종 거리가 전부 null 이면 그 수집기가 안 찾아본 단지(개수 0 은 기본값) → 8줄 숨김
  if (KAKAO_INFRA_DIST_FIELDS.includes(it.field) && KAKAO_INFRA_DIST_FIELDS.every((f) => raw[f] == null))
    return { out: null, hidden: true };
  const c = raw[it.countField];
  if (c == null) return { out: null, hidden: true };
  if (Number(c) !== 0) return { out: null, hidden: false };
  const r = COUNT_SEARCH_RADIUS_M[it.field];
  return r ? { out: `${fmtDist(r)} 안에 없음`, hidden: false } : { out: null, hidden: true };
}

function readRow(it: DistanceItem, raw: Record<string, unknown>): Row {
  const base = { key: distanceItemKey(it), label: it.label, name: null, out: null };
  if (it.schoolType) {
    const v = nearestSchoolDistance(schoolsOf(raw[it.field]), it.schoolType);
    return { ...base, v, present: v != null };
  }
  if (it.kmInText) {
    const p = parseKmText(raw[it.field]);
    return { ...base, name: p.name, v: p.m, present: p.name != null || p.m != null };
  }
  const n = usable(it.field, raw[it.field]);
  const v = n == null ? null : it.unit === "km" ? n * 1000 : n;
  const out = outOfRange(it.field, raw[it.field], raw);
  const name =
    it.nameField && typeof raw[it.nameField] === "string" && (raw[it.nameField] as string).trim()
      ? (raw[it.nameField] as string).trim()
      : null;
  const cnt = it.countField ? usableCount(raw[it.countField]) : null;
  const none = v == null && out == null ? noneWithin(it, raw) : { out: null, hidden: false };
  const out2 = out ?? none.out;
  return {
    ...base,
    // 세션 505: 라벨에 개수를 함께 적는다("병원 3곳").
    label: cnt != null ? `${it.label} ${cnt}곳` : it.label,
    name,
    v,
    out: out2,
    present: name != null || v != null || out2 != null,
    hidden: none.hidden,
  };
}

export const DistanceDots = memo(function DistanceDots({ apt }: { apt: Apt }) {
  const raw = apt as unknown as Record<string, unknown>;
  const coordUnknown = raw.coordShared === true;

  const axes = DISTANCE_AXES.map((ax) => {
    const rows = ax.items.map((it) => readRow(it, raw));
    // 학교 줄도 없으면 안 그린다 — 목록에 고등학교가 없다는 건 "못 모았다"가 아니라 "주변 목록에
    // 없다"라서 "미수집"이라 적으면 거짓이다(옛 학군 카드도 그 줄을 안 그렸다).
    const keep = rows.filter((r, i) => !r.hidden && (r.present || !(ax.onlyWhenPresent || ax.items[i].schoolType)));
    return { ...ax, rows: keep };
  }).filter((ax) => ax.rows.length > 0);
  const filled = axes.reduce((s, a) => s + a.rows.filter((r) => r.v != null || r.out != null).length, 0);
  // 읽어 주는 문장(aria)의 개수는 **시설 줄만** 센다(세션594 S9) — 개발 사업지 줄(onlyWhenPresent 축)은 시설이 아니고,
  //   "N km 안에 없음" 줄은 거리를 모은 게 아니라 없다는 사실이라 "모았다"에서 뺀다. 빈 그림 판정(filled)은 그대로.
  const facilityRows = axes.filter((a) => !a.onlyWhenPresent).flatMap((a) => a.rows);
  const facilityTotal = facilityRows.length;
  const facilityFilled = facilityRows.filter((r) => r.v != null).length;

  const height = axes.reduce(
    (s, a) => s + 20 + a.rows.reduce((h, r) => h + ROW_H + (r.name ? NAME_H * NAME_MAX_LINES : 0), 0) + 10,
    0
  );

  // 가장 가까운 곳도 시설 줄에서만 고른다(세션594 S9 보완 — 개수는 시설만 세는데 이름엔 개발 사업이 끼어들었다).
  //   고를 것이 없으면(시설 전부 미수집·"안에 없음") 아래 aria 에서 그 문장을 통째로 뺀다.
  const near = facilityRows
    .filter((r) => r.v != null)
    .sort((a, b) => (a.v as number) - (b.v as number))
    .slice(0, 3)
    .map((r) => `${r.label} ${fmtDist(r.v as number)}`)
    .join(", ");

  // 반경 숫자는 손으로 적지 않는다 — 수집기 반경과 대조되는 SENTINEL_RADIUS_KM 에서 만든다(세션591 보완 F5).
  const R = SENTINEL_RADIUS_KM;
  const CR = COUNT_SEARCH_RADIUS_M;
  // 세션675 G3 — 옛 끝 문장 「자료가 없는 시설은 '미수집'으로 둡니다」는 B16 뒤로 사실과 달라졌다(반경 안 0곳 = 「안에 없음」,
  //   안 찾아본 시설 = 줄 뺌). 카카오 반경도 수집기 사본(COUNT_SEARCH_RADIUS_M)에서 만든다.
  const hint =
    `점이 왼쪽에 있을수록 가까워요. 거리 자릿수가 크게 달라서(카페는 ${fmtDist(CR.cafeDist)} 안, KTX역은 ${R.ktxDist}km 안) 비슷한 ` +
    `것끼리 묶어 줄을 나눴어요. 고속도로 IC는 ${R.icDist}km, KTX역은 ${R.ktxDist}km, 지하철역은 ${R.subwayDist}km, ` +
    `편의점·카페·약국은 ${fmtDist(CR.convDist)}, 병원·대형마트·문화시설·은행·공원은 ${fmtDist(CR.hospitalDist)} ` +
    "반경을 찾아봤고, 그 안에 없으면 '안에 없음'으로 적어요. 찾아보지 않은 시설은 줄을 빼요. " +
    "혐오시설은 멀수록 좋은 것이라 이 그림에 넣지 않았어요.";

  // 그릴 값이 하나도 없으면 상자째 안 그린다(세션675 👤 마 「숨기고, 못 모은 단지는 채우기」 — 화면 몫).
  //   옛 "주변 시설 거리를 아직 모으지 못했어요" 236px 빈 상자는 우리 수집 사정을 손님에게 말하는 글이었다.
  //   좌표 공유 단지는 값이 있어도 "위치 확인 중"을 말해야 하므로 이 판정보다 아래에서 따로 다룬다.
  if (filled === 0 && !coordUnknown) return null;
  const anyOver = axes.some((ax) => ax.rows.some((r) => r.v != null && (r.v as number) > ax.cap));

  // 좌표 공유 단지 — 거리는 전부 이 단지 좌표로 잰 값이라 점을 하나도 안 그린다(세션568-3 · 세션591 L7).
  if (coordUnknown) {
    return (
      <ChartFrame
        title="주변 시설까지 거리"
        hint={hint}
        ariaLabel="주변 시설까지 거리는 위치 확인 중입니다."
        height={40}
      >
        <div style={{ fontSize: F.sm, color: C.muted }} data-state="coord-unknown">
          위치 확인 중
        </div>
      </ChartFrame>
    );
  }

  return (
    <ChartFrame
      title="주변 시설까지 거리"
      hint={hint}
      ariaLabel={`주변 시설 ${facilityTotal}곳 중 ${facilityFilled}곳의 거리를 모았습니다.${near ? ` 가장 가까운 곳은 ${near} 입니다.` : ""}`}
      height={height}
    >
      <div data-testid="dots-legend" style={{ fontSize: F.xs, color: C.sub, marginBottom: 6, lineHeight: "18px" }}>
        {DOTS_LEGEND}
        {anyOver ? ` · ${DOTS_LEGEND_OVER}` : ""}
      </div>
      {axes.map((ax) => (
        <div key={ax.title} style={{ marginBottom: 10, maxWidth: DOTS_MAX_W }}>
          <div style={{ display: "flex", justifyContent: "space-between", height: 20, alignItems: "center" }}>
            <span style={{ fontSize: F.sm, color: C.muted }}>{ax.title}</span>
            <span style={{ fontSize: F.xs, color: C.muted }}>0 ~ {ax.capLabel}</span>
          </div>
          {ax.rows.map((r) => {
            const has = r.v != null;
            const over = has && (r.v as number) > ax.cap;
            const pct = has ? Math.min(100, ((r.v as number) / ax.cap) * 100) : 0;
            return (
              <div key={r.key} data-row={r.key}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, height: ROW_H }}>
                  <span style={{ width: LABEL_W, flexShrink: 0, fontSize: F.sm, color: C.muted }}>{r.label}</span>
                  {r.out != null && !has ? (
                    // 센티널 — 점이 아니라 사실 한 줄("20km 안에 없음")
                    <span
                      data-state="out-of-range"
                      style={{ flex: 1, minWidth: 60, fontSize: F.sm, color: C.muted, whiteSpace: "nowrap" }}
                    >
                      {r.out}
                    </span>
                  ) : (
                    <div
                      style={{
                        flex: 1,
                        minWidth: 60,
                        height: 8,
                        background: C.track,
                        borderRadius: 99,
                        position: "relative",
                      }}
                    >
                      {has && (
                        <div
                          style={{
                            position: "absolute",
                            left: `${pct}%`,
                            top: -2,
                            width: 12,
                            height: 12,
                            marginLeft: -6,
                            borderRadius: "50%",
                            // 축 밖으로 나간 값은 테두리만 — "이 축에 안 들어온다"를 형태로 알린다
                            background: over ? C.white : C.blue,
                            border: `2px solid ${over ? C.amber : C.blue}`,
                          }}
                        />
                      )}
                    </div>
                  )}
                  <span
                    style={{
                      width: VALUE_W,
                      flexShrink: 0,
                      textAlign: "right",
                      whiteSpace: "nowrap",
                      fontSize: F.sm,
                      fontWeight: has ? 700 : 400,
                      color: has ? (over ? C.amber : C.text) : C.muted,
                    }}
                  >
                    {has ? fmtDist(r.v as number) : r.out != null ? "" : "미수집"}
                  </span>
                </div>
                {r.name && (
                  <div
                    title={r.name}
                    data-name-row
                    style={{
                      lineHeight: `${NAME_H}px`,
                      maxHeight: NAME_H * NAME_MAX_LINES,
                      marginLeft: LABEL_W + 6,
                      fontSize: F.xs,
                      color: C.sub,
                      overflow: "hidden",
                      display: "-webkit-box",
                      WebkitBoxOrient: "vertical",
                      WebkitLineClamp: NAME_MAX_LINES,
                      overflowWrap: "anywhere",
                    }}
                  >
                    {r.name}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </ChartFrame>
  );
});
