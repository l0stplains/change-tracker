import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  History,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { pollChangeAnalysis } from "../lib/checkRunner";
import { formatNumber, formatTimestamp, resolvePublicPageUrl } from "../lib/format";
import type { ChangeDetail, ChangeSummary, Monitor, SnapshotSummary } from "../lib/types";
import { DiffViewer } from "../components/DiffViewer";
import { EvidenceStrip } from "../components/EvidenceStrip";
import { SkeletonRows } from "../components/SkeletonRows";
import { SnapshotPreviewModal } from "../components/SnapshotPreviewModal";
import { useToast } from "../components/Toast";
import { VerdictBadge } from "../components/VerdictBadge";

type DisclosureTab = "changes" | "history" | null;

export function ChangeDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const { refreshUnreadCount } = useAuth();
  const { notify } = useToast();

  const [detail, setDetail] = useState<ChangeDetail | null>(null);
  const [monitor, setMonitor] = useState<Monitor | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([]);
  const [monitorChanges, setMonitorChanges] = useState<ChangeSummary[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Progressive disclosure at bottom: collapsed by default unless ?tab=diff
  const [disclosureTab, setDisclosureTab] = useState<DisclosureTab>(() =>
    searchParams.get("tab") === "diff" ? "changes" : null
  );
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [previewSnapshotId, setPreviewSnapshotId] = useState<string | null>(null);
  const [copiedCaptured, setCopiedCaptured] = useState(false);

  // Inline "Adjust what I watch for" panel
  const [tuningOpen, setTuningOpen] = useState(false);
  const [preferenceDraft, setPreferenceDraft] = useState("");
  const [savingPreference, setSavingPreference] = useState(false);
  const [togglingRead, setTogglingRead] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryStatusText, setRetryStatusText] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const change = await api.changes.get(id);
      setDetail(change);

      // Mark read on open if unread
      if (!change.is_read) {
        api.changes
          .setRead(change.id, true)
          .then(() => {
            setDetail((prev) => (prev ? { ...prev, is_read: true } : prev));
            void refreshUnreadCount();
          })
          .catch(() => {});
      }

      // Fetch watched page metadata in background for profile context & inline tuning
      api.monitors
        .get(change.monitor_id)
        .then((m) => {
          setMonitor(m);
          setPreferenceDraft(m.preference_prompt);
        })
        .catch(() => {});
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Could not load this update. It may have been removed."
      );
    } finally {
      setLoading(false);
    }
  }, [id, refreshUnreadCount]);

  useEffect(() => {
    setHistoryLoaded(false);
    setSnapshots([]);
    setMonitorChanges([]);
    setTuningOpen(false);
    setPreviewSnapshotId(null);
    setCopiedCaptured(false);
    setDisclosureTab(searchParams.get("tab") === "diff" ? "changes" : null);
    void loadDetail();
  }, [id, loadDetail, searchParams]);

  useEffect(() => {
    if (disclosureTab !== "history" || !detail || historyLoaded) return;
    setHistoryLoading(true);
    Promise.all([
      api.monitors.listSnapshots(detail.monitor_id, { limit: 30 }),
      api.changes.list({ monitor_id: detail.monitor_id, limit: 30 }),
    ])
      .then(([snapRes, changeRes]) => {
        setSnapshots(snapRes.items);
        setMonitorChanges(changeRes.items);
        setHistoryLoaded(true);
      })
      .catch(() => {
        notify("Could not load check history.", "error");
      })
      .finally(() => setHistoryLoading(false));
  }, [disclosureTab, detail, historyLoaded, notify]);

  const handleToggleRead = async () => {
    if (!detail) return;
    setTogglingRead(true);
    const nextRead = !detail.is_read;
    try {
      await api.changes.setRead(detail.id, nextRead);
      setDetail({ ...detail, is_read: nextRead });
      await refreshUnreadCount();
      notify(nextRead ? "Marked as read." : "Marked as unread.");
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Could not update read state.", "error");
    } finally {
      setTogglingRead(false);
    }
  };

  const handleSavePreference = async (e: FormEvent) => {
    e.preventDefault();
    if (!monitor || !preferenceDraft.trim()) return;
    setSavingPreference(true);
    try {
      const updated = await api.monitors.update(monitor.id, {
        preference_prompt: preferenceDraft.trim(),
      });
      setMonitor(updated);
      setTuningOpen(false);
      notify("Saved. Future checks will use your updated preference.", "success");
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Could not save changes.", "error");
    } finally {
      setSavingPreference(false);
    }
  };

  const handleRetryAnalysis = async () => {
    if (!detail) return;
    setRetrying(true);
    setRetryStatusText("Queued...");
    try {
      const queued = await api.changes.retryAnalysis(detail.id);
      setDetail((prev) => (prev ? { ...prev, llm_status: "pending", llm_error: null } : prev));
      const outcome = await pollChangeAnalysis(
        detail.monitor_id,
        queued.run_id,
        queued.change_event_id,
        (status) => setRetryStatusText(status)
      );

      if (outcome.change) {
        setDetail(outcome.change);
      } else {
        await loadDetail();
      }
      await refreshUnreadCount();

      if (outcome.timedOut) {
        notify("Still summarizing in the background. Refresh shortly.");
      } else if (outcome.change?.llm_status === "failed") {
        notify("Summary retry failed again. You can inspect the page text below.", "error");
      } else {
        notify("Summary updated.", "success");
      }
    } catch (err) {
      notify(err instanceof ApiError ? err.message : "Could not retry summary.", "error");
    } finally {
      setRetrying(false);
      setRetryStatusText(null);
    }
  };

  const handleCopyCapturedText = async () => {
    if (!detail?.new_snapshot.content) return;
    try {
      await navigator.clipboard.writeText(detail.new_snapshot.content);
      setCopiedCaptured(true);
      window.setTimeout(() => setCopiedCaptured(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-[640px] px-5 py-8 sm:py-10">
        <Link
          to="/updates"
          className="inline-flex min-h-[40px] items-center gap-1.5 text-[13.5px] font-medium text-[#525866] hover:text-[#111318] sm:min-h-0"
        >
          <ArrowLeft className="h-4 w-4" strokeWidth={2} />
          <span>Back to Updates</span>
        </Link>
        <div className="mt-7">
          <SkeletonRows count={2} cards label="Loading update" />
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="mx-auto max-w-[640px] px-5 py-8 sm:py-10">
        <Link
          to="/updates"
          className="inline-flex min-h-[40px] items-center gap-1.5 text-[13.5px] font-medium text-[#525866] hover:text-[#111318] sm:min-h-0"
        >
          <ArrowLeft className="h-4 w-4" strokeWidth={2} />
          <span>Back to Updates</span>
        </Link>
        <div className="mt-10 max-w-md">
          <h1 className="type-detail-headline">Update not found</h1>
          <p className="mt-2 type-body">{error || "This update may have been removed."}</p>
          <Link to="/updates" className="btn-secondary mt-5">
            Back to Updates
          </Link>
        </div>
      </div>
    );
  }

  const isFailed = detail.llm_status === "failed";
  const isInitialScan = detail.old_snapshot === null && !detail.diff_unified.trim();
  const publicUrl = resolvePublicPageUrl(detail.monitor_url);

  const headline = isFailed
    ? isInitialScan
      ? `Initial scan of ${detail.monitor_name}`
      : `Change detected on ${detail.monitor_name}`
    : detail.headline ||
      (isInitialScan
        ? `Initial scan of ${detail.monitor_name}`
        : `Change detected on ${detail.monitor_name}`);

  const summaryText = detail.summary?.trim() || "";
  const reasoningText = detail.reasoning?.trim() || "";
  const showSeparateReasoning =
    !isFailed &&
    reasoningText !== "" &&
    reasoningText.toLowerCase() !== summaryText.toLowerCase();

  return (
    <div className="mx-auto max-w-[640px] px-5 py-8 sm:py-10">
      {/* Quiet back navigation */}
      <Link
        to="/updates"
        className="inline-flex min-h-[40px] items-center gap-1.5 text-[13.5px] font-medium text-[#525866] transition-colors hover:text-[#111318] sm:min-h-0"
      >
        <ArrowLeft className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
        <span>Back to Updates</span>
      </Link>

      {/* Main Letter-Like Reading Sheet */}
      <article className="mt-6">
        {/* Top Meta: Solid Priority tag (or clean monochrome detail chip) + Site Name · Timestamp */}
        <div className="flex flex-wrap items-center gap-2">
          <VerdictBadge
            verdict={detail.verdict}
            llmStatus={detail.llm_status}
            variant="detail"
          />
          {isInitialScan && (
            <span className="rounded-[6px] bg-[#F0F2F5] px-2 py-0.5 text-[11.5px] font-semibold text-[#3E4450]">
              Initial page scan
            </span>
          )}
          <span className="text-[13px] font-medium text-[#717A8C]">
            <span>{detail.monitor_name}</span>
            <span className="mx-1.5" aria-hidden="true">
              ·
            </span>
            <time dateTime={detail.created_at} className="whitespace-nowrap">
              {formatTimestamp(detail.created_at)}
            </time>
          </span>
        </div>

        {/* Bold 24px Headline */}
        <h1 className="mt-3.5 type-detail-headline">{headline}</h1>

        {/* Combined Concise Human Explanation (Summary + Reasoning smoothly without redundant headers) */}
        {isFailed ? (
          <div className="mt-5 rounded-xl bg-[#FEF5F5] p-4 text-[14.5px] leading-[1.6] text-[#912018]">
            <p className="m-0 font-semibold text-[#B42318]">
              {isInitialScan
                ? "We captured this page, but couldn't generate a summary right now."
                : "We saved what changed on the page, but couldn't generate a summary right now."}
            </p>
            <p className="mt-1.5 m-0 text-[13.5px]">
              {isInitialScan
                ? "You can retry the summary below or expand the captured page text to read it directly."
                : "You can retry the summary below or expand what changed on the page to inspect it directly."}
            </p>
            {detail.llm_error && (
              <details className="mt-3 text-[12.5px]">
                <summary className="cursor-pointer font-semibold hover:underline">
                  Technical details
                </summary>
                <p className="mt-1.5 break-words type-mono text-[12px] opacity-90">
                  {detail.llm_error}
                </p>
              </details>
            )}
          </div>
        ) : (
          <div className="mt-4 space-y-3 text-[15px] leading-[1.65] text-[#333A45]">
            {summaryText && <p className="m-0 text-[#111318]">{summaryText}</p>}
            {showSeparateReasoning && (
              <p className="m-0 whitespace-pre-line text-[#525866]">{reasoningText}</p>
            )}
            {monitor?.context_profile_name && (
              <p className="m-0 pt-0.5 text-[13px] font-medium text-[#717A8C]">
                Matched against your {monitor.context_profile_name} profile
              </p>
            )}
          </div>
        )}

        {/* Quoted from the page (Normal Plus Jakarta Sans, #F6F7F9 surface, leading bullets stripped) */}
        {!isFailed && detail.supporting_quotes.length > 0 && (
          <section aria-label="Quoted from the page" className="mt-6">
            <h2 className="mb-2.5 text-[12.5px] font-semibold text-[#717A8C]">
              Quoted from the page
            </h2>
            <div className="space-y-2.5">
              {detail.supporting_quotes.map((item, idx) => (
                <EvidenceStrip
                  key={idx}
                  quote={item.quote}
                  sourceExcerpt={item.source_excerpt}
                />
              ))}
            </div>
          </section>
        )}

        {/* Clean Action Row: ONE Cobalt primary pill CTA */}
        <div className="mt-7 flex flex-wrap items-center gap-2.5">
          {isFailed && (
            <button
              type="button"
              className="btn-primary min-h-[42px] sm:min-h-[38px]"
              onClick={() => void handleRetryAnalysis()}
              disabled={retrying}
            >
              {retrying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
              )}
              <span>{retrying ? retryStatusText || "Retrying..." : "Retry summary"}</span>
            </button>
          )}

          <a
            href={publicUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`${isFailed ? "btn-secondary" : "btn-primary"} min-h-[42px] sm:min-h-[38px]`}
          >
            <span>Visit page</span>
            <ArrowUpRight className="h-4 w-4" strokeWidth={2.1} aria-hidden="true" />
          </a>

          {monitor && (
            <button
              type="button"
              className="btn-secondary min-h-[42px] sm:min-h-[38px]"
              onClick={() => setTuningOpen((prev) => !prev)}
              aria-expanded={tuningOpen}
            >
              Adjust what I watch for
            </button>
          )}

          <button
            type="button"
            className="btn-ghost min-h-[40px] text-[13px] text-[#717A8C] sm:min-h-[34px]"
            onClick={() => void handleToggleRead()}
            disabled={togglingRead}
          >
            {detail.is_read ? "Mark unread" : "Mark read"}
          </button>
        </div>

        {/* Inline "Adjust what I watch for" Editor */}
        {tuningOpen && monitor && (
          <form
            onSubmit={handleSavePreference}
            className="mt-5 rounded-2xl border border-[#E6E8EC] bg-[#F6F7F9]/60 p-5"
          >
            <label htmlFor="inline-preference" className="block type-label">
              What should I look out for on {monitor.display_name}?
            </label>
            <textarea
              id="inline-preference"
              rows={3}
              required
              maxLength={5000}
              value={preferenceDraft}
              onChange={(e) => setPreferenceDraft(e.target.value)}
              className="field-input mt-2.5 resize-y"
            />
            <div className="mt-3.5 flex items-center justify-end gap-2">
              <button
                type="button"
                className="btn-ghost min-h-[40px] sm:min-h-[34px]"
                onClick={() => {
                  setPreferenceDraft(monitor.preference_prompt);
                  setTuningOpen(false);
                }}
                disabled={savingPreference}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary min-h-[40px] py-1.5 sm:min-h-[36px]"
                disabled={savingPreference || !preferenceDraft.trim()}
              >
                {savingPreference && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                )}
                <span>Save</span>
              </button>
            </div>
          </form>
        )}
      </article>

      {/* Progressive Disclosure at Bottom: Collapsed by default */}
      <section
        aria-label="Captured page details and history"
        className="mt-10 border-t border-[#E6E8EC] pt-6"
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setDisclosureTab((prev) => (prev === "changes" ? null : "changes"))
            }
            aria-expanded={disclosureTab === "changes"}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-full border px-4 py-2 text-[13.5px] font-semibold transition-colors sm:min-h-[36px] ${
              disclosureTab === "changes"
                ? "border-[#111318] bg-[#111318] text-white"
                : "border-[#E6E8EC] bg-white text-[#111318] hover:border-[#CFD4DC] hover:bg-[#F6F7F9]"
            }`}
          >
            {disclosureTab === "changes" ? (
              <ChevronDown className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            ) : (
              <ChevronRight className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            )}
            <span>
              {isInitialScan ? "View captured page text" : "See what changed on the page"}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              setDisclosureTab((prev) => (prev === "history" ? null : "history"))
            }
            aria-expanded={disclosureTab === "history"}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-full border px-4 py-2 text-[13.5px] font-semibold transition-colors sm:min-h-[36px] ${
              disclosureTab === "history"
                ? "border-[#111318] bg-[#111318] text-white"
                : "border-[#E6E8EC] bg-white text-[#525866] hover:border-[#CFD4DC] hover:bg-[#F6F7F9] hover:text-[#111318]"
            }`}
          >
            <History className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
            <span>History{historyLoaded ? ` (${snapshots.length})` : ""}</span>
          </button>
        </div>

        {disclosureTab === "changes" && (
          <div className="mt-5">
            {isInitialScan ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[#717A8C]">
                  <span>
                    Captured v{detail.new_snapshot.version} on{" "}
                    {formatTimestamp(detail.new_snapshot.fetched_at)} ·{" "}
                    {formatNumber(detail.new_snapshot.content.length)} chars
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCapturedText()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 text-[12.5px] font-semibold text-[#525866] transition-colors hover:text-[#111318] sm:min-h-0"
                  >
                    {copiedCaptured ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#008A52]" strokeWidth={2.3} />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                        <span>Copy text</span>
                      </>
                    )}
                  </button>
                </div>
                <div className="max-h-[420px] overflow-y-auto rounded-xl border border-[#E6E8EC] bg-[#F6F7F9] p-4">
                  <pre className="m-0 whitespace-pre-wrap break-words font-sans text-[13.5px] leading-[1.65] text-[#111318]">
                    {detail.new_snapshot.content || "No readable text was captured."}
                  </pre>
                </div>
              </div>
            ) : (
              <DiffViewer
                diffUnified={detail.diff_unified}
                oldSnapshot={detail.old_snapshot}
                newSnapshot={detail.new_snapshot}
              />
            )}
          </div>
        )}

        {disclosureTab === "history" && (
          <div className="mt-5">
            {historyLoading ? (
              <SkeletonRows count={3} label="Loading check history" />
            ) : snapshots.length === 0 ? (
              <p className="py-4 type-body">No checks recorded yet.</p>
            ) : (
              <div className="divide-y divide-[#E6E8EC] border-t border-[#E6E8EC]">
                {snapshots.map((snap) => {
                  const isCurrent = snap.id === detail.new_snapshot.id;
                  const relatedChange = monitorChanges.find(
                    (c) => c.new_snapshot_id === snap.id
                  );

                  return (
                    <div
                      key={snap.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <button
                        type="button"
                        onClick={() => setPreviewSnapshotId(snap.id)}
                        className="group flex min-h-[40px] flex-wrap items-center gap-2 text-left transition-colors sm:min-h-[32px]"
                      >
                        <FileText
                          className="h-3.5 w-3.5 shrink-0 text-[#717A8C] transition-colors group-hover:text-[#0055FF]"
                          strokeWidth={1.9}
                          aria-hidden="true"
                        />
                        <span className="text-[13.5px] font-semibold text-[#111318] transition-colors group-hover:text-[#0055FF]">
                          v{snap.version}
                        </span>
                        <span className="text-[13.5px] font-medium text-[#525866]">
                          {formatTimestamp(snap.fetched_at)}
                        </span>
                        {isCurrent && (
                          <span className="rounded-[6px] bg-[#F0F2F5] px-2 py-0.5 text-[11.5px] font-semibold text-[#3E4450]">
                            Viewing now
                          </span>
                        )}
                        {snap.version === 1 && !relatedChange && (
                          <span className="text-[12.5px] text-[#717A8C]">First snapshot</span>
                        )}
                      </button>

                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setPreviewSnapshotId(snap.id)}
                          className="inline-flex min-h-[36px] items-center text-[12.5px] font-semibold text-[#525866] hover:text-[#111318] sm:min-h-0"
                        >
                          View text
                        </button>
                        {relatedChange && (
                          <>
                            <VerdictBadge
                              verdict={relatedChange.verdict}
                              llmStatus={relatedChange.llm_status}
                            />
                            {relatedChange.id !== detail.id && (
                              <Link
                                to={`/updates/${relatedChange.id}`}
                                className="inline-flex min-h-[36px] items-center text-[13px] font-semibold text-[#0055FF] hover:underline sm:min-h-0"
                              >
                                Read
                              </Link>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      <SnapshotPreviewModal
        open={Boolean(previewSnapshotId)}
        monitorId={detail.monitor_id}
        monitorName={detail.monitor_name}
        snapshotId={previewSnapshotId}
        onClose={() => setPreviewSnapshotId(null)}
      />
    </div>
  );
}
