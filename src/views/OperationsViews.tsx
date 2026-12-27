import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { apiRequest, buildQuery } from "../lib/api";
import { formatNumber, formatTimestamp, formatUsd, shortId } from "../lib/format";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  ModalDialog,
  PageHeader,
  PermissionDeniedState,
  SectionCard,
  StatTile,
  StatusText,
} from "../components/ui";

export function AiUsageView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("ai_usage.read");
  const canWritePrompts = permissions.includes("languages.write");

  const [data, setData] = useState<{
    summary: { totalRequests: number; totalFailures: number; totalCostUsd: number };
    models: Array<{
      model: string;
      requests: number;
      failures: number;
      totalCostUsd: number;
      avgDurationMs: number;
      inputTokens: number;
      outputTokens: number;
    }>;
    prompts: Array<{
      promptId: string;
      language: "en" | "am";
      version: string;
      status: string;
      updatedBy: string;
      updatedAt: string;
    }>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [lang, setLang] = useState<"en" | "am">("en");
  const [version, setVersion] = useState("");
  const [instruction, setInstruction] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      setData(await apiRequest("/api/admin/ai-usage"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load AI usage metrics.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshKey]);

  const submitPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      await apiRequest("/api/admin/prompts", {
        method: "POST",
        body: JSON.stringify({
          language: lang,
          version: version.trim(),
          systemInstruction: instruction.trim(),
          reason: reason.trim(),
        }),
      });
      setCreateOpen(false);
      setVersion("");
      setInstruction("");
      setReason("");
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to create prompt draft.");
    } finally {
      setBusy(false);
    }
  };

  const changePromptStatus = async (promptId: string, status: "approved" | "archived") => {
    setError(null);
    try {
      await apiRequest(`/api/admin/prompts/${encodeURIComponent(promptId)}/status`, {
        method: "PUT",
        body: JSON.stringify({
          status,
          reason: `Staff transitioned prompt version to ${status}`,
        }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update prompt status.");
    }
  };

  if (!canRead) return <PermissionDeniedState permission="ai_usage.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Operations"
        description="Track Gemini model request volume, latency, token consumption, failures, estimated cost, and approved English/Amharic prompt versions."
        actions={
          canWritePrompts ? (
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setCreateOpen(true);
              }}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New prompt version
            </button>
          ) : undefined
        }
      />
      {error && <ErrorBanner message={error} onRetry={load} />}
      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : data ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatTile
              label="Total Requests"
              value={formatNumber(data.summary.totalRequests)}
              context="Logged in generationRecords"
            />
            <StatTile
              label="Failed Requests"
              value={formatNumber(data.summary.totalFailures)}
              context="Tracked for retry and refund audit"
              tone={data.summary.totalFailures > 0 ? "warning" : "default"}
            />
            <StatTile
              label="Estimated Total Cost"
              value={formatUsd(data.summary.totalCostUsd)}
              context="Aggregated across all languages & plans"
            />
          </div>

          <SectionCard title="Usage by model" padding={false}>
            {data.models.length === 0 ? (
              <EmptyState
                title="No generation records yet"
                description="Backend story generations will record model version, token counts, latency, and estimated cost here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                      <th className="py-2.5 px-5">Model</th>
                      <th className="py-2.5 px-4 text-right">Requests</th>
                      <th className="py-2.5 px-4 text-right">Failures</th>
                      <th className="py-2.5 px-4 text-right">Avg Latency</th>
                      <th className="py-2.5 px-4 text-right">Tokens (in / out)</th>
                      <th className="py-2.5 px-5 text-right">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {data.models.map((m) => (
                      <tr key={m.model} className="hover:bg-slate-50">
                        <td className="py-2.5 px-5 font-mono text-slate-900">{m.model}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">{m.requests}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">{m.failures}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">{m.avgDurationMs} ms</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                          {formatNumber(m.inputTokens)} / {formatNumber(m.outputTokens)}
                        </td>
                        <td className="py-2.5 px-5 text-right font-mono tabular-nums font-medium">
                          {formatUsd(m.totalCostUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="Prompt versions"
            description="Only one prompt version per language can be approved at a time; approving a new version archives the previous one atomically."
            padding={false}
          >
            {data.prompts.length === 0 ? (
              <EmptyState
                title="No prompt versions registered"
                description="Create versioned English and Amharic system instructions stored in promptVersions."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                      <th className="py-2.5 px-5">Prompt ID</th>
                      <th className="py-2.5 px-4">Language</th>
                      <th className="py-2.5 px-4">Version</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Updated</th>
                      <th className="py-2.5 px-5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {data.prompts.map((p) => (
                      <tr key={p.promptId} className="hover:bg-slate-50">
                        <td className="py-2.5 px-5 font-mono text-slate-900">{p.promptId}</td>
                        <td className="py-2.5 px-4 font-mono">{p.language}</td>
                        <td className="py-2.5 px-4 font-mono">{p.version}</td>
                        <td className="py-2.5 px-4">
                          <StatusText status={p.status} />
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {formatTimestamp(p.updatedAt)}
                        </td>
                        <td className="py-2.5 px-5 text-right">
                          {canWritePrompts ? (
                            <div className="inline-flex items-center gap-3">
                              {p.status !== "approved" && (
                                <button
                                  type="button"
                                  onClick={() => void changePromptStatus(p.promptId, "approved")}
                                  className="text-xs font-medium text-emerald-700 hover:text-emerald-800 cursor-pointer"
                                >
                                  Approve
                                </button>
                              )}
                              {p.status !== "archived" && (
                                <button
                                  type="button"
                                  onClick={() => void changePromptStatus(p.promptId, "archived")}
                                  className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                                >
                                  Archive
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">Read only</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
        </>
      ) : null}

      <ModalDialog
        open={createOpen}
        title="Draft prompt version"
        description="Creates a draft record in promptVersions for review before approval."
        onClose={() => setCreateOpen(false)}
      >
        <form onSubmit={submitPrompt} className="space-y-4">
          {formError && <ErrorBanner message={formError} />}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Language</label>
              <select
                value={lang}
                onChange={(e) => setLang(e.target.value as "en" | "am")}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="en">English (en)</option>
                <option value="am">Amharic (am)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Version label</label>
              <input
                required
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                placeholder="1.1.0"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">System instruction</label>
            <textarea
              required
              minLength={20}
              rows={5}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="Write structured storytelling instruction preserving canonical JSON keys and enum values…"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Audit reason</label>
            <input
              required
              minLength={5}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., Improved Amharic narrative continuity across 5 scenes"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="px-3.5 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] rounded-md disabled:opacity-60 cursor-pointer"
            >
              {busy ? "Creating…" : "Save draft"}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}

export function LanguagesView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("languages.read");
  const canWrite = permissions.includes("languages.write");

  const [languages, setLanguages] = useState<
    Array<{
      code: string;
      name: string;
      nativeName: string;
      voiceStatus: string;
      users: number;
      storiesInput: number;
      storiesOutput: number;
      completed: number;
    }>
  >([]);
  const [englishEnabled, setEnglishEnabled] = useState(true);
  const [amharicEnabled, setAmharicEnabled] = useState(true);
  const [defaultLanguage, setDefaultLanguage] = useState<"en" | "am">("en");
  const [autoDetect, setAutoDetect] = useState(true);
  const [amharicVoiceValidated, setAmharicVoiceValidated] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const [statsRes, cfgRes] = await Promise.all([
        apiRequest<{ languages: typeof languages }>("/api/admin/languages"),
        apiRequest<{
          config: {
            englishEnabled: boolean;
            amharicEnabled: boolean;
            defaultLanguage: "en" | "am";
            autoDetectInputLanguage: boolean;
            amharicVoiceValidated: boolean;
          };
        }>("/api/admin/languages/config"),
      ]);
      setLanguages(statsRes.languages);
      setEnglishEnabled(cfgRes.config.englishEnabled !== false);
      setAmharicEnabled(cfgRes.config.amharicEnabled !== false);
      setDefaultLanguage(cfgRes.config.defaultLanguage === "am" ? "am" : "en");
      setAutoDetect(cfgRes.config.autoDetectInputLanguage !== false);
      setAmharicVoiceValidated(cfgRes.config.amharicVoiceValidated === true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load language metrics.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshKey]);

  const saveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    setError(null);
    try {
      await apiRequest("/api/admin/languages/config", {
        method: "PUT",
        body: JSON.stringify({
          englishEnabled,
          amharicEnabled,
          defaultLanguage,
          autoDetectInputLanguage: autoDetect,
          amharicVoiceValidated,
          reason: reason.trim(),
        }),
      });
      setReason("");
      setFeedback("Language configuration saved to systemSettings/languageConfig and logged to adminAuditLogs.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save language config.");
    } finally {
      setSaving(false);
    }
  };

  if (!canRead) return <PermissionDeniedState permission="languages.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Languages"
        description="Bilingual launch monitoring and remote policy configuration for English and Amharic. Voice transcription remains gated separately from text generation."
      />
      {error && <ErrorBanner message={error} onRetry={load} />}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs text-emerald-800">
          {feedback}
        </div>
      )}
      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {languages.map((lang) => (
              <SectionCard
                key={lang.code}
                title={`${lang.name} (${lang.code})`}
                description={lang.nativeName}
              >
                <dl className="grid grid-cols-2 gap-4 text-xs">
                  <div>
                    <dt className="text-slate-500">Preferred by users</dt>
                    <dd className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                      {formatNumber(lang.users)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Completed stories</dt>
                    <dd className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
                      {formatNumber(lang.completed)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Dream input count</dt>
                    <dd className="mt-1 font-mono tabular-nums text-slate-800">
                      {formatNumber(lang.storiesInput)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Story output count</dt>
                    <dd className="mt-1 font-mono tabular-nums text-slate-800">
                      {formatNumber(lang.storiesOutput)}
                    </dd>
                  </div>
                  <div className="col-span-2 pt-3 border-t border-slate-100">
                    <dt className="text-slate-500">Voice transcription status</dt>
                    <dd className="mt-1 text-slate-800">{lang.voiceStatus}</dd>
                  </div>
                </dl>
              </SectionCard>
            ))}
          </div>

          <SectionCard
            title="Remote language policy (systemSettings/languageConfig)"
            description="Controls enabled languages, default fallback, and Amharic voice feature gating"
          >
            <form onSubmit={saveConfig} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-center gap-2 border border-slate-200 rounded-md px-3 py-2.5">
                  <input
                    disabled={!canWrite}
                    type="checkbox"
                    checked={englishEnabled}
                    onChange={(e) => setEnglishEnabled(e.target.checked)}
                  />
                  English enabled
                </label>
                <label className="flex items-center gap-2 border border-slate-200 rounded-md px-3 py-2.5">
                  <input
                    disabled={!canWrite}
                    type="checkbox"
                    checked={amharicEnabled}
                    onChange={(e) => setAmharicEnabled(e.target.checked)}
                  />
                  Amharic (አማርኛ) enabled
                </label>
                <label className="flex items-center gap-2 border border-slate-200 rounded-md px-3 py-2.5">
                  <input
                    disabled={!canWrite}
                    type="checkbox"
                    checked={autoDetect}
                    onChange={(e) => setAutoDetect(e.target.checked)}
                  />
                  Auto-detect dream input language
                </label>
                <label className="flex items-center gap-2 border border-slate-200 rounded-md px-3 py-2.5">
                  <input
                    disabled={!canWrite}
                    type="checkbox"
                    checked={amharicVoiceValidated}
                    onChange={(e) => setAmharicVoiceValidated(e.target.checked)}
                  />
                  Amharic voice passed real-recording validation
                </label>
              </div>
              <div className="max-w-xs">
                <label className="block font-medium text-slate-700 mb-1">Default fallback language</label>
                <select
                  disabled={!canWrite}
                  value={defaultLanguage}
                  onChange={(e) => setDefaultLanguage(e.target.value as "en" | "am")}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
                >
                  <option value="en">English (en)</option>
                  <option value="am">Amharic (am)</option>
                </select>
              </div>
              {canWrite && (
                <div className="flex flex-col sm:flex-row sm:items-end gap-3 pt-2">
                  <div className="flex-1">
                    <label className="block font-medium text-slate-700 mb-1">Audit reason</label>
                    <input
                      required
                      minLength={5}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g., Enabled Amharic voice after device validation passed"
                      className="w-full px-3 py-2 border border-slate-300 rounded-md"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md disabled:opacity-60 cursor-pointer whitespace-nowrap"
                  >
                    {saving ? "Saving…" : "Save policy"}
                  </button>
                </div>
              )}
            </form>
          </SectionCard>
        </>
      )}
    </div>
  );
}

interface ModerationReport {
  reportId: string;
  reporterUserId: string;
  storyId: string;
  reason: string;
  status: string;
  reviewedBy?: string;
  resolutionNote?: string;
  createdAt: string;
}

export function ModerationView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("moderation.read");
  const canAction = permissions.includes("moderation.action");

  const [statusFilter, setStatusFilter] = useState("all");
  const [reports, setReports] = useState<ModerationReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<ModerationReport | null>(null);
  const [nextStatus, setNextStatus] = useState<"in_review" | "resolved" | "dismissed">("resolved");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ status: statusFilter });
      const res = await apiRequest<{ reports: ModerationReport[] }>(`/api/admin/moderation${qs}`);
      setReports(res.reports);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load moderation queue.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [statusFilter, refreshKey]);

  const submitAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/moderation/${encodeURIComponent(selected.reportId)}/action`, {
        method: "POST",
        body: JSON.stringify({ status: nextStatus, resolutionNote: note.trim() }),
      });
      setSelected(null);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  if (!canRead) return <PermissionDeniedState permission="moderation.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Moderation Queue"
        description="Review reported story metadata and record audited resolutions. Private dream and story prose is withheld by default."
      />
      {error && <ErrorBanner message={error} onRetry={load} />}
      <SectionCard
        padding={false}
        title="Content reports"
        actions={
          <select
            aria-label="Report status filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
          >
            <option value="all">All statuses</option>
            <option value="open">Open</option>
            <option value="in_review">In review</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
          </select>
        }
      >
        {loading ? (
          <div className="px-5">
            <LoadingSkeleton rows={4} />
          </div>
        ) : reports.length === 0 ? (
          <EmptyState
            title="No content reports in queue"
            description="User-submitted reports from the Android app will appear here for staff review."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">Report ID</th>
                  <th className="py-2.5 px-4">Story ID</th>
                  <th className="py-2.5 px-4">Reason</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Submitted</th>
                  <th className="py-2.5 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {reports.map((r) => (
                  <tr key={r.reportId} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5 font-mono text-slate-900">{shortId(r.reportId, 14)}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">{shortId(r.storyId, 14)}</td>
                    <td className="py-2.5 px-4 text-slate-700 max-w-xs truncate">{r.reason}</td>
                    <td className="py-2.5 px-4">
                      <StatusText status={r.status} />
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatTimestamp(r.createdAt)}
                    </td>
                    <td className="py-2.5 px-5 text-right">
                      {canAction ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSelected(r);
                            setNextStatus("resolved");
                            setNote(r.resolutionNote ?? "");
                            setActionError(null);
                          }}
                          className="text-xs font-medium text-blue-700 hover:text-blue-800 cursor-pointer"
                        >
                          Review
                        </button>
                      ) : (
                        <span className="text-slate-400">Read only</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ModalDialog
        open={Boolean(selected)}
        title="Record moderation decision"
        description={selected ? `Report ${selected.reportId} · Story ${selected.storyId}` : undefined}
        onClose={() => setSelected(null)}
      >
        <form onSubmit={submitAction} className="space-y-4">
          {actionError && <ErrorBanner message={actionError} />}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Decision</label>
            <select
              value={nextStatus}
              onChange={(e) => setNextStatus(e.target.value as "in_review" | "resolved" | "dismissed")}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="in_review">Mark in review</option>
              <option value="resolved">Resolve report</option>
              <option value="dismissed">Dismiss report</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Resolution note (logged to adminAuditLogs)
            </label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="px-3.5 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md disabled:opacity-60 cursor-pointer"
            >
              {busy ? "Saving…" : "Save decision"}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
