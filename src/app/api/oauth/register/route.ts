import { NextResponse } from "next/server";
import { mcpCorsHeaders, registerOAuthClient } from "@/lib/mcp/oauth";

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: mcpCorsHeaders("POST, OPTIONS") });
}

export async function POST(req: Request) {
  const headers = mcpCorsHeaders("POST, OPTIONS");
  try {
    const body = (await req.json()) as {
      client_name?: string;
      redirect_uris?: unknown;
      token_endpoint_auth_method?: string;
    };

    const redirectUris = Array.isArray(body.redirect_uris)
      ? body.redirect_uris.filter((u): u is string => typeof u === "string")
      : [];

    const registered = await registerOAuthClient({
      client_name: typeof body.client_name === "string" ? body.client_name : undefined,
      redirect_uris: redirectUris,
      token_endpoint_auth_method:
        typeof body.token_endpoint_auth_method === "string"
          ? body.token_endpoint_auth_method
          : "none",
    });

    return NextResponse.json(
      {
        client_id: registered.client_id,
        client_name: registered.client_name,
        redirect_uris: registered.redirect_uris,
        token_endpoint_auth_method: registered.token_endpoint_auth_method,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      { status: 201, headers }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "invalid_client_metadata",
        error_description: err instanceof Error ? err.message : "Invalid client registration payload",
      },
      { status: 400, headers }
    );
  }
}
