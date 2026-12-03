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
      options: { temperature: 0 },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
  const json = (await res.json()) as { message?: { content?: string } };
  return JSON.parse(json.message?.content ?? "{}") as T;
}

/** Streaming chat — yields text chunks. */
export async function* ollamaStream(messages: ChatMessage[], signal?: AbortSignal): AsyncGenerator<string> {
  if (!ollamaEnabled()) throw new Error("Ollama is not configured (set OLLAMA_URL)");
  const res = await fetch(`${config.ollama.url}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({ model: config.ollama.model, stream: true, messages, options: { temperature: 0.3 } }),
  });
  if (!res.ok || !res.body) throw new Error(`Ollama HTTP ${res.status}`);
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const evt = JSON.parse(line) as { message?: { content?: string }; done?: boolean };
      if (evt.message?.content) yield evt.message.content;
    }
  }
}
