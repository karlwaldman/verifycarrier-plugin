import type { IncomingMessage, ServerResponse } from "node:http";
import { protectedResourceMetadata } from "../src/oauth.js";

/** RFC 9728 protected resource metadata, served at /.well-known/oauth-protected-resource[/mcp]. */
export default function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Content-Type", "application/json");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET, HEAD");
    return res.end(JSON.stringify({ error: "method_not_allowed" }));
  }
  res.setHeader("Cache-Control", "public, max-age=300");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.statusCode = 200;
  res.end(JSON.stringify(protectedResourceMetadata(req.headers.host)));
}
