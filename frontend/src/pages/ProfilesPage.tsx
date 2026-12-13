import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, ApiError } from "../lib/api";
import { formatNumber } from "../lib/format";
import type { ContextProfile, Monitor } from "../lib/types";
import { ConfirmModal } from "../components/ConfirmModal";
import { SkeletonRows } from "../components/SkeletonRows";
import { useToast } from "../components/Toast";

const MAX_PDF_BYTES = 5 * 1024 * 1024;

export function ProfilesPage() {
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [profiles, setProfiles] = useState<ContextProfile[]>([]);
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<ContextProfile | null>(null);
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [previewExpanded, setPreviewExpanded] = useState(false);

  const [savedPreviewsExpanded, setSavedPreviewsExpanded] = useState<Record<string, boolean>>({});
  const [assigningKey, setAssigningKey] = useState<Record<string, boolean>>({});

  const [nameError, setNameError] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploadingPdfName, setUploadingPdfName] = useState<string | null>(null);
  const [removingPdf, setRemovingPdf] = useState(false);

  const [deletingProfile, setDeletingProfile] = useState<ContextProfile | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const loadProfilesAndMonitors = useCallback(async () => {
    setLoadError(null);
    try {
      const [profRes, monRes] = await Promise.all([
        api.profiles.list(),
        api.monitors.list({ limit: 100 }).catch(() => ({ items: [] as Monitor[], next_cursor: null })),
      ]);
      setProfiles(profRes.items);
      setMonitors(monRes.items);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : "Could not load your profile.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfilesAndMonitors();
  }, [loadProfilesAndMonitors]);

  const openNewEditor = () => {
    setEditingProfile(null);
    setName("");
    setSummary("");
    setPendingFile(null);
    setPreviewExpanded(false);
    setNameError(null);
    setPdfError(null);
    setEditorError(null);
    setEditorOpen(true);
  };

  const openEditEditor = async (profile: ContextProfile) => {
    setName(profile.name);
    setSummary(profile.summary);
    setPendingFile(null);
    setPreviewExpanded(false);
    setNameError(null);
    setPdfError(null);
    setEditorError(null);
    setEditingProfile(profile);
    setEditorOpen(true);

    try {
      const full = await api.profiles.get(profile.id);
      setEditingProfile(full);
    } catch {
      // Keep list copy if detail fetch fails
    }
  };

  const closeEditor = () => {
    if (saving || uploadingPdfName) return;
    setEditorOpen(false);
    setEditingProfile(null);
    setPendingFile(null);
    setPreviewExpanded(false);
    setPdfError(null);
    setEditorError(null);
  };

  const handleFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setPdfError(null);

    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setPdfError("Choose a PDF file (.pdf) up to 5 MB.");
      return;
    }

    if (file.size > MAX_PDF_BYTES) {
      setPdfError(
        `${file.name} is larger than 5 MB. Upload a smaller PDF or paste your notes into About me.`
      );
      return;
    }

    if (editingProfile) {
      setUploadingPdfName(file.name);
      try {
        const res = await api.profiles.uploadCv(editingProfile.id, file);
        const updatedProfile: ContextProfile = {
          ...res.profile,
          extracted_text_preview: res.extracted_text_preview,
        };
        setEditingProfile(updatedProfile);
        setPreviewExpanded(true);
        setProfiles((prev) =>
          prev.map((p) => (p.id === updatedProfile.id ? updatedProfile : p))
        );
        notify(`Extracted text from ${file.name}.`, "success");
      } catch (err) {
        if (
          err instanceof ApiError &&
          (err.status === 422 || err.status === 415 || err.status === 413)
        ) {
          setPdfError(
            `Could not read text from ${file.name}. Upload a text-based PDF (under 5 MB) or paste your details into About me.`
          );
        } else {
          setPdfError(
            err instanceof ApiError
              ? err.message
              : `Could not read text from ${file.name}. Try another text-based PDF under 5 MB.`
          );
        }
      } finally {
        setUploadingPdfName(null);
      }
    } else {
      setPendingFile(file);
    }
  };

  const handleRemovePdf = async () => {
    if (!editingProfile) {
      setPendingFile(null);
      return;
    }
    setRemovingPdf(true);
    setPdfError(null);
    try {
      const updated = await api.profiles.removeCv(editingProfile.id);
      setEditingProfile(updated);
      setPreviewExpanded(false);
      setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      notify("Removed CV from profile.");
    } catch (err) {
      setPdfError(err instanceof ApiError ? err.message : "Could not remove CV right now.");
    } finally {
      setRemovingPdf(false);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError("Give this profile a short name so you can pick it when watching pages.");
      return;
    }
    setNameError(null);
    setEditorError(null);
    setSaving(true);

    try {
      let saved: ContextProfile;
      if (editingProfile) {
        saved = await api.profiles.update(editingProfile.id, {
          name: trimmedName,
          summary: summary.trim(),
        });
      } else {
        saved = await api.profiles.create({
          name: trimmedName,
          summary: summary.trim(),
        });
      }

      if (pendingFile) {
        setUploadingPdfName(pendingFile.name);
        try {
          const uploadRes = await api.profiles.uploadCv(saved.id, pendingFile);
          saved = {
            ...uploadRes.profile,
            extracted_text_preview: uploadRes.extracted_text_preview,
          };
          setPendingFile(null);
        } catch {
          setEditingProfile(saved);
          setProfiles((prev) => [saved, ...prev.filter((p) => p.id !== saved.id)]);
          setPdfError(
            `Profile saved, but could not read text from ${pendingFile.name}. Try a text-based PDF under 5 MB.`
          );
          setPendingFile(null);
          return;
        } finally {
          setUploadingPdfName(null);
        }
      }

      setProfiles((prev) => {
        const exists = prev.some((p) => p.id === saved.id);
        return exists
          ? prev.map((p) => (p.id === saved.id ? saved : p))
          : [saved, ...prev];
      });
      notify(editingProfile ? `Saved ${saved.name}.` : `Created ${saved.name}.`, "success");
      setEditorOpen(false);
      setEditingProfile(null);
      setPreviewExpanded(false);
    } catch (err) {
      setEditorError(
        err instanceof ApiError ? err.message : "Could not save right now. Please try again."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMonitorAssignment = async (profile: ContextProfile, monitor: Monitor) => {
    const key = `${profile.id}:${monitor.id}`;
    const isAttached = monitor.context_profile_id === profile.id;
    const nextProfileId = isAttached ? null : profile.id;

    setAssigningKey((prev) => ({ ...prev, [key]: true }));
    try {
      const updated = await api.monitors.update(monitor.id, {
        context_profile_id: nextProfileId,
      });

      const nextMonitors = monitors.map((m) => (m.id === updated.id ? updated : m));
      setMonitors(nextMonitors);

      // Recompute profile monitor counts cleanly from updated monitors list
      setProfiles((prev) =>
        prev.map((p) => ({
          ...p,
          monitor_count: nextMonitors.filter((m) => m.context_profile_id === p.id).length,
        }))
      );

      notify(
        nextProfileId
          ? `Applied ${profile.name} to ${monitor.display_name}.`
          : `Removed ${profile.name} from ${monitor.display_name}.`,
        "success"
      );
    } catch (err) {
      notify(
        err instanceof ApiError ? err.message : "Could not update watched page right now.",
        "error"
      );
    } finally {
      setAssigningKey((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingProfile) return;
    setDeleteBusy(true);
    try {
      const deletedId = deletingProfile.id;
      await api.profiles.delete(deletedId);
      setProfiles((prev) => prev.filter((p) => p.id !== deletedId));
      setMonitors((prev) =>
        prev.map((m) =>
          m.context_profile_id === deletedId
            ? { ...m, context_profile_id: null, context_profile_name: null }
            : m
        )
      );
      if (editingProfile?.id === deletedId) {
        setEditorOpen(false);
        setEditingProfile(null);
      }
      notify(`Deleted ${deletingProfile.name}.`);
      setDeletingProfile(null);
    } catch (err) {
      notify(
        err instanceof ApiError ? err.message : "Could not delete this profile.",
        "error"
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  const visibleProfiles =
    editorOpen && editingProfile
      ? profiles.filter((p) => p.id !== editingProfile.id)
      : profiles;

  return (
    <div className="mx-auto max-w-[660px] px-5 py-8 sm:py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-[460px]">
          <h1 className="type-display">My Profile</h1>
          <p className="mt-1.5 text-[14.5px] leading-[1.55] text-[#525866]">
            Share a quick note or your CV once so updates are judged against your actual
            background.
          </p>
        </div>

        {!editorOpen && !loading && profiles.length > 0 && (
          <button
            type="button"
            className="btn-secondary min-h-[42px] shrink-0 sm:min-h-[38px]"
            onClick={openNewEditor}
          >
            <Plus className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
            <span>Add profile</span>
          </button>
        )}
      </header>

      {/* Focused Profile Editor */}
      {editorOpen && (
        <section
          aria-label={editingProfile ? "Edit profile" : "Create profile"}
          className="mt-7 rounded-2xl border border-[#E6E8EC] bg-white p-6"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[18px] font-bold tracking-[-0.02em] text-[#111318]">
              {editingProfile ? "Edit profile" : "Create a profile"}
            </h2>
            <button
              type="button"
              onClick={closeEditor}
              aria-label="Close editor"
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-full text-[#717A8C] transition-colors hover:bg-[#EFF1F5] hover:text-[#111318] sm:min-h-[32px] sm:min-w-[32px]"
            >
              <X className="h-4 w-4" strokeWidth={2} />
            </button>
          </div>

          <form onSubmit={handleSave} className="mt-5 space-y-5" noValidate>
            {editorError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FEF5F5] px-4 py-3 text-[13.5px] font-medium text-[#B42318]"
              >
                {editorError}
              </div>
            )}

            <div>
              <label htmlFor="profile-name" className="mb-1.5 block type-label">
                Name
              </label>
              <input
                id="profile-name"
                type="text"
                autoFocus
                required
                maxLength={120}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) setNameError(null);
                }}
                placeholder="e.g. Fresh Grad Backend"
                aria-invalid={Boolean(nameError)}
                className="field-input"
              />
              {nameError && (
                <p className="mt-1.5 text-[12.5px] font-medium text-[#B42318]">{nameError}</p>
              )}
            </div>

            <div>
              <label htmlFor="profile-summary" className="mb-1.5 block type-label">
                About me
              </label>
              <textarea
                id="profile-summary"
                rows={4}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="e.g. Fresh computer science graduate, 0 years work experience, Python/FastAPI projects, looking for remote backend roles."
                className="field-input resize-y"
              />
            </div>

            <div>
              <span className="mb-1.5 block type-label">
                CV (PDF) <span className="font-normal text-[#717A8C]">(optional)</span>
              </span>

              <input
                ref={fileInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={handleFileSelected}
                className="sr-only"
                aria-label="Upload CV PDF file"
              />

              {uploadingPdfName ? (
                <div className="flex items-center gap-2.5 rounded-xl bg-[#F6F7F9] px-4 py-4 text-[13.5px] font-medium text-[#525866]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#0055FF]" strokeWidth={2.2} />
                  <span>Reading text from {uploadingPdfName}...</span>
                </div>
              ) : editingProfile?.has_cv ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E6E8EC] bg-[#F6F7F9] px-4 py-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <FileText
                        className="h-4 w-4 shrink-0 text-[#525866]"
                        strokeWidth={1.9}
                      />
                      <span className="truncate text-[13.5px] font-semibold text-[#111318]">
                        {editingProfile.cv_filename || "CV.pdf"}
                      </span>
                      <span className="shrink-0 whitespace-nowrap text-[12px] text-[#717A8C]">
                        · {formatNumber(editingProfile.extracted_char_count)} chars
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="btn-ghost min-h-[36px] px-2.5 py-1 text-[12.5px] sm:min-h-[30px]"
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemovePdf()}
                        disabled={removingPdf}
                        className="btn-ghost min-h-[36px] px-2.5 py-1 text-[12.5px] text-[#D92D20] hover:bg-[#FEF5F5] hover:text-[#D92D20] sm:min-h-[30px]"
                      >
                        {removingPdf ? "Removing..." : "Remove"}
                      </button>
                    </div>
                  </div>

                  {editingProfile.extracted_text_preview && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setPreviewExpanded((prev) => !prev)}
                        aria-expanded={previewExpanded}
                        className="inline-flex min-h-[36px] items-center gap-1.5 text-[12.5px] font-semibold text-[#525866] hover:text-[#111318] sm:min-h-0"
                      >
                        {previewExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" strokeWidth={2} />
                        )}
                        <span>
                          {previewExpanded
                            ? "Hide extracted CV text"
                            : "Preview extracted CV text"}
                        </span>
                      </button>
                      {previewExpanded && (
                        <div className="mt-2 rounded-xl bg-[#F6F7F9] p-4">
                          <pre className="m-0 max-h-[220px] overflow-y-auto whitespace-pre-wrap break-words font-sans text-[13px] leading-[1.6] text-[#333A45]">
                            {editingProfile.extracted_text_preview}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : pendingFile ? (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E6E8EC] bg-[#F6F7F9] px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <FileText
                      className="h-4 w-4 shrink-0 text-[#0055FF]"
                      strokeWidth={1.9}
                    />
                    <span className="truncate text-[13.5px] font-semibold text-[#111318]">
                      {pendingFile.name}
                    </span>
                    <span className="shrink-0 text-[12px] text-[#717A8C]">
                      Ready to extract on save
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingFile(null)}
                    className="btn-ghost min-h-[36px] px-2.5 py-1 text-[12.5px] sm:min-h-[30px]"
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex min-h-[56px] w-full items-center gap-3.5 rounded-xl border border-dashed border-[#CFD4DC] bg-[#F6F7F9]/60 px-4 py-4 text-left transition-colors hover:border-[#0055FF] hover:bg-[#F6F7F9]"
                >
                  <Upload className="h-4 w-4 shrink-0 text-[#525866]" strokeWidth={2} />
                  <div>
                    <div className="text-[13.5px] font-semibold text-[#111318]">
                      Upload CV (PDF)
                    </div>
                    <div className="mt-0.5 text-[12px] text-[#717A8C]">
                      Text-based PDF up to 5 MB.
                    </div>
                  </div>
                </button>
              )}

              {pdfError && (
                <div
                  role="alert"
                  className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#FEF5F5] px-3.5 py-2.5 text-[12.5px] font-medium text-[#B42318]"
                >
                  <span>{pdfError}</span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="font-semibold underline"
                  >
                    Choose another PDF
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#E6E8EC] pt-4">
              <button
                type="button"
                className="btn-ghost min-h-[40px] sm:min-h-[34px]"
                onClick={closeEditor}
                disabled={saving || Boolean(uploadingPdfName)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-primary min-h-[42px] sm:min-h-[38px]"
                disabled={saving || Boolean(uploadingPdfName)}
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2.2} />}
                <span>Save profile</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {loadError && (
        <div
          role="alert"
          className="mt-6 flex items-center justify-between gap-3 rounded-xl bg-[#FEF5F5] px-4 py-3 text-[13.5px] font-medium text-[#B42318]"
        >
          <span>{loadError}</span>
          <button
            type="button"
            className="btn-secondary min-h-[40px] px-3 py-1 text-[12.5px] sm:min-h-[32px]"
            onClick={() => void loadProfilesAndMonitors()}
          >
            Try again
          </button>
        </div>
      )}

      {loading ? (
        <div className="mt-6">
          <SkeletonRows count={2} label="Loading profiles" />
        </div>
      ) : profiles.length === 0 && !editorOpen ? (
        <section className="mt-8 rounded-2xl border border-[#E6E8EC] bg-[#F6F7F9]/50 px-6 py-12 text-center">
          <h2 className="text-[18px] font-bold tracking-[-0.02em] text-[#111318]">
            No profile set up yet
          </h2>
          <p className="mx-auto mt-2 max-w-sm type-body">
            Optional: add a short bio or upload your CV.pdf whenever you want updates tailored to
            your experience.
          </p>
          <div className="mt-6">
            <button
              type="button"
              className="btn-secondary min-h-[42px] sm:min-h-[38px]"
              onClick={openNewEditor}
            >
              <Plus className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
              <span>Create a profile</span>
            </button>
          </div>
        </section>
      ) : visibleProfiles.length > 0 ? (
        <div className="mt-7 divide-y divide-[#E6E8EC] border-t border-[#E6E8EC]">
          {visibleProfiles.map((profile) => {
            const isPreviewOpen = Boolean(savedPreviewsExpanded[profile.id]);
            return (
              <article key={profile.id} className="py-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                      <h2 className="text-[16px] font-bold tracking-[-0.015em] text-[#111318]">
                        {profile.name}
                      </h2>
                      <span className="text-[12.5px] font-medium text-[#717A8C]">
                        Used on {profile.monitor_count}{" "}
                        {profile.monitor_count === 1 ? "watched page" : "watched pages"}
                      </span>
                    </div>

                    {profile.summary && (
                      <p className="mt-1.5 max-w-[60ch] text-[14px] leading-[1.55] text-[#525866] line-clamp-2">
                        {profile.summary}
                      </p>
                    )}

                    {profile.has_cv && (
                      <div className="mt-2.5 space-y-2">
                        <div className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-[#F6F7F9] px-3 py-1.5 text-[12.5px] font-medium text-[#333A45]">
                          <FileText
                            className="h-3.5 w-3.5 shrink-0 text-[#717A8C]"
                            strokeWidth={1.9}
                          />
                          <span className="truncate">{profile.cv_filename || "CV.pdf"}</span>
                          <span className="shrink-0 whitespace-nowrap text-[#717A8C]">
                            · {formatNumber(profile.extracted_char_count)} chars extracted
                          </span>
                        </div>

                        {profile.extracted_text_preview && (
                          <div>
                            <button
                              type="button"
                              onClick={() =>
                                setSavedPreviewsExpanded((prev) => ({
                                  ...prev,
                                  [profile.id]: !prev[profile.id],
                                }))
                              }
                              aria-expanded={isPreviewOpen}
                              className="inline-flex min-h-[38px] items-center gap-1.5 text-[12.5px] font-semibold text-[#525866] transition-colors hover:text-[#111318] sm:min-h-0"
                            >
                              {isPreviewOpen ? (
                                <ChevronDown className="h-3.5 w-3.5" strokeWidth={2} />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" strokeWidth={2} />
                              )}
                              <span>
                                {isPreviewOpen
                                  ? "Hide extracted CV text"
                                  : "Preview extracted CV text"}
                              </span>
                            </button>

                            {isPreviewOpen && (
                              <div className="mt-2 rounded-xl border border-[#E6E8EC] bg-[#F6F7F9] p-4">
                                <pre className="m-0 max-h-[220px] overflow-y-auto whitespace-pre-wrap break-words font-sans text-[13px] leading-[1.6] text-[#333A45]">
                                  {profile.extracted_text_preview}
                                </pre>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      className="btn-ghost min-h-[40px] px-3 py-1 text-[13px] sm:min-h-[34px]"
                      onClick={() => void openEditEditor(profile)}
                    >
                      <Pencil className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      className="inline-flex h-10 w-10 items-center justify-center rounded-full text-[#717A8C] transition-colors hover:bg-[#FEF5F5] hover:text-[#D92D20] sm:h-8 sm:w-8"
                      aria-label={`Delete ${profile.name}`}
                      onClick={() => setDeletingProfile(profile)}
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Apply to watched pages */}
                {monitors.length > 0 && (
                  <div className="mt-4 rounded-xl border border-[#E6E8EC] bg-[#F6F7F9]/55 px-4 py-3.5">
                    <div className="text-[12.5px] font-semibold text-[#525866]">
                      Apply to watched pages
                    </div>
                    <div className="mt-2 divide-y divide-[#E6E8EC]">
                      {monitors.map((monitor) => {
                        const attached = monitor.context_profile_id === profile.id;
                        const busyKey = `${profile.id}:${monitor.id}`;
                        const busy = Boolean(assigningKey[busyKey]);
                        const otherProfile =
                          !attached && monitor.context_profile_name
                            ? monitor.context_profile_name
                            : null;

                        return (
                          <label
                            key={monitor.id}
                            className={`flex min-h-[42px] cursor-pointer items-center justify-between gap-3 py-2 sm:min-h-[36px] ${
                              busy ? "opacity-60" : ""
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              <input
                                type="checkbox"
                                checked={attached}
                                disabled={busy}
                                onChange={() =>
                                  void handleToggleMonitorAssignment(profile, monitor)
                                }
                                className="h-4 w-4 shrink-0 rounded accent-[#0055FF]"
                              />
                              <span className="truncate text-[13.5px] font-medium text-[#111318]">
                                {monitor.display_name}
                              </span>
                            </span>

                            <span className="shrink-0 text-[12px] text-[#717A8C]">
                              {busy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                              ) : otherProfile ? (
                                `Uses ${otherProfile}`
                              ) : attached ? (
                                "Applied"
                              ) : null}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : null}

      <ConfirmModal
        open={Boolean(deletingProfile)}
        title={`Delete "${deletingProfile?.name ?? ""}"?`}
        description={
          deletingProfile && deletingProfile.monitor_count > 0
            ? `This profile will be removed from ${deletingProfile.monitor_count} ${
                deletingProfile.monitor_count === 1 ? "watched page" : "watched pages"
              } and its extracted CV text will be permanently deleted.`
            : "This profile and any extracted CV text will be permanently removed."
        }
        confirmLabel="Delete profile"
        busy={deleteBusy}
        onCancel={() => setDeletingProfile(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
