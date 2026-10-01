import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { allowanceStore } from "../src/allowances.js";

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
) {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET");
    return res.end(JSON.stringify({ error: "method_not_allowed" }));
  }
  const secret = process.env.PLUGIN_MONITOR_TOKEN;
  if (!secret || secret.length < 32) {
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: "monitor_not_configured" }));
  }
  const auth = req.headers.authorization;
  const expected = Buffer.from(`Bearer ${secret}`),
    actual = Buffer.from(typeof auth === "string" ? auth : "");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: "unauthorized" }));
  }
  try {
    res.statusCode = 200;
    res.end(JSON.stringify(await allowanceStore().budget()));
  } catch {
    res.statusCode = 503;
    res.end(JSON.stringify({ error: "quota_storage_unavailable" }));
  }
}
