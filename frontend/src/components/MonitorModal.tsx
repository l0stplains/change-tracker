import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Briefcase, ChevronRight, Loader2, PackageCheck, Tag, X } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { deriveDisplayName, formatNumber, isValidHttpUrl, normalizeUserUrl } from "../lib/format";
import { useDialogFocusTrap } from "../lib/useDialogFocusTrap";
import type { ContextProfile, FetchMode, IntervalMinutes, Monitor } from "../lib/types";

interface MonitorModalProps {
  open: boolean;
  monitor?: Monitor | null;
  profiles: ContextProfile[];
  onClose: () => void;
  onSaved: (monitor: Monitor, isNew: boolean) => void;
}

const MAX_PREFERENCE_CHARS = 5000;

const STEP_LABELS: { step: 1 | 2 | 3; label: string }[] = [
  { step: 1, label: "Page" },
  { step: 2, label: "What to watch" },
  { step: 3, label: "Schedule" },
];

const STARTER_TILES = [
  {
    label: "Job opening",
    hint: "Matching roles",
    icon: Briefcase,
    prompt:
      "Alert me when a new matching role opens that fits my experience and skills. Mark senior-only roles as less relevant and closed roles as info.",
  },
  {
    label: "Price drop",
    hint: "Deals & promos",
    icon: Tag,
    prompt:
      "Alert me when the price drops below my target amount or a limited promo starts.",
  },
  {
    label: "Back in stock",
    hint: "Availability",
    icon: PackageCheck,
    prompt: "Alert me as soon as this item changes from out of stock to available.",
  },
] as const;

const INTERVAL_OPTIONS: { value: IntervalMinutes; label: string }[] = [
  { value: 15, label: "Every 15m" },
  { value: 60, label: "Hourly" },
  { value: 360, label: "Every 6h" },
  { value: 1440, label: "Daily" },
];

const FETCH_MODE_OPTIONS: { value: FetchMode; label: string; helper: string }[] = [
  {
    value: "auto",
    label: "Auto (recommended)",
    helper: "Fast check first, switches to rendered browser if needed.",
  },
  {
    value: "http",
    label: "Standard HTTP",
    helper: "Fastest for simple static pages.",
  },
  {
    value: "browser",
    label: "Rendered browser",
    helper: "Loads JavaScript for dynamic or protected pages.",
  },
];

function isUrlValidationError(err: ApiError): boolean {
  if (err.status !== 422 && err.status !== 400) return false;
  const combined = `${err.code} ${err.message} ${JSON.stringify(err.details ?? "")}`.toLowerCase();
  return (
    combined.includes("url") ||
    combined.includes("host") ||
    combined.includes("scheme") ||
    combined.includes("domain") ||
    combined.includes("private") ||
    combined.includes("unreachable")
  );
}

export function MonitorModal({
  open,
  monitor,
  profiles,
  onClose,
  onSaved,
}: MonitorModalProps) {
  const isEditing = Boolean(monitor);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [url, setUrl] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [preferencePrompt, setPreferencePrompt] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState<IntervalMinutes>(60);
  const [contextProfileId, setContextProfileId] = useState<string>("");
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false);
  const [cssSelector, setCssSelector] = useState("");
  const [fetchMode, setFetchMode] = useState<FetchMode>("auto");

  const [promptFlash, setPromptFlash] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useDialogFocusTrap(open, dialogRef, onClose, saving);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setUrl(monitor?.url ?? "");
    setDisplayName(monitor?.display_name ?? "");
    setPreferencePrompt(monitor?.preference_prompt ?? "");
    setIntervalMinutes(monitor?.interval_minutes ?? 60);
    setContextProfileId(monitor?.context_profile_id ?? "");
    setCssSelector(monitor?.css_selector ?? "");
    setFetchMode(monitor?.fetch_mode ?? "auto");
    setMoreOptionsOpen(
      Boolean(monitor?.css_selector || (monitor && monitor.fetch_mode !== "auto"))
    );
    setUrlError(null);
    setPromptError(null);
    setFormError(null);
  }, [open, monitor]);

  if (!open) return null;

  const clearErrors = () => {
    setUrlError(null);
    setPromptError(null);
    setFormError(null);
  };

  const navigateToStep = (nextStep: 1 | 2 | 3) => {
    clearErrors();
    setStep(nextStep);
  };

  const validateStepOne = (rawValue?: string): string | null => {
    const normalized = normalizeUserUrl(rawValue ?? url);
    if (normalized !== url) {
      setUrl(normalized);
    }
    if (!normalized || !isValidHttpUrl(normalized)) {
      setUrlError("Enter a webpage address like company.com/careers or https://company.com.");
      return null;
    }
    setUrlError(null);
    return normalized;
  };

  const validateStepTwo = (): boolean => {
    const trimmed = preferencePrompt.trim();
    if (!trimmed) {
      setPromptError("Tell us what change you care about so we know what to highlight.");
      return false;
    }
    if (trimmed.length > MAX_PREFERENCE_CHARS) {
      setPromptError(`Keep your instructions under ${formatNumber(MAX_PREFERENCE_CHARS)} characters.`);
      return false;
    }
    setPromptError(null);
    return true;
  };

  const applyStarterTile = (template: string) => {
    setPreferencePrompt(template);
    setPromptError(null);
    setFormError(null);
    setPromptFlash(true);
    window.setTimeout(() => setPromptFlash(false), 600);
  };

  const handleContinue = () => {
    setFormError(null);
    if (step === 1) {
      if (validateStepOne()) navigateToStep(2);
      return;
    }
    if (step === 2) {
      if (validateStepTwo()) navigateToStep(3);
    }
  };

  const handleEditJump = (targetStep: 1 | 2 | 3) => {
    if (!isEditing || saving || targetStep === step) return;
    if (step === 1 && url.trim()) {
      const normalized = normalizeUserUrl(url);
      if (normalized !== url) setUrl(normalized);
    }
    navigateToStep(targetStep);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (step < 3) {
      handleContinue();
      return;
    }

    const normalizedUrl = validateStepOne();
    if (!normalizedUrl) {
      setStep(1);
      return;
    }
    if (!validateStepTwo()) {
      setStep(2);
      return;
    }

    setSaving(true);
    setFormError(null);

    const resolvedName = displayName.trim() || deriveDisplayName(normalizedUrl);
    const trimmedSelector = cssSelector.trim();

    try {
      const saved = monitor
        ? await api.monitors.update(monitor.id, {
            url: normalizedUrl,
            display_name: resolvedName,
            preference_prompt: preferencePrompt.trim(),
            interval_minutes: intervalMinutes,
            context_profile_id: contextProfileId || null,
            fetch_mode: fetchMode,
            css_selector: trimmedSelector || null,
          })
        : await api.monitors.create({
            url: normalizedUrl,
            display_name: resolvedName,
            preference_prompt: preferencePrompt.trim(),
            interval_minutes: intervalMinutes,
            context_profile_id: contextProfileId || null,
            fetch_mode: fetchMode,
            css_selector: trimmedSelector || null,
          });

      if (!monitor) {
        // Trigger an automatic initial snapshot capture best-effort so new pages do not sit empty
        void api.monitors.checkNow(saved.id).catch(() => {});
      }

      onSaved(saved, !monitor);
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        if (isUrlValidationError(err)) {
          setUrlError(err.message);
          setFormError(null);
          setStep(1);
        } else {
          setFormError(err.message);
        }
      } else {
        setFormError("Could not save right now. Please try again.");
      }
    } finally {
      setSaving(false);
    }
  };

  const stepHeading =
    step === 1
      ? isEditing
        ? "Edit watched page"
        : "Which page should we watch?"
      : step === 2
        ? "What should I look out for?"
        : "How often should we check?";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--scrim)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="monitor-modal-title"
      onClick={() => !saving && onClose()}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="animate-modal flex max-h-[92vh] w-full max-w-[480px] flex-col overflow-hidden rounded-2xl border border-[#E6E8EC] bg-white focus:outline-none"
        style={{ boxShadow: "var(--shadow-overlay)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Progress Header */}
        <div className="shrink-0 px-6 pt-5 pb-4">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12.5px] font-semibold text-[#717A8C]">
              Step {step} of 3
            </span>
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              aria-label="Close modal"
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-full text-[#717A8C] transition-colors hover:bg-[#EFF1F5] hover:text-[#111318] sm:min-h-[32px] sm:min-w-[32px]"
            >
              <X className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>

          {/* 3-segment progress bar (directly clickable in Edit mode) */}
          {isEditing ? (
            <div className="mt-2.5 grid grid-cols-3 gap-1.5" role="navigation" aria-label="Edit steps">
              {STEP_LABELS.map((item) => {
                const active = item.step === step;
                const completed = item.step <= step;
                return (
                  <button
                    key={item.step}
                    type="button"
                    disabled={saving}
                    onClick={() => handleEditJump(item.step)}
                    aria-current={active ? "step" : undefined}
                    className="group flex min-h-[40px] flex-col justify-center gap-1.5 rounded-lg py-1 text-left transition-colors focus-visible:outline-2 sm:min-h-[32px]"
                  >
                    <span
                      className={`block h-1 w-full rounded-full transition-colors duration-200 ${
                        completed
                          ? "bg-[#0055FF]"
                          : "bg-[#E6E8EC] group-hover:bg-[#CFD4DC]"
                      }`}
                    />
                    <span
                      className={`truncate text-[11.5px] font-semibold transition-colors ${
                        active
                          ? "text-[#111318]"
                          : "text-[#717A8C] group-hover:text-[#111318]"
                      }`}
                    >
                      {item.step}. {item.label}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="mt-3 grid grid-cols-3 gap-1.5" aria-hidden="true">
              {([1, 2, 3] as const).map((idx) => (
                <div
                  key={idx}
                  className={`h-1 rounded-full transition-colors duration-200 ${
                    idx <= step ? "bg-[#0055FF]" : "bg-[#E6E8EC]"
                  }`}
                />
              ))}
            </div>
          )}

          <h2
            id="monitor-modal-title"
            className="mt-4 text-[20px] font-bold leading-[1.28] tracking-[-0.025em] text-[#111318]"
          >
            {stepHeading}
          </h2>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
          <div className="flex-1 space-y-5 overflow-y-auto px-6 pb-6">
            {formError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FEF5F5] px-4 py-3 text-[13.5px] font-medium text-[#B42318]"
              >
                {formError}
              </div>
            )}

            {step === 1 && (
              <>
                <div>
                  <label htmlFor="monitor-url" className="mb-1.5 block type-label">
                    Webpage link
                  </label>
                  <input
                    id="monitor-url"
                    type="url"
                    autoFocus
                    required
                    value={url}
                    onChange={(e) => {
                      setUrl(e.target.value);
                      if (urlError) setUrlError(null);
                      if (formError) setFormError(null);
                    }}
                    onBlur={() => {
                      if (url.trim()) {
                        const normalized = normalizeUserUrl(url);
                        if (normalized !== url) {
                          setUrl(normalized);
                        }
                      }
                    }}
                    placeholder="company.com/careers"
                    aria-invalid={Boolean(urlError)}
                    className="field-input type-mono"
                  />
                  {urlError ? (
                    <p className="mt-1.5 text-[12.5px] font-medium text-[#B42318]">
                      {urlError}
                    </p>
                  ) : (
                    <p className="mt-1.5 text-[12.5px] text-[#717A8C]">
                      Paste a link or domain name. We&apos;ll add https:// automatically.
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="monitor-name" className="mb-1.5 block type-label">
                    Friendly name{" "}
                    <span className="font-normal text-[#717A8C]">(optional)</span>
                  </label>
                  <input
                    id="monitor-name"
                    type="text"
                    maxLength={160}
                    value={displayName}
                    onChange={(e) => {
                      setDisplayName(e.target.value);
                      if (formError) setFormError(null);
                    }}
                    placeholder="e.g. Acme Careers"
                    className="field-input"
                  />
                  <p className="mt-1.5 text-[12.5px] text-[#717A8C]">
                    Leave blank and we&apos;ll name it automatically from the link.
                  </p>
                </div>
              </>
            )}

            {step === 2 && (
              <>
                <div>
                  <div className="mb-2 text-[12.5px] font-semibold text-[#717A8C]">
                    Quick starters
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {STARTER_TILES.map((tile) => {
                      const Icon = tile.icon;
                      return (
                        <button
                          key={tile.label}
                          type="button"
                          onClick={() => applyStarterTile(tile.prompt)}
                          className="flex min-h-[44px] flex-row items-center gap-3 rounded-xl border border-[#E6E8EC] bg-[#F6F7F9] p-3 text-left transition-colors hover:border-[#CFD4DC] hover:bg-[#EFF1F5] sm:flex-col sm:items-start sm:gap-1.5"
                        >
                          <Icon
                            className="h-4 w-4 shrink-0 text-[#111318]"
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          <div>
                            <div className="text-[13px] font-semibold leading-tight text-[#111318]">
                              {tile.label}
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-[#717A8C]">
                              {tile.hint}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label htmlFor="monitor-preference" className="mb-1.5 block type-label">
                    Tell us in plain language
                  </label>
                  <textarea
                    id="monitor-preference"
                    rows={4}
                    autoFocus
                    required
                    maxLength={MAX_PREFERENCE_CHARS}
                    value={preferencePrompt}
                    onChange={(e) => {
                      setPreferencePrompt(e.target.value);
                      if (promptError) setPromptError(null);
                      if (formError) setFormError(null);
                    }}
                    placeholder="e.g. Let me know when a remote Python role for fresh graduates opens"
                    aria-invalid={Boolean(promptError)}
                    className={`field-input resize-y ${promptFlash ? "field-input-flash" : ""}`}
                  />
                  <div className="mt-1.5 flex items-start justify-between gap-3">
                    {promptError ? (
                      <p className="text-[12.5px] font-medium text-[#B42318]">{promptError}</p>
                    ) : (
                      <p className="text-[12.5px] text-[#717A8C]">
                        Write in English or Indonesian. Summaries automatically match your language.
                      </p>
                    )}
                    {preferencePrompt.length > 4000 && (
                      <span className="shrink-0 text-[12px] font-medium text-[#717A8C] tabular-nums">
                        {formatNumber(preferencePrompt.length)} / {formatNumber(MAX_PREFERENCE_CHARS)}
                      </span>
                    )}
                  </div>
                </div>
              </>
            )}

            {step === 3 && (
              <>
                <div>
                  <span className="mb-2.5 block type-label">Check frequency</span>
                  <div
                    role="radiogroup"
                    aria-label="Check frequency"
                    className="grid grid-cols-2 gap-2 sm:grid-cols-4"
                  >
                    {INTERVAL_OPTIONS.map((option) => {
                      const selected = intervalMinutes === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => setIntervalMinutes(option.value)}
                          className={`min-h-[40px] rounded-full border px-3 py-2 text-[13px] font-semibold transition-colors sm:min-h-[36px] ${
                            selected
                              ? "border-[#111318] bg-[#111318] text-white"
                              : "border-[#E6E8EC] bg-white text-[#525866] hover:border-[#CFD4DC] hover:text-[#111318]"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {profiles.length > 0 ? (
                  <div>
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <label htmlFor="monitor-profile" className="type-label">
                        Personal profile{" "}
                        <span className="font-normal text-[#717A8C]">(optional)</span>
                      </label>
                      <Link
                        to="/profiles"
                        onClick={onClose}
                        className="text-[12.5px] font-semibold text-[#0055FF] hover:underline"
                      >
                        Manage
                      </Link>
                    </div>
                    <select
                      id="monitor-profile"
                      value={contextProfileId}
                      onChange={(e) => setContextProfileId(e.target.value)}
                      className="field-input"
                    >
                      <option value="">None</option>
                      {profiles.map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {profile.name}
                          {profile.has_cv && profile.cv_filename
                            ? ` (${profile.cv_filename})`
                            : ""}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1.5 text-[12.5px] text-[#717A8C]">
                      Updates will be judged against your background notes or CV.
                    </p>
                  </div>
                ) : (
                  <p className="rounded-xl bg-[#F6F7F9] px-4 py-3 text-[13px] text-[#525866]">
                    Want updates matched against your CV or notes?{" "}
                    <Link
                      to="/profiles"
                      onClick={onClose}
                      className="font-semibold text-[#0055FF] hover:underline"
                    >
                      Set up My Profile
                    </Link>{" "}
                    anytime.
                  </p>
                )}

                {/* Collapsed More options disclosure */}
                <div className="border-t border-[#E6E8EC] pt-4">
                  <button
                    type="button"
                    onClick={() => setMoreOptionsOpen((prev) => !prev)}
                    aria-expanded={moreOptionsOpen}
                    className="inline-flex min-h-[40px] items-center gap-1.5 text-[13px] font-semibold text-[#525866] transition-colors hover:text-[#111318] sm:min-h-0"
                  >
                    <ChevronRight
                      className={`h-4 w-4 transition-transform duration-150 ${
                        moreOptionsOpen ? "rotate-90" : ""
                      }`}
                      strokeWidth={2}
                    />
                    <span>More options</span>
                  </button>

                  {moreOptionsOpen && (
                    <div className="mt-4 space-y-4">
                      <div>
                        <label htmlFor="monitor-selector" className="mb-1.5 block type-label">
                          Page section (CSS selector){" "}
                          <span className="font-normal text-[#717A8C]">(optional)</span>
                        </label>
                        <input
                          id="monitor-selector"
                          type="text"
                          value={cssSelector}
                          onChange={(e) => setCssSelector(e.target.value)}
                          placeholder="main, #job-listings"
                          className="field-input type-mono"
                        />
                        <p className="mt-1 text-[12px] text-[#717A8C]">
                          Leave blank to watch the main readable content on the page.
                        </p>
                      </div>

                      <div>
                        <span className="mb-2 block type-label">Fetch mode</span>
                        <div className="space-y-2" role="radiogroup" aria-label="Fetch mode">
                          {FETCH_MODE_OPTIONS.map((opt) => {
                            const selected = fetchMode === opt.value;
                            return (
                              <label
                                key={opt.value}
                                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border px-3.5 py-2.5 transition-colors ${
                                  selected
                                    ? "border-[#0055FF] bg-[#EEF4FF]"
                                    : "border-[#E6E8EC] bg-white hover:bg-[#F6F7F9]"
                                }`}
                              >
                                <input
                                  type="radio"
                                  name="fetch_mode"
                                  value={opt.value}
                                  checked={selected}
                                  onChange={() => setFetchMode(opt.value)}
                                  className="mt-1 accent-[#0055FF]"
                                />
                                <div>
                                  <div className="text-[13px] font-semibold text-[#111318]">
                                    {opt.label}
                                  </div>
                                  <div className="text-[12px] text-[#525866]">{opt.helper}</div>
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Pinned Footer */}
          <div className="shrink-0 flex items-center justify-between gap-2 border-t border-[#E6E8EC] bg-white px-6 py-4">
            {step === 1 ? (
              <>
                <button
                  key="step-1-cancel"
                  type="button"
                  className="btn-ghost min-h-[40px] sm:min-h-[34px]"
                  onClick={onClose}
                  disabled={saving}
                >
                  Cancel
                </button>
                <button
                  key="step-continue"
                  type="button"
                  className="btn-primary min-h-[42px] whitespace-nowrap sm:min-h-[38px]"
                  onClick={handleContinue}
                  disabled={saving}
                >
                  Continue
                </button>
              </>
            ) : step === 2 ? (
              <>
                <button
                  key="step-2-back"
                  type="button"
                  className="btn-ghost min-h-[40px] sm:min-h-[34px]"
                  onClick={() => navigateToStep(1)}
                  disabled={saving}
                >
                  Back
                </button>
                <button
                  key="step-continue"
                  type="button"
                  className="btn-primary min-h-[42px] whitespace-nowrap sm:min-h-[38px]"
                  onClick={handleContinue}
                  disabled={saving}
                >
                  Continue
                </button>
              </>
            ) : (
              <>
                <button
                  key="step-3-back"
                  type="button"
                  className="btn-ghost min-h-[40px] sm:min-h-[34px]"
                  onClick={() => navigateToStep(2)}
                  disabled={saving}
                >
                  Back
                </button>
                <button
                  key="step-submit"
                  type="submit"
                  className="btn-primary min-h-[42px] whitespace-nowrap sm:min-h-[38px]"
                  disabled={saving}
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />}
                  <span>{isEditing ? "Save changes" : "Start watching"}</span>
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
