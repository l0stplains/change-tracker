import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  pollChangeAnalysis,
  runMonitorCheckAndPoll,
  type CheckPhase,
} from "../lib/checkRunner";
import { resolvePublicPageUrl, verdictLabel } from "../lib/format";
import type {
  ContextProfile,
  DemoStateResponse,
  JobsDemoState,
  Monitor,
  ProductDemoState,
  Verdict,
} from "../lib/types";
import { SkeletonRows } from "../components/SkeletonRows";
import { useToast } from "../components/Toast";

interface DemoCheckResult {
  tone: "neutral" | "success" | "error";
  message: string;
  changeId?: string;
  verdict?: Verdict | null;
}

const JOBS_DEFAULT_PREFERENCE =
  "Alert me when a remote backend Python software engineer role suitable for fresh graduates (0-1 year experience) opens. Mark roles requiring 3+ years of experience as less relevant, and mark closed listings as info.";

const PRODUCT_DEFAULT_PREFERENCE =
  "Alert me when the price drops below Rp600.000 (such as a flash promo) or when an out-of-stock item becomes available again.";

function normalizeDemoPath(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname.replace(/\/+$/, "");
  } catch {
    return rawUrl;
  }
}

export function DemoLabPage() {
  const { refreshUnreadCount } = useAuth();
  const { notify } = useToast();

  const [jobsDemo, setJobsDemo] = useState<DemoStateResponse<JobsDemoState> | null>(null);
  const [productDemo, setProductDemo] = useState<DemoStateResponse<ProductDemoState> | null>(
    null
  );
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [profiles, setProfiles] = useState<ContextProfile[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [demoDisabled, setDemoDisabled] = useState(false);

  const [mutatingJobs, setMutatingJobs] = useState(false);
  const [mutatingProduct, setMutatingProduct] = useState(false);
  const [trackingTarget, setTrackingTarget] = useState<"jobs" | "product" | null>(null);

  const [jobsPreviewOpen, setJobsPreviewOpen] = useState(false);
  const [productPreviewOpen, setProductPreviewOpen] = useState(false);

  const [checkingTarget, setCheckingTarget] = useState<
    Record<"jobs" | "product", CheckPhase | null>
  >({
    jobs: null,
    product: null,
  });
  const [scanningTarget, setScanningTarget] = useState<
    Record<"jobs" | "product", string | null>
  >({
    jobs: null,
    product: null,
  });
  const [results, setResults] = useState<Record<"jobs" | "product", DemoCheckResult | null>>({
    jobs: null,
    product: null,
  });

  const loadAll = useCallback(async () => {
    setLoadError(null);
    try {
      const [jobsRes, productRes, monRes, profRes] = await Promise.all([
        api.demo.getState("jobs"),
        api.demo.getState("product"),
        api.monitors.list({ limit: 100 }),
        api.profiles.list(),
      ]);
      setJobsDemo(jobsRes);
      setProductDemo(productRes);
      setMonitors(monRes.items);
      setProfiles(profRes.items);
      setDemoDisabled(!jobsRes.demo_enabled || !productRes.demo_enabled);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setDemoDisabled(true);
      } else {
        setLoadError(
          err instanceof ApiError ? err.message : "Could not load Demo Lab right now."
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const jobsMonitor = useMemo(
    () => monitors.find((m) => normalizeDemoPath(m.url) === "/demo/jobs") ?? null,
    [monitors]
  );

  const productMonitor = useMemo(
    () => monitors.find((m) => normalizeDemoPath(m.url) === "/demo/product") ?? null,
    [monitors]
  );

  const refreshMonitor = async (monitorId: string) => {
    try {
      const fresh = await api.monitors.get(monitorId);
      setMonitors((prev) => prev.map((m) => (m.id === fresh.id ? fresh : m)));
    } catch {
      // Ignore silent refresh failure
    }
  };

  const updateJobs = async (
    payload: { preset: "baseline" } | { toggles: Partial<JobsDemoState> }
  ) => {
    if (demoDisabled) return;
    setMutatingJobs(true);
    try {
      const updated = await api.demo.updateState("jobs", payload);
      setJobsDemo(updated);
      setDemoDisabled(!updated.demo_enabled);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setDemoDisabled(true);
      } else {
        notify(err instanceof ApiError ? err.message : "Could not update sample page.", "error");
      }
    } finally {
      setMutatingJobs(false);
    }
  };

  const updateProduct = async (
    payload: { preset: "baseline" } | { toggles: Partial<ProductDemoState> }
  ) => {
    if (demoDisabled) return;
    setMutatingProduct(true);
    try {
      const updated = await api.demo.updateState("product", payload);
      setProductDemo(updated);
      setDemoDisabled(!updated.demo_enabled);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setDemoDisabled(true);
      } else {
        notify(err instanceof ApiError ? err.message : "Could not update sample page.", "error");
      }
    } finally {
      setMutatingProduct(false);
    }
  };

  const handleTrackMock = async (target: "jobs" | "product") => {
    if (demoDisabled) return;
    const demoState = target === "jobs" ? jobsDemo : productDemo;
    if (!demoState) return;

    setTrackingTarget(target);
    try {
      const created = await api.monitors.create({
        url: demoState.url,
        display_name: target === "jobs" ? "Demo Career Board" : "Demo Product Page",
        preference_prompt:
          target === "jobs" ? JOBS_DEFAULT_PREFERENCE : PRODUCT_DEFAULT_PREFERENCE,
        interval_minutes: 60,
        context_profile_id: target === "jobs" && profiles[0] ? profiles[0].id : null,
        fetch_mode: "http",
      });
      setMonitors((prev) => [created, ...prev]);
      notify(`Now watching ${created.display_name}. Taking first snapshot...`, "success");
      await handleCheckTarget(target, created);
    } catch (err) {
      notify(
        err instanceof ApiError
          ? err.message
          : "Could not start watching this sample page.",
        "error"
      );
    } finally {
      setTrackingTarget(null);
    }
  };

  const handleCheckTarget = async (target: "jobs" | "product", monitorOverride?: Monitor) => {
    if (demoDisabled) return;
    const mon = monitorOverride ?? (target === "jobs" ? jobsMonitor : productMonitor);
    if (!mon) return;

    setCheckingTarget((prev) => ({ ...prev, [target]: "Queued..." }));
    setResults((prev) => ({ ...prev, [target]: null }));

    try {
      const outcome = await runMonitorCheckAndPoll(mon.id, (phase) => {
        setCheckingTarget((prev) => ({ ...prev, [target]: phase }));
      });

      await refreshMonitor(mon.id);

      if (outcome.retryConflict) {
        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: "neutral",
            message:
              outcome.conflictMessage ||
              "A summary scan is already running for this page. Please wait a moment.",
          },
        }));
        return;
      }

      if (outcome.timedOut) {
        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: "neutral",
            message: "Still checking in the background. Open Updates in a few seconds.",
          },
        }));
        return;
      }

      const run = outcome.run;
      if (!run) return;

      if (run.status === "changed" && run.change_event_id) {
        await refreshUnreadCount();
        const verdict = outcome.changeVerdict ?? null;
        const llmFailed = outcome.changeLlmStatus === "failed";

        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: llmFailed ? "error" : "success",
            message: llmFailed
              ? "Change spotted, but summary failed. Open update to retry."
              : verdict
                ? `Change spotted. Rated ${verdictLabel(verdict)}.`
                : "Change spotted and summarized.",
            changeId: run.change_event_id ?? undefined,
            verdict,
          },
        }));
      } else if (run.status === "baseline") {
        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: "neutral",
            message:
              "First snapshot saved. Flip a switch below and click Check for updates, or click Scan current page.",
          },
        }));
      } else if (run.status === "unchanged") {
        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: "neutral",
            message: "Nothing changed since the last check.",
          },
        }));
      } else if (run.status === "failed") {
        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: "error",
            message: run.error_message || "Could not check this sample page.",
          },
        }));
      }
    } catch (err) {
      setResults((prev) => ({
        ...prev,
        [target]: {
          tone: "error",
          message: err instanceof ApiError ? err.message : "Could not run check right now.",
        },
      }));
    } finally {
      setCheckingTarget((prev) => ({ ...prev, [target]: null }));
    }
  };

  const handleScanCurrentTarget = async (target: "jobs" | "product") => {
    if (demoDisabled) return;
    const mon = target === "jobs" ? jobsMonitor : productMonitor;
    if (!mon) return;

    setScanningTarget((prev) => ({ ...prev, [target]: "Scanning..." }));
    setResults((prev) => ({
      ...prev,
      [target]: {
        tone: "neutral",
        message: "Scanning current page...",
      },
    }));

    try {
      const started = await api.monitors.scanCurrent(mon.id);
      const outcome = await pollChangeAnalysis(
        mon.id,
        started.run_id,
        started.change_event_id,
        (status) => {
          setScanningTarget((prev) => ({ ...prev, [target]: status }));
        }
      );

      await refreshUnreadCount();

      if (outcome.timedOut) {
        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: "neutral",
            message: "Still summarizing in the background. Open the update in a moment.",
            changeId: started.change_event_id,
          },
        }));
        return;
      }

      if (outcome.change?.llm_status === "failed") {
        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: "error",
            message: "Current page scanned, but summary failed. Open update to retry.",
            changeId: started.change_event_id,
          },
        }));
      } else {
        const verdict = outcome.change?.verdict ?? null;
        setResults((prev) => ({
          ...prev,
          [target]: {
            tone: "success",
            message: verdict
              ? `Current page scanned. Rated ${verdictLabel(verdict)}.`
              : "Current page scanned and summarized.",
            changeId: started.change_event_id,
            verdict,
          },
        }));
      }
    } catch (err) {
      setResults((prev) => ({
        ...prev,
        [target]: {
          tone: "error",
          message:
            err instanceof ApiError
              ? err.message
              : "Could not scan this sample page right now.",
        },
      }));
    } finally {
      setScanningTarget((prev) => ({ ...prev, [target]: null }));
    }
  };

  const renderResultStrip = (result: DemoCheckResult | null) => {
    if (!result) return null;
    return (
      <div
        role="status"
        aria-live="polite"
        className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-3 text-[13.5px] font-medium"
        style={
          result.tone === "success"
            ? {
                backgroundColor: "var(--change-add-bg)",
                color: "var(--change-add-ink)",
              }
            : result.tone === "error"
              ? {
                  backgroundColor: "var(--change-rem-bg)",
                  color: "var(--error-text)",
                }
              : {
                  backgroundColor: "var(--bg-subtle)",
                  color: "var(--ink-secondary)",
                }
        }
      >
        <span>{result.message}</span>
        {result.changeId && (
          <Link
            to={`/updates/${result.changeId}`}
            className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-[#0055FF] hover:underline sm:min-h-0"
          >
            <span>Open update</span>
            <ArrowRight className="h-3.5 w-3.5" strokeWidth={2.2} />
          </Link>
        )}
      </div>
    );
  };

  const jobsBusy =
    demoDisabled || mutatingJobs || Boolean(checkingTarget.jobs) || Boolean(scanningTarget.jobs);
  const productBusy =
    demoDisabled ||
    mutatingProduct ||
    Boolean(checkingTarget.product) ||
    Boolean(scanningTarget.product);

  return (
    <div className="mx-auto max-w-[660px] px-5 py-8 sm:py-10">
      <header>
        <h1 className="type-display">Demo Lab</h1>
        <p className="mt-1.5 max-w-[54ch] text-[14.5px] leading-[1.55] text-[#525866]">
          Flip a switch on a sample page below, then run a check to see live updates and ratings
          appear in your feed.
        </p>
      </header>

      {demoDisabled && (
        <div
          role="alert"
          className="mt-6 rounded-xl border border-[#E6E8EC] bg-[#F6F7F9] px-4 py-3.5 text-[13.5px] leading-[1.55] text-[#525866]"
        >
          Demo Lab is currently disabled (<code className="type-mono text-[12px] text-[#111318]">DEMO_ENABLED=false</code>). Enable it in your server settings to modify or check sample pages.
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          className="mt-6 flex items-center justify-between gap-3 rounded-xl bg-[#FEF5F5] px-4 py-3 text-[13.5px] font-medium text-[#B42318]"
        >
          <span>{loadError}</span>
          <button
            type="button"
            className="btn-secondary min-h-[40px] px-3 py-1 text-[12.5px] sm:min-h-[32px]"
            onClick={() => void loadAll()}
          >
            Try again
          </button>
        </div>
      )}

      {loading ? (
        <div className="mt-7">
          <SkeletonRows count={2} cards label="Loading Demo Lab" />
        </div>
      ) : (
        <div className="mt-7 space-y-5">
          {/* Scenario 1: Career Board */}
          {jobsDemo && (
            <section
              aria-labelledby="demo-jobs-heading"
              className="rounded-2xl border border-[#E6E8EC] bg-white p-5 sm:p-6"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <h2
                    id="demo-jobs-heading"
                    className="text-[18px] font-bold tracking-[-0.02em] text-[#111318]"
                  >
                    Career Board
                  </h2>
                  <a
                    href={resolvePublicPageUrl(jobsDemo.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-flex min-h-[36px] items-center gap-1 text-[13px] font-medium text-[#717A8C] transition-colors hover:text-[#0055FF] sm:min-h-0"
                  >
                    <span>Open sample page</span>
                    <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={2} />
                  </a>
                </div>

                <div className="flex flex-wrap shrink-0 items-center gap-2">
                  <button
                    type="button"
                    className="btn-ghost min-h-[40px] px-3 text-[13px] sm:min-h-[36px]"
                    disabled={jobsBusy}
                    onClick={() => void updateJobs({ preset: "baseline" })}
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                    <span>Reset</span>
                  </button>

                  {jobsMonitor ? (
                    <>
                      {jobsMonitor.latest_snapshot_id && (
                        <button
                          type="button"
                          className="btn-secondary min-h-[40px] px-3.5 py-1.5 text-[13px] sm:min-h-[36px]"
                          disabled={jobsBusy}
                          onClick={() => void handleScanCurrentTarget("jobs")}
                        >
                          {scanningTarget.jobs ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                              <span>{scanningTarget.jobs}</span>
                            </>
                          ) : (
                            <>
                              <Sparkles
                                className="h-3.5 w-3.5"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                              <span>Scan current page</span>
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-primary min-h-[40px] min-w-[132px] px-4 py-1.5 text-[13px] sm:min-h-[36px]"
                        disabled={jobsBusy}
                        onClick={() => void handleCheckTarget("jobs")}
                      >
                        {checkingTarget.jobs ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                            <span>{checkingTarget.jobs}</span>
                          </>
                        ) : (
                          <>
                            <RefreshCw
                              className="h-3.5 w-3.5"
                              strokeWidth={2.1}
                              aria-hidden="true"
                            />
                            <span>Check for updates</span>
                          </>
                        )}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary min-h-[40px] px-4 py-1.5 text-[13px] sm:min-h-[36px]"
                      disabled={demoDisabled || trackingTarget === "jobs"}
                      onClick={() => void handleTrackMock("jobs")}
                    >
                      {trackingTarget === "jobs" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                      ) : (
                        <Plus className="h-3.5 w-3.5" strokeWidth={2.3} aria-hidden="true" />
                      )}
                      <span>Track this page</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-5 divide-y divide-[#E6E8EC] border-t border-[#E6E8EC]">
                {(
                  [
                    {
                      key: "show_swe_role" as const,
                      label: 'Add "Software Engineer I" (Remote · Python · 0-1 yr)',
                      hint: "Expected: Priority",
                    },
                    {
                      key: "show_senior_role" as const,
                      label: 'Add "Backend Engineer" (Remote · 3+ yrs required)',
                      hint: "Expected: Less relevant",
                    },
                    {
                      key: "close_junior_role" as const,
                      label: 'Close "Junior Backend Developer" listing',
                      hint: "Expected: Info",
                    },
                  ] as const
                ).map((item) => {
                  const checked = jobsDemo.state[item.key];
                  return (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-4 py-3.5"
                    >
                      <div className="min-w-0">
                        <div className="text-[14px] font-semibold text-[#111318]">
                          {item.label}
                        </div>
                        <div className="mt-0.5 text-[12.5px] text-[#717A8C]">{item.hint}</div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={checked}
                        aria-label={item.label}
                        disabled={demoDisabled || mutatingJobs}
                        onClick={() =>
                          void updateJobs({ toggles: { [item.key]: !checked } })
                        }
                        className={`inline-flex min-h-[44px] shrink-0 items-center sm:min-h-[36px] ${
                          demoDisabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
                        }`}
                      >
                        <span
                          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                            checked ? "bg-[#0055FF]" : "bg-[#CFD4DC]"
                          }`}
                        >
                          <span
                            className={`inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform ${
                              checked ? "translate-x-[22px]" : "translate-x-[3px]"
                            }`}
                          />
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="mt-2 pt-2">
                <button
                  type="button"
                  onClick={() => setJobsPreviewOpen((prev) => !prev)}
                  aria-expanded={jobsPreviewOpen}
                  className="inline-flex min-h-[36px] items-center gap-1.5 text-[12.5px] font-semibold text-[#717A8C] transition-colors hover:text-[#111318] sm:min-h-0"
                >
                  {jobsPreviewOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" strokeWidth={2} />
                  )}
                  <span>Preview page text</span>
                </button>
                {jobsPreviewOpen && (
                  <pre className="mt-2.5 overflow-x-auto whitespace-pre-wrap rounded-xl bg-[#F6F7F9] p-4 font-sans text-[13px] leading-[1.6] text-[#333A45]">
                    {jobsDemo.plain_text_preview}
                  </pre>
                )}
              </div>

              {renderResultStrip(results.jobs)}
            </section>
          )}

          {/* Scenario 2: Product Page */}
          {productDemo && (
            <section
              aria-labelledby="demo-product-heading"
              className="rounded-2xl border border-[#E6E8EC] bg-white p-5 sm:p-6"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <h2
                    id="demo-product-heading"
                    className="text-[18px] font-bold tracking-[-0.02em] text-[#111318]"
                  >
                    Product Page
                  </h2>
                  <a
                    href={resolvePublicPageUrl(productDemo.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-flex min-h-[36px] items-center gap-1 text-[13px] font-medium text-[#717A8C] transition-colors hover:text-[#0055FF] sm:min-h-0"
                  >
                    <span>Open sample page</span>
                    <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={2} />
                  </a>
                </div>

                <div className="flex flex-wrap shrink-0 items-center gap-2">
                  <button
                    type="button"
                    className="btn-ghost min-h-[40px] px-3 text-[13px] sm:min-h-[36px]"
                    disabled={productBusy}
                    onClick={() => void updateProduct({ preset: "baseline" })}
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                    <span>Reset</span>
                  </button>

                  {productMonitor ? (
                    <>
                      {productMonitor.latest_snapshot_id && (
                        <button
                          type="button"
                          className="btn-secondary min-h-[40px] px-3.5 py-1.5 text-[13px] sm:min-h-[36px]"
                          disabled={productBusy}
                          onClick={() => void handleScanCurrentTarget("product")}
                        >
                          {scanningTarget.product ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                              <span>{scanningTarget.product}</span>
                            </>
                          ) : (
                            <>
                              <Sparkles
                                className="h-3.5 w-3.5"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                              <span>Scan current page</span>
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-secondary min-h-[40px] min-w-[132px] px-4 py-1.5 text-[13px] sm:min-h-[36px]"
                        disabled={productBusy}
                        onClick={() => void handleCheckTarget("product")}
                      >
                        {checkingTarget.product ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                            <span>{checkingTarget.product}</span>
                          </>
                        ) : (
                          <>
                            <RefreshCw
                              className="h-3.5 w-3.5"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span>Check for updates</span>
                          </>
                        )}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary min-h-[40px] px-4 py-1.5 text-[13px] sm:min-h-[36px]"
                      disabled={demoDisabled || trackingTarget === "product"}
                      onClick={() => void handleTrackMock("product")}
                    >
                      {trackingTarget === "product" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                      ) : (
                        <Plus className="h-3.5 w-3.5" strokeWidth={2.2} aria-hidden="true" />
                      )}
                      <span>Track this page</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-5 space-y-4 border-t border-[#E6E8EC] pt-4">
                <div>
                  <span className="mb-2 block text-[12.5px] font-semibold text-[#717A8C]">
                    Price
                  </span>
                  <div
                    className="flex flex-wrap gap-2"
                    role="radiogroup"
                    aria-label="Product price tier"
                  >
                    {(
                      [
                        { value: "normal" as const, label: "Rp750.000 (Normal)" },
                        { value: "promo" as const, label: "Rp500.000 (Flash Promo)" },
                      ] as const
                    ).map((opt) => {
                      const active = productDemo.state.price_tier === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={demoDisabled || mutatingProduct}
                          onClick={() =>
                            void updateProduct({ toggles: { price_tier: opt.value } })
                          }
                          className={`min-h-[40px] rounded-full border px-3.5 py-1.5 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[34px] ${
                            active
                              ? "border-[#111318] bg-[#111318] text-white"
                              : "border-[#E6E8EC] bg-white text-[#525866] hover:border-[#CFD4DC] hover:text-[#111318]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <span className="mb-2 block text-[12.5px] font-semibold text-[#717A8C]">
                    Availability
                  </span>
                  <div
                    className="flex flex-wrap gap-2"
                    role="radiogroup"
                    aria-label="Product availability"
                  >
                    {(
                      [
                        { value: true, label: "Available" },
                        { value: false, label: "Out of stock" },
                      ] as const
                    ).map((opt) => {
                      const active = productDemo.state.in_stock === opt.value;
                      return (
                        <button
                          key={String(opt.value)}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={demoDisabled || mutatingProduct}
                          onClick={() =>
                            void updateProduct({ toggles: { in_stock: opt.value } })
                          }
                          className={`min-h-[40px] rounded-full border px-3.5 py-1.5 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 sm:min-h-[34px] ${
                            active
                              ? "border-[#111318] bg-[#111318] text-white"
                              : "border-[#E6E8EC] bg-white text-[#525866] hover:border-[#CFD4DC] hover:text-[#111318]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-1">
                <button
                  type="button"
                  onClick={() => setProductPreviewOpen((prev) => !prev)}
                  aria-expanded={productPreviewOpen}
                  className="inline-flex min-h-[36px] items-center gap-1.5 text-[12.5px] font-semibold text-[#717A8C] transition-colors hover:text-[#111318] sm:min-h-0"
                >
                  {productPreviewOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" strokeWidth={2} />
                  )}
                  <span>Preview page text</span>
                </button>
                {productPreviewOpen && (
                  <pre className="mt-2.5 overflow-x-auto whitespace-pre-wrap rounded-xl bg-[#F6F7F9] p-4 font-sans text-[13px] leading-[1.6] text-[#333A45]">
                    {productDemo.plain_text_preview}
                  </pre>
                )}
              </div>

              {renderResultStrip(results.product)}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
