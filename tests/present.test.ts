import {describe,it,expect} from "vitest"; import {evidenceSummary,monitorUrl} from "../src/present.js";
describe("presentation",()=>{
  it("preserves partial status without leaking detail",()=>{
    const s=evidenceSummary({dot_number:"1",status:"partial",carrier:{status:"available",data:{legal_name:"X"}},insurance:{status:"unavailable"},ucc:{status:"available",total:0},public_review_evidence:{status:"unavailable"}});
    expect(s).toMatchObject({evidence_status:"partial",insurance:{source_status:"unavailable"},ucc:{matched_history_count:0}});
    expect(s).not.toHaveProperty("insurance.policies");
    expect(s).not.toHaveProperty("ucc.filings");
  });
  it("handoff contains no carrier identity",()=>{const u=monitorUrl("00000000-0000-4000-8000-000000000000");expect(u).toContain("research_id=");expect(u).not.toContain("dot");});
});
