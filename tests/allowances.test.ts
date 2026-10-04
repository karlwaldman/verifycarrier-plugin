import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import pg from "pg";
import {
  beforeAll,
  beforeEach,
  afterAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PostgresAllowanceStore } from "../src/allowances.js";

const url = process.env.PLUGIN_TEST_DATABASE_URL;
const suite = describe.skipIf(!url);
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const subject = hash("test-user"),
  carrier = hash("198");
suite("PostgreSQL allowance enforcement", () => {
  let pool: pg.Pool, store: PostgresAllowanceStore;
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !["", "localhost", "127.0.0.1"].includes(parsed.hostname) ||
      !/^\/(plugin_test|verifycarrier_plugin_test_[a-z0-9_]+)$/.test(
        parsed.pathname,
      )
    )
      throw new Error("Tests require a disposable local test database");
    pool = new pg.Pool({
      connectionString: url,
      max: 20,
      options: "-c timezone=Pacific/Honolulu",
    });
    store = new PostgresAllowanceStore(pool);
    await pool.query(
      await readFile(
        new URL("../database/001_allowances.sql", import.meta.url),
        "utf8",
      ),
    );
  });
  beforeEach(async () => {
    await pool.query(
      "TRUNCATE verifycarrier_plugin.subjects,verifycarrier_plugin.monthly_budget",
    );
  });
  afterAll(async () => {
    await pool?.end();
  });

  async function reserve() {
    const result = await store.reserveResearch(subject, carrier);
    if (result.kind !== "reserved") throw new Error("Expected reservation");
    return result.id;
  }
  async function seedBudget(calls: number) {
    await pool.query(
      "INSERT INTO verifycarrier_plugin.monthly_budget(period,calls) VALUES (date_trunc('month',NOW() AT TIME ZONE 'UTC')::date,$1)",
      [calls],
    );
  }
  it("replays the saved result and shares allowance across all research tools", async () => {
    const id = await reserve();
    const result = {
      identity: { dot_number: "198" },
      research_id: "same-task",
      generated_at: "dated",
    };
    await store.complete(subject, id, result);
    expect(await store.reserveResearch(subject, carrier)).toEqual({
      kind: "replay",
      result,
    });
    await expect(
      store.reserveResearch(subject, hash("199")),
    ).rejects.toMatchObject({
      code: "weekly_allowance_used",
      retryAt: expect.any(String),
    });
    expect((await store.budget()).used).toBe(1);
  });
  it("allows a separate user independently", async () => {
    await store.complete(subject, await reserve(), { success: true });
    expect(
      await store.reserveResearch(hash("another-user"), carrier),
    ).toMatchObject({ kind: "reserved" });
  });
  it("reserves only once under concurrent requests", async () => {
    const outcomes = await Promise.allSettled(
      Array.from({ length: 12 }, () => store.reserveResearch(subject, carrier)),
    );
    expect(
      outcomes.filter((value) => value.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      outcomes
        .filter((value) => value.status === "rejected")
        .every(
          (value) =>
            value.status === "rejected" &&
            value.reason.code === "lookup_in_progress",
        ),
    ).toBe(true);
    expect((await store.budget()).used).toBe(1);
  });
  it("preserves the weekly allowance on failure but counts the upstream attempt", async () => {
    const id = await reserve();
    await store.release(subject, id);
    expect(await store.reserveResearch(subject, hash("199"))).toMatchObject({
      kind: "reserved",
    });
    expect((await store.budget()).used).toBe(2);
  });
  it("blocks just before seven days and allows after seven days", async () => {
    await store.complete(subject, await reserve(), { success: true });
    await pool.query(
      "UPDATE verifycarrier_plugin.subjects SET last_success_at=NOW()-INTERVAL '7 days'+INTERVAL '1 second' WHERE subject_hash=$1",
      [subject],
    );
    await expect(
      store.reserveResearch(subject, hash("199")),
    ).rejects.toMatchObject({ code: "weekly_allowance_used" });
    await pool.query(
      "UPDATE verifycarrier_plugin.subjects SET last_success_at=NOW()-INTERVAL '7 days'-INTERVAL '1 second' WHERE subject_hash=$1",
      [subject],
    );
    expect(await store.reserveResearch(subject, hash("199"))).toMatchObject({
      kind: "reserved",
    });
  });
  it("recovers an expired reservation and fences off late completion/release", async () => {
    const old = await reserve();
    await pool.query(
      "UPDATE verifycarrier_plugin.subjects SET reserved_at=NOW()-INTERVAL '91 seconds' WHERE subject_hash=$1",
      [subject],
    );
    const current = await reserve();
    await expect(
      store.complete(subject, old, { stale: true }),
    ).rejects.toMatchObject({ code: "lookup_expired" });
    await store.release(subject, old);
    await expect(store.reserveResearch(subject, carrier)).rejects.toMatchObject(
      { code: "lookup_in_progress" },
    );
    await store.complete(subject, current, { fresh: true });
    expect(await store.reserveResearch(subject, carrier)).toEqual({
      kind: "replay",
      result: { fresh: true },
    });
  });
  it("rejects expired completion even before another request arrives", async () => {
    const id = await reserve();
    await pool.query(
      "UPDATE verifycarrier_plugin.subjects SET reserved_at=NOW()-INTERVAL '91 seconds' WHERE subject_hash=$1",
      [subject],
    );
    await expect(
      store.complete(subject, id, { stale: true }),
    ).rejects.toMatchObject({ code: "lookup_expired" });
  });
  it("keeps search separate from weekly research and caps requests at ten/minute", async () => {
    for (let n = 0; n < 9; n++) await store.reserveSearch(subject);
    expect(await store.reserveResearch(subject, carrier)).toMatchObject({
      kind: "reserved",
    });
    await expect(store.reserveSearch(subject)).rejects.toMatchObject({
      code: "too_many_requests",
    });
    expect((await store.budget()).used).toBe(10);
    await pool.query(
      "UPDATE verifycarrier_plugin.subjects SET request_window=NOW()-INTERVAL '61 seconds' WHERE subject_hash=$1",
      [subject],
    );
    await store.reserveSearch(subject);
    expect((await store.budget()).used).toBe(11);
  });
  it("caps concurrent monthly attempts at exactly 10,000", async () => {
    await seedBudget(9999);
    const outcomes = await Promise.allSettled(
      Array.from({ length: 12 }, (_, n) =>
        store.reserveResearch(hash(String(n)), carrier),
      ),
    );
    expect(
      outcomes.filter((value) => value.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      outcomes
        .filter((value) => value.status === "rejected")
        .every(
          (value) =>
            value.status === "rejected" &&
            value.reason.code === "plugin_budget_exhausted",
        ),
    ).toBe(true);
    expect((await store.budget()).used).toBe(10000);
  });
  it("allows replay even when the global budget is exhausted", async () => {
    await store.complete(subject, await reserve(), { success: true });
    await pool.query(
      "UPDATE verifycarrier_plugin.monthly_budget SET calls=10000",
    );
    expect(await store.reserveResearch(subject, carrier)).toMatchObject({
      kind: "replay",
    });
  });
  it("starts a new UTC calendar month independently", async () => {
    await pool.query(
      "INSERT INTO verifycarrier_plugin.monthly_budget(period,calls) VALUES ((date_trunc('month',NOW() AT TIME ZONE 'UTC')-INTERVAL '1 month')::date,10000)",
    );
    expect((await store.budget()).used).toBe(0);
    await store.reserveSearch(subject);
    expect((await store.budget()).used).toBe(1);
  });
  it("caps global bursts and rolls back rejected counters", async () => {
    await seedBudget(0);
    await pool.query(
      "UPDATE verifycarrier_plugin.monthly_budget SET burst_window=NOW(),burst_calls=60",
    );
    await expect(store.reserveSearch(subject)).rejects.toMatchObject({
      code: "service_busy",
    });
    expect((await store.budget()).used).toBe(0);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM verifycarrier_plugin.subjects",
        )
      ).rows[0].count,
    ).toBe(0);
  });
  it.each([
    [4999, 50],
    [7999, 80],
    [9499, 95],
  ])(
    "emits threshold %i only once after a committed reservation",
    async (calls, threshold) => {
      const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        await seedBudget(calls);
        await store.reserveSearch(subject);
        await store.reserveSearch(subject);
        expect(log).toHaveBeenCalledTimes(1);
        expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
          event: "plugin_budget_threshold",
          threshold,
        });
        expect(log.mock.calls[0][0]).not.toContain(subject);
      } finally {
        log.mockRestore();
      }
    },
  );
  it("fails closed when the storage connection is unavailable", async () => {
    const broken = new pg.Pool({
      host: "127.0.0.1",
      port: 1,
      connectionTimeoutMillis: 200,
    });
    try {
      await expect(
        new PostgresAllowanceStore(broken).reserveSearch(subject),
      ).rejects.toThrow();
    } finally {
      await broken.end();
    }
  });
  it("caps all anonymous searches per UTC day and rolls back on the cap", async () => {
    vi.stubEnv("PLUGIN_ANON_SEARCH_DAILY", "3");
    try {
      const daily = hash("anon-daily"), a = hash("anon-a"), b = hash("anon-b");
      await store.reserveAnonymousSearch(a, daily, 10);
      await store.reserveAnonymousSearch(b, daily, 10);
      await store.reserveAnonymousSearch(a, daily, 10);
      const error = await store.reserveAnonymousSearch(hash("anon-c"), daily, 10).catch((e) => e);
      expect(error).toMatchObject({ code: "anonymous_search_limit" });
      const reset = new Date(error.retryAt);
      expect(reset.getUTCHours()).toBe(0);
      expect(reset.getTime()).toBeGreaterThan(Date.now());
      const rows = await pool.query("SELECT requests FROM verifycarrier_plugin.subjects WHERE subject_hash=$1", [daily]);
      expect(rows.rows[0].requests).toBe(3);
      expect((await store.budget()).used).toBe(3);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("applies the bucket burst and does not count a rejected anonymous search", async () => {
    const daily = hash("anon-daily-2"), shared = hash("anon-anthropic");
    await store.reserveAnonymousSearch(shared, daily, 2);
    await store.reserveAnonymousSearch(shared, daily, 2);
    await expect(store.reserveAnonymousSearch(shared, daily, 2)).rejects.toMatchObject({ code: "too_many_requests" });
    const rows = await pool.query("SELECT requests FROM verifycarrier_plugin.subjects WHERE subject_hash=$1", [daily]);
    expect(rows.rows[0].requests).toBe(2);
    expect((await store.budget()).used).toBe(2);
  });
  it("serializes concurrent anonymous searches against the daily cap", async () => {
    vi.stubEnv("PLUGIN_ANON_SEARCH_DAILY", "5");
    try {
      const daily = hash("anon-daily-3");
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) => store.reserveAnonymousSearch(hash(`anon-ip-${i}`), daily, 10)),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
