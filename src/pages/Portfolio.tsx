import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowDownRight, ArrowUpRight, ChartLine, History, Pencil, Plus, RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { del, patch, post, type Holding, type InvestApp, type Trade, type Portfolio as PortfolioData } from "@/lib/api";
import { useAction, usePerformance, usePortfolio, useTrades } from "@/lib/queries";
import { useUI } from "@/lib/store";
import { baseCurrency, currencySymbol, moneyX, pct, priceX, qty, relTime, shortDate } from "@/lib/format";
import { Badge, Button, Card, CardHeader, Chip, EmptyState, Field, Input, Modal, Money, Segmented, Select, Skeleton, cx } from "@/components/ui";
import { PerformanceCalendar } from "@/components/PerformanceCalendar";
import { FixedIncomeCard } from "@/components/FixedIncome";
import { TradeForm } from "@/components/QuickAdd";
import { Donut, ValueVsCost, seriesColor } from "@/components/charts";

type View = "ticker" | "account" | "class";
const CLASS_LABEL: Record<string, string> = { equity: "Equity", etf: "ETF", bond: "Bond", reit: "REIT", crypto: "Crypto", commodity: "Commodity", cash: "Cash", other: "Other" };
const CLASSES = Object.keys(CLASS_LABEL);

export default function Portfolio() {
  const { openQuickAdd } = useUI();
  const q = usePortfolio();
  const [view, setView] = useState<View>("ticker");
  const [classFilter, setClassFilter] = useState<string | null>(null);
  const [opened, setDetail] = useState<Holding | null>(null);
  const [appFilter, setAppFilter] = useState<number | null>(null);
  const perf = usePerformance();
  const rebuild = useAction(() => post<{ days: number }>("/portfolio/rebuild-history"), { success: "History rebuilt from market prices" });
  const refresh = useAction(() => post<{ updated: string[]; failed: { symbol: string }[] }>("/prices/refresh"), {
    success: (r) => (r.failed.length ? `Updated ${r.updated.length}; ${r.failed.length} failed (${r.failed.map((f) => f.symbol).join(", ")})` : `Updated ${r.updated.length} prices & FX rates`),
  });

  const p = q.data;
  // Show the latest numbers for the open holding (editing a trade inside it refetches the portfolio).
  const detail = opened ? (p?.holdings.find((h) => h.accountId === opened.accountId && h.symbol === opened.symbol) ?? opened) : null;
  const byClass = useMemo(() => {
    const m = new Map<string, number>();
    for (const h of p?.holdings ?? []) m.set(CLASS_LABEL[h.assetClass] ?? h.assetClass, (m.get(CLASS_LABEL[h.assetClass] ?? h.assetClass) ?? 0) + h.valueBase);
    if (p && p.totals.cash > 0) m.set("Cash", (m.get("Cash") ?? 0) + p.totals.cash);
    return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  }, [p]);
  const holdings = (p?.holdings ?? []).filter((h) => !classFilter || (CLASS_LABEL[h.assetClass] ?? h.assetClass) === classFilter);

  const groups = useMemo(() => {
    if (view === "ticker") return [{ key: "all", label: "", rows: holdings }];
    const m = new Map<string, Holding[]>();
    for (const h of holdings) {
      const k = view === "account" ? `${h.institution || h.accountName}` : (CLASS_LABEL[h.assetClass] ?? h.assetClass);
      m.set(k, [...(m.get(k) ?? []), h]);
    }
    return [...m.entries()].map(([k, rows]) => ({ key: k, label: k, rows })).sort((a, b) => sum(b.rows) - sum(a.rows));
  }, [holdings, view]);

  if (q.isLoading || !p)
    return (
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-96 rounded-2xl" />
      </div>
    );

  const fxPairs = Object.entries(p.fx).filter(([c]) => c !== p.baseCurrency);
  const failed = p.lastRefresh?.failed ?? [];
  const t = p.totals;

  return (
    <div className="space-y-4 md:space-y-5">
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Card className="col-span-2 bg-gradient-to-br from-accent/12 to-surface p-4 lg:col-span-1">
          <div className="text-xs font-medium text-muted">Total value ({p.baseCurrency})</div>
          <Money explicit cents={t.value} className="mt-2 block text-2xl font-semibold tracking-tight" />
          <div className="mt-1 flex items-center gap-1 text-xs">
            <Change cents={p.summary.dayChange} pct={p.summary.dayChangePct} /> <span className="text-subtle">today</span>
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-muted">Invested capital</div>
          <Money explicit cents={t.deposits} className="mt-2 block text-xl font-semibold" />
          <div className="mt-1 text-[11px] text-subtle">Net deposits into your apps</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-muted">Total profit</div>
          <Money explicit cents={t.profit} sign tone="auto" className="mt-2 block text-xl font-semibold" />
          <div className="mt-1 text-xs">
            {t.profitPct != null ? <Change pct={t.profitPct} /> : <span className="text-subtle">—</span>} <span className="text-subtle">on deposits</span>
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-medium text-muted">Uninvested cash</div>
          <Money explicit cents={t.cash} className="mt-2 block text-xl font-semibold" />
          <div className="mt-1 text-[11px] text-subtle">{t.value ? `${pct(t.cash / t.value)} of value` : "—"}</div>
        </Card>
        <Card className="col-span-2 p-4 lg:col-span-1">
          <div className="flex items-center justify-between">
            <div className="text-xs font-medium text-muted">Live FX</div>
            <Button size="sm" variant="secondary" onClick={() => refresh.mutate(undefined)} loading={refresh.isPending} title="Refresh prices & FX now">
              {!refresh.isPending && <RefreshCw className="size-3" />} Refresh
            </Button>
          </div>
          <div className="mt-2 space-y-0.5">
            {fxPairs.length ? (
              fxPairs.map(([c, r]) => (
                <div key={c} className="num text-sm">
                  1 {c} = {r.toFixed(4)} {p.baseCurrency}
                </div>
              ))
            ) : (
              <div className="text-sm text-muted">Single currency</div>
            )}
          </div>
          <div className={cx("mt-1 flex items-center gap-1 text-[11px]", failed.length ? "text-warn-fg" : "text-subtle")}>
            {failed.length > 0 && <TriangleAlert className="size-3" />}
            Prices {relTime(p.pricesUpdatedAt)}
            {failed.length > 0 && ` · ${failed.length} failed`}
          </div>
        </Card>
      </section>

      <Card>
        <CardHeader
          title="Performance"
          subtitle="Profit & loss per day, month and year — deposits and withdrawals are excluded"
          action={
            <Button size="sm" variant="ghost" onClick={() => rebuild.mutate(undefined)} loading={rebuild.isPending} title={perf.data?.rebuiltAt ? `Last rebuilt ${relTime(perf.data.rebuiltAt)}` : "Recompute history from market prices"}>
              {!rebuild.isPending && <History className="size-3.5" />} Rebuild history
            </Button>
          }
        />
        <div className="px-4 pb-4 sm:px-5 sm:pb-5">{perf.isLoading ? <Skeleton className="h-72 rounded-xl" /> : <PerformanceCalendar days={perf.data?.days ?? []} />}</div>
      </Card>

      <section className="grid gap-4 md:gap-5 2xl:grid-cols-[1.7fr_1fr]">
        <Card className="overflow-hidden">
          <CardHeader title="By investment app" subtitle={`What you put in, what it's worth now, and what you made · all in ${currencySymbol(p.baseCurrency)} at today's FX rates`} />
          <AppsTable apps={p.apps} totals={t} onDeposit={(id) => openQuickAdd({ tab: "transfer", toAccountId: id })} />
        </Card>
        <Card>
          <CardHeader title="Where the profit came from" subtitle={appFilter == null ? "All apps" : p.apps.find((a) => a.accountId === appFilter)?.name} />
          <div className="px-5 pb-5">
            <ProfitBreakdown b={appFilter == null ? t : (p.apps.find((a) => a.accountId === appFilter) ?? t)} />
            {p.apps.length > 1 && (
              <div className="mt-4 flex flex-wrap gap-1.5">
                <Chip active={appFilter == null} onClick={() => setAppFilter(null)}>
                  All
                </Chip>
                {p.apps.map((a) => (
                  <Chip key={a.accountId} active={appFilter === a.accountId} onClick={() => setAppFilter(a.accountId)}>
                    {a.name}
                  </Chip>
                ))}
              </div>
            )}
          </div>
        </Card>
      </section>

      <FixedIncomeCard />

      <section className="grid gap-4 md:gap-5 xl:grid-cols-[1.1fr_1.5fr]">
        <Card>
          <CardHeader title="Allocation" subtitle={`${classFilter ? `Filtering holdings: ${classFilter}` : "Click a slice to filter holdings"} · in ${currencySymbol(p.baseCurrency)}`} />
          <div className="px-5 pb-5">{byClass.length ? <Donut data={byClass} selected={classFilter} onSelect={setClassFilter} centerLabel="Portfolio" /> : <EmptyChart />}</div>
        </Card>
        <Card>
          <CardHeader title="Value vs net deposits" subtitle={`The gap between the lines is your total profit · in ${currencySymbol(p.baseCurrency)}`} />
          <div className="px-3 pb-3">
            <ValueVsCost data={p.history} />
          </div>
        </Card>
      </section>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
          <h2 className="text-[13px] font-semibold tracking-wide text-muted uppercase">Holdings</h2>
          <Segmented
            size="sm"
            value={view}
            onChange={setView}
            options={[
              { value: "ticker", label: "By ticker" },
              { value: "account", label: "By account" },
              { value: "class", label: "By asset class" },
            ]}
          />
          {classFilter && (
            <button onClick={() => setClassFilter(null)} className="text-xs text-accent-fg hover:underline">
              Clear “{classFilter}” filter
            </button>
          )}
          <Button size="sm" variant="primary" className="ml-auto" onClick={() => openQuickAdd({ tab: "trade" })}>
            <Plus className="size-3.5" /> Log trade
          </Button>
        </div>
        {!holdings.length ? (
          <EmptyState icon={<ChartLine className="size-5" />} title="No holdings yet" action={<Button variant="primary" onClick={() => openQuickAdd({ tab: "trade" })}>Log your first buy</Button>}>
            Log buys and sells — cost basis, P&L and allocation are calculated for you. Prices update automatically.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] font-medium tracking-wide text-subtle uppercase">
                  <th className="px-4 py-2.5 font-medium">Holding</th>
                  <th className="px-3 py-2.5 font-medium">Broker</th>
                  <th className="px-3 py-2.5 text-right font-medium">Shares</th>
                  <th className="px-3 py-2.5 text-right font-medium" title="In the stock's own currency">Avg cost</th>
                  <th className="px-3 py-2.5 text-right font-medium" title="In the stock's own currency">Price</th>
                  <th className="px-3 py-2.5 text-right font-medium">Value ({currencySymbol(p.baseCurrency)})</th>
                  <th className="px-3 py-2.5 text-right font-medium">Unrealised ({currencySymbol(p.baseCurrency)})</th>
                  <th className="px-3 py-2.5 text-right font-medium" title="Unrealised + realised + dividends">Total return ({currencySymbol(p.baseCurrency)})</th>
                  <th className="w-36 px-3 py-2.5 font-medium">Weight</th>
                  <th className="px-3 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <GroupRows key={g.key} label={g.label} rows={g.rows} onOpen={setDetail} onTrade={(h) => openQuickAdd({ tab: "trade", symbol: h.symbol, accountId: h.accountId })} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={!!detail} onOpenChange={(o) => !o && setDetail(null)} title={detail ? `${detail.symbol} · ${detail.name}` : ""} description={detail ? `${detail.accountName} · ${detail.currency}` : undefined} wide>
        {detail && <HoldingDetail h={detail} onTrade={() => (setDetail(null), openQuickAdd({ tab: "trade", symbol: detail.symbol, accountId: detail.accountId }))} />}
      </Modal>
    </div>
  );
}

const sum = (rows: Holding[]) => rows.reduce((s, h) => s + h.valueBase, 0);

function Change({ cents, pct: p }: { cents?: number; pct: number }) {
  const up = p > 0,
    flat = Math.abs(p) < 0.00005;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cx("num inline-flex items-center gap-0.5 font-medium", flat ? "text-muted" : up ? "text-pos-fg" : "text-neg-fg")}>
      {!flat && <Icon className="size-3.5" />}
      {cents != null && <span data-private>{moneyX(cents, { sign: true })}</span>}
      {cents != null ? ` (${pct(p, { sign: true })})` : pct(p, { sign: true })}
    </span>
  );
}

function GroupRows({ label, rows, onOpen, onTrade }: { label: string; rows: Holding[]; onOpen: (h: Holding) => void; onTrade: (h: Holding) => void }) {
  const total = sum(rows);
  const pl = rows.reduce((s, h) => s + h.plBase, 0);
  const cost = rows.reduce((s, h) => s + h.costBase, 0);
  return (
    <>
      {label && (
        <tr className="bg-surface-2/60">
          <td colSpan={5} className="px-4 py-2 text-xs font-semibold">
            <span className="mr-2 inline-block size-2 rounded-sm align-middle" style={{ background: seriesColor(label) }} />
            {label}
          </td>
          <td className="px-3 py-2 text-right text-xs font-semibold">
            <Money explicit cents={total} />
          </td>
          <td className="px-3 py-2 text-right text-xs">
            <Money explicit cents={pl} sign tone="auto" /> <span className="num text-subtle">{pct(cost ? pl / cost : 0, { sign: true })}</span>
          </td>
          <td className="px-3 py-2 text-right text-xs">
            <Money explicit cents={rows.reduce((s, h) => s + h.plBase + h.realizedBase + h.dividendsBase, 0)} sign tone="auto" />
          </td>
          <td colSpan={2} />
        </tr>
      )}
      {rows.map((h) => {
        const day = h.prevClose ? (h.price - h.prevClose) / h.prevClose : null;
        return (
          <tr
            key={`${h.accountId}:${h.symbol}`}
            onClick={() => onOpen(h)}
            tabIndex={0}
            aria-label={`${h.symbol} — open details`}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget && (e.preventDefault(), onOpen(h))}
            className="group cursor-pointer focus-visible:outline-2 focus-visible:outline-accent border-b border-border/60 transition-colors last:border-0 hover:bg-surface-2/70">
            <td className="px-4 py-2.5">
              <div className="flex items-center gap-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-3 font-mono text-[10px] font-semibold text-muted">{h.symbol.replace(/\..*$/, "").slice(0, 4)}</span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-semibold">
                    {h.symbol}
                    {h.manualPrice && <Badge title="Price is set manually">manual</Badge>}
                  </div>
                  <div className="max-w-56 truncate text-xs text-subtle">{h.name}</div>
                </div>
              </div>
            </td>
            <td className="px-3 py-2.5 text-xs text-muted">{h.institution || h.accountName}</td>
            <td className="num px-3 py-2.5 text-right" data-private>
              {qty(h.quantity)}
            </td>
            <td className="num px-3 py-2.5 text-right text-muted">{priceX(h.avgCost, h.currency)}</td>
            <td className="px-3 py-2.5 text-right">
              <div className="num">{priceX(h.price, h.currency)}</div>
              {day != null && <div className={cx("num text-[11px]", day > 0 ? "text-pos-fg" : day < 0 ? "text-neg-fg" : "text-subtle")}>{pct(day, { sign: true, decimals: 2 })}</div>}
            </td>
            <td className="px-3 py-2.5 text-right font-medium">
              <Money explicit cents={h.valueBase} />
              {h.currency !== baseCurrency() && (
                <div className="num text-[11px] font-normal text-subtle" data-private title={`${h.currency} value before conversion`}>
                  {priceX(h.quantity * h.price, h.currency)}
                </div>
              )}
            </td>
            <td className="px-3 py-2.5 text-right">
              <Money explicit cents={h.plBase} sign tone="auto" />
              <div className={cx("num text-[11px]", h.plPct > 0 ? "text-pos-fg" : h.plPct < 0 ? "text-neg-fg" : "text-subtle")}>
                {h.plPct > 0 ? "▲" : h.plPct < 0 ? "▼" : ""} {pct(Math.abs(h.plPct))}
              </div>
            </td>
            <td className="px-3 py-2.5 text-right">
              <Money explicit cents={h.plBase + h.realizedBase + h.dividendsBase} sign tone="auto" />
              {(h.realizedBase !== 0 || h.dividendsBase !== 0) && (
                <div className="text-[11px] text-subtle" data-private>
                  {h.dividendsBase ? `${moneyX(h.dividendsBase, { compact: true })} div` : ""}
                  {h.dividendsBase && h.realizedBase ? " · " : ""}
                  {h.realizedBase ? `${moneyX(h.realizedBase, { compact: true, sign: true })} sold` : ""}
                </div>
              )}
            </td>
            <td className="px-3 py-2.5">
              <div className="flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, h.weight * 100)}%` }} />
                </div>
                <span className="num w-11 text-right text-xs text-muted">{pct(h.weight)}</span>
              </div>
            </td>
            <td className="px-3 py-2.5 text-right">
              <Button
                size="sm"
                variant="ghost"
                onClick={(e) => {
                  e.stopPropagation();
                  onTrade(h);
                }}
                className="opacity-70 group-hover:opacity-100"
              >
                Trade
              </Button>
            </td>
          </tr>
        );
      })}
    </>
  );
}

function HoldingDetail({ h, onTrade }: { h: Holding; onTrade: () => void }) {
  const trades = useTrades(h.symbol).data?.filter((t) => t.account_id === h.accountId) ?? [];
  const [cls, setCls] = useState(h.assetClass);
  const [sector, setSector] = useState(h.sector);
  const [region, setRegion] = useState(h.region);
  const [manual, setManual] = useState(h.manualPrice ? String(h.price) : "");
  const save = useAction(() => patch(`/securities/${encodeURIComponent(h.symbol)}`, { assetClass: cls, sector, region, ...(manual ? { price: Number(manual) } : {}) }), { success: "Saved" });
  const autoPrice = useAction(() => patch(`/securities/${encodeURIComponent(h.symbol)}`, { manualPrice: false }), { success: "Switched to live prices — refresh to update" });
  const remove = useAction((id: number) => del(`/trades/${id}`), { success: "Trade deleted — cost basis recalculated" });
  const [editing, setEditing] = useState<Trade | null>(null);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Mini label="Shares" value={<span data-private>{qty(h.quantity)}</span>} />
        <Mini label="Avg cost" value={priceX(h.avgCost, h.currency)} />
        <Mini
          label="Value"
          value={
            <>
              <Money explicit cents={h.valueBase} />
              {h.currency !== baseCurrency() && <span className="ml-1.5 text-xs font-normal text-subtle">({priceX(h.quantity * h.price, h.currency)})</span>}
            </>
          }
        />
        <Mini label="P&L" value={<Money explicit cents={h.plBase} sign tone="auto" />} />
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Trades</h3>
          <Button size="sm" variant="primary" onClick={onTrade}>
            <Plus className="size-3.5" /> Buy / Sell / Dividend
          </Button>
        </div>
        <div className="overflow-hidden rounded-xl border border-border">
          <table className="w-full text-sm">
            <tbody>
              {trades.map((t) => (
                <tr key={t.id} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-2 text-xs text-muted">{shortDate(t.date)}</td>
                  <td className="px-3 py-2">
                    <Badge tone={t.type === "buy" ? "accent" : t.type === "sell" ? "warn" : "pos"}>{t.type}</Badge>
                  </td>
                  <td className="num px-3 py-2 text-right" data-private>
                    {t.type === "dividend" ? "" : `${qty(t.quantity)} @ ${priceX(t.price, t.currency)}`}
                  </td>
                  <td className="num px-3 py-2 text-right" data-private>
                    {priceX(t.type === "dividend" ? t.price : t.quantity * t.price + t.fees, t.currency)}
                  </td>
                  <td className="w-20 px-2 py-2 text-right whitespace-nowrap">
                    <Button size="icon" variant="ghost" className="size-7" aria-label="Edit trade" onClick={() => setEditing(t)}>
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7 hover:text-neg-fg"
                      aria-label="Delete trade"
                      onClick={() => {
                        if (confirm("Delete this trade? Cost basis will be recalculated.")) remove.mutate(t.id);
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </td>
                </tr>
              ))}
              {!trades.length && (
                <tr>
                  <td className="px-3 py-4 text-center text-xs text-muted">No trades</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="mt-1.5 text-[11px] text-subtle">Prices and amounts are in {h.currency}. Use the pencil to fix a trade an import got wrong (price, shares, fees or date).</p>
      </div>
      <Modal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={editing ? `Edit ${editing.type} · ${editing.symbol}` : ""} description="Cost basis, cash and history are recalculated">
        {editing && <TradeForm trade={editing} onDone={() => setEditing(null)} />}
      </Modal>
      <div className="grid gap-3 border-t border-border pt-4 sm:grid-cols-4">
        <Field label="Asset class">
          <Select value={cls} onChange={(e) => setCls(e.target.value)}>
            {CLASSES.map((c) => (
              <option key={c} value={c}>
                {CLASS_LABEL[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Sector">
          <Input value={sector} onChange={(e) => setSector(e.target.value)} placeholder="e.g. Technology" />
        </Field>
        <Field label="Region">
          <Input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="e.g. US" />
        </Field>
        <Field label={`Manual price (${h.currency})`} hint={h.manualPrice ? <button className="text-accent-fg underline" onClick={() => autoPrice.mutate(undefined)}>Use live price</button> : "For unlisted assets"}>
          <Input value={manual} onChange={(e) => setManual(e.target.value)} inputMode="decimal" placeholder={String(h.price)} className="num" />
        </Field>
      </div>
      <div className="flex justify-end">
        <Button
          variant="primary"
          loading={save.isPending}
          onClick={() => save.mutateAsync(undefined).catch(() => toast.error("Could not save"))}
        >
          Save details
        </Button>
      </div>
    </div>
  );
}

function Mini({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-surface-2 p-3">
      <div className="text-[11px] text-subtle">{label}</div>
      <div className="num mt-1 text-sm font-semibold">{value}</div>
    </div>
  );
}

function EmptyChart() {
  return <div className="grid h-40 place-items-center text-sm text-subtle">Nothing to chart yet</div>;
}

type Breakdown = PortfolioData["totals"];

function AppsTable({ apps, totals, onDeposit }: { apps: InvestApp[]; totals: Breakdown; onDeposit: (id: number) => void }) {
  if (!apps.length) return <div className="px-5 pb-6 text-sm text-subtle">Add a brokerage account (Net Worth → Add account) and log deposits into it.</div>;
  const maxValue = Math.max(...apps.map((a) => Math.max(a.value, a.deposits)), 1);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-sm">
        <thead>
          <tr className="border-y border-border text-left text-[11px] font-medium tracking-wide text-subtle uppercase">
            <th className="px-4 py-2.5 font-medium">App</th>
            <th className="px-3 py-2.5 text-right font-medium">Deposited ({currencySymbol()})</th>
            <th className="px-3 py-2.5 text-right font-medium">Holdings ({currencySymbol()})</th>
            <th className="px-3 py-2.5 text-right font-medium">Cash ({currencySymbol()})</th>
            <th className="px-3 py-2.5 text-right font-medium">Value ({currencySymbol()})</th>
            <th className="px-3 py-2.5 text-right font-medium">Profit ({currencySymbol()})</th>
            <th className="px-3 py-2.5" />
          </tr>
        </thead>
        <tbody>
          {apps.map((a) => (
            <tr key={a.accountId} className="group border-b border-border/60 last:border-0">
              <td className="px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="size-2.5 shrink-0 rounded-sm" style={{ background: a.color ?? seriesColor(a.name) }} />
                  <div className="min-w-0">
                    <div className="font-medium whitespace-nowrap">{a.name}</div>
                    <div className="text-[11px] text-subtle">
                      {a.institution ? `${a.institution} · ` : ""}
                      {a.currency} account
                      {a.currency !== baseCurrency() && <span data-private> · {moneyX(a.cashNative, { currency: a.currency })} cash</span>}
                    </div>
                  </div>
                </div>
                {/* value vs deposits mini-bar: solid = deposits, tinted extension = profit */}
                <div className="mt-1.5 h-1 w-full max-w-48 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                  <div className="flex h-full" style={{ width: `${(Math.max(a.value, a.deposits) / maxValue) * 100}%` }}>
                    <div className="h-full bg-muted/60" style={{ width: `${(Math.min(a.value, a.deposits) / Math.max(a.value, a.deposits, 1)) * 100}%` }} />
                    <div className={cx("h-full flex-1", a.value >= a.deposits ? "bg-pos" : "bg-neg")} />
                  </div>
                </div>
              </td>
              <td className="px-3 py-2.5 text-right">
                <Money explicit cents={a.deposits} />
              </td>
              <td className="px-3 py-2.5 text-right text-muted">
                <Money explicit cents={a.holdings} />
              </td>
              <td className="px-3 py-2.5 text-right text-muted">
                <Money explicit cents={a.cash} />
              </td>
              <td className="px-3 py-2.5 text-right font-medium">
                <Money explicit cents={a.value} />
              </td>
              <td className="px-3 py-2.5 text-right">
                <Money explicit cents={a.profit} sign tone="auto" />
                <div className={cx("num text-[11px]", (a.profitPct ?? 0) > 0 ? "text-pos-fg" : (a.profitPct ?? 0) < 0 ? "text-neg-fg" : "text-subtle")}>{pct(a.profitPct, { sign: true })}</div>
              </td>
              <td className="px-3 py-2.5 text-right">
                <Button size="sm" variant="ghost" className="opacity-70 group-hover:opacity-100" onClick={() => onDeposit(a.accountId)}>
                  <Plus className="size-3" /> Deposit
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
        {apps.length > 1 && (
          <tfoot>
            <tr className="border-t border-border bg-surface-2/60 text-xs font-semibold">
              <td className="px-4 py-2.5">All apps</td>
              <td className="px-3 py-2.5 text-right">
                <Money explicit cents={totals.deposits} />
              </td>
              <td className="px-3 py-2.5 text-right">
                <Money explicit cents={totals.value - totals.cash} />
              </td>
              <td className="px-3 py-2.5 text-right">
                <Money explicit cents={totals.cash} />
              </td>
              <td className="px-3 py-2.5 text-right">
                <Money explicit cents={totals.value} />
              </td>
              <td className="px-3 py-2.5 text-right">
                <Money explicit cents={totals.profit} sign tone="auto" />
                <div className="num text-[11px] font-normal text-muted">{pct(totals.profitPct, { sign: true })}</div>
              </td>
              <td />
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

const PARTS: { key: "unrealized" | "realized" | "dividends" | "other"; label: string; hint: string }[] = [
  { key: "unrealized", label: "Unrealised gains", hint: "Paper gains on what you still hold" },
  { key: "realized", label: "Realised gains", hint: "Locked in when you sold" },
  { key: "dividends", label: "Dividends", hint: "Cash paid out by holdings" },
  { key: "other", label: "FX, fees & cash interest", hint: "Currency moves on cash, broker fees, interest on uninvested cash" },
];

function ProfitBreakdown({ b }: { b: Pick<Breakdown, "unrealized" | "realized" | "dividends" | "other" | "profit" | "profitPct" | "deposits" | "value"> }) {
  const max = Math.max(...PARTS.map((x) => Math.abs(b[x.key])), 1);
  return (
    <div>
      <ul className="space-y-3">
        {PARTS.map((x) => {
          const v = b[x.key];
          return (
            <li key={x.key}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span title={x.hint}>{x.label}</span>
                <Money explicit cents={v} sign tone="auto" className="font-medium" />
              </div>
              {/* diverging bar from the centre line */}
              <div className="mt-1 grid h-1.5 grid-cols-2 gap-px" aria-hidden>
                <div className="flex justify-end overflow-hidden rounded-l-full bg-surface-3">{v < 0 && <div className="h-full rounded-l-full bg-neg" style={{ width: `${(Math.abs(v) / max) * 100}%` }} />}</div>
                <div className="overflow-hidden rounded-r-full bg-surface-3">{v > 0 && <div className="h-full rounded-r-full bg-pos" style={{ width: `${(v / max) * 100}%` }} />}</div>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 flex items-baseline justify-between border-t border-border pt-3">
        <span className="text-sm font-semibold">Total profit</span>
        <span className="text-right">
          <Money explicit cents={b.profit} sign tone="auto" className="text-lg font-semibold" />
          <span className="num ml-2 text-xs text-muted">{pct(b.profitPct, { sign: true })}</span>
        </span>
      </div>
      <div className="mt-1 text-xs text-subtle" data-private>
        {moneyX(b.value)} value − {moneyX(b.deposits)} deposited
      </div>
    </div>
  );
}
