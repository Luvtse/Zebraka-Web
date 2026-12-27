import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { apiRequest, buildQuery } from "../lib/api";
import { formatCurrencyMinor, formatTimestamp, shortId } from "../lib/format";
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

interface UserListItem {
  uid: string;
  displayName: string | null;
  email: string | null;
  countryCode: string | null;
  preferredLanguage: "en" | "am";
  accountStatus: string;
  planTier: string;
  availableCredits: number;
  membershipAllowanceRemaining: number;
  purchasedCreditsAvailable: number;
  reservedCredits: number;
  createdAt: string;
  updatedAt: string;
}

interface UserDetails {
  profile: Omit<UserListItem, "planTier" | "availableCredits" | "membershipAllowanceRemaining" | "purchasedCreditsAvailable" | "reservedCredits">;
  storyCount: number;
  wallet: {
    planTier: string;
    availableCredits: number;
    membershipAllowanceRemaining: number;
    membershipAllowanceLimit: number;
    purchasedCreditsAvailable: number;
    reservedCredits: number;
    membershipPeriodEndsAt: string | null;
  } | null;
  recentTransactions: Array<{
    transactionId: string;
    transactionType: string;
    creditPool: string;
    amount: number;
    status: string;
    reason?: string;
    createdAt: string;
  }>;
  recentOrders: Array<{
    orderId: string;
    packageId: string;
    merchantReference: string;
    amountMinor: number;
    currency: string;
    status: string;
    createdAt: string;
  }>;
}

export function UsersView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("users.read");
  const canSuspend = permissions.includes("users.suspend");

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [users, setUsers] = useState<UserListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedUid, setSelectedUid] = useState<string | null>(null);
  const [details, setDetails] = useState<UserDetails | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [targetStatus, setTargetStatus] = useState<"active" | "suspended">("suspended");
  const [reason, setReason] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ q: search.trim(), status: statusFilter });
      const res = await apiRequest<{ users: UserListItem[] }>(`/api/admin/users${qs}`);
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load users.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [statusFilter, refreshKey]);

  const openDetails = async (uid: string, currentStatus: string) => {
    setSelectedUid(uid);
    setDetails(null);
    setActionError(null);
    setReason("");
    setTargetStatus(currentStatus === "suspended" ? "active" : "suspended");
    setDetailLoading(true);
    try {
      const res = await apiRequest<UserDetails>(`/api/admin/users/${encodeURIComponent(uid)}`);
      setDetails(res);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to load user details.");
    } finally {
      setDetailLoading(false);
    }
  };

  const handleStatusSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUid) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/users/${encodeURIComponent(selectedUid)}/status`, {
        method: "POST",
        body: JSON.stringify({ accountStatus: targetStatus, reason }),
      });
      await load();
      await openDetails(selectedUid, targetStatus);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Status update failed.");
    } finally {
      setActionBusy(false);
    }
  };

  if (!canRead) return <PermissionDeniedState permission="users.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users"
        description="Search accounts, review wallet pool balances and story counts, and manage suspension status. Private dream content is never displayed."
      />

      {error && <ErrorBanner message={error} onRetry={load} />}

      <SectionCard
        padding={false}
        actions={
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void load();
            }}
          >
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                placeholder="Search UID, email, name…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md w-56 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
            <select
              aria-label="Account status filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="pending_deletion">Pending deletion</option>
            </select>
            <button
              type="submit"
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 cursor-pointer"
            >
              Search
            </button>
          </form>
        }
        title="Customer directory"
      >
        {loading ? (
          <div className="px-5">
            <LoadingSkeleton rows={6} />
          </div>
        ) : users.length === 0 ? (
          <EmptyState
            title="No users found"
            description="No customer profiles matched your query, or the users collection in Firestore is currently empty."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">User</th>
                  <th className="py-2.5 px-4">Plan</th>
                  <th className="py-2.5 px-4">Lang · Country</th>
                  <th className="py-2.5 px-4 text-right">Allowance</th>
                  <th className="py-2.5 px-4 text-right">Purchased</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {users.map((u) => (
                  <tr key={u.uid} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5">
                      <div className="font-medium text-slate-900">
                        {u.displayName ?? u.email ?? shortId(u.uid, 16)}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {u.email ?? shortId(u.uid, 18)}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 capitalize">{u.planTier}</td>
                    <td className="py-2.5 px-4 text-slate-600 font-mono">
                      {u.preferredLanguage} · {u.countryCode ?? "—"}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {u.membershipAllowanceRemaining}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900 font-medium">
                      {u.purchasedCreditsAvailable}
                    </td>
                    <td className="py-2.5 px-4">
                      <StatusText status={u.accountStatus} />
                    </td>
                    <td className="py-2.5 px-5 text-right">
                      <button
                        type="button"
                        onClick={() => void openDetails(u.uid, u.accountStatus)}
                        className="text-xs font-medium text-blue-700 hover:text-blue-800 cursor-pointer"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ModalDialog
        open={Boolean(selectedUid)}
        title="User account details"
        description={selectedUid ? `UID: ${selectedUid}` : undefined}
        onClose={() => setSelectedUid(null)}
      >
        {detailLoading ? (
          <LoadingSkeleton rows={4} />
        ) : actionError && !details ? (
          <ErrorBanner message={actionError} />
        ) : details ? (
          <div className="space-y-5">
            {actionError && <ErrorBanner message={actionError} />}

            <dl className="grid grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-md p-3.5">
              <div>
                <dt className="text-slate-500">Email</dt>
                <dd className="mt-0.5 text-slate-900 break-all">{details.profile.email ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Status</dt>
                <dd className="mt-0.5">
                  <StatusText status={details.profile.accountStatus} />
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Stories created</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-slate-900">{details.storyCount}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Plan tier</dt>
                <dd className="mt-0.5 capitalize text-slate-900">
                  {details.wallet?.planTier ?? "free"}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Membership allowance</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-slate-900">
                  {details.wallet?.membershipAllowanceRemaining ?? 0} /{" "}
                  {details.wallet?.membershipAllowanceLimit ?? 0}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Purchased credits</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-slate-900">
                  {details.wallet?.purchasedCreditsAvailable ?? 0} (reserved:{" "}
                  {details.wallet?.reservedCredits ?? 0})
                </dd>
              </div>
            </dl>

            <div>
              <h3 className="text-xs font-semibold text-slate-900 mb-2">
                Recent credit ledger entries
              </h3>
              {details.recentTransactions.length === 0 ? (
                <p className="text-xs text-slate-500">No credit transactions recorded.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-md text-xs max-h-40 overflow-y-auto">
                  {details.recentTransactions.map((t) => (
                    <div key={t.transactionId} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-medium text-slate-800">{t.transactionType}</span>
                        <span className="text-slate-400"> · {t.creditPool}</span>
                      </div>
                      <span className="font-mono tabular-nums text-slate-900">
                        {t.amount > 0 ? `+${t.amount}` : t.amount}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-900 mb-2">
                Recent payment orders
              </h3>
              {details.recentOrders.length === 0 ? (
                <p className="text-xs text-slate-500">No payment orders recorded.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-md text-xs max-h-36 overflow-y-auto">
                  {details.recentOrders.map((o) => (
                    <div key={o.orderId} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div className="font-mono text-slate-700 truncate">
                        {o.packageId} · {formatTimestamp(o.createdAt)}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono tabular-nums">
                          {formatCurrencyMinor(o.amountMinor, o.currency)}
                        </span>
                        <StatusText status={o.status} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {canSuspend && (
              <form onSubmit={handleStatusSubmit} className="pt-4 border-t border-slate-200 space-y-3">
                <h3 className="text-xs font-semibold text-slate-900">
                  Account status action (logged to adminAuditLogs)
                </h3>
                <div className="flex items-center gap-3 text-xs">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="accountStatus"
                      checked={targetStatus === "active"}
                      onChange={() => setTargetStatus("active")}
                    />
                    Active
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="accountStatus"
                      checked={targetStatus === "suspended"}
                      onChange={() => setTargetStatus("suspended")}
                    />
                    Suspended
                  </label>
                </div>
                <textarea
                  required
                  minLength={5}
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Required audit reason for status change…"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="submit"
                    disabled={actionBusy}
                    className={`px-3.5 py-1.5 text-xs font-medium text-white rounded-md cursor-pointer disabled:opacity-60 ${
                      targetStatus === "suspended"
                        ? "bg-red-700 hover:bg-red-800"
                        : "bg-slate-900 hover:bg-slate-800"
                    }`}
                  >
                    {actionBusy
                      ? "Saving…"
                      : targetStatus === "suspended"
                        ? "Suspend account"
                        : "Restore account"}
                  </button>
                </div>
              </form>
            )}
          </div>
        ) : null}
      </ModalDialog>
    </div>
  );
}
