import { config } from "./config.js";

export class VerifyCarrierError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function getJson(path: string, requireAuth = false): Promise<any> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": `VerifyCarrier-OpenAI-Plugin/${config.pluginVersion}`,
  };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
  if (requireAuth && !config.apiKey)
    throw new VerifyCarrierError(
      503,
      "plugin_not_configured",
      "Full carrier evidence is not configured yet.",
    );
  const response = await fetch(`${config.baseUrl}${path}`, {
    headers,
    signal: AbortSignal.timeout(25_000),
  });
  let body: any;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const code =
      response.status === 404
        ? "not_found"
        : response.status === 429
          ? "upstream_rate_limited"
          : "upstream_error";
    throw new VerifyCarrierError(
      response.status,
      code,
      `VerifyCarrier returned HTTP ${response.status}`,
    );
  }
  return body;
}

export async function searchCarriers(query: string, limit: number) {
  return getJson(`/api/search?q=${encodeURIComponent(query)}&limit=${limit}`);
}
export async function carrierEvidence(dot: string) {
  return getJson(`/api/carrier/${encodeURIComponent(dot)}/evidence`, true);
}
