import path from "node:path";
import fs from "node:fs";

// Minimal .env loader (avoids a dependency). Real env vars win.
const envFile = path.resolve(process.cwd(), ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const env = process.env;
const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

export const config = {
  port: num(env.PORT, 8080),
  dataDir: path.resolve(env.DATA_DIR ?? "./data"),
  baseCurrency: (env.BASE_CURRENCY ?? "SGD").toUpperCase(),
  cookieSecure: env.COOKIE_SECURE === "true",
  // Only trust X-Forwarded-For when running behind your own reverse proxy.
  trustProxy: env.TRUST_PROXY === "true",
  isProd: env.NODE_ENV === "production",
  priceRefreshMinutes: num(env.PRICE_REFRESH_MINUTES, 30),
  ollama: {
    url: env.OLLAMA_URL?.replace(/\/$/, "") ?? "",
    model: env.OLLAMA_MODEL ?? "llama3.1:8b",
    // Reasoning models (Qwen 3, DeepSeek-R1…): OLLAMA_THINK=false skips the slow "thinking" step.
    // Unset = don't send the option (needed for models/older Ollama versions without it).
    think: env.OLLAMA_THINK === undefined || env.OLLAMA_THINK === "" ? undefined : env.OLLAMA_THINK !== "false",
    // Bigger context for the AI analyst (it sends a summary of your finances). Unset = model default.
    numCtx: env.OLLAMA_NUM_CTX ? num(env.OLLAMA_NUM_CTX, 0) || undefined : undefined,
  },
  imap: {
    host: env.IMAP_HOST ?? "",
    port: num(env.IMAP_PORT, 993),
    user: env.IMAP_USER ?? "",
    password: env.IMAP_PASSWORD ?? "",
    mailbox: env.IMAP_MAILBOX ?? "INBOX",
    pollMinutes: num(env.IMAP_POLL_MINUTES, 5),
  },
  ingestToken: env.INGEST_TOKEN ?? "",
};

fs.mkdirSync(config.dataDir, { recursive: true });
