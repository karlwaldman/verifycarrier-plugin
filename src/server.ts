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

const Dot = z
  .string()
  .regex(
    /^[1-9]\d{0,7}$/,
    "USDOT must be 1–8 digits and cannot start with zero.",
  );
function result(structuredContent: Record<string, unknown>, text: string) {
  return { structuredContent, content: [{ type: "text" as const, text }] };
}
function failure(error: unknown) {
  if (error instanceof AllowanceError)
    return {
      isError: true,
      structuredContent: {
        error: error.code,
        ...(error.retryAt ? { retry_at: error.retryAt } : {}),
        carrier_watch_url:
          "https://verifycarrier.com/carrier-monitoring?source=openai_plugin",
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
  context: { trustedClient?: boolean; store?: AllowanceStore } = {},
) {
  const server = new McpServer(
    { name: "verifycarrier-carrier-research", version: config.pluginVersion },
    {
      instructions:
        "Resolve carrier identity before interpreting evidence. One successful carrier lookup is free every rolling seven days. Snapshot and evidence share this allowance; retries for the same carrier return the saved, dated result. Distinguish unavailable/partial sources from negative findings. Never make the broker's approval decision or call a carrier safe/unsafe.",
    },
  );
  const getStore = () => context.store ?? allowanceStore();
  server.registerTool(
    "search_carriers",
    {
      title: "Search US motor carriers",
      description:
        "Find carriers by legal or DBA name before using your weekly lookup. Searching does not consume the weekly allowance and is limited to ten requests per minute.",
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
        const subject = subjectHash(
          extra._meta,
          context.trustedClient === true,
        );
        await getStore().reserveSearch(subject);
        const data = await searchCarriers(query, limit);
        await emitOperationalEvent("plugin_tool_completed", {
          tool: "search_carriers",
          outcome: "available",
          duration_ms: Date.now() - start,
          result_count: data?.count ?? 0,
          task_id: task,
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
        });
        return failure(error);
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
          "Use your one free carrier lookup every rolling seven days to retrieve a factual public summary. Snapshot and evidence share one allowance. A repeat for the same carrier replays the saved result without a new lookup; detailed records and continuous monitoring remain in VerifyCarrier.",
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
          subject = subjectHash(extra._meta, context.trustedClient === true);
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
            carrier_watch_url:
              "https://verifycarrier.com/carrier-monitoring?source=openai_plugin",
          };
          await store.complete(subject, reservationId, exposed);
          reservationId = undefined;
          await emitOperationalEvent("plugin_research_completed", {
            tool,
            outcome: evidence.status === "available" ? "available" : "partial",
            duration_ms: Date.now() - start,
            research_id: researchId,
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
          return failure(error);
        }
      },
    );
  }
  return server;
}
