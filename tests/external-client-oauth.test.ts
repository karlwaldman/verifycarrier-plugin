// End to end as Claude sees it: the real HTTP server as a child process, the
// official MCP SDK client over Streamable HTTP with NO ChatGPT identity, a
// VerifyCarrier bearer token, a disposable PostgreSQL database and a local fake
// VerifyCarrier upstream that also records the telemetry the server sends.
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { signAccessToken } from "./helpers/token.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const adminUrl = process.env.PLUGIN_TEST_DATABASE_URL;
const TOKEN_SECRET = "external-oauth-secret-0123456789abcdef-xyz";
const DOT = "2930366";
const OTHER_DOT = "1987654";
const NAME = "EXAMPLE LOOKUP CARRIER LLC";
const QUERY = "Example Lookup";

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)),
  );
}

describe.skipIf(!adminUrl)("Claude-style external client with a VerifyCarrier token", () => {
  let child: ChildProcess, upstream: http.Server, base: string, dbUrl: string, dbName: string;
  let client: Client | undefined;
  const upstreamCalls: string[] = [];
  const telemetry: string[] = [];

  beforeAll(async () => {
    const admin = new URL(adminUrl!);
    if (!["", "localhost", "127.0.0.1"].includes(admin.hostname))
      throw new Error("Tests require a disposable local test database");
    dbName = `verifycarrier_plugin_test_ext_${process.pid}`;
    const adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();
    await adminClient.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await adminClient.query(`CREATE DATABASE ${dbName}`);
    await adminClient.end();
    const target = new URL(adminUrl!);
    target.pathname = `/${dbName}`;
    dbUrl = target.toString();
    const setup = new pg.Client({ connectionString: dbUrl });
    await setup.connect();
    await setup.query(await readFile(new URL("../database/001_allowances.sql", import.meta.url), "utf8"));
    await setup.end();

    upstream = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/telemetry") {
          telemetry.push(body);
          return res.end("{}");
        }
        upstreamCalls.push(req.url ?? "");
        if (req.url?.startsWith("/api/search"))
          return res.end(JSON.stringify({ count: 1, results: [{ dot_number: DOT, legal_name: NAME }] }));
        const match = req.url?.match(/^\/api\/carrier\/(\d+)\/evidence$/);
        if (match && req.headers.authorization === "Bearer fake-service-key")
          return res.end(
            JSON.stringify({
              dot_number: match[1],
              status: "available",
              response_generated_at: "2026-10-04T00:00:00Z",
              carrier: { status: "available", data: { dot_number: match[1], legal_name: NAME } },
              insurance: { status: "available", policies: [] },
              ucc: { status: "available", total: 0, filings: [] },
            }),
          );
        res.statusCode = 404;
        res.end("{}");
      });
    });
    const upstreamPort = await listen(upstream);
    const probe = http.createServer();
    const port = await listen(probe);
    await new Promise((r) => probe.close(r));
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        // libpq-style defaults (database user) for a local test URL without credentials.
        ...(process.env.USER ? { USER: process.env.USER } : {}),
        PORT: String(port),
        NODE_ENV: "production",
        PLUGIN_IDENTITY_HASH_SECRET: "external-oauth-hash-secret-at-least-thirty-two",
        PLUGIN_DATABASE_URL: dbUrl,
        VERIFYCARRIER_BASE_URL: `http://127.0.0.1:${upstreamPort}`,
        VERIFYCARRIER_API_KEY: "fake-service-key",
        PLUGIN_TELEMETRY_URL: `http://127.0.0.1:${upstreamPort}/telemetry`,
        MCP_OAUTH_TOKEN_SECRET: TOKEN_SECRET,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const deadline = Date.now() + 15_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error("server exited");
      try {
        if ((await fetch(`${base}/health`)).ok) break;
      } catch {}
      if (Date.now() > deadline) throw new Error("server did not start");
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 30_000);

  afterAll(async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((r) => child.once("exit", r));
    }
    await new Promise((r) => upstream?.close(r));
    const adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();
    await adminClient.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await adminClient.end();
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
  });

  async function connect(sub: string) {
    client = new Client({ name: "claude-ai", version: "1.0.0" });
    const token = signAccessToken(TOKEN_SECRET, { sub });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    return { client, token };
  }

  it("returns a successful read-only lookup within the account's allowance, then the handoff when it is used", async () => {
    const { client: c, token } = await connect("41");
    const search = await c.callTool({ name: "search_carriers", arguments: { query: QUERY } });
    expect(search.isError, JSON.stringify(search)).not.toBe(true);
    expect(search.structuredContent).toMatchObject({ count: 1 });

    const first = await c.callTool({ name: "get_carrier_evidence", arguments: { dot: DOT }, _meta: { "openai/subject": "victim" } });
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent).toMatchObject({
      evidence_status: "available",
      identity: { dot_number: DOT, legal_name: NAME },
      carrier_watch_url: "https://verifycarrier.com/carrier-monitoring?source=claude_connector",
    });

    const replay = await c.callTool({ name: "get_carrier_snapshot", arguments: { dot: DOT } });
    expect(replay.structuredContent).toEqual(first.structuredContent);
    expect(upstreamCalls.filter((u) => u.includes("/evidence"))).toHaveLength(1);

    const exhausted = await c.callTool({ name: "get_carrier_evidence", arguments: { dot: OTHER_DOT } });
    expect(exhausted.isError).toBe(true);
    expect(exhausted.structuredContent).toMatchObject({
      error: "weekly_allowance_used",
      retry_at: expect.any(String),
      carrier_watch_url: "https://verifycarrier.com/carrier-monitoring?source=claude_connector",
    });
    expect(upstreamCalls.filter((u) => u.includes("/evidence"))).toHaveLength(1);

    // Another VerifyCarrier account has its own allowance.
    await c.close();
    const other = await connect("42");
    const second = await other.client.callTool({ name: "get_carrier_evidence", arguments: { dot: OTHER_DOT } });
    expect(second.isError).not.toBe(true);

    // Stored identifiers are HMACs: no account number, forged subject or DOT in clear.
    const db = new pg.Client({ connectionString: dbUrl });
    await db.connect();
    const rows = await db.query("SELECT subject_hash, carrier_hash FROM verifycarrier_plugin.subjects");
    await db.end();
    const stored = JSON.stringify(rows.rows);
    for (const value of ["victim", DOT, OTHER_DOT, `"41"`, `"42"`]) expect(stored).not.toContain(value);

    // Telemetry on the wire: bounded enums and random ids only.
    await new Promise((r) => setTimeout(r, 100));
    expect(telemetry.length).toBeGreaterThanOrEqual(3);
    for (const body of telemetry) {
      const event = JSON.parse(body);
      for (const key of ["task_id", "research_id"])
        if (key in event.properties) expect(event.properties[key]).toMatch(/^[0-9a-f-]{36}$/);
      // Random UUIDs can contain digit runs; check every other value for leaks.
      const scrubbed = JSON.stringify({ ...event, properties: { ...event.properties, task_id: 0, research_id: 0 } });
      for (const leak of [DOT, OTHER_DOT, NAME, QUERY, "victim", token, "vcc_external_test_client", "Bearer"])
        expect(scrubbed).not.toContain(leak);
      expect(event.properties.client_surface).toBe("oauth");
      expect(Object.keys(event.properties).every((k) =>
        ["tool", "outcome", "duration_ms", "result_count", "task_id", "research_id", "client_surface", "plugin_version"].includes(k),
      )).toBe(true);
    }
  });
});
