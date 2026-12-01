import { useEffect, useState, type FormEvent } from "react";
import { Check, Loader2, LogOut, Send } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { isValidHttpUrl } from "../lib/format";
import { SkeletonRows } from "../components/SkeletonRows";

interface InlineStatus {
  tone: "success" | "error";
  message: string;
}

export function SettingsPage() {
  const { user, logout } = useAuth();

  const [loading, setLoading] = useState(true);
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [savedWebhookUrl, setSavedWebhookUrl] = useState<string>("");

  const [emailSavedNotice, setEmailSavedNotice] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [webhookStatus, setWebhookStatus] = useState<InlineStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.notifications
      .getSettings()
      .then((settings) => {
        if (!active) return;
        setEmailEnabled(settings.email_enabled);
        setWebhookUrl(settings.webhook_url ?? "");
        setSavedWebhookUrl(settings.webhook_url ?? "");
      })
      .catch((err) => {
        if (active) {
          setLoadError(
            err instanceof ApiError ? err.message : "Could not load your settings."
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleToggleEmail = async () => {
    const next = !emailEnabled;
    setEmailEnabled(next);
    setSavingEmail(true);
    setEmailSavedNotice(false);
    try {
      const updated = await api.notifications.updateSettings({ email_enabled: next });
      setEmailEnabled(updated.email_enabled);
      setEmailSavedNotice(true);
      window.setTimeout(() => setEmailSavedNotice(false), 2200);
    } catch (err) {
      setEmailEnabled(!next);
      setLoadError(
        err instanceof ApiError ? err.message : "Could not update email alerts."
      );
    } finally {
      setSavingEmail(false);
    }
  };

  const handleSaveWebhook = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = webhookUrl.trim();
    setWebhookStatus(null);

    if (trimmed && !isValidHttpUrl(trimmed)) {
      setWebhookStatus({
        tone: "error",
        message: "Enter a full webhook link starting with http:// or https://.",
      });
      return;
    }

    setSavingWebhook(true);
    try {
      const updated = await api.notifications.updateSettings({
        webhook_url: trimmed || null,
      });
      const nextUrl = updated.webhook_url ?? "";
      setWebhookUrl(nextUrl);
      setSavedWebhookUrl(nextUrl);
      setWebhookStatus({
        tone: "success",
        message: nextUrl ? "Webhook saved." : "Webhook removed.",
      });
    } catch (err) {
      setWebhookStatus({
        tone: "error",
        message:
          err instanceof ApiError
            ? err.message
            : "Could not save webhook link. Check the address and try again.",
      });
    } finally {
      setSavingWebhook(false);
    }
  };

  const handleSendTest = async () => {
    const trimmed = webhookUrl.trim();
    if (!trimmed) {
      setWebhookStatus({
        tone: "error",
        message: "Enter a webhook link before sending a test.",
      });
      return;
    }
    if (!isValidHttpUrl(trimmed)) {
      setWebhookStatus({
        tone: "error",
        message: "Enter a full webhook link starting with http:// or https://.",
      });
      return;
    }

    setSendingTest(true);
    setWebhookStatus(null);

    try {
      if (trimmed !== savedWebhookUrl) {
        const updated = await api.notifications.updateSettings({ webhook_url: trimmed });
        setSavedWebhookUrl(updated.webhook_url ?? "");
      }
      await api.notifications.sendTest("webhook");
      setWebhookStatus({
        tone: "success",
        message:
          "Test alert queued. Check your Discord channel or webhook endpoint in a few seconds.",
      });
    } catch (err) {
      setWebhookStatus({
        tone: "error",
        message:
          err instanceof ApiError && err.status !== 500
            ? `Test failed: ${err.message}`
            : "Test failed — the webhook URL returned an error. Make sure it's active and copied completely.",
      });
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <div className="mx-auto max-w-[580px] px-5 py-8 sm:py-10">
      <h1 className="type-display">Settings</h1>

      {loadError && (
        <div
          role="alert"
          className="mt-6 rounded-xl bg-[#FEF5F5] px-4 py-3 text-[13.5px] font-medium text-[#B42318]"
        >
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="mt-6">
          <SkeletonRows count={2} label="Loading settings" />
        </div>
      ) : (
        <div className="mt-8 space-y-10">
          {/* Notifications */}
          <section aria-labelledby="settings-notifications-heading">
            <h2
              id="settings-notifications-heading"
              className="text-[13px] font-semibold text-[#717A8C]"
            >
              Notifications
            </h2>

            <div className="mt-2.5 divide-y divide-[#E6E8EC] border-t border-[#E6E8EC]">
              {/* In-app updates */}
              <div className="flex items-start justify-between gap-4 py-4">
                <div>
                  <div className="text-[15px] font-semibold text-[#111318]">
                    In-app updates
                  </div>
                  <p className="mt-0.5 text-[13.5px] text-[#525866]">
                    Every spotted change is saved to your Updates feed.
                  </p>
                </div>
                <span className="shrink-0 pt-0.5 text-[13px] font-semibold text-[#008A52]">
                  Always on
                </span>
              </div>

              {/* Email alerts */}
              <div className="flex items-start justify-between gap-4 py-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold text-[#111318]">
                      Email alerts
                    </span>
                    {emailSavedNotice && (
                      <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#008A52]">
                        <Check className="h-3.5 w-3.5" strokeWidth={2.3} />
                        Saved
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[13.5px] text-[#525866]">
                    Only for Priority matches, sent to{" "}
                    <span className="font-medium text-[#111318]">{user?.email}</span>.
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={emailEnabled}
                  aria-label="Enable email alerts for Priority matches"
                  disabled={savingEmail}
                  onClick={() => void handleToggleEmail()}
                  className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center"
                >
                  <span
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                      emailEnabled ? "bg-[#0055FF]" : "bg-[#CFD4DC]"
                    }`}
                  >
                    <span
                      className={`inline-block h-4.5 w-4.5 rounded-full bg-white shadow-xs transition-transform ${
                        emailEnabled ? "translate-x-[22px]" : "translate-x-[3px]"
                      }`}
                    />
                  </span>
                </button>
              </div>

              {/* Discord / Webhook */}
              <form onSubmit={handleSaveWebhook} className="py-5">
                <label
                  htmlFor="webhook-url"
                  className="block text-[15px] font-semibold text-[#111318]"
                >
                  Discord / Webhook URL
                </label>
                <p className="mt-0.5 text-[13.5px] text-[#525866]">
                  Send Priority matches straight to a Discord channel or custom webhook.
                </p>

                <div className="mt-3.5 flex flex-col gap-2 sm:flex-row">
                  <input
                    id="webhook-url"
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => {
                      setWebhookUrl(e.target.value);
                      if (webhookStatus) setWebhookStatus(null);
                    }}
                    placeholder="https://discord.com/api/webhooks/..."
                    className="field-input type-mono flex-1"
                  />
                  <button
                    type="button"
                    className="btn-secondary shrink-0"
                    onClick={() => void handleSendTest()}
                    disabled={sendingTest || savingWebhook}
                  >
                    {sendingTest ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                        <span>Sending…</span>
                      </>
                    ) : (
                      <>
                        <Send className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                        <span>Send test</span>
                      </>
                    )}
                  </button>
                </div>

                {webhookStatus && (
                  <p
                    role="status"
                    aria-live="polite"
                    className="mt-2.5 text-[13px] font-medium"
                    style={{
                      color:
                        webhookStatus.tone === "success"
                          ? "var(--priority-bg)"
                          : "var(--error-text)",
                    }}
                  >
                    {webhookStatus.message}
                  </p>
                )}

                <div className="mt-4">
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={savingWebhook || sendingTest}
                  >
                    {savingWebhook && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />
                    )}
                    <span>Save changes</span>
                  </button>
                </div>
              </form>
            </div>
          </section>

          {/* Account */}
          <section aria-labelledby="settings-account-heading">
            <h2
              id="settings-account-heading"
              className="text-[13px] font-semibold text-[#717A8C]"
            >
              Account
            </h2>

            <div className="mt-2.5 border-t border-[#E6E8EC]">
              <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <div className="text-[12.5px] font-medium text-[#717A8C]">Signed in as</div>
                  <div className="mt-0.5 text-[14.5px] font-semibold text-[#111318]">
                    {user?.email}
                  </div>
                </div>
                <button type="button" className="btn-secondary" onClick={logout}>
                  <LogOut className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
