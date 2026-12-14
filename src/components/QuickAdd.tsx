import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Check } from "lucide-react";
import { api, del, patch, post, type Account, type Trade, type Transaction } from "@/lib/api";
import { useAccounts, useAction, useCategories } from "@/lib/queries";
import { useUI } from "@/lib/store";
import { ACCOUNT_TYPE_LABEL, addDays, localToday, money, parseMoneyInput, priceX as fmtPrice } from "@/lib/format";
import { Button, Field, Input, Modal, Segmented, Select, cx } from "./ui";
import { CategoryPicker, categoryLabel } from "./CategoryPicker";
import { CashbackHint } from "./CashbackHint";

type Tab = "expense" | "income" | "transfer" | "trade";

const LAST_ACCOUNT = "fm.lastAccount";

export function QuickAdd() {
  const { quickAdd, closeQuickAdd } = useUI();
  const open = !!quickAdd;
  const [tab, setTab] = useState<Tab>("expense");
  useEffect(() => {
    if (quickAdd?.tab) setTab(quickAdd.tab);
  }, [quickAdd]);

  return (
    <Modal open={open} onOpenChange={(o) => !o && closeQuickAdd()} title="Quick add" description="Enter to save · Esc to close">
      <Segmented
        className="mb-5 w-full [&>button]:flex-1"
        value={tab}
        onChange={setTab}
        options={[
          { value: "expense", label: "Expense" },
          { value: "income", label: "Income" },
          { value: "transfer", label: "Transfer" },
          { value: "trade", label: "Trade" },
        ]}
      />
      {open && (tab === "expense" || tab === "income" ? <TxForm key={tab} kind={tab} accountId={quickAdd?.accountId} date={quickAdd?.date} onDone={closeQuickAdd} /> : tab === "transfer" ? <TransferForm onDone={closeQuickAdd} /> : <TradeForm onDone={closeQuickAdd} />)}
    </Modal>
  );
}

function AmountInput({ value, onChange, currency, tone, autoFocus = true }: { value: string; onChange: (v: string) => void; currency: string; tone: "neg" | "pos" | "neutral"; autoFocus?: boolean }) {
  return (
    <div className="mb-4 flex items-baseline justify-center gap-2 rounded-xl border border-border bg-surface-2 px-4 py-4 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
      <span className={cx("text-2xl font-medium", tone === "neg" ? "text-neg-fg" : tone === "pos" ? "text-pos-fg" : "text-muted")}>{tone === "neg" ? "−" : tone === "pos" ? "+" : ""}</span>
      <span className="text-lg text-subtle">{currency}</span>
      <input
        autoFocus={autoFocus}
        inputMode="decimal"
        aria-label="Amount"
        placeholder="0.00"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ""))}
        className="num w-full min-w-0 max-w-[220px] bg-transparent text-4xl font-semibold tracking-tight text-fg outline-none placeholder:text-subtle/50"
      />
    </div>
  );
}

function DateChips({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = localToday();
  return (
    <div className="flex items-center gap-1.5">
      {[
        { l: "Today", v: t },
        { l: "Yesterday", v: addDays(t, -1) },
      ].map((d) => (
        <button
          type="button"
          key={d.l}
          onClick={() => onChange(d.v)}
          className={cx("h-9 rounded-lg border px-3 text-xs font-medium", value === d.v ? "border-accent/60 bg-accent/15 text-accent-fg" : "border-border bg-surface-2 text-muted hover:text-fg")}
        >
          {d.l}
        </button>
      ))}
      <Input type="date" value={value} max={t} onChange={(e) => onChange(e.target.value)} className="flex-1" aria-label="Date" />
    </div>
  );
}

function defaultAccount(accounts: Account[] | undefined, kind: "expense" | "income") {
  if (!accounts?.length) return undefined;
  const last = Number(localStorage.getItem(`${LAST_ACCOUNT}.${kind}`));
  const usable = accounts.filter((a) => a.type !== "brokerage" && a.type !== "retirement");
  return (usable.find((a) => a.id === last) ?? usable.find((a) => (kind === "expense" ? a.type === "credit_card" || a.type === "checking" : a.type === "checking")) ?? usable[0])?.id;
}

function TxForm({ kind, onDone, accountId: presetAccount, date: presetDate }: { kind: "expense" | "income"; onDone: () => void; accountId?: number; date?: string }) {
  const accounts = useAccounts().data;
  const allCategories = useCategories().data;
  const [amount, setAmount] = useState("");
  const [merchant, setMerchant] = useState("");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [touchedCategory, setTouchedCategory] = useState(false);
  const [accountId, setAccountId] = useState<number | undefined>(presetAccount);
  const [date, setDate] = useState(presetDate ?? localToday());
  const [note, setNote] = useState("");
  const [showSuggest, setShowSuggest] = useState(false);
  const merchantRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (accountId === undefined) setAccountId(defaultAccount(accounts, kind));
  }, [accounts, accountId, kind]);
  const account = accounts?.find((a) => a.id === accountId);

  const suggestions = useQuery({
    queryKey: ["merchants", merchant],
    queryFn: () => api<{ merchant: string; category_id: number | null; last_amount: number; last_account: number }[]>(`/merchants?q=${encodeURIComponent(merchant)}`),
    enabled: merchant.length >= 1 && showSuggest,
    staleTime: 30_000,
  }).data;

  const pickSuggestion = (s: { merchant: string; category_id: number | null; last_account: number }) => {
    setMerchant(s.merchant);
    if (!touchedCategory && s.category_id) setCategoryId(s.category_id);
    if (s.last_account && accounts?.some((a) => a.id === s.last_account)) setAccountId(s.last_account);
    setShowSuggest(false);
  };

  const cents = parseMoneyInput(amount);
  const save = useAction(
    () =>
      post<{ ids: number[] }>("/transactions", {
        date,
        accountId,
        amount: Math.abs(cents ?? 0),
        kind,
        categoryId,
        merchant,
        note,
      }),
    {},
  );
  const submit = async () => {
    if (!cents || !accountId) return;
    const r = await save.mutateAsync(undefined);
    localStorage.setItem(`${LAST_ACCOUNT}.${kind}`, String(accountId));
    onDone();
    const label = `${kind === "expense" ? "−" : "+"}${money(Math.abs(cents), { currency: account?.currency })}${merchant ? ` · ${merchant}` : ""}`;
    toast.success(`Added ${label}`, {
      action: {
        label: "Undo",
        onClick: async () => {
          for (const id of r.ids) await del<{ deleted: Transaction[] }>(`/transactions/${id}`);
          window.dispatchEvent(new Event("fm:refresh"));
        },
      },
    });
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <AmountInput value={amount} onChange={setAmount} currency={account?.currency ?? ""} tone={kind === "expense" ? "neg" : "pos"} />

      <div className="relative mb-4">
        <Field label={kind === "expense" ? "Where?" : "From whom?"}>
          <Input
            ref={merchantRef}
            value={merchant}
            placeholder={kind === "expense" ? "e.g. GrabFood, NTUC…" : "e.g. Employer"}
            onChange={(e) => {
              setMerchant(e.target.value);
              setShowSuggest(true);
            }}
            onFocus={() => setShowSuggest(true)}
            onBlur={() => setTimeout(() => setShowSuggest(false), 150)}
            autoComplete="off"
          />
        </Field>
        {showSuggest && !!suggestions?.length && merchant && !(suggestions.length === 1 && suggestions[0].merchant === merchant) && (
          <ul className="absolute inset-x-0 top-full z-20 mt-1 max-h-52 overflow-auto rounded-xl border border-border bg-surface p-1 shadow-xl">
            {suggestions.map((s) => {
              const cat = categoryLabel(allCategories ?? [], s.category_id);
              return (
                <li key={s.merchant}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pickSuggestion(s)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-2">
                    <span className="flex-1 truncate">{s.merchant}</span>
                    {cat && <span className="text-xs text-subtle">{cat}</span>}
                    <span className="num text-xs text-muted" data-private>
                      {money(Math.abs(s.last_amount))}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mb-4">
        <span className="mb-1.5 block text-xs font-medium text-muted">Category</span>
        <CategoryPicker
          categories={allCategories ?? []}
          kind={kind}
          value={categoryId}
          onChange={(id) => {
            setCategoryId(id);
            setTouchedCategory(true);
          }}
        />
        {kind === "expense" && <CashbackHint accountId={accountId} categoryId={categoryId} categories={allCategories ?? []} />}
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Field label="Account">
          <Select value={accountId ?? ""} onChange={(e) => setAccountId(Number(e.target.value))}>
            {accounts
              ?.filter((a) => a.type !== "brokerage" && a.type !== "retirement")
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.institution ? `${a.institution} · ` : ""}
                  {a.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="Note (optional)">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything to remember" />
        </Field>
      </div>
      <div className="mb-5">
        <DateChips value={date} onChange={setDate} />
      </div>

      <Button type="submit" variant="primary" size="lg" className="w-full" disabled={!cents || !accountId} loading={save.isPending}>
        <Check className="size-4" />
        Add {kind}
        {cents ? ` · ${money(Math.abs(cents), { currency: account?.currency })}` : ""}
      </Button>
      {!accounts?.length && <p className="mt-3 text-center text-xs text-warn-fg">Add an account first (Net Worth → Add account).</p>}
    </form>
  );
}

const OUTSIDE = -1;

/** "DBS · Multiplier" — or just the name when there's no institution (never blank). */
const accountLabel = (a: Account) => (a.institution?.trim() ? `${a.institution.trim()} · ${a.name}` : a.name);
const TRANSFER_GROUPS: [string, string[]][] = [
  ["Bank & cash", ["checking", "savings", "cash"]],
  ["Credit cards", ["credit_card"]],
  ["Investment apps", ["brokerage"]],
  [ACCOUNT_TYPE_LABEL.fixed_income ?? "T-bills & deposits", ["fixed_income"]],
  ["Retirement (CPF / SRS)", ["retirement"]],
  ["Loans & other", ["loan", "property", "other"]],
];

function TransferForm({ onDone }: { onDone: () => void }) {
  const accounts = useAccounts().data ?? [];
  const preset = useUI().quickAdd ?? {};
  const [from, setFrom] = useState<number | undefined>(preset.accountId ?? accounts.find((a) => a.type === "checking" && a.id !== preset.toAccountId)?.id);
  const [to, setTo] = useState<number | undefined>(preset.toAccountId);
  // Accounts may still be loading when the dialog opens.
  useEffect(() => {
    if (from === undefined && accounts.length) setFrom(accounts.find((a) => a.type === "checking" && a.id !== preset.toAccountId)?.id);
  }, [accounts, from, preset.toAccountId]);
  const [amount, setAmount] = useState(preset.amount ? (preset.amount / 100).toFixed(2) : "");
  const [toAmount, setToAmount] = useState("");
  const [date, setDate] = useState(preset.date ?? localToday());
  const [note, setNote] = useState(preset.note ?? "");
  const fromA = accounts.find((a) => a.id === from);
  const toA = accounts.find((a) => a.id === to);
  const external = from === OUTSIDE ? "from" : to === OUTSIDE ? "to" : undefined;
  const cross = !external && fromA && toA && fromA.currency !== toA.currency;
  const cents = parseMoneyInput(amount);
  const save = useAction(
    () =>
      post(
        "/transactions",
        external
          ? { kind: "transfer", external, accountId: external === "from" ? to : from, amount: cents, date, merchant: note || (external === "from" ? `Deposit to ${toA?.name ?? ""}`.trim() : `Withdrawal from ${fromA?.name ?? ""}`.trim()) }
          : { kind: "transfer", accountId: from, toAccountId: to, amount: cents, toAmount: cross ? parseMoneyInput(toAmount) : undefined, date, merchant: note || (toA?.type === "credit_card" ? `${toA.institution ?? ""} card payment`.trim() : "Transfer") },
      ),
    { success: "Transfer recorded" },
  );
  const opts = (exclude?: number) => (
    <>
      <option value="" disabled>
        Choose…
      </option>
      {/* Grouped by type so e.g. "T-bills & deposits" accounts are easy to find. */}
      {TRANSFER_GROUPS.map(([label, types]) => {
        const list = accounts.filter((a) => a.id !== exclude && types.includes(a.type));
        return list.length ? (
          <optgroup key={label} label={label}>
            {list.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
      {exclude !== OUTSIDE && <option value={OUTSIDE}>Outside FinManager</option>}
    </>
  );
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync(undefined);
        onDone();
      }}
    >
      <AmountInput value={amount} onChange={setAmount} currency={(external === "from" ? toA : fromA)?.currency ?? ""} tone="neutral" />
      <div className="mb-4 grid grid-cols-[1fr_auto_1fr] items-end gap-2">
        <Field label="From">
          <Select value={from ?? ""} onChange={(e) => setFrom(Number(e.target.value))}>
            {opts(to)}
          </Select>
        </Field>
        <ArrowRight className="mb-2.5 size-4 text-subtle" />
        <Field label="To">
          <Select value={to ?? ""} onChange={(e) => setTo(Number(e.target.value))}>
            {opts(from)}
          </Select>
        </Field>
      </div>
      {cross && (
        <Field label={`Amount received in ${toA!.currency}`} className="mb-4" hint="Different currencies — enter what actually arrived.">
          <Input inputMode="decimal" value={toAmount} onChange={(e) => setToAmount(e.target.value)} className="num" />
        </Field>
      )}
      <Field label="Note (optional)" className="mb-4">
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Credit card bill" />
      </Field>
      <div className="mb-5">
        <DateChips value={date} onChange={setDate} />
      </div>
      <p className="mb-3 text-xs text-subtle">
        {external
          ? "Money from or to an account FinManager doesn't track. For investment apps this counts as a deposit or withdrawal, not profit."
          : "Transfers move money between your own accounts — they never count as spending or income. Money moved into an investment app counts as a deposit."}
      </p>
      <Button type="submit" variant="primary" size="lg" className="w-full" disabled={!cents || !from || !to || (cross && !parseMoneyInput(toAmount))} loading={save.isPending}>
        Record transfer
      </Button>
    </form>
  );
}

/** Log a trade — or, with `trade`, fix an existing one (e.g. an import got the price wrong). */
export function TradeForm({ onDone, trade }: { onDone: () => void; trade?: Trade }) {
  const { quickAdd } = useUI();
  const all = useAccounts().data;
  // Broker / retirement accounts, plus any account that already holds trades.
  const accounts = useMemo(() => (all ?? []).filter((a) => a.type === "brokerage" || a.type === "retirement" || (a.isInvestment && a.type !== "fixed_income") || a.id === trade?.account_id), [all, trade]);
  const [accountId, setAccountId] = useState<number | undefined>(trade?.account_id ?? quickAdd?.accountId);
  const [symbol, setSymbol] = useState(trade?.symbol ?? quickAdd?.symbol ?? "");
  const [type, setType] = useState<"buy" | "sell" | "dividend">(trade?.type ?? quickAdd?.tradeType ?? "buy");
  const [quantity, setQuantity] = useState(trade && trade.type !== "dividend" ? String(trade.quantity) : "");
  const [px, setPx] = useState(trade ? String(trade.price) : "");
  const [fees, setFees] = useState(trade?.fees ? String(trade.fees) : "");
  const [note, setNote] = useState(trade?.note ?? "");
  const [date, setDate] = useState(trade?.date ?? quickAdd?.date ?? localToday());
  const [currency, setCurrency] = useState("");
  const [debounced, setDebounced] = useState(symbol);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(symbol.trim().toUpperCase()), 450);
    return () => clearTimeout(t);
  }, [symbol]);
  useEffect(() => {
    if ((!accountId || !accounts.some((a) => a.id === accountId)) && accounts.length) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  const lookup = useQuery({
    queryKey: ["lookup", debounced],
    queryFn: () => api<{ source: string; name: string | null; currency: string | null; price: number | null }>(`/securities/lookup?symbol=${encodeURIComponent(debounced)}`),
    enabled: debounced.length > 0,
    retry: false,
    staleTime: 60_000,
  });
  useEffect(() => {
    if (lookup.data?.price && !px && type !== "dividend") setPx(String(lookup.data.price));
  }, [lookup.data, px, type]);

  const total = useMemo(() => (Number(quantity) || 0) * (Number(px) || 0), [quantity, px]);
  const cur = lookup.data?.currency ?? currency;
  const payload = () => ({
    date,
    accountId,
    symbol: symbol.trim().toUpperCase(),
    type,
    quantity: type === "dividend" ? 0 : Number(quantity),
    price: Number(px),
    // New trades: fees come from broker statement imports. Editing keeps / fixes what's there.
    fees: trade ? Number(fees) || 0 : 0,
    note: trade ? note : undefined,
    currency: cur || undefined,
  });
  const save = useAction(() => (trade ? patch(`/trades/${trade.id}`, payload()) : post("/trades", payload())), {
    success: () => (trade ? `Trade updated — cost basis recalculated` : `${type === "buy" ? "Bought" : type === "sell" ? "Sold" : "Dividend from"} ${symbol.toUpperCase()} — cost basis updated`),
  });

  if (!all) return <p className="py-6 text-center text-sm text-muted">Loading accounts…</p>;
  if (!accounts.length) return <p className="py-6 text-center text-sm text-muted">Add a brokerage account first (Net Worth → Add account → Brokerage).</p>;
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync(undefined);
        onDone();
      }}
      className="space-y-4"
    >
      <Segmented
        className="w-full [&>button]:flex-1"
        value={type}
        onChange={setType}
        options={[
          { value: "buy", label: "Buy" },
          { value: "sell", label: "Sell" },
          { value: "dividend", label: "Dividend" },
        ]}
      />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Symbol" hint={lookup.isFetching ? "Looking up…" : lookup.data ? `${lookup.data.name ?? ""} · ${lookup.data.currency ?? ""}${lookup.data.price ? ` · ${fmtPrice(lookup.data.price, lookup.data.currency ?? "USD")}` : ""}` : lookup.isError ? "Not found online — enter currency" : "e.g. VOO, D05.SI, BTC-USD"}>
          <Input value={symbol} onChange={(e) => setSymbol(e.target.value)} autoFocus={!symbol} placeholder="Ticker" className="uppercase" autoCapitalize="characters" />
        </Field>
        <Field label="Account">
          <Select value={accountId ?? ""} onChange={(e) => setAccountId(Number(e.target.value))}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {accountLabel(a)}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {lookup.isError && (
        <Field label="Currency">
          <Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase().slice(0, 3))} placeholder="USD" />
        </Field>
      )}
      {type === "dividend" ? (
        <Field label={`Total received${cur ? ` (${cur})` : ""}`}>
          <Input inputMode="decimal" value={px} onChange={(e) => setPx(e.target.value)} className="num" autoFocus={!!symbol} />
        </Field>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field label="Shares">
            <Input inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} className="num" autoFocus={!!symbol} />
          </Field>
          <Field label={`Price${cur ? ` (${cur})` : ""}`}>
            <Input inputMode="decimal" value={px} onChange={(e) => setPx(e.target.value)} className="num" />
          </Field>
        </div>
      )}
      {trade && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Fees${cur ? ` (${cur})` : ""}`}>
            <Input inputMode="decimal" value={fees} onChange={(e) => setFees(e.target.value)} className="num" placeholder="0" />
          </Field>
          <Field label="Note">
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      )}
      <DateChips value={date} onChange={setDate} />
      {!trade && <p className="text-xs text-subtle">No need to enter fees. Import your IBKR / Moomoo statement to bring them in, or reconcile the app's cash balance on Net Worth.</p>}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={save.isPending} disabled={!symbol || !accountId || !Number(px) || (type !== "dividend" && !Number(quantity))}>
        {trade ? "Save trade" : type === "buy" ? "Log buy" : type === "sell" ? "Log sell" : "Log dividend"}
        {type !== "dividend" && total > 0 && cur ? ` · ${fmtPrice(total, cur)}` : ""}
      </Button>
    </form>
  );
}
