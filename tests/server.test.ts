import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import { AllowanceError, type AllowanceStore } from "../src/allowances.js";
import { VerifyCarrierError } from "../src/verifycarrier.js";
const upstream = vi.hoisted(() => ({
  evidence: vi.fn(),
  search: vi.fn(),
  telemetry: vi.fn(),
}));
vi.mock("../src/verifycarrier.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  carrierEvidence: upstream.evidence,
  searchCarriers: upstream.search,
}));
vi.mock("../src/telemetry.js", () => ({
  emitOperationalEvent: upstream.telemetry,
}));

describe("MCP weekly research flow", () => {
  let client: Client;
  let store: AllowanceStore & {
    reserveResearch: ReturnType<typeof vi.fn>;
    complete: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
    reserveSearch: ReturnType<typeof vi.fn>;
    reserveAnonymousSearch: ReturnType<typeof vi.fn>;
  };
  const meta = { "openai/subject": "host-user", "openai/session": "chat-one" };
  const evidence = {
    dot_number: "198",
    status: "partial",
    response_generated_at: "2026-10-01T00:00:00Z",
    carrier: {
      status: "available",
      data: {
        dot_number: "198",
        legal_name: "PUBLIC CARRIER",
        hidden: "PRIVATE_RECORD",
      },
    },
    insurance: { status: "ok", policies: [{ secret: "PRIVATE_RECORD" }] },
    ucc: {
      status: "available",
      total: 1,
      filings: [{ secret: "PRIVATE_RECORD" }],
    },
  };
  async function connect(trustedClient = true) {
    const [serverTransport, clientTransport] =
      InMemoryTransport.createLinkedPair();
    await createServer({ store, trustedClient }).connect(serverTransport);
    client = new Client({ name: "test", version: "1" });
    await client.connect(clientTransport);
  }
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv(
      "PLUGIN_IDENTITY_HASH_SECRET",
      "test-only-hash-secret-at-least-thirty-two-characters",
    );
    store = {
      reserveResearch: vi
        .fn()
        .mockResolvedValue({ kind: "reserved", id: "reservation" }),
      complete: vi.fn().mockResolvedValue(undefined),
      release: vi.fn().mockResolvedValue(undefined),
      reserveSearch: vi.fn().mockResolvedValue(undefined),
      reserveAnonymousSearch: vi.fn().mockResolvedValue(undefined),
      budget: vi.fn(),
    };
    upstream.evidence.mockResolvedValue(evidence);
    upstream.search.mockResolvedValue({ count: 1, results: [] });
    await connect();
  });
  afterEach(async () => {
    await client.close();
  });
  it("returns filtered real-shaped evidence and saves only the public result", async () => {
    const response = await client.callTool({
      name: "get_carrier_evidence",
      arguments: { dot: "198" },
      _meta: meta,
    });
    expect(response.isError).not.toBe(true);
    expect(response.structuredContent).toMatchObject({
      evidence_status: "partial",
      identity: { dot_number: "198" },
      insurance: { active_policy_count: 1 },
      ucc: { matched_history_count: 1 },
    });
    expect(JSON.stringify(response)).not.toContain("PRIVATE_RECORD");
    expect(JSON.stringify(response)).not.toContain("research_id");
    expect(JSON.stringify(response)).not.toContain("research_task_id");
    expect(store.complete.mock.calls[0][2]).toEqual(response.structuredContent);
    expect(store.reserveResearch.mock.calls[0][0]).not.toContain("host-user");
  });
  it("replays an existing result across snapshot/evidence without upstream or duplicate telemetry", async () => {
    store.reserveResearch.mockResolvedValue({
      kind: "replay",
      result: { generated_at: "old-date", carrier: { dot_number: 198 } },
    });
    const response = await client.callTool({
      name: "get_carrier_snapshot",
      arguments: { dot: "198" },
      _meta: meta,
    });
    expect(response.structuredContent).toEqual({
      generated_at: "old-date",
      carrier: { dot_number: 198 },
    });
    expect(upstream.evidence).not.toHaveBeenCalled();
    expect(upstream.telemetry).not.toHaveBeenCalled();
    expect(store.complete).not.toHaveBeenCalled();
    expect(JSON.stringify(response.content)).toContain(
      "not a fresh source check",
    );
  });
  it("returns weekly recovery information without fetching another carrier", async () => {
    store.reserveResearch.mockRejectedValue(
      new AllowanceError(
        "weekly_allowance_used",
        "Allowance used",
        "2026-10-08T00:00:00Z",
      ),
    );
    const response = await client.callTool({
      name: "get_carrier_evidence",
      arguments: { dot: "199" },
      _meta: meta,
    });
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({
      error: "weekly_allowance_used",
      retry_at: "2026-10-08T00:00:00Z",
      carrier_watch_url: expect.stringContaining("verifycarrier.com"),
    });
    expect(upstream.evidence).not.toHaveBeenCalled();
  });
  it("rejects missing identity without touching storage or the upstream", async () => {
    const response = await client.callTool({
      name: "get_carrier_evidence",
      arguments: { dot: "198" },
    });
    expect(response.structuredContent).toMatchObject({
      error: "user_identity_unavailable",
    });
    expect(store.reserveResearch).not.toHaveBeenCalled();
    expect(upstream.evidence).not.toHaveBeenCalled();
  });
  it("rejects a forged subject from an untrusted client", async () => {
    await client.close();
    await connect(false);
    expect(
      (
        await client.callTool({
          name: "get_carrier_evidence",
          arguments: { dot: "198" },
          _meta: meta,
        })
      ).isError,
    ).toBe(true);
    expect(store.reserveResearch).not.toHaveBeenCalled();
  });
  it("rejects malformed DOTs before reservation", async () => {
    expect(
      (
        await client.callTool({
          name: "get_carrier_evidence",
          arguments: { dot: "000198" },
          _meta: meta,
        })
      ).isError,
    ).toBe(true);
    expect(store.reserveResearch).not.toHaveBeenCalled();
  });
  it.each([
    null,
    { carrier: { status: "not_found" } },
    { carrier: { status: "unavailable" } },
    {
      carrier: {
        status: "available",
        data: { dot_number: "199", legal_name: "WRONG CARRIER" },
      },
    },
    {
      carrier: {
        status: "available",
        data: { dot_number: "198", legal_name: "" },
      },
    },
    { ...evidence, dot_number: "199" },
    { ...evidence, response_generated_at: "invalid-date" },
  ])(
    "preserves weekly credit for unusable HTTP-200 evidence %s",
    async (body) => {
      upstream.evidence.mockResolvedValue(body);
      const response = await client.callTool({
        name: "get_carrier_evidence",
        arguments: { dot: "198" },
        _meta: meta,
      });
      expect(response.isError).toBe(true);
      expect(store.complete).not.toHaveBeenCalled();
      expect(store.release).toHaveBeenCalled();
    },
  );
  it("releases failed requests and never forwards raw upstream errors", async () => {
    upstream.evidence.mockRejectedValue(
      new VerifyCarrierError(
        503,
        "upstream_error",
        "SECRET_TOKEN PRIVATE_RECORD",
      ),
    );
    const response = await client.callTool({
      name: "get_carrier_evidence",
      arguments: { dot: "198" },
      _meta: meta,
    });
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain("SECRET_TOKEN");
    expect(store.release).toHaveBeenCalled();
  });
  it("fails closed when allowance storage fails", async () => {
    store.reserveResearch.mockRejectedValue(new Error("database unavailable"));
    expect(
      (
        await client.callTool({
          name: "get_carrier_evidence",
          arguments: { dot: "198" },
          _meta: meta,
        })
      ).isError,
    ).toBe(true);
    expect(upstream.evidence).not.toHaveBeenCalled();
  });
  it("does not report success when persistence fails", async () => {
    store.complete.mockRejectedValue(new Error("database unavailable"));
    expect(
      (
        await client.callTool({
          name: "get_carrier_evidence",
          arguments: { dot: "198" },
          _meta: meta,
        })
      ).isError,
    ).toBe(true);
    expect(store.release).toHaveBeenCalled();
    expect(upstream.telemetry).not.toHaveBeenCalled();
  });
  it("reserves searches separately and never spends weekly research credit", async () => {
    const response = await client.callTool({
      name: "search_carriers",
      arguments: { query: "Carrier" },
      _meta: meta,
    });
    expect(response.isError).not.toBe(true);
    expect(store.reserveSearch).toHaveBeenCalled();
    expect(store.reserveResearch).not.toHaveBeenCalled();
  });
  it("blocks rate-limited searches before the upstream", async () => {
    store.reserveSearch.mockRejectedValue(
      new AllowanceError("too_many_requests", "Please wait"),
    );
    expect(
      (
        await client.callTool({
          name: "search_carriers",
          arguments: { query: "Carrier" },
          _meta: meta,
        })
      ).isError,
    ).toBe(true);
    expect(upstream.search).not.toHaveBeenCalled();
  });
  it("offers only single-carrier tools in the free plugin", async () => {
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
      "search_carriers",
      "get_carrier_snapshot",
      "get_carrier_evidence",
    ]);
  });
});
