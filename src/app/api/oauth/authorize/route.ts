import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { auditLog, getIp } from "@/lib/audit";
import {
  mintAuthorizationCode,
  validateClientAndRedirect,
} from "@/lib/mcp/oauth";

export async function GET(req: NextRequest) {
  const clientId = req.nextUrl.searchParams.get("client_id") || "";
  const redirectUri = req.nextUrl.searchParams.get("redirect_uri") || "";

  const clientCheck = await validateClientAndRedirect(clientId, redirectUri);
  if (!clientCheck.valid) {
    return NextResponse.json({ error: clientCheck.error }, { status: 400 });
  }

  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { authenticated: false, clientName: clientCheck.clientName },
      { status: 401 }
    );
  }

  return NextResponse.json({
    authenticated: true,
    clientName: clientCheck.clientName,
    user: {
      name: session.name || session.email,
      email: session.email,
      role: session.role,
    },
  });
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = (await req.json()) as {
    client_id?: string;
    redirect_uri?: string;
    state?: string;
    code_challenge?: string;
    code_challenge_method?: string;
    scope?: string;
    decision?: "approve" | "deny";
  };

  const clientId = body.client_id || "";
  const redirectUri = body.redirect_uri || "";
  const clientCheck = await validateClientAndRedirect(clientId, redirectUri);
  if (!clientCheck.valid) {
    return NextResponse.json({ error: clientCheck.error }, { status: 400 });
  }

  const target = new URL(redirectUri);

  if (body.decision === "deny") {
    target.searchParams.set("error", "access_denied");
    target.searchParams.set("error_description", "The user denied the authorization request");
    if (body.state) target.searchParams.set("state", body.state);
    return NextResponse.json({ redirectUrl: target.toString() });
  }

  if (!body.code_challenge) {
    return NextResponse.json({ error: "PKCE code_challenge is required" }, { status: 400 });
  }

  const code = await mintAuthorizationCode({
    userId: session.sub,
    email: session.email,
    name: session.name || session.email,
    role: session.role,
    clientId,
    redirectUri,
    codeChallenge: body.code_challenge,
    codeChallengeMethod: body.code_challenge_method || "S256",
    scope: body.scope || "mcp:tools",
  });

  await auditLog({
    userId: parseInt(session.sub, 10) || null,
    action: "MCP_OAUTH_AUTHORIZED",
    resource: "oauth",
    details: { clientName: clientCheck.clientName },
    ip: getIp(req),
  });

  target.searchParams.set("code", code);
  if (body.state) target.searchParams.set("state", body.state);

  return NextResponse.json({ redirectUrl: target.toString() });
}
