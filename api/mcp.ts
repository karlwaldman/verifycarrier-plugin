import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "../src/server.js";
import { trustedChatGPT } from "../src/identity.js";

export const config = { maxDuration: 60 };

export default async function handler(
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse & {
    status(code: number): any;
    json(value: unknown): any;
  },
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "method_not_allowed" });
  }
  // Stateless transport is intentional for Vercel Functions: every JSON-RPC
  // request is self-contained and no in-memory session affinity is required.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  try {
    const body = req.body as { method?: string } | undefined;
    const trustedClient =
      body?.method === "tools/call" ? await trustedChatGPT(req) : false;
    await createServer({ trustedClient }).connect(transport);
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
