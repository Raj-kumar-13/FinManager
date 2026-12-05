import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowUp, Bot, Lock, Sparkles, Square, Trash2, X } from "lucide-react";
import { useUI } from "@/lib/store";
import { useMeta } from "@/lib/queries";
import { Button, cx } from "./ui";
import { Markdown } from "./Markdown";

interface Msg {
  role: "user" | "assistant";
  content: string;
}

const SUGGESTIONS = [
  "Where did my money go this month?",
  "Where is most of my money going, and what could I cut?",
  "How did my spending change vs the last 3 months?",
  "How concentrated is my portfolio?",
  "What subscriptions am I paying for?",
];

export function AiDrawer() {
  const { aiOpen, setAiOpen } = useUI();
  const meta = useMeta().data;
  const [msgs, setMsgs] = useState<Msg[]>(() => JSON.parse(sessionStorage.getItem("fm.ai") ?? "[]"));
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    sessionStorage.setItem("fm.ai", JSON.stringify(msgs));
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [msgs]);

  async function send(text: string) {
    if (!text.trim() || busy) return;
    const next: Msg[] = [...msgs, { role: "user", content: text.trim() }];
    setMsgs([...next, { role: "assistant", content: "" }]);
    setInput("");
    setBusy(true);
    abort.current = new AbortController();
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next }),
        signal: abort.current.signal,
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let acc = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += dec.decode(value, { stream: true });
        setMsgs([...next, { role: "assistant", content: acc }]);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setMsgs([...next, { role: "assistant", content: `⚠️ ${(e as Error).message}` }]);
    } finally {
      setBusy(false);
      abort.current = null;
    }
  }

  return (
    <Dialog.Root open={aiOpen} onOpenChange={setAiOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 md:bg-black/20" />
        <Dialog.Content className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-border bg-surface shadow-2xl animate-drawer sm:w-[440px]">
          <div className="flex items-center gap-3 border-b border-border px-4 py-3">
            <span className="grid size-8 place-items-center rounded-lg bg-accent/15 text-accent-fg">
              <Sparkles className="size-4" />
            </span>
            <div className="flex-1">
              <Dialog.Title className="text-sm font-semibold">AI analyst</Dialog.Title>
              <Dialog.Description className="flex items-center gap-1 text-[11px] text-subtle">
                <Lock className="size-3" /> Runs on your server{meta?.ai.enabled ? ` · ${meta.ai.model}` : ""} — data never leaves it
              </Dialog.Description>
            </div>
            {msgs.length > 0 && (
              <Button variant="ghost" size="icon" onClick={() => setMsgs([])} aria-label="Clear conversation" title="Clear conversation">
                <Trash2 className="size-4" />
              </Button>
            )}
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close">
                <X className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <div ref={scroller} className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
            {!meta?.ai.enabled ? (
              <div className="rounded-xl border border-border bg-surface-2 p-4 text-sm">
                <p className="mb-2 font-medium">Connect a local model to enable the analyst</p>
                <ol className="list-decimal space-y-1 pl-5 text-muted">
                  <li>
                    Install <a className="text-accent-fg underline" href="https://ollama.com" target="_blank" rel="noreferrer">Ollama</a> on your server
                  </li>
                  <li>
                    <code className="rounded bg-surface-3 px-1">ollama pull llama3.1:8b</code>
                  </li>
                  <li>
                    Set <code className="rounded bg-surface-3 px-1">OLLAMA_URL=http://localhost:11434</code> in <code>.env</code> and restart
                  </li>
                </ol>
              </div>
            ) : msgs.length === 0 ? (
              <div className="pt-6">
                <Bot className="mx-auto mb-3 size-8 text-subtle" />
                <p className="mb-4 text-center text-sm text-muted">Ask anything about your spending, accounts or portfolio.</p>
                <div className="space-y-2">
                  {SUGGESTIONS.map((s) => (
                    <button type="button" key={s} onClick={() => send(s)} className="block w-full rounded-xl border border-border bg-surface-2 px-3 py-2.5 text-left text-sm text-muted transition-colors hover:border-accent/50 hover:text-fg">
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              msgs.map((m, i) => (
                <div key={i} className={cx("flex", m.role === "user" ? "justify-end" : "justify-start")}>
                  <div
                    data-private={m.role === "assistant" ? true : undefined}
                    className={cx(
                      "no-peek max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed",
                      m.role === "user" ? "whitespace-pre-wrap rounded-br-md bg-accent text-white" : "rounded-bl-md border border-border bg-surface-2",
                    )}
                  >
                    {m.content ? (
                      m.role === "assistant" ? (
                        <Markdown text={m.content} />
                      ) : (
                        m.content
                      )
                    ) : (
                      <span className="inline-flex gap-1 py-1">
                        {[0, 1, 2].map((d) => (
                          <span key={d} className="size-1.5 animate-bounce rounded-full bg-muted" style={{ animationDelay: `${d * 120}ms` }} />
                        ))}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <form
            className="border-t border-border p-3 pb-safe"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            <div className="flex items-end gap-2 rounded-xl border border-border bg-surface-2 p-1.5 focus-within:border-accent">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send(input);
                  }
                }}
                rows={1}
                disabled={!meta?.ai.enabled}
                placeholder={meta?.ai.enabled ? "Ask about your finances…" : "AI not configured"}
                className="max-h-32 min-h-9 flex-1 resize-none bg-transparent px-2 py-2 text-sm outline-none placeholder:text-subtle"
              />
              {busy ? (
                <Button type="button" size="icon" variant="secondary" onClick={() => abort.current?.abort()} aria-label="Stop">
                  <Square className="size-3.5" />
                </Button>
              ) : (
                <Button type="submit" size="icon" variant="primary" disabled={!input.trim() || !meta?.ai.enabled} aria-label="Send">
                  <ArrowUp className="size-4" />
                </Button>
              )}
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
