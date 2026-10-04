#!/usr/bin/env node
// Read-only probe of a deployed MCP endpoint as an external (non-ChatGPT)
// client. Usage: node scripts/mcp-prod-probe.mjs [mcp-url]
// Sends no credentials. Identity-gated tool calls are expected to fail closed
// before any allowance write or upstream lookup, so this never spends quota.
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
const gated = (r) => r.isError && r.code === "user_identity_unavailable";
const show = (r) =>
  `isError=${r.isError} error=${r.code ?? "-"} text="${r.text}"`;

const p1 = await call("get_carrier_evidence", { dot: "2930366" });
record(
  "P1/P4 get_carrier_evidence 2930366 (external)",
  "fails closed: user_identity_unavailable",
  show(p1),
  gated(p1),
);
const p2 = await call("search_carriers", { query: "ABC Trucking" });
record(
  "P2 search_carriers 'ABC Trucking' (external)",
  "fails closed: user_identity_unavailable",
  show(p2),
  gated(p2),
);
const p3 = await call("get_carrier_snapshot", { dot: "123456" });
record(
  "P3 get_carrier_snapshot 123456 (external)",
  "fails closed: user_identity_unavailable",
  show(p3),
  gated(p3),
);
record(
  "N1 no ranking/compare tool exposed",
  "no compare/rank/approve tool in tools/list",
  names.join(", "),
  !names.some((n) => /compare|rank|approve|hire/.test(n)),
);
const n2 = await call("get_carrier_evidence", { dot: "000123" });
record(
  "N2 get_carrier_evidence 000123",
  "schema validation error mentioning USDOT",
  show(n2),
  n2.isError && /USDOT/.test(n2.text),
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
