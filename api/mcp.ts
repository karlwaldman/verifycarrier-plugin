import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "../src/server.js";

export const config = { maxDuration: 60 };

export default async function handler(req: IncomingMessage & { body?: unknown },res: ServerResponse & { status(code:number): any; json(value:unknown): any }){
  if (req.method !== "POST") {
    res.setHeader("Allow","POST");
    return res.status(405).json({error:"method_not_allowed"});
  }
  // Stateless transport is intentional for Vercel Functions: every JSON-RPC
  // request is self-contained and no in-memory session affinity is required.
  const transport = new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
  try {
    await createServer().connect(transport);
    await transport.handleRequest(req,res,req.body);
  } catch {
    if (!res.headersSent) res.status(500).json({error:"mcp_server_error"});
  } finally {
    try { await transport.close(); } catch {}
  }
}
