import { NextResponse } from "next/server";
import { getIssuer, mcpCorsHeaders } from "@/lib/mcp/oauth";

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: mcpCorsHeaders("GET, OPTIONS") });
}

export async function GET(req: Request) {
  const issuer = getIssuer(req);
  return NextResponse.json(
    {
      resource: `${issuer}/api/mcp`,
      authorization_servers: [issuer],
      scopes_supported: ["mcp:tools", "offline_access"],
      bearer_methods_supported: ["header"],
    },
    { headers: mcpCorsHeaders("GET, OPTIONS") }
  );
}
