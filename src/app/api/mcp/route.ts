import { NextResponse } from "next/server";
import {
  authenticateMcpRequest,
  getIssuer,
  mcpCorsHeaders,
  type McpCallerContext,
} from "@/lib/mcp/oauth";
import { executeMcpTool, MCP_TOOLS } from "@/lib/mcp/tools";

const SERVER_INFO = {
  name: "pixxel247",
  version: "1.0.0",
};

const SUPPORTED_PROTOCOL_VERSION = "2025-03-26";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function unauthorizedResponse(req: Request): NextResponse {
  const issuer = getIssuer(req);
  return NextResponse.json(
    {
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized: valid OAuth Bearer token or Pixxel247 API key required" },
      id: null,
    },
    {
      status: 401,
      headers: {
        ...mcpCorsHeaders(),
        "WWW-Authenticate": `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource", scope="mcp:tools"`,
      },
    }
  );
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: mcpCorsHeaders() });
}

export async function GET(req: Request) {
  const ctx = await authenticateMcpRequest(req);
  if (!ctx) return unauthorizedResponse(req);
  return new NextResponse(null, {
    status: 405,
    headers: { ...mcpCorsHeaders(), Allow: "POST, DELETE, OPTIONS" },
  });
}

export async function DELETE(req: Request) {
  const ctx = await authenticateMcpRequest(req);
  if (!ctx) return unauthorizedResponse(req);
  return new NextResponse(null, { status: 200, headers: mcpCorsHeaders() });
}

async function handleJsonRpcMessage(
  msg: JsonRpcRequest,
  ctx: McpCallerContext
): Promise<Record<string, unknown> | null> {
  const id = msg.id ?? null;
  const method = msg.method || "";

  if (method.startsWith("notifications/")) {
    return null;
  }

  switch (method) {
    case "initialize": {
      const requestedVersion =
        typeof msg.params?.protocolVersion === "string"
          ? msg.params.protocolVersion
          : SUPPORTED_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: `You are connected to Pixxel247 Availability Monitoring as ${ctx.name} (${ctx.email}, role: ${ctx.role}). Use these tools to sync Pixxel assets, create/update business services, configure availability monitors (e.g. interval_seconds=3600 for 1 hour), and run live checks.`,
        },
      };
    }

    case "ping":
      return { jsonrpc: "2.0", id, result: {} };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: MCP_TOOLS },
      };

    case "tools/call": {
      const toolName = typeof msg.params?.name === "string" ? msg.params.name : "";
      const toolArgs =
        msg.params?.arguments && typeof msg.params.arguments === "object"
          ? (msg.params.arguments as Record<string, unknown>)
          : {};

      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Missing tool name" },
        };
      }

      try {
        const output = await executeMcpTool(toolName, toolArgs, ctx);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: output }],
            isError: false,
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: `Error: ${err instanceof Error ? err.message : "Tool execution failed"}`,
              },
            ],
            isError: true,
          },
        };
      }
    }

    default:
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
  }
}

export async function POST(req: Request) {
  const ctx = await authenticateMcpRequest(req);
  if (!ctx) return unauthorizedResponse(req);

  const headers = mcpCorsHeaders();
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON" } },
      { status: 400, headers }
    );
  }

  if (Array.isArray(body)) {
    const responses = (
      await Promise.all(body.map((item) => handleJsonRpcMessage(item as JsonRpcRequest, ctx)))
    ).filter((r): r is Record<string, unknown> => r !== null);
    if (responses.length === 0) return new NextResponse(null, { status: 202, headers });
    return NextResponse.json(responses, { status: 200, headers });
  }

  const response = await handleJsonRpcMessage(body as JsonRpcRequest, ctx);
  if (response === null) return new NextResponse(null, { status: 202, headers });
  return NextResponse.json(response, { status: 200, headers });
}
