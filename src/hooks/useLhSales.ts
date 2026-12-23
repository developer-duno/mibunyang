import { useCallback, useEffect, useState } from "react";
import type { LhSalesResponse } from "@/types/lhSales";

export interface UseLhSalesReturn {
  data: LhSalesResponse | null;
  loading: boolean;
  error: boolean;
  refetch: () => void;
}

/** LH 선착순 공고(`/api/lh/sales`) — 첫 화면 띠와 「LH 선착순」 탭이 같이 쓴다. 실패는 error 로, 0건은 data 로 구분된다 */
export function useLhSales(enabled = true): UseLhSalesReturn {
  const [data, setData] = useState<LhSalesResponse | null>(null);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/lh/sales");
        const json = res.ok ? await res.json() : null;
        if (!json?.ok || !Array.isArray(json.notices)) throw new Error("LH 공고 답이 정상이 아님");
        if (!cancelled) setData(json as LhSalesResponse);
      } catch {
        if (!cancelled) setError(true);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [enabled, tick]);

  const refetch = useCallback(() => {
    setError(false);
    setTick((t) => t + 1);
  }, []);

  return { data, loading: enabled && !data && !error, error, refetch };
}
