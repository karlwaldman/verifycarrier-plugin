import { createHmac } from "node:crypto";

/** Mints an access token exactly as the VerifyCarrier authorization server does (HS256, typ at+jwt). */
export function signAccessToken(
  secret: string,
  claims: Record<string, unknown> = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "at+jwt" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: "https://verifycarrier.com",
      aud: "https://verifycarrier-plugin.vercel.app/mcp",
      sub: "41",
      client_id: "vcc_external_test_client",
      scope: "carrier:research",
      gid: "00000000-0000-4000-8000-000000000001",
      jti: "00000000-0000-4000-8000-000000000002",
      iat: now,
      exp: now + 900,
      ...claims,
    }),
  ).toString("base64url");
  const body = `${header}.${payload}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
