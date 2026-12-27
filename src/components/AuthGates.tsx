import { Check, Copy, LogOut, RefreshCw, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { FIREBASE_META } from "../lib/firebase";
import { BrandLogo, ErrorBanner } from "./ui";

export interface AuthMeResponse {
  accessStatus: "authorized" | "iam_required" | "not_authorized" | "inactive";
  uid: string;
  email: string | null;
  displayName: string | null;
  photoUrl: string | null;
  projectId: string;
  firestoreDatabaseId: string;
  adminUsersEmpty?: boolean;
  canBootstrapViaEnv?: boolean;
  bootstrapRequiredEnv?: boolean;
  adminRecord?: {
    adminId: string;
    email: string;
    roles: string[];
    active: boolean;
    updatedAt: string;
  };
  effectivePermissions?: string[];
}

export function SignInScreen({
  onSignIn,
  signingIn,
  error,
}: {
  onSignIn: () => void;
  signingIn: boolean;
  error: string | null;
}) {
  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 bg-white">
      <div className="lg:col-span-5 bg-[#0F172A] text-slate-100 p-8 lg:p-12 flex flex-col justify-between">
        <div className="flex items-center gap-3">
          <BrandLogo size={36} />
          <span className="text-lg font-semibold tracking-tight text-white">
            Zebraka Control Center
          </span>
        </div>

        <div className="my-12 lg:my-0 max-w-md">
          <h1 className="text-3xl font-semibold tracking-tight text-white leading-tight [text-wrap:balance]">
            Business operations for English and Amharic storytelling.
          </h1>
          <p className="mt-4 text-sm text-slate-300 leading-relaxed">
            Manage entitlements, immutable credit ledgers, Chapa payment verification,
            versioned pricing packages, AI usage costs, moderation queues, and staff
            permissions from one audited console.
          </p>

          <dl className="mt-8 pt-6 border-t border-slate-800 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-4">
              <dt className="text-slate-400">Firebase project</dt>
              <dd className="font-mono text-slate-200 truncate">{FIREBASE_META.projectId}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-slate-400">Database scope</dt>
              <dd className="font-mono text-slate-200 truncate">Named Firestore DB</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-slate-400">Default privacy</dt>
              <dd className="text-slate-200">Dream text never exposed</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="text-slate-400">Authorization</dt>
              <dd className="text-slate-200">Server-enforced RBAC</dd>
            </div>
          </dl>
        </div>

        <div className="text-xs text-slate-400">
          Zebraka Platform · Restricted to authorized staff accounts
        </div>
      </div>

      <div className="lg:col-span-7 flex items-center justify-center p-8 lg:p-16 bg-[#F6F7F9]">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-8">
          <h2 className="text-xl font-semibold text-slate-900">Staff sign in</h2>
          <p className="mt-1.5 text-sm text-slate-600">
            Authenticate with your authorized Google staff account. Every API request is
            verified server-side against your assigned role and permissions.
          </p>

          {error && (
            <div className="mt-5">
              <ErrorBanner message={error} />
            </div>
          )}

          <button
            type="button"
            disabled={signingIn}
            onClick={onSignIn}
            className="mt-6 w-full py-2.5 px-4 bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-medium rounded-md transition-colors flex items-center justify-center gap-2 cursor-pointer"
          >
            {signingIn ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                Signing in…
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" />
                Continue with Google
              </>
            )}
          </button>

          <p className="mt-6 text-xs text-slate-500 leading-relaxed">
            Access requires an active record in the <span className="font-mono">adminUsers</span>{" "}
            collection inside database{" "}
            <span className="font-mono break-all">{FIREBASE_META.firestoreDatabaseId}</span>.
          </p>
        </div>
      </div>
    </div>
  );
}

export function AccessSetupScreen({
  session,
  onRecheck,
  onBootstrap,
  onSignOut,
  busy,
  error,
}: {
  session: AuthMeResponse;
  onRecheck: () => void;
  onBootstrap: () => void;
  onSignOut: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [copied, setCopied] = useState(false);

  const bootstrapJson = JSON.stringify(
    {
      adminId: session.uid,
      email: session.email ?? "",
      roles: ["SUPER_ADMIN"],
      permissions: [],
      active: true,
      updatedAt: new Date().toISOString(),
    },
    null,
    2,
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(bootstrapJson);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked in restricted iframe contexts
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F7F9] flex items-center justify-center p-6">
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg p-8">
        <div className="flex items-center justify-between gap-4 pb-5 border-b border-slate-200">
          <div className="flex items-center gap-3">
            <BrandLogo size={32} />
            <div>
              <h1 className="text-lg font-semibold text-slate-900">
                {session.accessStatus === "iam_required"
                  ? "Server database access required"
                  : session.accessStatus === "inactive"
                    ? "Staff account inactive"
                    : "Admin bootstrap required"}
              </h1>
              <p className="text-xs text-slate-500">
                Signed in as {session.email ?? session.uid}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-md hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>

        {error && (
          <div className="mt-5">
            <ErrorBanner message={error} />
          </div>
        )}

        <dl className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs bg-slate-50 border border-slate-200 rounded-md p-4">
          <div>
            <dt className="text-slate-500">Firebase project</dt>
            <dd className="mt-1 font-mono text-slate-900 break-all">{session.projectId}</dd>
          </div>
          <div>
            <dt className="text-slate-500">Named Firestore database</dt>
            <dd className="mt-1 font-mono text-slate-900 break-all">
              {session.firestoreDatabaseId}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-slate-500">Your authenticated UID</dt>
            <dd className="mt-1 font-mono text-slate-900 break-all">{session.uid}</dd>
          </div>
        </dl>

        {session.accessStatus === "iam_required" && (
          <div className="mt-5 space-y-3 text-sm text-slate-700 leading-relaxed">
            <p>
              Your Google sign-in succeeded and your ID token was verified by the server.
              However, the server runtime does not yet have permission to read or write{" "}
              <span className="font-mono text-xs">{session.firestoreDatabaseId}</span>.
            </p>
            <p className="text-xs text-slate-600">
              In Google Cloud IAM for project{" "}
              <span className="font-mono">{session.projectId}</span>, grant the preview
              service account (provided in chat) the{" "}
              <span className="font-mono">roles/datastore.user</span> role. If this is a
              Starter Tier project, upgrade it to a standard Google Cloud project first to
              enable IAM and server-side Admin SDK access.
            </p>
          </div>
        )}

        {session.accessStatus === "not_authorized" && (
          <div className="mt-5 space-y-4">
            <p className="text-sm text-slate-700 leading-relaxed">
              This account does not have an active record in{" "}
              <span className="font-mono text-xs">adminUsers/{session.uid}</span>. No
              client-side role elevation is allowed.
            </p>

            {session.canBootstrapViaEnv ? (
              <div className="p-4 bg-blue-50 border border-blue-200 rounded-md">
                <p className="text-sm font-medium text-blue-900">
                  Initial Super Admin bootstrap ready
                </p>
                <p className="mt-1 text-xs text-blue-800">
                  Your verified email matches <span className="font-mono">INITIAL_SUPER_ADMIN_EMAIL</span>{" "}
                  and the <span className="font-mono">adminUsers</span> collection is currently empty.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onBootstrap}
                  className="mt-3 px-4 py-2 text-xs font-medium text-white bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 rounded-md cursor-pointer"
                >
                  {busy ? "Creating Super Admin record…" : "Claim Initial Super Admin"}
                </button>
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-slate-700">
                    Create document at{" "}
                    <span className="font-mono">adminUsers/{session.uid}</span> in Firebase
                    Console:
                  </span>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="text-xs font-medium text-blue-700 hover:text-blue-800 flex items-center gap-1 cursor-pointer"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? "Copied" : "Copy JSON"}
                  </button>
                </div>
                <pre className="p-3 bg-slate-900 text-slate-100 rounded-md text-xs font-mono overflow-x-auto">
                  {bootstrapJson}
                </pre>
              </div>
            )}
          </div>
        )}

        {session.accessStatus === "inactive" && (
          <p className="mt-5 text-sm text-slate-700">
            Your staff record in <span className="font-mono text-xs">adminUsers</span> is
            currently deactivated or has no assigned roles. Ask an active Super Admin to
            restore your access.
          </p>
        )}

        <div className="mt-6 pt-5 border-t border-slate-200 flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={onRecheck}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-md flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
            Check access again
          </button>
        </div>
      </div>
    </div>
  );
}
