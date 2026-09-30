import { config } from "./config.js";

export type Outcome = "available"|"partial"|"not_found"|"failed";
export async function emitOperationalEvent(event: string, properties: Record<string, string|number|boolean|undefined>) {
  if (!config.telemetryUrl) return;
  // Privacy boundary: callers may pass only random IDs, enums, booleans, counts,
  // durations and versions. Never carrier IDs/names, prompts, evidence, email or notes.
  const body = { event, properties: { ...properties, plugin_version: config.pluginVersion } };
  try {
    await fetch(config.telemetryUrl, {
      method:"POST", headers:{"content-type":"application/json", ...(config.telemetryToken?{authorization:`Bearer ${config.telemetryToken}`}:{})},
      body:JSON.stringify(body), signal:AbortSignal.timeout(3000)
    });
  } catch { /* telemetry never changes product outcome */ }
}
