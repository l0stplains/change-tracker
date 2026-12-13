import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  Bell,
  FileText,
  Globe,
  Loader2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  pollChangeAnalysis,
  runMonitorCheckAndPoll,
  type CheckPhase,
} from "../lib/checkRunner";
import {
  formatCompactChars,
  formatFriendlyFetchError,
  formatRelativeTime,
  formatSchedulePhrase,
  resolvePublicPageUrl,
  verdictLabel,
} from "../lib/format";
import type { Monitor } from "../lib/types";
import { useWatchModal } from "../components/AppShell";
import { ConfirmModal } from "../components/ConfirmModal";
import { SkeletonRows } from "../components/SkeletonRows";
import { SnapshotPreviewModal } from "../components/SnapshotPreviewModal";
import { useToast } from "../components/Toast";

interface CheckFeedback {
  tone: "neutral" | "success" | "error";
  message: string;
  changeId?: string;
  linkLabel?: string;
  suggestBrowserMode?: boolean;
}

export function MonitorsPage() {
  const { refreshUnreadCount } = useAuth();
  const { notify } = useToast();
  const { openWatchModal, setHideTopBarCta, subscribeMonitorSaved } = useWatchModal();

  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [deletingMonitor, setDeletingMonitor] = useState<Monitor | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [previewTarget, setPreviewTarget] = useState<{
    monitor: Monitor;
    snapshotId: string;
  } | null>(null);

  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [checkingPhases, setCheckingPhases] = useState<Record<string, CheckPhase>>({});
  const [scanningStatuses, setScanningStatuses] = useState<Record<string, string>>({});
  const [browserRetryingIds, setBrowserRetryingIds] = useState<Record<string, boolean>>({});
  const [checkFeedback, setCheckFeedback] = useState<Record<string, CheckFeedback>>({});
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  useEffect(() => {
    if (!openMenuId) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target;
      if (target instanceof Element && target.closest(`[data-monitor-menu="${openMenuId}"]`)) {
        return;
      }
      setOpenMenuId(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenuId(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenuId]);

  const loadData = useCallback(async () => {
    setLoadError(null);
    try {
      const monRes = await api.monitors.list({ limit: 100 });
      setMonitors(monRes.items);
    } catch (err) {
      setLoadError(
        err instanceof ApiError ? err.message : "Could not load your watched pages."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Keep list in sync when adding or editing via the shared Watch modal
  useEffect(() => {
    return subscribeMonitorSaved((saved, isNew) => {
      setMonitors((prev) =>
        isNew
          ? [saved, ...prev.filter((item) => item.id !== saved.id)]
          : prev.map((item) => (item.id === saved.id ? saved : item))
      );

      if (isNew) {
        // Refresh shortly after creation so the automatic initial snapshot status appears
        window.setTimeout(() => {
          api.monitors
            .get(saved.id)
            .then((fresh) => {
              setMonitors((prev) => prev.map((item) => (item.id === fresh.id ? fresh : item)));
            })
            .catch(() => {});
        }, 4500);
      }
    });
  }, [subscribeMonitorSaved]);

  const noMonitorsYet = !loading && monitors.length === 0;

  useEffect(() => {
    setHideTopBarCta(noMonitorsYet);
    return () => setHideTopBarCta(false);
  }, [noMonitorsYet, setHideTopBarCta]);

  const handleTogglePause = async (monitor: Monitor) => {
    setTogglingIds((prev) => ({ ...prev, [monitor.id]: true }));
    try {
      const updated = monitor.is_active
        ? await api.monitors.pause(monitor.id)
        : await api.monitors.resume(monitor.id);
      setMonitors((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      notify(
        updated.is_active
          ? `Resumed watching ${updated.display_name}.`
          : `Paused ${updated.display_name}.`
      );
    } catch (err) {
      notify(
        err instanceof ApiError ? err.message : "Could not update status right now.",
        "error"
      );
    } finally {
      setTogglingIds((prev) => ({ ...prev, [monitor.id]: false }));
    }
  };

  const handleCheckNow = async (monitor: Monitor) => {
    setCheckingPhases((prev) => ({ ...prev, [monitor.id]: "Queued..." }));
    setCheckFeedback((prev) => {
      const copy = { ...prev };
      delete copy[monitor.id];
      return copy;
    });

    try {
      const outcome = await runMonitorCheckAndPoll(monitor.id, (phase) => {
        setCheckingPhases((prev) => ({ ...prev, [monitor.id]: phase }));
      });

      let latestMonitor = monitor;
      try {
        const refreshed = await api.monitors.get(monitor.id);
        latestMonitor = refreshed;
        setMonitors((prev) => prev.map((m) => (m.id === refreshed.id ? refreshed : m)));
      } catch {
        // Ignore silent refresh errors
      }

      if (outcome.retryConflict) {
        setCheckFeedback((prev) => ({
          ...prev,
          [monitor.id]: {
            tone: "neutral",
            message:
              outcome.conflictMessage ||
              "A summary scan is already running for this page. Please wait a moment.",
          },
        }));
        return;
      }

      if (outcome.timedOut) {
        setCheckFeedback((prev) => ({
          ...prev,
          [monitor.id]: {
            tone: "neutral",
            message:
              "Still checking in the background. Any new changes will appear in Updates.",
          },
        }));
        return;
      }

      const run = outcome.run;
      if (!run) {
        notify(`Finished checking ${latestMonitor.display_name}.`);
        return;
      }

      if (run.status === "changed") {
        await refreshUnreadCount();
        if (outcome.changeLlmStatus === "failed") {
          setCheckFeedback((prev) => ({
            ...prev,
            [monitor.id]: {
              tone: "error",
              message: "Change spotted, but summary failed. Open update to retry.",
              changeId: run.change_event_id ?? undefined,
              linkLabel: "Open update",
            },
          }));
        } else if (outcome.changeLlmStatus === "pending") {
          setCheckFeedback((prev) => ({
            ...prev,
            [monitor.id]: {
              tone: "neutral",
              message: "Change spotted. Summary is still finishing.",
              changeId: run.change_event_id ?? undefined,
              linkLabel: "Open update",
            },
          }));
        } else {
          setCheckFeedback((prev) => ({
            ...prev,
            [monitor.id]: {
              tone: "success",
              message: "New change spotted and summarized.",
              changeId: run.change_event_id ?? undefined,
              linkLabel: "Open update",
            },
          }));
        }
      } else if (run.status === "baseline") {
        setCheckFeedback((prev) => ({
          ...prev,
          [monitor.id]: {
            tone: "neutral",
            message:
              "First snapshot saved. You can inspect the captured text or scan this page now.",
          },
        }));
      } else if (run.status === "unchanged") {
        notify(`No changes on ${latestMonitor.display_name}.`);
        setCheckFeedback((prev) => ({
          ...prev,
          [monitor.id]: {
            tone: "neutral",
            message: `No changes detected on ${latestMonitor.display_name}.`,
          },
        }));
      } else if (run.status === "failed") {
        const friendly = formatFriendlyFetchError(run.error_message);
        setCheckFeedback((prev) => ({
          ...prev,
          [monitor.id]: {
            tone: "error",
            message: friendly.summary,
            suggestBrowserMode:
              friendly.suggestBrowserMode && latestMonitor.fetch_mode !== "browser",
          },
        }));
      }
    } catch (err) {
      notify(
        err instanceof ApiError ? err.message : "Could not check this page right now.",
        "error"
      );
    } finally {
      setCheckingPhases((prev) => {
        const copy = { ...prev };
        delete copy[monitor.id];
        return copy;
      });
    }
  };

  const handleScanCurrent = async (monitor: Monitor) => {
    setScanningStatuses((prev) => ({ ...prev, [monitor.id]: "Scanning current page..." }));
    setCheckFeedback((prev) => ({
      ...prev,
      [monitor.id]: {
        tone: "neutral",
        message: "Scanning current page...",
      },
    }));

    try {
      const started = await api.monitors.scanCurrent(monitor.id);
      const outcome = await pollChangeAnalysis(
        monitor.id,
        started.run_id,
        started.change_event_id,
        (status) => {
          setScanningStatuses((prev) => ({ ...prev, [monitor.id]: status }));
          setCheckFeedback((prev) => ({
            ...prev,
            [monitor.id]: {
              tone: "neutral",
              message: status === "Queued..." ? "Scan queued..." : "Scanning current page...",
            },
          }));
        }
      );

      await refreshUnreadCount();

      if (outcome.timedOut) {
        setCheckFeedback((prev) => ({
          ...prev,
          [monitor.id]: {
            tone: "neutral",
            message: "Still summarizing in the background. Open the update in a moment.",
            changeId: started.change_event_id,
            linkLabel: "View summary",
          },
        }));
        return;
      }

      if (outcome.change?.llm_status === "failed") {
        setCheckFeedback((prev) => ({
          ...prev,
          [monitor.id]: {
            tone: "error",
            message: "Current page scanned, but summary failed. Open update to retry.",
            changeId: started.change_event_id,
            linkLabel: "Open update",
          },
        }));
      } else {
        const verdictText = outcome.change?.verdict
          ? ` Rated ${verdictLabel(outcome.change.verdict)}.`
          : "";
        setCheckFeedback((prev) => ({
          ...prev,
          [monitor.id]: {
            tone: "success",
            message: `Current page scanned.${verdictText}`,
            changeId: started.change_event_id,
            linkLabel: "View summary",
          },
        }));
      }
    } catch (err) {
      const message =
        err instanceof ApiError
          ? err.code === "no_snapshot_yet"
            ? "Run Check now first to capture a snapshot before scanning."
            : err.code === "active_run_exists"
              ? "A check or scan is already running for this page. Please wait a moment."
              : err.message
          : "Could not scan this page right now.";
      setCheckFeedback((prev) => ({
        ...prev,
        [monitor.id]: {
          tone: "error",
          message,
        },
      }));
    } finally {
      setScanningStatuses((prev) => {
        const copy = { ...prev };
        delete copy[monitor.id];
        return copy;
      });
    }
  };

  const handleSwitchToBrowserAndRetry = async (monitor: Monitor) => {
    setBrowserRetryingIds((prev) => ({ ...prev, [monitor.id]: true }));
    try {
      const updated = await api.monitors.update(monitor.id, { fetch_mode: "browser" });
      setMonitors((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      notify(`Switched ${updated.display_name} to browser mode. Retrying check...`);
      await handleCheckNow(updated);
    } catch (err) {
      notify(
        err instanceof ApiError ? err.message : "Could not switch to browser mode right now.",
        "error"
      );
    } finally {
      setBrowserRetryingIds((prev) => {
        const copy = { ...prev };
        delete copy[monitor.id];
        return copy;
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingMonitor) return;
    setDeleteBusy(true);
    try {
      await api.monitors.delete(deletingMonitor.id);
      setMonitors((prev) => prev.filter((m) => m.id !== deletingMonitor.id));
      notify(`Stopped watching ${deletingMonitor.display_name}.`);
      setDeletingMonitor(null);
      void refreshUnreadCount();
    } catch (err) {
      notify(
        err instanceof ApiError ? err.message : "Could not remove this page.",
        "error"
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-[760px] px-5 py-8 sm:py-10">
      {!noMonitorsYet && (
        <header>
          <h1 className="type-display">Watching</h1>
          {!loading && (
            <p className="mt-1 text-[14.5px] text-[#525866]">
              {monitors.length} {monitors.length === 1 ? "page" : "pages"}
            </p>
          )}
        </header>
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
            onClick={() => void loadData()}
          >
            Try again
          </button>
        </div>
      )}

      {loading ? (
        <div className="mt-6">
          <SkeletonRows count={4} label="Loading watched pages" />
        </div>
      ) : noMonitorsYet ? (
        <section className="mx-auto max-w-[440px] py-16 text-center sm:py-24">
          <h1 className="text-[26px] font-bold leading-[1.24] tracking-[-0.03em] text-[#111318] sm:text-[28px]">
            You&apos;re not watching any pages yet.
          </h1>
          <p className="mt-3 text-[15px] leading-[1.6] text-[#525866]">
            Add any public link (a careers page, product listing, or announcement board) and
            we&apos;ll keep an eye on it for you.
          </p>
          <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <button
              type="button"
              className="btn-primary min-h-[44px] px-5 py-2.5 text-[14px] sm:min-h-[38px]"
              onClick={() => openWatchModal(null)}
            >
              <Plus className="h-4 w-4" strokeWidth={2.3} aria-hidden="true" />
              <span>Watch your first page</span>
            </button>
            <Link
              to="/demo-lab"
              className="inline-flex min-h-[40px] items-center px-3 py-2 text-[14px] font-semibold text-[#0055FF] hover:underline sm:min-h-0"
            >
              Try Demo Lab
            </Link>
          </div>
        </section>
      ) : (
        <div className="mt-6 divide-y divide-[#E6E8EC] border-t border-[#E6E8EC]">
          {monitors.map((monitor) => {
            const phase = checkingPhases[monitor.id];
            const scanStatus = scanningStatuses[monitor.id];
            const isChecking = Boolean(phase);
            const isScanning = Boolean(scanStatus);
            const isBrowserRetrying = Boolean(browserRetryingIds[monitor.id]);
            const isBusy = isChecking || isScanning || isBrowserRetrying;
            const feedback = checkFeedback[monitor.id];
            const hasPersistentError =
              (monitor.last_run_status === "failed" || Boolean(monitor.last_error_message)) &&
              !feedback;
            const friendlyError = hasPersistentError
              ? formatFriendlyFetchError(monitor.last_error_message)
              : null;
            const showPersistentBrowserCta =
              Boolean(friendlyError?.suggestBrowserMode) && monitor.fetch_mode !== "browser";
            const publicUrl = resolvePublicPageUrl(monitor.url);

            return (
              <article key={monitor.id} className="py-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  {/* Left: Site name, plain-language goal, quiet meta + snapshot actions */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[16px] font-bold leading-[1.35] tracking-[-0.015em] text-[#111318]">
                        {monitor.display_name}
                      </h2>
                      {!monitor.is_active && (
                        <span className="rounded-[6px] bg-[#F0F2F5] px-2 py-0.5 text-[11.5px] font-semibold text-[#525866]">
                          Paused
                        </span>
                      )}
                    </div>

                    <p className="mt-1 max-w-[58ch] truncate text-[14px] text-[#525866]">
                      {monitor.preference_prompt}
                    </p>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] font-medium text-[#717A8C]">
                      <span>{formatSchedulePhrase(monitor.interval_minutes)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {monitor.last_checked_at
                          ? `Last checked ${formatRelativeTime(monitor.last_checked_at)}`
                          : "Waiting for first check"}
                      </span>
                      {monitor.latest_snapshot_id && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            Captured
                            {monitor.latest_snapshot_chars !== null
                              ? ` (${formatCompactChars(monitor.latest_snapshot_chars)})`
                              : ""}
                          </span>
                        </>
                      )}
                      {monitor.context_profile_name && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{monitor.context_profile_name}</span>
                        </>
                      )}
                      {monitor.last_run_status === "failed" && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#B42318]">Last check failed</span>
                        </>
                      )}
                    </div>

                    {monitor.latest_snapshot_id && (
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewTarget({
                              monitor,
                              snapshotId: monitor.latest_snapshot_id!,
                            })
                          }
                          className="inline-flex min-h-[40px] items-center gap-1.5 text-[12.5px] font-semibold text-[#525866] transition-colors hover:text-[#111318] sm:min-h-0"
                        >
                          <FileText className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                          <span>View text</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleScanCurrent(monitor)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 text-[12.5px] font-semibold text-[#0055FF] transition-colors hover:underline disabled:opacity-45 sm:min-h-0"
                        >
                          {isScanning ? (
                            <Loader2
                              className="h-3.5 w-3.5 animate-spin"
                              strokeWidth={2.2}
                              aria-hidden="true"
                            />
                          ) : (
                            <Sparkles
                              className="h-3.5 w-3.5"
                              strokeWidth={1.9}
                              aria-hidden="true"
                            />
                          )}
                          <span>{isScanning ? scanStatus : "Scan current page"}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Right: Check now + More (⋯) overflow menu */}
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCheckNow(monitor)}
                      disabled={isBusy}
                      className="btn-secondary min-h-[40px] min-w-[116px] px-3.5 py-1.5 text-[13px] sm:min-h-[36px]"
                    >
                      {isChecking ? (
                        <>
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 animate-spin"
                            strokeWidth={2.2}
                          />
                          <span className="truncate">{phase}</span>
                        </>
                      ) : (
                        <>
                          <RefreshCw className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                          <span>Check now</span>
                        </>
                      )}
                    </button>

                    <div className="relative" data-monitor-menu={monitor.id}>
                      <button
                        type="button"
                        onClick={() =>
                          setOpenMenuId((prev) => (prev === monitor.id ? null : monitor.id))
                        }
                        aria-haspopup="menu"
                        aria-expanded={openMenuId === monitor.id}
                        aria-label={`More actions for ${monitor.display_name}`}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-transparent text-[#525866] transition-colors hover:bg-[#EFF1F5] hover:text-[#111318] sm:h-9 sm:w-9"
                      >
                        <MoreHorizontal className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                      </button>

                      {openMenuId === monitor.id && (
                        <div
                          role="menu"
                          aria-label={`Actions for ${monitor.display_name}`}
                          className="animate-menu absolute right-0 z-20 mt-1.5 w-52 rounded-2xl border border-[#E6E8EC] bg-white py-1.5"
                          style={{ boxShadow: "var(--shadow-overlay)" }}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuId(null);
                              openWatchModal(monitor);
                            }}
                            className="flex min-h-[40px] w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] font-medium text-[#111318] transition-colors hover:bg-[#F6F7F9] sm:min-h-0"
                          >
                            <Pencil
                              className="h-3.5 w-3.5 text-[#717A8C]"
                              strokeWidth={1.9}
                              aria-hidden="true"
                            />
                            <span>Edit</span>
                          </button>

                          {monitor.latest_snapshot_id && (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  setPreviewTarget({
                                    monitor,
                                    snapshotId: monitor.latest_snapshot_id!,
                                  });
                                }}
                                className="flex min-h-[40px] w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] font-medium text-[#111318] transition-colors hover:bg-[#F6F7F9] sm:min-h-0"
                              >
                                <FileText
                                  className="h-3.5 w-3.5 text-[#717A8C]"
                                  strokeWidth={1.9}
                                  aria-hidden="true"
                                />
                                <span>View captured text</span>
                              </button>

                              <button
                                type="button"
                                role="menuitem"
                                disabled={isBusy}
                                onClick={() => {
                                  setOpenMenuId(null);
                                  void handleScanCurrent(monitor);
                                }}
                                className="flex min-h-[40px] w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] font-medium text-[#111318] transition-colors hover:bg-[#F6F7F9] disabled:opacity-45 sm:min-h-0"
                              >
                                <Sparkles
                                  className="h-3.5 w-3.5 text-[#717A8C]"
                                  strokeWidth={1.9}
                                  aria-hidden="true"
                                />
                                <span>Scan current page</span>
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            role="menuitem"
                            disabled={Boolean(togglingIds[monitor.id])}
                            onClick={() => {
                              setOpenMenuId(null);
                              void handleTogglePause(monitor);
                            }}
                            className="flex min-h-[40px] w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] font-medium text-[#111318] transition-colors hover:bg-[#F6F7F9] sm:min-h-0"
                          >
                            {monitor.is_active ? (
                              <>
                                <Pause
                                  className="h-3.5 w-3.5 text-[#717A8C]"
                                  strokeWidth={1.9}
                                  aria-hidden="true"
                                />
                                <span>Pause</span>
                              </>
                            ) : (
                              <>
                                <Play
                                  className="h-3.5 w-3.5 text-[#717A8C]"
                                  strokeWidth={1.9}
                                  aria-hidden="true"
                                />
                                <span>Resume</span>
                              </>
                            )}
                          </button>

                          <Link
                            to={`/updates?monitor_id=${monitor.id}`}
                            role="menuitem"
                            onClick={() => setOpenMenuId(null)}
                            className="flex min-h-[40px] items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] font-medium text-[#111318] transition-colors hover:bg-[#F6F7F9] sm:min-h-0"
                          >
                            <Bell
                              className="h-3.5 w-3.5 text-[#717A8C]"
                              strokeWidth={1.9}
                              aria-hidden="true"
                            />
                            <span>View updates</span>
                          </Link>

                          <a
                            href={publicUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            role="menuitem"
                            onClick={() => setOpenMenuId(null)}
                            className="flex min-h-[40px] items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] font-medium text-[#111318] transition-colors hover:bg-[#F6F7F9] sm:min-h-0"
                          >
                            <ArrowUpRight
                              className="h-3.5 w-3.5 text-[#717A8C]"
                              strokeWidth={1.9}
                              aria-hidden="true"
                            />
                            <span>Visit page</span>
                          </a>

                          <div className="my-1 border-t border-[#E6E8EC]" />

                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setOpenMenuId(null);
                              setDeletingMonitor(monitor);
                            }}
                            className="flex min-h-[40px] w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13.5px] font-medium text-[#D92D20] transition-colors hover:bg-[#FEF5F5] sm:min-h-0"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                            <span>Stop watching</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Live check / scan feedback strip */}
                {feedback && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-xl px-4 py-2.5 text-[13.5px] font-medium"
                    style={
                      feedback.tone === "success"
                        ? {
                            backgroundColor: "var(--change-add-bg)",
                            color: "var(--change-add-ink)",
                          }
                        : feedback.tone === "error"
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
                    <span>{feedback.message}</span>
                    <div className="flex flex-wrap items-center gap-2">
                      {feedback.suggestBrowserMode && monitor.fetch_mode !== "browser" && (
                        <button
                          type="button"
                          className="btn-secondary min-h-[36px] px-3 py-1 text-[12.5px] sm:min-h-[30px]"
                          disabled={isBusy}
                          onClick={() => void handleSwitchToBrowserAndRetry(monitor)}
                        >
                          {isBrowserRetrying ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                          ) : (
                            <Globe className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                          )}
                          <span>Try browser mode &amp; retry</span>
                        </button>
                      )}
                      {feedback.changeId && (
                        <Link
                          to={`/updates/${feedback.changeId}`}
                          className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-[#0055FF] hover:underline sm:min-h-0"
                        >
                          <span>{feedback.linkLabel || "Open update"}</span>
                          <ArrowRight className="h-3.5 w-3.5" strokeWidth={2.2} />
                        </Link>
                      )}
                    </div>
                  </div>
                )}

                {/* Actionable fetch error recovery */}
                {friendlyError && (
                  <div
                    role="alert"
                    className="mt-3.5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#FEF5F5] px-4 py-3 text-[13px] text-[#B42318]"
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
                      <span>{friendlyError.summary}</span>
                    </div>
                    <div className="flex flex-wrap shrink-0 items-center gap-2">
                      {showPersistentBrowserCta && (
                        <button
                          type="button"
                          className="btn-secondary min-h-[38px] px-3 py-1 text-[12.5px] sm:min-h-[30px]"
                          onClick={() => void handleSwitchToBrowserAndRetry(monitor)}
                          disabled={isBusy}
                        >
                          {isBrowserRetrying ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                          ) : (
                            <Globe className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                          )}
                          <span>Try browser mode &amp; retry</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-secondary min-h-[38px] px-3 py-1 text-[12.5px] sm:min-h-[30px]"
                        onClick={() => void handleCheckNow(monitor)}
                        disabled={isBusy}
                      >
                        Try again
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <SnapshotPreviewModal
        open={Boolean(previewTarget)}
        monitorId={previewTarget?.monitor.id ?? ""}
        monitorName={previewTarget?.monitor.display_name ?? ""}
        snapshotId={previewTarget?.snapshotId ?? null}
        onClose={() => setPreviewTarget(null)}
        onScanCurrent={
          previewTarget
            ? () => {
                void handleScanCurrent(previewTarget.monitor);
              }
            : undefined
        }
        scanning={
          previewTarget ? Boolean(scanningStatuses[previewTarget.monitor.id]) : false
        }
      />

      <ConfirmModal
        open={Boolean(deletingMonitor)}
        title={`Stop watching "${deletingMonitor?.display_name ?? ""}"?`}
        description="Its saved snapshots and update history will be permanently removed. This cannot be undone."
        confirmLabel="Stop watching"
        busy={deleteBusy}
        onCancel={() => setDeletingMonitor(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
