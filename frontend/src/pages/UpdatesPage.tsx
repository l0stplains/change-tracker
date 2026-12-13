import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCheck, Loader2, Plus, RefreshCw } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { pollChangeAnalysis, runMonitorCheckAndPoll } from "../lib/checkRunner";
import { formatRelativeTime } from "../lib/format";
import type { ChangeSummary, Monitor } from "../lib/types";
import { useWatchModal } from "../components/AppShell";
import { SkeletonRows } from "../components/SkeletonRows";
import { useToast } from "../components/Toast";
import { VerdictBadge } from "../components/VerdictBadge";

type FeedView = "for_you" | "all";

export function UpdatesPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { refreshUnreadCount } = useAuth();
  const { notify } = useToast();
  const { openWatchModal, setHideTopBarCta, subscribeMonitorSaved } = useWatchModal();

  const initialMonitorId = searchParams.get("monitor_id") ?? "";
  const highlightId = searchParams.get("highlight") ?? "";

  const [viewMode, setViewMode] = useState<FeedView>(() =>
    initialMonitorId ? "all" : "for_you"
  );
  const [monitorFilter, setMonitorFilter] = useState<string>(initialMonitorId);

  const [changes, setChanges] = useState<ChangeSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [monitors, setMonitors] = useState<Monitor[]>([]);

  const [initialLoading, setInitialLoading] = useState(true);
  const [listLoading, setListLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [checkingAll, setCheckingAll] = useState(false);
  const [retryingIds, setRetryingIds] = useState<Record<string, string>>({});

  const loadMonitors = useCallback(async () => {
    const monRes = await api.monitors.list({ limit: 100 });
    setMonitors(monRes.items);
    return monRes.items;
  }, []);

  const loadChanges = useCallback(
    async (opts?: { cursor?: string; append?: boolean; silent?: boolean }) => {
      if (opts?.append) {
        setLoadingMore(true);
      } else if (!opts?.silent) {
        setListLoading(true);
      }
      setLoadError(null);

      try {
        const res = await api.changes.list({
          monitor_id: monitorFilter || undefined,
          cursor: opts?.cursor,
          limit: 50,
        });
        setChanges((prev) => (opts?.append ? [...prev, ...res.items] : res.items));
        setNextCursor(res.next_cursor);
      } catch (err) {
        setLoadError(
          err instanceof ApiError ? err.message : "Could not load updates right now."
        );
      } finally {
        setListLoading(false);
        setLoadingMore(false);
      }
    },
    [monitorFilter]
  );

  useEffect(() => {
    let active = true;
    setInitialLoading(true);
    Promise.all([loadMonitors(), loadChanges({ silent: true })])
      .catch((err) => {
        if (active) {
          setLoadError(
            err instanceof ApiError ? err.message : "Could not load your updates."
          );
        }
      })
      .finally(() => {
        if (active) setInitialLoading(false);
      });

    return () => {
      active = false;
    };
    // Initial boot only; monitorFilter changes trigger effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (initialLoading) return;
    void loadChanges();
  }, [monitorFilter, initialLoading, loadChanges]);

  // Keep monitors synced when user adds/edits a page via the top-bar "+ Watch a page" modal
  useEffect(() => {
    return subscribeMonitorSaved((saved, isNew) => {
      setMonitors((prev) =>
        isNew
          ? [saved, ...prev.filter((m) => m.id !== saved.id)]
          : prev.map((m) => (m.id === saved.id ? saved : m))
      );
    });
  }, [subscribeMonitorSaved]);

  const noMonitorsYet = !initialLoading && monitors.length === 0;

  // Hide the top-bar CTA while loading or on the first-use empty state so it never flashes
  useEffect(() => {
    setHideTopBarCta(initialLoading || noMonitorsYet);
    return () => setHideTopBarCta(false);
  }, [initialLoading, noMonitorsYet, setHideTopBarCta]);

  // Clear highlight param after animation settles
  useEffect(() => {
    if (!highlightId) return;
    const timer = window.setTimeout(() => {
      const next = new URLSearchParams(searchParams);
      next.delete("highlight");
      setSearchParams(next, { replace: true });
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [highlightId, searchParams, setSearchParams]);

  // Two-tier separation:
  // Tier 1 ("Worth a look"): Priority matches + any unanalyzed/summarizing updates
  // Tier 2 ("Also noticed"): Less relevant & Info updates
  const { tier1Items, tier2Items, priorityCount } = useMemo(() => {
    const t1: ChangeSummary[] = [];
    const t2: ChangeSummary[] = [];
    let pCount = 0;

    for (const item of changes) {
      if (
        item.verdict === "priority" ||
        item.llm_status === "failed" ||
        item.llm_status === "pending"
      ) {
        t1.push(item);
        if (item.verdict === "priority" && item.llm_status === "succeeded") {
          pCount += 1;
        }
      } else {
        t2.push(item);
      }
    }

    return { tier1Items: t1, tier2Items: t2, priorityCount: pCount };
  }, [changes]);

  const hasUnread = useMemo(() => changes.some((c) => !c.is_read), [changes]);

  const handleMarkAllRead = async () => {
    setMarkingAllRead(true);
    try {
      await api.changes.markAllRead(monitorFilter || undefined);
      setChanges((prev) => prev.map((item) => ({ ...item, is_read: true })));
      await refreshUnreadCount();
      notify("All updates marked as read.", "success");
    } catch (err) {
      notify(
        err instanceof ApiError ? err.message : "Could not mark updates as read.",
        "error"
      );
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleCheckAllNow = async () => {
    const activeMonitors = monitors.filter((m) => m.is_active);
    if (activeMonitors.length === 0) return;

    setCheckingAll(true);
    let detectedChanges = 0;
    try {
      for (const m of activeMonitors) {
        try {
          const outcome = await runMonitorCheckAndPoll(m.id, undefined, 25000);
          if (outcome.run?.status === "changed") {
            detectedChanges += 1;
          }
        } catch {
          // Continue checking remaining pages
        }
      }
      await loadChanges({ silent: true });
      await refreshUnreadCount();
      if (detectedChanges > 0) {
        notify(
          `${detectedChanges} ${detectedChanges === 1 ? "update" : "updates"} found.`,
          "success"
        );
      } else {
        notify("Checked your pages. Everything looks the same.");
      }
    } finally {
      setCheckingAll(false);
    }
  };

  const handleRetryAnalysis = async (item: ChangeSummary) => {
    setRetryingIds((prev) => ({ ...prev, [item.id]: "Queued..." }));
    try {
      const queued = await api.changes.retryAnalysis(item.id);
      setChanges((prev) =>
        prev.map((c) => (c.id === item.id ? { ...c, llm_status: "pending" } : c))
      );

      const outcome = await pollChangeAnalysis(
        item.monitor_id,
        queued.run_id,
        queued.change_event_id,
        (status) => {
          setRetryingIds((prev) => ({ ...prev, [item.id]: status }));
        }
      );

      if (outcome.change) {
        const updated = outcome.change;
        setChanges((prev) =>
          prev.map((c) =>
            c.id === item.id
              ? {
                  ...c,
                  verdict: updated.verdict,
                  relevance_score: updated.relevance_score,
                  headline: updated.headline,
                  summary: updated.summary,
                  supporting_quotes: updated.supporting_quotes,
                  llm_status: updated.llm_status,
                  is_read: updated.is_read,
                }
              : c
          )
        );
      } else {
        await loadChanges({ silent: true });
      }
      await refreshUnreadCount();

      if (outcome.timedOut) {
        notify("Still summarizing in the background. Refresh shortly.");
      } else if (outcome.change?.llm_status === "failed") {
        notify("Summary retry failed again. Open the update to view details.", "error");
      } else {
        notify("Summary updated.", "success");
      }
    } catch (err) {
      notify(
        err instanceof ApiError ? err.message : "Could not retry summary right now.",
        "error"
      );
    } finally {
      setRetryingIds((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
    }
  };

  const countLine = useMemo(() => {
    if (initialLoading || noMonitorsYet) return "";
    if (priorityCount > 0) {
      return `${priorityCount} ${priorityCount === 1 ? "match" : "matches"} worth a look`;
    }
    if (changes.length > 0) {
      return "All quiet on your priorities";
    }
    return "All quiet right now";
  }, [initialLoading, noMonitorsYet, priorityCount, changes.length]);

  const showSecondaryControls =
    !noMonitorsYet &&
    !initialLoading &&
    (monitors.length >= 3 || monitorFilter !== "" || hasUnread);

  const renderTier1Card = (item: ChangeSummary) => {
    const isFailed = item.llm_status === "failed";
    const isPending = item.llm_status === "pending";
    const isHighlighted = highlightId === item.id;
    const retryLabel = retryingIds[item.id];

    const headline = isFailed
      ? `Change detected on ${item.monitor_name}`
      : item.headline || `Change detected on ${item.monitor_name}`;

    const summary = isFailed
      ? "We saved what changed on the page, but couldn't write a summary right now."
      : item.summary ||
        (isPending ? "Reading the changes against what you're watching for..." : "");

    return (
      <article
        key={item.id}
        onClick={() => navigate(`/updates/${item.id}`)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            navigate(`/updates/${item.id}`);
          }
        }}
        tabIndex={0}
        role="link"
        className={`group cursor-pointer rounded-2xl border border-[#E6E8EC] bg-white p-5 transition-all duration-150 hover:border-[#CFD4DC] hover:shadow-[0_6px_24px_rgba(17,19,24,0.06)] focus-visible:outline-2 sm:p-6 ${
          isHighlighted ? "animate-update-wash" : ""
        }`}
      >
        {/* 1. Top row: Solid Priority tag + quiet Site Name · 2m ago (non-orphaning separator) */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0">
              <VerdictBadge verdict={item.verdict} llmStatus={item.llm_status} />
            </span>
            <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-medium text-[#717A8C]">
              <span className="truncate">{item.monitor_name}</span>
              <span className="shrink-0 whitespace-nowrap">
                <span aria-hidden="true">· </span>
                <time dateTime={item.created_at}>{formatRelativeTime(item.created_at)}</time>
              </span>
            </div>
          </div>

          {!item.is_read && (
            <span className="shrink-0 text-[12px] font-semibold text-[#0055FF]">New</span>
          )}
        </div>

        {/* 2. Bold 18px Headline */}
        <h3 className="mt-3 type-card-headline transition-colors group-hover:text-[#0055FF]">
          {headline}
        </h3>

        {/* 3. ONE crisp summary line (NO quote box on the feed card) */}
        {summary && <p className="mt-1.5 type-body line-clamp-2">{summary}</p>}

        {/* Inline recovery actions ONLY when summary failed */}
        {isFailed && (
          <div
            className="mt-4 flex flex-wrap items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="btn-secondary min-h-[40px] px-3.5 py-1.5 text-[12.5px] sm:min-h-[34px]"
              disabled={Boolean(retryLabel)}
              onClick={() => void handleRetryAnalysis(item)}
            >
              {retryLabel ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.9} />
              )}
              <span>{retryLabel || "Retry summary"}</span>
            </button>
            <Link
              to={`/updates/${item.id}?tab=diff`}
              className="inline-flex min-h-[40px] items-center text-[13px] font-semibold text-[#0055FF] hover:underline sm:min-h-0"
            >
              See what changed
            </Link>
          </div>
        )}
      </article>
    );
  };

  const renderTier2Row = (item: ChangeSummary) => {
    const headline = item.headline || `Change detected on ${item.monitor_name}`;
    const isHighlighted = highlightId === item.id;
    const isUnread = !item.is_read;

    return (
      <article
        key={item.id}
        onClick={() => navigate(`/updates/${item.id}`)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            navigate(`/updates/${item.id}`);
          }
        }}
        tabIndex={0}
        role="link"
        className={`group -mx-2.5 flex min-h-[48px] cursor-pointer flex-col gap-1 rounded-xl border-b border-[#E6E8EC] px-2.5 py-3 transition-colors last:border-b-0 hover:bg-[#F6F7F9] focus-visible:outline-2 sm:flex-row sm:items-center sm:gap-3 ${
          isHighlighted ? "animate-update-wash" : ""
        }`}
      >
        <div className="flex items-center justify-between gap-2 sm:w-[92px] sm:shrink-0">
          <VerdictBadge verdict={item.verdict} llmStatus={item.llm_status} variant="plain" />
          <time
            dateTime={item.created_at}
            className="shrink-0 whitespace-nowrap text-[12px] font-medium text-[#717A8C] tabular-nums sm:hidden"
          >
            {formatRelativeTime(item.created_at)}
          </time>
        </div>

        <div className="min-w-0 flex-1">
          <h3
            className={`truncate text-[14px] transition-colors group-hover:text-[#111318] ${
              isUnread ? "font-semibold text-[#111318]" : "font-normal text-[#525866]"
            }`}
          >
            {headline}
          </h3>
          <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#717A8C]">
            <span className="truncate font-medium">{item.monitor_name}</span>
            {isUnread && (
              <span className="shrink-0 whitespace-nowrap font-semibold text-[#111318]">
                <span aria-hidden="true">· </span>Unread
              </span>
            )}
          </div>
        </div>

        <time
          dateTime={item.created_at}
          className="hidden shrink-0 whitespace-nowrap text-[12px] font-medium text-[#717A8C] tabular-nums sm:block"
        >
          {formatRelativeTime(item.created_at)}
        </time>
      </article>
    );
  };

  return (
    <div className="mx-auto max-w-[660px] px-5 py-8 sm:py-10">
      {/* Header: stay hidden until initial load finishes so empty-state never flashes */}
      {!initialLoading && !noMonitorsYet && (
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="type-display">Updates</h1>
            {countLine && (
              <p className="mt-1 text-[14.5px] text-[#525866]">{countLine}</p>
            )}
          </div>

          <div
            role="tablist"
            aria-label="Filter updates"
            className="inline-flex items-center rounded-full bg-[#F6F7F9] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "for_you"}
              onClick={() => setViewMode("for_you")}
              className={`min-h-[36px] rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition-colors sm:min-h-0 ${
                viewMode === "for_you"
                  ? "bg-white text-[#111318] shadow-[0_1px_3px_rgba(17,19,24,0.08)]"
                  : "text-[#525866] hover:text-[#111318]"
              }`}
            >
              For you
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "all"}
              onClick={() => setViewMode("all")}
              className={`min-h-[36px] rounded-full px-3.5 py-1.5 text-[13px] font-semibold transition-colors sm:min-h-0 ${
                viewMode === "all"
                  ? "bg-white text-[#111318] shadow-[0_1px_3px_rgba(17,19,24,0.08)]"
                  : "text-[#525866] hover:text-[#111318]"
              }`}
            >
              All
            </button>
          </div>
        </header>
      )}

      {/* Subtle optional filter bar (site select only if >=3 watched pages; Mark all read only if unread > 0) */}
      {showSecondaryControls && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <div>
            {(monitors.length >= 3 || monitorFilter !== "") && (
              <select
                aria-label="Filter updates by watched page"
                value={monitorFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setMonitorFilter(val);
                  const next = new URLSearchParams(searchParams);
                  if (val) next.set("monitor_id", val);
                  else next.delete("monitor_id");
                  setSearchParams(next, { replace: true });
                }}
                className="h-10 max-w-[220px] rounded-full border border-[#E6E8EC] bg-white px-3 text-[12.5px] font-medium text-[#525866] transition-colors hover:border-[#CFD4DC] focus:border-[#0055FF] focus:outline-none sm:h-8"
              >
                <option value="">All watched pages</option>
                {monitors.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.display_name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {hasUnread && (
            <button
              type="button"
              onClick={() => void handleMarkAllRead()}
              disabled={markingAllRead}
              className="btn-ghost min-h-[40px] px-2.5 py-1 text-[12.5px] text-[#717A8C] sm:min-h-[32px]"
            >
              {markingAllRead ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
              ) : (
                <CheckCheck className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
              )}
              <span>Mark all read</span>
            </button>
          )}
        </div>
      )}

      {/* Error Banner */}
      {loadError && (
        <div
          role="alert"
          className="mt-6 flex items-center justify-between gap-3 rounded-xl bg-[#FEF5F5] px-4 py-3 text-[13.5px] font-medium text-[#B42318]"
        >
          <span>{loadError}</span>
          <button
            type="button"
            className="btn-secondary min-h-[40px] shrink-0 px-3 py-1 text-[12.5px] sm:min-h-[32px]"
            onClick={() => void loadChanges()}
          >
            Try again
          </button>
        </div>
      )}

      {/* Main Content */}
      {initialLoading || listLoading ? (
        <div className="mt-7">
          <SkeletonRows count={3} cards label="Loading updates" />
        </div>
      ) : noMonitorsYet ? (
        /* First-use Empty State: centered welcome, ONE Cobalt primary CTA + quiet Demo Lab link */
        <section className="mx-auto max-w-[440px] py-16 text-center sm:py-24">
          <h1 className="text-[26px] font-bold leading-[1.24] tracking-[-0.03em] text-[#111318] sm:text-[28px]">
            Watch any webpage without checking it yourself.
          </h1>
          <p className="mt-3 text-[15px] leading-[1.6] text-[#525866]">
            Paste a link and tell us what you care about in plain language. We&apos;ll send a
            calm update whenever something worth seeing happens.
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
      ) : changes.length === 0 ? (
        monitorFilter ? (
          <section className="py-14 text-center">
            <h2 className="text-[18px] font-bold tracking-[-0.02em] text-[#111318]">
              No updates for this page yet
            </h2>
            <p className="mx-auto mt-2 max-w-sm type-body">
              New changes on this page will appear here as soon as we spot them.
            </p>
            <button
              type="button"
              className="mt-5 inline-flex min-h-[40px] items-center text-[13.5px] font-semibold text-[#0055FF] hover:underline sm:min-h-0"
              onClick={() => {
                setMonitorFilter("");
                setSearchParams({}, { replace: true });
              }}
            >
              Show all watched pages
            </button>
          </section>
        ) : (
          <section className="py-16 text-center">
            <h2 className="text-[19px] font-bold tracking-[-0.02em] text-[#111318]">
              Watching {monitors.length} {monitors.length === 1 ? "page" : "pages"}
            </h2>
            <p className="mx-auto mt-2 max-w-sm type-body">
              Nothing has changed since your last check. Updates will show up here automatically.
            </p>
            <div className="mt-6">
              <button
                type="button"
                className="btn-secondary min-h-[42px] sm:min-h-[38px]"
                onClick={() => void handleCheckAllNow()}
                disabled={checkingAll}
              >
                {checkingAll ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                    <span>Checking pages...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                    <span>Check pages now</span>
                  </>
                )}
              </button>
            </div>
          </section>
        )
      ) : viewMode === "for_you" ? (
        <div className="mt-7">
          {tier1Items.length > 0 ? (
            <section aria-label="Worth a look" className="space-y-3.5">
              {tier1Items.map(renderTier1Card)}
            </section>
          ) : (
            <section className="rounded-2xl border border-[#E6E8EC] bg-[#F6F7F9]/60 px-6 py-12 text-center">
              <h2 className="text-[18px] font-bold tracking-[-0.02em] text-[#111318]">
                Nothing urgent right now
              </h2>
              <p className="mx-auto mt-2 max-w-sm type-body">
                {tier2Items.length > 0
                  ? `We noticed ${tier2Items.length} smaller ${
                      tier2Items.length === 1 ? "change" : "changes"
                    } that didn't match your top priorities.`
                  : "All quiet across your watched pages."}
              </p>
              {tier2Items.length > 0 && (
                <button
                  type="button"
                  onClick={() => setViewMode("all")}
                  className="btn-secondary mt-5 min-h-[42px] sm:min-h-[38px]"
                >
                  See all updates ({tier2Items.length})
                </button>
              )}
            </section>
          )}
        </div>
      ) : (
        /* "All" mode: Clear Two-Tier Hierarchy */
        <div className="mt-7">
          {tier1Items.length > 0 && (
            <section aria-label="Worth a look">
              {tier2Items.length > 0 && (
                <h2 className="mb-3 text-[13px] font-semibold text-[#717A8C]">
                  Worth a look
                </h2>
              )}
              <div className="space-y-3.5">{tier1Items.map(renderTier1Card)}</div>
            </section>
          )}

          {tier2Items.length > 0 && (
            <section
              aria-label="Also noticed"
              className={tier1Items.length > 0 ? "mt-9" : ""}
            >
              <h2 className="mb-1.5 text-[13px] font-semibold text-[#717A8C]">
                Also noticed
              </h2>
              <div className="border-t border-[#E6E8EC]">
                {tier2Items.map(renderTier2Row)}
              </div>
            </section>
          )}

          {nextCursor && (
            <div className="mt-8 flex justify-center">
              <button
                type="button"
                className="btn-secondary min-h-[42px] sm:min-h-[38px]"
                disabled={loadingMore}
                onClick={() => void loadChanges({ cursor: nextCursor, append: true })}
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                    <span>Loading older updates...</span>
                  </>
                ) : (
                  <span>Load older updates</span>
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
