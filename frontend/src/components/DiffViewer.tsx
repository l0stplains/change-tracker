import { useMemo, useState } from "react";
import { cleanExcerpt, formatTimestamp } from "../lib/format";
import type { SnapshotContent } from "../lib/types";

interface DiffViewerProps {
  diffUnified: string;
  oldSnapshot: SnapshotContent | null;
  newSnapshot: SnapshotContent;
}

interface ChangeGroup {
  kind: "added" | "removed";
  lines: string[];
}

function extractHumanChanges(diffUnified: string): ChangeGroup[] {
  const rawLines = diffUnified.replace(/\r\n/g, "\n").split("\n");
  const groups: ChangeGroup[] = [];

  for (const raw of rawLines) {
    if (
      raw.startsWith("--- ") ||
      raw.startsWith("+++ ") ||
      raw.startsWith("@@") ||
      raw === "\\ No newline at end of file"
    ) {
      continue;
    }

    let kind: "added" | "removed" | null = null;
    let body = "";

    if (raw.startsWith("+")) {
      kind = "added";
      body = cleanExcerpt(raw.slice(1));
    } else if (raw.startsWith("-")) {
      kind = "removed";
      body = cleanExcerpt(raw.slice(1));
    }

    if (!kind || !body) continue;

    const last = groups[groups.length - 1];
    if (last && last.kind === kind) {
      last.lines.push(body);
    } else {
      groups.push({ kind, lines: [body] });
    }
  }

  return groups;
}

export function DiffViewer({ diffUnified, oldSnapshot, newSnapshot }: DiffViewerProps) {
  const [showRaw, setShowRaw] = useState(false);

  const changeGroups = useMemo(() => extractHumanChanges(diffUnified), [diffUnified]);
  const addedCount = useMemo(
    () =>
      changeGroups
        .filter((g) => g.kind === "added")
        .reduce((acc, g) => acc + g.lines.length, 0),
    [changeGroups]
  );
  const removedCount = useMemo(
    () =>
      changeGroups
        .filter((g) => g.kind === "removed")
        .reduce((acc, g) => acc + g.lines.length, 0),
    [changeGroups]
  );

  const rawLines = useMemo(
    () =>
      diffUnified
        .replace(/\r\n/g, "\n")
        .split("\n")
        .filter((line) => !line.startsWith("--- ") && !line.startsWith("+++ ")),
    [diffUnified]
  );

  return (
    <div className="space-y-3">
      {/* Quiet summary header + optional Raw diff toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[#717A8C]">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {oldSnapshot
              ? `Compared with ${formatTimestamp(oldSnapshot.fetched_at)}`
              : `Captured ${formatTimestamp(newSnapshot.fetched_at)}`}
          </span>
          {(addedCount > 0 || removedCount > 0) && (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {addedCount > 0 ? `${addedCount} added` : ""}
                {addedCount > 0 && removedCount > 0 ? ", " : ""}
                {removedCount > 0 ? `${removedCount} removed` : ""}
              </span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowRaw((prev) => !prev)}
          className="text-[12px] font-medium text-[#717A8C] transition-colors hover:text-[#111318]"
        >
          {showRaw ? "Readable view" : "Raw diff"}
        </button>
      </div>

      {showRaw ? (
        <div className="overflow-x-auto rounded-xl border border-[#E6E8EC] bg-[#F6F7F9] p-3.5">
          {rawLines.length === 0 ? (
            <p className="type-mono text-[12.5px] text-[#717A8C]">
              No text differences recorded.
            </p>
          ) : (
            <pre className="m-0 type-mono text-[12px] leading-[1.6] text-[#333A45] whitespace-pre-wrap break-words">
              {rawLines.map((line, idx) => {
                const isAdd = line.startsWith("+");
                const isRem = line.startsWith("-");
                const isHunk = line.startsWith("@@");
                return (
                  <span
                    key={idx}
                    className={`block rounded-[3px] px-1.5 ${
                      isAdd
                        ? "bg-[#F2FBF6] text-[#0B5D3B]"
                        : isRem
                          ? "bg-[#FEF5F5] text-[#912018]"
                          : isHunk
                            ? "text-[#717A8C]"
                            : ""
                    }`}
                  >
                    {line || " "}
                  </span>
                );
              })}
            </pre>
          )}
        </div>
      ) : changeGroups.length === 0 ? (
        <div className="rounded-xl bg-[#F6F7F9] px-4 py-5 text-[14px] text-[#525866]">
          No readable text changes were recorded for this check.
        </div>
      ) : (
        <div className="space-y-2.5">
          {changeGroups.map((group, idx) => {
            const isAdded = group.kind === "added";
            return (
              <div
                key={idx}
                className="rounded-xl px-4 py-3.5"
                style={{
                  backgroundColor: isAdded ? "var(--change-add-bg)" : "var(--change-rem-bg)",
                  borderLeft: `3px solid ${isAdded ? "var(--change-add-bar)" : "var(--change-rem-bar)"}`,
                }}
              >
                <div
                  className="mb-1.5 text-[11.5px] font-semibold tracking-[0.02em]"
                  style={{ color: isAdded ? "var(--change-add-bar)" : "var(--change-rem-bar)" }}
                >
                  {isAdded ? "Added" : "Removed"}
                </div>
                <div
                  className="space-y-1 text-[14px] leading-[1.55]"
                  style={{ color: isAdded ? "var(--change-add-ink)" : "var(--change-rem-ink)" }}
                >
                  {group.lines.map((line, lineIdx) => (
                    <p key={lineIdx} className="m-0 break-words">
                      {line}
                    </p>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
