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

  async function connect() {
    client = new Client({ name: "external-client-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`)),
    );
    return client;
  }

  it("completes initialize with server identity, tools capability and instructions", async () => {
    const c = await connect();
    expect(c.getServerVersion()).toEqual({
      name: "verifycarrier-carrier-research",
      version: "0.2.0",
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

  it("rejects an invalid USDOT through schema validation", async () => {
    const response = await (
      await connect()
    ).callTool({
      name: "get_carrier_evidence",
      arguments: { dot: "000123" },
      _meta: { "openai/subject": "external-test" },
    });
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.content)).toContain("USDOT");
  });

  it.each(TOOLS)(
    "fails closed for %s when the caller is not a verified ChatGPT connector",
    async (name) => {
      const response = await (
        await connect()
      ).callTool({
        name,
        arguments:
          name === "search_carriers"
            ? { query: "ABC Trucking" }
            : { dot: "2930366" },
        _meta: { "openai/subject": "forged-subject" },
      });
      expect(response.isError).toBe(true);
      expect(response.structuredContent).toMatchObject({
        error: "user_identity_unavailable",
      });
    },
  );

  it("rejects non-POST and unknown paths at the HTTP layer", async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});
