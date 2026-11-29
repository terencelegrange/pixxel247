import { NextResponse } from "next/server";
import { getIssuer, mcpCorsHeaders } from "@/lib/mcp/oauth";

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: mcpCorsHeaders("GET, OPTIONS") });
}

export async function GET(req: Request) {
  const issuer = getIssuer(req);
  return NextResponse.json(
    {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/api/oauth/token`,
      registration_endpoint: `${issuer}/api/oauth/register`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      scopes_supported: ["mcp:tools", "offline_access"],
    },
    { headers: mcpCorsHeaders("GET, OPTIONS") }
  );
}
