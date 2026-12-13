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
      return `${host} - ${last}`.slice(0, 120);
    }
    return host.slice(0, 120);
  } catch {
    return rawUrl.slice(0, 120);
  }
}

export function normalizeUserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  // Keep other explicit schemes (like ftp:// or javascript:) intact so URL validation rejects them
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^[^/\s]+:\d+(\/|$)/.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

export function resolvePublicPageUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isInternalDemoHost = host === "api" || host === "localhost" || host === "127.0.0.1";
    if (isInternalDemoHost && parsed.pathname.startsWith("/demo/")) {
      return `${window.location.origin}${parsed.pathname}${parsed.search}`;
    }
    return rawUrl;
  } catch {
    return rawUrl;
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

export function formatCompactChars(chars: number): string {
  if (chars >= 1000) {
    const k = chars / 1000;
    return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k chars`;
  }
  return `${chars} chars`;
}

export function formatFriendlyFetchError(message: string | null): {
  summary: string;
  suggestBrowserMode: boolean;
} {
  const raw = (message || "").trim();
  const lower = raw.toLowerCase();

  if (lower.includes("429") || lower.includes("too many requests") || lower.includes("rate limit")) {
    return {
      summary:
        "This site temporarily limited automated checks. Trying browser mode or checking less often may help.",
      suggestBrowserMode: true,
    };
  }

  if (
    lower.includes("403") ||
    lower.includes("406") ||
    lower.includes("forbidden") ||
    lower.includes("not acceptable") ||
    lower.includes("blocked") ||
    lower.includes("access denied") ||
    lower.includes("cloudflare") ||
    lower.includes("captcha") ||
    lower.includes("bot")
  ) {
    return {
      summary: "This site blocked our standard check. Browser mode usually works better here.",
      suggestBrowserMode: true,
    };
  }

  if (
    lower.includes("empty") ||
    lower.includes("javascript") ||
    lower.includes("noscript") ||
    lower.includes("no readable") ||
    lower.includes("blank page") ||
    lower.includes("app shell")
  ) {
    return {
      summary:
        "This page returned little or no readable text during a standard check. It likely needs browser mode to load JavaScript.",
      suggestBrowserMode: true,
    };
  }

  if (lower.includes("404") || lower.includes("not found")) {
    return {
      summary: "This page could not be found (404). Double-check that the link is still active.",
      suggestBrowserMode: false,
    };
  }

  if (lower.includes("401") || lower.includes("unauthorized") || lower.includes("sign in")) {
    return {
      summary: "This page requires signing in, so we cannot read it automatically.",
      suggestBrowserMode: false,
    };
  }

  if (
    lower.includes("unsupported") ||
    lower.includes("content-type") ||
    lower.includes("content type") ||
    lower.includes("non-html") ||
    lower.includes("binary")
  ) {
    return {
      summary: "This link does not point to a regular webpage we can read.",
      suggestBrowserMode: false,
    };
  }

  if (lower.includes("timeout") || lower.includes("timed out")) {
    return {
      summary:
        "This page took too long to respond during the last check. Your previous history is safe.",
      suggestBrowserMode: true,
    };
  }

  if (
    lower.includes("connection") ||
    lower.includes("dns") ||
    lower.includes("name or service") ||
    lower.includes("getaddrinfo") ||
    lower.includes("unreachable") ||
    lower.includes("ssl") ||
    lower.includes("certificate") ||
    lower.includes("network") ||
    lower.includes("500") ||
    lower.includes("502") ||
    lower.includes("503") ||
    lower.includes("504")
  ) {
    return {
      summary: "Could not reach this site during the last check. Your previous history is safe.",
      suggestBrowserMode: false,
    };
  }

  // Sanitize internal loopback addresses before any fallback
  const sanitized = raw
    .replace(/https?:\/\/(?:127\.0\.0\.1|localhost|api)(?::\d+)?[^\s)"]*/gi, "the page")
    .replace(/\b(?:127\.0\.0\.1|localhost|api):\d+\b/gi, "the server")
    .trim();

  if (sanitized && sanitized.length <= 160 && !/[{}[\]<>]/.test(sanitized)) {
    return {
      summary: `Could not check this page: ${sanitized}`,
      suggestBrowserMode: false,
    };
  }

  return {
    summary: "Could not check this page during the last attempt. Your previous history is safe.",
    suggestBrowserMode: false,
  };
}
