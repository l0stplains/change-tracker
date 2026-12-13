export type IntervalMinutes = 15 | 60 | 360 | 1440;
export type FetchMode = "auto" | "http" | "browser";
export type RunStatus = "queued" | "running" | "unchanged" | "baseline" | "changed" | "failed";
export type LLMStatus = "pending" | "succeeded" | "failed";
export type Verdict = "priority" | "low_relevance" | "info";
export type ExternalChannel = "email" | "webhook";
export type DemoTarget = "jobs" | "product";
export type PriceTier = "normal" | "promo";

export interface PageResponse<T> {
  items: T[];
  next_cursor: string | null;
}

export interface ItemsResponse<T> {
  items: T[];
}

export interface UserView {
  id: string;
  email: string;
}

export interface MeResponse extends UserView {
  created_at: string;
}

export interface TokenResponse {
  user: UserView;
  access_token: string;
  token_type: "bearer";
  expires_in: number;
}

export interface ContextProfile {
  id: string;
  name: string;
  summary: string;
  has_cv: boolean;
  cv_filename: string | null;
  extracted_text_preview: string | null;
  extracted_char_count: number;
  monitor_count: number;
  created_at: string;
  updated_at: string;
}

export interface ProfileCreatePayload {
  name: string;
  summary?: string;
}

export interface ProfilePatchPayload {
  name?: string;
  summary?: string;
}

export interface CVUploadResponse {
  profile: ContextProfile;
  extracted_text_preview: string;
}

export interface Monitor {
  id: string;
  url: string;
  display_name: string;
  preference_prompt: string;
  interval_minutes: IntervalMinutes;
  context_profile_id: string | null;
  context_profile_name: string | null;
  fetch_mode: FetchMode;
  css_selector: string | null;
  is_active: boolean;
  next_check_at: string;
  last_checked_at: string | null;
  last_run_status: RunStatus | null;
  last_error_message: string | null;
  latest_snapshot_id: string | null;
  latest_snapshot_chars: number | null;
  created_at: string;
  updated_at: string;
}

export interface MonitorCreatePayload {
  url: string;
  display_name: string;
  preference_prompt: string;
  interval_minutes: IntervalMinutes;
  context_profile_id?: string | null;
  fetch_mode?: FetchMode;
  css_selector?: string | null;
}

export interface MonitorPatchPayload {
  url?: string;
  display_name?: string;
  preference_prompt?: string;
  interval_minutes?: IntervalMinutes;
  context_profile_id?: string | null;
  fetch_mode?: FetchMode;
  css_selector?: string | null;
}

export interface QueuedRunResponse {
  run_id: string;
  status: "queued";
}

export interface CheckRun {
  id: string;
  status: RunStatus;
  triggered_by: "schedule" | "manual" | "retry";
  started_at: string | null;
  finished_at: string | null;
  error_code: string | null;
  error_message: string | null;
  http_status: number | null;
  snapshot_id: string | null;
  change_event_id: string | null;
  created_at: string;
}

export interface SnapshotSummary {
  id: string;
  version: number;
  content_sha256: string;
  fetched_at: string;
}

export interface SnapshotContent {
  id: string;
  monitor_id: string;
  version: number;
  fetched_at: string;
  content_text: string;
  content_chars: number;
}

export interface ChangeSnapshot {
  id: string;
  version: number;
  content: string;
  fetched_at: string;
}

export interface SupportingQuote {
  quote: string;
  source_excerpt: string;
}

export interface ChangeSummary {
  id: string;
  monitor_id: string;
  monitor_name: string;
  new_snapshot_id: string;
  verdict: Verdict | null;
  relevance_score: number | null;
  headline: string | null;
  summary: string | null;
  supporting_quotes: SupportingQuote[];
  llm_status: LLMStatus;
  is_read: boolean;
  created_at: string;
}

export interface ChangeDetail extends ChangeSummary {
  monitor_url: string;
  reasoning: string | null;
  llm_error: string | null;
  diff_unified: string;
  old_snapshot: ChangeSnapshot | null;
  new_snapshot: ChangeSnapshot;
}

export interface ReadResult {
  id: string;
  is_read: boolean;
}

export interface UpdatedCountResponse {
  updated_count: number;
}

export interface AnalysisRetryResponse {
  run_id: string;
  change_event_id: string;
  llm_status: "pending";
}

export interface NotificationSettings {
  email_enabled: boolean;
  webhook_url: string | null;
  email_provider_configured: boolean;
}

export interface NotificationSettingsPatch {
  email_enabled?: boolean;
  webhook_url?: string | null;
}

export interface JobsDemoState {
  show_swe_role: boolean;
  show_senior_role: boolean;
  close_junior_role: boolean;
}

export interface ProductDemoState {
  price_tier: PriceTier;
  in_stock: boolean;
}

export interface DemoStateResponse<T = JobsDemoState | ProductDemoState> {
  target: DemoTarget;
  state: T;
  url: string;
  plain_text_preview: string;
  updated_at: string;
  demo_enabled: boolean;
}

export type DemoUpdatePayload =
  | { preset: "baseline" | "updated" | "promo" }
  | { toggles: Partial<JobsDemoState> | Partial<ProductDemoState> };
