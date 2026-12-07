import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Check, Copy, Pencil, X, CircleCheck, CircleHelp } from "lucide-react";
import { patch, post, type InboxItem } from "@/lib/api";
import { useAccounts, useCategories } from "@/lib/queries";
import { dateLabel, money, parseMoneyInput, shortDate } from "@/lib/format";
import { Badge, Button, Field, Input, Select, cx } from "./ui";
import { SOURCE_META } from "./icons";

export function confidenceInfo(c: number) {
  if (c >= 0.95) return { label: "High", tone: "pos" as const, icon: CircleCheck };
  if (c >= 0.75) return { label: "Medium", tone: "accent" as const, icon: CircleHelp };
  return { label: "Low", tone: "warn" as const, icon: CircleAlert };
}

export function ConfidenceBadge({ value }: { value: number }) {
  const c = confidenceInfo(value);
  return (
    <Badge tone={c.tone} title={`Parser confidence ${Math.round(value * 100)}%`}>
      <c.icon className="size-3" />
      {c.label}
    </Badge>
  );
}

/** Approve / dismiss with an Undo toast instead of "are you sure?" dialogs. */
export function useTriage() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries();
  const undo = async (id: number) => {
    await post(`/inbox/${id}/undo`);
    refresh();
  };
  return {
    approve: async (item: InboxItem, overrides: Record<string, unknown> = {}) => {
      try {
        await post(`/inbox/${item.id}/approve`, overrides);
        refresh();
        toast.success(`Added ${item.merchant || "transaction"} to ledger`, { action: { label: "Undo", onClick: () => undo(item.id) } });
        return true;
      } catch (e) {
        toast.error((e as Error).message);
        return false;
      }
    },
    dismiss: async (item: InboxItem) => {
      try {
        await post(`/inbox/${item.id}/dismiss`);
        refresh();
        toast(`Dismissed ${item.merchant || "item"}`, { action: { label: "Undo", onClick: () => undo(item.id) } });
      } catch (e) {
        toast.error((e as Error).message);
      }
    },
  };
}

/** Compact row for the dashboard "Action Inbox" widget. */
export function InboxRow({ item, onEdit }: { item: InboxItem; onEdit: () => void }) {
  const { approve, dismiss } = useTriage();
  const categories = useCategories().data ?? [];
  const [categoryId, setCategoryId] = useState<number | null>(item.category_id);
  const needsAccount = !item.account_id;
  return (
    <div className="group flex flex-col gap-2 rounded-xl border border-border bg-surface-2/60 p-3 transition-colors hover:border-border-strong sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-warn/15 text-warn-fg" aria-hidden>
          <CircleAlert className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cx("truncate text-sm font-medium", !item.merchant && "text-muted italic")}>{item.merchant || "Unknown merchant"}</span>
            <ConfidenceBadge value={item.confidence} />
          </div>
          <div className="mt-0.5 truncate text-xs text-subtle">
            {item.account_name ?? "No account"} · {item.date ? dateLabel(item.date) : "No date"}
            {item.possible_duplicate_of && <span className="ml-1 text-warn-fg">· possible duplicate</span>}
          </div>
        </div>
        <span className="num pt-0.5 text-sm font-semibold" data-private>
          {money(item.amount, { currency: item.currency ?? undefined })}
        </span>
      </div>
      <div className="flex items-center gap-1.5 sm:pl-2">
        <Select aria-label="Category" value={categoryId ?? ""} onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)} className="h-8 w-full text-xs sm:w-36">
          <option value="">Uncategorized</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Button size="sm" variant="success" onClick={() => (needsAccount ? onEdit() : approve(item, { categoryId }))} title={needsAccount ? "Pick an account first" : "Approve"} className="h-8">
          <Check className="size-3.5" />
          <span className="sm:sr-only md:not-sr-only">Approve</span>
        </Button>
        <Button size="icon" variant="ghost" onClick={onEdit} aria-label="Edit" className="size-8">
          <Pencil className="size-3.5" />
        </Button>
        <Button size="icon" variant="ghost" onClick={() => dismiss(item)} aria-label="Dismiss" className="size-8 hover:text-neg-fg">
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

/** Highlights the extracted amount & merchant inside the raw email so you can verify in ~2 seconds. */
function Highlighted({ text, amount, merchant }: { text: string; amount: number | null; merchant: string }) {
  const parts = useMemo(() => {
    const needles: string[] = [];
    if (amount != null) {
      const a = (Math.abs(amount) / 100).toFixed(2);
      needles.push(a, Number(a).toLocaleString("en-US", { minimumFractionDigits: 2 }));
    }
    if (merchant && merchant.length > 2) needles.push(merchant);
    const esc = needles.filter(Boolean).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (!esc.length) return [text];
    return text.split(new RegExp(`(${esc.join("|")})`, "gi"));
  }, [text, amount, merchant]);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded bg-accent/25 px-0.5 text-fg">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

/** Full review card: raw snippet on one side, editable extracted fields on the other. */
export function InboxReviewCard({ item, active, onDone, footer }: { item: InboxItem; active?: boolean; onDone?: () => void; footer?: ReactNode }) {
  const accounts = useAccounts().data ?? [];
  const categories = useCategories().data ?? [];
  const { approve, dismiss } = useTriage();
  const [merchant, setMerchant] = useState(item.merchant);
  const [amount, setAmount] = useState(item.amount != null ? (Math.abs(item.amount) / 100).toFixed(2) : "");
  const [direction, setDirection] = useState<"debit" | "credit">((item.amount ?? -1) < 0 ? "debit" : "credit");
  const [date, setDate] = useState(item.date ?? "");
  const [accountId, setAccountId] = useState<number | null>(item.account_id);
  const [categoryId, setCategoryId] = useState<number | null>(item.category_id);
  const [busy, setBusy] = useState(false);
  const cents = parseMoneyInput(amount);
  const signed = cents == null ? null : direction === "debit" ? -Math.abs(cents) : Math.abs(cents);
  const source = SOURCE_META[item.source === "email" ? "email" : item.source];

  const doApprove = async () => {
    setBusy(true);
    const ok = await approve({ ...item, merchant }, { merchant, amount: signed ?? undefined, date: date || undefined, accountId: accountId ?? undefined, categoryId });
    setBusy(false);
    if (ok) onDone?.();
  };

  // Keyboard triage when this card is the active one: A approve, D dismiss.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea") || e.metaKey || e.ctrlKey) return;
      if (e.key === "a" && accountId && signed != null) (e.preventDefault(), doApprove()); // same guard as the button
      if (e.key === "d") (e.preventDefault(), dismiss(item).then(onDone));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Persist edits so they survive reloads even before approval.
  const saveDraft = () => patch(`/inbox/${item.id}`, { merchant, amount: signed ?? undefined, date: date || undefined, accountId: accountId ?? undefined, categoryId }).catch(() => {});

  return (
    <div className={cx("overflow-hidden rounded-2xl border bg-surface transition-colors", active ? "border-accent/60 ring-1 ring-accent/30" : "border-border")}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5 text-xs text-muted">
        <source.icon className="size-3.5" />
        <span className="truncate font-medium text-fg">{item.sender || source.label}</span>
        {item.subject && <span className="hidden truncate sm:inline">· {item.subject}</span>}
        <span className="ml-auto flex items-center gap-2">
          <Badge>{item.parser.replace(/^rule:/, "Rule: ")}</Badge>
          <ConfidenceBadge value={item.confidence} />
        </span>
      </div>
      {item.possible_duplicate_of && (
        <div className="flex items-center gap-2 border-b border-warn/30 bg-warn/10 px-4 py-2 text-xs text-warn-fg">
          <Copy className="size-3.5 shrink-0" />
          Looks like a duplicate of “{item.dup_merchant || "a transaction"}” on {item.dup_date ? shortDate(item.dup_date) : "?"} ({money(item.dup_amount ?? null)}). Dismiss it if it's the same purchase.
        </div>
      )}
      <div className="grid gap-0 md:grid-cols-2">
        <div className="border-b border-border p-4 md:border-r md:border-b-0">
          <div className="mb-2 text-[11px] font-medium tracking-wide text-subtle uppercase">Original</div>
          <pre className="max-h-56 overflow-auto font-sans text-xs leading-relaxed whitespace-pre-wrap text-muted" data-private>
            <Highlighted text={item.raw || "(no raw text)"} amount={item.amount} merchant={item.merchant} />
          </pre>
        </div>
        <div className="space-y-3 p-4" onBlur={saveDraft}>
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <Field label="Merchant">
              <Input value={merchant} onChange={(e) => setMerchant(e.target.value)} placeholder="Who was paid?" />
            </Field>
            <Field label="Amount">
              <div className="flex">
                <button
                  type="button"
                  onClick={() => setDirection((d) => (d === "debit" ? "credit" : "debit"))}
                  className={cx("h-9 rounded-l-lg border border-r-0 border-border px-2.5 text-sm font-semibold", direction === "debit" ? "bg-neg/12 text-neg-fg" : "bg-pos/12 text-pos-fg")}
                  title="Toggle money out / money in"
                >
                  {direction === "debit" ? "−" : "+"}
                </button>
                <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="num w-28 rounded-l-none" />
              </div>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Date">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Account">
              <Select value={accountId ?? ""} onChange={(e) => setAccountId(e.target.value ? Number(e.target.value) : null)} className={cx(!accountId && "border-warn/60")}>
                <option value="">Choose…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Category" hint={item.category_id ? "Guessed from your past transactions" : "Pick once — similar merchants will be auto-categorised next time"}>
            <Select value={categoryId ?? ""} onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Uncategorized</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.group_name} › {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex items-center gap-2 pt-1">
            <Button variant="success" onClick={doApprove} loading={busy} disabled={!accountId || signed == null} className="flex-1">
              <Check className="size-4" /> Approve{active && <span className="ml-1 hidden font-mono text-[10px] opacity-60 sm:inline">A</span>}
            </Button>
            <Button variant="ghost" onClick={() => dismiss(item).then(onDone)} className="hover:text-neg-fg">
              <X className="size-4" /> Dismiss{active && <span className="ml-1 hidden font-mono text-[10px] opacity-60 sm:inline">D</span>}
            </Button>
          </div>
          {footer}
        </div>
      </div>
    </div>
  );
}
