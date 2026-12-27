import type { AdminPermission } from "@zebraka/contracts";
import {
  BarChart3,
  BookOpen,
  Cpu,
  CreditCard,
  FileText,
  Languages,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  Repeat,
  Settings,
  Share2,
  Shield,
  ShieldAlert,
  Tag,
  TrendingUp,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { AuthMeResponse } from "./AuthGates";
import { BrandLogo } from "./ui";

export type NavSectionId =
  | "overview"
  | "users"
  | "story-analytics"
  | "payments"
  | "wallet"
  | "subscriptions"
  | "pricing"
  | "growth"
  | "referrals"
  | "unit-economics"
  | "ai-usage"
  | "languages"
  | "moderation"
  | "staff"
  | "audit-logs"
  | "settings";

interface NavItem {
  id: NavSectionId;
  label: string;
  group: string;
  icon: typeof LayoutDashboard;
  requiredAny: AdminPermission[];
}

export const NAV_ITEMS: ReadonlyArray<NavItem> = [
  {
    id: "overview",
    label: "Overview",
    group: "Platform",
    icon: LayoutDashboard,
    requiredAny: ["analytics.read", "users.read", "payments.read"],
  },
  {
    id: "users",
    label: "Users",
    group: "Platform",
    icon: Users,
    requiredAny: ["users.read"],
  },
  {
    id: "story-analytics",
    label: "Story Analytics",
    group: "Platform",
    icon: BookOpen,
    requiredAny: ["analytics.read", "moderation.read"],
  },
  {
    id: "payments",
    label: "Payments",
    group: "Monetization",
    icon: CreditCard,
    requiredAny: ["payments.read"],
  },
  {
    id: "wallet",
    label: "Credit Ledger",
    group: "Monetization",
    icon: Wallet,
    requiredAny: ["credits.read"],
  },
  {
    id: "subscriptions",
    label: "Memberships",
    group: "Monetization",
    icon: Repeat,
    requiredAny: ["credits.read", "payments.read"],
  },
  {
    id: "pricing",
    label: "Pricing & Promos",
    group: "Monetization",
    icon: Tag,
    requiredAny: ["pricing.read"],
  },
  {
    id: "growth",
    label: "Growth & Funnels",
    group: "Growth",
    icon: BarChart3,
    requiredAny: ["analytics.read"],
  },
  {
    id: "referrals",
    label: "Referrals",
    group: "Growth",
    icon: Share2,
    requiredAny: ["analytics.read", "users.read", "credits.read"],
  },
  {
    id: "unit-economics",
    label: "Unit Economics",
    group: "Growth",
    icon: TrendingUp,
    requiredAny: ["analytics.read", "payments.read"],
  },
  {
    id: "ai-usage",
    label: "AI Operations",
    group: "Operations",
    icon: Cpu,
    requiredAny: ["ai_usage.read"],
  },
  {
    id: "languages",
    label: "Languages",
    group: "Operations",
    icon: Languages,
    requiredAny: ["languages.read"],
  },
  {
    id: "moderation",
    label: "Moderation",
    group: "Operations",
    icon: ShieldAlert,
    requiredAny: ["moderation.read"],
  },
  {
    id: "staff",
    label: "Staff & Roles",
    group: "Administration",
    icon: Shield,
    requiredAny: ["admin_roles.manage", "audit_logs.read"],
  },
  {
    id: "audit-logs",
    label: "Audit Logs",
    group: "Administration",
    icon: FileText,
    requiredAny: ["audit_logs.read"],
  },
  {
    id: "settings",
    label: "Settings",
    group: "Administration",
    icon: Settings,
    requiredAny: ["settings.read"],
  },
];

export function Layout({
  session,
  activeSection,
  onSelectSection,
  onRefresh,
  refreshing,
  onSignOut,
  children,
}: {
  session: AuthMeResponse;
  activeSection: NavSectionId;
  onSelectSection: (id: NavSectionId) => void;
  onRefresh: () => void;
  refreshing: boolean;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const perms = new Set(session.effectivePermissions ?? []);
  const visibleItems = NAV_ITEMS.filter((item) =>
    item.requiredAny.some((perm) => perms.has(perm)),
  );
  const groups = Array.from(new Set(visibleItems.map((i) => i.group)));
  const currentItem = NAV_ITEMS.find((i) => i.id === activeSection);
  const primaryRole = session.adminRecord?.roles?.[0] ?? "STAFF";

  const sidebarContent = (
    <div className="h-full flex flex-col bg-[#0F172A] text-slate-200">
      <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandLogo size={28} />
          <span className="text-sm font-semibold text-white tracking-tight truncate">
            Zebraka Control
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1 text-slate-400 hover:text-white cursor-pointer"
          aria-label="Close menu"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5" aria-label="Control Center">
        {groups.map((group) => (
          <div key={group}>
            <div className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-400">
              {group}
            </div>
            <div className="space-y-0.5">
              {visibleItems
                .filter((item) => item.group === group)
                .map((item) => {
                  const Icon = item.icon;
                  const active = activeSection === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectSection(item.id);
                        setMobileOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 text-sm rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? "bg-slate-800 text-white font-medium"
                          : "text-slate-300 hover:bg-slate-800/60 hover:text-white"
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0 opacity-85" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
            </div>
          </div>
        ))}
      </nav>

      <div className="p-3 border-t border-slate-800 shrink-0">
        <div className="px-2 py-1.5">
          <div className="text-xs font-medium text-white truncate">
            {session.displayName ?? session.email ?? "Staff Member"}
          </div>
          <div className="text-[11px] text-slate-400 truncate">
            {primaryRole.replaceAll("_", " ")} · {session.email ?? session.uid.slice(0, 8)}
          </div>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="mt-2 w-full flex items-center gap-2 px-2.5 py-2 text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F6F7F9]">
      {/* Desktop fixed sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div className="w-64 h-full relative z-50">{sidebarContent}</div>
          <div
            className="flex-1 bg-slate-900/50"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}

      {/* Main content area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 sticky top-0 z-30 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 hidden sm:inline whitespace-nowrap">
                Control Center
              </span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <span className="font-medium text-slate-900 truncate">
                {currentItem?.label ?? "Overview"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-8 max-w-[1400px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}

export { BarChart3 };
