import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ChartLine, CircleCheck, Inbox, Landmark, PiggyBank, Wallet } from "lucide-react";
import { useDashboard } from "@/lib/queries";
import { useUI } from "@/lib/store";
import { addDays, localToday, monthLabel, money, pct } from "@/lib/format";
import type { InboxItem } from "@/lib/api";
import { Button, Card, CardHeader, DeltaBadge, EmptyState, Modal, Money, Segmented, Skeleton, cx } from "@/components/ui";
import { Donut, Sparkline, TrendArea } from "@/components/charts";
import { CategoryIcon } from "@/components/icons";
import { InboxReviewCard, InboxRow } from "@/components/InboxItems";
import { ComingUp } from "@/components/ComingUp";

type Range = "1M" | "6M" | "1Y" | "ALL";
const RANGE_TEXT: Record<Range, string> = { "1M": "the last month", "6M": "the last 6 months", "1Y": "the last year", ALL: "all time" };

export default function Dashboard() {
  const { month } = useUI();
  const q = useDashboard(month);
  const d = q.data;
  const [range, setRange] = useState<Range>("6M");
  const [editing, setEditing] = useState<InboxItem | null>(null);

  const series = useMemo(() => {
    if (!d) return [];
    const days = { "1M": 31, "6M": 183, "1Y": 366, ALL: 100000 }[range];
    const from = addDays(localToday(), -days);
    const s = d.netWorthSeries.filter((p) => p.date >= from);
    // Keep the chart light: ~weekly points beyond a year.
    const step = s.length > 400 ? 7 : 1;
    return s.filter((_, i) => i % step === 0 || i === s.length - 1);
  }, [d, range]);
  const rangeChange = series.length > 1 ? series[series.length - 1].value - series[0].value : null;

  if (q.isLoading || !d) return <DashboardSkeleton />;
  const cf = d.cashflow;
  const maxFlow = Math.max(cf.income, cf.spent, Math.abs(cf.invested), Math.abs(cf.kept), 1);
  const spark30 = d.netWorthSeries.slice(-30).map((p) => p.value);
  const isCurrent = month === localToday().slice(0, 7);

  return (
    <div className="space-y-4 md:space-y-5">
      {/* KPI strip */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Key figures">
        <Kpi label="Net worth" icon={<Landmark className="size-4" />} accent cents={d.kpis.netWorth.value} delta={<DeltaBadge {...d.kpis.netWorth} suffix="30d" />} extra={<Sparkline values={spark30} tone="accent" className="h-7 w-full" />} to="/networth" />
        <Kpi label="Liquid cash" icon={<Wallet className="size-4" />} cents={d.kpis.cash.value} delta={<DeltaBadge {...d.kpis.cash} suffix="30d" />} to="/networth" />
        <Kpi label="Invested" icon={<ChartLine className="size-4" />} cents={d.kpis.invested.value} delta={<DeltaBadge {...d.kpis.invested} suffix="30d" />} to="/portfolio" />
        <Kpi
          label="Savings rate"
          icon={<PiggyBank className="size-4" />}
          text={d.kpis.savingsRate.value == null ? "—" : pct(d.kpis.savingsRate.value, { decimals: 0 })}
          tone={d.kpis.savingsRate.value == null ? undefined : d.kpis.savingsRate.value >= 0 ? "pos" : "neg"}
          delta={<DeltaBadge value={d.kpis.savingsRate.value} prev={d.kpis.savingsRate.prev} kind="pts" suffix="vs last mo" />}
          sub={d.kpis.savingsRate.value == null ? (isCurrent ? "No income logged yet this month" : "No income this month") : monthLabel(month, true)}
          to="/cashflow"
        />
      </section>

      <ComingUp />

      {/* Trajectory + cash flow */}
      <section className="grid gap-4 md:gap-5 xl:grid-cols-[1.45fr_1fr]">
        <Card className="flex flex-col">
          <CardHeader
            title="Net worth trajectory"
            subtitle={
              rangeChange != null ? (
                <span>
                  <Money cents={rangeChange} sign tone="auto" /> over {RANGE_TEXT[range]}
                </span>
              ) : undefined
            }
            action={<Segmented size="sm" value={range} onChange={setRange} options={(["1M", "6M", "1Y", "ALL"] as Range[]).map((r) => ({ value: r, label: r }))} />}
          />
          <div className="min-h-[240px] flex-1 px-2 pb-3 sm:px-3">
            <TrendArea data={series} height="100%" />
          </div>
        </Card>

        <Card>
          <CardHeader
            title={`Cash flow · ${monthLabel(month)}`}
            subtitle={`${isCurrent ? "Month to date" : "Full month"} · vs ${cf.comparedTo}`}
            action={
              <Link to="/cashflow" className="inline-flex items-center gap-1 text-xs font-medium text-accent-fg hover:underline">
                Breakdown <ArrowRight className="size-3" />
              </Link>
            }
          />
          <div className="space-y-3.5 px-5 pb-4">
            <FlowBar label="Income" cents={cf.income} prev={cf.prev.income} max={maxFlow} color="bg-pos" />
            <FlowBar label="Spent" cents={-cf.spent} prev={-cf.prev.spent} max={maxFlow} color="bg-neg" invert />
            <FlowBar
              label={cf.invested >= 0 ? "Invested" : "Taken out of investments"}
              hint="Moved into brokerage accounts & investing categories"
              cents={cf.invested}
              prev={cf.prev.invested}
              max={maxFlow}
              color="bg-[var(--s2)]"
              // In vs out of investments isn't a % change — skip the badge when the direction flipped.
              noDelta={cf.invested * cf.prev.invested < 0}
            />
            <FlowBar
              label={cf.kept >= 0 ? "Savings" : "Drawn from savings"}
              hint="Left over as cash after spending and investing"
              cents={cf.kept}
              prev={cf.prev.kept}
              max={maxFlow}
              color={cf.kept >= 0 ? "bg-accent" : "hatch bg-neg/30"}
              noDelta
            />
            {cf.income > 0 && (
              <p className="text-[11px] text-subtle">
                You kept <span className="num font-medium text-muted">{pct(cf.saved / cf.income, { decimals: 0 })}</span> of your income
                {cf.invested > 0 ? (
                  <>
                    {" "}
                    — <Money cents={cf.invested} /> invested, <Money cents={cf.kept} /> as cash
                  </>
                ) : null}
                . Investing counts as saving, not spending.
              </p>
            )}
          </div>
          {d.topCategories.length > 0 && (
            <div className="border-t border-border px-5 pt-3 pb-4">
              <div className="mb-2 text-[11px] font-medium tracking-wide text-subtle uppercase">Top spending</div>
              <ul className="space-y-2.5">
                {d.topCategories.map((c) => (
                  <li key={c.id} className="flex items-center gap-3">
                    <CategoryIcon icon={c.icon} className="size-7" />
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                        <span className="truncate">{c.name}</span>
                        <span className="text-xs text-muted">
                          <Money cents={c.spent} className="text-fg" /> <span className="num">{pct(cf.spent ? c.spent / cf.spent : 0)}</span>
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
                        <div className="h-full rounded-full bg-neg/70" style={{ width: `${cf.spent ? Math.min(100, (c.spent / cf.spent) * 100) : 0}%` }} />
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      </section>

      {/* Allocation + inbox */}
      <section className="grid gap-4 md:gap-5 xl:grid-cols-[1fr_1.45fr]">
        <Card>
          <CardHeader title="Asset allocation" subtitle={<>Assets <Money cents={d.assets} compact /> · Liabilities <Money cents={d.liabilities} compact /></>} />
          <div className="px-5 pb-5">{d.allocation.length ? <Donut data={d.allocation} centerLabel="Assets" /> : <EmptyState icon={<Landmark className="size-5" />} title="No assets yet" action={<Link to="/networth"><Button size="sm">Add an account</Button></Link>} />}</div>
        </Card>

        <Card>
          <CardHeader
            title={
              <>
                Action inbox
                {d.inbox.pending > 0 && <span className="num rounded-full bg-warn/20 px-2 py-0.5 text-[11px] font-semibold text-warn-fg normal-case">{d.inbox.pending} pending</span>}
              </>
            }
            subtitle="Transactions parsed from bank emails & statements, waiting for a quick check"
            action={
              <Link to="/inbox" className="inline-flex items-center gap-1 text-xs font-medium text-accent-fg hover:underline">
                Open inbox <ArrowRight className="size-3" />
              </Link>
            }
          />
          <div className="space-y-2 px-4 pb-4">
            {d.inbox.items.length ? (
              <>
                {d.inbox.items.map((it) => (
                  <InboxRow key={it.id} item={it} onEdit={() => setEditing(it)} />
                ))}
                {d.inbox.pending > d.inbox.items.length && (
                  <Link to="/inbox" className="block rounded-lg py-2 text-center text-xs text-muted hover:bg-surface-2 hover:text-fg">
                    + {d.inbox.pending - d.inbox.items.length} more in the inbox
                  </Link>
                )}
              </>
            ) : (
              <EmptyState icon={<CircleCheck className="size-5 text-pos-fg" />} title="All caught up">
                New bank alerts will appear here automatically.
              </EmptyState>
            )}
          </div>
        </Card>
      </section>

      <Modal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title="Review transaction" wide>
        {editing && <InboxReviewCard item={editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}

function Kpi({
  label,
  icon,
  cents,
  text,
  delta,
  extra,
  sub,
  tone,
  accent,
  to,
}: {
  label: string;
  icon: React.ReactNode;
  cents?: number | null;
  text?: string;
  delta?: React.ReactNode;
  extra?: React.ReactNode;
  sub?: string;
  tone?: "pos" | "neg";
  accent?: boolean;
  to: string;
}) {
  return (
    <Link to={to} className="group block">
      <Card className={cx("relative h-full overflow-hidden p-4 transition-colors group-hover:border-border-strong", accent && "bg-gradient-to-br from-accent/12 to-surface")}>
        <div className="flex items-center gap-2 text-xs font-medium text-muted">
          <span className={cx("grid size-6 place-items-center rounded-md", accent ? "bg-accent/20 text-accent-fg" : "bg-surface-3")}>{icon}</span>
          <span className="truncate">{label}</span>
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-x-2 gap-y-1">
          {text != null ? (
            <span className={cx("num text-2xl font-semibold tracking-tight sm:text-[28px]", tone === "pos" && "text-pos-fg", tone === "neg" && "text-neg-fg")} data-private>
              {text}
            </span>
          ) : (
            <span className="num text-2xl font-semibold tracking-tight sm:text-[28px]" data-private>
              {money(cents, { decimals: 0 })}
            </span>
          )}
        </div>
        <div className="mt-1.5 flex items-center gap-2">{delta}</div>
        {sub && <p className="mt-1 text-[11px] text-subtle">{sub}</p>}
        {extra && <div className="mt-2 hidden sm:block">{extra}</div>}
      </Card>
    </Link>
  );
}

function FlowBar({ label, hint, cents, prev, max, color, invert, noDelta }: { label: string; hint?: string; cents: number; prev: number; max: number; color: string; invert?: boolean; noDelta?: boolean }) {
  const w = Math.min(100, (Math.abs(cents) / max) * 100);
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
        <span className="text-muted" title={hint}>
          {label}
        </span>
        <span className="flex items-center gap-2">
          {!noDelta && <DeltaBadge value={Math.abs(cents)} prev={Math.abs(prev)} invert={invert} />}
          <Money cents={cents} sign={label !== "Spent"} className="font-semibold" />
        </span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-surface-3">
        <div className={cx("h-full rounded-full transition-[width] duration-700", color)} style={{ width: `${Math.max(w, cents ? 1.5 : 0)}%` }} />
      </div>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-32 rounded-2xl" />
        ))}
      </div>
      <div className="grid gap-5 xl:grid-cols-[1.45fr_1fr]">
        <Skeleton className="h-80 rounded-2xl" />
        <Skeleton className="h-80 rounded-2xl" />
      </div>
      <div className="grid gap-5 xl:grid-cols-[1fr_1.45fr]">
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
      <span className="sr-only">
        <Inbox /> Loading
      </span>
    </div>
  );
}
