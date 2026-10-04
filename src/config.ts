export const config = {
  baseUrl: (
    process.env.VERIFYCARRIER_BASE_URL || "https://verifycarrier.com"
  ).replace(/\/$/, ""),
  apiKey: process.env.VERIFYCARRIER_API_KEY?.trim() || undefined,
  port: Number(process.env.PORT || 8787),
  telemetryUrl: process.env.PLUGIN_TELEMETRY_URL?.trim() || undefined,
  telemetryToken: process.env.PLUGIN_TELEMETRY_TOKEN?.trim() || undefined,
  pluginVersion: "0.3.0",
};
