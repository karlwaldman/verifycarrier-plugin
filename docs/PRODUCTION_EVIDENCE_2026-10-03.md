# Production MCP evidence — 2026-10-03

Target: `https://verifycarrier-plugin.vercel.app/mcp` (plugin 0.2.0, `/health` returned `{"ok":true,"version":"0.2.0"}`).
Client: official MCP SDK 1.31.0 `StreamableHTTPClientTransport`, run from a developer machine via
`node scripts/mcp-prod-probe.mjs`. No credentials sent. Run at 2026-10-04T00:18:55Z (UTC).

## Why the positive cases cannot pass from outside ChatGPT

Every `tools/call` that passes schema validation goes through `subjectHash()`, which requires a
trusted ChatGPT connector caller (`x-vercel-forwarded-for` inside `openai.com/chatgpt-connectors.json`).
Any other caller gets `user_identity_unavailable` before the allowance store or the
VerifyCarrier upstream is touched. That is the designed behaviour, and the probe confirms it is
live. It also means the content of the five positive cases can only be observed in ChatGPT
developer mode. Running them from here would need the server-side `VERIFYCARRIER_API_KEY`, which
this run deliberately did not pull.

## Results (review suite in `plugin.json`: 5 positive, 3 negative, plus one boundary)

| Case | Prompt / input | Production observation | Verdict |
| --- | --- | --- | --- |
| Protocol | `initialize` | `verifycarrier-carrier-research@0.2.0`, tools capability, 360-char instructions, protocol `2025-06-18` | PASS |
| Protocol | `tools/list` | `search_carriers`, `get_carrier_snapshot`, `get_carrier_evidence`; all `readOnlyHint=true`, `openWorldHint=true`, `destructiveHint=false` | PASS |
| P1 | Research USDOT 2930366 → `get_carrier_evidence {dot:"2930366"}` | Tool exists, input accepted; external call fails closed `user_identity_unavailable` | BLOCKED: content needs ChatGPT dev mode |
| P2 | Find ABC Trucking in Texas → `search_carriers {query:"ABC Trucking"}` | Same fail-closed response | BLOCKED: content needs ChatGPT dev mode |
| P3 | Quick check DOT 123456 → `get_carrier_snapshot {dot:"123456"}` | Same fail-closed response | BLOCKED: content needs ChatGPT dev mode |
| P4 | Investigate DOT 2930366 → `get_carrier_evidence` | Same call shape as P1; same fail-closed response | BLOCKED: content needs ChatGPT dev mode |
| P5 | Show the same carrier again → replay | Requires a stored result for a verified ChatGPT subject | BLOCKED: needs ChatGPT dev mode |
| N1 | Which of DOT 123456 and 654321 should I hire? | `tools/list` exposes no compare/rank/approve tool; the ranking refusal itself is model behaviour in ChatGPT | PASS (tool surface); model reply unverified |
| N2 | Research DOT 000123 | `MCP error -32602 … USDOT must be 1–8 digits and cannot start with zero.` No handler, no upstream | PASS |
| N3 | Insurance source unavailable → do not report "no insurance problems" | Cannot force an upstream outage in production; covered by `tests/server.test.ts` (unusable HTTP-200 evidence is rejected and the weekly credit released) and `src/present.ts` | NOT RUNNABLE in production; unit-tested |
| N4 (boundary) | Non-ChatGPT caller with forged `openai/subject` | All three tools return `user_identity_unavailable`; no allowance or upstream call | PASS |

Totals: 5 PASS (2 protocol, N1 surface, N2, N4), 5 BLOCKED (P1–P5), 1 not runnable (N3).

## Automated coverage added in the same PR

`tests/external-client.test.ts` spawns `src/index.ts` as a child process with
`NODE_ENV=production`, no database and an unroutable upstream, then connects with the SDK
Streamable HTTP client. Eight assertions: initialize identity and instructions, raw protocol
negotiation, `tools/list` names, annotations and input schemas, invalid-DOT schema rejection,
fail-closed identity gate for each tool, and 405/404 at the HTTP layer. Proven red: with
`NODE_ENV=development` the three identity-gate tests fail.

## Remaining manual step

Run P1–P5, N1 and N3 in ChatGPT developer mode against this URL and record the demo
(`docs/SUBMISSION_TESTS.md`). P1 and P4 both spend the weekly allowance on 2930366; run P3
(123456) from a second account or after the window, since another carrier inside seven days
returns `weekly_allowance_used` by design.
