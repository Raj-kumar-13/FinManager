import { useId, useMemo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { money, pct, shortDate } from "@/lib/format";
import { cx } from "./ui";

/** Color follows the entity, never its rank — fixed slot per label. */
const ENTITY_SLOT: Record<string, number> = {
  Equities: 1,
  Equity: 1,
  Cash: 3,
  Retirement: 7,
  REITs: 2,
  Reit: 2,
  REIT: 2,
  Bonds: 4,
  Bond: 4,
  Crypto: 5,
  Property: 6,
  Commodity: 6,
  ETF: 7,
  Etf: 7,
  Other: 8,
  Investments: 1,
};
const fallbackSlots = new Map<string, number>();
export function seriesColor(label: string) {
  let slot = ENTITY_SLOT[label];
  if (!slot) {
    if (!fallbackSlots.has(label)) fallbackSlots.set(label, (fallbackSlots.size % 8) + 1);
    slot = fallbackSlots.get(label)!;
  }
  return `var(--s${slot})`;
}

const axisTick = { fontSize: 11 };
const compact = (v: number) => money(v, { compact: true });

function TooltipBox({ title, rows }: { title: string; rows: { label: string; value: string; color?: string; dash?: boolean }[] }) {
  return (
    <div className="min-w-40 rounded-lg border border-border-strong bg-surface/95 px-3 py-2 text-xs shadow-xl backdrop-blur">
      <div className="mb-1 font-medium text-muted">{title}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center justify-between gap-4 py-0.5">
          <span className="flex items-center gap-1.5 text-muted">
            {r.color && <span className={cx("inline-block w-3 rounded-full", r.dash ? "h-0 border-t-2 border-dashed" : "h-1.5")} style={{ background: r.dash ? undefined : r.color, borderColor: r.color }} />}
            {r.label}
          </span>
          <span className="num font-medium text-fg">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TipProps = { active?: boolean; payload?: readonly { payload?: any }[]; label?: string | number };

// ── Single-series trend (net worth) ───────────────────────────────────────
export function TrendArea({ data, height = 220, color = "var(--accent)" }: { data: { date: string; value: number }[]; height?: number | `${number}%`; color?: string }) {
  const gid = useId().replace(/:/g, "");
  const [min, max] = useMemo(() => {
    const vals = data.map((d) => d.value);
    const lo = Math.min(...vals),
      hi = Math.max(...vals);
    const pad = (hi - lo) * 0.15 || Math.abs(hi) * 0.05 || 100;
    return [Math.floor(lo - pad), Math.ceil(hi + pad)];
  }, [data]);
  if (!data.length) return <div style={{ height }} className="grid place-items-center text-sm text-subtle">Not enough history yet — check back tomorrow.</div>;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.22} />
            <stop offset="100%" stopColor={color} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="date" tickFormatter={shortDate} tick={axisTick} tickLine={false} axisLine={false} minTickGap={48} />
        <YAxis domain={[min, max]} tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} width={56} />
        <Tooltip
          cursor={{ stroke: "var(--axis)", strokeWidth: 1 }}
          content={(p: TipProps) =>
            p.active && p.payload?.length ? <TooltipBox title={shortDate(String(p.label))} rows={[{ label: "Net worth", value: money(Number(p.payload[0].payload?.value)) }]} /> : null
          }
        />
        <Area type="monotone" dataKey="value" stroke={color} strokeWidth={2} fill={`url(#${gid})`} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

// ── Two-series line (portfolio value vs cost) — one shared axis ───────────
export function ValueVsCost({ data, height = 240 }: { data: { date: string; value: number; cost: number }[]; height?: number }) {
  if (data.length < 2) return <div style={{ height }} className="grid place-items-center text-sm text-subtle">History builds up daily once you hold investments.</div>;
  const gid = "vvc";
  return (
    <div>
      <div className="mb-2 flex gap-4 px-1 text-xs text-muted" aria-hidden>
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-3 rounded-full" style={{ background: "var(--accent)" }} />
          Market value
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 border-t-2 border-dashed" style={{ borderColor: "var(--muted)" }} />
          Net deposits
        </span>
      </div>
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.18} />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="date" tickFormatter={shortDate} tick={axisTick} tickLine={false} axisLine={false} minTickGap={48} />
          <YAxis tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} width={56} domain={["auto", "auto"]} />
          <Tooltip
            cursor={{ stroke: "var(--axis)" }}
            content={(p: TipProps) => {
              if (!p.active || !p.payload?.length) return null;
              const d = p.payload[0].payload as { value: number; cost: number; date: string };
              return (
                <TooltipBox
                  title={shortDate(d.date)}
                  rows={[
                    { label: "Market value", value: money(d.value), color: "var(--accent)" },
                    { label: "Net deposits", value: money(d.cost), color: "var(--muted)", dash: true },
                    { label: "Profit", value: `${money(d.value - d.cost, { sign: true })} (${pct(d.cost ? (d.value - d.cost) / d.cost : 0, { sign: true })})` },
                  ]}
                />
              );
            }}
          />
          <Area type="monotone" dataKey="value" stroke="var(--accent)" strokeWidth={2} fill={`url(#${gid})`} isAnimationActive={false} activeDot={{ r: 4, stroke: "var(--surface)", strokeWidth: 2 }} />
          <Line type="stepAfter" dataKey="cost" stroke="var(--muted)" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} activeDot={{ r: 4, stroke: "var(--surface)", strokeWidth: 2 }} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Net worth by asset type (proportional lines + net worth area) ──────────
const STACK = [
  { key: "cash", label: "Cash", slot: "var(--s3)" },
  { key: "investments", label: "Investments", slot: "var(--s1)" },
  { key: "fixedIncome", label: "T-bills & deposits", slot: "var(--s4)" },
  { key: "retirement", label: "Retirement", slot: "var(--s7)" },
  { key: "other", label: "Other", slot: "var(--s8)" },
] as const;
export function NetWorthStack({ data, height = 280 }: { data: Record<string, number | string>[]; height?: number }) {
  const present = STACK.filter((s) => data.some((d) => Number(d[s.key] ?? 0) !== 0));
  const gid = useId().replace(/:/g, "");
  if (data.length < 2) return <div style={{ height }} className="grid place-items-center text-sm text-subtle">Snapshots are taken automatically every day — history appears here.</div>;
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span className="w-3 border-t-2" style={{ borderColor: "var(--fg)" }} />
          Net worth
        </span>
        {present.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm" style={{ background: s.slot }} />
            {s.label}
          </span>
        ))}
      </div>
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--fg)" stopOpacity={0.1} />
              <stop offset="100%" stopColor="var(--fg)" stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="date" tickFormatter={shortDate} tick={axisTick} tickLine={false} axisLine={false} minTickGap={56} />
          <YAxis tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} width={56} />
          <Tooltip
            cursor={{ stroke: "var(--axis)" }}
            content={(p: TipProps) => {
              if (!p.active || !p.payload?.length) return null;
              const d = p.payload[0].payload;
              return (
                <TooltipBox
                  title={shortDate(String(d.date))}
                  rows={[
                    { label: "Net worth", value: money(Number(d.net)), color: "var(--fg)" },
                    ...present.map((s) => ({ label: s.label, value: money(Number(d[s.key] ?? 0)), color: s.slot })),
                    ...(Number(d.liabilities) ? [{ label: "Liabilities", value: money(Number(d.liabilities)) }] : []),
                  ]}
                />
              );
            }}
          />
          <Area type="monotone" dataKey="net" stroke="var(--fg)" strokeWidth={2} fill={`url(#${gid})`} dot={false} isAnimationActive={false} />
          {present.map((s) => (
            <Line key={s.key} type="monotone" dataKey={s.key} stroke={s.slot} strokeWidth={1.75} dot={false} isAnimationActive={false} />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Monthly cash / account balance line chart ─────────────────────────────
export function BalanceLine({ data, height = 220, label = "Bank & cash balance" }: { data: { key: string; label: string; balance: number }[]; height?: number; label?: string }) {
  const gid = useId().replace(/:/g, "");
  const [min, max] = useMemo(() => {
    if (!data.length) return [0, 100];
    const vals = data.map((d) => d.balance);
    const lo = Math.min(...vals),
      hi = Math.max(...vals);
    const pad = (hi - lo) * 0.15 || Math.abs(hi) * 0.05 || 100;
    return [Math.floor(lo - pad), Math.ceil(hi + pad)];
  }, [data]);
  if (data.length < 2) return <div style={{ height }} className="grid place-items-center text-sm text-subtle">Balance history builds as months pass.</div>;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--s3)" stopOpacity={0.22} />
            <stop offset="100%" stopColor="var(--s3)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} />
        <YAxis domain={[min, max]} tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} width={56} />
        <Tooltip
          cursor={{ stroke: "var(--axis)", strokeWidth: 1 }}
          content={(p: TipProps) =>
            p.active && p.payload?.length ? <TooltipBox title={String(p.label)} rows={[{ label, value: money(Number(p.payload[0].payload?.balance)), color: "var(--s3)" }]} /> : null
          }
        />
        <Area type="monotone" dataKey="balance" stroke="var(--s3)" strokeWidth={2} fill={`url(#${gid})`} dot={{ r: 3, fill: "var(--s3)", strokeWidth: 0 }} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

// ── Donut + legend (legend carries identity + values; slice click filters) ─
export function Donut({
  data,
  selected,
  onSelect,
  centerLabel = "Total",
  currency,
  size = 168,
  legend = true,
}: {
  data: { label: string; value: number; color?: string }[];
  selected?: string | null;
  onSelect?: (label: string | null) => void;
  centerLabel?: string;
  /** Currency of the values (default: base currency). */
  currency?: string;
  size?: number;
  legend?: boolean;
}) {
  const total = data.reduce((s, d) => s + d.value, 0);
  const [hover, setHover] = useState<string | null>(null);
  const focus = hover ?? selected ?? null;
  const focused = data.find((d) => d.label === focus);
  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <PieChart width={size} height={size}>
          <Pie
            data={data}
            dataKey="value"
            nameKey="label"
            innerRadius={size / 2 - 22}
            outerRadius={size / 2 - 2}
            paddingAngle={data.length > 1 ? 1.5 : 0}
            stroke="var(--surface)"
            strokeWidth={2}
            cornerRadius={3}
            isAnimationActive={false}
            onMouseEnter={(_, i) => setHover(data[i]?.label ?? null)}
            onMouseLeave={() => setHover(null)}
            onClick={(_, i) => onSelect?.(data[i]?.label === selected ? null : (data[i]?.label ?? null))}
          >
            {data.map((d) => (
              <Cell key={d.label} fill={(d.color ?? seriesColor(d.label))} opacity={focus && focus !== d.label ? 0.35 : 1} style={{ cursor: onSelect ? "pointer" : "default", transition: "opacity .15s" }} />
            ))}
          </Pie>
        </PieChart>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <div className="text-[11px] text-subtle">{focused ? focused.label : centerLabel}</div>
            <div className="num text-sm font-semibold" data-private>
              {money(focused ? focused.value : total, { compact: true, currency })}
            </div>
            {focused && <div className="num text-[11px] text-muted">{pct(total ? focused.value / total : 0)}</div>}
          </div>
        </div>
      </div>
      {legend && <ul className="w-full min-w-0 flex-1 space-y-0.5">
        {data.map((d) => (
          <li key={d.label}>
            <button
              className={cx(
                "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors",
                onSelect ? "hover:bg-surface-2" : "cursor-default",
                selected === d.label && "bg-surface-2 ring-1 ring-border-strong",
              )}
              onMouseEnter={() => setHover(d.label)}
              onMouseLeave={() => setHover(null)}
              onClick={() => onSelect?.(d.label === selected ? null : d.label)}
              aria-pressed={selected === d.label}
            >
              <span className="size-2.5 shrink-0 rounded-sm" style={{ background: (d.color ?? seriesColor(d.label)) }} />
              <span className="min-w-0 flex-1 truncate">{d.label}</span>
              <span className="num w-9 shrink-0 text-right text-xs text-muted">{pct(total ? d.value / total : 0, { decimals: 0 })}</span>
              <span className="num w-16 shrink-0 text-right text-xs" data-private>
                {money(d.value, { compact: true })}
              </span>
            </button>
          </li>
        ))}
      </ul>}
    </div>
  );
}

// ── Sparkline (plain SVG — cheap enough for dozens of cards) ──────────────
export function Sparkline({ values, className, tone = "auto" }: { values: number[]; className?: string; tone?: "auto" | "accent" }) {
  if (values.length < 2) return <div className={className} />;
  const w = 100,
    h = 28;
  const lo = Math.min(...values),
    hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 2 - ((v - lo) / span) * (h - 4)]);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
  const up = values[values.length - 1] >= values[0];
  const color = tone === "accent" ? "var(--accent)" : up ? "var(--pos)" : "var(--neg)";
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={className} aria-hidden>
      <path d={`${d}L${w},${h}L0,${h}Z`} fill={color} opacity={0.1} />
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

// ── Income vs spending: grouped bars on one axis, click a period to select it ──
export function IncomeSpendBars({
  data,
  selected,
  onSelect,
  height = 260,
}: {
  data: { key: string; label: string; income: number; spent: number }[];
  selected?: string | null;
  onSelect?: (key: string) => void;
  height?: number;
}) {
  if (!data.length) return <div style={{ height }} className="grid place-items-center text-sm text-subtle">No data for this period yet.</div>;
  return (
    <div>
      <div className="mb-2 flex gap-4 px-1 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-sm bg-pos" /> Income
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-sm bg-neg" /> Spending
        </span>
      </div>
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="22%" onClick={(e) => e?.activeLabel != null && onSelect?.(String(data.find((d) => d.label === e.activeLabel)?.key ?? ""))}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} />
          <YAxis tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} width={56} />
          <Tooltip
            cursor={{ fill: "var(--surface-2)" }}
            content={(p: TipProps) => {
              if (!p.active || !p.payload?.length) return null;
              const d = p.payload[0].payload as { label: string; income: number; spent: number };
              return (
                <TooltipBox
                  title={d.label}
                  rows={[
                    { label: "Income", value: money(d.income), color: "var(--pos)" },
                    { label: "Spending", value: money(d.spent), color: "var(--neg)" },
                    { label: "Net", value: money(d.income - d.spent, { sign: true }) },
                    { label: "Saved", value: d.income > 0 ? pct((d.income - d.spent) / d.income, { decimals: 0 }) : "—" },
                  ]}
                />
              );
            }}
          />
          <Bar dataKey="income" fill="var(--pos)" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} style={{ cursor: onSelect ? "pointer" : undefined }}>
            {data.map((d) => (
              <Cell key={d.key} opacity={selected && selected !== d.key ? 0.35 : 1} />
            ))}
          </Bar>
          <Bar dataKey="spent" fill="var(--neg)" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} style={{ cursor: onSelect ? "pointer" : undefined }}>
            {data.map((d) => (
              <Cell key={d.key} opacity={selected && selected !== d.key ? 0.35 : 1} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Spending stacked by category per period ──
export function StackedSpendBars({
  data,
  series,
  selected,
  onSelect,
  height = 280,
}: {
  data: Record<string, number | string>[];
  series: { key: string; label: string; color: string }[];
  selected?: string | null;
  onSelect?: (key: string) => void;
  height?: number;
}) {
  const present = series.filter((s) => data.some((d) => Number(d[s.key] ?? 0) > 0));
  if (!data.length) return <div style={{ height }} className="grid place-items-center text-sm text-subtle">No spending yet.</div>;
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-muted">
        {present.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className="size-2 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barCategoryGap="28%" onClick={(e) => e?.activeLabel != null && onSelect?.(String(data.find((d) => d.label === e.activeLabel)?.key ?? ""))}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} />
          <YAxis tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} width={56} />
          <Tooltip
            cursor={{ fill: "var(--surface-2)" }}
            content={(p: TipProps) => {
              if (!p.active || !p.payload?.length) return null;
              const d = p.payload[0].payload as Record<string, number | string>;
              const rows = present.map((s) => ({ label: s.label, value: Number(d[s.key] ?? 0), color: s.color })).filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
              const total = rows.reduce((t, r) => t + r.value, 0);
              return <TooltipBox title={String(d.label)} rows={[...rows.map((r) => ({ ...r, value: `${money(r.value)} · ${pct(total ? r.value / total : 0, { decimals: 0 })}` })), { label: "Total", value: money(total) }]} />;
            }}
          />
          {present.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} stackId="s" fill={s.color} stroke="var(--surface)" strokeWidth={1} maxBarSize={28} isAnimationActive={false} radius={i === present.length - 1 ? [4, 4, 0, 0] : 0} style={{ cursor: onSelect ? "pointer" : undefined }}>
              {data.map((d) => (
                <Cell key={String(d.key)} opacity={selected && selected !== d.key ? 0.35 : 1} />
              ))}
            </Bar>
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ── Daily / monthly P&L bars (diverging around zero) ──
export function PnlBars({ data, height = 180 }: { data: { label: string; pnl: number; ret: number | null }[]; height?: number }) {
  if (!data.length) return null;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} minTickGap={16} />
        <YAxis tickFormatter={compact} tick={axisTick} tickLine={false} axisLine={false} width={56} />
        <ReferenceLine y={0} stroke="var(--axis)" />
        <Tooltip
          cursor={{ fill: "var(--surface-2)" }}
          content={(p: TipProps) => {
            if (!p.active || !p.payload?.length) return null;
            const d = p.payload[0].payload as { label: string; pnl: number; ret: number | null };
            return <TooltipBox title={d.label} rows={[{ label: "P&L", value: money(d.pnl, { sign: true }) }, { label: "Return", value: pct(d.ret, { sign: true, decimals: 2 }) }]} />;
          }}
        />
        <Bar dataKey="pnl" maxBarSize={18} isAnimationActive={false} radius={[3, 3, 3, 3]}>
          {data.map((d, i) => (
            <Cell key={i} fill={d.pnl >= 0 ? "var(--pos)" : "var(--neg)"} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
