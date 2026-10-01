import http from "node:http";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { config } from "./config.js";
import { createServer } from "./server.js";

const sessions = new Map<string, StreamableHTTPServerTransport>();
const server = http.createServer(async (req,res)=>{
  if (req.url==="/health") {res.writeHead(200,{"content-type":"application/json"}); return res.end(JSON.stringify({ok:true,version:config.pluginVersion}));}
  if (req.url!=="/mcp") {res.writeHead(404); return res.end("not found");}
  try {
    if (req.method==="POST") {
      const chunks:Buffer[]=[]; for await (const c of req) chunks.push(Buffer.from(c));
      const body=JSON.parse(Buffer.concat(chunks).toString("utf8")||"{}");
      const sid=req.headers["mcp-session-id"] as string|undefined;
      let transport=sid?sessions.get(sid):undefined;
      if (!transport && isInitializeRequest(body)) {
        transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>randomUUID(),onsessioninitialized:id=>{sessions.set(id,transport!);}});
        transport.onclose=()=>{if(transport?.sessionId)sessions.delete(transport.sessionId);};
        await createServer().connect(transport);
      }
      if (!transport) {res.writeHead(400,{"content-type":"application/json"}); return res.end(JSON.stringify({error:"invalid_or_missing_session"}));}
      return transport.handleRequest(req,res,body);
    }
    const sid=req.headers["mcp-session-id"] as string|undefined; const transport=sid?sessions.get(sid):undefined;
    if (!transport) {res.writeHead(400); return res.end("invalid or missing session");}
    return transport.handleRequest(req,res);
  } catch { if(!res.headersSent)res.writeHead(500,{"content-type":"application/json"}); res.end(JSON.stringify({error:"server_error"})); }
});
server.listen(config.port,()=>console.log(`VerifyCarrier MCP listening on :${config.port}/mcp`));
