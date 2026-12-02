import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { initDb } from "@/lib/initDb";
import { startBackgroundWorker } from "@/lib/worker";

const MINI_SEGMENTS = 30;
const WINDOW_MS = 86_400_000; // 24 hours

interface ServiceRow {
  id: number;
  name: string;
  description: string | null;
  asset_count: bigint;
  configured_asset_count: bigint;
}

interface LinkRow {
  service_id: number;
  asset_id: string;
  asset_name: string;
  enabled: number | boolean | null;
}

interface CheckRow {
  asset_id: string;
  is_up: number | boolean;
  status: string;
  response_time_ms: number | null;
  checked_at: Date | string;
}

export async function GET() {
  await initDb();
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  startBackgroundWorker();

  const services = await prisma.$queryRaw<ServiceRow[]>`
    SELECT bs.id, bs.name, bs.description,
      COUNT(bsa.asset_id) AS asset_count,
      COUNT(amc.asset_id) AS configured_asset_count
    FROM business_services bs
    LEFT JOIN business_service_assets bsa ON bsa.service_id = bs.id
    LEFT JOIN asset_monitor_configs amc ON amc.asset_id = bsa.asset_id
    GROUP BY bs.id, bs.name, bs.description
    ORDER BY bs.name ASC
  `;

  if (services.length === 0) {
    return NextResponse.json({ services: [] });
  }

  const now = Date.now();
  const since24h = new Date(now - WINDOW_MS);
  const bucketMs = WINDOW_MS / MINI_SEGMENTS;

  const [links, checks24h] = await Promise.all([
    prisma.$queryRaw<LinkRow[]>`
      SELECT bsa.service_id, a.id AS asset_id, a.name AS asset_name, amc.enabled
      FROM business_service_assets bsa
      JOIN assets a ON a.id = bsa.asset_id
      LEFT JOIN asset_monitor_configs amc ON amc.asset_id = a.id
      ORDER BY a.name ASC
    `,
    prisma.$queryRaw<CheckRow[]>`
      SELECT ac.asset_id, ac.is_up, ac.status, ac.response_time_ms, ac.checked_at
      FROM asset_checks ac
      WHERE ac.checked_at >= ${since24h}
        AND ac.asset_id IN (SELECT DISTINCT asset_id FROM business_service_assets)
      ORDER BY ac.checked_at ASC
    `,
  ]);

  // Fetch latest check per unique linked asset
  const uniqueAssetIds = [...new Set(links.map((l) => l.asset_id))];
  const latestByAsset = new Map<
    string,
    { is_up: boolean; status: string; response_time_ms: number | null; checked_at: string }
  >();

  await Promise.all(
    uniqueAssetIds.map(async (assetId) => {
      const rows = await prisma.$queryRaw<
        { is_up: number | boolean; status: string; response_time_ms: number | null; checked_at: Date | string }[]
      >`
        SELECT is_up, status, response_time_ms, checked_at
        FROM asset_checks
        WHERE asset_id = ${assetId}
        ORDER BY checked_at DESC
        LIMIT 1
      `;
      if (rows[0]) {
        latestByAsset.set(assetId, {
          is_up: Boolean(rows[0].is_up),
          status: rows[0].status,
          response_time_ms: rows[0].response_time_ms,
          checked_at: new Date(rows[0].checked_at).toISOString(),
        });
      }
    })
  );

  // Group 24h checks by asset_id
  const checksByAsset = new Map<string, CheckRow[]>();
  for (const chk of checks24h) {
    const arr = checksByAsset.get(chk.asset_id) || [];
    arr.push(chk);
    checksByAsset.set(chk.asset_id, arr);
  }

  // Group links by service_id
  const linksByService = new Map<number, LinkRow[]>();
  for (const link of links) {
    const arr = linksByService.get(link.service_id) || [];
    arr.push(link);
    linksByService.set(link.service_id, arr);
  }

  const result = services.map((svc) => {
    const svcLinks = linksByService.get(svc.id) || [];
    const svcChecks: CheckRow[] = [];
    for (const l of svcLinks) {
      const assetChks = checksByAsset.get(l.asset_id);
      if (assetChks) svcChecks.push(...assetChks);
    }

    // Overall status from latest check of each asset
    const latestChecks = svcLinks.map((l) => latestByAsset.get(l.asset_id) || null);
    const statuses = latestChecks.map((c) => c?.status || "unknown");

    let overallStatus: "healthy" | "degraded" | "down" | "unknown";
    if (svcLinks.length === 0 || statuses.every((s) => s === "unknown")) {
      overallStatus = "unknown";
    } else if (statuses.some((s) => s === "down")) {
      overallStatus = "down";
    } else if (statuses.some((s) => s === "degraded" || s === "unknown")) {
      overallStatus = "degraded";
    } else if (statuses.every((s) => s === "healthy")) {
      overallStatus = "healthy";
    } else {
      overallStatus = "degraded";
    }

    // Latest check timestamp across all assets in service
    let lastCheckedAt: string | null = null;
    for (const c of latestChecks) {
      if (c?.checked_at && (!lastCheckedAt || c.checked_at > lastCheckedAt)) {
        lastCheckedAt = c.checked_at;
      }
    }

    // 24h uptime %
    let uptime24h: number | null = null;
    if (svcChecks.length > 0) {
      const upCount = svcChecks.filter((c) => Boolean(c.is_up)).length;
      uptime24h = Math.round((upCount / svcChecks.length) * 1000) / 10;
    }

    // 24h avg latency
    const latencies = svcChecks
      .map((c) => c.response_time_ms)
      .filter((ms): ms is number => ms !== null);
    const avgResponseTime =
      latencies.length > 0
        ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
        : null;

    // 30-segment mini uptime bar over last 24h
    const buckets = Array.from({ length: MINI_SEGMENTS }, () => ({ count: 0, upCount: 0 }));
    for (const chk of svcChecks) {
      const t = new Date(chk.checked_at).getTime();
      const idx = Math.min(Math.max(0, Math.floor((t - (now - WINDOW_MS)) / bucketMs)), MINI_SEGMENTS - 1);
      buckets[idx].count++;
      if (Boolean(chk.is_up)) buckets[idx].upCount++;
    }
    const bars = buckets.map((b, i) => ({
      ts: Math.round(now - WINDOW_MS + i * bucketMs),
      status:
        b.count === 0
          ? ("nodata" as const)
          : b.upCount === b.count
          ? ("up" as const)
          : b.upCount === 0
          ? ("down" as const)
          : ("partial" as const),
    }));

    return {
      id: svc.id,
      name: svc.name,
      description: svc.description,
      asset_count: Number(svc.asset_count),
      configured_asset_count: Number(svc.configured_asset_count),
      overallStatus,
      uptime24h,
      avgResponseTime,
      lastCheckedAt,
      bars,
    };
  });

  return NextResponse.json({ services: result });
}
