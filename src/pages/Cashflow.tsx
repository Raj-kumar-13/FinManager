import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ChevronLeft, ChevronRight, Plus, Search, X } from "lucide-react";
import type { Account, AnalyticsCategory, AnalyticsMonth, CardSummary, Transaction } from "@/lib/api";
import type { CardCashback } from "@/lib/cashbackTypes";
import { useAccounts, useAnalytics, useCards, useCategories, useTransactions } from "@/lib/queries";
import { useAllCashback } from "@/components/CashbackPanel";
import { useUI } from "@/lib/store";
import { byYear, stackRow, stackSeries, sumCategories } from "@/lib/analytics";
import { baseCurrency, localToday, monthLabel, money, ordinal, pct, shiftMonth } from "@/lib/format";
import { Button, Card, CardHeader, Chip, DeltaBadge, Input, Modal, Money, Segmented, Skeleton, cx } from "@/components/ui";
import { BalanceLine, IncomeSpendBars, StackedSpendBars } from "@/components/charts";
import { SpendingBreakdown } from "@/components/SpendingBreakdown";
import { Ledger, TxEditor } from "@/components/Ledger";
import { CashCalendar } from "@/components/CashCalendar";

function CalendarView({ accountId }: { accountId?: number }) {
  const { month } = useUI();
  const categories = useCategories().data ?? [];
  const [editing, setEditing] = useState<Transaction | null>(null);
  return (
    <>
      <CashCalendar month={month} categories={categories} onEdit={setEditing} accountId={accountId} />
      <Modal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title="Edit transaction">
        {editing && <TxEditor tx={editing} onClose={() => setEditing(null)} />}
      </Modal>
    </>
  );
}

type View = "transactions" | "calendar" | "monthly" | "yearly";
type Filter = "all" | "expense" | "income" | "transfer" | "uncategorized" | "email" | "investing";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const emptyMonth = (month: string): AnalyticsMonth => ({ month, income: 0, spent: 0, spend: {}, earn: {}, spendSub: {}, earnSub: {} });

export default function Cashflow() {
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") as View) || "transactions";
  const setView = (v: View) => {
    const next = new URLSearchParams(params);
    if (v === "transactions") next.delete("view");
    else next.set("view", v);
    setParams(next, { replace: true });
  };
  // ?account=ID — everything on one account or card (opened by tapping it on Net Worth).
  const accountId = Number(params.get("account")) || undefined;
  const account = useAccounts().data?.find((a) => a.id === accountId);
  const clearAccount = () => {
    const next = new URLSearchParams(params);
    next.delete("account");
    setParams(next, { replace: true });
  };
  const analytics = useAnalytics(accountId);
  const months = analytics.data?.months ?? [];
  const categories = analytics.data?.categories ?? [];
  // Income categories get colour slots by their own ranking (spending slots are ranked by spend).
  const incomeCats = useMemo(() => {
    const totals = sumCategories(months, "earn");
    const ranked = Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([k]) => k);
    return categories.map((c) => ({ ...c, slot: ranked.indexOf(c.id) >= 0 && ranked.indexOf(c.id) < 7 ? ranked.indexOf(c.id) + 1 : 8 }));
  }, [months, categories]);

  return (
    <div className="space-y-4 md:space-y-5">
      <Segmented
        className="w-full sm:w-auto [&>button]:flex-1 sm:[&>button]:flex-none"
        value={view}
        onChange={setView}
        options={[
          { value: "transactions", label: "Transactions" },
          { value: "calendar", label: "Calendar" },
          { value: "monthly", label: "Monthly" },
          { value: "yearly", label: "Yearly" },
        ]}
      />
      {accountId && (
        <div className="flex items-center gap-3 rounded-2xl border border-accent/40 bg-accent/8 px-4 py-2.5 text-sm">
          <span className="size-2.5 shrink-0 rounded-full" style={{ background: account?.color ?? "var(--color-accent)" }} />
          <span className="min-w-0 flex-1 truncate">
            Only <span className="font-semibold">{account?.name ?? "this account"}</span>
            {account?.institution ? <span className="text-muted"> · {account.institution}</span> : null}
            <span className="hidden text-muted sm:inline">
              {account?.type === "brokerage" ? " — deposits, withdrawals and cash activity" : " — all income and spending on it"}
            </span>
          </span>
          <Link to="/networth" className="hidden text-xs font-medium text-accent-fg hover:underline sm:inline">
            Accounts
          </Link>
          <Button size="sm" variant="ghost" onClick={clearAccount} aria-label="Show all accounts">
            <X className="size-3.5" /> All accounts
          </Button>
        </div>
      )}
      {view === "transactions" && <TransactionsView key={accountId ?? "all"} accountId={accountId} months={months} categories={categories} incomeCats={incomeCats} loading={analytics.isLoading} />}
      {view === "calendar" && <CalendarView accountId={accountId} />}
      {view === "monthly" && (
        <MonthlyView months={months} categories={categories} incomeCats={incomeCats} loading={analytics.isLoading} balances={analytics.data?.balances} account={account} firstMonth={analytics.data?.firstMonth} />
      )}
      {view === "yearly" && <YearlyView months={months} categories={categories} incomeCats={incomeCats} loading={analytics.isLoading} account={account} firstMonth={analytics.data?.firstMonth} />}
    </div>
  );
}

interface ViewProps {
  months: AnalyticsMonth[];
  categories: AnalyticsCategory[];
  incomeCats: AnalyticsCategory[];
  loading: boolean;
}

function Stat({ label, value, sub, highlight, className, badge }: { label: string; value: React.ReactNode; sub?: React.ReactNode; highlight?: boolean; className?: string; badge?: React.ReactNode }) {
  return (
    <Card className={cx("p-4", highlight && "border-accent/40 bg-gradient-to-br from-accent/10 to-surface", className)}>
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted">
        <span className="truncate">{label}</span>
        {badge}
      </div>
      <div className="mt-2 text-xl font-semibold tracking-tight sm:text-2xl">{value}</div>
      {sub && <div className="mt-1 truncate text-[11px] text-subtle">{sub}</div>}
    </Card>
  );
}

function PeriodStats({ cur, prev, prevLabel, days }: { cur: AnalyticsMonth; prev?: AnalyticsMonth; prevLabel: string; days: number }) {
  const invested = cur.invested ?? 0;
  const kept = cur.income - cur.spent - invested;
  const vs = (value: number, before: number, invert?: boolean) => (prev ? <DeltaBadge value={value} prev={before} invert={invert} /> : undefined);
  return (
    <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
      <Stat label="Income" badge={vs(cur.income, prev?.income ?? 0)} value={<Money cents={cur.income} tone="pos" />} sub={prev ? <>{prevLabel}: <Money cents={prev.income} /></> : undefined} />
      <Stat
        label="Spending"
        badge={vs(cur.spent, prev?.spent ?? 0, true)}
        value={<Money cents={cur.spent} />}
        sub={prev ? <>{prevLabel}: <Money cents={prev.spent} /></> : "Card purchases count when made; bill payments aren't counted again"}
      />
      <Stat
        label={invested >= 0 ? "Invested" : "Taken out of investments"}
        badge={vs(invested, prev?.invested ?? 0)}
        value={<Money cents={invested} sign={invested < 0} />}
        sub={prev ? <>{prevLabel}: <Money cents={prev.invested ?? 0} /></> : "Moved into brokerages & investing categories"}
      />
      <Stat
        label={kept >= 0 ? "Savings" : "Drawn from savings"}
        highlight
        value={<Money cents={Math.abs(kept)} tone={kept >= 0 ? "pos" : "neg"} />}
        sub={
          cur.income > 0
            ? `${pct(kept / cur.income, { decimals: 0 })} of income left as cash`
            : "After spending & investing"
        }
      />
      <Stat className="col-span-2 lg:col-span-1" label="Average spend / day" value={<Money cents={days ? Math.round(cur.spent / days) : 0} />} sub={`over ${days} day${days === 1 ? "" : "s"}`} />
    </section>
  );
}

// ── One account / card ────────────────────────────────────────────────────
const pad2 = (n: number) => String(n).padStart(2, "0");
const daysIn = (m: string) => new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
const onDay = (m: string, d: number) => `${m}-${pad2(Math.min(d, daysIn(m)))}`;
const shortDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-SG", { day: "numeric", month: "short" });

/**
 * Billing cycle for a card whose new cycle starts on `startDay` (7 → 7 Nov – 6 Dec): the cycle containing
 * today for the current month, otherwise the one containing the month's last day.
 */
function cycleFor(startDay: number, month: string, today: string) {
  const ref = month === today.slice(0, 7) ? today : onDay(month, 31);
  // Same rule as the server (cards.ts): the statement closes the day before `startDay`, clamped to the
  // month's last day; the next cycle starts the day after a close.
  const closeDay = startDay <= 1 ? 31 : startDay - 1;
  const m = ref.slice(0, 7);
  const closeThis = onDay(m, closeDay);
  const to = ref <= closeThis ? closeThis : onDay(shiftMonth(m, 1), closeDay);
  const prevClose = onDay(shiftMonth(to.slice(0, 7), -1), closeDay);
  const from = new Date(Date.parse(`${prevClose}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

/** Totals for everything on one account in a period — transfers included, since they move its balance. */
function accountTotals(rows: Transaction[], cats: { id: number; parent_id: number | null }[], includeTransfersInFlow = false) {
  const parentOf = new Map(cats.map((c) => [c.id, c.parent_id]));
  const m: AnalyticsMonth = { month: "", income: 0, spent: 0, spend: {}, earn: {}, spendSub: {}, earnSub: {} };
  let moneyIn = 0,
    moneyOut = 0,
    transfersIn = 0,
    transfersOut = 0,
    paymentsIn = 0,
    purchases = 0;
  const add = (o: Record<string, number>, k: string, v: number) => (o[k] = (o[k] ?? 0) + v);
  for (const t of rows) {
    if (t.amount >= 0) moneyIn += t.amount;
    else moneyOut -= t.amount;
    if (t.kind === "transfer" || t.kind === "adjustment") {
      if (t.amount >= 0) transfersIn += t.amount;
      else transfersOut -= t.amount;
      if (t.kind === "transfer" && t.amount >= 0) paymentsIn += t.amount;
      if (t.kind === "transfer" && includeTransfersInFlow) {
        if (t.amount >= 0) {
          m.income += t.amount;
          add(m.earn, "transfer_in", t.amount);
          add(m.earnSub, "transfer_in", t.amount);
        } else {
          m.spent -= t.amount;
          add(m.spend, "transfer_out", -t.amount);
          add(m.spendSub, "transfer_out", -t.amount);
        }
      }
      continue;
    }
    const leaf = String(t.category_id ?? "none");
    const top = t.category_id && parentOf.get(t.category_id) ? String(parentOf.get(t.category_id)) : leaf;
    if (t.kind === "income") {
      m.income += t.amount;
      add(m.earn, top, t.amount);
      add(m.earnSub, leaf, t.amount);
    } else {
      m.spent -= t.amount;
      if (t.amount < 0) purchases++;
      add(m.spend, top, -t.amount);
      add(m.spendSub, leaf, -t.amount);
    }
  }
  return { m, moneyIn, moneyOut, transfersIn, transfersOut, paymentsIn, purchases, net: moneyIn - moneyOut };
}

function AccountStats({
  t,
  isCard,
  account,
  card,
  cashback,
  month,
  cycle,
}: {
  t: ReturnType<typeof accountTotals>;
  isCard: boolean;
  account?: Account;
  card?: CardSummary;
  cashback?: CardCashback;
  month: string;
  cycle: { from: string; to: string } | null;
}) {
  const currency = account?.currency;
  const owed = Math.max(0, -(account?.cashBalance ?? 0));
  const cardSub =
    card?.configured && card.lastStatement.status === "paid"
      ? "Last statement paid"
      : card?.configured && card.lastStatement.due > 0
        ? `Due ${shortDate(card.lastStatement.dueDate)} · ${money(card.lastStatement.due, { currency })}`
        : account?.credit_limit
          ? `${pct(owed / account.credit_limit, { decimals: 0 })} of ${money(account.credit_limit, { currency, decimals: 0 })} limit`
          : "Current card balance";
  const cbPeriods = cashback?.rules ? [cashback.current, ...cashback.history].filter((p): p is NonNullable<typeof p> => !!p) : [];
  const cbPeriod =
    (cycle ? cbPeriods.find((p) => p.to === cycle.to || (p.from <= cycle.to && p.to >= cycle.from)) : undefined) ??
    cbPeriods.find((p) => p.from.slice(0, 7) <= month && p.to.slice(0, 7) >= month) ??
    cashback?.current ??
    null;
  const cbSub = !cashback?.rules
    ? "Set up cashback on Net Worth"
    : !cbPeriod
      ? "Outside tracked periods"
      : `${cbPeriod.label}${cashback.period === "quarter" ? " · quarterly est." : cbPeriod.cap != null ? ` · cap ${money(cbPeriod.cap, { currency, decimals: 0 })}` : ""}`;
  return (
    <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {isCard ? (
        <>
          <Stat label="Spent" value={<Money cents={t.m.spent} currency={currency} />} sub="Purchases less refunds" />
          <Stat label="Payments" value={<Money cents={t.paymentsIn} currency={currency} tone="pos" />} sub="Bills paid to the card" />
          <Stat label="Balance owed" highlight value={<Money cents={owed} currency={currency} tone={owed > 0 ? "neg" : "pos"} />} sub={cardSub} />
          {cbPeriod?.received != null ? (
            <Stat
              label="Cashback received"
              value={<Money cents={cbPeriod.received} currency={currency} tone={cbPeriod.received > 0 ? "pos" : "muted"} />}
              sub={`${cbPeriod.label} · estimated ${money(cbPeriod.cashback, { currency })}`}
            />
          ) : (
            <Stat
              label="Estd. cashback"
              value={cbPeriod ? <Money cents={cbPeriod.cashback} currency={currency} tone={cbPeriod.cashback > 0 ? "pos" : "muted"} /> : <span className="text-muted">—</span>}
              sub={cbSub}
            />
          )}
        </>
      ) : (
        <>
          <Stat label="Money in" value={<Money cents={t.moneyIn} currency={currency} tone="pos" />} sub={`${money(t.m.income - (t.m.earn.transfer_in ?? 0), { decimals: 0, currency })} income · ${money(t.transfersIn, { decimals: 0, currency })} transfers`} />
          <Stat label="Money out" value={<Money cents={t.moneyOut} currency={currency} />} sub={`${money(t.m.spent - (t.m.spend.transfer_out ?? 0), { decimals: 0, currency })} spent · ${money(t.transfersOut, { decimals: 0, currency })} transfers`} />
          <Stat label="Net change" highlight value={<Money cents={t.net} currency={currency} sign tone="auto" />} sub="Everything in minus everything out" />
          <Stat label={account?.type === "brokerage" ? "Deposits" : "Spent"} value={<Money cents={account?.type === "brokerage" ? t.transfersIn : t.m.spent} currency={currency} />} sub={account?.type === "brokerage" ? "Transfers into this account" : "Expenses on this account"} />
        </>
      )}
    </section>
  );
}

// ── Transactions (default) ────────────────────────────────────────────────
function TransactionsView({ months, categories, incomeCats, loading, accountId }: ViewProps & { accountId?: number }) {
  const { month, openQuickAdd } = useUI();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [debounced, setDebounced] = useState(search);
  const [filter, setFilter] = useState<Filter>("all");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [mode, setMode] = useState<"spend" | "earn">("spend");
  const [editing, setEditing] = useState<Transaction | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 250);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    const q = params.get("q");
    if (q) {
      // Arriving from the command palette while already on this view: apply the search, then tidy the URL.
      setSearch(q);
      setDebounced(q);
      const next = new URLSearchParams(params);
      next.delete("q");
      setParams(next, { replace: true });
    }
  }, [params, setParams]);
  useEffect(() => setCategoryId(null), [month]);

  // One account: cards follow their billing cycle (the one closing in the chosen month), others the month.
  const account = useAccounts().data?.find((a) => a.id === accountId);
  const isCard = account?.type === "credit_card";
  const card = useCards().data?.find((c) => c.id === accountId);
  const cashback = useAllCashback().data?.find((c) => c.cardId === accountId);
  const cycle = isCard && account?.statement_day ? cycleFor(account.statement_day, month, localToday()) : null;
  const period = debounced ? {} : cycle ? { from: cycle.from, to: cycle.to } : { month };
  const scopedRows = useTransactions({ accountId, ...(cycle ? { from: cycle.from, to: cycle.to } : { month }), limit: 2000 }, !!accountId);
  const catsQ = useCategories();
  const allCats = useMemo(() => catsQ.data ?? [], [catsQ.data]);
  const acct = useMemo(() => (accountId ? accountTotals(scopedRows.data ?? [], allCats, account?.type === "brokerage") : null), [accountId, scopedRows.data, allCats, account?.type]);

  const foreign = !!account && account.currency !== baseCurrency();
  const isTransferSlice = categoryId === "transfer_in" || categoryId === "transfer_out";
  const txs = useTransactions({
    ...period, // searching spans all time
    q: debounced,
    categoryId: categoryId && categoryId !== "none" && !isTransferSlice ? categoryId : undefined,
    uncategorized: categoryId === "none" || filter === "uncategorized" ? 1 : undefined,
    kind: isTransferSlice ? "transfer" : filter === "expense" || filter === "income" || filter === "transfer" ? filter : undefined,
    source: filter === "email" ? "email" : undefined,
    accountId,
    // "All" / "Transfers" list everything, investing included; Expenses / Income / Uncategorized keep
    // brokerage activity out, matching the totals above (investing isn't spending).
    flow: filter === "expense" || filter === "income" || filter === "uncategorized" || categoryId ? 1 : undefined,
    investing: filter === "investing" ? 1 : undefined,
  });
  const ledgerTxs = useMemo(
    () =>
      isTransferSlice && txs.data
        ? txs.data.filter((t) => (categoryId === "transfer_in" ? t.amount >= 0 : t.amount < 0))
        : txs.data,
    [isTransferSlice, txs.data, categoryId],
  );
  const uncategorizedCount = useTransactions({ ...(cycle ? { from: cycle.from, to: cycle.to } : { month }), uncategorized: 1, accountId, flow: 1, limit: 2000 }).data?.length ?? 0;

  const cur = acct?.m ?? months.find((m) => m.month === month) ?? emptyMonth(month);
  const periodLabel = cycle ? `Cycle ${shortDate(cycle.from)} – ${shortDate(cycle.to)}` : monthLabel(month, true);
  const today = localToday();
  const daysInMonth = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const inProgress = month === today.slice(0, 7);
  const days = inProgress ? Number(today.slice(8, 10)) : daysInMonth;
  // A month still in progress is compared with earlier months *up to the same day* — otherwise a week
  // of spending looks like a huge drop against full months.
  const sameDay = inProgress && !cycle && days < daysInMonth ? days : undefined;
  const toDate = useAnalytics(accountId, sameDay, !!sameDay);
  const compareMonths = sameDay ? toDate.data?.months : months;
  const compareBy = useMemo(() => new Map((compareMonths ?? []).map((m) => [m.month, m])), [compareMonths]);
  const prevMonth = shiftMonth(month, -1);
  const prev = acct || !compareMonths || !months.some((m) => m.month === prevMonth) ? undefined : (compareBy.get(prevMonth) ?? emptyMonth(prevMonth));
  const prevLabel = sameDay ? `By ${ordinal(sameDay)} last month` : "Last month";
  // "Usual" = average of the previous 6 months (that have any data), per category.
  const average = useMemo(() => {
    if (!compareMonths) return undefined;
    const prior = months.filter((m) => m.month < month && m.month >= shiftMonth(month, -6)).map((m) => compareBy.get(m.month) ?? emptyMonth(m.month));
    if (!prior.length) return undefined;
    const sum = sumCategories(prior, mode);
    return Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, v / prior.length]));
  }, [months, compareMonths, compareBy, month, mode]);
  const selectedName = categoryId
    ? categoryId === "transfer_in"
      ? "Deposits"
      : categoryId === "transfer_out"
        ? "Withdrawals"
        : (categories.find((c) => c.id === categoryId)?.name ?? "Category")
    : null;

  return (
    <>
      {cycle && (
        <p className="-mt-1 text-xs text-muted">
          Billing cycle <span className="font-medium text-fg">{shortDate(cycle.from)} – {shortDate(cycle.to)}</span> · use the month arrows to move between cycles
        </p>
      )}
      {acct ? (
        scopedRows.isLoading ? <Skeleton className="h-28 rounded-2xl" /> : <AccountStats t={acct} isCard={isCard} account={account} card={card} cashback={cashback} month={month} cycle={cycle} />
      ) : loading ? (
        <Skeleton className="h-28 rounded-2xl" />
      ) : (
        <PeriodStats cur={cur} prev={prev} prevLabel={prevLabel} days={days} />
      )}
      <div className="grid items-start gap-4 md:gap-5 lg:grid-cols-[400px_1fr]">
        <Card className="lg:sticky lg:top-20">
          <CardHeader
            title={mode === "spend" ? "Where it went" : "Where it came from"}
            subtitle={`${periodLabel}${sameDay ? ` · vs usual by the ${ordinal(sameDay)}` : ""} · click a slice to filter`}
            action={
              <Segmented
                size="sm"
                value={mode}
                onChange={(m) => {
                  setMode(m);
                  setCategoryId(null);
                }}
                options={[
                  { value: "spend", label: "Spending" },
                  { value: "earn", label: "Income" },
                ]}
              />
            }
          />
          <div className="px-4 pb-4">
            {loading ? (
              <Skeleton className="h-72" />
            ) : (
              <SpendingBreakdown
                totals={mode === "spend" ? cur.spend : cur.earn}
                subTotals={mode === "spend" ? cur.spendSub : cur.earnSub}
                categories={mode === "spend" ? categories : incomeCats}
                selected={categoryId}
                onSelect={setCategoryId}
                // "Usual" is per calendar month in base currency — not comparable with a card's billing cycle
                // or an account shown in its own currency.
                average={foreign || cycle ? undefined : average}
                averageLabel="usual"
                currency={account?.currency}
                centerLabel={mode === "spend" ? "Spent" : "Earned"}
                emptyText={mode === "spend" ? "No spending this month yet." : "No income this month yet."}
                positiveIsGood={mode === "earn"}
              />
            )}
          </div>
        </Card>

        <Card className="min-w-0">
          <div className="space-y-3 border-b border-border p-4">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search merchant, note or category (all months)" className="pl-9" />
              </div>
              <Button variant="primary" onClick={() => openQuickAdd({ tab: "expense", accountId })}>
                <Plus className="size-4" />
                <span className="hidden sm:inline">Add</span>
              </Button>
            </div>
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
              {(
                [
                  ["all", "All"],
                  ["expense", "Expenses"],
                  ["income", "Income"],
                  ["transfer", "Transfers"],
                  ["uncategorized", "Uncategorized"],
                  ["email", "From email"],
                  ...(accountId ? [] : [["investing", "Investing"]]),
                ] as [Filter, string][]
              ).map(([v, l]) => (
                <Chip key={v} active={filter === v} onClick={() => setFilter(v)} count={v === "uncategorized" ? uncategorizedCount : undefined} tone="warn">
                  {l}
                </Chip>
              ))}
              {selectedName && (
                <Chip active onClick={() => setCategoryId(null)}>
                  {selectedName} <X className="size-3" />
                </Chip>
              )}
            </div>
          </div>
          <Ledger
            txs={ledgerTxs}
            loading={txs.isLoading}
            categories={allCats}
            onEdit={setEditing}
            searching={!!debounced}
            netAll={!!accountId}
            onAdd={(date) => openQuickAdd({ date, accountId })}
          />
        </Card>
      </div>
      <Modal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title="Edit transaction">
        {editing && <TxEditor tx={editing} onClose={() => setEditing(null)} />}
      </Modal>
    </>
  );
}

// ── Monthly ───────────────────────────────────────────────────────────────
function YearNav({ year, setYear, min, max }: { year: number; setYear: (y: number) => void; min: number; max: number }) {
  return (
    <div className="inline-flex items-center rounded-lg border border-border bg-surface-2">
      <button className="grid size-8 place-items-center text-muted hover:text-fg disabled:opacity-30" disabled={year <= min} onClick={() => setYear(year - 1)} aria-label="Previous year">
        <ChevronLeft className="size-4" />
      </button>
      <span className="num w-14 text-center text-sm font-medium">{year}</span>
      <button className="grid size-8 place-items-center text-muted hover:text-fg disabled:opacity-30" disabled={year >= max} onClick={() => setYear(year + 1)} aria-label="Next year">
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}

function MonthlyView({
  months,
  categories,
  incomeCats,
  loading,
  balances,
  account,
  firstMonth,
}: ViewProps & { balances?: { month: string; balance: number }[]; account?: Account; firstMonth?: string | null }) {
  const { month, setMonth } = useUI();
  const today = localToday();
  const thisYear = Number(today.slice(0, 4));
  // From the first ledger row (even an opening deposit or reconciliation), not just the first income / spending.
  const minYear = Math.min(months.length ? Number(months[0].month.slice(0, 4)) : thisYear, firstMonth ? Number(firstMonth.slice(0, 4)) : thisYear);
  const [year, setYear] = useState(Number(month.slice(0, 4)));
  // Follow the month picked in the top bar (the year arrows here only browse).
  useEffect(() => setYear(Number(month.slice(0, 4))), [month]);
  const [mode, setMode] = useState<"spend" | "earn">("spend");
  const isBroker = account?.type === "brokerage";
  const byMonth = new Map(months.map((m) => [m.month, m]));
  const balByMonth = new Map((balances ?? []).map((b) => [b.month, b.balance]));
  const yearMonths = MONTHS.map((_, i) => `${year}-${String(i + 1).padStart(2, "0")}`).filter((m) => m <= today.slice(0, 7));
  const rows = yearMonths.map((m) => byMonth.get(m) ?? emptyMonth(m));
  const balPoints = yearMonths
    .filter((m) => balByMonth.has(m))
    .map((m) => ({ key: m, label: MONTHS[Number(m.slice(5, 7)) - 1], balance: balByMonth.get(m)! }));
  const balChange = balPoints.length > 1 ? balPoints[balPoints.length - 1].balance - balPoints[0].balance : null;
  const selected = month.startsWith(String(year)) ? month : yearMonths[yearMonths.length - 1];
  const sel = byMonth.get(selected) ?? emptyMonth(selected);
  const series = useMemo(() => stackSeries(categories), [categories]);
  const average = useMemo(() => {
    const prior = months.filter((m) => m.month < selected && m.month >= shiftMonth(selected, -12));
    if (!prior.length) return undefined;
    const sum = sumCategories(prior, mode);
    return Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, v / prior.length]));
  }, [months, selected, mode]);
  const totals = rows.reduce((t, r) => ({ income: t.income + r.income, spent: t.spent + r.spent, invested: t.invested + (r.invested ?? 0) }), { income: 0, spent: 0, invested: 0 });

  if (loading) return <Skeleton className="h-96 rounded-2xl" />;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <YearNav year={year} setYear={setYear} min={minYear} max={thisYear} />
        <span className="text-sm text-muted">
          {year}: <Money cents={totals.income} tone="pos" /> in · <Money cents={totals.spent} /> out
          {!account && (
            <>
              {" "}· <Money cents={totals.invested} /> invested · <Money cents={totals.income - totals.spent - totals.invested} sign tone="auto" /> saved
            </>
          )}
          {account && (
            <>
              {" "}· <Money cents={totals.income - totals.spent} sign tone="auto" /> net
            </>
          )}
        </span>
      </div>

      <div className="grid gap-4 md:gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader title={isBroker ? "Deposits vs withdrawals" : "Income vs spending"} subtitle="Click a month to see its breakdown" />
          <div className="px-3 pb-3">
            <IncomeSpendBars data={rows.map((r) => ({ key: r.month, label: MONTHS[Number(r.month.slice(5, 7)) - 1], income: r.income, spent: r.spent }))} selected={selected} onSelect={(k) => k && setMonth(k)} />
          </div>
        </Card>
        <Card>
          <CardHeader title={isBroker ? "Outflows by category" : "Spending by category"} subtitle="Top categories; the rest grouped as Other" />
          <div className="px-3 pb-3">
            <StackedSpendBars
              data={rows.map((r) => ({ key: r.month, label: MONTHS[Number(r.month.slice(5, 7)) - 1], ...stackRow(r.spend, categories) }))}
              series={series}
              selected={selected}
              onSelect={(k) => k && setMonth(k)}
            />
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader
          title={account ? `${account.name} balance` : "Bank & cash balance"}
          subtitle={
            balChange != null ? (
              <span>
                <Money cents={balChange} sign tone="auto" /> across {year} · {account ? "month-end balance" : "checking, savings & cash at month-end"}
              </span>
            ) : account ? (
              "Month-end balance"
            ) : (
              "Money across checking, savings & cash at month-end"
            )
          }
        />
        <div className="px-3 pb-3">
          <BalanceLine data={balPoints} label={account ? `${account.name} balance` : "Bank & cash balance"} />
        </div>
      </Card>

      <Card>
        <CardHeader
          title={`${monthLabel(selected, true)} breakdown`}
          subtitle={`Compared with your average over the previous 12 months`}
          action={
            <Segmented
              size="sm"
              value={mode}
              onChange={setMode}
              options={[
                { value: "spend", label: isBroker ? "Outflows" : "Spending" },
                { value: "earn", label: isBroker ? "Inflows" : "Income" },
              ]}
            />
          }
        />
        <div className="px-4 pb-5">
          <SpendingBreakdown totals={mode === "spend" ? sel.spend : sel.earn} subTotals={mode === "spend" ? sel.spendSub : sel.earnSub} categories={mode === "spend" ? categories : incomeCats} average={average} averageLabel="12-mo avg" centerLabel={mode === "spend" ? (isBroker ? "Out" : "Spent") : isBroker ? "In" : "Earned"} layout="side" positiveIsGood={mode === "earn"} />
        </div>
      </Card>

      <PeriodTable
        title={`Months of ${year}`}
        rows={[...rows].reverse().map((r) => ({ key: r.month, label: monthLabel(r.month, true), m: r }))}
        categories={categories}
        selected={selected}
        onSelect={setMonth}
        scoped={!!account}
        isBrokerage={account?.type === "brokerage"}
      />
    </>
  );
}

// ── Yearly ────────────────────────────────────────────────────────────────
function YearlyView({ months, categories, incomeCats, loading, account, firstMonth }: ViewProps & { account?: Account; firstMonth?: string | null }) {
  // Every year since the ledger starts — a year with only an opening balance shows as empty rather than missing.
  const years = useMemo(() => {
    const have = new Set(months.map((m) => m.month.slice(0, 4)));
    const pad: AnalyticsMonth[] = [];
    if (firstMonth) for (let y = Number(firstMonth.slice(0, 4)); y <= Number(localToday().slice(0, 4)); y++) if (!have.has(String(y))) pad.push(emptyMonth(`${y}-01`));
    return byYear([...months, ...pad].sort((a, b) => a.month.localeCompare(b.month)));
  }, [months, firstMonth]);
  const [selected, setSelected] = useState<string>(localToday().slice(0, 4));
  const [mode, setMode] = useState<"spend" | "earn">("spend");
  const series = useMemo(() => stackSeries(categories), [categories]);
  const sel = years.find((y) => y.month === selected) ?? years[years.length - 1];
  if (loading) return <Skeleton className="h-96 rounded-2xl" />;
  if (!sel) return <Card className="p-10 text-center text-sm text-muted">No transactions yet.</Card>;
  const isBroker = account?.type === "brokerage";
  const invested = sel.invested ?? 0;
  const kept = sel.income - sel.spent - invested;
  return (
    <>
      <div className="grid gap-4 md:gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader title={isBroker ? "Deposits vs withdrawals by year" : "Income vs spending by year"} subtitle={years.length === 1 ? "More bars appear as years go by" : "Click a year to see its breakdown"} />
          <div className="px-3 pb-3">
            <IncomeSpendBars data={years.map((y) => ({ key: y.month, label: y.month, income: y.income, spent: y.spent }))} selected={sel.month} onSelect={(k) => k && setSelected(k)} />
          </div>
        </Card>
        <Card>
          <CardHeader title={isBroker ? "Outflows by category" : "Spending by category"} subtitle="Per year" />
          <div className="px-3 pb-3">
            <StackedSpendBars data={years.map((y) => ({ key: y.month, label: y.month, ...stackRow(y.spend, categories) }))} series={series} selected={sel.month} onSelect={(k) => k && setSelected(k)} />
          </div>
        </Card>
      </div>
      <section className={cx("grid grid-cols-2 gap-3", account ? "lg:grid-cols-4" : "lg:grid-cols-5")}>
        <Stat label={`${isBroker ? "Money in" : "Income"} ${sel.month}`} value={<Money cents={sel.income} tone="pos" />} sub={`${sel.count} month${sel.count === 1 ? "" : "s"} of data`} />
        <Stat label={`${isBroker ? "Money out" : "Spending"} ${sel.month}`} value={<Money cents={sel.spent} />} />
        {!account && <Stat label={`Invested ${sel.month}`} value={<Money cents={invested} />} sub="Moved into brokerages & investing categories" />}
        {account ? (
          <Stat label="Net" highlight value={<Money cents={sel.income - sel.spent} sign tone="auto" />} sub={isBroker ? "Deposits minus withdrawals" : sel.income ? `${pct((sel.income - sel.spent) / sel.income, { decimals: 0 })} of income` : undefined} />
        ) : (
          <Stat
            label={kept >= 0 ? "Savings" : "Drawn from savings"}
            highlight
            value={<Money cents={Math.abs(kept)} tone={kept >= 0 ? "pos" : "neg"} />}
            sub={sel.income ? `${pct(kept / sel.income, { decimals: 0 })} of income left as cash` : undefined}
          />
        )}
        <Stat className={account ? undefined : "col-span-2 lg:col-span-1"} label={isBroker ? "Average out / month" : "Average spend / month"} value={<Money cents={Math.round(sel.spent / Math.max(1, sel.count))} />} />
      </section>
      <Card>
        <CardHeader
          title={`${sel.month} breakdown`}
          action={
            <Segmented
              size="sm"
              value={mode}
              onChange={setMode}
              options={[
                { value: "spend", label: isBroker ? "Outflows" : "Spending" },
                { value: "earn", label: isBroker ? "Inflows" : "Income" },
              ]}
            />
          }
        />
        <div className="px-4 pb-5">
          <SpendingBreakdown totals={mode === "spend" ? sel.spend : sel.earn} subTotals={mode === "spend" ? sel.spendSub : sel.earnSub} categories={mode === "spend" ? categories : incomeCats} centerLabel={mode === "spend" ? (isBroker ? "Out" : "Spent") : (isBroker ? "In" : "Earned")} layout="side" positiveIsGood={mode === "earn"} />
        </div>
      </Card>
      <PeriodTable title="All years" rows={[...years].reverse().map((y) => ({ key: y.month, label: y.month, m: y }))} categories={categories} selected={sel.month} onSelect={setSelected} scoped={!!account} isBrokerage={isBroker} />
    </>
  );
}

function PeriodTable({
  title,
  rows,
  categories,
  selected,
  onSelect,
  scoped = false,
  isBrokerage = false,
}: {
  title: string;
  rows: { key: string; label: string; m: AnalyticsMonth }[];
  categories: AnalyticsCategory[];
  selected: string;
  onSelect: (k: string) => void;
  scoped?: boolean;
  isBrokerage?: boolean;
}) {
  const names = new Map(categories.map((c) => [c.id, c.name]));
  return (
    <Card className="overflow-hidden">
      <CardHeader title={title} />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-y border-border text-right text-[11px] tracking-wide text-subtle uppercase">
              <th className="px-4 py-2 text-left font-medium">Period</th>
              <th className="px-3 py-2 font-medium">{isBrokerage ? "In / Deposits" : "Income"}</th>
              <th className="px-3 py-2 font-medium">{isBrokerage ? "Out / Withdrawals" : "Spending"}</th>
              {!scoped && <th className="px-3 py-2 font-medium">Invested</th>}
              <th className="px-3 py-2 font-medium">{scoped ? "Net" : "Savings"}</th>
              <th className="px-3 py-2 font-medium">Rate</th>
              <th className="px-4 py-2 text-left font-medium">Biggest category</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, label, m }) => {
              const top = Object.entries(m.spend).sort((a, b) => b[1] - a[1])[0];
              const invested = scoped ? 0 : (m.invested ?? 0);
              const kept = m.income - m.spent - invested;
              return (
                <tr
                  key={key}
                  onClick={() => onSelect(key)}
                  tabIndex={0}
                  aria-selected={selected === key}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget && (e.preventDefault(), onSelect(key))}
                  className={cx("cursor-pointer focus-visible:outline-2 focus-visible:outline-accent border-b border-border/60 text-right last:border-0 hover:bg-surface-2/70", selected === key && "bg-accent/8")}>
                  <td className="px-4 py-2 text-left font-medium">{label}</td>
                  <td className="px-3 py-2"><Money cents={m.income} decimals={0} tone={m.income ? "pos" : "muted"} /></td>
                  <td className="px-3 py-2"><Money cents={m.spent} decimals={0} /></td>
                  {!scoped && <td className="px-3 py-2"><Money cents={invested} decimals={0} tone={invested ? undefined : "muted"} /></td>}
                  <td className="px-3 py-2"><Money cents={kept} decimals={0} sign tone="auto" /></td>
                  <td className="num px-3 py-2 text-muted">{m.income > 0 ? pct(kept / m.income, { decimals: 0 }) : "—"}</td>
                  <td className="px-4 py-2 text-left text-xs text-muted">
                    {top ? (
                      <>
                        {names.get(top[0]) ?? "Uncategorized"} · <span data-private className="num">{money(top[1], { decimals: 0 })}</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
