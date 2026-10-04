# Marketplace allowance and deployment

Each host-provided `openai/subject` receives one successful single-carrier lookup
every rolling seven days. Snapshot and evidence share the allowance. The same
carrier replays the dated public result for that period, without another research telemetry event. Internal research IDs are never exposed
in MCP output or handoff URLs. A new carrier returns the next availability timestamp and a VerifyCarrier
handoff. Free comparison is removed. A partial response with confirmed carrier
identity is usable; missing identity, wrong identity, source failure, malformed
input and failed persistence do not consume the weekly allowance.

Every reserved outgoing API attempt, including search and source failures,
counts against the atomic 10,000-call UTC monthly budget. Replays, blocked
requests, MCP initialization and tool discovery do not. The service also limits
new upstream requests to ten per subject per minute and sixty globally per
minute. A crashed request's reservation expires after 90 seconds; fencing
prevents its late result from replacing another request's result.

## Identity and hosting

On Vercel, tool calls must originate in the current published ChatGPT connector
egress ranges, using Vercel's edge-overwritten `x-vercel-forwarded-for` header.
Ranges refresh every 15 minutes; failed refresh and missing subject fail closed.
The subject must come from MCP request `_meta`, never model-supplied arguments.
The local server accepts loopback during development only. No production bypass
token, caller-supplied IP override, or randomly generated user identity exists.

This is a network origin restriction, not cryptographic client authentication;
OpenAI recommends mTLS for that. It supports ChatGPT connector traffic, not arbitrary
Codex clients. Validate actual ChatGPT subject metadata during developer-mode
acceptance; absent metadata gets a recovery message, never anonymous free quota.
Before enabling a trusted proxy in front of Vercel, replace this origin check.

References: https://developers.openai.com/plugins/reference,
https://developers.openai.com/api/docs/guides/ip-addresses,
https://vercel.com/docs/headers/request-headers.

## Claude connector (since 0.3.0)

Claude has no host-provided user identity, and its hosted apps all call from
Anthropic's egress range `160.79.104.0/21`, so an IP cannot stand in for a user.
Claude callers use Anthropic's lazy-authentication pattern instead:

- `search_carriers` needs no sign-in. Signed-out searches share one
  per-minute bucket per network address (Anthropic's whole range is one bucket,
  20/minute; other addresses 10/minute) and one global cap per UTC day
  (`PLUGIN_ANON_SEARCH_DAILY`, default 100). They also count against the
  monthly upstream budget. Both counters live in the existing `subjects` table
  under HMAC keys, so no schema change is required.
- `get_carrier_snapshot` / `get_carrier_evidence` from a non-ChatGPT caller
  without a valid VerifyCarrier access token get HTTP 401 with
  `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`
  before the MCP SDK runs. Claude then signs the user in at
  https://verifycarrier.com (OAuth 2.1, PKCE S256) and retries with a bearer.
- Tokens are HS256 `at+jwt` signed with `MCP_OAUTH_TOKEN_SECRET`, shared with
  the authorization server. The plugin checks signature, `iss`, `aud` (this MCP
  URL or a configured alias), `scope=carrier:research`, `exp` and `iat`. The
  token's `sub` (VerifyCarrier account number) becomes the allowance subject
  `HMAC("vc_user:<sub>")`, a separate namespace from ChatGPT subjects, so each
  VerifyCarrier account gets its own weekly lookup.
- Order in the HTTP handler: valid bearer, else the unchanged ChatGPT origin
  check, else 401 (lookups) or anonymous (search). ChatGPT requests carry no
  bearer and take exactly the 0.2.0 path. A forged `openai/subject` from any
  other caller is never used as an identity.
- Revocation: access tokens live 15 minutes and are not introspected, so a
  revoked grant stops at the next refresh (at most 15 minutes).

References: https://claude.com/docs/connectors/building/authentication,
https://claude.com/docs/connectors/building/lazy-authentication,
https://platform.claude.com/docs/en/api/ip-addresses.

## Server-only configuration

| Variable | Destination | Purpose |
|---|---|---|
| `VERIFYCARRIER_API_KEY` | Vercel production Secret | Existing dedicated service credential |
| `VERIFYCARRIER_BASE_URL` | Vercel production Config | `https://verifycarrier.com` |
| `PLUGIN_DATABASE_URL` | Vercel production Secret | Dedicated PostgreSQL role restricted to `verifycarrier_plugin` schema |
| `PLUGIN_IDENTITY_HASH_SECRET` | Vercel production Secret | Stable random secret, at least 32 characters, for HMAC identifiers |
| `PLUGIN_MONITOR_TOKEN` | Vercel production Secret and GitHub Actions secret | Read only aggregate budget status |
| `MCP_OAUTH_TOKEN_SECRET` | Vercel production Secret (same value as the main app's) | Verifies VerifyCarrier access tokens; 32+ characters. Missing: lookups from Claude answer 503, ChatGPT unaffected |
| `MCP_RESOURCE_URL` | Vercel production Config | Canonical MCP URL, default `https://verifycarrier-plugin.vercel.app/mcp`; set to `https://mcp.verifycarrier.com/mcp` after the custom domain is live |
| `MCP_RESOURCE_ALIASES` | Vercel production Config | Comma-separated old URLs still accepted as token audience during a domain move |
| `MCP_OAUTH_ISSUER` | Vercel production Config (optional) | Authorization server issuer, default `https://verifycarrier.com` |
| `PLUGIN_ANON_SEARCH_DAILY` | Vercel production Config (optional) | Signed-out searches per UTC day across all callers, default 100 |

Use independent preview database credentials, hash secret and monitor token.
Never expose any secret through `NEXT_PUBLIC_` variables, command arguments,
telemetry or MCP results. Changing the identity hash secret resets identity
continuity; preserve it unless performing a planned security rotation.
Only filtered public evidence is stored. Subject and carrier matching keys
are HMACs; no raw host subject or premium evidence is stored or logged.

## Release order

1. Apply `database/001_allowances.sql` as the DB owner in a guarded transaction.
2. Create a dedicated runtime role, grant only schema USAGE and table
   SELECT/INSERT/UPDATE; deny access to customer, billing and carrier-source
   tables. Store its connection string as `PLUGIN_DATABASE_URL`.
3. Configure the secrets above. Set the backend Config
   `VERIFYCARRIER_PLUGIN_ACCOUNT_ID=129` and release the corresponding
   VerifyCarrier API allowance PR. The account remains on `free`, with no
   monitoring, billing, trial or password access.
4. Release this plugin only after both PRs pass CI and the approved release window.
5. Run the checks below, then dispatch `Plugin budget monitor`. Verify both the
   aggregate response and a successful workflow; scheduled alert delivery is
   not proven by writing the workflow.

`scripts/provision-storage.mjs` performs steps 1–2 with a verified empty-state
export, an inspected dry-run, guarded transaction and runtime privilege checks.
Set `PLUGIN_ADMIN_DATABASE_URL` in the process environment and
`PLUGIN_STORAGE_RECEIPT` to an absolute private backup path, then run
`node scripts/provision-storage.mjs`. It refuses existing roles/schemas rather
than changing credentials or overwriting allowances. The receipt contains the
database URL and generated hash/monitor secrets with mode 0600; feed values to
the Vercel/GitHub secret commands through stdin, never command arguments.

## Verification

Local: create a disposable local DB named `verifycarrier_plugin_test_<suffix>`;
run `PLUGIN_TEST_DATABASE_URL=postgresql://localhost/<db> npm test` then
`npm run build`. CI uses a disposable PostgreSQL 16 service; no concurrency
tests are skipped there. Tests cover races, UTC monthly boundaries,
failures, expiry fencing, malformed 200s, public filtering, identity and alerts.

After release, initialize `/mcp` and list tools: expect only search, snapshot and
evidence. A direct HTTP caller forging `_meta.openai/subject` or a forwarded IP
must get HTTP 401 with a `resource_metadata` challenge on snapshot/evidence
(0.3.0+; `user_identity_unavailable` before) with no upstream use, and on search
is treated as anonymous, never as the forged subject
(`node scripts/mcp-prod-probe.mjs`). From ChatGPT, research
USDOT 198, replay through the other research tool, then request another DOT:
expect one upstream lookup, an identical saved public result on replay, and a
weekly-limit result with `retry_at` on the second carrier. A separate ChatGPT
account must receive an independent allowance. Check the dedicated backend key
returns `X-RateLimit-Limit: 10000`, then review runtime logs and persisted counters.

`GET /api/quota` requires the monitor bearer token and returns only used/limit/reset.
Hourly GitHub Actions opens one issue per crossed threshold per month at
50%, 80%, and 95%; unavailable/malformed quota evidence opens an incident and
fails the workflow. Runtime threshold logs are emitted after committed reservations.

Rollback the plugin deployment first, then remove the backend account Config
to restore 100 calls/month. Preserve the plugin schema and hash secret for
allowance continuity. Do not delete cached user allowances during rollback.
