import { api, ApiError } from "./api";
import type { CheckRun } from "./types";

export type CheckPhase =
  | "Fetching page…"
  | "Comparing changes…"
  | "Evaluating relevance…";

export interface CheckNowOutcome {
  run: CheckRun | null;
  timedOut: boolean;
  conflict: boolean;
}

const TERMINAL_STATUSES = new Set(["unchanged", "baseline", "changed", "failed"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runMonitorCheckAndPoll(
  monitorId: string,
  onPhase?: (phase: CheckPhase) => void,
  timeoutMs = 60000
): Promise<CheckNowOutcome> {
  let runId: string;
  let conflict = false;

  onPhase?.("Fetching page…");
  try {
    const queued = await api.monitors.checkNow(monitorId);
    runId = queued.run_id;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      conflict = true;
      const runs = await api.monitors.listRuns(monitorId, { limit: 5 });
      const active = runs.items.find((r) => r.status === "queued" || r.status === "running");
      if (!active) {
        return { run: runs.items[0] ?? null, timedOut: false, conflict: true };
      }
      runId = active.id;
    } else {
      throw err;
    }
  }

  const startedAt = Date.now();
  let tick = 0;

  while (Date.now() - startedAt < timeoutMs) {
    await sleep(1200);
    tick += 1;

    const runs = await api.monitors.listRuns(monitorId, { limit: 10 });
    const current = runs.items.find((r) => r.id === runId);

    if (current) {
      if (TERMINAL_STATUSES.has(current.status)) {
        return { run: current, timedOut: false, conflict };
      }
      if (current.status === "running") {
        if (tick >= 4) {
          onPhase?.("Evaluating relevance…");
        } else if (tick >= 2) {
          onPhase?.("Comparing changes…");
        } else {
          onPhase?.("Fetching page…");
        }
      }
    }
  }

  return { run: null, timedOut: true, conflict };
}
