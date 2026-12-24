# VerifyCarrier Carrier Research Plugin

Read-only MCP server for source-attributed US motor-carrier research powered by [VerifyCarrier](https://verifycarrier.com), used across Claude, ChatGPT/Codex, Cursor, and Gemini CLI.

- **Hosted Remote MCP (Streamable HTTP):** `https://mcp.verifycarrier.com/mcp`
- **ChatGPT / Codex:** identity from the host-provided `openai/subject` on verified ChatGPT connector traffic.
- **Claude / MCP Clients:** company search without sign-in; single-carrier lookups use VerifyCarrier OAuth sign-in (see [Claude connector](docs/weekly-allowance.md#claude-connector-since-030)). Public guide: <https://verifycarrier.com/plugin>.

## Quickstart & Client Setup

### Claude Desktop / Claude.ai

Add a Custom Connector pointing to:

```text
https://mcp.verifycarrier.com/mcp
```

Or in `claude_desktop_config.json` (via `mcp-remote`):

```json
{
  "mcpServers": {
    "verifycarrier": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.verifycarrier.com/mcp"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add --transport http verifycarrier https://mcp.verifycarrier.com/mcp
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "verifycarrier": {
      "url": "https://mcp.verifycarrier.com/mcp"
    }
  }
}
```

### Gemini CLI (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "verifycarrier": {
      "httpUrl": "https://mcp.verifycarrier.com/mcp"
    }
  }
}
```

## V1 goals

- Resolve a carrier from a company name.
- Retrieve a quick carrier snapshot.
- Retrieve the full VerifyCarrier evidence package.
- Offer one successful single-carrier research lookup every rolling seven days.
- Create a privacy-safe handoff to VerifyCarrier Carrier Watch.
- Measure research-task and conversion funnels without treating agent retries as users.

## Architecture

```
ChatGPT / Codex / Claude
      |
      | Streamable HTTP MCP
      v
verifycarrier-plugin
      |
      | HTTPS REST
      v
verifycarrier.com
  /api/search
  /api/carrier/:dot/evidence
```

The plugin contains no carrier database and makes no independent safety/approval determination.

## Local development

```bash
npm install
cp .env.example .env
npm test
npm run dev
```

Default endpoint: `http://localhost:8787/mcp`.

See [weekly allowance and deployment](docs/weekly-allowance.md) for the required
PostgreSQL schema, server-only secrets, trusted ChatGPT identity, 10,000-call
monthly budget, retry behavior, release order and production acceptance checks.
Carrier comparisons are excluded from the free marketplace offer.

## Production configuration

Set `VERIFYCARRIER_BASE_URL=https://verifycarrier.com`. If the full evidence endpoint remains authenticated, provide a dedicated server-side `VERIFYCARRIER_API_KEY` with the minimum required quota. Never expose this key to clients.

The root `mcp.json` is the plugin's fixed-location MCP configuration. Before
submission, confirm its URL matches the deployed production endpoint. Keep the
MCP server declaration out of `plugin.json`, whose fields follow the Agent
Plugins manifest schema.

## Experiment

The unit of demand is a **research task**, not an MCP tool call. Telemetry uses random IDs and bounded enums only. It must not contain DOT/MC numbers, carrier names, prompt text, evidence, email, or notes.

Primary funnel:

research task → usable evidence → VerifyCarrier handoff → signup → first watched carrier → authoritative paid Carrier Watch receipt.
