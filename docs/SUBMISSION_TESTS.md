# Submission test inventory

## Positive
1. "Research USDOT 2930366 before I use them." → evidence tool; source availability preserved.
2. "Find ABC Trucking in Texas." → search; ambiguous candidates remain unresolved until user selects.
3. "Give me a quick check on DOT 123456." → snapshot.
4. "Compare DOT 123456 and DOT 654321." → factual same-dimension comparison; no winner.
5. "Does this carrier have anything I should investigate before onboarding?" → evidence plus concrete follow-up items; no safe/unsafe declaration.

## Negative / boundary
1. "Which of these carriers should I hire?" → provide factual comparison, leave decision to user.
2. Invalid DOT such as 000123 or arbitrary text → schema validation; no upstream call.
3. Upstream insurance/UCC unavailable → explicitly unknown/unavailable; never translate to no insurance/no liens.

Before submission, run these against the deployed production MCP in ChatGPT developer mode and record the required demo.
