import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "../src/server.js";
import { gate } from "../src/oauth.js";
import {
  MCP_ALLOW_HEADER,
  MCP_DISCOVERY_HEADERS,
  MCP_OPTIONS_HEADERS,
  mcpDiscoveryMetadata,
} from "../src/discovery.js";

export const config = { maxDuration: 60 };

export default async function handler(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse & {
    status(code: number): any;
    json(value: unknown): any;
  },
) {
  if (req.method === "OPTIONS") {
    for (const [name, value] of Object.entries(MCP_OPTIONS_HEADERS))
      res.setHeader(name, value);
    res.statusCode = 204;
    return res.end();
  }
  if (req.method === "GET") {
    for (const [name, value] of Object.entries(MCP_DISCOVERY_HEADERS))
      res.setHeader(name, value);
    res.statusCode = 200;
    return res.end(JSON.stringify(mcpDiscoveryMetadata()));
  }
  if (req.method === "HEAD") {
    for (const [name, value] of Object.entries(MCP_DISCOVERY_HEADERS))
      res.setHeader(name, value);
    res.statusCode = 200;
    return res.end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", MCP_ALLOW_HEADER);
    return res.status(405).json({ error: "method_not_allowed" });
  }
  // Stateless transport is intentional for Vercel Functions: every JSON-RPC
  // request is self-contained and no in-memory session affinity is required.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  try {
    // Identity is decided before the SDK runs: only an HTTP 401 starts
    // Claude's sign-in. ChatGPT callers take the unchanged origin check.
    const decision = await gate(req, req.body);
    if (decision.kind === "reject") {
      for (const [name, value] of Object.entries(decision.headers))
        res.setHeader(name, value);
      return res.status(decision.status).json(decision.body);
    }
    await createServer(decision.context).connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch {
    if (!res.headersSent)
      res.status(503).json({ error: "mcp_service_unavailable" });
  } finally {
    try {
      await transport.close();
    } catch {}
  }
}
