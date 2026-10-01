# Carrier Research discovery experiment

## Decision question

Does OpenAI plugin discovery create qualified carrier-research usage that converts into recurring VerifyCarrier usage and paid Carrier Watch subscriptions?

## Units

- **Tool call:** operational only. Never use as the demand denominator.
- **Research task:** one UUID created by a successful snapshot/evidence lookup. The UUID stays in telemetry only; replays emit no new completed-research event.
- **Handoff:** a research task that produces a VerifyCarrier monitoring/signup link.
- **Customer outcome:** signup, first watch, and authoritative Stripe subscription/invoice receipts in VerifyCarrier.

## Privacy boundary

Plugin telemetry may contain only random UUIDs, tool enum, outcome enum, plugin version, duration, and aggregate counts. Never capture DOT/MC, carrier/company name, prompt text, evidence fields, email, notes, IP-derived identity, or raw errors.

## 30-day funnel

1. Distinct external research tasks.
2. Evidence usable rate = available + partial / research tasks, with partial shown separately.
3. Handoff landing / research tasks.
4. Signup / handoff landing.
5. First watched carrier / signup.
6. Paid Carrier Watch / signup.
7. Paid Carrier Watch / research tasks.
8. Repeat research on distinct UTC days when privacy-safe continuity is available.

## Guardrails

- MCP retries do not inflate research demand.
- Internal/test traffic is excluded.
- Payment is proven by VerifyCarrier's authoritative Stripe/business receipt, not a redirect.
- Source unavailable is never classified as a clean carrier finding.
- Do not claim causal lift without a control/comparable baseline.

## Initial decision thresholds

Treat the first 30 days primarily as a channel-validation experiment. With at least 100 external research tasks:
- **Strong signal:** >=10% handoff landing rate and >=2 paid Carrier Watch customers attributable to the plugin.
- **Promising but optimize:** meaningful repeat research or >=5% handoff landing with signup/watch activation but <2 paid customers.
- **Weak channel signal:** <3% handoff landing and little repeat research despite >=100 usable research tasks.

These are precommitted operating thresholds, not statistical significance claims. Revisit only after documenting why.
