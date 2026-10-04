// Resource-server gate for the Claude connector: who may call which tool, and
// which allowance subject each caller gets. Negative paths first.
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  anonymousBucket,
  gate,
  protectedResourceMetadata,
  verifyAccessToken,
} from "../src/oauth.js";
import { createServer } from "../src/server.js";
import { opaqueHash } from "../src/identity.js";
import type { AllowanceStore } from "../src/allowances.js";

const upstream = vi.hoisted(() => ({ evidence: vi.fn(), search: vi.fn(), telemetry: vi.fn() }));
vi.mock("../src/verifycarrier.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  carrierEvidence: upstream.evidence,
  searchCarriers: upstream.search,
}));
vi.mock("../src/telemetry.js", () => ({ emitOperationalEvent: upstream.telemetry }));

const SECRET = "plugin-oauth-test-secret-0123456789abcdef-xyz";
const RESOURCE = "https://verifycarrier-plugin.vercel.app/mcp";
/** Signed by the authorization server's own signAccessToken (karlwaldman/verifycarrier app/_lib/mcp-oauth/crypto.ts). */
const INTEROP_SECRET = "interop-fixture-secret-0123456789abcdef-xyz";
const INTEROP_TOKEN =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6ImF0K2p3dCJ9.eyJpc3MiOiJodHRwczovL3ZlcmlmeWNhcnJpZXIuY29tIiwiYXVkIjoiaHR0cHM6Ly92ZXJpZnljYXJyaWVyLXBsdWdpbi52ZXJjZWwuYXBwL21jcCIsInN1YiI6IjQxIiwiY2xpZW50X2lkIjoidmNjX2ludGVyb3BmaXh0dXJlY2xpZW50MDAwIiwic2NvcGUiOiJjYXJyaWVyOnJlc2VhcmNoIiwiZ2lkIjoiMDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAxIiwianRpIjoiMDAwMDAwMDAtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDAwMDAyIiwiaWF0IjoxNzkwMDAwMDAwLCJleHAiOjQxMDI0NDQ4MDB9.iOC88nGA9qVZOe5q4Q1dNrUqqLFxsSGmWnJdjtSF_Ls";

export function sign(
  claims: Record<string, unknown>,
  secret = SECRET,
  header: Record<string, unknown> = { alg: "HS256", typ: "at+jwt" },
) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${Buffer.from(JSON.stringify(header)).toString("base64url")}.${Buffer.from(
    JSON.stringify({
      iss: "https://verifycarrier.com",
      aud: RESOURCE,
      sub: "41",
      client_id: "vcc_client",
      scope: "carrier:research",
      iat: now,
      exp: now + 900,
      ...claims,
    }),
  ).toString("base64url")}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

const req = (headers: Record<string, string> = {}, remoteAddress = "203.0.113.9") => ({
  headers: { host: "verifycarrier-plugin.vercel.app", ...headers },
  socket: { remoteAddress },
});
const call = (name: string, args: Record<string, unknown> = { dot: "198" }) => ({
  jsonrpc: "2.0",
  id: 7,
  method: "tools/call",
  params: { name, arguments: args, _meta: { "openai/subject": "forged" } },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("MCP_OAUTH_TOKEN_SECRET", SECRET);
  vi.stubEnv("MCP_RESOURCE_URL", RESOURCE);
  vi.stubEnv("PLUGIN_IDENTITY_HASH_SECRET", "test-only-hash-secret-at-least-thirty-two-characters");
  // Production, not on Vercel: the ChatGPT origin check can never pass here.
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("access token verification", () => {
  it("accepts a token minted by the authorization server (cross-repo interop)", () => {
    vi.stubEnv("MCP_OAUTH_TOKEN_SECRET", INTEROP_SECRET);
    expect(verifyAccessToken(INTEROP_TOKEN)).toEqual({ sub: "41", clientId: "vcc_interopfixtureclient000" });
  });
  it.each([
    ["wrong signing key", sign({}, "another-secret-another-secret-another-secret")],
    ["expired", sign({ exp: Math.floor(Date.now() / 1000) - 1 })],
    ["issued in the future", sign({ iat: Math.floor(Date.now() / 1000) + 3600 })],
    ["another audience", sign({ aud: "https://evil.example/mcp" })],
    ["another issuer", sign({ iss: "https://evil.example" })],
    ["missing scope", sign({ scope: "profile" })],
    ["non-numeric subject", sign({ sub: "admin" })],
    ["alg none", sign({}, SECRET, { alg: "none", typ: "at+jwt" })],
    ["wrong typ", sign({}, SECRET, { alg: "HS256", typ: "JWT" })],
    ["garbage", "not.a.token"],
  ])("rejects a token with %s", (_label, token) => {
    expect(verifyAccessToken(token)).toBeNull();
  });
  it("rejects a tampered payload", () => {
    const [h, , s] = sign({}).split(".");
    const forged = Buffer.from(JSON.stringify({ iss: "https://verifycarrier.com", aud: RESOURCE, sub: "1", scope: "carrier:research", iat: 1, exp: 4102444800 })).toString("base64url");
    expect(verifyAccessToken(`${h}.${forged}.${s}`)).toBeNull();
  });
  it("fails closed without a configured secret", () => {
    vi.stubEnv("MCP_OAUTH_TOKEN_SECRET", "");
    expect(verifyAccessToken(sign({}))).toBeNull();
  });
  it("accepts a migration alias audience only when configured", () => {
    const token = sign({ aud: "https://mcp.verifycarrier.com/mcp" });
    expect(verifyAccessToken(token)).toBeNull();
    vi.stubEnv("MCP_RESOURCE_ALIASES", "https://mcp.verifycarrier.com/mcp");
    expect(verifyAccessToken(token)?.sub).toBe("41");
  });
});

describe("HTTP gate (before the MCP SDK)", () => {
  it.each(["get_carrier_snapshot", "get_carrier_evidence"])(
    "answers %s without a token with 401 and a resource_metadata challenge",
    async (name) => {
      const result = await gate(req(), call(name));
      expect(result.kind).toBe("reject");
      if (result.kind !== "reject") return;
      expect(result.status).toBe(401);
      expect(result.headers["WWW-Authenticate"]).toBe(
        'Bearer resource_metadata="https://verifycarrier-plugin.vercel.app/.well-known/oauth-protected-resource/mcp", scope="carrier:research"',
      );
      expect(result.body).toMatchObject({ jsonrpc: "2.0", id: 7 });
    },
  );
  it("answers an invalid token with invalid_token so the client signs in again", async () => {
    const result = await gate(req({ authorization: `Bearer ${sign({}, "wrong-secret-wrong-secret-wrong-secret")}` }), call("get_carrier_evidence"));
    expect(result.kind === "reject" && result.headers["WWW-Authenticate"]).toContain('error="invalid_token"');
  });
  it("challenges a forged ChatGPT subject on a protected tool (N4)", async () => {
    const result = await gate(req({ "x-vercel-forwarded-for": "192.0.2.7" }), call("get_carrier_evidence"));
    expect(result.kind === "reject" && result.status).toBe(401);
  });
  it("protects a batch that contains any protected call", async () => {
    const result = await gate(req(), [call("search_carriers", { query: "abc" }), call("get_carrier_snapshot")]);
    expect(result.kind === "reject" && result.status).toBe(401);
  });
  it("returns 503, not a sign-in loop, when the token secret is missing", async () => {
    vi.stubEnv("MCP_OAUTH_TOKEN_SECRET", "");
    const result = await gate(req(), call("get_carrier_evidence"));
    expect(result.kind === "reject" && result.status).toBe(503);
  });
  it("passes a valid token as the account subject", async () => {
    expect(await gate(req({ authorization: `Bearer ${sign({ sub: "99" })}` }), call("get_carrier_evidence"))).toEqual({
      kind: "ok",
      context: { trustedClient: false, oauthUser: "99" },
    });
  });
  it("lets search through anonymously without the client address in production off Vercel", async () => {
    expect(await gate(req(), call("search_carriers", { query: "abc" }))).toEqual({
      kind: "ok",
      context: { trustedClient: false, clientAddress: null },
    });
  });
  it("uses only Vercel's edge header for the anonymous address", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ prefixes: [{ ipv4Prefix: "192.0.2.0/24" }] }) }));
    try {
      const out = await gate(req({ "x-vercel-forwarded-for": "160.79.104.20", "x-forwarded-for": "1.2.3.4" }), call("search_carriers", { query: "abc" }));
      expect(out).toEqual({ kind: "ok", context: { trustedClient: false, clientAddress: "160.79.104.20" } });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("does not inspect initialize or tools/list", async () => {
    expect(await gate(req(), { jsonrpc: "2.0", id: 1, method: "tools/list" })).toEqual({ kind: "ok", context: { trustedClient: false } });
  });
});

describe("protected resource metadata (RFC 9728)", () => {
  it("names the authorization server, scope and the resource the user entered", () => {
    expect(protectedResourceMetadata("verifycarrier-plugin.vercel.app")).toEqual({
      resource: RESOURCE,
      authorization_servers: ["https://verifycarrier.com"],
      scopes_supported: ["carrier:research"],
      bearer_methods_supported: ["header"],
      resource_name: "VerifyCarrier Carrier Research",
      resource_documentation: "https://verifycarrier.com/plugin",
    });
    vi.stubEnv("MCP_RESOURCE_URL", "https://mcp.verifycarrier.com/mcp");
    vi.stubEnv("MCP_RESOURCE_ALIASES", RESOURCE);
    expect(protectedResourceMetadata("mcp.verifycarrier.com").resource).toBe("https://mcp.verifycarrier.com/mcp");
    expect(protectedResourceMetadata("verifycarrier-plugin.vercel.app").resource).toBe(RESOURCE);
    expect(protectedResourceMetadata("evil.example").resource).toBe("https://mcp.verifycarrier.com/mcp");
  });
});

describe("allowance subjects per caller", () => {
  let client: Client;
  let store: { [K in keyof AllowanceStore]: ReturnType<typeof vi.fn> };
  const evidence = {
    dot_number: "198",
    status: "available",
    response_generated_at: "2026-10-01T00:00:00Z",
    carrier: { status: "available", data: { dot_number: "198", legal_name: "PUBLIC CARRIER" } },
  };
  async function connect(context: Record<string, unknown>) {
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await createServer({ ...context, store: store as unknown as AllowanceStore }).connect(serverTransport);
    client = new Client({ name: "test", version: "1" });
    await client.connect(clientTransport);
  }
  beforeEach(() => {
    store = {
      reserveResearch: vi.fn().mockResolvedValue({ kind: "reserved", id: "r" }),
      complete: vi.fn().mockResolvedValue(undefined),
      release: vi.fn().mockResolvedValue(undefined),
      reserveSearch: vi.fn().mockResolvedValue(undefined),
      reserveAnonymousSearch: vi.fn().mockResolvedValue(undefined),
      budget: vi.fn(),
    };
    upstream.evidence.mockResolvedValue(evidence);
    upstream.search.mockResolvedValue({ count: 1, results: [] });
  });
  afterEach(async () => client?.close());

  it("keys a signed-in lookup on the VerifyCarrier account, never on a forged ChatGPT subject", async () => {
    await connect({ trustedClient: false, oauthUser: "41" });
    const response = await client.callTool({ name: "get_carrier_evidence", arguments: { dot: "198" }, _meta: { "openai/subject": "victim" } });
    expect(response.isError).not.toBe(true);
    const subject = store.reserveResearch.mock.calls[0][0];
    expect(subject).toBe(opaqueHash("vc_user", "41"));
    expect(subject).not.toBe(opaqueHash("subject", "victim"));
    expect(subject).not.toBe(opaqueHash("subject", "41"));
    expect(JSON.stringify(response.structuredContent)).toContain("source=claude_connector");
  });
  it("gives two accounts independent allowances", async () => {
    await connect({ trustedClient: false, oauthUser: "41" });
    await client.callTool({ name: "get_carrier_snapshot", arguments: { dot: "198" } });
    await client.close();
    await connect({ trustedClient: false, oauthUser: "42" });
    await client.callTool({ name: "get_carrier_snapshot", arguments: { dot: "198" } });
    const [a, b] = store.reserveResearch.mock.calls.map((c) => c[0]);
    expect(a).not.toBe(b);
  });
  it("returns the handoff when the account's weekly lookup is used", async () => {
    const { AllowanceError } = await import("../src/allowances.js");
    store.reserveResearch.mockRejectedValue(new AllowanceError("weekly_allowance_used", "used", "2026-10-11T00:00:00.000Z"));
    await connect({ trustedClient: false, oauthUser: "41" });
    const response = await client.callTool({ name: "get_carrier_evidence", arguments: { dot: "199" } });
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toEqual({
      error: "weekly_allowance_used",
      retry_at: "2026-10-11T00:00:00.000Z",
      carrier_watch_url: "https://verifycarrier.com/carrier-monitoring?source=claude_connector",
    });
    expect(upstream.evidence).not.toHaveBeenCalled();
  });
  it("anonymous search uses a per-address bucket and ignores a forged ChatGPT subject", async () => {
    await connect({ trustedClient: false, clientAddress: "203.0.113.9" });
    const response = await client.callTool({ name: "search_carriers", arguments: { query: "Carrier" }, _meta: { "openai/subject": "victim" } });
    expect(response.isError).not.toBe(true);
    expect(store.reserveSearch).not.toHaveBeenCalled();
    expect(store.reserveAnonymousSearch).toHaveBeenCalledWith(opaqueHash("anon", "ip:203.0.113.9"), opaqueHash("anon", "daily"), 10);
  });
  it("all hosted Claude traffic shares one search bucket", async () => {
    expect(anonymousBucket("160.79.104.1")).toBe("anthropic");
    expect(anonymousBucket("160.79.111.254")).toBe("anthropic");
    expect(anonymousBucket("160.79.112.1")).toBe("ip:160.79.112.1");
    await connect({ trustedClient: false, clientAddress: "160.79.105.3" });
    await client.callTool({ name: "search_carriers", arguments: { query: "Carrier" } });
    expect(store.reserveAnonymousSearch).toHaveBeenCalledWith(opaqueHash("anon", "anthropic"), opaqueHash("anon", "daily"), 20);
  });
  it("fails closed for anonymous search with no client address, before the upstream", async () => {
    await connect({ trustedClient: false, clientAddress: null });
    const response = await client.callTool({ name: "search_carriers", arguments: { query: "Carrier" } });
    expect(response.structuredContent).toMatchObject({ error: "client_address_unavailable" });
    expect(upstream.search).not.toHaveBeenCalled();
  });
  it("an anonymous caller still cannot reach a lookup through the SDK (defence in depth)", async () => {
    await connect({ trustedClient: false, clientAddress: "203.0.113.9" });
    const response = await client.callTool({ name: "get_carrier_evidence", arguments: { dot: "198" }, _meta: { "openai/subject": "forged" } });
    expect(response.structuredContent).toMatchObject({ error: "user_identity_unavailable" });
    expect(store.reserveResearch).not.toHaveBeenCalled();
  });
  it("leaves the ChatGPT path unchanged: subject, handoff source and telemetry shape", async () => {
    await connect({ trustedClient: true });
    const response = await client.callTool({ name: "get_carrier_evidence", arguments: { dot: "198" }, _meta: { "openai/subject": "host-user" } });
    expect(store.reserveResearch.mock.calls[0][0]).toBe(opaqueHash("subject", "host-user"));
    expect(JSON.stringify(response.structuredContent)).toContain("source=openai_plugin");
    expect(Object.keys(upstream.telemetry.mock.calls[0][1]).sort()).toEqual(["duration_ms", "outcome", "research_id", "tool"]);
    await client.callTool({ name: "search_carriers", arguments: { query: "Carrier" }, _meta: { "openai/subject": "host-user" } });
    expect(store.reserveSearch).toHaveBeenCalledWith(opaqueHash("subject", "host-user"));
  });
  it("tags non-ChatGPT telemetry with a bounded surface only", async () => {
    await connect({ trustedClient: false, oauthUser: "41" });
    await client.callTool({ name: "get_carrier_evidence", arguments: { dot: "198" } });
    expect(upstream.telemetry.mock.calls[0][1]).toMatchObject({ client_surface: "oauth" });
    expect(JSON.stringify(upstream.telemetry.mock.calls)).not.toMatch(/198|PUBLIC CARRIER|"41"/);
  });
});

describe("tool descriptions follow Anthropic's directory review criteria", () => {
  it("are factual, non-promotional and annotated read-only with titles", async () => {
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await createServer({}).connect(serverTransport);
    const c = new Client({ name: "t", version: "1" });
    await c.connect(clientTransport);
    const { tools } = await c.listTools();
    for (const tool of tools) {
      expect(tool.name.length).toBeLessThanOrEqual(64);
      expect(tool.title).toBeTruthy();
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.description).not.toMatch(/free|VerifyCarrier|monitoring|subscribe|upgrade|trial/i);
    }
    expect(c.getInstructions()).not.toMatch(/free/i);
    await c.close();
  });
});
