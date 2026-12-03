import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { toast } from "sonner";
import { ArrowLeftRight, Check, ChevronDown, ReceiptText, Trash2 } from "lucide-react";
import { del, patch, post, type Category, type Transaction } from "@/lib/api";
import { useAccounts, useAction, useCategories } from "@/lib/queries";
import { dateLabel, parseMoneyInput } from "@/lib/format";
import { Button, EmptyState, Field, Input, Money, Select, Skeleton, cx } from "./ui";
import { CategoryIcon, SOURCE_META } from "./icons";

export function Ledger({ txs, loading, categories, onEdit, searching }: { txs?: Transaction[]; loading: boolean; categories: Category[]; onEdit: (t: Transaction) => void; searching: boolean }) {
  const groups = useMemo(() => {
    const m = new Map<string, Transaction[]>();
    for (const t of txs ?? []) m.set(t.date, [...(m.get(t.date) ?? []), t]);
    return [...m.entries()];
  }, [txs]);

  if (loading)
    return (
      <div className="space-y-2 p-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-12" />
        ))}
      </div>
    );
  if (!groups.length)
    return (
      <EmptyState icon={<ReceiptText className="size-5" />} title={searching ? "No matches" : "No transactions here yet"}>
        {searching ? "Try another search term." : "Press N anywhere to add one in seconds, or import a statement from the Inbox."}
      </EmptyState>
    );

  return (
    <div>
      {groups.map(([date, rows]) => {
        const net = rows.filter((r) => r.kind === "expense" || r.kind === "income").reduce((s, r) => s + r.amount, 0);
        return (
          <section key={date}>
            <div className="sticky top-14 z-10 flex items-center justify-between border-b border-border bg-surface/95 px-4 py-1.5 text-xs backdrop-blur">
              <span className="font-medium text-muted">{dateLabel(date)}</span>
              {net !== 0 && <Money cents={net} sign className="text-subtle" />}
            </div>
            <ul>
              {rows.map((t) => (
                <TxRow key={t.id} t={t} categories={categories} onEdit={() => onEdit(t)} />
              ))}
            </ul>
          </section>
        );
      })}
      {txs && txs.length >= 500 && <p className="p-4 text-center text-xs text-subtle">Showing the latest 500 — narrow with search or filters.</p>}
    </div>
  );
}

function TxRow({ t, categories, onEdit }: { t: Transaction; categories: Category[]; onEdit: () => void }) {
  const src = SOURCE_META[t.source] ?? SOURCE_META.manual;
  const isTransfer = t.kind === "transfer" || t.kind === "adjustment";
  return (
    <li className="group flex items-center gap-3 border-b border-border/60 px-4 py-2.5 transition-colors last:border-0 hover:bg-surface-2/70">
      <button type="button" onClick={onEdit} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label={`Edit ${t.merchant}`}>
        {isTransfer ? (
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-3 text-muted">
            <ArrowLeftRight className="size-4" />
          </span>
        ) : (
          <CategoryIcon icon={t.category_icon} tone={t.category_id ? "neutral" : "warn"} />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{t.merchant || <span className="text-muted italic">No description</span>}</span>
          <span className="flex items-center gap-1.5 truncate text-xs text-subtle">
            <src.icon className="size-3 shrink-0" aria-label={src.label} />
            {t.institution ? `${t.institution} · ` : ""}
            {t.account_name}
            {t.note && <span className="truncate">· {t.note}</span>}
          </span>
        </span>
      </button>
      {!isTransfer && <CategoryPill t={t} categories={categories} />}
      {isTransfer && <span className="hidden text-xs text-subtle sm:inline">{t.kind === "adjustment" ? "Adjustment" : "Transfer"}</span>}
      <Money cents={t.amount} currency={t.currency} tone={t.kind === "income" ? "pos" : isTransfer ? "muted" : undefined} className="w-24 text-right text-sm font-medium sm:w-28" sign={t.amount > 0} />
    </li>
  );
}

/** Inline category editing — no separate edit page. */
function CategoryPill({ t, categories }: { t: Transaction; categories: Category[] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const set = useAction((categoryId: number | null) => patch(`/transactions/${t.id}`, { categoryId }));
  const list = categories.filter((c) => c.kind === (t.kind === "income" ? "income" : "expense") && c.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button"
          className={cx(
            "hidden h-7 max-w-40 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors sm:inline-flex",
            t.category_id ? "border-border bg-surface-2 text-muted hover:border-border-strong hover:text-fg" : "border-warn/40 bg-warn/10 text-warn-fg",
          )}
        >
          <span className="truncate">{t.category_name ?? "Categorize"}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-56 rounded-xl border border-border bg-surface p-1 shadow-xl">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find category…" className="mb-1 h-8 w-full rounded-lg bg-surface-2 px-2.5 text-xs outline-none" />
          <ul className="max-h-64 overflow-y-auto">
            {list.map((c) => (
              <li key={c.id}>
                <button type="button"
                  onClick={() => {
                    set.mutate(c.id);
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-surface-2"
                >
                  <CategoryIcon icon={c.icon} className="size-6 [&_svg]:size-3.5" />
                  <span className="flex-1">{c.name}</span>
                  {c.id === t.category_id && <Check className="size-3.5 text-accent-fg" />}
                </button>
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function TxEditor({ tx, onClose }: { tx: Transaction; onClose: () => void }) {
  const accounts = useAccounts().data ?? [];
  const categories = (useCategories().data ?? []).filter((c) => c.kind === (tx.amount > 0 ? "income" : "expense"));
  const [merchant, setMerchant] = useState(tx.merchant);
  const [amount, setAmount] = useState((Math.abs(tx.amount) / 100).toFixed(2));
  const [date, setDate] = useState(tx.date);
  const [categoryId, setCategoryId] = useState<number | null>(tx.category_id);
  const [accountId, setAccountId] = useState(tx.account_id);
  const [note, setNote] = useState(tx.note);
  const isTransfer = tx.kind === "transfer";
  const save = useAction(
    () => {
      const cents = parseMoneyInput(amount) ?? 0;
      return patch(`/transactions/${tx.id}`, {
        merchant,
        note,
        date,
        ...(isTransfer ? {} : { categoryId, accountId, amount: tx.amount < 0 ? -Math.abs(cents) : Math.abs(cents) }),
      });
    },
    { success: "Saved" },
  );
  const remove = async () => {
    const r = await del<{ deleted: Record<string, unknown>[] }>(`/transactions/${tx.id}`);
    window.dispatchEvent(new Event("fm:refresh"));
    onClose();
    toast(`Deleted ${tx.merchant || "transaction"}${r.deleted.length > 1 ? " (both sides of the transfer)" : ""}`, {
      action: {
        label: "Undo",
        onClick: async () => {
          await post("/transactions/restore", { rows: r.deleted });
          window.dispatchEvent(new Event("fm:refresh"));
        },
      },
    });
  };
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync(undefined);
        onClose();
      }}
    >
      <div className="grid grid-cols-[1fr_auto] gap-3">
        <Field label="Description">
          <Input value={merchant} onChange={(e) => setMerchant(e.target.value)} />
        </Field>
        <Field label={`Amount (${tx.currency})`}>
          <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" disabled={isTransfer} className="num w-32" />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Account">
          <Select value={accountId} onChange={(e) => setAccountId(Number(e.target.value))} disabled={isTransfer}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {!isTransfer && tx.kind !== "adjustment" && (
        <Field label="Category">
          <Select value={categoryId ?? ""} onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Uncategorized</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.group_name} › {c.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Note">
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="flex items-center gap-2 border-t border-border pt-4">
        <Button type="button" variant="danger" onClick={remove}>
          <Trash2 className="size-4" /> Delete
        </Button>
        <span className="ml-auto text-[11px] text-subtle">Source: {SOURCE_META[tx.source]?.label}</span>
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}
