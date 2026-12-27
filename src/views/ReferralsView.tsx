import { Download, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
  ModalDialog,
  PageHeader,
  PermissionDeniedState,
  SectionCard,
  SegmentedTabs,
  StatTile,
  StatusText,
} from "../components/ui";
import { apiRequest } from "../lib/api";
import { downloadCsv } from "../lib/csv";
import { formatNumber, formatTimestamp, shortId } from "../lib/format";

interface ReferralConfig {
  enabled: boolean;
  rewardCreditsReferrer: number;
  rewardCreditsReferee: number;
  minCompletedStoriesForReward: number;
  maxRewardsPerReferrerPerMonth: number;
  blockSameDeviceOrIp: boolean;
  requireDifferentEmailDomainOrVerified: boolean;
}

interface ReferralCodeRow {
  codeId: string;
  code: string;
  ownerUserId: string;
  status: string;
  usesCount: number;
  rewardedCount: number;
  maxUses: number | null;
  expiresAt: string | null;
  createdAt: string;
}

interface ReferralEventRow {
  eventId: string;
  referralCode: string;
  referrerUserId: string;
  refereeUserId: string;
  eligibilityStatus: string;
  rewardStatus: string;
  completedStoriesCount: number;
  abuseFlags: string[];
  rewardCreditsReferrer: number;
  rewardCreditsReferee: number;
  rewardTransactionId: string | null;
  refereeRewardTransactionId: string | null;
  rejectionReason: string | null;
  createdAt: string;
  rewardedAt: string | null;
}

interface ReferralsResponse {
  config: ReferralConfig;
  summary: {
    totalCodes: number;
    activeCodes: number;
    totalAttributions: number;
    pendingEvents: number;
    rewardedEvents: number;
    rejectedOrBlockedEvents: number;
    totalCreditsGranted: number;
  };
  codes: ReferralCodeRow[];
  events: ReferralEventRow[];
}

type TabId = "events" | "codes" | "policy";

export function ReferralsView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead =
    permissions.includes("analytics.read") ||
    permissions.includes("users.read") ||
    permissions.includes("credits.read");
  const canManageCodes =
    permissions.includes("pricing.write") || permissions.includes("settings.write");
  const canGrant = permissions.includes("credits.adjust");
  const canReject =
    permissions.includes("moderation.action") || permissions.includes("credits.adjust");
  const canEditPolicy = permissions.includes("settings.write");

  const [tab, setTab] = useState<TabId>("events");
  const [data, setData] = useState<ReferralsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Modals
  const [createCodeOpen, setCreateCodeOpen] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [newOwnerUid, setNewOwnerUid] = useState("");
  const [newMaxUses, setNewMaxUses] = useState("");
  const [newCodeReason, setNewCodeReason] = useState("");

  const [grantTarget, setGrantTarget] = useState<ReferralEventRow | null>(null);
  const [grantReason, setGrantReason] = useState("");

  const [rejectTarget, setRejectTarget] = useState<ReferralEventRow | null>(null);
  const [rejectFlag, setRejectFlag] = useState("duplicate_device");
  const [rejectReason, setRejectReason] = useState("");

  const [policyDraft, setPolicyDraft] = useState<ReferralConfig | null>(null);
  const [policyReason, setPolicyReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<ReferralsResponse>("/api/admin/referrals");
      setData(res);
      setPolicyDraft(res.config);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load referrals.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshKey]);

  if (!canRead) return <PermissionDeniedState permission="analytics.read" />;

  const handleCreateCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest("/api/admin/referrals/codes", {
        method: "POST",
        body: JSON.stringify({
          code: newCode.trim().toUpperCase(),
          ownerUserId: newOwnerUid.trim(),
          maxUses: newMaxUses.trim() ? Number(newMaxUses) : null,
          reason: newCodeReason.trim(),
        }),
      });
      setCreateCodeOpen(false);
      setNewCode("");
      setNewOwnerUid("");
      setNewMaxUses("");
      setNewCodeReason("");
      setNotice("Referral code created.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create referral code.");
    } finally {
      setBusy(false);
    }
  };

  const handleCodeStatus = async (codeId: string, nextStatus: "active" | "paused" | "revoked") => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/referrals/codes/${encodeURIComponent(codeId)}/status`, {
        method: "PUT",
        body: JSON.stringify({
          status: nextStatus,
          reason: `Updated referral code status to ${nextStatus} via Control Center.`,
        }),
      });
      setNotice(`Code ${codeId} set to ${nextStatus}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update referral code.");
    } finally {
      setBusy(false);
    }
  };

  const handleGrantReward = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantTarget) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(
        `/api/admin/referrals/events/${encodeURIComponent(grantTarget.eventId)}/grant-reward`,
        {
          method: "POST",
          body: JSON.stringify({ reason: grantReason.trim() }),
        },
      );
      setGrantTarget(null);
      setGrantReason("");
      setNotice("Referral reward granted and reconciled in creditTransactions.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to grant referral reward.");
    } finally {
      setBusy(false);
    }
  };

  const handleRejectEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest(
        `/api/admin/referrals/events/${encodeURIComponent(rejectTarget.eventId)}/reject`,
        {
          method: "POST",
          body: JSON.stringify({
            abuseFlag: rejectFlag,
            reason: rejectReason.trim(),
          }),
        },
      );
      setRejectTarget(null);
      setRejectReason("");
      setNotice("Referral event rejected and flagged for abuse tracking.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reject referral event.");
    } finally {
      setBusy(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policyDraft) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest("/api/admin/referrals/config", {
        method: "PUT",
        body: JSON.stringify({
          ...policyDraft,
          reason: policyReason.trim(),
        }),
      });
      setPolicyReason("");
      setNotice("Referral reward policy saved.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save referral policy.");
    } finally {
      setBusy(false);
    }
  };

  const handleExportEvents = () => {
    if (!data) return;
    downloadCsv(
      "zebraka-referral-events.csv",
      [
        "Event ID",
        "Code",
        "Referrer UID",
        "Referee UID",
        "Eligibility",
        "Reward Status",
        "Abuse Flags",
        "Referrer Credits",
        "Referee Credits",
        "Referrer Ledger TX",
        "Created At",
      ],
      data.events.map((ev) => [
        ev.eventId,
        ev.referralCode,
        ev.referrerUserId,
        ev.refereeUserId,
        ev.eligibilityStatus,
        ev.rewardStatus,
        ev.abuseFlags.join(";"),
        ev.rewardCreditsReferrer,
        ev.rewardCreditsReferee,
        ev.rewardTransactionId ?? "",
        ev.createdAt,
      ]),
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Referrals & Attribution"
        description="Manage referral codes, review abuse checks, and issue idempotent backend credit rewards reconciled directly against the immutable credit ledger."
        actions={
          canManageCodes ? (
            <button
              type="button"
              onClick={() => setCreateCodeOpen(true)}
              className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New referral code
            </button>
          ) : null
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
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <StatTile
              label="Active Codes"
              value={formatNumber(data.summary.activeCodes)}
              context={`${formatNumber(data.summary.totalCodes)} total codes registered`}
            />
            <StatTile
              label="Attributed Signups"
              value={formatNumber(data.summary.totalAttributions)}
              context={`${formatNumber(data.summary.pendingEvents)} pending eligibility review`}
            />
            <StatTile
              label="Rewarded Referrals"
              value={formatNumber(data.summary.rewardedEvents)}
              context={`${formatNumber(data.summary.totalCreditsGranted)} credits granted to ledger`}
              tone="positive"
            />
            <StatTile
              label="Flagged / Blocked"
              value={formatNumber(data.summary.rejectedOrBlockedEvents)}
              context={
                data.config.enabled ? "Abuse guardrails active" : "Program currently paused"
              }
              tone={data.summary.rejectedOrBlockedEvents > 0 ? "warning" : "default"}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedTabs<TabId>
              value={tab}
              onChange={setTab}
              options={[
                { value: "events", label: `Attribution Events (${data.events.length})` },
                { value: "codes", label: `Referral Codes (${data.codes.length})` },
                { value: "policy", label: "Reward Policy" },
              ]}
            />
            {tab === "events" && (
              <button
                type="button"
                onClick={handleExportEvents}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Export CSV
              </button>
            )}
          </div>

          {tab === "events" && (
            <SectionCard
              title="Referral Attribution & Reward Queue"
              description="Rewards are granted atomically on the server into purchased_credits with idempotency keys and FREE_ALLOCATION ledger records."
              padding={false}
            >
              {data.events.length === 0 ? (
                <EmptyState
                  title="No referral attributions yet"
                  description="Attribution records appear in referralEvents when new customers sign up using a valid referral code."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-600">
                        <th className="px-5 py-3">Code</th>
                        <th className="px-4 py-3">Referrer → Referee</th>
                        <th className="px-4 py-3">Eligibility</th>
                        <th className="px-4 py-3">Reward</th>
                        <th className="px-4 py-3">Ledger TX</th>
                        <th className="px-4 py-3">Flags</th>
                        <th className="px-5 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {data.events.map((ev) => (
                        <tr key={ev.eventId}>
                          <td className="px-5 py-3 font-mono text-xs font-medium text-slate-900">
                            {ev.referralCode}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-600">
                            {shortId(ev.referrerUserId, 8)} → {shortId(ev.refereeUserId, 8)}
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={ev.eligibilityStatus} />
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={ev.rewardStatus} />
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                            {ev.rewardTransactionId ? shortId(ev.rewardTransactionId, 14) : "—"}
                          </td>
                          <td className="px-4 py-3 text-xs text-red-700 font-mono">
                            {ev.abuseFlags.length > 0 ? ev.abuseFlags.join(", ") : "—"}
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            {ev.rewardStatus === "pending" ? (
                              <div className="inline-flex items-center gap-2">
                                {canGrant && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setGrantTarget(ev);
                                      setGrantReason("");
                                    }}
                                    className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                                  >
                                    Grant reward
                                  </button>
                                )}
                                {canReject && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRejectTarget(ev);
                                      setRejectReason("");
                                    }}
                                    className="text-xs font-medium text-red-700 hover:underline cursor-pointer"
                                  >
                                    Reject
                                  </button>
                                )}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400">
                                {formatTimestamp(ev.rewardedAt ?? ev.createdAt)}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </SectionCard>
          )}

          {tab === "codes" && (
            <SectionCard
              title="Referral Codes"
              description="Active codes issued to creators, ambassadors, or customer accounts"
              padding={false}
            >
              {data.codes.length === 0 ? (
                <EmptyState
                  title="No referral codes created"
                  description="Create a code to track attribution and eligible credit payouts."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium text-slate-600">
                        <th className="px-5 py-3">Code</th>
                        <th className="px-4 py-3">Owner UID</th>
                        <th className="px-4 py-3 text-right">Signups</th>
                        <th className="px-4 py-3 text-right">Rewarded</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-5 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {data.codes.map((c) => (
                        <tr key={c.codeId}>
                          <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-900">
                            {c.code}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-600">
                            {shortId(c.ownerUserId, 14)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                            {formatNumber(c.usesCount)}
                            {c.maxUses !== null ? ` / ${formatNumber(c.maxUses)}` : ""}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                            {formatNumber(c.rewardedCount)}
                          </td>
                          <td className="px-4 py-3">
                            <StatusText status={c.status} />
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            {canManageCodes && c.status !== "revoked" && (
                              <div className="inline-flex items-center gap-3">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleCodeStatus(
                                      c.codeId,
                                      c.status === "active" ? "paused" : "active",
                                    )
                                  }
                                  className="text-xs font-medium text-slate-700 hover:underline cursor-pointer"
                                >
                                  {c.status === "active" ? "Pause" : "Activate"}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleCodeStatus(c.codeId, "revoked")}
                                  className="text-xs font-medium text-red-700 hover:underline cursor-pointer"
                                >
                                  Revoke
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </SectionCard>
          )}

          {tab === "policy" && policyDraft && (
            <SectionCard
              title="Referral Reward & Abuse Policy"
              description="Stored remotely in systemSettings/referralConfig and enforced on every backend payout."
            >
              <form onSubmit={handleSavePolicy} className="space-y-4 max-w-2xl">
                <label className="flex items-center gap-2 text-sm text-slate-800">
                  <input
                    type="checkbox"
                    disabled={!canEditPolicy}
                    checked={policyDraft.enabled}
                    onChange={(e) =>
                      setPolicyDraft({ ...policyDraft, enabled: e.target.checked })
                    }
                  />
                  Enable referral rewards program
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      Referrer credits per reward
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      disabled={!canEditPolicy}
                      value={policyDraft.rewardCreditsReferrer}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          rewardCreditsReferrer: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      Referee credits per reward
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      disabled={!canEditPolicy}
                      value={policyDraft.rewardCreditsReferee}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          rewardCreditsReferee: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      Min completed stories before reward
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={20}
                      disabled={!canEditPolicy}
                      value={policyDraft.minCompletedStoriesForReward}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          minCompletedStoriesForReward: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      Max rewards per referrer / month
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      disabled={!canEditPolicy}
                      value={policyDraft.maxRewardsPerReferrerPerMonth}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          maxRewardsPerReferrerPerMonth: Number(e.target.value),
                        })
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono"
                    />
                  </label>
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      disabled={!canEditPolicy}
                      checked={policyDraft.blockSameDeviceOrIp}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          blockSameDeviceOrIp: e.target.checked,
                        })
                      }
                    />
                    Block automated payouts when abuse flags (same device/IP, velocity) are present
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      disabled={!canEditPolicy}
                      checked={policyDraft.requireDifferentEmailDomainOrVerified}
                      onChange={(e) =>
                        setPolicyDraft({
                          ...policyDraft,
                          requireDifferentEmailDomainOrVerified: e.target.checked,
                        })
                      }
                    />
                    Require verified account eligibility before granting credits
                  </label>
                </div>

                {canEditPolicy && (
                  <>
                    <label className="block space-y-1 pt-2">
                      <span className="text-xs font-medium text-slate-700">
                        Audit reason (required)
                      </span>
                      <input
                        type="text"
                        required
                        minLength={5}
                        placeholder="e.g. Updated launch referral reward cap for Ethiopia campaign"
                        value={policyReason}
                        onChange={(e) => setPolicyReason(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                    >
                      {busy ? "Saving…" : "Save referral policy"}
                    </button>
                  </>
                )}
              </form>
            </SectionCard>
          )}
        </>
      )}

      {/* Create Referral Code Modal */}
      <ModalDialog
        open={createCodeOpen}
        title="Create referral code"
        description="Issue a unique uppercase referral code attributed to a user or ambassador."
        onClose={() => setCreateCodeOpen(false)}
      >
        <form onSubmit={handleCreateCode} className="space-y-4">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Code</span>
            <input
              type="text"
              required
              minLength={4}
              maxLength={20}
              placeholder="ZEBRAKA25"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value.toUpperCase())}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Owner User UID</span>
            <input
              type="text"
              required
              value={newOwnerUid}
              onChange={(e) => setNewOwnerUid(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Max uses (optional)</span>
            <input
              type="number"
              min={1}
              max={100000}
              value={newMaxUses}
              onChange={(e) => setNewMaxUses(e.target.value)}
              placeholder="Unlimited"
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Audit reason</span>
            <input
              type="text"
              required
              minLength={5}
              value={newCodeReason}
              onChange={(e) => setNewCodeReason(e.target.value)}
              placeholder="e.g. Addis campus launch ambassador"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateCodeOpen(false)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer disabled:opacity-50"
            >
              {busy ? "Creating…" : "Create code"}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Grant Reward Modal */}
      <ModalDialog
        open={Boolean(grantTarget)}
        title="Grant referral reward"
        description={
          grantTarget
            ? `Server validates completed story eligibility, self-referral blocks, monthly caps, and writes idempotent ledger entries for code ${grantTarget.referralCode}.`
            : undefined
        }
        onClose={() => setGrantTarget(null)}
      >
        <form onSubmit={handleGrantReward} className="space-y-4">
          {data && (
            <div className="bg-slate-50 border border-slate-200 rounded-md p-3 text-xs text-slate-700 space-y-1">
              <div>
                Referrer credit grant:{" "}
                <span className="font-mono font-semibold">
                  +{data.config.rewardCreditsReferrer}
                </span>{" "}
                purchased credits
              </div>
              <div>
                Referee credit grant:{" "}
                <span className="font-mono font-semibold">
                  +{data.config.rewardCreditsReferee}
                </span>{" "}
                purchased credits
              </div>
            </div>
          )}
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Audit reason (min 8 chars)</span>
            <input
              type="text"
              required
              minLength={8}
              value={grantReason}
              onChange={(e) => setGrantReason(e.target.value)}
              placeholder="Verified eligibility and clean referral history"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setGrantTarget(null)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 cursor-pointer disabled:opacity-50"
            >
              {busy ? "Granting…" : "Verify & grant credits"}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Reject Referral Modal */}
      <ModalDialog
        open={Boolean(rejectTarget)}
        title="Reject referral event"
        description="Marks the event ineligible, records an abuse flag, and blocks future reward payouts."
        onClose={() => setRejectTarget(null)}
      >
        <form onSubmit={handleRejectEvent} className="space-y-4">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Abuse / ineligibility flag</span>
            <select
              value={rejectFlag}
              onChange={(e) => setRejectFlag(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="duplicate_device">Duplicate device / IP</option>
              <option value="self_referral">Self-referral attempt</option>
              <option value="suspicious_velocity">Suspicious signup velocity</option>
              <option value="ineligible_account">Ineligible account</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-slate-700">Audit reason (min 8 chars)</span>
            <input
              type="text"
              required
              minLength={8}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Explain why this referral failed abuse review"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRejectTarget(null)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 text-xs font-medium text-white bg-red-600 rounded-md hover:bg-red-700 cursor-pointer disabled:opacity-50"
            >
              {busy ? "Rejecting…" : "Flag & reject"}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
