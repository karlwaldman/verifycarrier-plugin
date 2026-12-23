import { timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { config } from "./config.js";
import { createServer } from "./server.js";
import { gate, protectedResourceMetadata } from "./oauth.js";
import { createRequestAllowanceStore } from "./allowances.js";
import {
  MCP_ALLOW_HEADER,
  MCP_DISCOVERY_HEADERS,
  MCP_OPTIONS_HEADERS,
  mcpDiscoveryMetadata,
} from "./discovery.js";

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export default {
  async fetch(
    request: Request,
    env?: { HYPERDRIVE?: { connectionString?: string } },
  ): Promise<Response> {
    if (
      env?.HYPERDRIVE &&
      typeof env.HYPERDRIVE.connectionString === "string" &&
      env.HYPERDRIVE.connectionString.length > 0
    ) {
      (
        globalThis as { __VC_PLUGIN_HYPERDRIVE_URL__?: string }
      ).__VC_PLUGIN_HYPERDRIVE_URL__ = env.HYPERDRIVE.connectionString;
    }
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/health" || path === "/api/health") {
      return Response.json(
        { ok: true, version: config.pluginVersion },
        { status: 200 },
      );
    }

    if (path.startsWith("/.well-known/oauth-protected-resource")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return Response.json(
          { error: "method_not_allowed" },
          { status: 405, headers: { Allow: "GET, HEAD" } },
        );
      }
      const host = request.headers.get("host") ?? url.host;
      return Response.json(protectedResourceMetadata(host), {
        status: 200,
        headers: {
          "Cache-Control": "public, max-age=300",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (path === "/api/quota") {
      const baseHeaders = { "Cache-Control": "private, no-store" };
      if (request.method !== "GET") {
        return Response.json(
          { error: "method_not_allowed" },
          { status: 405, headers: { ...baseHeaders, Allow: "GET" } },
        );
      }
      const secret = process.env.PLUGIN_MONITOR_TOKEN;
      if (!secret || secret.length < 32) {
        return Response.json(
          { error: "monitor_not_configured" },
          { status: 503, headers: baseHeaders },
        );
      }
      const auth = request.headers.get("authorization") ?? "";
      const expected = Buffer.from(`Bearer ${secret}`);
      const actual = Buffer.from(auth);
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      ) {
        return Response.json(
          { error: "unauthorized" },
          { status: 401, headers: baseHeaders },
        );
      }
      let closer: (() => Promise<void>) | undefined;
      try {
        const reqStore = createRequestAllowanceStore();
        closer = reqStore.close;
        return Response.json(await reqStore.store.budget(), {
          status: 200,
          headers: baseHeaders,
        });
      } catch {
        return Response.json(
          { error: "quota_storage_unavailable" },
          { status: 503, headers: baseHeaders },
        );
      } finally {
        await closer?.();
      }
    }

    if (path === "/mcp" || path === "/api/mcp") {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: MCP_OPTIONS_HEADERS });
      }
      if (request.method === "GET") {
        return Response.json(mcpDiscoveryMetadata(), {
          status: 200,
          headers: MCP_DISCOVERY_HEADERS,
        });
      }
      if (request.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: MCP_DISCOVERY_HEADERS,
        });
      }
      if (request.method !== "POST") {
        return Response.json(
          { error: "method_not_allowed" },
          { status: 405, headers: { Allow: MCP_ALLOW_HEADER } },
        );
      }
      let body: unknown;
      try {
        const text = await request.text();
        if (text.length > 65536) {
          return Response.json({ error: "request_too_large" }, { status: 413 });
        }
        body = JSON.parse(text || "{}");
      } catch {
        return Response.json({ error: "invalid_json" }, { status: 400 });
      }

      const reqLike = {
        headers: headersToRecord(request.headers),
        socket: { remoteAddress: request.headers.get("cf-connecting-ip") ?? undefined },
      };

      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      let reqStore: ReturnType<typeof createRequestAllowanceStore> | undefined;
      const lazyStore = new Proxy({} as ReturnType<typeof createRequestAllowanceStore>["store"], {
        get(_target, prop) {
          reqStore ??= createRequestAllowanceStore();
          const val = (reqStore.store as unknown as Record<PropertyKey, unknown>)[prop];
          return typeof val === "function" ? val.bind(reqStore.store) : val;
        },
      });
      try {
        const decision = await gate(reqLike, body);
        if (decision.kind === "reject") {
          return Response.json(decision.body, {
            status: decision.status,
            headers: decision.headers,
          });
        }
        await createServer({
          ...decision.context,
          store: lazyStore,
        }).connect(transport);
        return await transport.handleRequest(request, { parsedBody: body });
      } catch (err) {
        console.error("MCP worker error:", err);
        return Response.json(
          { error: "mcp_service_unavailable" },
          { status: 503 },
        );
      } finally {
        await transport.close().catch(() => undefined);
        await reqStore?.close();
      }
    }

    return new Response("not found", { status: 404 });
  },
};
