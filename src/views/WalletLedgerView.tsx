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

interface LedgerTx {
  transactionId: string;
  userId: string;
  transactionType: string;
  creditPool: string;
  amount: number;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
  status: string;
  reason?: string;
  actorId?: string;
  createdAt: string;
}

export function WalletLedgerView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("credits.read");
  const canAdjust = permissions.includes("credits.adjust");

  const [userIdFilter, setUserIdFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [transactions, setTransactions] = useState<LedgerTx[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [adjUserId, setAdjUserId] = useState("");
  const [adjPool, setAdjPool] = useState<"purchased_credits" | "membership_allowance">("purchased_credits");
  const [adjDelta, setAdjDelta] = useState("1");
  const [adjReason, setAdjReason] = useState("");
  const [adjBusy, setAdjBusy] = useState(false);
  const [adjError, setAdjError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ userId: userIdFilter.trim(), type: typeFilter });
      const res = await apiRequest<{ transactions: LedgerTx[]; types: string[] }>(
        `/api/admin/wallet/ledger${qs}`,
      );
      setTransactions(res.transactions);
      setTypes(res.types);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load credit ledger.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [typeFilter, refreshKey]);

  const submitAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdjBusy(true);
    setAdjError(null);
    try {
      const idempotencyKey = `adj_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      await apiRequest("/api/admin/wallet/adjust", {
        method: "POST",
        body: JSON.stringify({
          userId: adjUserId.trim(),
          creditPool: adjPool,
          delta: Number(adjDelta),
          reason: adjReason.trim(),
          idempotencyKey,
        }),
      });
      setModalOpen(false);
      setAdjUserId("");
      setAdjDelta("1");
      setAdjReason("");
      await load();
    } catch (err) {
      setAdjError(err instanceof Error ? err.message : "Failed to post compensating adjustment.");
    } finally {
      setAdjBusy(false);
    }
  };

  const handleExport = () => {
    downloadCsv(
      "zebraka-credit-ledger.csv",
      ["Transaction ID", "User UID", "Type", "Pool", "Amount", "Status", "Reason", "Idempotency Key", "Created At"],
      transactions.map((t) => [
        t.transactionId,
        t.userId,
        t.transactionType,
        t.creditPool,
        t.amount,
        t.status,
        t.reason ?? "",
        t.idempotencyKey,
        t.createdAt,
      ]),
    );
  };

  if (!canRead) return <PermissionDeniedState permission="credits.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Credit Ledger"
        description="Authoritative, append-only credit history. Historical entries are never edited or deleted—corrections are posted as compensating ADMIN_ADJUSTMENT records with a required audit reason."
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExport}
              disabled={transactions.length === 0}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
            {canAdjust && (
              <button
                type="button"
                onClick={() => {
                  setAdjError(null);
                  setModalOpen(true);
                }}
                className="px-3.5 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Post adjustment
              </button>
            )}
          </div>
        }
      />

      {error && <ErrorBanner message={error} onRetry={load} />}

      <SectionCard
        padding={false}
        title="Immutable ledger entries"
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
              placeholder="Filter by user UID…"
              value={userIdFilter}
              onChange={(e) => setUserIdFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md w-44 font-mono"
            />
            <select
              aria-label="Transaction type filter"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All types</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 cursor-pointer"
            >
              Apply
            </button>
          </form>
        }
      >
        {loading ? (
          <div className="px-5">
            <LoadingSkeleton rows={6} />
          </div>
        ) : transactions.length === 0 ? (
          <EmptyState
            title="No ledger entries yet"
            description="Credit allocations, reservations, generation deductions, purchases, and staff adjustments will appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">Type</th>
                  <th className="py-2.5 px-4">User UID</th>
                  <th className="py-2.5 px-4">Pool</th>
                  <th className="py-2.5 px-4 text-right">Amount</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Reason</th>
                  <th className="py-2.5 px-5 text-right">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {transactions.map((t) => (
                  <tr key={t.transactionId} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5 font-mono text-[11px] font-medium text-slate-900">
                      {t.transactionType}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">{shortId(t.userId, 14)}</td>
                    <td className="py-2.5 px-4 text-slate-600">{humanizeLabel(t.creditPool)}</td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                        t.amount > 0 ? "text-emerald-700" : "text-slate-900"
                      }`}
                    >
                      {t.amount > 0 ? `+${t.amount}` : t.amount}
                    </td>
                    <td className="py-2.5 px-4">
                      <StatusText status={t.status} />
                    </td>
                    <td className="py-2.5 px-4 text-slate-500 max-w-xs truncate">
                      {t.reason ?? "—"}
                    </td>
                    <td className="py-2.5 px-5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatTimestamp(t.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ModalDialog
        open={modalOpen}
        title="Post compensating credit adjustment"
        description="Creates an atomic, idempotent ADMIN_ADJUSTMENT ledger entry and logs the action to adminAuditLogs."
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={submitAdjustment} className="space-y-4">
          {adjError && <ErrorBanner message={adjError} />}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">User UID</label>
            <input
              required
              value={adjUserId}
              onChange={(e) => setAdjUserId(e.target.value)}
              placeholder="Firebase Auth UID"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Credit pool</label>
              <select
                value={adjPool}
                onChange={(e) =>
                  setAdjPool(e.target.value as "purchased_credits" | "membership_allowance")
                }
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
              >
                <option value="purchased_credits">Purchased credits</option>
                <option value="membership_allowance">Membership allowance</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Delta (positive or negative)
              </label>
              <input
                required
                type="number"
                step={1}
                min={-500}
                max={500}
                value={adjDelta}
                onChange={(e) => setAdjDelta(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Required audit reason
            </label>
            <textarea
              required
              minLength={8}
              rows={3}
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
              placeholder="e.g., Compensating refund for failed story generation #story_123"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={adjBusy}
              className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md disabled:opacity-60 cursor-pointer"
            >
              {adjBusy ? "Posting…" : "Post ledger entry"}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
