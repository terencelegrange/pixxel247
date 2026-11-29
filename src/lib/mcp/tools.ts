import { prisma } from "@/lib/prisma";
import { initDb } from "@/lib/initDb";
import { auditLog } from "@/lib/audit";
import {
  CHECK_TYPES,
  HTTP_METHODS,
  canEditMonitoring,
  runMonitorCheck,
  validateHttpUrl,
  type MonitorConfigRow,
} from "@/lib/monitoring";
import type { McpCallerContext } from "./oauth";

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "list_assets",
    description:
      "List assets synced into Pixxel247, along with their URL and current monitor configuration (check type, interval, enabled).",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Optional substring filter on asset name, short code, or URL." },
        limit: { type: "number", description: "Maximum number of assets to return (default 25, max 100)." },
      },
    },
  },
  {
    name: "sync_pixxel_assets",
    description:
      "Pull the latest assets from the configured Pixxel server into Pixxel247. Call this right after creating a new asset/service in Pixxel so it becomes available in Pixxel247.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "list_business_services",
    description:
      "List all business services in Pixxel247, including how many assets and configured monitors belong to each service.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "create_business_service",
    description:
      "Create a new Business Service in Pixxel247 and optionally link one or more assets to it (by asset ID, short code, or name).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Unique business service name (e.g. 'Club App')." },
        description: { type: "string", description: "Optional description of the business service." },
        assets: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of asset IDs, short codes, or names to link to this service.",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "update_business_service",
    description:
      "Update an existing Business Service (found by ID or name): rename, update description, or add/replace linked assets.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Business service ID or name." },
        name: { type: "string", description: "Optional new name." },
        description: { type: "string", description: "Optional updated description." },
        add_assets: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of asset IDs, short codes, or names to add to the service.",
        },
        replace_assets: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of asset IDs, short codes, or names to replace the service's asset list.",
        },
      },
      required: ["service"],
    },
  },
  {
    name: "configure_asset_monitor",
    description:
      "Configure or update availability monitoring for an asset in Pixxel247 (e.g. HTTP GET every 3600 seconds / 1 hour). If url is omitted, uses the asset's synced app_url.",
    inputSchema: {
      type: "object",
      properties: {
        asset: { type: "string", description: "Asset ID, short code, or name to monitor." },
        url: {
          type: "string",
          description: "URL to check (e.g. 'https://clubs.tennisx.com.au/api/health'). Defaults to the asset's app_url if present.",
        },
        check_type: {
          type: "string",
          enum: [...CHECK_TYPES],
          description: "Monitor check type (default 'http').",
        },
        method: {
          type: "string",
          enum: [...HTTP_METHODS],
          description: "HTTP method for http/custom checks (default 'GET').",
        },
        expected_status: {
          type: "number",
          description: "Expected HTTP status code (100-599, default 200).",
        },
        interval_seconds: {
          type: "number",
          description: "Check interval in seconds (10 to 86400). Use 3600 for every 1 hour, 300 for 5 minutes, 60 for 1 minute.",
        },
        timeout_ms: {
          type: "number",
          description: "Request timeout in milliseconds (1000-30000, default 10000).",
        },
        enabled: {
          type: "boolean",
          description: "Whether monitoring is enabled (default true).",
        },
      },
      required: ["asset"],
    },
  },
  {
    name: "run_monitor_check",
    description:
      "Run an immediate live availability check against an asset's configured monitor in Pixxel247 and record the result.",
    inputSchema: {
      type: "object",
      properties: {
        asset: { type: "string", description: "Asset ID, short code, or name." },
      },
      required: ["asset"],
    },
  },
  {
    name: "get_service_status",
    description:
      "Get the current monitoring status and most recent check result for every asset in a Business Service.",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Business service ID or name." },
      },
      required: ["service"],
    },
  },
];

interface AssetSummaryRow {
  id: string;
  name: string;
  short_code: string | null;
  app_url: string | null;
  category: string | null;
  lifecycle_status: string | null;
  check_type: string | null;
  monitor_url: string | null;
  interval_seconds: number | null;
  enabled: boolean | number | null;
}

async function resolveAssets(identifiers: string[]): Promise<{
  resolved: { id: string; name: string; app_url: string | null }[];
  unmatched: string[];
}> {
  if (identifiers.length === 0) return { resolved: [], unmatched: [] };
  const all = await prisma.$queryRaw<{ id: string; name: string; short_code: string | null; app_url: string | null }[]>`
    SELECT id, name, short_code, app_url FROM assets ORDER BY name ASC
  `;
  const resolvedMap = new Map<string, { id: string; name: string; app_url: string | null }>();
  const unmatched: string[] = [];

  for (const raw of identifiers) {
    const needle = raw.trim().toLowerCase();
    if (!needle) continue;
    const match =
      all.find((a) => a.id.toLowerCase() === needle) ||
      all.find((a) => a.short_code && a.short_code.toLowerCase() === needle) ||
      all.find((a) => a.name.toLowerCase() === needle) ||
      all.find((a) => a.name.toLowerCase().includes(needle));
    if (match) {
      resolvedMap.set(match.id, { id: match.id, name: match.name, app_url: match.app_url });
    } else {
      unmatched.push(raw);
    }
  }
  return { resolved: Array.from(resolvedMap.values()), unmatched };
}

async function resolveBusinessService(identifier: string): Promise<{ id: number; name: string; description: string | null } | null> {
  const needle = identifier.trim().toLowerCase();
  const all = await prisma.$queryRaw<{ id: number; name: string; description: string | null }[]>`
    SELECT id, name, description FROM business_services ORDER BY name ASC
  `;
  return (
    all.find((s) => String(s.id) === needle) ||
    all.find((s) => s.name.toLowerCase() === needle) ||
    all.find((s) => s.name.toLowerCase().includes(needle)) ||
    null
  );
}

function formatInterval(seconds: number | null | undefined): string {
  if (!seconds) return "—";
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

export async function executeMcpTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: McpCallerContext
): Promise<string> {
  await initDb();

  switch (toolName) {
    case "list_assets": {
      const search = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
      const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 100);
      const rows = await prisma.$queryRaw<AssetSummaryRow[]>`
        SELECT a.id, a.name, a.short_code, a.app_url, a.category, a.lifecycle_status,
               amc.check_type, amc.url AS monitor_url, amc.interval_seconds, amc.enabled
        FROM assets a
        LEFT JOIN asset_monitor_configs amc ON amc.asset_id = a.id
        ORDER BY a.name ASC
      `;

      const filtered = rows
        .filter((r) => {
          if (!search) return true;
          const hay = `${r.name} ${r.short_code || ""} ${r.app_url || ""}`.toLowerCase();
          return hay.includes(search);
        })
        .slice(0, limit);

      if (filtered.length === 0) {
        return "No matching assets found in Pixxel247. Try running `sync_pixxel_assets` first.";
      }

      return [
        `## Pixxel247 Assets (${filtered.length})`,
        `| Name | App URL | Monitor | Interval | ID |`,
        `| :--- | :--- | :--- | :---: | :--- |`,
        ...filtered.map((r) => {
          const mon = r.check_type
            ? `${r.check_type.toUpperCase()} (${Boolean(r.enabled) ? "Enabled" : "Paused"})`
            : "Not configured";
          return `| ${r.name} | ${r.app_url || "—"} | ${mon} | ${formatInterval(r.interval_seconds)} | \`${r.id}\` |`;
        }),
      ].join("\n");
    }

    case "sync_pixxel_assets": {
      if (!canEditMonitoring(ctx.role)) {
        throw new Error("Forbidden: admin role required to sync assets from Pixxel.");
      }

      const config = await prisma.pixxelSyncConfig.findFirst();
      if (!config || !config.api_key?.trim()) {
        throw new Error("Pixxel sync is not configured in Pixxel247 Settings (missing server_url or api_key).");
      }

      const targetUrl = config.server_url.replace(/\/+$/, "");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);
      let assetList: Record<string, unknown>[] = [];
      try {
        const resp = await fetch(`${targetUrl}/api/assets`, {
          method: "GET",
          headers: { Authorization: `Bearer ${config.api_key.trim()}`, Accept: "application/json" },
          signal: controller.signal,
        });
        if (!resp.ok) {
          throw new Error(`Pixxel server returned HTTP ${resp.status}: ${resp.statusText}`);
        }
        const rawData = await resp.json();
        assetList = Array.isArray(rawData) ? rawData : (rawData?.assets || []);
      } finally {
        clearTimeout(timeoutId);
      }

      let createdCount = 0;
      let updatedCount = 0;
      for (const item of assetList) {
        const pixxelId = String(item.id || "");
        if (!pixxelId) continue;
        const assetData = {
          name: String(item.name || "Untitled Asset"),
          short_code: (item.shortCode || item.short_code || null) as string | null,
          category: String(item.category || "Application"),
          type: (item.type || null) as string | null,
          lifecycle_status: (item.lifecycleStatus || item.lifecycle_status || null) as string | null,
          description: (item.description || null) as string | null,
          business_owner: (item.businessOwner || item.business_owner || null) as string | null,
          technical_owner: (item.technicalOwner || item.technical_owner || null) as string | null,
          vendor: (item.vendorName || item.vendor_name || item.vendor || null) as string | null,
          app_url: (item.appUrl || item.app_url || null) as string | null,
          doc_url: (item.docUrl || item.doc_url || null) as string | null,
          raw_sync_data: JSON.stringify(item),
        };
        const existing = await prisma.asset.findUnique({ where: { pixxel_asset_id: pixxelId } });
        if (existing) {
          await prisma.asset.update({ where: { id: existing.id }, data: assetData });
          updatedCount++;
        } else {
          await prisma.asset.create({ data: { id: pixxelId, pixxel_asset_id: pixxelId, ...assetData } });
          createdCount++;
        }
      }

      const total = createdCount + updatedCount;
      const msg = `Synced ${total} assets from Pixxel (${createdCount} new, ${updatedCount} updated).`;
      await prisma.pixxelSyncConfig.update({
        where: { id: config.id },
        data: {
          last_sync_at: new Date(),
          last_sync_status: "SUCCESS",
          last_sync_message: msg,
          assets_synced_count: total,
        },
      });
      await auditLog({
        userId: ctx.userId,
        action: "PIXXEL_ASSETS_PULLED",
        resource: "assets",
        details: { totalSynced: total, createdCount, updatedCount, via: "mcp" },
      });
      return msg;
    }

    case "list_business_services": {
      const services = await prisma.$queryRaw<
        { id: number; name: string; description: string | null; asset_count: bigint; configured_asset_count: bigint }[]
      >`
        SELECT bs.id, bs.name, bs.description,
          COUNT(bsa.asset_id) AS asset_count,
          COUNT(amc.asset_id) AS configured_asset_count
        FROM business_services bs
        LEFT JOIN business_service_assets bsa ON bsa.service_id = bs.id
        LEFT JOIN asset_monitor_configs amc ON amc.asset_id = bsa.asset_id
        GROUP BY bs.id, bs.name, bs.description
        ORDER BY bs.name ASC
      `;

      if (services.length === 0) return "No business services configured in Pixxel247 yet.";

      return [
        `## Pixxel247 Business Services (${services.length})`,
        `| ID | Name | Assets | Monitored | Description |`,
        `| :---: | :--- | :---: | :---: | :--- |`,
        ...services.map(
          (s) =>
            `| ${s.id} | ${s.name} | ${Number(s.asset_count)} | ${Number(s.configured_asset_count)} | ${s.description || "—"} |`
        ),
      ].join("\n");
    }

    case "create_business_service": {
      if (!canEditMonitoring(ctx.role)) {
        throw new Error("Forbidden: admin role required to create business services.");
      }
      const name = String(args.name || "").trim();
      if (!name) throw new Error("name is required");
      const description = typeof args.description === "string" ? args.description.trim() || null : null;
      const assetInputs = Array.isArray(args.assets) ? args.assets.map((a) => String(a)) : [];
      const { resolved, unmatched } = await resolveAssets(assetInputs);

      const serviceId = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`INSERT INTO business_services (name, description) VALUES (${name}, ${description})`;
        const rows = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM business_services WHERE name = ${name} LIMIT 1`;
        const id = rows[0].id;
        for (const asset of resolved) {
          await tx.$executeRaw`INSERT INTO business_service_assets (service_id, asset_id) VALUES (${id}, ${asset.id})`;
        }
        return id;
      });

      await auditLog({
        userId: ctx.userId,
        action: "BUSINESS_SERVICE_CREATED",
        resource: "business_services",
        resourceId: serviceId,
        details: { name, assetIds: resolved.map((a) => a.id), via: "mcp" },
      });

      return [
        `Created Business Service **${name}** (ID: \`${serviceId}\`)`,
        `- **Linked Assets**: ${resolved.length > 0 ? resolved.map((a) => `${a.name} (\`${a.id}\`)`).join(", ") : "None"}`,
        unmatched.length > 0
          ? `- **Unmatched Assets**: ${unmatched.join(", ")} (try running \`sync_pixxel_assets\` or \`list_assets\`)`
          : null,
      ]
        .filter(Boolean)
        .join("\n");
    }

    case "update_business_service": {
      if (!canEditMonitoring(ctx.role)) {
        throw new Error("Forbidden: admin role required to update business services.");
      }
      const ident = String(args.service || "").trim();
      if (!ident) throw new Error("service identifier is required");
      const existing = await resolveBusinessService(ident);
      if (!existing) throw new Error(`Business service '${ident}' not found.`);

      const nextName = typeof args.name === "string" && args.name.trim() ? args.name.trim() : existing.name;
      const nextDesc =
        typeof args.description === "string" ? args.description.trim() || null : existing.description;

      const replaceInputs = Array.isArray(args.replace_assets) ? args.replace_assets.map(String) : null;
      const addInputs = Array.isArray(args.add_assets) ? args.add_assets.map(String) : null;

      let unmatched: string[] = [];
      let linkedNames: string[] = [];

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          UPDATE business_services SET name = ${nextName}, description = ${nextDesc}, updated_at = CURRENT_TIMESTAMP
          WHERE id = ${existing.id}
        `;
        if (replaceInputs) {
          const res = await resolveAssets(replaceInputs);
          unmatched = res.unmatched;
          linkedNames = res.resolved.map((a) => a.name);
          await tx.$executeRaw`DELETE FROM business_service_assets WHERE service_id = ${existing.id}`;
          for (const a of res.resolved) {
            await tx.$executeRaw`INSERT INTO business_service_assets (service_id, asset_id) VALUES (${existing.id}, ${a.id})`;
          }
        } else if (addInputs && addInputs.length > 0) {
          const res = await resolveAssets(addInputs);
          unmatched = res.unmatched;
          linkedNames = res.resolved.map((a) => a.name);
          const current = await tx.$queryRaw<{ asset_id: string }[]>`
            SELECT asset_id FROM business_service_assets WHERE service_id = ${existing.id}
          `;
          const existingSet = new Set(current.map((c) => c.asset_id));
          for (const a of res.resolved) {
            if (!existingSet.has(a.id)) {
              await tx.$executeRaw`INSERT INTO business_service_assets (service_id, asset_id) VALUES (${existing.id}, ${a.id})`;
            }
          }
        }
      });

      await auditLog({
        userId: ctx.userId,
        action: "BUSINESS_SERVICE_UPDATED",
        resource: "business_services",
        resourceId: existing.id,
        details: { name: nextName, linkedNames, via: "mcp" },
      });

      return [
        `Updated Business Service **${nextName}** (ID: \`${existing.id}\`)`,
        linkedNames.length > 0 ? `- **Assets Linked**: ${linkedNames.join(", ")}` : null,
        unmatched.length > 0 ? `- **Unmatched Assets**: ${unmatched.join(", ")}` : null,
      ]
        .filter(Boolean)
        .join("\n");
    }

    case "configure_asset_monitor": {
      if (!canEditMonitoring(ctx.role)) {
        throw new Error("Forbidden: admin role required to configure asset monitors.");
      }
      const ident = String(args.asset || "").trim();
      if (!ident) throw new Error("asset identifier is required");
      const { resolved } = await resolveAssets([ident]);
      const asset = resolved[0];
      if (!asset) {
        throw new Error(`Asset '${ident}' not found in Pixxel247. Run \`sync_pixxel_assets\` first if you just created it in Pixxel.`);
      }

      const checkType = typeof args.check_type === "string" && args.check_type.trim() ? args.check_type.trim() : "http";
      if (!(CHECK_TYPES as readonly string[]).includes(checkType)) {
        throw new Error(`Invalid check_type '${checkType}'. Must be one of: ${CHECK_TYPES.join(", ")}`);
      }

      const rawUrl = typeof args.url === "string" && args.url.trim() ? args.url.trim() : asset.app_url || "";
      const url = validateHttpUrl(rawUrl);

      const method = checkType === "statuspage" ? "GET" : String(args.method || "GET").toUpperCase();
      if (!(HTTP_METHODS as readonly string[]).includes(method)) {
        throw new Error(`Invalid HTTP method '${method}'.`);
      }

      const expectedStatus = Number(args.expected_status ?? 200);
      if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
        throw new Error("expected_status must be an integer between 100 and 599.");
      }

      const intervalSeconds = Number(args.interval_seconds ?? 60);
      if (!Number.isInteger(intervalSeconds) || intervalSeconds < 10 || intervalSeconds > 86400) {
        throw new Error("interval_seconds must be an integer between 10 and 86400 (e.g. 3600 for 1 hour).");
      }

      const timeoutMs = Number(args.timeout_ms ?? 10000);
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30000) {
        throw new Error("timeout_ms must be between 1000 and 30000.");
      }

      const enabled = args.enabled === false ? 0 : 1;

      const existing = await prisma.$queryRaw<{ id: number }[]>`
        SELECT id FROM asset_monitor_configs WHERE asset_id = ${asset.id} LIMIT 1
      `;
      if (existing[0]) {
        await prisma.$executeRaw`
          UPDATE asset_monitor_configs
          SET check_type = ${checkType}, url = ${url}, method = ${method}, expected_status = ${expectedStatus},
              timeout_ms = ${timeoutMs}, interval_seconds = ${intervalSeconds}, enabled = ${enabled},
              updated_at = CURRENT_TIMESTAMP
          WHERE asset_id = ${asset.id}
        `;
      } else {
        await prisma.$executeRaw`
          INSERT INTO asset_monitor_configs
            (asset_id, check_type, url, method, expected_status, timeout_ms, interval_seconds, enabled)
          VALUES (${asset.id}, ${checkType}, ${url}, ${method}, ${expectedStatus}, ${timeoutMs}, ${intervalSeconds}, ${enabled})
        `;
      }

      await auditLog({
        userId: ctx.userId,
        action: "ASSET_MONITOR_CONFIGURED",
        resource: "assets",
        resourceId: asset.id,
        details: { checkType, url, method, expectedStatus, timeoutMs, intervalSeconds, enabled: Boolean(enabled), via: "mcp" },
      });

      return [
        `Configured monitor for **${asset.name}** (\`${asset.id}\`)`,
        `- **URL**: ${method} ${url}`,
        `- **Check Type**: ${checkType} (expect HTTP ${expectedStatus})`,
        `- **Interval**: every ${formatInterval(intervalSeconds)} (${intervalSeconds}s)`,
        `- **Enabled**: ${enabled ? "Yes" : "No"}`,
      ].join("\n");
    }

    case "run_monitor_check": {
      if (!canEditMonitoring(ctx.role)) {
        throw new Error("Forbidden: admin role required to run monitor checks.");
      }
      const ident = String(args.asset || "").trim();
      if (!ident) throw new Error("asset identifier is required");
      const { resolved } = await resolveAssets([ident]);
      const asset = resolved[0];
      if (!asset) throw new Error(`Asset '${ident}' not found in Pixxel247.`);

      const configs = await prisma.$queryRaw<MonitorConfigRow[]>`
        SELECT asset_id, check_type, url, method, expected_status, headers_encrypted, body_encrypted,
               timeout_ms, statuspage_component_id, statuspage_component_name
        FROM asset_monitor_configs WHERE asset_id = ${asset.id} LIMIT 1
      `;
      if (!configs[0]) {
        throw new Error(`Asset '${asset.name}' does not have a monitor configured yet.`);
      }

      const result = await runMonitorCheck(configs[0]);
      const isUp = result.status === "healthy" ? 1 : 0;

      await prisma.$executeRaw`
        INSERT INTO asset_checks (asset_id, is_up, status, status_code, response_time_ms, message)
        VALUES (${asset.id}, ${isUp}, ${result.status}, ${result.responseCode}, ${result.responseTimeMs}, ${result.message})
      `;

      return [
        `Live check for **${asset.name}**: **${result.status.toUpperCase()}**`,
        `- **URL**: ${configs[0].method} ${configs[0].url}`,
        `- **HTTP Status**: ${result.responseCode ?? "—"}`,
        `- **Response Time**: ${result.responseTimeMs} ms`,
        `- **Message**: ${result.message}`,
      ].join("\n");
    }

    case "get_service_status": {
      const ident = String(args.service || "").trim();
      if (!ident) throw new Error("service identifier is required");
      const service = await resolveBusinessService(ident);
      if (!service) return `Business service '${ident}' not found in Pixxel247.`;

      const assets = await prisma.$queryRaw<
        {
          id: string;
          name: string;
          url: string | null;
          interval_seconds: number | null;
          enabled: boolean | number | null;
          latest_status: string | null;
          latest_code: number | null;
          latest_ms: number | null;
          latest_at: Date | null;
        }[]
      >`
        SELECT a.id, a.name, amc.url, amc.interval_seconds, amc.enabled,
               (SELECT status FROM asset_checks ac WHERE ac.asset_id = a.id ORDER BY checked_at DESC LIMIT 1) AS latest_status,
               (SELECT status_code FROM asset_checks ac WHERE ac.asset_id = a.id ORDER BY checked_at DESC LIMIT 1) AS latest_code,
               (SELECT response_time_ms FROM asset_checks ac WHERE ac.asset_id = a.id ORDER BY checked_at DESC LIMIT 1) AS latest_ms,
               (SELECT checked_at FROM asset_checks ac WHERE ac.asset_id = a.id ORDER BY checked_at DESC LIMIT 1) AS latest_at
        FROM business_service_assets bsa
        JOIN assets a ON a.id = bsa.asset_id
        LEFT JOIN asset_monitor_configs amc ON amc.asset_id = a.id
        WHERE bsa.service_id = ${service.id}
        ORDER BY a.name ASC
      `;

      if (assets.length === 0) {
        return `Business service **${service.name}** has no linked assets yet.`;
      }

      return [
        `## Status: ${service.name}`,
        `| Asset | Monitor URL | Interval | Status | HTTP | Latency |`,
        `| :--- | :--- | :---: | :---: | :---: | :---: |`,
        ...assets.map(
          (a) =>
            `| ${a.name} | ${a.url || "Not configured"} | ${formatInterval(a.interval_seconds)} | ${a.latest_status || "unknown"} | ${a.latest_code ?? "—"} | ${a.latest_ms != null ? `${a.latest_ms}ms` : "—"} |`
        ),
      ].join("\n");
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}
