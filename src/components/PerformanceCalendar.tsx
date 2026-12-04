import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { PerfDay } from "@/lib/api";
import { localToday, money, moneyX, monthLabel, pct, shiftMonth } from "@/lib/format";
import { Money, Segmented, cx } from "./ui";
import { PnlBars } from "./charts";

type Mode = "day" | "month" | "year";
interface Agg {
  pnl: number;
  ret: number | null;
  days: number;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Time-weighted: chain daily returns so deposits don't count as performance. */
function aggregate(days: PerfDay[]): Agg {
  let pnl = 0,
    growth = 1,
    any = false;
  for (const d of days) {
    pnl += d.pnl;
    if (d.ret != null) {
      growth *= 1 + d.ret;
      any = true;
    }
  }
  return { pnl, ret: any ? growth - 1 : null, days: days.length };
}

/** Whole dollars under 1k, compact above — fits a calendar cell. */
const short = (c: number) => (Math.abs(c) < 100_000 ? money(c, { decimals: 0, sign: true }) : money(c, { compact: true, sign: true }));

function tint(pnl: number, maxAbs: number) {
  if (!pnl || !maxAbs) return undefined;
  const a = Math.round(8 + Math.min(1, Math.abs(pnl) / maxAbs) * 37);
  return `color-mix(in oklab, var(${pnl > 0 ? "--pos" : "--neg"}) ${a}%, transparent)`;
}

export function PerformanceCalendar({ days }: { days: PerfDay[] }) {
  const today = localToday();
  const [mode, setMode] = useState<Mode>("day");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const byDate = useMemo(() => new Map(days.map((d) => [d.date, d])), [days]);
  const firstMonth = days[0]?.date.slice(0, 7) ?? today.slice(0, 7);
  const firstYear = Number(firstMonth.slice(0, 4));

  const monthDays = (m: string) => days.filter((d) => d.date.startsWith(m));
  const yearAgg = (y: number) => aggregate(days.filter((d) => d.date.startsWith(String(y))));

  let header: React.ReactNode, total: Agg, cells: React.ReactNode, bars: { label: string; pnl: number; ret: number | null }[];

  if (mode === "day") {
    const md = monthDays(month);
    total = aggregate(md);
    const maxAbs = Math.max(...md.map((d) => Math.abs(d.pnl)), 1);
    const [y, m] = month.split("-").map(Number);
    const count = new Date(y, m, 0).getDate();
    const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7; // Monday-first
    const best = md.reduce<PerfDay | null>((b, d) => (!b || d.pnl > b.pnl ? d : b), null);
    const worst = md.reduce<PerfDay | null>((b, d) => (!b || d.pnl < b.pnl ? d : b), null);
    header = (
      <Nav label={monthLabel(month, true)} onPrev={() => setMonth(shiftMonth(month, -1))} onNext={() => setMonth(shiftMonth(month, 1))} prevDisabled={month <= firstMonth} nextDisabled={month >= today.slice(0, 7)} />
    );
    cells = (
      <>
        <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {WEEKDAYS.map((w) => (
            <div key={w} className="pb-1 text-center text-[11px] font-medium text-subtle">
              {w}
            </div>
          ))}
          {Array.from({ length: lead }).map((_, i) => (
            <div key={`l${i}`} />
          ))}
          {Array.from({ length: count }).map((_, i) => {
            const date = `${month}-${String(i + 1).padStart(2, "0")}`;
            const d = byDate.get(date);
            const future = date > today;
            const weekend = (lead + i) % 7 >= 5;
            return (
              <div
                key={date}
                title={d ? `${date}: ${moneyX(d.pnl, { sign: true })} (${pct(d.ret, { sign: true, decimals: 2 })})` : date}
                className={cx("flex h-12 flex-col rounded-lg border p-1 sm:h-16 sm:p-1.5", future ? "border-transparent opacity-30" : "border-border", date === today && "ring-1 ring-accent")}
                style={{ background: d ? tint(d.pnl, maxAbs) : undefined }}
              >
                <span className={cx("text-[10px] sm:text-[11px]", weekend ? "text-subtle" : "text-muted")}>{i + 1}</span>
                {d && d.pnl !== 0 && (
                  <span className="mt-auto text-right leading-tight">
                    <span data-private className={cx("num block text-[10px] font-semibold sm:text-xs", d.pnl > 0 ? "text-pos-fg" : "text-neg-fg")}>
                      {short(d.pnl)}
                    </span>
                    <span className="num hidden text-[10px] text-muted lg:block">{pct(d.ret, { sign: true, decimals: 2 })}</span>
                  </span>
                )}
              </div>
            );
          })}
        </div>
        {best && worst && md.length > 1 && (
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
            <span>
              Best day: <b className="text-fg">{best.date.slice(8)}</b> <Money explicit cents={best.pnl} sign tone="auto" />
            </span>
            <span>
              Worst day: <b className="text-fg">{worst.date.slice(8)}</b> <Money explicit cents={worst.pnl} sign tone="auto" />
            </span>
            <span>
              Up days: <b className="text-fg">{md.filter((d) => d.pnl > 0).length}</b> / {md.filter((d) => d.pnl !== 0).length}
            </span>
          </div>
        )}
      </>
    );
    bars = md.map((d) => ({ label: d.date.slice(8), pnl: d.pnl, ret: d.ret }));
  } else if (mode === "month") {
    const ms = MONTHS.map((_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
    const aggs = ms.map((m) => ({ m, a: aggregate(monthDays(m)) }));
    total = yearAgg(year);
    const maxAbs = Math.max(...aggs.map((x) => Math.abs(x.a.pnl)), 1);
    header = <Nav label={String(year)} onPrev={() => setYear(year - 1)} onNext={() => setYear(year + 1)} prevDisabled={year <= firstYear} nextDisabled={year >= Number(today.slice(0, 4))} />;
    cells = (
      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-6">
        {aggs.map(({ m, a }, i) => (
          <PeriodCell key={m} label={MONTHS[i]} agg={a} maxAbs={maxAbs} future={m > today.slice(0, 7)} onClick={() => (setMonth(m), setMode("day"))} />
        ))}
      </div>
    );
    bars = aggs.filter((x) => x.a.days).map(({ m, a }) => ({ label: MONTHS[Number(m.slice(5)) - 1], pnl: a.pnl, ret: a.ret }));
  } else {
    const ys: number[] = [];
    for (let y = firstYear; y <= Number(today.slice(0, 4)); y++) ys.push(y);
    const aggs = ys.map((y) => ({ y, a: yearAgg(y) }));
    total = aggregate(days);
    const maxAbs = Math.max(...aggs.map((x) => Math.abs(x.a.pnl)), 1);
    header = <span className="text-sm font-medium">All time</span>;
    cells = (
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-6">
        {aggs.map(({ y, a }) => (
          <PeriodCell key={y} label={String(y)} agg={a} maxAbs={maxAbs} onClick={() => (setYear(y), setMode("month"))} />
        ))}
      </div>
    );
    bars = aggs.map(({ y, a }) => ({ label: String(y), pnl: a.pnl, ret: a.ret }));
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: "day", label: "Daily" },
            { value: "month", label: "Monthly" },
            { value: "year", label: "Yearly" },
          ]}
        />
        {header}
        <div className="ml-auto text-right">
          <Money explicit cents={total.pnl} sign tone="auto" className="text-lg font-semibold" />
          <div className={cx("num text-xs", (total.ret ?? 0) > 0 ? "text-pos-fg" : (total.ret ?? 0) < 0 ? "text-neg-fg" : "text-muted")}>{pct(total.ret, { sign: true, decimals: 2 })} time-weighted</div>
        </div>
      </div>
      {days.length ? cells : <div className="grid h-40 place-items-center text-sm text-subtle">Performance appears after your first full day of holding investments.</div>}
      {bars.length > 1 && (
        <div className="mt-4 border-t border-border pt-3">
          <PnlBars data={bars} />
        </div>
      )}
    </div>
  );
}

function Nav({ label, onPrev, onNext, prevDisabled, nextDisabled }: { label: string; onPrev: () => void; onNext: () => void; prevDisabled?: boolean; nextDisabled?: boolean }) {
  return (
    <div className="inline-flex items-center rounded-lg border border-border bg-surface-2">
      <button className="grid size-8 place-items-center text-muted hover:text-fg disabled:opacity-30" onClick={onPrev} disabled={prevDisabled} aria-label="Previous">
        <ChevronLeft className="size-4" />
      </button>
      <span className="min-w-28 px-1 text-center text-sm font-medium">{label}</span>
      <button className="grid size-8 place-items-center text-muted hover:text-fg disabled:opacity-30" onClick={onNext} disabled={nextDisabled} aria-label="Next">
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}

function PeriodCell({ label, agg, maxAbs, future, onClick }: { label: string; agg: Agg; maxAbs: number; future?: boolean; onClick: () => void }) {
  const has = agg.days > 0;
  return (
    <button
      onClick={onClick}
      disabled={!has}
      className={cx("flex min-h-20 flex-col rounded-xl border border-border p-2.5 text-left transition hover:border-border-strong disabled:cursor-default", future && "opacity-30")}
      style={{ background: has ? tint(agg.pnl, maxAbs) : undefined }}
    >
      <span className="text-xs font-medium text-muted">{label}</span>
      {has ? (
        <span className="mt-auto">
          <Money explicit cents={agg.pnl} sign tone="auto" compact className="block text-sm font-semibold" />
          <span className="num text-[11px] text-muted">{pct(agg.ret, { sign: true, decimals: 1 })}</span>
        </span>
      ) : (
        <span className="mt-auto text-xs text-subtle">—</span>
      )}
    </button>
  );
}
