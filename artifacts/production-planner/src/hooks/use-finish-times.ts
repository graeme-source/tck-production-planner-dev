import { useQuery } from "@tanstack/react-query";
import type { FinishTimesFacts } from "@/lib/finish-times-view";
import { fetchPrepInputs } from "@/hooks/use-prep-progress";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

/** The facts behind the founder's Finish times panel: what's left on the
 *  line, the breaks not yet taken, the standard rates and the prep
 *  standards (GET /api/finish-times/today). Founder only on the server too. */
export function useFinishTimesFacts(planId: number | null, enabled: boolean) {
  return useQuery<FinishTimesFacts>({
    queryKey: ["finish-times", planId ?? 0],
    enabled,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const res = await fetch(`${BASE}/api/finish-times/today${planId ? `?planId=${planId}` : ""}`, { credentials: "include", signal });
      if (!res.ok) throw new Error(`finish times → ${res.status}`);
      return res.json();
    },
  });
}

/** The prep sections' own task lists for the plan being prepped for, with
 *  amounts — what the prep estimate weighs. */
export function usePrepInputs(planId: number | null, enabled: boolean) {
  return useQuery({
    queryKey: ["prep-inputs", planId ?? 0],
    enabled: enabled && planId != null && planId > 0,
    refetchInterval: 60_000,
    staleTime: 30_000,
    queryFn: ({ signal }) => fetchPrepInputs(planId!, signal),
  });
}
