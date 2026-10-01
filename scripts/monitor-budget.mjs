import { pathToFileURL } from "node:url";

export async function monitorBudget(env = process.env, request = fetch) {
  const token = env.PLUGIN_MONITOR_TOKEN;
  const githubToken = env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  if (
    !token ||
    token.length < 32 ||
    !githubToken ||
    !repo ||
    !/^[\w.-]+\/[\w.-]+$/.test(repo)
  )
    throw new Error("Monitor configuration unavailable");
  async function github(path, body) {
    const response = await request(`https://api.github.com${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("GitHub alert delivery unavailable");
    return response.json();
  }
  async function issueOnce(title, body) {
    const query = encodeURIComponent(`repo:${repo} in:title "${title}"`);
    const existing = await github(`/search/issues?q=${query}`);
    if (existing.incomplete_results || !Array.isArray(existing.items))
      throw new Error("Alert lookup unavailable");
    if (!existing.items.some((item) => item.title === title))
      await github(`/repos/${repo}/issues`, { title, body });
  }
  let budget;
  try {
    const response = await request(
      "https://verifycarrier-plugin.vercel.app/api/quota",
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) throw new Error("Quota monitor unavailable");
    budget = await response.json();
    if (
      !Number.isInteger(budget.used) ||
      budget.used < 0 ||
      budget.used > 10000 ||
      budget.limit !== 10000 ||
      typeof budget.reset_at !== "string" ||
      !Number.isFinite(Date.parse(budget.reset_at))
    )
      throw new Error("Quota response invalid");
  } catch {
    await issueOnce(
      `Plugin API quota monitor unavailable: ${new Date().toISOString().slice(0, 10)}`,
      "The scheduled quota monitor could not verify the current allowance. Check `/api/quota`, the monitor token configuration, database connectivity, and GitHub Actions logs. This is unavailable evidence, not zero usage.",
    );
    throw new Error("Quota monitor failed");
  }
  const period = new Date(Date.parse(budget.reset_at) - 1)
    .toISOString()
    .slice(0, 7);
  for (const threshold of [50, 80, 95]) {
    if (budget.used >= (budget.limit * threshold) / 100)
      await issueOnce(
        `Plugin API budget ${threshold}%: ${period}`,
        `The OpenAI plugin has reserved ${budget.used} of ${budget.limit} upstream calls for ${period}. Budget resets at ${budget.reset_at}. Review request volume, upstream failures and remaining capacity. Searches and failed attempts count; cached result replays do not.`,
      );
  }
  console.log(
    JSON.stringify({ period, used: budget.used, limit: budget.limit }),
  );
  return budget;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  monitorBudget().catch(() => {
    console.error(
      "Plugin budget monitor failed; check the workflow and quota endpoint.",
    );
    process.exitCode = 1;
  });
}
