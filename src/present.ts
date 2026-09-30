export function evidenceSummary(e: any) {
  const c=e?.carrier?.data || {};
  const authority=c?.authority_details || {};
  const basics=c?.basics || {};
  return {
    dot_number: e?.dot_number ?? c?.dot_number ?? null,
    legal_name: c?.legal_name ?? basics?.legal_name ?? null,
    dba_name: c?.dba_name ?? basics?.dba_name ?? null,
    state: c?.physical_state ?? basics?.physical_state ?? null,
    overall_status: e?.status ?? "partial",
    carrier_source_status: e?.carrier?.status ?? "unavailable",
    authority: authority,
    insurance_status: e?.insurance?.status ?? "unavailable",
    insurance_policy_count: Array.isArray(e?.insurance?.policies) ? e.insurance.policies.length : null,
    ucc_status: e?.ucc?.status ?? "unavailable",
    ucc_total: e?.ucc?.total ?? null,
    review_evidence_status: e?.public_review_evidence?.status ?? "unavailable",
    response_generated_at: e?.response_generated_at ?? null,
  };
}
export function monitorUrl(researchId: string) {
  // V1 lands on the existing monitoring surface. Issue #297 will replace this
  // with a signed attribution handoff without carrying carrier identity.
  return `https://verifycarrier.com/carrier-monitoring?source=openai_plugin&research_id=${encodeURIComponent(researchId)}`;
}
