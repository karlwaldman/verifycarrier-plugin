import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { carrierEvidence, searchCarriers, VerifyCarrierError } from "./verifycarrier.js";
import { evidenceSummary, publicEvidence, monitorUrl } from "./present.js";
import { emitOperationalEvent } from "./telemetry.js";

const Dot = z.string().regex(/^[1-9]\d{0,7}$/, "USDOT must be 1–8 digits and cannot start with zero.");

function result(structuredContent:any, text:string) {
  return { structuredContent, content:[{type:"text" as const,text}] };
}
function failure(error:unknown) {
  if (error instanceof VerifyCarrierError) return { isError:true, content:[{type:"text" as const,text:`${error.code}: ${error.message}`}] };
  return { isError:true, content:[{type:"text" as const,text:"VerifyCarrier data is temporarily unavailable."}] };
}

export function createServer() {
  const server = new McpServer(
    {name:"verifycarrier-carrier-research",version:"0.1.0"},
    {instructions:"Resolve carrier identity before interpreting evidence. Distinguish unavailable/partial sources from negative findings. Present factual evidence and source freshness; never make the broker's approval decision or call a carrier safe/unsafe."}
  );

  server.registerTool("search_carriers",{
    title:"Search US motor carriers",
    description:"Find US motor carriers by legal or DBA company name before researching a specific carrier.",
    inputSchema:{query:z.string().min(3).max(120),limit:z.number().int().min(1).max(10).default(5)},
    annotations:{readOnlyHint:true,openWorldHint:true,destructiveHint:false}
  },async ({query,limit})=>{
    const task=randomUUID(), start=Date.now();
    try { const data=await searchCarriers(query,limit); await emitOperationalEvent("plugin_tool_completed",{tool:"search_carriers",outcome:"available",duration_ms:Date.now()-start,result_count:data?.count??0,task_id:task}); return result(data,`Found ${data?.count??0} carrier candidate(s). Resolve the intended identity before interpreting evidence.`); }
    catch(e){await emitOperationalEvent("plugin_tool_completed",{tool:"search_carriers",outcome:"failed",duration_ms:Date.now()-start,task_id:task}); return failure(e);}
  });

  server.registerTool("get_carrier_snapshot",{
    title:"Get carrier snapshot",
    description:"Get a concise factual snapshot for a known USDOT carrier, including source availability, authority-related evidence, insurance availability and UCC evidence counts.",
    inputSchema:{dot:Dot},
    annotations:{readOnlyHint:true,openWorldHint:true,destructiveHint:false}
  },async ({dot})=>{
    const researchId=randomUUID(),start=Date.now();
    try {const e=await carrierEvidence(dot); const s=evidenceSummary(e); const outcome=e?.status==="available"?"available":"partial"; await emitOperationalEvent("plugin_research_completed",{tool:"get_carrier_snapshot",outcome,duration_ms:Date.now()-start,research_id:researchId}); return result({...s,carrier_watch_url:"https://verifycarrier.com/carrier-monitoring?source=openai_plugin"},`Carrier snapshot retrieved with overall evidence status: ${s.evidence_status}. Treat unavailable sources as unknown, not clean findings.`);}
    catch(e){await emitOperationalEvent("plugin_research_completed",{tool:"get_carrier_snapshot",outcome:e instanceof VerifyCarrierError&&e.status===404?"not_found":"failed",duration_ms:Date.now()-start,research_id:researchId}); return failure(e);}
  });

  server.registerTool("get_carrier_evidence",{
    title:"Research carrier evidence",
    description:"Retrieve VerifyCarrier's source-attributed evidence package for a known USDOT carrier: FMCSA carrier/authority/safety evidence, insurance, matched UCC history, company profile and public review evidence.",
    inputSchema:{dot:Dot},
    annotations:{readOnlyHint:true,openWorldHint:true,destructiveHint:false}
  },async ({dot})=>{
    const researchId=randomUUID(),start=Date.now();
    try {const e=await carrierEvidence(dot); const outcome=e?.status==="available"?"available":"partial"; await emitOperationalEvent("plugin_research_completed",{tool:"get_carrier_evidence",outcome,duration_ms:Date.now()-start,research_id:researchId}); return result({...publicEvidence(e),carrier_watch_url:"https://verifycarrier.com/carrier-monitoring?source=openai_plugin"},`Carrier evidence retrieved with status ${e?.status??"partial"}. Explain concrete records and source availability; do not declare the carrier safe, approved, fraudulent, or unsafe.`);}
    catch(e){await emitOperationalEvent("plugin_research_completed",{tool:"get_carrier_evidence",outcome:e instanceof VerifyCarrierError&&e.status===404?"not_found":"failed",duration_ms:Date.now()-start,research_id:researchId}); return failure(e);}
  });

  server.registerTool("compare_carriers",{
    title:"Compare carrier evidence",
    description:"Compare the same factual VerifyCarrier evidence dimensions for 2–3 known USDOT carriers. Does not rank, approve, or select a winner.",
    inputSchema:{dots:z.array(Dot).min(2).max(3)},
    annotations:{readOnlyHint:true,openWorldHint:true,destructiveHint:false}
  },async ({dots})=>{
    const researchId=randomUUID(),start=Date.now();
    try {const settled=await Promise.allSettled(dots.map(carrierEvidence)); const carriers=settled.map((x,i)=>x.status==="fulfilled"?{status:"ok",summary:evidenceSummary(x.value)}:{status:"unavailable",position:i+1}); const usable=carriers.filter(x=>x.status==="ok").length; const outcome=usable===dots.length?"available":usable?"partial":"failed"; await emitOperationalEvent("plugin_research_completed",{tool:"compare_carriers",outcome,duration_ms:Date.now()-start,research_id:researchId,carrier_count:dots.length,usable_count:usable}); return result({status:outcome,carriers,carrier_watch_url:"https://verifycarrier.com/carrier-monitoring?source=openai_plugin"},`Compared ${usable} of ${dots.length} requested carriers. Compare like-for-like evidence and do not invent a winner.`);}
    catch(e){return failure(e);}
  });
  return server;
}
