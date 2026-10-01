import { describe, it, expect, vi } from "vitest";
import { monitorBudget } from "../scripts/monitor-budget.mjs";
const env = {
  PLUGIN_MONITOR_TOKEN: "test-only-monitor-token-thirty-two-characters",
  GITHUB_TOKEN: "test-only-github-token",
  GITHUB_REPOSITORY: "example/plugin",
};
const budget = { used: 9500, limit: 10000, reset_at: "2026-11-01T00:00:00Z" };
describe("budget notifications", () => {
  function mockRequest(value = budget, existing = [], ok = true) {
    return vi.fn(async (url, init) => {
      if (url.includes("/api/quota")) return { ok, json: async () => value };
      if (url.includes("/search/issues"))
        return {
          ok: true,
          json: async () => ({ items: existing, incomplete_results: false }),
        };
      return { ok: true, json: async () => ({ id: 1 }) };
    });
  }
  it("notifies all crossed thresholds without transmitting user/carrier identity", async () => {
    const request = mockRequest();
    await monitorBudget(env, request);
    const posts = request.mock.calls.filter(
      ([, init]) => init.method === "POST",
    );
    expect(posts).toHaveLength(3);
    expect(posts.map(([, init]) => JSON.parse(init.body).title)).toEqual([
      "Plugin API budget 50%: 2026-10",
      "Plugin API budget 80%: 2026-10",
      "Plugin API budget 95%: 2026-10",
    ]);
    expect(
      posts.every(([, init]) => !init.body.includes(env.PLUGIN_MONITOR_TOKEN)),
    ).toBe(true);
  });
  it("does not duplicate alerts, including closed alerts", async () => {
    const request = mockRequest(
      budget,
      [50, 80, 95].map((n) => ({ title: `Plugin API budget ${n}%: 2026-10` })),
    );
    await monitorBudget(env, request);
    expect(
      request.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(0);
  });
  it.each([
    null,
    { used: "9500", limit: 10000 },
    { used: 5, limit: 10000, reset_at: "bad-date" },
  ])("alerts and fails on malformed quota evidence %s", async (value) => {
    const request = mockRequest(value);
    await expect(monitorBudget(env, request)).rejects.toThrow(
      "Quota monitor failed",
    );
    expect(
      request.mock.calls.some(([, init]) =>
        init.body?.includes("monitor unavailable"),
      ),
    ).toBe(true);
  });
  it("alerts and fails when the quota endpoint is unavailable", async () => {
    const request = mockRequest(budget, [], false);
    await expect(monitorBudget(env, request)).rejects.toThrow(
      "Quota monitor failed",
    );
  });
  it("fails on missing configuration before sending a request", async () => {
    const request = mockRequest();
    await expect(monitorBudget({}, request)).rejects.toThrow(
      "configuration unavailable",
    );
    expect(request).not.toHaveBeenCalled();
  });
  it("fails when GitHub cannot deliver an alert", async () => {
    const request = vi.fn(async (url) =>
      url.includes("/api/quota")
        ? { ok: true, json: async () => budget }
        : { ok: false },
    );
    await expect(monitorBudget(env, request)).rejects.toThrow(
      "GitHub alert delivery unavailable",
    );
  });
});
