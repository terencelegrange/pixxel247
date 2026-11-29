import crypto from "crypto";
import { SignJWT, jwtVerify } from "jose";
import { prisma } from "@/lib/prisma";
import { initDb } from "@/lib/initDb";

const ACCESS_TOKEN_TTL_SECONDS = 3600;
const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;
const AUTH_CODE_TTL_SECONDS = 300;
const CLIENT_ID_TTL_SECONDS = 60 * 60 * 24 * 365;

const usedCodeJtis = new Map<string, number>();

function pruneUsedCodes(): void {
  const now = Date.now();
  for (const [jti, expiresAt] of usedCodeJtis.entries()) {
    if (expiresAt <= now) usedCodeJtis.delete(jti);
  }
}

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(process.env.JWT_SECRET ?? "fallback-secret-change-me");
}

export function getIssuer(req: Request): string {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (forwardedProto && forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  const host = req.headers.get("host")?.trim();
  if (host) {
    const isLocal = host.startsWith("localhost") || host.startsWith("127.0.0.1");
    const proto = forwardedProto || (isLocal ? "http" : "https");
    return `${proto}://${host}`;
  }
  return new URL(req.url).origin;
}

export function mcpCorsHeaders(methods = "GET, POST, DELETE, OPTIONS"): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
    "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Cache-Control": "no-store",
  };
}

export function isValidRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const TRUSTED_UNREGISTERED_REDIRECT_HOSTS = new Set([
  "chatgpt.com",
  "chat.openai.com",
  "platform.openai.com",
  "claude.ai",
  "localhost",
  "127.0.0.1",
]);

export async function registerOAuthClient(input: {
  client_name?: string;
  redirect_uris: string[];
  token_endpoint_auth_method?: string;
}) {
  const clientName = (input.client_name || "AI Assistant").slice(0, 120);
  const redirectUris = input.redirect_uris.filter(isValidRedirectUri);
  if (redirectUris.length === 0) {
    throw new Error("At least one valid https:// or localhost redirect_uri is required");
  }
  const authMethod = input.token_endpoint_auth_method || "none";
  const clientId = await new SignJWT({
    typ: "mcp_client",
    client_name: clientName,
    redirect_uris: redirectUris,
    auth_method: authMethod,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${CLIENT_ID_TTL_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(getSecretKey());

  return {
    client_id: clientId,
    client_name: clientName,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: authMethod,
  };
}

export async function validateClientAndRedirect(
  clientId: string,
  redirectUri: string
): Promise<{ valid: true; clientName: string } | { valid: false; error: string }> {
  if (!clientId || !redirectUri || !isValidRedirectUri(redirectUri)) {
    return { valid: false, error: "Invalid client_id or redirect_uri" };
  }

  try {
    const { payload } = await jwtVerify(clientId, getSecretKey());
    if (payload.typ === "mcp_client") {
      const uris = Array.isArray(payload.redirect_uris) ? (payload.redirect_uris as string[]) : [];
      if (!uris.includes(redirectUri)) {
        return { valid: false, error: "redirect_uri does not match registered client" };
      }
      return {
        valid: true,
        clientName: typeof payload.client_name === "string" ? payload.client_name : "AI Assistant",
      };
    }
  } catch {
    // Fall through to trusted hosts check
  }

  try {
    const parsed = new URL(redirectUri);
    if (TRUSTED_UNREGISTERED_REDIRECT_HOSTS.has(parsed.hostname)) {
      const label =
        parsed.hostname.includes("chatgpt") || parsed.hostname.includes("openai")
          ? "ChatGPT"
          : parsed.hostname.includes("claude")
            ? "Claude"
            : parsed.hostname;
      return { valid: true, clientName: label };
    }
  } catch {
    // ignore
  }

  return { valid: false, error: "Unrecognized client_id or untrusted redirect_uri" };
}

export async function mintAuthorizationCode(params: {
  userId: string;
  email: string;
  name: string;
  role: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
}): Promise<string> {
  return new SignJWT({
    typ: "mcp_auth_code",
    email: params.email,
    name: params.name,
    role: params.role,
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    code_challenge: params.codeChallenge,
    code_challenge_method: params.codeChallengeMethod || "S256",
    scope: params.scope || "mcp:tools",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(params.userId)
    .setIssuedAt()
    .setExpirationTime(`${AUTH_CODE_TTL_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(getSecretKey());
}

export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  if (!codeVerifier || !codeChallenge) return false;
  const computed = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const a = Buffer.from(computed);
  const b = Buffer.from(codeChallenge);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface McpCallerContext {
  userId: number | null;
  email: string;
  name: string;
  role: string;
}

async function loadApprovedUser(userIdStr: string): Promise<McpCallerContext | null> {
  await initDb();
  const id = parseInt(userIdStr, 10);
  if (Number.isNaN(id)) return null;
  const rows = await prisma.$queryRaw<
    { id: number; email: string; name: string | null; role: string; status: string }[]
  >`SELECT id, email, name, role, status FROM users WHERE id = ${id} LIMIT 1`;
  const user = rows[0];
  if (!user || user.status !== "approved") return null;
  return {
    userId: user.id,
    email: user.email,
    name: user.name || user.email,
    role: user.role,
  };
}

async function signTokenPair(params: {
  userId: number;
  email: string;
  name: string;
  role: string;
  clientId: string;
  scope: string;
  issuer: string;
}): Promise<TokenResponse> {
  const accessToken = await new SignJWT({
    typ: "mcp_access",
    email: params.email,
    name: params.name,
    role: params.role,
    scope: params.scope,
    client_id: params.clientId,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(params.userId))
    .setIssuer(params.issuer)
    .setAudience(`${params.issuer}/api/mcp`)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(getSecretKey());

  const refreshToken = await new SignJWT({
    typ: "mcp_refresh",
    client_id: params.clientId,
    scope: params.scope,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(params.userId))
    .setIssuer(params.issuer)
    .setIssuedAt()
    .setExpirationTime(`${REFRESH_TOKEN_TTL_SECONDS}s`)
    .setJti(crypto.randomUUID())
    .sign(getSecretKey());

  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: params.scope,
  };
}

export async function exchangeAuthorizationCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  issuer: string;
}): Promise<TokenResponse> {
  pruneUsedCodes();
  const { payload } = await jwtVerify(input.code, getSecretKey());
  if (payload.typ !== "mcp_auth_code" || !payload.sub || !payload.jti) {
    throw new Error("Invalid authorization code");
  }
  if (usedCodeJtis.has(payload.jti)) {
    throw new Error("Authorization code has already been used");
  }
  if (payload.client_id !== input.clientId) throw new Error("client_id mismatch");
  if (payload.redirect_uri !== input.redirectUri) throw new Error("redirect_uri mismatch");
  if (String(payload.code_challenge_method || "S256") !== "S256") {
    throw new Error("Unsupported code_challenge_method");
  }
  if (!verifyPkceS256(input.codeVerifier, String(payload.code_challenge || ""))) {
    throw new Error("PKCE code_verifier verification failed");
  }

  usedCodeJtis.set(payload.jti, Date.now() + 10 * 60 * 1000);

  const user = await loadApprovedUser(payload.sub);
  if (!user || user.userId === null) throw new Error("User account is no longer active");

  return signTokenPair({
    userId: user.userId,
    email: user.email,
    name: user.name,
    role: user.role,
    clientId: input.clientId,
    scope: typeof payload.scope === "string" ? payload.scope : "mcp:tools",
    issuer: input.issuer,
  });
}

export async function exchangeRefreshToken(input: {
  refreshToken: string;
  clientId?: string;
  issuer: string;
}): Promise<TokenResponse> {
  const { payload } = await jwtVerify(input.refreshToken, getSecretKey());
  if (payload.typ !== "mcp_refresh" || !payload.sub) {
    throw new Error("Invalid refresh token");
  }
  if (input.clientId && payload.client_id && payload.client_id !== input.clientId) {
    throw new Error("client_id mismatch");
  }
  const user = await loadApprovedUser(payload.sub);
  if (!user || user.userId === null) throw new Error("User account is no longer active");

  return signTokenPair({
    userId: user.userId,
    email: user.email,
    name: user.name,
    role: user.role,
    clientId: String(payload.client_id || input.clientId || ""),
    scope: typeof payload.scope === "string" ? payload.scope : "mcp:tools",
    issuer: input.issuer,
  });
}

export async function authenticateMcpRequest(req: Request): Promise<McpCallerContext | null> {
  const authHeader = req.headers.get("authorization");
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  // Support Pixxel247 bp_ API keys directly if supplied
  if (token.startsWith("bp_")) {
    try {
      await initDb();
      const keyHash = crypto.createHash("sha256").update(token).digest("hex");
      const rows = await prisma.$queryRaw<{ id: number }[]>`
        SELECT id FROM api_keys
        WHERE key_hash = ${keyHash} AND active = 1
          AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
        LIMIT 1
      `;
      if (!rows[0]) return null;
      prisma.$executeRaw`UPDATE api_keys SET last_used = CURRENT_TIMESTAMP WHERE id = ${rows[0].id}`.catch(() => {});
      return { userId: null, email: "api@pixxel247", name: "API Key", role: "admin" };
    } catch {
      return null;
    }
  }

  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    if (payload.typ !== "mcp_access" || !payload.sub) return null;
    return loadApprovedUser(payload.sub);
  } catch {
    return null;
  }
}
