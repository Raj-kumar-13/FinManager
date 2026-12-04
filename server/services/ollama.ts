import { config } from "../config.js";

export const ollamaEnabled = () => !!config.ollama.url;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export async function ollamaStatus(): Promise<{ configured: boolean; reachable: boolean; model: string; models: string[] }> {
  if (!ollamaEnabled()) return { configured: false, reachable: false, model: config.ollama.model, models: [] };
  try {
    const res = await fetch(`${config.ollama.url}/api/tags`, { signal: AbortSignal.timeout(3000) });
    const json = (await res.json()) as { models?: { name: string }[] };
    return { configured: true, reachable: res.ok, model: config.ollama.model, models: json.models?.map((m) => m.name) ?? [] };
  } catch {
    return { configured: true, reachable: false, model: config.ollama.model, models: [] };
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
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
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
  if (!res.ok || !res.body) throw new Error(`Ollama HTTP ${res.status}`);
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
