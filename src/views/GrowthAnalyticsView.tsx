import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  PermissionDeniedState,
  SectionCard,
  SegmentedTabs,
  StatTile,
} from "../components/ui";
import { apiRequest, buildQuery } from "../lib/api";
import { downloadCsv } from "../lib/csv";
import {
  formatCurrencyMinor,
  formatNumber,
  formatTimestamp,
  shortId,
} from "../lib/format";

interface GrowthAnalyticsResponse {
  filters: {
    days: number;
    language: string;
    country: string;
    availableCountries: string[];
  };
  summary: {
    registeredUsers: number;
    storiesCreated: number;
    storiesCompleted: number;
    storyShares: number;
    payingUsers: number;
    creditPackBuyers: number;
    premiumUsers: number;
    succeededOrders: number;
    freeToPaidRate: number | null;
    membershipRetentionRate: number | null;
    referredUsersCount: number;
    organicUsersCount: number;
    activeSubscriptions: number;
    churnedSubscriptions: number;
  };
  funnel: Array<{ stage: string; users: number }>;
  cohorts: Array<{
    week: string;
    size: number;
    w1Pct: number | null;
    w2Pct: number | null;
    w3Pct: number | null;
    w4Pct: number | null;
  }>;
  countries: Array<{
    country: string;
    users: number;
    stories: number;
    completed: number;
    payingUsers: number;
    conversionRate: number | null;
    revenueEtbMinor: number;
    revenueUsdMinor: number;
  }>;
  languages: Array<{
    language: string;
    code: "en" | "am";
    users: number;
    stories: number;
    completed: number;
    completionRate: number | null;
    shares: number;
    payingUsers: number;
    conversionRate: number | null;
  }>;
  topEvents: Array<{ eventName: string; count: number }>;
}

interface AnalyticsEventRow {
  eventId: string;
  eventName: string;
  userId: string | null;
  language: string | null;
  countryCode: string | null;
  source: string | null;
  metadata: Record<string, string | number | boolean>;
  createdAt: string;
}

interface EventsResponse {
  events: AnalyticsEventRow[];
  eventNames: string[];
}

type TabId = "funnel" | "markets" | "events";

function cohortCellTone(pct: number | null): string {
  if (pct === null) return "text-slate-300 bg-slate-50";
  if (pct >= 40) return "text-emerald-900 bg-emerald-100/80";
  if (pct >= 20) return "text-emerald-800 bg-emerald-50";
  if (pct > 0) return "text-blue-800 bg-blue-50";
  return "text-slate-500 bg-white";
}

export function GrowthAnalyticsView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("analytics.read");
  const [tab, setTab] = useState<TabId>("funnel");
  const [days, setDays] = useState("30");
  const [language, setLanguage] = useState("all");
  const [country, setCountry] = useState("all");
  const [eventFilter, setEventFilter] = useState("all");

  const [data, setData] = useState<GrowthAnalyticsResponse | null>(null);
  const [eventsData, setEventsData] = useState<EventsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ days, language, country });
      setData(await apiRequest<GrowthAnalyticsResponse>(`/api/admin/growth/analytics${qs}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load growth analytics.");
    } finally {
      setLoading(false);
    }
  };

  const loadEvents = async () => {
    if (!canRead) return;
    setEventsLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ eventName: eventFilter });
      setEventsData(await apiRequest<EventsResponse>(`/api/admin/growth/events${qs}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load analytics events.");
    } finally {
      setEventsLoading(false);
    }
  };

  useEffect(() => {
    void loadAnalytics();
  }, [days, language, country, refreshKey]);

  useEffect(() => {
    if (tab === "events") {
      void loadEvents();
    }
  }, [tab, eventFilter, refreshKey]);

  if (!canRead) return <PermissionDeniedState permission="analytics.read" />;

  const handleExportMarkets = () => {
    if (!data) return;
    downloadCsv(
      `zebraka-markets-${days}d.csv`,
      ["Country", "Users", "Stories", "Completed", "Paying Users", "Conversion %", "ETB Revenue", "USD Revenue"],
      data.countries.map((c) => [
        c.country,
        c.users,
        c.stories,
        c.completed,
        c.payingUsers,
        c.conversionRate ?? "",
        (c.revenueEtbMinor / 100).toFixed(2),
        (c.revenueUsdMinor / 100).toFixed(2),
      ]),
    );
  };

  const handleExportCohorts = () => {
    if (!data) return;
    downloadCsv(
      `zebraka-cohorts-${days}d.csv`,
      ["Cohort Week", "Cohort Size", "Week 1 %", "Week 2 %", "Week 3 %", "Week 4 %"],
      data.cohorts.map((c) => [
        c.week,
        c.size,
        c.w1Pct ?? "",
        c.w2Pct ?? "",
        c.w3Pct ?? "",
        c.w4Pct ?? "",
      ]),
    );
  };

  const handleExportEvents = () => {
    if (!eventsData) return;
    downloadCsv(
      "zebraka-analytics-events.csv",
      ["Event ID", "Event Name", "User ID", "Language", "Country", "Source", "Created At"],
      eventsData.events.map((e) => [
        e.eventId,
        e.eventName,
        e.userId ?? "",
        e.language ?? "",
        e.countryCode ?? "",
        e.source ?? "",
        e.createdAt,
      ]),
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Growth & Funnels"
        description="Acquisition, story completion, sharing, free-to-paid conversion, weekly retention cohorts, and market breakdown from aggregated events. Private dream text is never read."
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
              aria-label="Language filter"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All languages</option>
              <option value="en">English (en)</option>
              <option value="am">Amharic (am)</option>
            </select>
            <select
              aria-label="Country filter"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All countries</option>
              {(data?.filters.availableCountries ?? []).map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<TabId>
          value={tab}
          onChange={setTab}
          options={[
            { value: "funnel", label: "Funnel & Cohorts" },
            { value: "markets", label: "Markets & Languages" },
            { value: "events", label: "Event Log" },
          ]}
        />
        {tab === "funnel" && data && (
          <button
            type="button"
            onClick={handleExportCohorts}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export cohorts CSV
          </button>
        )}
        {tab === "markets" && data && (
          <button
            type="button"
            onClick={handleExportMarkets}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export markets CSV
          </button>
        )}
        {tab === "events" && eventsData && (
          <button
            type="button"
            onClick={handleExportEvents}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export events CSV
          </button>
        )}
      </div>

      {error && (
        <ErrorBanner
          message={error}
          onRetry={tab === "events" ? loadEvents : loadAnalytics}
        />
      )}

      {tab === "funnel" && (
        loading || !data ? (
          <LoadingSkeleton rows={6} />
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              <StatTile
                label="Free → Paid Conversion"
                value={
                  data.summary.freeToPaidRate !== null
                    ? `${data.summary.freeToPaidRate}%`
                    : "—"
                }
                context={`${formatNumber(data.summary.payingUsers)} paying of ${formatNumber(data.summary.registeredUsers)} users`}
              />
              <StatTile
                label="Story Share Events"
                value={formatNumber(data.summary.storyShares)}
                context={`${formatNumber(data.summary.storiesCompleted)} completed · ${formatNumber(data.summary.storiesCreated)} created`}
              />
              <StatTile
                label="Membership Retention"
                value={
                  data.summary.membershipRetentionRate !== null
                    ? `${data.summary.membershipRetentionRate}%`
                    : "—"
                }
                context={`${formatNumber(data.summary.activeSubscriptions)} active · ${formatNumber(data.summary.churnedSubscriptions)} ended`}
                tone={
                  data.summary.membershipRetentionRate !== null &&
                  data.summary.membershipRetentionRate >= 70
                    ? "positive"
                    : "default"
                }
              />
              <StatTile
                label="Acquisition Mix"
                value={`${formatNumber(data.summary.referredUsersCount)} ref`}
                context={`${formatNumber(data.summary.organicUsersCount)} organic · ${formatNumber(data.summary.creditPackBuyers)} credit buyers`}
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <SectionCard
                title="Conversion Funnel"
                description="Unique users progressing from registration to paid membership"
              >
                {data.funnel.every((f) => f.users === 0) ? (
                  <EmptyState
                    title="No funnel activity yet"
                    description="Funnel stages populate automatically as customers register, create stories, share cards, and purchase credits."
                  />
                ) : (
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={data.funnel}
                        layout="vertical"
                        margin={{ top: 4, right: 16, left: 12, bottom: 4 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis
                          type="number"
                          allowDecimals={false}
                          tick={{ fontSize: 11, fill: "#64748B" }}
                        />
                        <YAxis
                          type="category"
                          dataKey="stage"
                          width={108}
                          tick={{ fontSize: 11, fill: "#334155" }}
                        />
                        <Tooltip
                          contentStyle={{
                            borderRadius: 6,
                            border: "1px solid #E2E8F0",
                            fontSize: 12,
                          }}
                        />
                        <Bar
                          dataKey="users"
                          name="Users"
                          fill="#2563EB"
                          radius={[0, 4, 4, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </SectionCard>

              <SectionCard
                title="Top Tracked Events"
                description="Most frequent aggregated events recorded in analyticsEvents"
              >
                {data.topEvents.length === 0 ? (
                  <EmptyState
                    title="No analytics events yet"
                    description="Event counts appear here as the Android app writes non-sensitive lifecycle events (story_created, story_shared, etc.)."
                  />
                ) : (
                  <div className="space-y-2.5">
                    {data.topEvents.map((ev) => {
                      const max = data.topEvents[0]?.count || 1;
                      const pct = Math.max(4, Math.round((ev.count / max) * 100));
                      return (
                        <div key={ev.eventName} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-mono text-slate-800">{ev.eventName}</span>
                            <span className="font-mono tabular-nums text-slate-600">
                              {formatNumber(ev.count)}
                            </span>
                          </div>
                          <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-slate-900 rounded-full"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </SectionCard>
            </div>

            <SectionCard
              title="Weekly Signup Retention Cohorts"
              description="Percentage of each weekly signup cohort returning with story or event activity in subsequent weeks. Future windows remain blank."
              padding={false}
            >
              {data.cohorts.length === 0 ? (
                <EmptyState
                  title="No retention cohorts yet"
                  description="Weekly cohorts require user signup timestamps and subsequent story or app activity records."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-600">
                        <th className="px-5 py-3">Signup Week</th>
                        <th className="px-4 py-3 text-right">Users</th>
                        <th className="px-4 py-3 text-center">Week 1</th>
                        <th className="px-4 py-3 text-center">Week 2</th>
                        <th className="px-4 py-3 text-center">Week 3</th>
                        <th className="px-4 py-3 text-center">Week 4</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {data.cohorts.map((c) => (
                        <tr key={c.week}>
                          <td className="px-5 py-3 font-mono text-xs text-slate-900">
                            {c.week}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs text-slate-700">
                            {formatNumber(c.size)}
                          </td>
                          {[c.w1Pct, c.w2Pct, c.w3Pct, c.w4Pct].map((pct, i) => (
                            <td
                              key={i}
                              className={`px-4 py-3 text-center font-mono tabular-nums text-xs font-medium ${cohortCellTone(pct)}`}
                            >
                              {pct !== null ? `${pct}%` : "—"}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </SectionCard>
          </div>
        )
      )}

      {tab === "markets" && (
        loading || !data ? (
          <LoadingSkeleton rows={6} />
        ) : (
          <div className="space-y-6">
            <SectionCard
              title="English vs Amharic Performance"
              description="Engagement, story completion, sharing, and paid conversion by launch language"
              padding={false}
            >
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-600">
                      <th className="px-5 py-3">Language</th>
                      <th className="px-4 py-3 text-right">Users</th>
                      <th className="px-4 py-3 text-right">Stories</th>
                      <th className="px-4 py-3 text-right">Completion</th>
                      <th className="px-4 py-3 text-right">Shares</th>
                      <th className="px-4 py-3 text-right">Paying Users</th>
                      <th className="px-5 py-3 text-right">Conversion</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {data.languages.map((l) => (
                      <tr key={l.code}>
                        <td className="px-5 py-3 font-medium text-slate-900">
                          {l.language}{" "}
                          <span className="font-mono text-xs text-slate-500">({l.code})</span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                          {formatNumber(l.users)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                          {formatNumber(l.stories)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                          {l.completionRate !== null ? `${l.completionRate}%` : "—"}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                          {formatNumber(l.shares)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                          {formatNumber(l.payingUsers)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums text-xs font-medium text-slate-900">
                          {l.conversionRate !== null ? `${l.conversionRate}%` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </SectionCard>

            <SectionCard
              title="Country & Regional Markets"
              description="Ethiopia and international market adoption with currency-separated revenue"
              padding={false}
            >
              {data.countries.length === 0 ? (
                <EmptyState
                  title="No regional data yet"
                  description="Country metrics populate once users have countryCode values recorded on their profiles."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-600">
                        <th className="px-5 py-3">Country</th>
                        <th className="px-4 py-3 text-right">Users</th>
                        <th className="px-4 py-3 text-right">Stories</th>
                        <th className="px-4 py-3 text-right">Paying Users</th>
                        <th className="px-4 py-3 text-right">Conversion</th>
                        <th className="px-4 py-3 text-right">Revenue (ETB)</th>
                        <th className="px-5 py-3 text-right">Revenue (USD)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {data.countries.map((c) => (
                        <tr key={c.country}>
                          <td className="px-5 py-3 font-mono text-xs font-medium text-slate-900">
                            {c.country}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                            {formatNumber(c.users)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                            {formatNumber(c.stories)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                            {formatNumber(c.payingUsers)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                            {c.conversionRate !== null ? `${c.conversionRate}%` : "—"}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs text-slate-800">
                            {formatCurrencyMinor(c.revenueEtbMinor, "ETB")}
                          </td>
                          <td className="px-5 py-3 text-right font-mono tabular-nums text-xs text-slate-800">
                            {formatCurrencyMinor(c.revenueUsdMinor, "USD")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </SectionCard>
          </div>
        )
      )}

      {tab === "events" && (
        <SectionCard
          title="Aggregated Event Stream"
          description="Only allowlisted non-sensitive event fields are returned from analyticsEvents."
          actions={
            <select
              aria-label="Event name filter"
              value={eventFilter}
              onChange={(e) => setEventFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All events</option>
              {(eventsData?.eventNames ?? []).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          }
          padding={false}
        >
          {eventsLoading || !eventsData ? (
            <div className="p-5">
              <LoadingSkeleton rows={5} />
            </div>
          ) : eventsData.events.length === 0 ? (
            <EmptyState
              title="No analytics events found"
              description="Lifecycle events such as story_created, story_completed, and story_shared will appear here once emitted."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-600">
                    <th className="px-5 py-3">Event</th>
                    <th className="px-4 py-3">User</th>
                    <th className="px-4 py-3">Lang</th>
                    <th className="px-4 py-3">Country</th>
                    <th className="px-4 py-3">Metadata</th>
                    <th className="px-5 py-3 text-right">Recorded</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {eventsData.events.map((ev) => (
                    <tr key={ev.eventId}>
                      <td className="px-5 py-3 font-mono text-xs font-medium text-slate-900">
                        {ev.eventName}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600">
                        {shortId(ev.userId, 12)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {ev.language ?? "—"}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700">
                        {ev.countryCode ?? "—"}
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-slate-500 max-w-xs truncate">
                        {Object.keys(ev.metadata).length > 0
                          ? Object.entries(ev.metadata)
                              .map(([k, v]) => `${k}=${String(v)}`)
                              .join(" · ")
                          : "—"}
                      </td>
                      <td className="px-5 py-3 text-right text-xs text-slate-500 whitespace-nowrap">
                        {formatTimestamp(ev.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      )}
    </div>
  );
}
