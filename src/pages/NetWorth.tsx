import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import * as Popover from "@radix-ui/react-popover";
import { Archive, Landmark, Pencil, Plus, Scale } from "lucide-react";
import { del, patch, post, type Account, type AccountType } from "@/lib/api";
import { useAccounts, useAction, useCards, useMeta, useNetWorth } from "@/lib/queries";
import { CreditCardTile } from "@/components/CreditCards";
import { ACCOUNT_TYPE_LABEL, money, monthLabel, ordinal, parseMoneyInput, relTime, shortDate } from "@/lib/format";
import { Button, Card, CardHeader, DeltaBadge, EmptyState, Field, Input, Modal, Money, Select, Skeleton, cx } from "@/components/ui";
import { NetWorthStack, Sparkline } from "@/components/charts";
import { ACCOUNT_ICONS } from "@/components/icons";

const GROUPS: { title: string; types: AccountType[] }[] = [
  { title: "Cash & bank", types: ["checking", "savings", "cash"] },
  { title: "Investments", types: ["brokerage"] },
  { title: "T-bills & deposits", types: ["fixed_income"] },
  { title: "Retirement", types: ["retirement"] },
  { title: "Property & other", types: ["property", "other"] },
  { title: "Credit cards", types: ["credit_card"] },
  { title: "Loans", types: ["loan"] },
];

export default function NetWorth() {
  const accounts = useAccounts();
  const cards = useCards().data ?? [];
  const nw = useNetWorth();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const nav = useNavigate();
  useEffect(() => {
    if (params.get("new")) {
      setAdding(true);
      params.delete("new");
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  const list = accounts.data ?? [];
  const assets = list.filter((a) => !a.isLiability).reduce((s, a) => s + a.valueBase, 0);
  const liabilities = list.filter((a) => a.isLiability).reduce((s, a) => s + a.valueBase, 0);
  const monthly = nw.data?.monthly ?? [];
  // Property & other assets get a column only if there are any, so the columns add up to net worth.
  const hasOther = monthly.some((m) => m.other !== 0);
  const daily = useMemo(() => {
    const d = nw.data?.daily ?? [];
    const step = d.length > 400 ? 7 : d.length > 120 ? 2 : 1;
    return d.filter((_, i) => i % step === 0 || i === d.length - 1);
  }, [nw.data]);
  const prevMonthNet = monthly.length > 1 ? monthly[monthly.length - 2].net : null;

  return (
    <div className="space-y-4 md:space-y-5">
      <section className="grid gap-3 sm:grid-cols-3">
        <Card className="bg-gradient-to-br from-accent/14 to-surface p-5">
          <div className="text-xs font-medium text-muted">Net worth</div>
          <Money cents={assets + liabilities} className="mt-2 block text-3xl font-semibold tracking-tight" decimals={0} />
          <div className="mt-2">
            <DeltaBadge value={assets + liabilities} prev={prevMonthNet} suffix="vs last month-end" />
          </div>
        </Card>
        <Card className="p-5">
          <div className="text-xs font-medium text-muted">Total assets</div>
          <Money cents={assets} className="mt-2 block text-2xl font-semibold" decimals={0} />
          <div className="mt-2 text-xs text-subtle">{list.filter((a) => !a.isLiability).length} accounts</div>
        </Card>
        <Card className="p-5">
          <div className="text-xs font-medium text-muted">Owed (cards & loans)</div>
          <Money cents={Math.abs(liabilities)} className={cx("mt-2 block text-2xl font-semibold", liabilities < 0 && "text-neg-fg")} decimals={0} />
          <div className="mt-2 text-xs text-subtle">{assets > 0 ? `${((Math.abs(liabilities) / assets) * 100).toFixed(1)}% of assets` : "—"}</div>
        </Card>
      </section>

      <Card>
        <CardHeader title="Net worth by asset type" subtitle="Snapshotted automatically every day" />
        <div className="px-3 pb-3">{nw.isLoading ? <Skeleton className="h-72" /> : <NetWorthStack data={daily as unknown as Record<string, number | string>[]} />}</div>
      </Card>

      <div className="flex items-center justify-between">
        <h2 className="text-[13px] font-semibold tracking-wide text-muted uppercase">Accounts</h2>
        <Button variant="primary" onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Add account
        </Button>
      </div>

      {accounts.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36 rounded-2xl" />
          ))}
        </div>
      ) : !list.length ? (
        <Card>
          <EmptyState icon={<Landmark className="size-5" />} title="Add your first account" action={<Button variant="primary" onClick={() => setAdding(true)}>Add account</Button>}>
            Bank accounts, savings, brokerages, CPF, credit cards and loans. Start with today's balance — history builds from here.
          </EmptyState>
        </Card>
      ) : (
        GROUPS.map((g) => {
          const accts = list.filter((a) => g.types.includes(a.type));
          if (!accts.length) return null;
          const total = accts.reduce((s, a) => s + a.valueBase, 0);
          const isCards = g.types[0] === "credit_card";
          const dueNow = isCards ? cards.reduce((s, c) => s + (c.configured && (c.lastStatement.status === "due" || c.lastStatement.status === "overdue") ? c.lastStatement.due : 0), 0) : 0;
          return (
            <section key={g.title}>
              <div className="mb-2 flex items-baseline justify-between gap-3 px-1 text-xs">
                <span className="font-medium text-muted">{g.title}</span>
                <span className="text-subtle">
                  {isCards ? (
                    <>
                      <Money cents={Math.abs(total)} /> owed{dueNow > 0 && <> · <Money cents={dueNow} className="text-warn-fg" /> due on statements</>}
                    </>
                  ) : (
                    <Money cents={total} />
                  )}
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {accts.map((a) => {
                  const card = isCards ? cards.find((c) => c.id === a.id) : undefined;
                  const open = a.type === "fixed_income" ? () => nav("/portfolio") : () => nav(`/cashflow?account=${a.id}`);
                  return card ? (
                    <CreditCardTile key={a.id} c={card} onEdit={() => setEditing(a)} onOpen={open} action={<ReconcileButton a={a} />} />
                  ) : (
                    <AccountCard key={a.id} a={a} onEdit={() => setEditing(a)} onOpen={open} />
                  );
                })}
              </div>
            </section>
          );
        })
      )}

      {monthly.length > 0 && (
        <Card className="overflow-hidden">
          <CardHeader title="Month-end snapshots" />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-y border-border text-right text-[11px] tracking-wide text-subtle uppercase">
                  <th className="px-4 py-2 text-left font-medium">Month</th>
                  <th className="px-3 py-2 font-medium">Cash</th>
                  <th className="px-3 py-2 font-medium">Investments</th>
                  <th className="px-3 py-2 font-medium">T-bills &amp; FDs</th>
                  <th className="px-3 py-2 font-medium">Retirement</th>
                  {hasOther && <th className="px-3 py-2 font-medium">Property &amp; other</th>}
                  <th className="px-3 py-2 font-medium">Cards &amp; loans</th>
                  <th className="px-3 py-2 font-medium">Net worth</th>
                  <th className="px-4 py-2 font-medium">Change</th>
                </tr>
              </thead>
              <tbody>
                {[...monthly].reverse().map((m, i, arr) => {
                  const prev = arr[i + 1];
                  const change = prev ? m.net - prev.net : null;
                  return (
                    <tr key={m.date} className="border-b border-border/60 text-right last:border-0">
                      <td className="px-4 py-2 text-left font-medium">
                        {monthLabel(m.date.slice(0, 7))}
                        {i === 0 && <span className="ml-2 text-[11px] font-normal text-subtle">to {shortDate(m.date)}</span>}
                      </td>
                      <td className="px-3 py-2"><Money cents={m.cash} decimals={0} tone="muted" /></td>
                      <td className="px-3 py-2"><Money cents={m.investments} decimals={0} tone="muted" /></td>
                      <td className="px-3 py-2"><Money cents={m.fixedIncome} decimals={0} tone="muted" /></td>
                      <td className="px-3 py-2"><Money cents={m.retirement} decimals={0} tone="muted" /></td>
                      {hasOther && <td className="px-3 py-2"><Money cents={m.other} decimals={0} tone="muted" /></td>}
                      <td className="px-3 py-2"><Money cents={m.liabilities} decimals={0} tone="muted" /></td>
                      <td className="px-3 py-2 font-semibold"><Money cents={m.net} decimals={0} /></td>
                      <td className="px-4 py-2">{change != null ? <Money cents={change} sign tone="auto" decimals={0} /> : <span className="text-subtle">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={adding} onOpenChange={setAdding} title="Add account" description="Use today's balance — you can reconcile any time.">
        <AccountForm onDone={() => setAdding(false)} />
      </Modal>
      <Modal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title="Edit account">
        {editing && <AccountForm account={editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}

/** Tapping the card opens its transactions & spending; edit / reconcile are separate buttons. */
function AccountCard({ a, onEdit, onOpen }: { a: Account; onEdit: () => void; onOpen: () => void }) {
  const Icon = ACCOUNT_ICONS[a.type] ?? Landmark;
  const native = a.currency !== useMeta().data?.baseCurrency;
  const displayBalance = a.isLiability ? Math.abs(a.valueBase) : a.valueBase;
  return (
    <Card
      className="group flex cursor-pointer flex-col p-4 transition-colors hover:border-border-strong focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
      role="link"
      tabIndex={0}
      aria-label={`${a.name} — open details`}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget && (e.preventDefault(), onOpen())}
    >
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: a.color ?? "var(--surface-3)" }}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{a.name}</div>
          <div className="truncate text-xs text-subtle">
            {a.institution ? `${a.institution} · ` : ""}
            {ACCOUNT_TYPE_LABEL[a.type]}
            {native ? ` · ${a.currency}` : ""}
          </div>
        </div>
        {/* Inner controls (and their popovers, which bubble through React portals) don't open the account. */}
        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <button type="button" onClick={onEdit} aria-label={`Edit ${a.name}`} className="grid size-8 place-items-center rounded-lg text-subtle hover:bg-surface-2 hover:text-fg">
            <Pencil className="size-3.5" />
          </button>
          <ReconcileButton a={a} />
        </div>
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <div>
          <Money cents={displayBalance} className={cx("text-xl font-semibold tracking-tight", a.isLiability && displayBalance > 0 && "text-neg-fg")} />
          {a.isLiability && <div className="text-[11px] text-subtle">owed</div>}
          {native && !a.holdingsValue && (
            <div className="text-[11px] text-subtle">
              <Money cents={a.cashBalance} currency={a.currency} />
            </div>
          )}
          {a.accrued > 0 && (
            <div className="text-[11px] text-subtle">
              incl. <Money cents={a.accrued} currency={a.currency} compact /> interest accrued
            </div>
          )}
          {a.holdingsValue > 0 && (
            <div className="text-[11px] text-subtle">
              <Money cents={a.holdingsValue} compact /> holdings · <Money cents={a.valueBase - a.holdingsValue} compact /> cash
            </div>
          )}
        </div>
        <Sparkline values={a.spark} className="h-9 w-28" />
      </div>
      <div className="mt-3 text-[11px] text-subtle">Last activity {a.lastActivity ? relTime(`${a.lastActivity}T12:00:00`) : "—"}</div>
    </Card>
  );
}

/** Type today's real balance; the difference is booked as an adjustment (preview shown before saving). */
function ReconcileButton({ a }: { a: Account }) {
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState("");
  const current = a.isLiability ? Math.abs(a.cashBalance) : a.cashBalance;
  const target = parseMoneyInput(val);
  const diff = target == null ? null : a.isLiability ? -(target - current) : target - current;
  const save = useAction(() => post<{ adjusted: number }>(`/accounts/${a.id}/reconcile`, { balance: target }), {
    success: (r) => (r.adjusted ? `Booked ${money(r.adjusted, { currency: a.currency, sign: true })} adjustment` : "Already matches — nothing to adjust"),
  });
  return (
    <Popover.Root open={open} onOpenChange={(o) => (setOpen(o), o && setVal((current / 100).toFixed(2)))}>
      <Popover.Trigger asChild>
        <Button size="sm" variant="secondary" title="Update balance">
          <Scale className="size-3.5" /> <span className="hidden sm:inline">Reconcile</span>
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} className="z-50 w-72 rounded-xl border border-border bg-surface p-4 shadow-xl">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (target == null) return;
              await save.mutateAsync(undefined);
              setOpen(false);
            }}
          >
            <Field label={`${a.isLiability ? "Amount owed" : a.holdingsValue ? "Cash balance" : "Current balance"} in ${a.currency}`} hint={a.holdingsValue ? "Holdings are valued from trades — enter uninvested cash only." : "Check your banking app and type what it shows."}>
              <Input autoFocus inputMode="decimal" value={val} onChange={(e) => setVal(e.target.value)} className="num" />
            </Field>
            <div className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
              {diff == null ? "Enter a number" : diff === 0 ? "Matches what FinManager has — nothing to change." : (
                <>
                  Will add an adjustment of <Money cents={diff} currency={a.currency} sign tone="auto" className="font-semibold" />
                </>
              )}
            </div>
            <Button className="mt-3 w-full" variant="primary" disabled={target == null || diff === 0} loading={save.isPending}>
              Update balance
            </Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const TYPES = Object.keys(ACCOUNT_TYPE_LABEL) as AccountType[];
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);
const COLORS = ["#6366f1", "#ef4444", "#3b82f6", "#10b981", "#f59e0b", "#e11d48", "#0ea5e9", "#a855f7", "#64748b"];

function AccountForm({ account, onDone }: { account?: Account; onDone: () => void }) {
  const base = useMeta().data?.baseCurrency ?? "SGD";
  const [name, setName] = useState(account?.name ?? "");
  const [institution, setInstitution] = useState(account?.institution ?? "");
  const [type, setType] = useState<AccountType>(account?.type ?? "checking");
  const [currency, setCurrency] = useState(account?.currency ?? base);
  const [balance, setBalance] = useState("");
  const [color, setColor] = useState(account?.color ?? COLORS[0]);
  const [statementDay, setStatementDay] = useState(account?.statement_day ? String(account.statement_day) : "");
  const [dueDay, setDueDay] = useState(account?.due_day ? String(account.due_day) : "");
  const [limit, setLimit] = useState(account?.credit_limit ? String(account.credit_limit / 100) : "");
  const cardFields =
    type === "credit_card" ? { statementDay: Number(statementDay) || null, dueDay: Number(dueDay) || null, creditLimit: parseMoneyInput(limit) ?? 0 } : {};
  const save = useAction(
    () =>
      account
        ? patch(`/accounts/${account.id}`, { name, institution, type, color, ...cardFields })
        : post("/accounts", { name, institution, type, currency, openingBalance: parseMoneyInput(balance) ?? 0, color, ...cardFields }),
    { success: account ? "Account updated" : `Added ${name}` },
  );
  const archive = useAction(() => del<{ archived: boolean }>(`/accounts/${account!.id}`), { success: (r) => (r.archived ? "Archived (history kept)" : "Deleted") });
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync(undefined);
        onDone();
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name">
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Multiplier" required />
        </Field>
        <Field label="Institution">
          <Input value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="e.g. DBS" />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type">
          <Select value={type} onChange={(e) => setType(e.target.value as AccountType)}>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {ACCOUNT_TYPE_LABEL[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Currency">
          <Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase().slice(0, 3))} disabled={!!account} />
        </Field>
      </div>
      {type === "credit_card" && (
        <div className="grid grid-cols-3 gap-3">
          <Field label="New cycle starts on" hint={statementDay ? `Cycle runs ${ordinal(Number(statementDay))} → ${Number(statementDay) <= 1 ? "end of month" : `${ordinal(Number(statementDay) - 1)} next month`}` : "Day after the statement date"}>
            <Select value={statementDay} onChange={(e) => setStatementDay(e.target.value)}>
              <option value="">—</option>
              {DAYS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Payment due day">
            <Select value={dueDay} onChange={(e) => setDueDay(e.target.value)}>
              <option value="">—</option>
              {DAYS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Credit limit">
            <Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="optional" className="num" />
          </Field>
        </div>
      )}
      {!account && type !== "fixed_income" && (
        <Field label={type === "credit_card" || type === "loan" ? "Amount currently owed" : type === "brokerage" ? "Uninvested cash" : "Current balance"} hint={type === "brokerage" ? "Log your holdings as trades on the Portfolio page." : undefined}>
          <Input inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00" className="num" />
        </Field>
      )}
      {type === "fixed_income" && <p className="text-xs text-subtle">Holds T-bills, fixed deposits or SSBs. Add each one on the Portfolio page — the purchase, interest and payout are booked for you.</p>}
      <Field label="Colour">
        <div className="flex gap-2">
          {COLORS.map((c) => (
            <button type="button" key={c} onClick={() => setColor(c)} aria-label={`Colour ${c}`} className={cx("size-7 rounded-full ring-offset-2 ring-offset-surface", color === c && "ring-2 ring-fg")} style={{ background: c }} />
          ))}
        </div>
      </Field>
      <div className="flex items-center gap-2 border-t border-border pt-4">
        {account && (
          <Button
            type="button"
            variant="danger"
            onClick={async () => {
              if (!confirm(`Archive ${account.name}? It disappears from totals but its history is kept.`)) return;
              await archive.mutateAsync(undefined);
              onDone();
            }}
          >
            <Archive className="size-4" /> Archive
          </Button>
        )}
        <Button type="submit" variant="primary" className="ml-auto" loading={save.isPending} disabled={!name || currency.length !== 3}>
          {account ? "Save" : "Add account"}
        </Button>
      </div>
    </form>
  );
}
