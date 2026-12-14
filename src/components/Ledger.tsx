import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Popover from "@radix-ui/react-popover";
import { toast } from "sonner";
import { ArrowLeftRight, ChevronDown, Plus, ReceiptText, Trash2 } from "lucide-react";
import { del, patch, post, type Category, type Transaction } from "@/lib/api";
import { useAccounts, useAction, useCategories } from "@/lib/queries";
import { dateLabel, parseMoneyInput } from "@/lib/format";
import { Button, EmptyState, Field, Input, Money, Select, Skeleton, cx } from "./ui";
import { CategoryIcon, SOURCE_META } from "./icons";
import { CategoryMenu, CategoryPicker } from "./CategoryPicker";
import { CashbackHint } from "./CashbackHint";

/**
 * `netAll`: the per-day net includes transfers (viewing one account, where they move its balance).
 * `onAdd`: each date heading becomes a button that adds a transaction on that day.
 */
export function Ledger({
  txs,
  loading,
  categories,
  onEdit,
  searching,
  netAll,
  onAdd,
}: {
  txs?: Transaction[];
  loading: boolean;
  categories: Category[];
  onEdit: (t: Transaction) => void;
  searching: boolean;
  netAll?: boolean;
  onAdd?: (date: string) => void;
}) {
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
        const net = rows.filter((r) => netAll || r.kind === "expense" || r.kind === "income").reduce((s, r) => s + r.amount, 0);
        return (
          <section key={date}>
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-surface/95 px-4 py-1.5 text-xs backdrop-blur">
              {onAdd ? (
                <button
                  type="button"
                  onClick={() => onAdd(date)}
                  className="group/add -mx-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium text-muted hover:bg-surface-2 hover:text-fg"
                  aria-label={`Add a transaction on ${dateLabel(date)}`}
                  title="Add a transaction on this day"
                >
                  {dateLabel(date)}
                  <Plus className="size-3.5 opacity-50 group-hover/add:opacity-100" />
                </button>
              ) : (
                <span className="font-medium text-muted">{dateLabel(date)}</span>
              )}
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
      <button type="button" onClick={onEdit} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-label={`Edit ${t.merchant || t.category_name || "transaction"}`}>
        {isTransfer ? (
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-3 text-muted">
            <ArrowLeftRight className="size-4" />
          </span>
        ) : (
          <CategoryIcon icon={t.category_icon} tone={t.category_id ? "neutral" : "warn"} />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{t.merchant || t.category_name || <span className="text-muted italic">No description</span>}</span>
          <span className="flex items-center gap-1.5 truncate text-xs text-subtle">
            <src.icon className="size-3 shrink-0" aria-label={src.label} />
            {t.institution ? `${t.institution} · ` : ""}
            {t.account_name}
            {t.kind === "transfer" && (
              <span className="truncate text-muted">
                {t.amount >= 0 ? " ← from " : " → to "}
                {t.counter_account ?? "outside FinManager"}
              </span>
            )}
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
  const set = useAction((categoryId: number | null) => patch(`/transactions/${t.id}`, { categoryId }));
  const label = t.category_name ? (t.category_parent ? `${t.category_parent} › ${t.category_name}` : t.category_name) : "Categorize";
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          title={label}
          className={cx(
            "hidden h-7 max-w-48 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors sm:inline-flex",
            t.category_id ? "border-border bg-surface-2 text-muted hover:border-border-strong hover:text-fg" : "border-warn/40 bg-warn/10 text-warn-fg",
          )}
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-60 rounded-xl border border-border bg-surface p-1 shadow-xl">
          <CategoryMenu
            categories={categories}
            kind={t.kind === "income" ? "income" : "expense"}
            value={t.category_id}
            onPick={(id) => {
              set.mutate(id);
              setOpen(false);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function TxEditor({ tx, onClose }: { tx: Transaction; onClose: () => void }) {
  const qc = useQueryClient();
  const accounts = useAccounts().data ?? [];
  const categories = useCategories().data ?? [];
  const [merchant, setMerchant] = useState(tx.merchant);
  const [amount, setAmount] = useState((Math.abs(tx.amount) / 100).toFixed(2));
  const [date, setDate] = useState(tx.date);
  const [categoryId, setCategoryId] = useState<number | null>(tx.category_id);
  const [accountId, setAccountId] = useState(tx.account_id);
  const [note, setNote] = useState(tx.note);
  const isTransfer = tx.kind === "transfer";
  const save = useAction(
    () => {
      const cents = parseMoneyInput(amount);
      if (!isTransfer && cents == null) throw new Error("Enter an amount");
      return patch(`/transactions/${tx.id}`, {
        merchant,
        note,
        date,
        ...(isTransfer ? {} : { categoryId, accountId, amount: tx.amount < 0 ? -Math.abs(cents!) : Math.abs(cents!) }),
      });
    },
    { success: "Saved" },
  );
  const remove = async () => {
    let r: { deleted: Record<string, unknown>[] };
    try {
      r = await del<{ deleted: Record<string, unknown>[] }>(`/transactions/${tx.id}`);
    } catch (e) {
      toast.error((e as Error).message);
      return;
    }
    qc.invalidateQueries();
    onClose();
    toast(`Deleted ${tx.merchant || "transaction"}${r.deleted.length > 1 ? " (both sides of the transfer)" : ""}`, {
      action: {
        label: "Undo",
        onClick: () =>
          post("/transactions/restore", { rows: r.deleted })
            .then(() => qc.invalidateQueries())
            .catch((e) => toast.error(`Couldn't undo: ${(e as Error).message}`)),
      },
    });
  };
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        // Errors are already shown as a toast by useAction; keep the editor open so they can be fixed.
        await save.mutateAsync(undefined).then(onClose, () => {});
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
        <div>
          <span className="mb-1.5 block text-xs font-medium text-muted">Category</span>
          <CategoryPicker categories={categories} kind={tx.kind === "income" ? "income" : "expense"} value={categoryId} onChange={setCategoryId} limit={0} />
          {tx.kind === "expense" && <CashbackHint accountId={accountId} categoryId={categoryId} categories={categories} />}
        </div>
      )}
      <Field label="Note">
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {(tx.kind === "expense" || tx.kind === "income") && <ConvertToTransfer tx={tx} onDone={onClose} />}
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

/** "This wasn't spending" — move an expense/income into a transfer with another account (e.g. into T-bills). */
function ConvertToTransfer({ tx, onDone }: { tx: Transaction; onDone: () => void }) {
  const accounts = (useAccounts().data ?? []).filter((a) => a.id !== tx.account_id && !a.archived);
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<number | "">("");
  const convert = useAction((toAccountId: number) => post(`/transactions/${tx.id}/to-transfer`, { toAccountId }), { success: "Changed to a transfer" });
  const out = tx.amount < 0;
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs font-medium text-accent-fg hover:underline">
        {out ? "This wasn't spending — it was money moved to another account" : "This wasn't income — it came from another of my accounts"}
      </button>
    );
  return (
    <div className="space-y-2 rounded-xl border border-border bg-surface-2/50 p-3">
      <div className="text-xs text-muted">
        Turn it into a transfer {out ? "to" : "from"} one of your accounts — e.g. money placed into T-bills or a broker. It stops counting as {out ? "spending" : "income"}.
      </div>
      <div className="flex gap-2">
        <Select value={to} onChange={(e) => setTo(e.target.value ? Number(e.target.value) : "")} className="flex-1">
          <option value="">{out ? "Moved to…" : "Came from…"}</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.institution ? `${a.institution} · ` : ""}
              {a.name}
            </option>
          ))}
        </Select>
        <Button
          type="button"
          variant="primary"
          disabled={!to}
          loading={convert.isPending}
          onClick={async () => {
            await convert.mutateAsync(Number(to));
            onDone();
          }}
        >
          Change
        </Button>
      </div>
    </div>
  );
}
