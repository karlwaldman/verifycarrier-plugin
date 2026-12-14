/**
 * Resource-server side of the Claude connector (Anthropic "lazy authentication"):
 * search works without sign-in; single-carrier lookups require a VerifyCarrier
 * access token issued by the authorization server in karlwaldman/verifycarrier.
 *
 * Tokens are HS256 JWTs (RFC 9068 `at+jwt`) signed with MCP_OAUTH_TOKEN_SECRET,
 * shared only between the two servers. Chosen over introspection: no extra
 * network hop per tool call and no new endpoint to protect; the cost is that a
 * revoked grant's access token stays valid until it expires (15 minutes).
 *
 * References: https://claude.com/docs/connectors/building/authentication,
 * https://claude.com/docs/connectors/building/lazy-authentication,
 * RFC 9728 (protected resource metadata), RFC 6750 §3 (WWW-Authenticate).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { matchesCidr, trustedChatGPT } from "./identity.js";

export const OAUTH_SCOPE = "carrier:research";
export const PROTECTED_TOOLS = new Set([
  "get_carrier_snapshot",
  "get_carrier_evidence",
]);
/** Anthropic's published outbound range for hosted Claude apps: https://platform.claude.com/docs/en/api/ip-addresses */
export const ANTHROPIC_EGRESS = ["160.79.104.0/21"];
const DEFAULT_RESOURCE = "https://verifycarrier-plugin.vercel.app/mcp";

export function canonicalResource(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.hash || url.search || url.username || url.password) return null;
    return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** Canonical MCP URL first, then migration-window aliases (e.g. the old Vercel host after a custom-domain move). */
export function resources(): string[] {
  const list = [
    process.env.MCP_RESOURCE_URL?.trim() || DEFAULT_RESOURCE,
    ...(process.env.MCP_RESOURCE_ALIASES ?? "").split(","),
  ]
    .map((value) => canonicalResource(value.trim()))
    .filter((value): value is string => Boolean(value));
  return [...new Set(list.length ? list : [DEFAULT_RESOURCE])];
}

export function issuer(): string {
  return (
    process.env.MCP_OAUTH_ISSUER?.trim() || "https://verifycarrier.com"
  ).replace(/\/+$/, "");
}

function tokenSecret(): string | null {
  const value = process.env.MCP_OAUTH_TOKEN_SECRET?.trim();
  return value && value.length >= 32 ? value : null;
}

/** The resource matching the host the client actually used, so metadata's `resource` equals the URL the user entered. */
export function resourceForHost(host: string | undefined): string {
  const all = resources();
  const wanted = host?.toLowerCase();
  return all.find((r) => new URL(r).host === wanted) ?? all[0];
}

export function resourceMetadataUrl(resource: string): string {
  const url = new URL(resource);
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
}

export function protectedResourceMetadata(host: string | undefined) {
  return {
    resource: resourceForHost(host),
    authorization_servers: [issuer()],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "VerifyCarrier Carrier Research",
    resource_documentation: `${issuer()}/plugin`,
  };
}

export type TokenUser = { sub: string; clientId: string };

/** Verifies signature, algorithm, issuer, audience, scope, expiry and subject shape. Null on any failure. */
export function verifyAccessToken(
  token: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): TokenUser | null {
  const secret = tokenSecret();
  if (!secret || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (header?.alg !== "HS256" || header?.typ !== "at+jwt") return null;
    const expected = Buffer.from(
      createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest("base64url"),
    );
    const actual = Buffer.from(parts[2]);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
      return null;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (claims?.iss !== issuer()) return null;
    if (!resources().includes(String(claims?.aud))) return null;
    if (typeof claims?.scope !== "string" || !claims.scope.split(" ").includes(OAUTH_SCOPE))
      return null;
    if (typeof claims?.exp !== "number" || claims.exp <= nowSeconds) return null;
    if (typeof claims?.iat !== "number" || claims.iat > nowSeconds + 60) return null;
    if (typeof claims?.sub !== "string" || !/^[1-9]\d{0,12}$/.test(claims.sub))
      return null;
    return { sub: claims.sub, clientId: String(claims.client_id ?? "") };
  } catch {
    return null;
  }
}

type Request = {
  headers: IncomingMessage["headers"];
  socket: Pick<IncomingMessage["socket"], "remoteAddress">;
};

/** Caller's network address: Vercel's edge-overwritten header only; loopback during local development. */
export function clientAddress(req: Request): string | null {
  if (process.env.CLOUDFLARE_WORKERS === "true") {
    const ip = req.headers["cf-connecting-ip"];
    return typeof ip === "string" && !ip.includes(",") && ip.trim() ? ip.trim() : null;
  }
  if (process.env.VERCEL === "1") {
    const ip = req.headers["x-vercel-forwarded-for"];
    return typeof ip === "string" && !ip.includes(",") && ip.trim() ? ip.trim() : null;
  }
  if (process.env.NODE_ENV === "production") return null;
  return req.socket.remoteAddress ?? null;
}

/** Search limit bucket: every hosted Claude request shares Anthropic's egress, so that range is one bucket. */
export function anonymousBucket(address: string): string {
  return matchesCidr(address, ANTHROPIC_EGRESS) ? "anthropic" : `ip:${address}`;
}

export type CallerContext = {
  trustedClient: boolean;
  oauthUser?: string;
  clientAddress?: string | null;
};
export type GateResult =
  | { kind: "ok"; context: CallerContext }
  | {
      kind: "reject";
      status: 401 | 503;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    };

function toolCalls(body: unknown): { id: unknown; name: unknown }[] {
  const messages = Array.isArray(body) ? body : [body];
  return messages
    .filter((m) => m && typeof m === "object" && (m as { method?: unknown }).method === "tools/call")
    .map((m) => ({
      id: (m as { id?: unknown }).id ?? null,
      name: (m as { params?: { name?: unknown } }).params?.name,
    }));
}

/**
 * Runs in the HTTP handler before the MCP SDK, because only an HTTP 401 with
 * WWW-Authenticate starts Claude's sign-in (a tool result is always a 200).
 *
 * Order: a valid VerifyCarrier bearer wins; otherwise the unchanged ChatGPT
 * origin check; otherwise protected tools get 401 and search runs anonymously.
 */
export async function gate(req: Request, body: unknown): Promise<GateResult> {
  const calls = toolCalls(body);
  if (calls.length === 0) return { kind: "ok", context: { trustedClient: false } };
  const auth = req.headers.authorization;
  const bearer =
    typeof auth === "string" && /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, "").trim() : null;
  const user = bearer ? verifyAccessToken(bearer) : null;
  if (user) return { kind: "ok", context: { trustedClient: false, oauthUser: user.sub } };
  if (await trustedChatGPT(req)) return { kind: "ok", context: { trustedClient: true } };
  if (calls.some((c) => typeof c.name === "string" && PROTECTED_TOOLS.has(c.name))) {
    if (!tokenSecret())
      return {
        kind: "reject",
        status: 503,
        headers: { "Content-Type": "application/json", "Retry-After": "60" },
        body: { jsonrpc: "2.0", id: calls[0].id, error: { code: -32603, message: "Sign-in is temporarily unavailable." } },
      };
    const metadataUrl = resourceMetadataUrl(resourceForHost(req.headers.host));
    const challenge = bearer
      ? `Bearer error="invalid_token", error_description="Sign in to VerifyCarrier again", resource_metadata="${metadataUrl}", scope="${OAUTH_SCOPE}"`
      : `Bearer resource_metadata="${metadataUrl}", scope="${OAUTH_SCOPE}"`;
    return {
      kind: "reject",
      status: 401,
      headers: { "Content-Type": "application/json", "WWW-Authenticate": challenge, "Cache-Control": "no-store" },
      body: {
        jsonrpc: "2.0",
        id: calls[0].id,
        error: { code: -32001, message: "Sign in to VerifyCarrier to look up a carrier." },
      },
    };
  }
  return { kind: "ok", context: { trustedClient: false, clientAddress: clientAddress(req) } };
}
