import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { apiRequest } from "../lib/api";
import { formatCurrencyMinor, formatTimestamp } from "../lib/format";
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

interface PricingPkg {
  packageId: string;
  version: number;
  active: boolean;
  kind: "credit_pack" | "membership";
  nameEn: string;
  nameAm: string;
  creditsGranted: number;
  planTier?: string;
  pricesByCurrency: Record<string, number | undefined>;
  updatedAt: string;
}

interface PromoItem {
  code: string;
  description: string;
  discountPercent: number;
  bonusCredits: number;
  maxRedemptions: number;
  redeemedCount: number;
  expiresAt: string;
  active: boolean;
  updatedAt: string;
}

export function PricingView({
  permissions,
  refreshKey,
}: {
  permissions: ReadonlyArray<string>;
  refreshKey: number;
}) {
  const canRead = permissions.includes("pricing.read");
  const canWrite = permissions.includes("pricing.write");

  const [tab, setTab] = useState<"packages" | "promotions">("packages");
  const [packages, setPackages] = useState<PricingPkg[]>([]);
  const [promotions, setPromotions] = useState<PromoItem[]>([]);
  const [usdApproved, setUsdApproved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);

  // Edit / Create package modal
  const [editing, setEditing] = useState<PricingPkg | null>(null);
  const [creatingPkg, setCreatingPkg] = useState(false);
  const [pkgId, setPkgId] = useState("");
  const [kind, setKind] = useState<"credit_pack" | "membership">("credit_pack");
  const [active, setActive] = useState(true);
  const [nameEn, setNameEn] = useState("");
  const [nameAm, setNameAm] = useState("");
  const [credits, setCredits] = useState("5");
  const [etbMinor, setEtbMinor] = useState("5000");
  const [usdMinor, setUsdMinor] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Promo modal
  const [promoOpen, setPromoOpen] = useState(false);
  const [promoCode, setPromoCode] = useState("");
  const [promoDesc, setPromoDesc] = useState("");
  const [promoPct, setPromoPct] = useState("0");
  const [promoBonus, setPromoBonus] = useState("2");
  const [promoMax, setPromoMax] = useState("100");
  const [promoExp, setPromoExp] = useState("2027-06-30");
  const [promoActive, setPromoActive] = useState(true);
  const [promoReason, setPromoReason] = useState("");
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoError, setPromoError] = useState<string | null>(null);

  const load = async () => {
    if (!canRead) return;
    setLoading(true);
    setError(null);
    try {
      if (tab === "packages") {
        const res = await apiRequest<{ packages: PricingPkg[]; usdApproved: boolean }>(
          "/api/admin/pricing",
        );
        setPackages(res.packages);
        setUsdApproved(res.usdApproved);
      } else {
        const res = await apiRequest<{ promotions: PromoItem[] }>("/api/admin/promotions");
        setPromotions(res.promotions);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load pricing data.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [tab, refreshKey]);

  const seedDefaults = async () => {
    setSeeding(true);
    setError(null);
    try {
      await apiRequest("/api/admin/pricing/seed-defaults", { method: "POST" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to initialize default catalog.");
    } finally {
      setSeeding(false);
    }
  };

  const openEdit = (pkg: PricingPkg) => {
    setCreatingPkg(false);
    setEditing(pkg);
    setPkgId(pkg.packageId);
    setKind(pkg.kind);
    setActive(pkg.active);
    setNameEn(pkg.nameEn);
    setNameAm(pkg.nameAm);
    setCredits(String(pkg.creditsGranted));
    setEtbMinor(String(pkg.pricesByCurrency.ETB ?? 0));
    setUsdMinor(
      typeof pkg.pricesByCurrency.USD === "number" ? String(pkg.pricesByCurrency.USD) : "",
    );
    setReason("");
    setSaveError(null);
  };

  const openCreate = () => {
    setEditing(null);
    setCreatingPkg(true);
    setPkgId("");
    setKind("credit_pack");
    setActive(true);
    setNameEn("");
    setNameAm("");
    setCredits("10");
    setEtbMinor("9000");
    setUsdMinor("");
    setReason("");
    setSaveError(null);
  };

  const handleSavePackage = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      if (creatingPkg) {
        await apiRequest("/api/admin/pricing", {
          method: "POST",
          body: JSON.stringify({
            packageId: pkgId.trim(),
            kind,
            active,
            nameEn: nameEn.trim(),
            nameAm: nameAm.trim(),
            creditsGranted: Number(credits),
            planTier: kind === "membership" ? "premium" : undefined,
            priceEtbMinor: Number(etbMinor),
            priceUsdMinor: usdMinor.trim() ? Number(usdMinor) : null,
            reason: reason.trim(),
          }),
        });
      } else if (editing) {
        await apiRequest(`/api/admin/pricing/${encodeURIComponent(editing.packageId)}`, {
          method: "PUT",
          body: JSON.stringify({
            active,
            nameEn: nameEn.trim(),
            nameAm: nameAm.trim(),
            creditsGranted: Number(credits),
            priceEtbMinor: Number(etbMinor),
            priceUsdMinor: usdMinor.trim() ? Number(usdMinor) : null,
            reason: reason.trim(),
          }),
        });
      }
      setEditing(null);
      setCreatingPkg(false);
      await load();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save package.");
    } finally {
      setSaving(false);
    }
  };

  const handleSavePromo = async (e: React.FormEvent) => {
    e.preventDefault();
    setPromoBusy(true);
    setPromoError(null);
    try {
      await apiRequest("/api/admin/promotions", {
        method: "POST",
        body: JSON.stringify({
          code: promoCode.trim().toUpperCase(),
          description: promoDesc.trim(),
          discountPercent: Number(promoPct),
          bonusCredits: Number(promoBonus),
          maxRedemptions: Number(promoMax),
          expiresAt: promoExp.trim(),
          active: promoActive,
          reason: promoReason.trim(),
        }),
      });
      setPromoOpen(false);
      await load();
    } catch (err) {
      setPromoError(err instanceof Error ? err.message : "Failed to save promotion.");
    } finally {
      setPromoBusy(false);
    }
  };

  if (!canRead) return <PermissionDeniedState permission="pricing.read" />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pricing & Promotions"
        description={`Versioned credit packs, membership plans, and launch promotions. USD checkout is currently ${usdApproved ? "enabled" : "gated off (CHAPA_USD_ENABLED=false)"}.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              options={[
                { value: "packages", label: "Packages" },
                { value: "promotions", label: "Promotions" },
              ]}
              value={tab}
              onChange={setTab}
            />
            {canWrite && tab === "packages" && (
              <button
                type="button"
                onClick={openCreate}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                New package
              </button>
            )}
            {canWrite && tab === "promotions" && (
              <button
                type="button"
                onClick={() => {
                  setPromoCode("");
                  setPromoDesc("");
                  setPromoPct("0");
                  setPromoBonus("2");
                  setPromoMax("100");
                  setPromoExp("2027-06-30");
                  setPromoActive(true);
                  setPromoReason("");
                  setPromoError(null);
                  setPromoOpen(true);
                }}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                New promotion
              </button>
            )}
          </div>
        }
      />

      {error && <ErrorBanner message={error} onRetry={load} />}

      {tab === "packages" ? (
        <SectionCard padding={false} title="Active catalog">
          {loading ? (
            <div className="px-5">
              <LoadingSkeleton rows={4} />
            </div>
          ) : packages.length === 0 ? (
            <EmptyState
              title="No pricing packages configured"
              description="Initialize the 3 default experiment packages from the Master Blueprint (Starter 50 ETB, Creator 150 ETB, Premium Monthly 250 ETB) to begin managing remote pricing."
              action={
                canWrite ? (
                  <button
                    type="button"
                    disabled={seeding}
                    onClick={() => void seedDefaults()}
                    className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md cursor-pointer disabled:opacity-60"
                  >
                    {seeding ? "Initializing…" : "Initialize default catalog"}
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-5">Package</th>
                    <th className="py-2.5 px-4">Kind · Version</th>
                    <th className="py-2.5 px-4 text-right">Credits</th>
                    <th className="py-2.5 px-4 text-right">ETB Price</th>
                    <th className="py-2.5 px-4 text-right">USD (gated)</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Updated</th>
                    <th className="py-2.5 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {packages.map((p) => (
                    <tr key={p.packageId} className="hover:bg-slate-50">
                      <td className="py-3 px-5">
                        <div className="font-medium text-slate-900">{p.nameEn}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{p.nameAm}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-600 font-mono">
                        {p.kind} · v{p.version}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                        {p.creditsGranted}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                        {typeof p.pricesByCurrency.ETB === "number"
                          ? formatCurrencyMinor(p.pricesByCurrency.ETB, "ETB")
                          : "—"}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500">
                        {typeof p.pricesByCurrency.USD === "number"
                          ? formatCurrencyMinor(p.pricesByCurrency.USD, "USD")
                          : "—"}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={p.active ? "active" : "inactive"} />
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatTimestamp(p.updatedAt)}
                      </td>
                      <td className="py-3 px-5 text-right">
                        {canWrite ? (
                          <button
                            type="button"
                            onClick={() => openEdit(p)}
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
      ) : (
        <SectionCard padding={false} title="Promotions & bonus credit rules">
          {loading ? (
            <div className="px-5">
              <LoadingSkeleton rows={4} />
            </div>
          ) : promotions.length === 0 ? (
            <EmptyState
              title="No promotions configured"
              description="Create launch discount codes or bonus-credit campaigns stored in systemSettings/promotionsConfig."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-5">Code</th>
                    <th className="py-2.5 px-4">Description</th>
                    <th className="py-2.5 px-4 text-right">Discount / Bonus</th>
                    <th className="py-2.5 px-4 text-right">Redemptions</th>
                    <th className="py-2.5 px-4">Expires</th>
                    <th className="py-2.5 px-5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {promotions.map((pr) => (
                    <tr key={pr.code} className="hover:bg-slate-50">
                      <td className="py-2.5 px-5 font-mono font-semibold text-slate-900">
                        {pr.code}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">{pr.description}</td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                        {pr.discountPercent}% · +{pr.bonusCredits} cr
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                        {pr.redeemedCount} / {pr.maxRedemptions}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-500">{pr.expiresAt}</td>
                      <td className="py-2.5 px-5">
                        <StatusText status={pr.active ? "active" : "inactive"} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      )}

      <ModalDialog
        open={creatingPkg || Boolean(editing)}
        title={
          creatingPkg
            ? "Create pricing package"
            : editing
              ? `Edit ${editing.packageId} (v${editing.version} → v${editing.version + 1})`
              : "Package"
        }
        description="Updates take effect for new checkout orders; existing locked order snapshots remain unchanged."
        onClose={() => {
          setEditing(null);
          setCreatingPkg(false);
        }}
      >
        <form onSubmit={handleSavePackage} className="space-y-4">
          {saveError && <ErrorBanner message={saveError} />}
          {creatingPkg && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Package ID</label>
                <input
                  required
                  value={pkgId}
                  onChange={(e) => setPkgId(e.target.value)}
                  placeholder="storyteller_pack"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Kind</label>
                <select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as "credit_pack" | "membership")}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="credit_pack">Credit pack</option>
                  <option value="membership">Membership</option>
                </select>
              </div>
            </div>
          )}
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            Active in storefront catalog
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">English name</label>
              <input
                required
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Amharic name</label>
              <input
                required
                value={nameAm}
                onChange={(e) => setNameAm(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Credits</label>
              <input
                required
                type="number"
                min={1}
                value={credits}
                onChange={(e) => setCredits(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ETB (santim)</label>
              <input
                required
                type="number"
                min={100}
                value={etbMinor}
                onChange={(e) => setEtbMinor(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">USD (cents)</label>
              <input
                type="number"
                min={50}
                value={usdMinor}
                onChange={(e) => setUsdMinor(e.target.value)}
                placeholder="Optional"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Audit reason</label>
            <input
              required
              minLength={5}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., Launch credit pack experiment"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setCreatingPkg(false);
              }}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 rounded-md disabled:opacity-60 cursor-pointer"
            >
              {saving ? "Saving…" : creatingPkg ? "Create package" : "Save new version"}
            </button>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={promoOpen}
        title="Create or update promotion"
        description="Stored remotely in systemSettings/promotionsConfig and logged to adminAuditLogs."
        onClose={() => setPromoOpen(false)}
      >
        <form onSubmit={handleSavePromo} className="space-y-4">
          {promoError && <ErrorBanner message={promoError} />}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Promo code</label>
              <input
                required
                value={promoCode}
                onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                placeholder="LAUNCH20"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Expiry date</label>
              <input
                required
                value={promoExp}
                onChange={(e) => setPromoExp(e.target.value)}
                placeholder="2027-06-30"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
            <input
              required
              value={promoDesc}
              onChange={(e) => setPromoDesc(e.target.value)}
              placeholder="Ethiopian launch welcome bonus"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Discount %</label>
              <input
                required
                type="number"
                min={0}
                max={90}
                value={promoPct}
                onChange={(e) => setPromoPct(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Bonus credits</label>
              <input
                required
                type="number"
                min={0}
                max={100}
                value={promoBonus}
                onChange={(e) => setPromoBonus(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Max uses</label>
              <input
                required
                type="number"
                min={1}
                value={promoMax}
                onChange={(e) => setPromoMax(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={promoActive}
              onChange={(e) => setPromoActive(e.target.checked)}
            />
            Active promotion
          </label>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Audit reason</label>
            <input
              required
              minLength={5}
              value={promoReason}
              onChange={(e) => setPromoReason(e.target.value)}
              placeholder="e.g., Launch referral cohort campaign"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPromoOpen(false)}
              className="px-3.5 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={promoBusy}
              className="px-4 py-2 text-xs font-medium text-white bg-[#2563EB] rounded-md disabled:opacity-60 cursor-pointer"
            >
              {promoBusy ? "Saving…" : "Save promotion"}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
