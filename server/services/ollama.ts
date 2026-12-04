import { config } from "../config.js";

export const ollamaEnabled = () => !!config.ollama.url;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Human-readable reason a request to Ollama failed (Node's fetch hides it in `cause`). */
export function ollamaError(e: unknown): string {
  const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  const where = config.ollama.url;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return `No answer from ${where} within a few seconds (firewall, wrong address, or the server is asleep).`;
  const code = err?.cause?.code;
  if (code === "ECONNREFUSED")
    return `Connection refused at ${where}. Ollama isn't listening there for this container — if Ollama runs in Docker on the same machine, publish its port (-p 11434:11434) or join its network (see README), and make sure it listens on 0.0.0.0 (OLLAMA_HOST=0.0.0.0).`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `Can't resolve the host in ${where}. Use an IP address, or a container name only if FinManager is on the same Docker network.`;
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") return `Host unreachable: ${where}. Check the IP and that both machines are on the same network.`;
  if (code === "ETIMEDOUT") return `Connection timed out to ${where} (firewall?).`;
  return `${err?.message ?? String(e)}${err?.cause?.message ? ` (${err.cause.message})` : ""}`;
}

export interface OllamaStatus {
  configured: boolean;
  reachable: boolean;
  url: string;
  model: string;
  models: string[];
  /** The configured model exists on the server. */
  modelFound: boolean;
  error: string | null;
}

export async function ollamaStatus(): Promise<OllamaStatus> {
  const base = { url: config.ollama.url, model: config.ollama.model, models: [] as string[], modelFound: false };
  if (!ollamaEnabled()) return { ...base, configured: false, reachable: false, error: null };
  try {
    const res = await fetch(`${config.ollama.url}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { ...base, configured: true, reachable: false, error: `Ollama answered HTTP ${res.status} at ${config.ollama.url}/api/tags — is this really Ollama?` };
    const json = (await res.json()) as { models?: { name: string; model?: string }[] };
    const models = json.models?.map((m) => m.name) ?? [];
    const want = config.ollama.model;
    const modelFound = models.some((m) => m === want || m === `${want}:latest` || m.split(":")[0] === want);
    return {
      ...base,
      configured: true,
      reachable: true,
      models,
      modelFound,
      error: modelFound ? null : `Connected, but the model "${want}" isn't on this Ollama. Set OLLAMA_MODEL to one of: ${models.join(", ") || "(none pulled yet)"}.`,
    };
  } catch (e) {
    return { ...base, configured: true, reachable: false, error: ollamaError(e) };
  }
}

/** Model options shared by every request (thinking switch, context size). */
const common = (temperature: number) => ({
  ...(config.ollama.think === undefined ? {} : { think: config.ollama.think }),
  options: { temperature, ...(config.ollama.numCtx ? { num_ctx: config.ollama.numCtx } : {}) },
});
/** Reasoning models may still inline their thinking; never show it or try to parse it. */
export const stripThinking = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

/** One-shot JSON completion — used by the email/statement parsers. */
export async function ollamaJSON<T>(system: string, user: string, timeoutMs = 120_000): Promise<T> {
  if (!ollamaEnabled()) throw new Error("Ollama is not configured (set OLLAMA_URL)");
  const res = await fetch(`${config.ollama.url}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: config.ollama.model,
      stream: false,
      format: "json",
      ...common(0),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = (await res.json()) as { message?: { content?: string } };
  return JSON.parse(stripThinking(json.message?.content ?? "") || "{}") as T;
}

/** Streaming chat — yields text chunks. */
export async function* ollamaStream(messages: ChatMessage[], signal?: AbortSignal): AsyncGenerator<string> {
  if (!ollamaEnabled()) throw new Error("Ollama is not configured (set OLLAMA_URL)");
  const res = await fetch(`${config.ollama.url}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({ model: config.ollama.model, stream: true, messages, ...common(0.3) }),
  });
  if (!res.ok || !res.body) throw new Error(`Ollama HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
  const decoder = new TextDecoder();
  let buf = "";
  let thinking = false; // inside an inline <think>…</think> block
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const evt = JSON.parse(line) as { message?: { content?: string }; done?: boolean };
      let text = evt.message?.content ?? "";
      if (!text) continue;
      if (thinking || text.includes("<think>")) {
        if (text.includes("<think>")) thinking = true;
        const end = text.indexOf("</think>");
        if (end < 0) continue;
        thinking = false;
        text = text.slice(end + "</think>".length).replace(/^\s+/, "");
        if (!text) continue;
      }
      yield text;
    }
  }
}
