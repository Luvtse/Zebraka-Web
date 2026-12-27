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
import { apiRequest, buildQuery } from "../lib/api";
import { formatNumber } from "../lib/format";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  PageHeader,
  PermissionDeniedState,
  SectionCard,
  StatTile,
} from "../components/ui";

interface StoryAnalyticsResponse {
  days: number;
  languageFilter: string;
  summary: {
    totalStories: number;
    completedStories: number;
    inProgressStories: number;
    deletedStories: number;
    completionRate: number | null;
    avgSceneCount: number | null;
    reportedStoriesCount: number;
    openReports: number;
  };
  languageFlow: Array<{ pair: string; count: number }>;
  sceneDistribution: Array<{ scenes: string; count: number }>;
  timeline: Array<{ date: string; total: number; completed: number }>;
}

export function StoryAnalyticsView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead =
    permissions.includes("analytics.read") || permissions.includes("moderation.read");

  const [days, setDays] = useState("30");
  const [language, setLanguage] = useState("all");
  const [data, setData] = useState<StoryAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const qs = buildQuery({ days, language });
      setData(await apiRequest<StoryAnalyticsResponse>(`/api/admin/stories/analytics${qs}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load story analytics.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [days, language, refreshKey]);

  if (!canRead) return <PermissionDeniedState permission="analytics.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Story Analytics"
        description="Aggregate generation volume, completion trends, scene depth, and language-pair routing. Original dream text and scene prose are strictly excluded."
        actions={
          <div className="flex items-center gap-2">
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
              aria-label="Output language"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
            >
              <option value="all">All languages</option>
              <option value="en">English (en)</option>
              <option value="am">Amharic (am)</option>
            </select>
          </div>
        }
      />

      {error && <ErrorBanner message={error} onRetry={load} />}

      {loading || !data ? (
        <LoadingSkeleton rows={6} />
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <StatTile
              label="Total Stories"
              value={formatNumber(data.summary.totalStories)}
              context={`${data.summary.inProgressStories} in progress · ${data.summary.deletedStories} deleted`}
            />
            <StatTile
              label="Completion Rate"
              value={data.summary.completionRate !== null ? `${data.summary.completionRate}%` : "—"}
              context={`${formatNumber(data.summary.completedStories)} completed stories`}
            />
            <StatTile
              label="Average Scene Count"
              value={data.summary.avgSceneCount !== null ? String(data.summary.avgSceneCount) : "—"}
              context="Free tier default 3 · Premium default 5"
            />
            <StatTile
              label="Reported Stories"
              value={formatNumber(data.summary.reportedStoriesCount)}
              context={`${formatNumber(data.summary.openReports)} open reports pending review`}
              tone={data.summary.openReports > 0 ? "warning" : "default"}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <SectionCard
              title="Input → Output language pairs"
              description="Automatic input detection vs user-selected story output"
            >
              {data.languageFlow.every((l) => l.count === 0) ? (
                <EmptyState
                  title="No language flow data yet"
                  description="Language-pair routing counts appear as English and Amharic stories are saved."
                />
              ) : (
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.languageFlow} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="pair" tick={{ fontSize: 12, fill: "#334155" }} />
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

            <SectionCard
              title="Scene count distribution"
              description="How deeply readers progress through generated stories"
            >
              {data.sceneDistribution.length === 0 ? (
                <EmptyState
                  title="No scene depth data yet"
                  description="Scene count histograms populate once story metadata is written to Firestore."
                />
              ) : (
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={data.sceneDistribution}
                      margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                      <XAxis dataKey="scenes" tick={{ fontSize: 11, fill: "#334155" }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748B" }} />
                      <Tooltip
                        contentStyle={{
                          borderRadius: 6,
                          border: "1px solid #E2E8F0",
                          fontSize: 12,
                        }}
                      />
                      <Bar dataKey="count" name="Stories" fill="#0F172A" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </SectionCard>
          </div>
        </>
      )}
    </div>
  );
}
