import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  matchesCidr,
  subjectHash,
  opaqueHash,
  trustedChatGPT,
} from "../src/identity.js";
describe("request identity", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv(
      "PLUGIN_IDENTITY_HASH_SECRET",
      "test-only-secret-at-least-thirty-two-characters",
    );
  });
  it("hashes a host-provided subject consistently without retaining the raw ID", () => {
    const value = subjectHash({ "openai/subject": "host-user" }, true);
    expect(value).toMatch(/^[a-f0-9]{64}$/);
    expect(
      subjectHash(
        { "openai/subject": "host-user", "openai/session": "new-chat" },
        true,
      ),
    ).toBe(value);
    expect(opaqueHash("carrier", "host-user")).not.toBe(value);
  });
  it.each([
    undefined,
    {},
    { "openai/subject": "" },
    { "openai/subject": " " },
    { "openai/subject": 3 },
    { "openai/subject": "x".repeat(513) },
  ])("rejects unavailable/invalid subject %s", (meta) => {
    expect(() => subjectHash(meta, true)).toThrow(/weekly free allowance/);
  });
  it("rejects a forged identity from an untrusted client", () => {
    expect(() => subjectHash({ "openai/subject": "forged" }, false)).toThrow();
  });
  it("fails closed on missing hash secret", () => {
    vi.stubEnv("PLUGIN_IDENTITY_HASH_SECRET", "");
    expect(() => subjectHash({ "openai/subject": "host-user" }, true)).toThrow(
      /temporarily unavailable/,
    );
  });
  it("validates IPv4, IPv6 and mapped addresses against network ranges", () => {
    expect(matchesCidr("192.0.2.7", ["192.0.2.0/24"])).toBe(true);
    expect(matchesCidr("::ffff:192.0.2.7", ["192.0.2.0/24"])).toBe(true);
    expect(matchesCidr("2001:db8::7", ["2001:db8::/32"])).toBe(true);
    expect(matchesCidr("192.0.3.7", ["192.0.2.0/24"])).toBe(false);
    expect(matchesCidr("invalid", ["192.0.2.0/24"])).toBe(false);
  });
  it("never trusts a forwarded header on a production host outside Vercel", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "");
    expect(
      await trustedChatGPT({
        headers: { "x-vercel-forwarded-for": "192.0.2.7" },
        socket: { remoteAddress: "127.0.0.1" },
      }),
    ).toBe(false);
  });
  it("rejects malformed Vercel edge IP metadata", async () => {
    vi.stubEnv("VERCEL", "1");
    expect(
      await trustedChatGPT({
        headers: { "x-vercel-forwarded-for": "192.0.2.7, 127.0.0.1" },
        socket: { remoteAddress: undefined },
      }),
    ).toBe(false);
  });
  it("refreshes published ranges and denies callers outside them", async () => {
    vi.stubEnv("VERCEL", "1");
    const request = vi
      .fn()
      .mockResolvedValue({
        ok: true,
        json: async () => ({ prefixes: [{ ipv4Prefix: "192.0.2.0/24" }] }),
      });
    vi.stubGlobal("fetch", request);
    try {
      const fresh = await import("../src/identity.js");
      expect(
        await fresh.trustedChatGPT({
          headers: { "x-vercel-forwarded-for": "192.0.2.7" },
          socket: { remoteAddress: undefined },
        }),
      ).toBe(true);
      expect(
        await fresh.trustedChatGPT({
          headers: { "x-vercel-forwarded-for": "203.0.113.7" },
          socket: { remoteAddress: undefined },
        }),
      ).toBe(false);
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
