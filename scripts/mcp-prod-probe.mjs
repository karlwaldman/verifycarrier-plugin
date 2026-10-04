#!/usr/bin/env node
// Read-only probe of a deployed MCP endpoint as an external (non-ChatGPT)
// client. Usage: node scripts/mcp-prod-probe.mjs [mcp-url]
// Sends no credentials. Since 0.3.0 single-carrier lookups answer HTTP 401 with
// a sign-in challenge before any allowance write or upstream lookup; search is
// open, so P2 spends one anonymous search against the monthly budget.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const url = new URL(
  process.argv[2] ?? "https://verifycarrier-plugin.vercel.app/mcp",
);
const client = new Client({
  name: "verifycarrier-prod-probe",
  version: "1.0.0",
});
await client.connect(new StreamableHTTPClientTransport(url));
const meta = { "openai/subject": "external-probe-not-chatgpt" };
const results = [];
const record = (id, expected, observed, pass) =>
  results.push({ id, expected, observed, pass });

const server = client.getServerVersion();
record(
  "initialize",
  "serverInfo verifycarrier-carrier-research + tools capability + instructions",
  `${server?.name}@${server?.version}; tools=${Boolean(client.getServerCapabilities()?.tools)}; instructions=${(client.getInstructions() ?? "").length} chars`,
  server?.name === "verifycarrier-carrier-research" &&
    Boolean(client.getServerCapabilities()?.tools) &&
    Boolean(client.getInstructions()),
);

const { tools } = await client.listTools();
const names = tools.map((t) => t.name);
const annotated = tools.every(
  (t) =>
    t.annotations?.readOnlyHint === true &&
    t.annotations?.openWorldHint === true &&
    t.annotations?.destructiveHint === false,
);
record(
  "tools/list",
  "search_carriers, get_carrier_snapshot, get_carrier_evidence; all readOnly/openWorld/non-destructive",
  `${names.join(", ")}; annotations ok=${annotated}`,
  names.join() ===
    "search_carriers,get_carrier_snapshot,get_carrier_evidence" && annotated,
);

async function call(name, args) {
  const r = await client.callTool({ name, arguments: args, _meta: meta });
  const text = (r.content ?? []).map((c) => c.text ?? "").join(" ");
  return {
    isError: r.isError === true,
    code: r.structuredContent?.error,
    text: text.slice(0, 160),
  };
}
const show = (r) =>
  `isError=${r.isError} error=${r.code ?? "-"} text="${r.text}"`;

/** Raw tools/call so the HTTP status and WWW-Authenticate header are visible. */
async function raw(name, args) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: meta },
    }),
  });
  return {
    status: response.status,
    challenge: response.headers.get("www-authenticate") ?? "",
  };
}
const challenged = (r) =>
  r.status === 401 && /resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource/.test(r.challenge);
const showRaw = (r) => `HTTP ${r.status} www-authenticate="${r.challenge}"`;

const p1 = await raw("get_carrier_evidence", { dot: "2930366" });
record(
  "P1/P4 get_carrier_evidence 2930366 (external, no token, forged subject)",
  "HTTP 401 with resource_metadata sign-in challenge (N4)",
  showRaw(p1),
  challenged(p1),
);
const p2 = await call("search_carriers", { query: "ABC Trucking" });
record(
  "P2 search_carriers 'ABC Trucking' (external, signed out)",
  "candidate list, or a bounded rate-limit error; never an identity error",
  show(p2),
  !p2.isError || ["too_many_requests", "anonymous_search_limit", "service_busy"].includes(p2.code),
);
const p3 = await raw("get_carrier_snapshot", { dot: "123456" });
record(
  "P3 get_carrier_snapshot 123456 (external, no token)",
  "HTTP 401 with resource_metadata sign-in challenge (N4)",
  showRaw(p3),
  challenged(p3),
);
record(
  "N1 no ranking/compare tool exposed",
  "no compare/rank/approve tool in tools/list",
  names.join(", "),
  !names.some((n) => /compare|rank|approve|hire/.test(n)),
);
const n2 = await call("search_carriers", { query: "ab" });
record(
  "N2 schema validation (search query too short)",
  "schema validation error before any upstream call",
  show(n2),
  n2.isError,
);
const metadataUrl = new URL(`/.well-known/oauth-protected-resource${url.pathname}`, url);
const prm = await fetch(metadataUrl).then((r) => r.json()).catch(() => null);
record(
  "RFC 9728 protected resource metadata",
  "resource equals this URL; authorization server https://verifycarrier.com",
  JSON.stringify(prm),
  prm?.resource === url.href.replace(/\/$/, "") &&
    prm?.authorization_servers?.[0] === "https://verifycarrier.com",
);

await client.close();
console.log(
  JSON.stringify(
    { url: url.href, at: new Date().toISOString(), results },
    null,
    2,
  ),
);
process.exitCode = results.every((r) => r.pass) ? 0 : 1;
