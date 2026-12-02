"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";

interface MiniBar {
  ts: number;
  status: "up" | "down" | "partial" | "nodata";
}

interface ServiceSummary {
  id: number;
  name: string;
  description: string | null;
  asset_count: number;
  configured_asset_count: number;
  overallStatus: "healthy" | "degraded" | "down" | "unknown";
  uptime24h: number | null;
  avgResponseTime: number | null;
  lastCheckedAt: string | null;
  bars: MiniBar[];
}

function uptimeColor(v: number | null): string {
  if (v === null) return "text-gray-400 dark:text-slate-500";
  if (v >= 99) return "text-emerald-600 dark:text-emerald-400";
  if (v >= 95) return "text-amber-500";
  return "text-red-500";
}

function timeAgo(dateString: string | null): string {
  if (!dateString) return "Never";
  const diff = Math.max(0, Date.now() - new Date(dateString).getTime());
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function statusMeta(status: ServiceSummary["overallStatus"]) {
  switch (status) {
    case "healthy":
      return {
        label: "Healthy",
        dot: "bg-emerald-500",
        pill: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20",
        accent: "hover:border-emerald-500/50",
      };
    case "down":
      return {
        label: "Down",
        dot: "bg-red-500",
        pill: "bg-red-500/10 text-red-700 dark:text-red-300 border border-red-500/20",
        accent: "hover:border-red-500/50",
      };
    case "degraded":
      return {
        label: "Degraded",
        dot: "bg-amber-500",
        pill: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20",
        accent: "hover:border-amber-500/50",
      };
    default:
      return {
        label: "Pending",
        dot: "bg-gray-400 dark:bg-slate-500",
        pill: "bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-400 border border-gray-200 dark:border-slate-700",
        accent: "hover:border-gray-300 dark:hover:border-slate-600",
      };
  }
}

export default function ServiceStatusOverviewPage() {
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchOverview = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const res = await fetch("/api/service-status");
      const json = await res.json();
      if (res.ok) {
        setServices(json.services || []);
        setError(null);
      } else {
        setError(json.error || "Failed to load service status");
      }
    } catch {
      setError("Network error fetching service status");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchOverview();
    const timer = setInterval(() => fetchOverview(false), 30000);
    return () => clearInterval(timer);
  }, [fetchOverview]);

  const healthyCount = services.filter((s) => s.overallStatus === "healthy").length;
  const degradedCount = services.filter((s) => s.overallStatus === "degraded").length;
  const downCount = services.filter((s) => s.overallStatus === "down").length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Service Status</h1>
          <p className="text-sm text-gray-500 dark:text-slate-400 mt-0.5">
            Live health overview for each monitored application. Select a tile to inspect history and logs.
          </p>
        </div>

        <button
          type="button"
          onClick={() => fetchOverview(true)}
          disabled={refreshing}
          className="px-4 py-2.5 rounded-xl border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 text-sm font-semibold text-gray-700 dark:text-white shadow-sm disabled:opacity-50 inline-flex items-center gap-2 self-start sm:self-auto"
        >
          <svg
            className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182m0-4.991v4.99"
            />
          </svg>
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* Fleet Summary Bar */}
      {!loading && services.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl px-5 py-4 shadow-sm flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span
              className={`w-3 h-3 rounded-full shrink-0 ${
                downCount > 0
                  ? "bg-red-500"
                  : degradedCount > 0
                  ? "bg-amber-500"
                  : healthyCount === services.length
                  ? "bg-emerald-500"
                  : "bg-gray-400"
              }`}
            />
            <span className="text-sm font-semibold text-gray-900 dark:text-white">
              {downCount > 0
                ? `${downCount} application${downCount !== 1 ? "s" : ""} experiencing downtime`
                : degradedCount > 0
                ? `${degradedCount} application${degradedCount !== 1 ? "s" : ""} degraded`
                : healthyCount === services.length
                ? "All applications operational"
                : `${healthyCount} of ${services.length} applications healthy`}
            </span>
          </div>

          <div className="flex items-center gap-4 text-xs font-semibold">
            <span className="text-emerald-600 dark:text-emerald-400">{healthyCount} Healthy</span>
            {degradedCount > 0 && <span className="text-amber-500">{degradedCount} Degraded</span>}
            {downCount > 0 && <span className="text-red-500">{downCount} Down</span>}
            <span className="text-gray-400 dark:text-slate-500">{services.length} Total</span>
          </div>
        </div>
      )}

      {/* Tiles Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {[1, 2, 3].map((n) => (
            <div
              key={n}
              className="h-52 rounded-2xl border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse p-5"
            />
          ))}
        </div>
      ) : services.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-12 text-center">
          <p className="text-gray-500 dark:text-slate-400 text-base">No business services defined yet.</p>
          <Link
            href="/services"
            className="mt-3 inline-block px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
          >
            Create a Business Service
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {services.map((svc) => {
            const meta = statusMeta(svc.overallStatus);
            return (
              <article
                key={svc.id}
                className={`relative group flex flex-col justify-between bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm transition-all hover:shadow-md has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-emerald-500 ${meta.accent}`}
              >
                {/* Header */}
                <header className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-gray-900 dark:text-white truncate">
                      <Link
                        href={`/status/${svc.id}`}
                        className="focus:outline-none after:content-[''] after:absolute after:inset-0 group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors"
                      >
                        {svc.name}
                      </Link>
                    </h2>
                    <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 line-clamp-1">
                      {svc.description || `${svc.configured_asset_count}/${svc.asset_count} monitored asset${svc.asset_count !== 1 ? "s" : ""}`}
                    </p>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider shrink-0 ${meta.pill}`}
                  >
                    <span className={`w-2 h-2 rounded-full ${meta.dot}`} />
                    {meta.label}
                  </span>
                </header>

                {/* Content: Mini 24h uptime bar + stats */}
                <div className="mt-5 space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-gray-400 dark:text-slate-500">
                      <span>24h status</span>
                      <span className={`font-semibold ${uptimeColor(svc.uptime24h)}`}>
                        {svc.uptime24h !== null ? `${svc.uptime24h}%` : "No data"}
                      </span>
                    </div>
                    <div className="flex gap-[2px] h-5" aria-hidden="true">
                      {svc.bars.map((bar, idx) => (
                        <div
                          key={idx}
                          className={`flex-1 rounded-[2px] ${
                            bar.status === "up"
                              ? "bg-emerald-500"
                              : bar.status === "down"
                              ? "bg-red-500"
                              : bar.status === "partial"
                              ? "bg-amber-400"
                              : "bg-gray-200 dark:bg-slate-800"
                          }`}
                        />
                      ))}
                    </div>
                  </div>

                  <dl className="grid grid-cols-3 gap-2 pt-3 border-t border-gray-100 dark:border-slate-800 text-xs">
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-slate-500">
                        Latency
                      </dt>
                      <dd className="font-semibold text-gray-900 dark:text-white mt-0.5">
                        {svc.avgResponseTime !== null ? `${svc.avgResponseTime} ms` : "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-slate-500">
                        Assets
                      </dt>
                      <dd className="font-semibold text-gray-900 dark:text-white mt-0.5">
                        {svc.configured_asset_count}/{svc.asset_count}
                      </dd>
                    </div>
                    <div className="text-right">
                      <dt className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-slate-500">
                        Checked
                      </dt>
                      <dd className="font-semibold text-gray-900 dark:text-white mt-0.5">
                        {timeAgo(svc.lastCheckedAt)}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Footer */}
                <footer className="mt-4 pt-3 border-t border-gray-100 dark:border-slate-800 flex items-center justify-between text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  <span>View details</span>
                  <svg
                    className="w-4 h-4 transition-transform group-hover:translate-x-0.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 4.5L21 12m0 0l-7.5 7.5M21 12H3" />
                  </svg>
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
