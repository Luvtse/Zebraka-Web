import { useEffect, useState } from "react";
import { apiRequest, buildQuery } from "../lib/api";
import { formatTimestamp, shortId } from "../lib/format";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  PermissionDeniedState,
  SectionCard,
  StatusText,
} from "../components/ui";

interface SubscriptionItem {
  subscriptionId: string;
  userId: string;
  planTier: string;
  status: string;
  periodStartsAt: string | null;
  periodEndsAt: string | null;
  sourceOrderId: string | null;
  updatedAt: string;
}

export function SubscriptionsView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("credits.read") || permissions.includes("payments.read");
  const [statusFilter, setStatusFilter] = useState("all");
  const [items, setItems] = useState<SubscriptionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ status: statusFilter });
      const res = await apiRequest<{ subscriptions: SubscriptionItem[] }>(
        `/api/admin/subscriptions${qs}`,
      );
      setItems(res.subscriptions);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load memberships.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [statusFilter, refreshKey]);

  if (!canRead) return <PermissionDeniedState permission="credits.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Premium Memberships"
        description="Server-managed subscription periods and expiration schedules. Purchased credits remain separate and are never erased when a membership expires."
      />

      {error && <ErrorBanner message={error} onRetry={load} />}

      <SectionCard
        padding={false}
        title="Subscription periods"
        actions={
          <select
            aria-label="Subscription status filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-700"
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="expired">Expired</option>
            <option value="cancelled">Cancelled</option>
          </select>
        }
      >
        {loading ? (
          <div className="px-5">
            <LoadingSkeleton rows={5} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="No memberships recorded yet"
            description="Verified Premium Monthly purchases will create tracked membership periods in the subscriptions collection."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">Subscription ID</th>
                  <th className="py-2.5 px-4">User UID</th>
                  <th className="py-2.5 px-4">Tier</th>
                  <th className="py-2.5 px-4">Period Start</th>
                  <th className="py-2.5 px-4">Period End</th>
                  <th className="py-2.5 px-4">Source Order</th>
                  <th className="py-2.5 px-5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {items.map((s) => (
                  <tr key={s.subscriptionId} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5 font-mono text-slate-900">
                      {shortId(s.subscriptionId, 16)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">
                      {shortId(s.userId, 14)}
                    </td>
                    <td className="py-2.5 px-4 capitalize text-slate-800">{s.planTier}</td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatTimestamp(s.periodStartsAt)}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {formatTimestamp(s.periodEndsAt)}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">
                      {s.sourceOrderId ? shortId(s.sourceOrderId, 14) : "—"}
                    </td>
                    <td className="py-2.5 px-5">
                      <StatusText status={s.status} />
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
