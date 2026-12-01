import type { IncomingMessage, ServerResponse } from "node:http";

// OpenAI plugin portal domain-verification token (public by design; not a secret).
const TOKEN = process.env.OPENAI_APPS_CHALLENGE_TOKEN ?? "gKDgA8sGELXZrOj5RSfJC3cV679Q2ir8TXfwW6AJfQ0";

export default function handler(_req: IncomingMessage, res: ServerResponse) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(TOKEN);
}
