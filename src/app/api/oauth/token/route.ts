import { NextResponse } from "next/server";
import {
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  getIssuer,
  mcpCorsHeaders,
} from "@/lib/mcp/oauth";

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: mcpCorsHeaders("POST, OPTIONS") });
}

async function parseTokenBody(req: Request): Promise<Record<string, string>> {
  const contentType = req.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const json = (await req.json()) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(json)) {
      if (v !== undefined && v !== null) out[k] = String(v);
    }
    return out;
  }
  const text = await req.text();
  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    out[k] = v;
  }
  return out;
}

export async function POST(req: Request) {
  const headers = mcpCorsHeaders("POST, OPTIONS");
  try {
    const body = await parseTokenBody(req);
    const grantType = body.grant_type;
    const issuer = getIssuer(req);

    if (grantType === "authorization_code") {
      if (!body.code || !body.code_verifier || !body.redirect_uri || !body.client_id) {
        return NextResponse.json(
          {
            error: "invalid_request",
            error_description: "code, code_verifier, redirect_uri, and client_id are required",
          },
          { status: 400, headers }
        );
      }
      const tokens = await exchangeAuthorizationCode({
        code: body.code,
        codeVerifier: body.code_verifier,
        redirectUri: body.redirect_uri,
        clientId: body.client_id,
        issuer,
      });
      return NextResponse.json(tokens, { status: 200, headers });
    }

    if (grantType === "refresh_token") {
      if (!body.refresh_token) {
        return NextResponse.json(
          { error: "invalid_request", error_description: "refresh_token is required" },
          { status: 400, headers }
        );
      }
      const tokens = await exchangeRefreshToken({
        refreshToken: body.refresh_token,
        clientId: body.client_id || undefined,
        issuer,
      });
      return NextResponse.json(tokens, { status: 200, headers });
    }

    return NextResponse.json(
      { error: "unsupported_grant_type", error_description: `Unsupported grant_type: ${grantType}` },
      { status: 400, headers }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: "invalid_grant",
        error_description: err instanceof Error ? err.message : "Token exchange failed",
      },
      { status: 400, headers }
    );
  }
}
