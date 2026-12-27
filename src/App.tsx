import { onAuthStateChanged, type User } from "firebase/auth";
import { useCallback, useEffect, useState } from "react";
import {
  AccessSetupScreen,
  SignInScreen,
  type AuthMeResponse,
} from "./components/AuthGates";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout, NAV_ITEMS, type NavSectionId } from "./components/Layout";
import { apiRequest } from "./lib/api";
import {
  auth,
  signInWithGoogleStaff,
  signOutStaff,
  testFirestoreConnection,
} from "./lib/firebase";
import { AuditLogsView, SettingsView, StaffView } from "./views/AdminViews";
import { GrowthAnalyticsView } from "./views/GrowthAnalyticsView";
import { AiUsageView, LanguagesView, ModerationView } from "./views/OperationsViews";
import { OverviewView } from "./views/OverviewView";
import { PaymentsView } from "./views/PaymentsView";
import { PricingView } from "./views/PricingView";
import { ReferralsView } from "./views/ReferralsView";
import { StoryAnalyticsView } from "./views/StoryAnalyticsView";
import { SubscriptionsView } from "./views/SubscriptionsView";
import { UnitEconomicsView } from "./views/UnitEconomicsView";
import { UsersView } from "./views/UsersView";
import { WalletLedgerView } from "./views/WalletLedgerView";

function ControlCenterApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [session, setSession] = useState<AuthMeResponse | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const [activeSection, setActiveSection] = useState<NavSectionId>("overview");
  const [refreshKey, setRefreshKey] = useState(0);

  const fetchStaffSession = useCallback(async () => {
    setSessionLoading(true);
    setAuthError(null);
    try {
      const me = await apiRequest<AuthMeResponse>("/api/auth/me");
      setSession(me);

      if (me.accessStatus === "authorized") {
        const perms = new Set(me.effectivePermissions ?? []);
        const firstAllowed = NAV_ITEMS.find((item) =>
          item.requiredAny.some((p) => perms.has(p)),
        );
        if (firstAllowed) {
          setActiveSection((current) => {
            const currentDef = NAV_ITEMS.find((i) => i.id === current);
            if (currentDef && currentDef.requiredAny.some((p) => perms.has(p))) {
              return current;
            }
            return firstAllowed.id;
          });
        }
      }
    } catch (err) {
      setSession(null);
      setAuthError(err instanceof Error ? err.message : "Failed to verify staff session.");
    } finally {
      setSessionLoading(false);
    }
  }, []);

  useEffect(() => {
    void testFirestoreConnection();
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (user) {
        void fetchStaffSession();
      } else {
        setSession(null);
      }
    });
    return unsubscribe;
  }, [fetchStaffSession]);

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogleStaff();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Google sign-in failed.";
      if (!msg.includes("popup-closed-by-user")) {
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    await signOutStaff();
    setSession(null);
  };

  const handleBootstrap = async () => {
    setActionBusy(true);
    setAuthError(null);
    try {
      await apiRequest("/api/auth/bootstrap-super-admin", { method: "POST" });
      await fetchStaffSession();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Bootstrap failed.");
    } finally {
      setActionBusy(false);
    }
  };

  if (!authReady || (firebaseUser && sessionLoading && !session)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9]">
        <div className="text-center space-y-2">
          <div className="w-6 h-6 border-2 border-slate-300 border-t-slate-900 rounded-full animate-spin mx-auto" />
          <p className="text-xs text-slate-600">Verifying Control Center session…</p>
        </div>
      </div>
    );
  }

  if (!firebaseUser) {
    return (
      <SignInScreen
        onSignIn={() => void handleSignIn()}
        signingIn={signingIn}
        error={authError}
      />
    );
  }

  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F6F7F9] p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-lg p-6 text-center space-y-4">
          <h1 className="text-base font-semibold text-slate-900">Unable to reach Control Center API</h1>
          <p className="text-xs text-slate-600">{authError ?? "Please try again."}</p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void fetchStaffSession()}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (session.accessStatus !== "authorized") {
    return (
      <AccessSetupScreen
        session={session}
        onRecheck={() => void fetchStaffSession()}
        onBootstrap={() => void handleBootstrap()}
        onSignOut={() => void handleSignOut()}
        busy={actionBusy || sessionLoading}
        error={authError}
      />
    );
  }

  const permissions = session.effectivePermissions ?? [];

  return (
    <Layout
      session={session}
      activeSection={activeSection}
      onSelectSection={setActiveSection}
      onRefresh={() => setRefreshKey((k) => k + 1)}
      refreshing={sessionLoading}
      onSignOut={() => void handleSignOut()}
    >
      {activeSection === "overview" && <OverviewView refreshKey={refreshKey} />}
      {activeSection === "users" && (
        <UsersView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "story-analytics" && (
        <StoryAnalyticsView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "payments" && (
        <PaymentsView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "wallet" && (
        <WalletLedgerView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "subscriptions" && (
        <SubscriptionsView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "pricing" && (
        <PricingView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "growth" && (
        <GrowthAnalyticsView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "referrals" && (
        <ReferralsView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "unit-economics" && (
        <UnitEconomicsView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "ai-usage" && (
        <AiUsageView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "languages" && (
        <LanguagesView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "moderation" && (
        <ModerationView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "staff" && (
        <StaffView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "audit-logs" && (
        <AuditLogsView permissions={permissions} refreshKey={refreshKey} />
      )}
      {activeSection === "settings" && (
        <SettingsView permissions={permissions} refreshKey={refreshKey} />
      )}
    </Layout>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ControlCenterApp />
    </ErrorBoundary>
  );
}
