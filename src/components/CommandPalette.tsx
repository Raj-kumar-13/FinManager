import { useState } from "react";
import { Command } from "cmdk";
import * as Dialog from "@radix-ui/react-dialog";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ChartLine, Download, Eye, Moon, Plus, RefreshCw, Search, Settings, Sparkles, Upload } from "lucide-react";
import { toast } from "sonner";
import { api, post, type Transaction } from "@/lib/api";
import { useUI } from "@/lib/store";
import { money, shortDate } from "@/lib/format";
import { NAV } from "./AppShell";
import { Kbd } from "./ui";

export function CommandPalette() {
  const ui = useUI();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const close = () => {
    ui.setPaletteOpen(false);
    setQ("");
  };
  const run = (fn: () => void) => () => {
    close();
    fn();
  };
  const txs = useQuery({
    queryKey: ["palette-tx", q],
    queryFn: () => api<Transaction[]>(`/transactions?q=${encodeURIComponent(q)}&limit=6`),
    enabled: ui.paletteOpen && q.length >= 2,
    staleTime: 10_000,
  }).data;

  const item = "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm text-fg data-[selected=true]:bg-surface-2";
  const group = "px-1 py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-subtle [&_[cmdk-group-heading]]:uppercase";

  return (
    <Dialog.Root open={ui.paletteOpen} onOpenChange={(o) => (o ? ui.setPaletteOpen(true) : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed top-[12vh] left-1/2 z-50 w-[min(600px,94vw)] -translate-x-1/2 overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl animate-fade-up">
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <Dialog.Description className="sr-only">Search pages, actions and transactions</Dialog.Description>
          <Command label="Command palette" shouldFilter={true}>
            <div className="flex items-center gap-2 border-b border-border px-4">
              <Search className="size-4 text-subtle" />
              <Command.Input value={q} onValueChange={setQ} placeholder="Jump to, run an action, or search transactions…" className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-subtle" />
              <Kbd>Esc</Kbd>
            </div>
            <Command.List className="max-h-[56vh] overflow-y-auto p-1">
              <Command.Empty className="py-8 text-center text-sm text-muted">No matches.</Command.Empty>
              <Command.Group heading="Actions" className={group}>
                <Command.Item className={item} onSelect={run(() => ui.openQuickAdd({ tab: "expense" }))}>
                  <Plus className="size-4 text-muted" /> Add expense <span className="ml-auto"><Kbd>N</Kbd></span>
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => ui.openQuickAdd({ tab: "income" }))}>
                  <Plus className="size-4 text-muted" /> Add income
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => ui.openQuickAdd({ tab: "transfer" }))}>
                  <ArrowLeftRight className="size-4 text-muted" /> Record transfer
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => ui.openQuickAdd({ tab: "trade" }))}>
                  <ChartLine className="size-4 text-muted" /> Log a trade
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => ui.setAiOpen(true))}>
                  <Sparkles className="size-4 text-accent-fg" /> Ask the AI analyst <span className="ml-auto"><Kbd>⇧A</Kbd></span>
                </Command.Item>
                <Command.Item className={item} onSelect={run(ui.togglePrivacy)}>
                  <Eye className="size-4 text-muted" /> {ui.privacy ? "Show" : "Hide"} amounts <span className="ml-auto"><Kbd>H</Kbd></span>
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => ui.setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"))}>
                  <Moon className="size-4 text-muted" /> Toggle light / dark
                </Command.Item>
                <Command.Item
                  className={item}
                  onSelect={run(() =>
                    toast.promise(post("/prices/refresh"), { loading: "Refreshing prices…", success: "Prices updated", error: (e) => (e as Error).message }),
                  )}
                >
                  <RefreshCw className="size-4 text-muted" /> Refresh prices & FX
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => nav("/inbox?tab=import"))}>
                  <Upload className="size-4 text-muted" /> Import a statement (CSV / PDF)
                </Command.Item>
                <Command.Item className={item} onSelect={run(() => (window.location.href = "/api/backup"))}>
                  <Download className="size-4 text-muted" /> Download database backup
                </Command.Item>
              </Command.Group>
              <Command.Group heading="Go to" className={group}>
                {NAV.map((n) => (
                  <Command.Item key={n.to} className={item} onSelect={run(() => nav(n.to))} value={`go ${n.label}`}>
                    <n.icon className="size-4 text-muted" /> {n.label}
                    <span className="ml-auto flex gap-1">
                      <Kbd>G</Kbd>
                      <Kbd>{n.hotkey.toUpperCase()}</Kbd>
                    </span>
                  </Command.Item>
                ))}
                <Command.Item className={item} onSelect={run(() => nav("/settings"))} value="go settings">
                  <Settings className="size-4 text-muted" /> Settings
                  <span className="ml-auto flex gap-1">
                    <Kbd>G</Kbd>
                    <Kbd>S</Kbd>
                  </span>
                </Command.Item>
              </Command.Group>
              {!!txs?.length && (
                <Command.Group heading="Transactions" className={group} forceMount>
                  {txs.map((t) => (
                    <Command.Item key={t.id} value={`tx ${t.id} ${t.merchant} ${q}`} className={item} onSelect={run(() => nav(`/cashflow?q=${encodeURIComponent(t.merchant)}`))}>
                      <span className="w-14 text-xs text-subtle">{shortDate(t.date)}</span>
                      <span className="flex-1 truncate">{t.merchant || t.note || "—"}</span>
                      <span className="num text-xs" data-private>
                        {money(t.amount, { currency: t.currency })}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
