import { Download, RotateCcw, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { apiRequest, buildQuery } from "../lib/api";
import { downloadCsv } from "../lib/csv";
import { formatCurrencyMinor, formatTimestamp, shortId } from "../lib/format";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  ModalDialog,
  PageHeader,
  PermissionDeniedState,
  SectionCard,
  SegmentedTabs,
  StatusText,
} from "../components/ui";

interface OrderRow {
  orderId: string;
  userId: string;
  packageId: string;
  packageVersion: number;
  provider: string;
  merchantReference: string;
  amountMinor: number;
  currency: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

interface PaymentTxRow {
  transactionId: string;
  orderId: string;
  userId: string;
  providerReference: string | null;
  paymentMethod: string | null;
  amountMinor: number;
  currency: string;
  status: string;
  mode: string;
  createdAt: string;
}

interface WebhookEventRow {
  eventId: string;
  provider: string;
  txRef: string;
  eventStatus: string;
  verifiedSignature: boolean;
  receivedAt: string;
}

interface PaymentsResponse {
  orders: OrderRow[];
  transactions: PaymentTxRow[];
  gateway: {
    provider: string;
    mode: string;
    usdEnabled: boolean;
    liveApproved: boolean;
    secretConfigured: boolean;
    webhookSecretConfigured: boolean;
    enabledMethods: string[];
  };
}

export function PaymentsView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("payments.read");
  const canVerify = permissions.includes("payments.verify");
  const canRefund = permissions.includes("payments.refund");

  const [tab, setTab] = useState<"orders" | "transactions" | "webhooks">("orders");
  const [statusFilter, setStatusFilter] = useState("all");
  const [currencyFilter, setCurrencyFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [data, setData] = useState<PaymentsResponse | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [verifyingRef, setVerifyingRef] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; message: string } | null>(null);

  const [refundOrder, setRefundOrder] = useState<OrderRow | null>(null);
  const [refundAmountMajor, setRefundAmountMajor] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      if (tab === "webhooks") {
        const res = await apiRequest<{ events: WebhookEventRow[] }>("/api/admin/payments/webhooks");
        setWebhooks(res.events);
      } else {
        const qs = buildQuery({ status: statusFilter, currency: currencyFilter, q: search.trim() });
        const res = await apiRequest<PaymentsResponse>(`/api/admin/payments${qs}`);
        setData(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load payments.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [tab, statusFilter, currencyFilter, refreshKey]);

  const verifyWithChapa = async (txRef: string) => {
    setVerifyingRef(txRef);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        verification: { status: string; amountMinor: number; currency: string; mode: string };
        amountCurrencyMatch: boolean | null;
      }>(`/api/admin/payments/${encodeURIComponent(txRef)}/verify`, { method: "POST" });
      setFeedback({
        kind: "ok",
        message: `Chapa verified ${txRef}: status=${res.verification.status}, amount=${formatCurrencyMinor(res.verification.amountMinor, res.verification.currency)}, mode=${res.verification.mode}${res.amountCurrencyMatch === false ? " (WARNING: amount/currency mismatch)" : ""}. Logged to adminAuditLogs.`,
      });
    } catch (err) {
      setFeedback({
        kind: "err",
        message: err instanceof Error ? err.message : "Chapa verification failed.",
      });
    } finally {
      setVerifyingRef(null);
    }
  };

  const openRefund = (order: OrderRow) => {
    setRefundOrder(order);
    setRefundAmountMajor((order.amountMinor / 100).toFixed(2));
    setRefundReason("");
    setRefundError(null);
  };

  const submitRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!refundOrder) return;
    const parsedMinor = Math.round(Number(refundAmountMajor) * 100);
    if (!Number.isFinite(parsedMinor) || parsedMinor <= 0) {
      setRefundError("Enter a valid positive refund amount.");
      return;
    }
    setRefundBusy(true);
    setRefundError(null);
    try {
      await apiRequest(`/api/admin/payments/${encodeURIComponent(refundOrder.orderId)}/refund`, {
        method: "POST",
        body: JSON.stringify({ amountMinor: parsedMinor, reason: refundReason.trim() }),
      });
      setRefundOrder(null);
      setFeedback({
        kind: "ok",
        message: `Refund recorded immutably for order ${refundOrder.orderId}. Logged to adminAuditLogs.`,
      });
      await load();
    } catch (err) {
      setRefundError(err instanceof Error ? err.message : "Refund recording failed.");
    } finally {
      setRefundBusy(false);
    }
  };

  const exportCsv = () => {
    if (tab === "orders" && data) {
      downloadCsv(
        "zebraka-payment-orders.csv",
        ["Order ID", "Merchant Ref", "User UID", "Package", "Version", "Amount Minor", "Currency", "Status", "Created At"],
        data.orders.map((o) => [
          o.orderId,
          o.merchantReference,
          o.userId,
          o.packageId,
          o.packageVersion,
          o.amountMinor,
          o.currency,
          o.status,
          o.createdAt,
        ]),
      );
    } else if (tab === "transactions" && data) {
      downloadCsv(
        "zebraka-payment-transactions.csv",
        ["Transaction ID", "Order ID", "Provider Ref", "Method", "Mode", "Amount Minor", "Currency", "Status", "Created At"],
        data.transactions.map((t) => [
          t.transactionId,
          t.orderId,
          t.providerReference ?? "",
          t.paymentMethod ?? "",
          t.mode,
          t.amountMinor,
          t.currency,
          t.status,
          t.createdAt,
        ]),
      );
    }
  };

  if (!canRead) return <PermissionDeniedState permission="payments.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Payments & Reconciliation"
        description="Inspect Chapa orders, immutable transactions, refunds, and verified webhook events. Payment success always requires server-side Chapa verification."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              options={[
                { value: "orders", label: "Orders" },
                { value: "transactions", label: "Transactions" },
                { value: "webhooks", label: "Webhooks" },
              ]}
              value={tab}
              onChange={setTab}
            />
            {tab !== "webhooks" && (
              <button
                type="button"
                onClick={exportCsv}
                disabled={!data || (tab === "orders" ? data.orders.length === 0 : data.transactions.length === 0)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            )}
          </div>
        }
      />

      {data && tab !== "webhooks" && (
        <div className="bg-white border border-slate-200 rounded-lg px-5 py-3.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-600">
          <div>
            Gateway: <span className="font-medium text-slate-900 uppercase">{data.gateway.provider}</span>
          </div>
          <div>
            Mode: <span className="font-mono font-medium text-slate-900">{data.gateway.mode}</span>
          </div>
          <div>
            USD checkout:{" "}
            <span className="font-medium text-slate-900">
              {data.gateway.usdEnabled ? "Enabled" : "Disabled (ETB only)"}
            </span>
          </div>
          <div>
            API secret:{" "}
            <span className={data.gateway.secretConfigured ? "text-emerald-700 font-medium" : "text-amber-700 font-medium"}>
              {data.gateway.secretConfigured ? "Configured" : "Not configured"}
            </span>
          </div>
          <div>
            Webhook secret:{" "}
            <span className={data.gateway.webhookSecretConfigured ? "text-emerald-700 font-medium" : "text-amber-700 font-medium"}>
              {data.gateway.webhookSecretConfigured ? "Configured" : "Not configured"}
            </span>
          </div>
          <div>
            Methods: <span className="font-mono text-slate-800">{data.gateway.enabledMethods.join(", ")}</span>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs ${
            feedback.kind === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          {feedback.message}
        </div>
      )}

      {error && <ErrorBanner message={error} onRetry={load} />}

      <SectionCard
        padding={false}
        title={
          tab === "orders"
            ? "Payment orders"
            : tab === "transactions"
              ? "Payment transactions (immutable)"
              : "Verified webhook events"
        }
        actions={
          tab === "orders" ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void load();
              }}
            >
              <input
                type="search"
                placeholder="Ref or UID…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md w-36 font-mono"
              />
              <select
                aria-label="Order status filter"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-700"
              >
                <option value="all">All statuses</option>
                <option value="created">Created</option>
                <option value="pending">Pending</option>
                <option value="succeeded">Succeeded</option>
                <option value="failed">Failed</option>
                <option value="expired">Expired</option>
                <option value="refunded">Refunded</option>
              </select>
              <select
                aria-label="Currency filter"
                value={currencyFilter}
                onChange={(e) => setCurrencyFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-700"
              >
                <option value="all">All currencies</option>
                <option value="ETB">ETB</option>
                <option value="USD">USD</option>
              </select>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md cursor-pointer"
              >
                Filter
              </button>
            </form>
          ) : undefined
        }
      >
        {loading ? (
          <div className="px-5">
            <LoadingSkeleton rows={6} />
          </div>
        ) : tab === "orders" ? (
          !data || data.orders.length === 0 ? (
            <EmptyState
              title="No payment orders yet"
              description="Orders created by customers initiating Chapa checkout from the Android app will appear here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-5">Merchant Ref</th>
                    <th className="py-2.5 px-4">User</th>
                    <th className="py-2.5 px-4">Package</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Created</th>
                    <th className="py-2.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {data.orders.map((o) => (
                    <tr key={o.orderId} className="hover:bg-slate-50">
                      <td className="py-2.5 px-5 font-mono text-slate-900">
                        {shortId(o.merchantReference, 20)}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">{shortId(o.userId, 12)}</td>
                      <td className="py-2.5 px-4 text-slate-700">
                        {o.packageId} · v{o.packageVersion}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatCurrencyMinor(o.amountMinor, o.currency)}
                      </td>
                      <td className="py-2.5 px-4">
                        <StatusText status={o.status} />
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatTimestamp(o.createdAt)}
                      </td>
                      <td className="py-2.5 px-5 text-right">
                        <div className="inline-flex items-center gap-3">
                          {canVerify && (
                            <button
                              type="button"
                              disabled={verifyingRef === o.merchantReference}
                              onClick={() => void verifyWithChapa(o.merchantReference)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              {verifyingRef === o.merchantReference ? "Verifying…" : "Verify"}
                            </button>
                          )}
                          {canRefund && o.status === "succeeded" && (
                            <button
                              type="button"
                              onClick={() => openRefund(o)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-800 cursor-pointer whitespace-nowrap"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Refund
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : tab === "transactions" ? (
          !data || data.transactions.length === 0 ? (
            <EmptyState
              title="No payment transactions yet"
              description="Verified Chapa settlements and refund compensating records are stored here immutably."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-5">Transaction ID</th>
                    <th className="py-2.5 px-4">Provider Ref</th>
                    <th className="py-2.5 px-4">Method · Mode</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-5 text-right">Recorded</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {data.transactions.map((t) => (
                    <tr key={t.transactionId} className="hover:bg-slate-50">
                      <td className="py-2.5 px-5 font-mono text-slate-900">{shortId(t.transactionId, 16)}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">{t.providerReference ?? "—"}</td>
                      <td className="py-2.5 px-4 text-slate-700">
                        {t.paymentMethod ?? "—"} · {t.mode}
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono tabular-nums font-medium ${
                          t.amountMinor < 0 ? "text-red-700" : "text-slate-900"
                        }`}
                      >
                        {t.amountMinor < 0
                          ? `-${formatCurrencyMinor(Math.abs(t.amountMinor), t.currency)}`
                          : formatCurrencyMinor(t.amountMinor, t.currency)}
                      </td>
                      <td className="py-2.5 px-4">
                        <StatusText status={t.status} />
                      </td>
                      <td className="py-2.5 px-5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatTimestamp(t.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : webhooks.length === 0 ? (
          <EmptyState
            title="No webhook events received yet"
            description="Signature-verified Chapa callbacks received at /api/webhooks/chapa are logged here for audit and reconciliation."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">Event ID</th>
                  <th className="py-2.5 px-4">tx_ref</th>
                  <th className="py-2.5 px-4">Provider Status</th>
                  <th className="py-2.5 px-4">HMAC Verified</th>
                  <th className="py-2.5 px-5 text-right">Received</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {webhooks.map((e) => (
                  <tr key={e.eventId} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5 font-mono text-slate-900">{shortId(e.eventId, 20)}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">{e.txRef || "—"}</td>
                    <td className="py-2.5 px-4">
                      <StatusText status={e.eventStatus} />
                    </td>
                    <td className="py-2.5 px-4 text-emerald-700 font-medium">
                      {e.verifiedSignature ? "Verified" : "Unverified"}
                    </td>
                    <td className="py-2.5 px-5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {formatTimestamp(e.receivedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ModalDialog
        open={Boolean(refundOrder)}
        title={refundOrder ? `Record refund for ${refundOrder.merchantReference}` : "Record refund"}
        description="Appends an immutable negative compensating record to paymentTransactions and marks the order refunded. Original settlement records are preserved."
        onClose={() => setRefundOrder(null)}
      >
        {refundOrder && (
          <form onSubmit={submitRefund} className="space-y-4">
            {refundError && <ErrorBanner message={refundError} />}
            <div className="text-xs bg-slate-50 border border-slate-200 rounded-md p-3">
              Original order amount:{" "}
              <span className="font-mono font-semibold text-slate-900">
                {formatCurrencyMinor(refundOrder.amountMinor, refundOrder.currency)}
              </span>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Refund amount ({refundOrder.currency})
              </label>
              <input
                required
                type="number"
                step="0.01"
                min="0.01"
                max={(refundOrder.amountMinor / 100).toFixed(2)}
                value={refundAmountMajor}
                onChange={(e) => setRefundAmountMajor(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Required refund reason (min 8 chars)
              </label>
              <textarea
                required
                minLength={8}
                rows={3}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="e.g., Duplicate payment confirmed with Chapa support ticket #1234"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefundOrder(null)}
                className="px-3.5 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={refundBusy}
                className="px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md disabled:opacity-60 cursor-pointer"
              >
                {refundBusy ? "Recording…" : "Record refund"}
              </button>
            </div>
          </form>
        )}
      </ModalDialog>
    </div>
  );
}
