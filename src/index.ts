import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { config } from "./config.js";
import { createServer } from "./server.js";
import { gate } from "./oauth.js";
import quotaHandler from "../api/quota.js";
import protectedResourceHandler from "../api/protected-resource.js";

const server = http.createServer(async (req, res) => {
  if (req.url === "/api/quota") return quotaHandler(req, res);
  if (req.url?.startsWith("/.well-known/oauth-protected-resource"))
    return protectedResourceHandler(req, res);
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ ok: true, version: config.pluginVersion }));
  }
  if (req.url !== "/mcp") {
    res.writeHead(404);
    return res.end("not found");
  }
  if (req.method !== "POST") {
    res.writeHead(405, { Allow: "POST" });
    return res.end("method not allowed");
  }
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += Buffer.byteLength(chunk);
      if (size > 65536) {
        res.writeHead(413);
        res.end("request too large");
        return;
      }
      chunks.push(Buffer.from(chunk));
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      res.writeHead(400);
      res.end("invalid JSON");
      return;
    }
    const decision = await gate(req, body);
    if (decision.kind === "reject") {
      res.writeHead(decision.status, decision.headers);
      res.end(JSON.stringify(decision.body));
      return;
    }
    await createServer(decision.context).connect(transport);
    await transport.handleRequest(req, res, body);
  } catch {
    if (!res.headersSent) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "service_unavailable" }));
    }
  } finally {
    await transport.close().catch(() => undefined);
  }
});
server.listen(config.port, () =>
  console.log(`VerifyCarrier MCP listening on :${config.port}/mcp`),
);
