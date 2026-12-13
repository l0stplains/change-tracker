import { api, ApiError } from "./api";
import type { ChangeDetail, CheckRun, LLMStatus, Verdict } from "./types";

export type CheckPhase = "Queued..." | "Checking page...";

export interface CheckNowOutcome {
  run: CheckRun | null;
  timedOut: boolean;
  conflict: boolean;
  retryConflict?: boolean;
  conflictMessage?: string;
  changeLlmStatus?: LLMStatus | null;
  changeVerdict?: Verdict | null;
}

export interface AnalysisPollOutcome {
  change: ChangeDetail | null;
  run: CheckRun | null;
  timedOut: boolean;
}

const TERMINAL_STATUSES = new Set(["unchanged", "baseline", "changed", "failed"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveChangeState(
  changeEventId: string
): Promise<{ llmStatus: LLMStatus | null; verdict: Verdict | null }> {
  try {
    const detail = await api.changes.get(changeEventId);
    return {
      llmStatus: detail.llm_status,
      verdict: detail.verdict,
    };
  } catch {
    return { llmStatus: null, verdict: null };
  }
}

export async function runMonitorCheckAndPoll(
  monitorId: string,
  onPhase?: (phase: CheckPhase) => void,
  timeoutMs = 60_000
): Promise<CheckNowOutcome> {
  let runId: string;
  let conflict = false;

  onPhase?.("Queued...");
  try {
    const queued = await api.monitors.checkNow(monitorId);
    runId = queued.run_id;
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      conflict = true;
      const details = err.details;
      const triggeredBy =
        typeof details?.triggered_by === "string" ? details.triggered_by : undefined;
      const activeRunId =
        typeof details?.active_run_id === "string" ? details.active_run_id : undefined;

      if (triggeredBy === "retry") {
        return {
          run: null,
          timedOut: false,
          conflict: true,
          retryConflict: true,
          conflictMessage:
            "A summary scan is already running for this page. Please wait a moment.",
        };
      }

      if (activeRunId) {
        runId = activeRunId;
      } else {
        const runs = await api.monitors.listRuns(monitorId, { limit: 10 });
        const active = runs.items.find((r) => r.status === "queued" || r.status === "running");
        if (!active) {
          const latest = runs.items[0] ?? null;
          if (latest?.status === "changed" && latest.change_event_id) {
            const { llmStatus, verdict } = await resolveChangeState(latest.change_event_id);
            return {
              run: latest,
              timedOut: false,
              conflict: true,
              changeLlmStatus: llmStatus,
              changeVerdict: verdict,
            };
          }
          return { run: latest, timedOut: false, conflict: true };
        }
        if (active.triggered_by === "retry") {
          return {
            run: null,
            timedOut: false,
            conflict: true,
            retryConflict: true,
            conflictMessage:
              "A summary scan is already running for this page. Please wait a moment.",
          };
        }
        runId = active.id;
      }
    } else {
      throw err;
    }
  }

  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    await sleep(1200);

    const runs = await api.monitors.listRuns(monitorId, { limit: 15 });
    const current = runs.items.find((r) => r.id === runId);

    if (current) {
      if (TERMINAL_STATUSES.has(current.status)) {
        if (current.status === "changed" && current.change_event_id) {
          const { llmStatus, verdict } = await resolveChangeState(current.change_event_id);
          return {
            run: current,
            timedOut: false,
            conflict,
            changeLlmStatus: llmStatus,
            changeVerdict: verdict,
          };
        }
        return { run: current, timedOut: false, conflict };
      }

      if (current.status === "queued") {
        onPhase?.("Queued...");
      } else if (current.status === "running") {
        onPhase?.("Checking page...");
      }
    }
  }

  return { run: null, timedOut: true, conflict };
}

export async function pollChangeAnalysis(
  monitorId: string,
  runId: string,
  changeEventId: string,
  onStatus?: (status: string) => void,
  timeoutMs = 60_000
): Promise<AnalysisPollOutcome> {
  const startedAt = Date.now();
  onStatus?.("Queued...");

  while (Date.now() - startedAt < timeoutMs) {
    await sleep(1200);

    let currentRun: CheckRun | null = null;
    try {
      const runs = await api.monitors.listRuns(monitorId, { limit: 15 });
      currentRun = runs.items.find((r) => r.id === runId) ?? null;
    } catch {
      // Fall back to checking the change record directly
    }

    if (currentRun) {
      if (currentRun.status === "queued") {
        onStatus?.("Queued...");
      } else if (currentRun.status === "running") {
        onStatus?.("Summarizing...");
      }
    }

    try {
      const change = await api.changes.get(changeEventId);
      if (change.llm_status !== "pending") {
        return { change, run: currentRun, timedOut: false };
      }
      if (currentRun && TERMINAL_STATUSES.has(currentRun.status)) {
        return { change, run: currentRun, timedOut: false };
      }
    } catch {
      if (currentRun && TERMINAL_STATUSES.has(currentRun.status)) {
        return { change: null, run: currentRun, timedOut: false };
      }
    }
  }

  let finalChange: ChangeDetail | null = null;
  try {
    finalChange = await api.changes.get(changeEventId);
  } catch {
    // Ignore final read error on timeout
  }
  return { change: finalChange, run: null, timedOut: true };
}
