import { ADMIN_ROLES, type AdminRole } from "@zebraka/contracts";
import { Download, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { apiRequest, buildQuery } from "../lib/api";
import { downloadCsv } from "../lib/csv";
import { formatTimestamp, humanizeLabel, shortId } from "../lib/format";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  ModalDialog,
  PageHeader,
  PermissionDeniedState,
  SectionCard,
  StatusText,
} from "../components/ui";

export function StaffView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead =
    permissions.includes("admin_roles.manage") || permissions.includes("audit_logs.read");
  const canManage = permissions.includes("admin_roles.manage");

  const [staff, setStaff] = useState<
    Array<{
      adminId: string;
      email: string;
      roles: AdminRole[];
      effectivePermissions: string[];
      active: boolean;
      updatedAt: string;
    }>
  >([]);
  const [roleMatrix, setRoleMatrix] = useState<
    Array<{ role: AdminRole; description: string; permissions: string[] }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [adminId, setAdminId] = useState("");
  const [email, setEmail] = useState("");
  const [selectedRoles, setSelectedRoles] = useState<AdminRole[]>(["ANALYST"]);
  const [active, setActive] = useState(true);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ staff: typeof staff; roleMatrix: typeof roleMatrix }>(
        "/api/admin/staff",
      );
      setStaff(res.staff);
      setRoleMatrix(res.roleMatrix);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load staff directory.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshKey]);

  const toggleRole = (role: AdminRole) => {
    setSelectedRoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role],
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedRoles.length === 0) {
      setSaveError("Select at least one staff role.");
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      await apiRequest(`/api/admin/staff/${encodeURIComponent(adminId.trim())}`, {
        method: "PUT",
        body: JSON.stringify({
          email: email.trim(),
          roles: selectedRoles,
          active,
          reason: reason.trim(),
        }),
      });
      setModalOpen(false);
      await load();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save staff account.");
    } finally {
      setBusy(false);
    }
  };

  if (!canRead) return <PermissionDeniedState permission="admin_roles.manage" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Staff & Roles"
        description="Manage authorized Control Center accounts and inspect the 5-role server-enforced permission matrix."
        actions={
          canManage ? (
            <button
              type="button"
              onClick={() => {
                setAdminId("");
                setEmail("");
                setSelectedRoles(["ANALYST"]);
                setActive(true);
                setReason("");
                setSaveError(null);
                setModalOpen(true);
              }}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add staff role
            </button>
          ) : undefined
        }
      />

      {error && <ErrorBanner message={error} onRetry={load} />}

      <SectionCard title="Authorized staff accounts" padding={false}>
        {loading ? (
          <div className="px-5">
            <LoadingSkeleton rows={4} />
          </div>
        ) : staff.length === 0 ? (
          <EmptyState
            title="No staff records returned"
            description="Staff records live in adminUsers and are managed strictly through server endpoints."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">Staff Member</th>
                  <th className="py-2.5 px-4">Roles</th>
                  <th className="py-2.5 px-4 text-right">Permissions</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {staff.map((s) => (
                  <tr key={s.adminId} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5">
                      <div className="font-medium text-slate-900">{s.email || s.adminId}</div>
                      <div className="font-mono text-[11px] text-slate-500">{s.adminId}</div>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-700">
                      {s.roles.join(", ")}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {s.effectivePermissions.length}
                    </td>
                    <td className="py-2.5 px-4">
                      <StatusText status={s.active ? "active" : "inactive"} />
                    </td>
                    <td className="py-2.5 px-5 text-right">
                      {canManage ? (
                        <button
                          type="button"
                          onClick={() => {
                            setAdminId(s.adminId);
                            setEmail(s.email);
                            setSelectedRoles(s.roles);
                            setActive(s.active);
                            setReason("");
                            setSaveError(null);
                            setModalOpen(true);
                          }}
                          className="text-xs font-medium text-blue-700 hover:text-blue-800 cursor-pointer"
                        >
                          Edit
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

      <SectionCard title="Canonical role matrix" description="Enforced independently on every backend route">
        <div className="divide-y divide-slate-100">
          {roleMatrix.map((entry) => (
            <div key={entry.role} className="py-3.5 first:pt-0 last:pb-0">
              <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
                <div>
                  <span className="font-mono text-xs font-semibold text-slate-900">
                    {entry.role}
                  </span>
                  <span className="text-xs text-slate-500 ml-2">{entry.description}</span>
                </div>
                <span className="text-[11px] font-mono text-slate-500 shrink-0">
                  {entry.permissions.length} permissions
                </span>
              </div>
              <div className="mt-1.5 text-[11px] font-mono text-slate-600 leading-relaxed">
                {entry.permissions.join(" · ")}
              </div>
            </div>
          ))}
        </div>
      </SectionCard>

      <ModalDialog
        open={modalOpen}
        title="Assign staff roles"
        description="Updates adminUsers and logs the change to adminAuditLogs."
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSave} className="space-y-4">
          {saveError && <ErrorBanner message={saveError} />}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Firebase Auth UID</label>
            <input
              required
              value={adminId}
              onChange={(e) => setAdminId(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Staff email</label>
            <input
              required
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div>
            <div className="text-xs font-medium text-slate-700 mb-2">Roles</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {ADMIN_ROLES.map((role) => (
                <label
                  key={role}
                  className="flex items-center gap-2 text-xs border border-slate-200 rounded-md px-3 py-2 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedRoles.includes(role)}
                    onChange={() => toggleRole(role)}
                  />
                  <span className="font-mono">{role}</span>
                </label>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Account active
          </label>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Audit reason</label>
            <input
              required
              minLength={5}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., Onboarding finance operator"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="px-3.5 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] rounded-md disabled:opacity-60 cursor-pointer"
            >
              {busy ? "Saving…" : "Save staff record"}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}

export function AuditLogsView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("audit_logs.read");
  const [actionFilter, setActionFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [logs, setLogs] = useState<
    Array<{
      auditId: string;
      actorAdminId: string;
      permissionUsed: string;
      action: string;
      targetType: string;
      targetId: string;
      reason?: string;
      metadata?: Record<string, string | number | boolean>;
      createdAt: string;
    }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ action: actionFilter.trim(), actor: actorFilter.trim() });
      const res = await apiRequest<{ logs: typeof logs }>(`/api/admin/audit-logs${qs}`);
      setLogs(res.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load audit logs.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshKey]);

  const exportLogs = () => {
    downloadCsv(
      "zebraka-audit-logs.csv",
      ["Audit ID", "Action", "Target Type", "Target ID", "Actor UID", "Permission", "Reason", "Timestamp"],
      logs.map((l) => [
        l.auditId,
        l.action,
        l.targetType,
        l.targetId,
        l.actorAdminId,
        l.permissionUsed,
        l.reason ?? "",
        l.createdAt,
      ]),
    );
  };

  if (!canRead) return <PermissionDeniedState permission="audit_logs.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Audit Logs"
        description="Append-only record of every sensitive Control Center operation, permission used, and required staff reason."
        actions={
          <button
            type="button"
            onClick={exportLogs}
            disabled={logs.length === 0}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        }
      />
      {error && <ErrorBanner message={error} onRetry={load} />}
      <SectionCard
        padding={false}
        title="Immutable audit trail"
        actions={
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void load();
            }}
          >
            <input
              type="search"
              placeholder="Filter action…"
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md w-40"
            />
            <input
              type="search"
              placeholder="Filter actor UID…"
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md w-40"
            />
            <button
              type="submit"
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md cursor-pointer"
            >
              Filter
            </button>
          </form>
        }
      >
        {loading ? (
          <div className="px-5">
            <LoadingSkeleton rows={6} />
          </div>
        ) : logs.length === 0 ? (
          <EmptyState
            title="No audit logs found"
            description="Sensitive actions executed through the Control Center are recorded here permanently."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">Action</th>
                  <th className="py-2.5 px-4">Target</th>
                  <th className="py-2.5 px-4">Actor</th>
                  <th className="py-2.5 px-4">Permission</th>
                  <th className="py-2.5 px-4">Reason</th>
                  <th className="py-2.5 px-5 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {logs.map((l) => (
                  <tr key={l.auditId} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5 font-medium text-slate-900">
                      {humanizeLabel(l.action)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">
                      {l.targetType}/{shortId(l.targetId, 14)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">
                      {shortId(l.actorAdminId, 12)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                      {l.permissionUsed}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 max-w-xs truncate">
                      {l.reason ?? "—"}
                    </td>
                    <td className="py-2.5 px-5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatTimestamp(l.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}

export function SettingsView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("settings.read");
  const canWrite = permissions.includes("settings.write");

  const [data, setData] = useState<{
    firebase: { projectId: string; firestoreDatabaseId: string; storageBucket: string };
    freemiumConfig: {
      free: { monthlyStoryGenerations: number; scenesPerStory: number };
      premium: { monthlyStoryGenerations: number; scenesPerStory: number };
      storyCreditCost: number;
      rateLimitPerMinute: number;
    };
    chapaRuntime: {
      mode: string;
      liveApproved: boolean;
      usdEnabled: boolean;
      internationalCardsEnabled: boolean;
      paypalEnabled: boolean;
      secretConfigured: boolean;
      webhookSecretConfigured: boolean;
      enabledMethods: string[];
    };
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [freeGen, setFreeGen] = useState("3");
  const [freeScenes, setFreeScenes] = useState("3");
  const [premGen, setPremGen] = useState("30");
  const [premScenes, setPremScenes] = useState("5");
  const [creditCost, setCreditCost] = useState("1");
  const [rateLimit, setRateLimit] = useState("6");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<NonNullable<typeof data>>("/api/admin/settings");
      setData(res);
      setFreeGen(String(res.freemiumConfig.free?.monthlyStoryGenerations ?? 3));
      setFreeScenes(String(res.freemiumConfig.free?.scenesPerStory ?? 3));
      setPremGen(String(res.freemiumConfig.premium?.monthlyStoryGenerations ?? 30));
      setPremScenes(String(res.freemiumConfig.premium?.scenesPerStory ?? 5));
      setCreditCost(String(res.freemiumConfig.storyCreditCost ?? 1));
      setRateLimit(String(res.freemiumConfig.rateLimitPerMinute ?? 6));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load system settings.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshKey]);

  const saveFreemium = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    setError(null);
    try {
      await apiRequest("/api/admin/settings/freemium", {
        method: "PUT",
        body: JSON.stringify({
          freeMonthlyGenerations: Number(freeGen),
          freeScenesPerStory: Number(freeScenes),
          premiumMonthlyGenerations: Number(premGen),
          premiumScenesPerStory: Number(premScenes),
          storyCreditCost: Number(creditCost),
          rateLimitPerMinute: Number(rateLimit),
          reason: reason.trim(),
        }),
      });
      setReason("");
      setFeedback("Freemium configuration saved and logged to adminAuditLogs.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update freemium config.");
    } finally {
      setSaving(false);
    }
  };

  if (!canRead) return <PermissionDeniedState permission="settings.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="System Settings"
        description="Remotely manage freemium entitlements and inspect non-secret Firebase and Chapa server runtime configuration."
      />
      {error && <ErrorBanner message={error} onRetry={load} />}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs text-emerald-800">
          {feedback}
        </div>
      )}
      {loading || !data ? (
        <LoadingSkeleton rows={6} />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <SectionCard
            title="Freemium entitlements (systemSettings/freemiumConfig)"
            description="Applies to Android entitlement checks immediately"
          >
            <form onSubmit={saveFreemium} className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Free monthly stories</label>
                  <input
                    disabled={!canWrite}
                    type="number"
                    min={0}
                    max={100}
                    value={freeGen}
                    onChange={(e) => setFreeGen(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Free scenes per story</label>
                  <input
                    disabled={!canWrite}
                    type="number"
                    min={1}
                    max={10}
                    value={freeScenes}
                    onChange={(e) => setFreeScenes(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Premium monthly stories</label>
                  <input
                    disabled={!canWrite}
                    type="number"
                    min={1}
                    max={500}
                    value={premGen}
                    onChange={(e) => setPremGen(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Premium scenes per story</label>
                  <input
                    disabled={!canWrite}
                    type="number"
                    min={1}
                    max={10}
                    value={premScenes}
                    onChange={(e) => setPremScenes(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Credits per story</label>
                  <input
                    disabled={!canWrite}
                    type="number"
                    min={1}
                    max={20}
                    value={creditCost}
                    onChange={(e) => setCreditCost(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Rate limit / min</label>
                  <input
                    disabled={!canWrite}
                    type="number"
                    min={1}
                    max={60}
                    value={rateLimit}
                    onChange={(e) => setRateLimit(e.target.value)}
                    className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
                  />
                </div>
              </div>

              {canWrite && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Required audit reason
                    </label>
                    <input
                      required
                      minLength={5}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g., Adjusted free allowance for launch cohort"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md disabled:opacity-60 cursor-pointer"
                    >
                      {saving ? "Saving…" : "Save configuration"}
                    </button>
                  </div>
                </>
              )}
            </form>
          </SectionCard>

          <div className="space-y-6">
            <SectionCard title="Firebase connection (non-secret)">
              <dl className="space-y-3 text-xs">
                <div>
                  <dt className="text-slate-500">Project ID</dt>
                  <dd className="mt-0.5 font-mono text-slate-900">{data.firebase.projectId}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Named Firestore database</dt>
                  <dd className="mt-0.5 font-mono text-slate-900 break-all">
                    {data.firebase.firestoreDatabaseId}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">Storage bucket</dt>
                  <dd className="mt-0.5 font-mono text-slate-900 break-all">
                    {data.firebase.storageBucket || "—"}
                  </dd>
                </div>
              </dl>
            </SectionCard>

            <SectionCard
              title="Chapa server runtime (read-only)"
              description="Configured via server environment secrets; never exposed to browser bundles"
            >
              <dl className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <dt className="text-slate-500">Effective mode</dt>
                  <dd className="mt-0.5 font-mono text-slate-900">{data.chapaRuntime.mode}</dd>
                </div>
                <div>
                  <dt className="text-slate-500">Live approved flag</dt>
                  <dd className="mt-0.5 font-mono text-slate-900">
                    {String(data.chapaRuntime.liveApproved)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">USD checkout</dt>
                  <dd className="mt-0.5 font-mono text-slate-900">
                    {String(data.chapaRuntime.usdEnabled)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">International cards</dt>
                  <dd className="mt-0.5 font-mono text-slate-900">
                    {String(data.chapaRuntime.internationalCardsEnabled)}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">CHAPA_SECRET_KEY</dt>
                  <dd className="mt-0.5 font-medium">
                    {data.chapaRuntime.secretConfigured ? (
                      <span className="text-emerald-700">Set in server env</span>
                    ) : (
                      <span className="text-amber-700">Missing</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500">CHAPA_WEBHOOK_SECRET</dt>
                  <dd className="mt-0.5 font-medium">
                    {data.chapaRuntime.webhookSecretConfigured ? (
                      <span className="text-emerald-700">Set in server env</span>
                    ) : (
                      <span className="text-amber-700">Missing</span>
                    )}
                  </dd>
                </div>
              </dl>
            </SectionCard>
          </div>
        </div>
      )}
    </div>
  );
}
