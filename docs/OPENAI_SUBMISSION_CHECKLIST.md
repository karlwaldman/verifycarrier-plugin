# OpenAI Directory Submission Checklist

Source of truth: current OpenAI plugin submission, app-review, plugin-guideline, and submission-error documentation.

## Package
- [x] Root plugin.json with OpenAI listing metadata
- [x] Exactly one remote MCP declaration
- [x] MCP URL uses stable production HTTPS alias
- [x] Streamable HTTP transport
- [x] Carrier research skill packaged under skills/carrier-research/SKILL.md
- [x] 5 positive review cases
- [x] 3 negative review cases
- [x] Release notes
- [ ] Four required icon assets
- [ ] Reviewer-accessible demo recording URL

## Public publisher surfaces
- [x] Website URL selected: https://verifycarrier.com/carrier-vetting
- [ ] Support URL deployed: https://verifycarrier.com/support (PR #302)
- [x] Privacy URL exists: https://verifycarrier.com/privacy
- [x] Terms URL exists: https://verifycarrier.com/terms
- [ ] Plugin-specific privacy disclosure deployed

## MCP production
- [x] Public HTTPS deployment
- [x] Canonical /health returns HTTP 200
- [x] No Vercel production authentication wall
- [x] Curated evidence response; raw premium insurance/UCC records excluded
- [x] Internal research/telemetry IDs removed from model-visible output
- [x] Tools are read-only
- [ ] Dedicated VerifyCarrier service credential configured
- [ ] MCP initialize tested from external client
- [ ] tools/list tested from external client
- [ ] All 5 positive cases pass production
- [ ] All 3 negative/boundary cases pass production
- [ ] Current OpenAI portal tool scan passes

## Tool annotations
All tools are intended to advertise:
- readOnlyHint: true
- openWorldHint: true
- destructiveHint: false

Conservative submission justifications:
- search_carriers: Read-only because it only queries carrier search data and changes no state. Open-world because it retrieves current VerifyCarrier carrier data from an external service. Non-destructive because it cannot create, update, delete, purchase, message, or otherwise mutate anything.
- get_carrier_snapshot: Read-only because it retrieves and projects existing evidence only. Open-world because evidence comes from current external carrier sources through VerifyCarrier. Non-destructive because it has no mutation or transaction path.
- get_carrier_evidence: Read-only because it retrieves a curated evidence package and does not save a review, approve a carrier, or start monitoring. Open-world because it accesses current external carrier evidence through VerifyCarrier. Non-destructive because it cannot mutate carrier, account, billing, or monitoring state.
- compare_carriers: Read-only because it composes existing evidence for 2–3 carriers without changing state. Open-world because it queries current external evidence. Non-destructive because comparison has no write or transaction side effects.

## Publisher / portal manual steps
- [ ] Select OpenAI organization/project with global data residency
- [ ] Complete business verification for intended publisher identity (VerifyCarrier / Metiri Labs LLC as available)
- [ ] Confirm submitter has api.apps.read and api.apps.write
- [ ] Upload plugin ZIP
- [ ] Resolve package/skill safety scan findings
- [ ] Receive domain challenge token from portal
- [ ] Serve exact token at https://verifycarrier-plugin.vercel.app/.well-known/openai-apps-challenge (or eligible parent origin)
- [ ] Verify Domain in portal
- [ ] Connect MCP and Scan Tools
- [ ] Inspect scanned schemas/descriptions/annotations
- [ ] Enter reviewer credentials only if authentication is added; never put credentials in ZIP
- [ ] Add demo recording URL
- [ ] Complete attestations
- [ ] Submit for review
- [ ] After approval, explicitly Publish

## Review recording outline
Record a concise walkthrough showing:
1. Find a carrier by company name.
2. Research a known USDOT carrier.
3. Explain source availability/partial evidence.
4. Compare two carriers without choosing a winner.
5. Show a Carrier Watch handoff while making clear monitoring is not active until completed on VerifyCarrier.
6. Demonstrate one negative boundary: unavailable source remains unknown or invalid USDOT is rejected.

Do not show API keys, environment variables, private dashboards, real customer accounts, or internal telemetry IDs.

## Quality guardrails
- Public plugin must be useful as a complete carrier-research experience; do not describe it as a trial/demo.
- Do not advertise pricing/free trials in directory listing.
- Do not call a carrier safe/unsafe/approved solely from returned records.
- Unavailable upstream source is unknown, never a clean finding.
- Do not expose prompt text, carrier identifiers, raw evidence, email, notes, API keys, or credentials in product analytics.
- Keep tool names/descriptions literal and non-promotional.
