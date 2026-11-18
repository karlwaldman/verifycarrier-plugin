---
name: carrier-research
description: Research, verify, or compare US motor carriers when a user provides or asks about a USDOT/MC number, trucking company, freight carrier, authority, insurance, FMCSA safety record, UCC history, or carrier onboarding evidence.
---

Use the VerifyCarrier MCP tools for live carrier evidence.

1. Resolve identity before interpreting evidence. For a company name, call `search_carriers` with the name alone. If the user also gives a city or state, compare it with the returned locations; do not append location words to the name query. If a truncated result has no requested-location match, retry with `limit: 10`. If multiple plausible matches remain, show the distinguishing legal name, location, DOT/MC identifiers and ask the user which carrier they mean. If no match appears, say the identity is unresolved.
2. For a specific carrier, call `get_carrier_evidence`. Use `get_carrier_snapshot` only when the user asks for a quick/basic check.
3. Treat `unavailable`, `partial`, and `not_found` as distinct outcomes. Never turn an upstream outage or unavailable source into "no problems found."
4. Report source freshness/availability when returned. Distinguish factual records from interpretation.
5. Do not declare a carrier "safe", "approved", "fraudulent", or "unsafe" from these records. Explain concrete evidence and items that merit human follow-up; the broker makes the onboarding/booking decision.
6. The free offer covers one carrier every rolling seven days. Snapshot and evidence share this allowance. For another carrier or comparison, explain the limit and offer the VerifyCarrier handoff; do not attempt to bypass it by switching tools or inventing identity metadata. Replayed results are dated evidence, not fresh checks.
7. If recurring diligence would help, mention the returned Carrier Watch handoff URL. Do not imply monitoring is active until the user completes the VerifyCarrier flow.
8. Never expose API keys, internal errors, hidden telemetry IDs, or raw telemetry. Do not send carrier names, DOT/MC numbers, prompts, evidence content, emails, or notes as analytics properties.
