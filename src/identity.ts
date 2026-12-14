import { createHmac } from "node:crypto";
import type { IncomingMessage } from "node:http";
import ipaddr from "ipaddr.js";
import { AllowanceError } from "./allowances.js";

let ranges: { expires: number; prefixes: string[] } | undefined;
let loading: Promise<string[]> | undefined;
export function matchesCidr(ip: string, prefixes: string[]): boolean {
  try {
    const address = ipaddr.process(ip);
    return prefixes.some((prefix) => {
      const [network, length] = ipaddr.parseCIDR(prefix);
      return (
        address.kind() === network.kind() && address.match(network, length)
      );
    });
  } catch {
    return false;
  }
}
async function connectorRanges(): Promise<string[]> {
  if (ranges && ranges.expires > Date.now()) return ranges.prefixes;
  if (!loading)
    loading = (async () => {
      const response = await fetch(
        "https://openai.com/chatgpt-connectors.json",
        { signal: AbortSignal.timeout(3000) },
      );
      if (!response.ok) throw new Error("Connector ranges unavailable");
      const body = (await response.json()) as {
        prefixes?: { ipv4Prefix?: string; ipv6Prefix?: string }[];
      };
      if (
        !Array.isArray(body.prefixes) ||
        body.prefixes.length === 0 ||
        body.prefixes.length > 3000
      )
        throw new Error("Invalid connector ranges");
      const prefixes = body.prefixes.map(
        (item) => item.ipv4Prefix ?? item.ipv6Prefix ?? "",
      );
      for (const prefix of prefixes) ipaddr.parseCIDR(prefix);
      ranges = { expires: Date.now() + 15 * 60 * 1000, prefixes };
      return prefixes;
    })().finally(() => {
      loading = undefined;
    });
  return loading;
}
export async function trustedChatGPT(req: {
  headers: IncomingMessage["headers"];
  socket: Pick<IncomingMessage["socket"], "remoteAddress">;
}): Promise<boolean> {
  // Cloudflare Workers and Vercel overwrite these edge client-IP headers.
  if (process.env.CLOUDFLARE_WORKERS === "true") {
    const ip = req.headers["cf-connecting-ip"];
    if (typeof ip !== "string" || ip.includes(",")) return false;
    return matchesCidr(ip.trim(), await connectorRanges());
  }
  if (process.env.VERCEL === "1") {
    const ip = req.headers["x-vercel-forwarded-for"];
    if (typeof ip !== "string" || ip.includes(",")) return false;
    return matchesCidr(ip.trim(), await connectorRanges());
  }
  if (process.env.NODE_ENV === "production") return false;
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
    req.socket.remoteAddress ?? "",
  );
}
export function subjectHash(
  meta: Record<string, unknown> | undefined,
  trusted: boolean,
): string {
  const subject = meta?.["openai/subject"];
  if (
    !trusted ||
    typeof subject !== "string" ||
    !subject.trim() ||
    subject.length > 512
  )
    throw new AllowanceError(
      "user_identity_unavailable",
      "Please use this tool through ChatGPT so your weekly free allowance can be verified. Continue at https://verifycarrier.com/carrier-monitoring if linking is unavailable.",
    );
  return opaqueHash("subject", subject);
}
/**
 * HMAC identifiers. Kinds are separate namespaces: a ChatGPT subject
 * ("subject"), a VerifyCarrier account from an OAuth token ("vc_user") and an
 * anonymous search bucket ("anon") can never collide with each other.
 */
export function opaqueHash(
  kind: "subject" | "carrier" | "vc_user" | "anon",
  value: string,
): string {
  const secret = process.env.PLUGIN_IDENTITY_HASH_SECRET;
  if (!secret || secret.length < 32)
    throw new AllowanceError(
      "plugin_not_configured",
      "Free carrier research is temporarily unavailable. Please try again later.",
    );
  return createHmac("sha256", secret).update(`${kind}:${value}`).digest("hex");
}
