// External-client contract test: spawns the real HTTP server (src/index.ts)
// as a child process and connects with the official MCP SDK client over
// Streamable HTTP, the same transport ChatGPT/Codex use. Unlike server.test.ts
// (in-memory transport), this exercises HTTP routing, body parsing, the
// stateless transport and the identity gate end to end. No database or
// upstream is reachable: every assertion must hold before either is touched.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer as netServer } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { signAccessToken } from "./helpers/token.js";

const TOKEN_SECRET = "external-client-oauth-secret-0123456789abcdef";

const root = fileURLToPath(new URL("..", import.meta.url));
const TOOLS = [
  "search_carriers",
  "get_carrier_snapshot",
  "get_carrier_evidence",
];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = netServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

async function waitForHealth(url: string, child: ChildProcess) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`server exited with code ${child.exitCode}`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not become healthy");
}

describe("MCP server as seen by an external Streamable HTTP client", () => {
  let child: ChildProcess;
  let base: string;
  let client: Client | undefined;
  let stderr = "";

  beforeAll(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      PORT: String(port),
      // NODE_ENV=production disables the localhost trust shortcut, so the
      // server behaves as it does for any non-ChatGPT caller in production.
      NODE_ENV: "production",
      PLUGIN_IDENTITY_HASH_SECRET:
        "external-client-test-secret-at-least-thirty-two-chars",
      // Unroutable upstream and no database: a leak past the gate would fail.
      VERIFYCARRIER_BASE_URL: "http://127.0.0.1:9",
      MCP_OAUTH_TOKEN_SECRET: TOKEN_SECRET,
    };
    child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: root,
      env,
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
    await waitForHealth(`${base}/health`, child);
  }, 20_000);

  afterAll(async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
    }
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  async function connect(headers: Record<string, string> = {}) {
    client = new Client({ name: "external-client-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers },
      }),
    );
    return client;
  }
  const rawCall = (name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": LATEST_PROTOCOL_VERSION,
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name, arguments: args, _meta: { "openai/subject": "forged-subject" } },
      }),
    });

  it("completes initialize with server identity, tools capability and instructions", async () => {
    const c = await connect();
    expect(c.getServerVersion()).toEqual({
      name: "verifycarrier-carrier-research",
      version: "0.3.0",
    });
    expect(c.getServerCapabilities()?.tools).toBeDefined();
    const instructions = c.getInstructions() ?? "";
    expect(instructions).toContain("Resolve carrier identity");
    expect(instructions).toMatch(/safe\/unsafe/);
    expect(stderr).toBe("");
  });

  it("negotiates the protocol version on a raw initialize request", async () => {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "raw", version: "1" },
        },
      }),
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    const data = text
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice(6);
    const message = JSON.parse(data ?? text);
    expect(message).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        serverInfo: { name: "verifycarrier-carrier-research" },
      },
    });
  });

  it("lists exactly the three read-only single-carrier tools with review annotations", async () => {
    const { tools } = await (await connect()).listTools();
    expect(tools.map((tool) => tool.name)).toEqual(TOOLS);
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      });
      expect(tool.inputSchema.type, tool.name).toBe("object");
    }
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(byName.search_carriers.inputSchema).toMatchObject({
      required: ["query"],
      properties: {
        query: { type: "string", minLength: 3, maxLength: 120 },
        limit: { type: "integer", minimum: 1, maximum: 10, default: 5 },
      },
    });
    for (const name of ["get_carrier_snapshot", "get_carrier_evidence"]) {
      expect(byName[name].inputSchema).toMatchObject({
        required: ["dot"],
        properties: { dot: { type: "string", pattern: "^[1-9]\\d{0,7}$" } },
      });
    }
  });

  it("rejects an invalid USDOT through schema validation once signed in (N2)", async () => {
    const response = await (
      await connect({ authorization: `Bearer ${signAccessToken(TOKEN_SECRET)}` })
    ).callTool({
      name: "get_carrier_evidence",
      arguments: { dot: "000123" },
      _meta: { "openai/subject": "external-test" },
    });
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.content)).toContain("USDOT");
  });

  it("rejects an invalid search query through schema validation without sign-in", async () => {
    const response = await (await connect()).callTool({
      name: "search_carriers",
      arguments: { query: "ab" },
    });
    expect(response.isError).toBe(true);
  });

  it.each(["get_carrier_snapshot", "get_carrier_evidence"])(
    "answers %s from a non-ChatGPT caller with a forged subject and no token with HTTP 401 and a sign-in challenge (N4)",
    async (name) => {
      const response = await rawCall(name, { dot: "2930366" });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(
        `Bearer resource_metadata="https://verifycarrier-plugin.vercel.app/.well-known/oauth-protected-resource/mcp", scope="carrier:research"`,
      );
      expect(await response.json()).toMatchObject({ jsonrpc: "2.0", id: 9, error: { code: -32001 } });
      await expect(
        (await connect()).callTool({ name, arguments: { dot: "2930366" }, _meta: { "openai/subject": "forged-subject" } }),
      ).rejects.toThrow();
    },
  );

  it.each([
    ["signed with another key", signAccessToken("another-secret-another-secret-another-secret")],
    ["expired", signAccessToken(TOKEN_SECRET, { exp: Math.floor(Date.now() / 1000) - 5 })],
    ["for another audience", signAccessToken(TOKEN_SECRET, { aud: "https://evil.example/mcp" })],
  ])("rejects a bearer token %s with invalid_token", async (_label, token) => {
    const response = await rawCall("get_carrier_evidence", { dot: "2930366" }, { authorization: `Bearer ${token}` });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("never treats a forged ChatGPT subject as an identity for search (N4)", async () => {
    // Production off Vercel has no trusted client address, so anonymous search
    // fails closed before storage or the upstream; the forged subject is ignored.
    const response = await (await connect()).callTool({
      name: "search_carriers",
      arguments: { query: "ABC Trucking" },
      _meta: { "openai/subject": "forged-subject" },
    });
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({ error: "client_address_unavailable" });
  });

  it("serves RFC 9728 protected resource metadata at both well-known paths", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        authorization_servers: ["https://verifycarrier.com"],
        scopes_supported: ["carrier:research"],
        bearer_methods_supported: ["header"],
      });
    }
  });

  it("serves JSON discovery metadata on GET and HEAD /mcp, handles OPTIONS, and rejects unsupported methods and unknown paths", async () => {
    const getRes = await fetch(`${base}/mcp`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-type")).toContain("application/json");
    expect(getRes.headers.get("cache-control")).toBe("public, max-age=300");
    expect(getRes.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
    expect(await getRes.json()).toMatchObject({
      name: "verifycarrier-carrier-research",
      transport: "streamable-http",
      endpoint: "https://mcp.verifycarrier.com/mcp",
      method: "POST",
      agent_card: "https://verifycarrier.com/.well-known/agent.json",
      docs: "https://verifycarrier.com/plugin",
      tools: TOOLS,
    });

    const headRes = await fetch(`${base}/mcp`, { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("cache-control")).toBe("public, max-age=300");
    expect(headRes.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
    expect(await headRes.text()).toBe("");

    const optRes = await fetch(`${base}/mcp`, { method: "OPTIONS" });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");

    for (const method of ["PUT", "DELETE", "PATCH"]) {
      const badRes = await fetch(`${base}/mcp`, { method });
      expect(badRes.status, method).toBe(405);
      expect(badRes.headers.get("allow"), method).toBe(
        "GET, HEAD, POST, OPTIONS",
      );
    }

    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});
