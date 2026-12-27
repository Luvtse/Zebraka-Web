import { useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiRequest, buildQuery } from "../lib/api";
import {
  formatCurrencyMinor,
  formatNumber,
  formatTimestamp,
  formatUsd,
  humanizeLabel,
  shortId,
} from "../lib/format";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  SectionCard,
  StatTile,
} from "../components/ui";

interface DashboardData {
  filters: {
    days: number;
    language: string;
    plan: string;
    country: string;
    availableCountries: string[];
  };
  kpis: {
    totalUsers: number;
    activeUsers: number;
    suspendedUsers: number;
    premiumUsers: number;
    freeUsers: number;
    totalStories: number;
    completedStories: number;
    completionRate: number | null;
    revenueEtbMinor: number;
    revenueUsdMinor: number;
    succeededOrders: number;
    pendingOrders: number;
    failedOrders: number;
    paymentSuccessRate: number | null;
    aiRequests: number;
    aiFailures: number;
    aiCostUsd: number;
    costPerStoryUsd: number | null;
    totalInputTokens: number;
    totalOutputTokens: number;
    errorRate: number | null;
    openReports: number;
  };
  languageSplit: Array<{ language: string; code: string; count: number }>;
  planSplit: Array<{ tier: string; count: number }>;
  timeline: Array<{ date: string; stories: number; completed: number; revenueEtb: number }>;
  recentAudit: Array<{
    auditId: string;
    actorAdminId: string;
    permissionUsed: string;
    action: string;
    targetType: string;
    targetId: string;
    reason?: string;
    createdAt: string;
  }>;
}

export function OverviewView({ refreshKey }: { refreshKey: number }) {
  const [days, setDays] = useState("30");
  const [language, setLanguage] = useState("all");
  const [plan, setPlan] = useState("all");
  const [country, setCountry] = useState("all");
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ days, language, plan, country });
      const res = await apiRequest<DashboardData>(`/api/admin/dashboard${qs}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load overview metrics.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [days, language, plan, country, refreshKey]);

  const kpis = data?.kpis;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description="Live operational metrics across users, stories, Chapa revenue, and AI usage. Private dream text is never exposed."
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
            <select
              aria-label="Filter by language"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All languages</option>
              <option value="en">English (en)</option>
              <option value="am">Amharic (am)</option>
            </select>
            <select
              aria-label="Filter by plan"
              value={plan}
              onChange={(e) => setPlan(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All plans</option>
              <option value="free">Free</option>
              <option value="premium">Premium</option>
            </select>
            <select
              aria-label="Filter by country"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All countries</option>
              {(data?.filters.availableCountries ?? []).map((cc) => (
                <option key={cc} value={cc}>
                  {cc}
                </option>
              ))}
            </select>
          </div>
        }
      />

      {error && <ErrorBanner message={error} onRetry={load} />}

      {loading && !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-28 bg-white border border-slate-200 rounded-lg p-5">
              <div className="h-3 w-24 bg-slate-100 rounded animate-pulse" />
              <div className="mt-4 h-7 w-20 bg-slate-100 rounded animate-pulse" />
              <div className="mt-3 h-3 w-32 bg-slate-100 rounded animate-pulse" />
            </div>
          ))}
        </div>
      ) : kpis ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <StatTile
              label="Registered Users"
              value={formatNumber(kpis.totalUsers)}
              context={`${formatNumber(kpis.activeUsers)} active · ${formatNumber(kpis.premiumUsers)} premium · ${formatNumber(kpis.suspendedUsers)} suspended`}
            />
            <StatTile
              label="Stories Generated"
              value={formatNumber(kpis.totalStories)}
              context={
                kpis.completionRate !== null
                  ? `${formatNumber(kpis.completedStories)} completed · ${kpis.completionRate}% completion`
                  : "No stories in selected range"
              }
            />
            <StatTile
              label="Verified Revenue (ETB)"
              value={formatCurrencyMinor(kpis.revenueEtbMinor, "ETB")}
              context={
                kpis.revenueUsdMinor > 0
                  ? `${formatCurrencyMinor(kpis.revenueUsdMinor, "USD")} USD · ${kpis.succeededOrders} paid orders`
                  : `${kpis.succeededOrders} paid · ${kpis.pendingOrders} pending · ${kpis.failedOrders} failed`
              }
            />
            <StatTile
              label="AI Generation Cost"
              value={formatUsd(kpis.aiCostUsd)}
              context={
                kpis.costPerStoryUsd !== null
                  ? `${formatUsd(kpis.costPerStoryUsd)}/story · ${kpis.errorRate ?? 0}% error rate`
                  : `${formatNumber(kpis.aiRequests)} requests logged`
              }
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <StatTile
              label="Payment Success Rate"
              value={kpis.paymentSuccessRate !== null ? `${kpis.paymentSuccessRate}%` : "—"}
              context="Calculated from succeeded vs failed/expired orders"
              tone={
                kpis.paymentSuccessRate === null
                  ? "default"
                  : kpis.paymentSuccessRate >= 90
                    ? "positive"
                    : "warning"
              }
            />
            <StatTile
              label="Total AI Tokens"
              value={formatNumber(kpis.totalInputTokens + kpis.totalOutputTokens)}
              context={`${formatNumber(kpis.totalInputTokens)} input · ${formatNumber(kpis.totalOutputTokens)} output`}
            />
            <StatTile
              label="Open Moderation Reports"
              value={formatNumber(kpis.openReports)}
              context="Pending staff review (dream prose hidden)"
              tone={kpis.openReports > 0 ? "warning" : "default"}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2">
              <SectionCard
                title="Story activity over time"
                description="Daily stories created vs completed within the selected range"
              >
                {data.timeline.length === 0 ? (
                  <EmptyState
                    title="No timeline data yet"
                    description="As Android users generate interactive stories, daily creation and completion trends will appear here automatically."
                  />
                ) : (
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={data.timeline} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis dataKey="date" tick={{ fontSize: 11, fill: "#64748B" }} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748B" }} />
                        <Tooltip
                          contentStyle={{
                            borderRadius: 6,
                            border: "1px solid #E2E8F0",
                            fontSize: 12,
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey="stories"
                          name="Created"
                          stroke="#2563EB"
                          fill="#DBEAFE"
                          strokeWidth={2}
                        />
                        <Area
                          type="monotone"
                          dataKey="completed"
                          name="Completed"
                          stroke="#0F172A"
                          fill="#E2E8F0"
                          strokeWidth={1.5}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </SectionCard>
            </div>

            <SectionCard
              title="Output language split"
              description="English vs Amharic story volume"
            >
              {data.languageSplit.every((l) => l.count === 0) ? (
                <EmptyState
                  title="No language activity yet"
                  description="Language breakdown populates once stories are saved in Firestore."
                />
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.languageSplit} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="language" tick={{ fontSize: 12, fill: "#334155" }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748B" }} />
                      <Tooltip
                        contentStyle={{
                          borderRadius: 6,
                          border: "1px solid #E2E8F0",
                          fontSize: 12,
                        }}
                      />
                      <Bar dataKey="count" name="Stories" fill="#2563EB" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </SectionCard>
          </div>

          <SectionCard
            title="Recent staff audit activity"
            description="Latest append-only records from adminAuditLogs"
            padding={false}
          >
            {loading && !data ? (
              <div className="px-5">
                <LoadingSkeleton rows={4} />
              </div>
            ) : data.recentAudit.length === 0 ? (
              <EmptyState
                title="No audit events logged yet"
                description="Administrative actions such as suspending users, adjusting credits, verifying payments, or changing pricing will appear here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                      <th className="py-2.5 px-5">Action</th>
                      <th className="py-2.5 px-4">Target</th>
                      <th className="py-2.5 px-4">Actor UID</th>
                      <th className="py-2.5 px-4">Permission</th>
                      <th className="py-2.5 px-5 text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {data.recentAudit.map((entry) => (
                      <tr key={entry.auditId} className="hover:bg-slate-50">
                        <td className="py-2.5 px-5 font-medium text-slate-900">
                          {humanizeLabel(entry.action)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">
                          {entry.targetType}/{shortId(entry.targetId, 14)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">
                          {shortId(entry.actorAdminId, 12)}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-500">
                          {entry.permissionUsed}
                        </td>
                        <td className="py-2.5 px-5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {formatTimestamp(entry.createdAt)}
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
    </div>
  );
}
