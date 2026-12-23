import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/worker.js";
import apiMcpHandler from "../api/mcp.js";

const EXPECTED_TOOLS = [
  "search_carriers",
  "get_carrier_snapshot",
  "get_carrier_evidence",
];

describe("MCP HTTP discovery and method handling (Cloudflare Worker)", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("CLOUDFLARE_WORKERS", "true");
    vi.stubEnv("MCP_RESOURCE_URL", "https://mcp.verifycarrier.com/mcp");
    vi.stubEnv(
      "MCP_OAUTH_TOKEN_SECRET",
      "worker-test-oauth-secret-0123456789abcdef",
    );
    vi.stubEnv(
      "PLUGIN_IDENTITY_HASH_SECRET",
      "worker-test-hash-secret-0123456789abcdef",
    );
    vi.stubEnv("NODE_ENV", "production");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["/mcp", "/api/mcp"])(
    "returns 200 OK JSON discovery metadata for GET %s",
    async (path) => {
      const res = await worker.fetch(
        new Request(`https://mcp.verifycarrier.com${path}`, { method: "GET" }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
      expect(res.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      const body = await res.json();
      expect(body).toMatchObject({
        $schema:
          "https://static.modelcontextprotocol.io/schemas/2025-07-09/server.schema.json",
        name: "verifycarrier-carrier-research",
        transport: "streamable-http",
        endpoint: "https://mcp.verifycarrier.com/mcp",
        method: "POST",
        agent_card: "https://verifycarrier.com/.well-known/agent.json",
        docs: "https://verifycarrier.com/plugin",
        tools: EXPECTED_TOOLS,
        remotes: [
          {
            type: "streamable-http",
            url: "https://mcp.verifycarrier.com/mcp",
          },
        ],
      });
      expect(typeof body.description).toBe("string");
      expect(body.description.length).toBeGreaterThan(20);
    },
  );

  it("returns 200 OK with empty body and discovery headers for HEAD /mcp", async () => {
    const res = await worker.fetch(
      new Request("https://mcp.verifycarrier.com/mcp", { method: "HEAD" }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
    expect(await res.text()).toBe("");
  });

  it("returns 204 CORS preflight for OPTIONS /mcp", async () => {
    const res = await worker.fetch(
      new Request("https://mcp.verifycarrier.com/mcp", { method: "OPTIONS" }),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toBe(
      "GET, HEAD, POST, OPTIONS",
    );
  });

  it.each(["PUT", "DELETE", "PATCH"])(
    "returns 405 method_not_allowed for %s /mcp",
    async (method) => {
      const res = await worker.fetch(
        new Request("https://mcp.verifycarrier.com/mcp", { method }),
      );
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
      expect(await res.json()).toEqual({ error: "method_not_allowed" });
    },
  );

  it("preserves POST /mcp Streamable HTTP initialize behavior", async () => {
    const res = await worker.fetch(
      new Request("https://mcp.verifycarrier.com/mcp", {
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
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "worker-test", version: "1.0.0" },
          },
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        serverInfo: { name: "verifycarrier-carrier-research" },
      },
    });
  });

  it("preserves POST /mcp OAuth 401 gate on protected tools", async () => {
    const res = await worker.fetch(
      new Request("https://mcp.verifycarrier.com/mcp", {
        method: "POST",
        headers: {
          host: "mcp.verifycarrier.com",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "get_carrier_evidence",
            arguments: { dot: "2930366" },
          },
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://mcp.verifycarrier.com/.well-known/oauth-protected-resource/mcp", scope="carrier:research"',
    );
  });
});

describe("MCP HTTP discovery and method handling (Vercel api/mcp handler)", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("MCP_RESOURCE_URL", "https://mcp.verifycarrier.com/mcp");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function callApiHandler(method: string) {
    const server = http.createServer((req, res) => {
      const vercelRes = Object.assign(res, {
        status(code: number) {
          res.statusCode = code;
          return vercelRes;
        },
        json(value: unknown) {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(value));
          return vercelRes;
        },
      });
      void apiMcpHandler(req, vercelRes);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("no port");
      return await fetch(`http://127.0.0.1:${addr.port}/mcp`, { method });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it("returns 200 OK JSON discovery metadata on GET /mcp", async () => {
    const res = await callApiHandler("GET");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
    expect(await res.json()).toMatchObject({
      name: "verifycarrier-carrier-research",
      transport: "streamable-http",
      endpoint: "https://mcp.verifycarrier.com/mcp",
      method: "POST",
      agent_card: "https://verifycarrier.com/.well-known/agent.json",
      docs: "https://verifycarrier.com/plugin",
      tools: EXPECTED_TOOLS,
    });
  });

  it("returns 200 OK with empty body on HEAD /mcp", async () => {
    const res = await callApiHandler("HEAD");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
    expect(await res.text()).toBe("");
  });

  it("returns 204 on OPTIONS /mcp", async () => {
    const res = await callApiHandler("OPTIONS");
    expect(res.status).toBe(204);
    expect(res.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
  });

  it.each(["PUT", "DELETE", "PATCH"])(
    "returns 405 method_not_allowed on %s /mcp",
    async (method) => {
      const res = await callApiHandler(method);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS");
      expect(await res.json()).toEqual({ error: "method_not_allowed" });
    },
  );
});
