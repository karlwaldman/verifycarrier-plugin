import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  carrierEvidence,
  searchCarriers,
  VerifyCarrierError,
} from "./verifycarrier.js";
import { publicEvidence } from "./present.js";
import { emitOperationalEvent } from "./telemetry.js";
import {
  AllowanceError,
  allowanceStore,
  type AllowanceStore,
} from "./allowances.js";
import { opaqueHash, subjectHash } from "./identity.js";
import { config } from "./config.js";
import { anonymousBucket, type CallerContext } from "./oauth.js";
import { ANTHROPIC_SEARCH_BURST } from "./allowances.js";

const Dot = z
  .string()
  .regex(
    /^[1-9]\d{0,7}$/,
    "USDOT must be 1–8 digits and cannot start with zero.",
  );
function result(structuredContent: Record<string, unknown>, text: string) {
  return { structuredContent, content: [{ type: "text" as const, text }] };
}
const watchUrl = (source: string) =>
  `https://verifycarrier.com/carrier-monitoring?source=${source}`;
function failure(error: unknown, source = "openai_plugin") {
  if (error instanceof AllowanceError)
    return {
      isError: true,
      structuredContent: {
        error: error.code,
        ...(error.retryAt ? { retry_at: error.retryAt } : {}),
        carrier_watch_url: watchUrl(source),
      },
      content: [{ type: "text" as const, text: error.message }],
    };
  if (error instanceof VerifyCarrierError)
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: `${error.code}: Carrier evidence is unavailable. Please try again later; your weekly allowance has not been used.`,
        },
      ],
    };
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: "Carrier research is temporarily unavailable. Retry the same carrier: completed lookups return the saved result, and unsuccessful lookups preserve your weekly allowance.",
      },
    ],
  };
}
export function createServer(
  context: Partial<CallerContext> & { store?: AllowanceStore } = {},
) {
  const server = new McpServer(
    { name: "verifycarrier-carrier-research", version: config.pluginVersion },
    {
      instructions:
        "Resolve carrier identity before interpreting evidence. Each user has one successful carrier lookup every rolling seven days. Snapshot and evidence share this allowance; retries for the same carrier return the saved, dated result. Distinguish unavailable/partial sources from negative findings. Never make the broker's approval decision or call a carrier safe/unsafe.",
    },
  );
  const getStore = () => context.store ?? allowanceStore();
  // ChatGPT callers keep their original identity, links and telemetry. Other
  // callers are a signed-in VerifyCarrier account (OAuth) or anonymous search.
  const chatgpt = context.trustedClient === true && !context.oauthUser;
  const source = chatgpt ? "openai_plugin" : "claude_connector";
  const surface = chatgpt
    ? {}
    : { client_surface: context.oauthUser ? "oauth" : "anonymous" };
  /** Subject for lookups: the token's account, else the (unchanged) ChatGPT subject check. */
  const lookupSubject = (meta: Record<string, unknown> | undefined) =>
    context.oauthUser
      ? opaqueHash("vc_user", context.oauthUser)
      : subjectHash(meta, context.trustedClient === true);
  /** Search: account or ChatGPT subject when present, else an anonymous bucket keyed on the network address. */
  async function reserveSearch(meta: Record<string, unknown> | undefined) {
    if (context.oauthUser || context.trustedClient === true)
      return getStore().reserveSearch(lookupSubject(meta));
    if (!context.clientAddress)
      throw new AllowanceError(
        "client_address_unavailable",
        "Carrier search is temporarily unavailable. Please try again later.",
      );
    const bucket = anonymousBucket(context.clientAddress);
    await getStore().reserveAnonymousSearch(
      opaqueHash("anon", bucket),
      opaqueHash("anon", "daily"),
      bucket === "anthropic" ? ANTHROPIC_SEARCH_BURST : 10,
    );
  }
  server.registerTool(
    "search_carriers",
    {
      title: "Search US motor carriers",
      description:
        "Find US motor carriers by legal or DBA name and return candidate identities (name, USDOT, location). Send the company name alone as query; if the user gives a city or state, compare it with returned locations instead of appending it to the name. If the requested location is absent from a truncated list, retry with limit 10 and leave identity unresolved if still absent. Use this before a snapshot or evidence lookup. Does not count against the weekly lookup allowance; rate limited.",
      inputSchema: {
        query: z.string().min(3).max(120),
        limit: z.number().int().min(1).max(10).default(5),
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        destructiveHint: false,
      },
    },
    async ({ query, limit }, extra) => {
      const task = randomUUID(),
        start = Date.now();
      try {
        await reserveSearch(extra._meta);
        const data = await searchCarriers(query, limit);
        await emitOperationalEvent("plugin_tool_completed", {
          tool: "search_carriers",
          outcome: "available",
          duration_ms: Date.now() - start,
          result_count: data?.count ?? 0,
          task_id: task,
          ...surface,
        });
        return result(
          data,
          `Found ${data?.count ?? 0} carrier candidate(s). Resolve the intended identity before using your weekly lookup.`,
        );
      } catch (error) {
        await emitOperationalEvent("plugin_tool_completed", {
          tool: "search_carriers",
          outcome: "failed",
          duration_ms: Date.now() - start,
          task_id: task,
          ...surface,
        });
        return failure(error, source);
      }
    },
  );
  for (const tool of [
    "get_carrier_snapshot",
    "get_carrier_evidence",
  ] as const) {
    server.registerTool(
      tool,
      {
        title:
          tool === "get_carrier_snapshot"
            ? "Get carrier snapshot"
            : "Research carrier evidence",
        description:
          tool === "get_carrier_snapshot"
            ? "Retrieve a concise, source-attributed public summary of one US motor carrier by USDOT number: identity, authority, safety, insurance availability, UCC history counts and source availability. Uses the user's weekly lookup (one carrier per rolling seven days, shared with get_carrier_evidence); repeating the same carrier returns the saved, dated result."
            : "Retrieve curated, source-attributed public evidence for one US motor carrier by USDOT number, including which sources were unavailable. Uses the user's weekly lookup (one carrier per rolling seven days, shared with get_carrier_snapshot); repeating the same carrier returns the saved, dated result.",
        inputSchema: { dot: Dot },
        annotations: {
          readOnlyHint: true,
          openWorldHint: true,
          destructiveHint: false,
        },
      },
      async ({ dot }, extra) => {
        const start = Date.now();
        let subject: string | undefined, reservationId: string | undefined;
        try {
          subject = lookupSubject(extra._meta);
          const store = getStore();
          const reservation = await store.reserveResearch(
            subject,
            opaqueHash("carrier", dot),
          );
          if (reservation.kind === "replay")
            return result(
              reservation.result,
              "Saved carrier research returned. This is the previously retrieved result, not a fresh source check. Its generated_at timestamp shows when the evidence was retrieved.",
            );
          reservationId = reservation.id;
          const evidence = await carrierEvidence(dot);
          if (
            String(evidence?.dot_number) !== dot ||
            !["available", "partial"].includes(evidence?.status) ||
            typeof evidence?.response_generated_at !== "string" ||
            !Number.isFinite(Date.parse(evidence.response_generated_at)) ||
            evidence?.carrier?.status !== "available" ||
            String(evidence?.carrier?.data?.dot_number) !== dot ||
            typeof evidence?.carrier?.data?.legal_name !== "string" ||
            !evidence.carrier.data.legal_name.trim()
          ) {
            throw new VerifyCarrierError(
              evidence?.carrier?.status === "not_found" ? 404 : 503,
              evidence?.carrier?.status === "not_found"
                ? "carrier_not_found"
                : "carrier_source_unavailable",
              "Carrier identity unavailable",
            );
          }
          const researchId = randomUUID();
          const exposed = {
            ...publicEvidence(evidence),
            carrier_watch_url: watchUrl(source),
          };
          await store.complete(subject, reservationId, exposed);
          reservationId = undefined;
          await emitOperationalEvent("plugin_research_completed", {
            tool,
            outcome: evidence.status === "available" ? "available" : "partial",
            duration_ms: Date.now() - start,
            research_id: researchId,
            ...surface,
          });
          return result(
            exposed,
            `Carrier research retrieved with evidence status ${evidence.status ?? "partial"}. Your next free lookup is available in seven days. Treat unavailable sources as unknown; do not declare the carrier safe, approved, fraudulent, or unsafe.`,
          );
        } catch (error) {
          if (subject && reservationId)
            await getStore()
              .release(subject, reservationId)
              .catch(() => undefined);
          return failure(error, source);
        }
      },
    );
  }
  return server;
}
