import { useEffect, useRef, useState } from "react";
import { Check, Copy, Loader2, Sparkles, X } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { formatNumber, formatTimestamp } from "../lib/format";
import { useDialogFocusTrap } from "../lib/useDialogFocusTrap";
import type { SnapshotContent } from "../lib/types";

interface SnapshotPreviewModalProps {
  open: boolean;
  monitorId: string;
  monitorName: string;
  snapshotId: string | null;
  preloaded?: SnapshotContent | null;
  onClose: () => void;
  onScanCurrent?: () => void;
  scanning?: boolean;
}

export function SnapshotPreviewModal({
  open,
  monitorId,
  monitorName,
  snapshotId,
  preloaded,
  onClose,
  onScanCurrent,
  scanning = false,
}: SnapshotPreviewModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [snapshot, setSnapshot] = useState<SnapshotContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useDialogFocusTrap(open, dialogRef, onClose);

  useEffect(() => {
    if (!open || !snapshotId) return;

    if (preloaded && preloaded.id === snapshotId) {
      setSnapshot(preloaded);
      setLoading(false);
      setError(null);
      return;
    }

    let active = true;
    setLoading(true);
    setError(null);
    setSnapshot(null);

    api.monitors
      .getSnapshot(monitorId, snapshotId)
      .then((data) => {
        if (!active) return;
        setSnapshot(data);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof ApiError
            ? err.message
            : "Could not load captured page text right now."
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, monitorId, snapshotId, preloaded, reloadNonce]);

  useEffect(() => {
    if (!open) {
      setCopied(false);
    }
  }, [open]);

  if (!open || !snapshotId) return null;

  const handleCopy = async () => {
    if (!snapshot?.content_text) return;
    try {
      await navigator.clipboard.writeText(snapshot.content_text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--scrim)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="snapshot-modal-title"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="animate-modal flex max-h-[88vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-[#E6E8EC] bg-white focus:outline-none"
        style={{ boxShadow: "var(--shadow-overlay)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 border-b border-[#E6E8EC] px-6 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="snapshot-modal-title"
                  className="truncate text-[17px] font-bold leading-[1.3] tracking-[-0.02em] text-[#111318]"
                >
                  {monitorName}
                </h2>
                {snapshot && (
                  <span className="rounded-[6px] bg-[#F0F2F5] px-2 py-0.5 text-[11.5px] font-semibold text-[#3E4450]">
                    v{snapshot.version}
                  </span>
                )}
              </div>
              {snapshot && (
                <p className="mt-1 text-[12.5px] font-medium text-[#717A8C]">
                  Captured {formatTimestamp(snapshot.fetched_at)} ·{" "}
                  {formatNumber(snapshot.content_chars)} chars
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close snapshot preview"
              className="inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-full text-[#717A8C] transition-colors hover:bg-[#EFF1F5] hover:text-[#111318] sm:min-h-[32px] sm:min-w-[32px]"
            >
              <X className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {loading ? (
            <div className="space-y-3" role="status" aria-label="Loading captured text">
              <div className="skeleton-bar h-4 w-4/5" />
              <div className="skeleton-bar h-4 w-full" />
              <div className="skeleton-bar h-4 w-11/12" />
              <div className="skeleton-bar h-4 w-3/4" />
            </div>
          ) : error ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#FEF5F5] px-4 py-3 text-[13.5px] font-medium text-[#B42318]"
            >
              <span>{error}</span>
              <button
                type="button"
                className="btn-secondary min-h-[36px] px-3 py-1 text-[12.5px]"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                Try again
              </button>
            </div>
          ) : snapshot ? (
            snapshot.content_text.trim() ? (
              <div className="rounded-xl border border-[#E6E8EC] bg-[#F6F7F9] p-4">
                <pre className="m-0 whitespace-pre-wrap break-words font-sans text-[13.5px] leading-[1.65] text-[#111318]">
                  {snapshot.content_text}
                </pre>
              </div>
            ) : (
              <div className="rounded-xl bg-[#F6F7F9] px-4 py-6 text-center text-[14px] text-[#525866]">
                No readable text was captured in this snapshot.
              </div>
            )
          ) : null}
        </div>

        {/* Footer */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-[#E6E8EC] bg-white px-6 py-3.5">
          <button
            type="button"
            className="btn-secondary min-h-[40px] sm:min-h-[36px]"
            onClick={() => void handleCopy()}
            disabled={!snapshot?.content_text}
          >
            {copied ? (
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

          <div className="flex items-center gap-2">
            {onScanCurrent && (
              <button
                type="button"
                className="btn-primary min-h-[40px] sm:min-h-[36px]"
                disabled={scanning || loading || Boolean(error)}
                onClick={() => {
                  onClose();
                  onScanCurrent();
                }}
              >
                {scanning ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                )}
                <span>Scan this page now</span>
              </button>
            )}
            <button
              type="button"
              className="btn-ghost min-h-[40px] sm:min-h-[34px]"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
