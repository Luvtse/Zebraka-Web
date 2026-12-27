import { Download, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  ModalDialog,
  PageHeader,
  PermissionDeniedState,
  SectionCard,
  StatTile,
} from "../components/ui";
import { apiRequest, buildQuery } from "../lib/api";
import { downloadCsv } from "../lib/csv";
import { formatCurrencyMinor, formatNumber, formatUsd } from "../lib/format";

interface UnitEconomicsConfig {
  etbPerUsdRate: number;
  chapaEtbFeePercent: number;
  chapaUsdFeePercent: number;
  otherVariableCostPerStoryUsd: number;
  monthlyFixedOverheadUsd: number;
}

interface UnitEconomicsResponse {
  days: number;
  config: UnitEconomicsConfig;
  summary: {
    grossEtbMinor: number;
    grossUsdMinor: number;
    refundsEtbMinor: number;
    refundsUsdMinor: number;
    grossRevenueUsd: number;
    refundsUsd: number;
    netRevenueUsd: number;
    aiCostUsd: number;
    paymentFeesUsd: number;
    otherVariableCostUsd: number;
    grossContributionUsd: number;
    contributionMarginPct: number | null;
    aiCostSharePct: number | null;
    storyCount: number;
    costPerStoryUsd: number | null;
    payingUsers: number;
    arppuUsd: number | null;
    arpuUsd: number | null;
  };
  segments: Array<{
    segment: string;
    requests: number;
    failures: number;
    aiCostUsd: number;
    tokens: number;
    avgCostPerRequestUsd: number;
  }>;
  timeline: Array<{
    date: string;
    netRevenueUsd: number;
    aiCostUsd: number;
    paymentFeesUsd: number;
    contributionUsd: number;
  }>;
}

export function UnitEconomicsView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead =
    permissions.includes("analytics.read") || permissions.includes("payments.read");
  const canConfigure = permissions.includes("settings.write");

  const [days, setDays] = useState("30");
  const [data, setData] = useState<UnitEconomicsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<UnitEconomicsConfig | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ days });
      const res = await apiRequest<UnitEconomicsResponse>(
        `/api/admin/growth/unit-economics${qs}`,
      );
      setData(res);
      setDraft(res.config);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load unit economics.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [days, refreshKey]);

  if (!canRead) return <PermissionDeniedState permission="analytics.read" />;

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest("/api/admin/growth/unit-economics/config", {
        method: "PUT",
        body: JSON.stringify({ ...draft, reason: reason.trim() }),
      });
      setModalOpen(false);
      setReason("");
      setNotice("Unit economics cost assumptions updated.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update cost assumptions.");
    } finally {
      setBusy(false);
    }
  };

  const handleExport = () => {
    if (!data) return;
    downloadCsv(
      `zebraka-unit-economics-${days}d.csv`,
      ["Date", "Net Revenue (USD eq)", "AI Cost (USD)", "Payment Fees (USD)", "Contribution (USD)"],
      data.timeline.map((t) => [
        t.date,
        t.netRevenueUsd,
        t.aiCostUsd,
        t.paymentFeesUsd,
        t.contributionUsd,
      ]),
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Unit Economics & Margin"
        description="Gross contribution computed from net revenue (less refunds) minus AI generation costs, modeled Chapa payment fees, and variable per-story costs."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Date range"
              value={days}
              onChange={(e) => setDays(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="365">Last 365 days</option>
            </select>
            {data && (
              <button
                type="button"
                onClick={handleExport}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            )}
            {canConfigure && draft && (
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Assumptions
              </button>
            )}
          </div>
        }
      />

      {error && <ErrorBanner message={error} onRetry={load} />}
      {notice && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 text-xs text-emerald-800">
          {notice}
        </div>
      )}

      {loading || !data ? (
        <LoadingSkeleton rows={6} />
      ) : (
        <>
          <div className="bg-white border border-slate-200 rounded-lg px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span className="font-mono text-slate-800">
              Gross Contribution = Net Revenue − AI Cost − Payment Fees − Other Variable Costs
            </span>
            <span>
              FX assumption: 1 USD ={" "}
              <strong className="font-mono text-slate-800">{data.config.etbPerUsdRate} ETB</strong> ·
              Fees: ETB {data.config.chapaEtbFeePercent}% / USD {data.config.chapaUsdFeePercent}%
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <StatTile
              label="Net Revenue (USD eq.)"
              value={formatUsd(data.summary.netRevenueUsd)}
              context={`${formatCurrencyMinor(data.summary.grossEtbMinor, "ETB")} + ${formatCurrencyMinor(data.summary.grossUsdMinor, "USD")} gross`}
            />
            <StatTile
              label="AI + Payment Costs"
              value={formatUsd(data.summary.aiCostUsd + data.summary.paymentFeesUsd)}
              context={`AI ${formatUsd(data.summary.aiCostUsd)} · Fees ${formatUsd(data.summary.paymentFeesUsd)}`}
            />
            <StatTile
              label="Gross Contribution"
              value={formatUsd(data.summary.grossContributionUsd)}
              context={`Other variable costs: ${formatUsd(data.summary.otherVariableCostUsd)}`}
              tone={
                data.summary.grossContributionUsd > 0
                  ? "positive"
                  : data.summary.grossContributionUsd < 0
                    ? "danger"
                    : "default"
              }
            />
            <StatTile
              label="Contribution Margin"
              value={
                data.summary.contributionMarginPct !== null
                  ? `${data.summary.contributionMarginPct}%`
                  : "—"
              }
              context={`ARPPU ${data.summary.arppuUsd !== null ? formatUsd(data.summary.arppuUsd) : "—"} · Cost/story ${data.summary.costPerStoryUsd !== null ? formatUsd(data.summary.costPerStoryUsd) : "—"}`}
              tone={
                data.summary.contributionMarginPct !== null &&
                data.summary.contributionMarginPct >= 50
                  ? "positive"
                  : data.summary.contributionMarginPct !== null &&
                      data.summary.contributionMarginPct < 0
                    ? "danger"
                    : "default"
              }
            />
          </div>

          <SectionCard
            title="Daily Revenue vs Variable Cost & Contribution (USD eq.)"
            description="Consolidated daily cashflow after refunds, modeled gateway fees, and Gemini generation cost"
          >
            {data.timeline.length === 0 ? (
              <EmptyState
                title="No financial or AI usage records in this window"
                description="Daily contribution trends populate once paymentOrders or generationRecords exist."
              />
            ) : (
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.timeline}
                    margin={{ top: 8, right: 8, left: -8, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: "#64748B" }} />
                    <YAxis tick={{ fontSize: 11, fill: "#64748B" }} />
                    <Tooltip
                      contentStyle={{
                        borderRadius: 6,
                        border: "1px solid #E2E8F0",
                        fontSize: 12,
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="netRevenueUsd" name="Net Revenue ($)" fill="#2563EB" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="aiCostUsd" name="AI Cost ($)" fill="#F59E0B" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="contributionUsd" name="Contribution ($)" fill="#059669" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </SectionCard>

          <SectionCard
            title="AI Cost Breakdown by Plan Tier & Language"
            description="Tracks free-tier burn alongside premium and bilingual (English/Amharic) token costs"
            padding={false}
          >
            {data.segments.length === 0 ? (
              <EmptyState
                title="No AI generation cost records yet"
                description="Per-segment cost rows appear once generationRecords documents are written."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-600">
                      <th className="px-5 py-3">Segment</th>
                      <th className="px-4 py-3 text-right">Requests</th>
                      <th className="px-4 py-3 text-right">Failures</th>
                      <th className="px-4 py-3 text-right">Total Tokens</th>
                      <th className="px-4 py-3 text-right">Avg / Request</th>
                      <th className="px-5 py-3 text-right">Total AI Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {data.segments.map((seg) => (
                      <tr key={seg.segment}>
                        <td className="px-5 py-3 font-medium text-slate-900">{seg.segment}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                          {formatNumber(seg.requests)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs text-red-700">
                          {formatNumber(seg.failures)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs text-slate-600">
                          {formatNumber(seg.tokens)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs text-slate-600">
                          {formatUsd(seg.avgCostPerRequestUsd)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums text-xs font-medium text-slate-900">
                          {formatUsd(seg.aiCostUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
        </>
      )}

      <ModalDialog
        open={modalOpen}
        title="Unit economics assumptions"
        description="Reference FX rate and payment gateway fee percentages stored in systemSettings/unitEconomicsConfig."
        onClose={() => setModalOpen(false)}
      >
        {draft && (
          <form onSubmit={handleSaveConfig} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Reference ETB per 1 USD</span>
                <input
                  type="number"
                  step="0.01"
                  min={1}
                  required
                  value={draft.etbPerUsdRate}
                  onChange={(e) => setDraft({ ...draft, etbPerUsdRate: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Chapa ETB fee (%)</span>
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  max={30}
                  required
                  value={draft.chapaEtbFeePercent}
                  onChange={(e) =>
                    setDraft({ ...draft, chapaEtbFeePercent: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Chapa USD fee (%)</span>
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  max={30}
                  required
                  value={draft.chapaUsdFeePercent}
                  onChange={(e) =>
                    setDraft({ ...draft, chapaUsdFeePercent: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  Other variable cost / story ($)
                </span>
                <input
                  type="number"
                  step="0.0001"
                  min={0}
                  required
                  value={draft.otherVariableCostPerStoryUsd}
                  onChange={(e) =>
                    setDraft({ ...draft, otherVariableCostPerStoryUsd: Number(e.target.value) })
                  }
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </label>
            </div>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-slate-700">Audit reason</span>
              <input
                type="text"
                required
                minLength={5}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Updated Chapa merchant fee schedule and ETB FX rate"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer disabled:opacity-50"
              >
                {busy ? "Saving…" : "Save assumptions"}
              </button>
            </div>
          </form>
        )}
      </ModalDialog>
    </div>
  );
}
