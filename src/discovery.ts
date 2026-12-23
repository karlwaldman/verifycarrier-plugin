import { config } from "./config.js";
import {
  canonicalResource,
  issuer,
  OAUTH_SCOPE,
  resourceMetadataUrl,
} from "./oauth.js";

const CANONICAL_ENDPOINT = "https://mcp.verifycarrier.com/mcp";

export const MCP_ALLOW_HEADER = "GET, HEAD, POST, OPTIONS";

export const MCP_DISCOVERY_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "Cache-Control": "public, max-age=300",
  Allow: MCP_ALLOW_HEADER,
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": MCP_ALLOW_HEADER,
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
};

export const MCP_OPTIONS_HEADERS: Record<string, string> = {
  Allow: MCP_ALLOW_HEADER,
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": MCP_ALLOW_HEADER,
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
};

export const MCP_READ_ONLY_TOOLS = [
  "search_carriers",
  "get_carrier_snapshot",
  "get_carrier_evidence",
] as const;

export function discoveryEndpoint(): string {
  const configured = process.env.MCP_RESOURCE_URL?.trim();
  return (configured && canonicalResource(configured)) || CANONICAL_ENDPOINT;
}

export function mcpDiscoveryMetadata() {
  const endpoint = discoveryEndpoint();
  const baseIssuer = issuer();
  return {
    $schema:
      "https://static.modelcontextprotocol.io/schemas/2025-07-09/server.schema.json",
    name: "verifycarrier-carrier-research",
    title: "VerifyCarrier Carrier Research",
    version: config.pluginVersion,
    description:
      "Research US motor carriers by company name or USDOT number using source-attributed public FMCSA evidence. Read-only: it finds carriers and returns dated public evidence, and never makes an onboarding, booking, or safety decision.",
    transport: "streamable-http",
    endpoint,
    method: "POST",
    websiteUrl: `${baseIssuer}/plugin`,
    docs: `${baseIssuer}/plugin`,
    agent_card: `${baseIssuer}/.well-known/agent.json`,
    remotes: [
      {
        type: "streamable-http",
        url: endpoint,
      },
    ],
    tools: [...MCP_READ_ONLY_TOOLS],
    authentication: {
      type: "oauth2",
      required: "per_tool",
      authorizationServer: baseIssuer,
      authorizationServerMetadata: `${baseIssuer}/.well-known/oauth-authorization-server`,
      protectedResourceMetadata: resourceMetadataUrl(endpoint),
      scopes: [OAUTH_SCOPE],
    },
  };
}
