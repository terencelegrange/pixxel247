"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

interface AuthInfo {
  clientName: string;
  user: {
    name: string;
    email: string;
    role: string;
  };
}

function OAuthAuthorizeInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<AuthInfo | null>(null);

  const clientId = searchParams.get("client_id") || "";
  const redirectUri = searchParams.get("redirect_uri") || "";
  const responseType = searchParams.get("response_type") || "code";
  const state = searchParams.get("state") || "";
  const codeChallenge = searchParams.get("code_challenge") || "";
  const codeChallengeMethod = searchParams.get("code_challenge_method") || "S256";
  const scope = searchParams.get("scope") || "mcp:tools";

  useEffect(() => {
    if (responseType !== "code") {
      setError(`Unsupported response_type: ${responseType}`);
      setLoading(false);
      return;
    }
    if (!clientId || !redirectUri) {
      setError("Missing client_id or redirect_uri in authorization request.");
      setLoading(false);
      return;
    }

    const checkUrl = `/api/oauth/authorize?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}`;
    fetch(checkUrl)
      .then(async (res) => {
        const data = await res.json();
        if (res.status === 401) {
          const returnTo = `/oauth/authorize?${searchParams.toString()}`;
          router.replace(`/login?callbackUrl=${encodeURIComponent(returnTo)}`);
          return;
        }
        if (!res.ok) {
          setError(data.error || "Invalid authorization request.");
          setLoading(false);
          return;
        }
        setInfo(data);
        setLoading(false);
      })
      .catch(() => {
        setError("Failed to verify authorization request.");
        setLoading(false);
      });
  }, [clientId, redirectUri, responseType, router, searchParams]);

  async function handleDecision(decision: "approve" | "deny") {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/oauth/authorize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: clientId,
          redirect_uri: redirectUri,
          state,
          code_challenge: codeChallenge,
          code_challenge_method: codeChallengeMethod,
          scope,
          decision,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.redirectUrl) {
        setError(data.error || "Authorization failed.");
        setSubmitting(false);
        return;
      }
      window.location.href = data.redirectUrl;
    } catch {
      setError("Network error while completing authorization.");
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
        <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
          Preparing authorization request…
        </div>
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
        <div className="w-full max-w-md rounded-xl border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 p-6 space-y-2">
          <h1 className="text-base font-semibold text-red-600 dark:text-red-400">Authorization Error</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {error || "Unable to authorize this application."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg p-6 space-y-5">
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
            Pixxel247 AI Connector
          </p>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            Authorize {info.clientName}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            <strong>{info.clientName}</strong> is requesting access to your Pixxel247 monitoring workspace.
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-3 text-sm space-y-1">
          <div>
            <span className="text-slate-500 dark:text-slate-400">Account: </span>
            <span className="font-medium text-slate-900 dark:text-slate-100">{info.user.name}</span>{" "}
            <span className="text-slate-500 dark:text-slate-400">({info.user.email})</span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400">Role: </span>
            <span className="font-medium text-slate-900 dark:text-slate-100">{info.user.role}</span>
          </div>
        </div>

        <div className="space-y-2 text-sm text-slate-600 dark:text-slate-300">
          <p className="font-medium text-slate-900 dark:text-slate-100">Permissions requested:</p>
          <ul className="list-disc pl-5 space-y-1">
            <li>List synced assets, business services, and service health status</li>
            <li>Sync assets from Pixxel into Pixxel247</li>
            <li>Create/update business services, configure availability monitors, and run live checks</li>
          </ul>
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <button
            type="button"
            disabled={submitting}
            onClick={() => handleDecision("deny")}
            className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
          >
            Deny
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => handleDecision("approve")}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50"
          >
            {submitting ? "Authorizing…" : "Authorize"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function OAuthAuthorizePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-4 text-sm text-slate-500">
          Loading…
        </div>
      }
    >
      <OAuthAuthorizeInner />
    </Suspense>
  );
}
