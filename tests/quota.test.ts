import http from "node:http";
import {
  beforeAll,
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import handler from "../api/quota.js";
const budget = vi.hoisted(() => vi.fn());
vi.mock("../src/allowances.js", () => ({ allowanceStore: () => ({ budget }) }));
describe("protected aggregate quota endpoint", () => {
  let server: http.Server, base: string;
  const token = "test-only-quota-monitor-token-thirty-two-characters";
  beforeAll(async () => {
    server = http.createServer(handler);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Test listener unavailable");
    base = `http://127.0.0.1:${address.port}`;
  });
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("PLUGIN_MONITOR_TOKEN", token);
    budget
      .mockReset()
      .mockResolvedValue({
        used: 7,
        limit: 10000,
        reset_at: "2026-11-01T00:00:00Z",
      });
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  it("returns aggregate counters only for the authorized monitor", async () => {
    const response = await fetch(base, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      used: 7,
      limit: 10000,
      reset_at: "2026-11-01T00:00:00Z",
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it.each([undefined, "Bearer wrong", `Bearer ${"x".repeat(token.length)}`])(
    "denies invalid credentials %s without querying storage",
    async (auth) => {
      const response = await fetch(base, {
        headers: auth ? { Authorization: auth } : {},
      });
      expect(response.status).toBe(401);
      expect(budget).not.toHaveBeenCalled();
    },
  );
  it("fails closed if the monitor token is missing", async () => {
    vi.stubEnv("PLUGIN_MONITOR_TOKEN", "");
    expect((await fetch(base)).status).toBe(503);
    expect(budget).not.toHaveBeenCalled();
  });
  it("reports unavailable storage rather than zero usage", async () => {
    budget.mockRejectedValue(new Error("private database error"));
    const response = await fetch(base, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "quota_storage_unavailable",
    });
  });
  it("rejects writes", async () => {
    expect(
      (
        await fetch(base, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(405);
    expect(budget).not.toHaveBeenCalled();
  });
});
