import type { IntervalMinutes, Verdict } from "./types";

export function extractDomain(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.host.replace(/^www\./, "");
  } catch {
    return rawUrl;
  }
}

export function deriveDisplayName(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.host.replace(/^www\./, "");
    const segments = parsed.pathname
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length > 0) {
      const last = segments[segments.length - 1]
        .replace(/[-_]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
      return `${host} — ${last}`.slice(0, 120);
    }
    return host.slice(0, 120);
  } catch {
    return rawUrl.slice(0, 120);
  }
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Strips raw leading markdown / unified-diff list markers ("- ", "* ", "+ ", "• ")
 * from LLM quotes and diff lines so excerpts read like clean human text.
 */
export function cleanExcerpt(text: string): string {
  if (!text) return "";
  const cleanedLines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^(?:[-*+•]\s+)+/, "")
        .replace(/^#+\s+/, "")
        .trim()
    )
    .filter(Boolean);

  const joined = cleanedLines.join("\n").trim();
  // Strip outer matching quotes so UI quotation styling does not double-wrap
  if (
    (joined.startsWith('"') && joined.endsWith('"')) ||
    (joined.startsWith("“") && joined.endsWith("”"))
  ) {
    return joined.slice(1, -1).trim();
  }
  return joined;
}

export function formatInterval(minutes: IntervalMinutes): string {
  switch (minutes) {
    case 15:
      return "Every 15m";
    case 60:
      return "Hourly";
    case 360:
      return "Every 6h";
    case 1440:
      return "Daily";
  }
}

export function formatSchedulePhrase(minutes: IntervalMinutes): string {
  switch (minutes) {
    case 15:
      return "Checked every 15m";
    case 60:
      return "Checked hourly";
    case 360:
      return "Checked every 6h";
    case 1440:
      return "Checked daily";
  }
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "Not checked yet";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Just now";

  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 15) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;

  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;

  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;

  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function verdictLabel(verdict: Verdict | null): string {
  switch (verdict) {
    case "priority":
      return "Priority";
    case "low_relevance":
      return "Less relevant";
    case "info":
      return "Info";
    default:
      return "Unanalyzed";
  }
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

export function humanizeFetchError(url: string, errorMessage: string | null): {
  message: string;
  suggestBrowser: boolean;
} {
  const domain = extractDomain(url);
  const lower = (errorMessage || "").toLowerCase();

  if (lower.includes("403") || lower.includes("forbidden") || lower.includes("blocked")) {
    return {
      message:
        "This site blocked the standard check. Edit this page and switch Fetch mode to Rendered browser under More options.",
      suggestBrowser: true,
    };
  }
  if (lower.includes("timeout") || lower.includes("timed out")) {
    return {
      message: `Could not reach ${domain} during the last check (timed out). Your previous history is safe.`,
      suggestBrowser: true,
    };
  }
  return {
    message: errorMessage
      ? `Could not check ${domain}: ${errorMessage}`
      : `Could not reach ${domain} during the last check. Your previous history is safe.`,
    suggestBrowser: false,
  };
}
