import type {
  AnalysisRetryResponse,
  CVUploadResponse,
  ChangeDetail,
  ChangeSummary,
  CheckRun,
  ContextProfile,
  DemoStateResponse,
  DemoTarget,
  DemoUpdatePayload,
  ExternalChannel,
  ItemsResponse,
  JobsDemoState,
  MeResponse,
  Monitor,
  MonitorCreatePayload,
  MonitorPatchPayload,
  NotificationSettings,
  NotificationSettingsPatch,
  PageResponse,
  ProductDemoState,
  ProfileCreatePayload,
  ProfilePatchPayload,
  QueuedRunResponse,
  ReadResult,
  SnapshotContent,
  SnapshotSummary,
  TokenResponse,
  UpdatedCountResponse,
  Verdict,
} from "./types";

const TOKEN_STORAGE_KEY = "wct_access_token";
const DEFAULT_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type UnauthorizedHandler = () => void;
let onUnauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorizedHandler = handler;
}

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures in restricted contexts
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  formData?: FormData;
  auth?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = "GET",
    body,
    formData,
    auth = true,
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;
  const headers: Record<string, string> = {};

  if (auth) {
    const token = getStoredToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  let fetchBody: BodyInit | undefined;
  if (formData) {
    fetchBody = formData;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    fetchBody = JSON.stringify(body);
  }

  const controller = new AbortController();
  let timedOut = false;
  let timeoutId: number | undefined;

  const onExternalAbort = () => {
    controller.abort(signal?.reason);
  };

  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason);
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  if (timeoutMs > 0) {
    timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      body: fetchBody,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new ApiError(
        408,
        "request_timeout",
        "The server took too long to respond. Please try again."
      );
    }
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError(
      0,
      "network_error",
      "Could not reach the server. Check your connection and try again."
    );
  } finally {
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
    }
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }

  if (response.status === 204) {
    return undefined as T;
  }

  let parsed: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const envelope =
      parsed && typeof parsed === "object" && "error" in parsed
        ? (
            parsed as {
              error?: { code?: string; message?: string; details?: Record<string, unknown> };
            }
          ).error
        : null;

    const details =
      envelope?.details && typeof envelope.details === "object" && !Array.isArray(envelope.details)
        ? envelope.details
        : undefined;

    const code = envelope?.code || `http_${response.status}`;
    const message =
      envelope?.message ||
      (response.status === 401
        ? "Your session expired. Sign in again to continue."
        : "Something went wrong while talking to the server.");

    if (response.status === 401 && auth && onUnauthorizedHandler) {
      onUnauthorizedHandler();
    }

    throw new ApiError(response.status, code, message, details);
  }

  return parsed as T;
}

function buildQuery(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

export const api = {
  auth: {
    register(email: string, password: string): Promise<TokenResponse> {
      return request<TokenResponse>("/auth/register", {
        method: "POST",
        body: { email: email.trim().toLowerCase(), password },
        auth: false,
      });
    },
    login(email: string, password: string): Promise<TokenResponse> {
      return request<TokenResponse>("/auth/login", {
        method: "POST",
        body: { email: email.trim().toLowerCase(), password },
        auth: false,
      });
    },
    me(): Promise<MeResponse> {
      return request<MeResponse>("/auth/me");
    },
  },

  profiles: {
    list(): Promise<ItemsResponse<ContextProfile>> {
      return request<ItemsResponse<ContextProfile>>("/profiles");
    },
    get(id: string): Promise<ContextProfile> {
      return request<ContextProfile>(`/profiles/${id}`);
    },
    create(payload: ProfileCreatePayload): Promise<ContextProfile> {
      return request<ContextProfile>("/profiles", {
        method: "POST",
        body: payload,
      });
    },
    update(id: string, payload: ProfilePatchPayload): Promise<ContextProfile> {
      return request<ContextProfile>(`/profiles/${id}`, {
        method: "PATCH",
        body: payload,
      });
    },
    delete(id: string): Promise<void> {
      return request<void>(`/profiles/${id}`, { method: "DELETE" });
    },
    uploadCv(id: string, file: File): Promise<CVUploadResponse> {
      const formData = new FormData();
      formData.append("file", file);
      return request<CVUploadResponse>(`/profiles/${id}/cv`, {
        method: "PUT",
        formData,
        timeoutMs: 30_000,
      });
    },
    removeCv(id: string): Promise<ContextProfile> {
      return request<ContextProfile>(`/profiles/${id}/cv`, {
        method: "DELETE",
      });
    },
  },

  monitors: {
    list(params?: { cursor?: string; limit?: number }): Promise<PageResponse<Monitor>> {
      return request<PageResponse<Monitor>>(
        `/monitors${buildQuery({ cursor: params?.cursor, limit: params?.limit ?? 100 })}`
      );
    },
    get(id: string): Promise<Monitor> {
      return request<Monitor>(`/monitors/${id}`);
    },
    create(payload: MonitorCreatePayload): Promise<Monitor> {
      return request<Monitor>("/monitors", {
        method: "POST",
        body: payload,
      });
    },
    update(id: string, payload: MonitorPatchPayload): Promise<Monitor> {
      return request<Monitor>(`/monitors/${id}`, {
        method: "PATCH",
        body: payload,
      });
    },
    delete(id: string): Promise<void> {
      return request<void>(`/monitors/${id}`, { method: "DELETE" });
    },
    pause(id: string): Promise<Monitor> {
      return request<Monitor>(`/monitors/${id}/pause`, { method: "POST" });
    },
    resume(id: string): Promise<Monitor> {
      return request<Monitor>(`/monitors/${id}/resume`, { method: "POST" });
    },
    checkNow(id: string): Promise<QueuedRunResponse> {
      return request<QueuedRunResponse>(`/monitors/${id}/check-now`, {
        method: "POST",
        body: {},
      });
    },
    scanCurrent(id: string): Promise<AnalysisRetryResponse> {
      return request<AnalysisRetryResponse>(`/monitors/${id}/scan-current`, {
        method: "POST",
        body: {},
      });
    },
    listRuns(
      id: string,
      params?: { cursor?: string; limit?: number }
    ): Promise<PageResponse<CheckRun>> {
      return request<PageResponse<CheckRun>>(
        `/monitors/${id}/runs${buildQuery({ cursor: params?.cursor, limit: params?.limit ?? 25 })}`
      );
    },
    listSnapshots(
      id: string,
      params?: { cursor?: string; limit?: number }
    ): Promise<PageResponse<SnapshotSummary>> {
      return request<PageResponse<SnapshotSummary>>(
        `/monitors/${id}/snapshots${buildQuery({ cursor: params?.cursor, limit: params?.limit ?? 50 })}`
      );
    },
    getSnapshot(monitorId: string, snapshotId: string): Promise<SnapshotContent> {
      return request<SnapshotContent>(`/monitors/${monitorId}/snapshots/${snapshotId}`);
    },
  },

  changes: {
    list(params?: {
      verdict?: Verdict;
      monitor_id?: string;
      unread_only?: boolean;
      cursor?: string;
      limit?: number;
    }): Promise<PageResponse<ChangeSummary>> {
      return request<PageResponse<ChangeSummary>>(
        `/changes${buildQuery({
          verdict: params?.verdict,
          monitor_id: params?.monitor_id,
          unread_only: params?.unread_only ? "true" : undefined,
          cursor: params?.cursor,
          limit: params?.limit ?? 50,
        })}`
      );
    },
    get(id: string): Promise<ChangeDetail> {
      return request<ChangeDetail>(`/changes/${id}`);
    },
    setRead(id: string, is_read: boolean): Promise<ReadResult> {
      return request<ReadResult>(`/changes/${id}/read`, {
        method: "PATCH",
        body: { is_read },
      });
    },
    markAllRead(monitor_id?: string): Promise<UpdatedCountResponse> {
      return request<UpdatedCountResponse>("/changes/mark-all-read", {
        method: "POST",
        body: monitor_id ? { monitor_id } : {},
      });
    },
    retryAnalysis(id: string): Promise<AnalysisRetryResponse> {
      return request<AnalysisRetryResponse>(`/changes/${id}/retry-analysis`, {
        method: "POST",
        body: {},
      });
    },
  },

  notifications: {
    getSettings(): Promise<NotificationSettings> {
      return request<NotificationSettings>("/settings/notifications");
    },
    updateSettings(payload: NotificationSettingsPatch): Promise<NotificationSettings> {
      return request<NotificationSettings>("/settings/notifications", {
        method: "PATCH",
        body: payload,
      });
    },
    sendTest(channel: ExternalChannel): Promise<{ status: "queued" }> {
      return request<{ status: "queued" }>("/settings/notifications/test", {
        method: "POST",
        body: { channel },
      });
    },
  },

  demo: {
    getState<T extends DemoTarget>(
      target: T
    ): Promise<DemoStateResponse<T extends "jobs" ? JobsDemoState : ProductDemoState>> {
      return request(`/demo/state/${target}`, { auth: false });
    },
    updateState<T extends DemoTarget>(
      target: T,
      payload: DemoUpdatePayload
    ): Promise<DemoStateResponse<T extends "jobs" ? JobsDemoState : ProductDemoState>> {
      return request(`/demo/state/${target}`, {
        method: "POST",
        body: payload,
        auth: false,
      });
    },
  },
};
