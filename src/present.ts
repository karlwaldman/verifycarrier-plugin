export function publicEvidence(e: any) {
  const c=e?.carrier?.data || {};
  const a=c?.authority_details || {};
  const i=c?.inspections_24mo || {};
  const crashes=c?.crashes_24mo || {};
  return {
    evidence_status: e?.status ?? "partial",
    generated_at: e?.response_generated_at ?? null,
    identity: {
      dot_number: e?.dot_number ?? c?.dot_number ?? null,
      legal_name: c?.legal_name ?? null,
      dba_name: c?.dba_name ?? null,
      city: c?.physical_city ?? null,
      state: c?.physical_state ?? null,
    },
    authority: {
      status: a?.status ?? a?.authority_status ?? c?.authority_status ?? null,
      common_authority: a?.common_authority ?? null,
      contract_authority: a?.contract_authority ?? null,
      broker_authority: a?.broker_authority ?? null,
    },
    safety: {
      safety_rating: c?.safety_rating ?? null,
      safety_rating_date: c?.safety_rating_date ?? null,
      inspections_24mo: {
        total: i?.total ?? i?.total_inspections ?? null,
        out_of_service: i?.out_of_service ?? i?.total_oos ?? null,
      },
      crashes_24mo: {
        total: crashes?.total ?? crashes?.total_crashes ?? null,
        fatal: crashes?.fatal ?? null,
        injury: crashes?.injury ?? null,
      },
    },
    insurance: {
      source_status: e?.insurance?.status ?? "unavailable",
      active_policy_count: Array.isArray(e?.insurance?.policies) ? e.insurance.policies.length : null,
    },
    ucc: {
      source_status: e?.ucc?.status ?? "unavailable",
      matched_history_count: e?.ucc?.total ?? null,
      interpretation: e?.ucc?.interpretation ?? "Historical matched filings are not an adverse-risk determination.",
    },
    review_evidence: {
      source_status: e?.public_review_evidence?.status ?? "unavailable",
    },
    source_availability: {
      carrier: e?.carrier?.status ?? "unavailable",
      insurance: e?.insurance?.status ?? "unavailable",
      ucc: e?.ucc?.status ?? "unavailable",
      public_review: e?.public_review_evidence?.status ?? "unavailable",
    },
    premium_boundary: {
      message: "Detailed filings, source records, saved reviews, higher-volume API access, and continuous monitoring remain in VerifyCarrier.",
    },
  };
}

export function evidenceSummary(e:any){ return publicEvidence(e); }

export function monitorUrl(researchId: string) {
  return `https://verifycarrier.com/carrier-monitoring?source=openai_plugin&research_id=${encodeURIComponent(researchId)}`;
}
