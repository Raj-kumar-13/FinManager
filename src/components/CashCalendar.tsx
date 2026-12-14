import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Category, type Transaction } from "@/lib/api";
import { useTransactions } from "@/lib/queries";
import { useUI } from "@/lib/store";
import { Plus } from "lucide-react";
import { localToday, money } from "@/lib/format";
import { Button, Card, CardHeader, Money, Skeleton, cx } from "./ui";
import { Ledger } from "./Ledger";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
type Day = { date: string; income: number; spent: number; count: number };
const short = (c: number) => (Math.abs(c) < 1_000_00 ? money(c, { decimals: 0 }) : money(c, { compact: true }));

/** Money-Manager-style month calendar: spending (and income) per day; tap a day for its transactions. */
export function CashCalendar({ month, categories, onEdit, accountId }: { month: string; categories: Category[]; onEdit: (t: Transaction) => void; accountId?: number }) {
  const q = useQuery({ queryKey: ["daily", month, accountId ?? "all"], queryFn: () => api<{ days: Day[] }>(`/analytics/daily?month=${month}${accountId ? `&accountId=${accountId}` : ""}`) });
  const txs = useTransactions({ month, accountId, flow: 1 });
  const today = localToday();
  const [picked, setPicked] = useState<string | null>(null);
  const { openQuickAdd } = useUI();
  useEffect(() => setPicked(null), [month, accountId]); // a day from another month would show nothing
  const byDate = useMemo(() => new Map((q.data?.days ?? []).map((d) => [d.date, d])), [q.data]);
  const days = q.data?.days ?? [];
  const maxSpent = Math.max(...days.map((d) => d.spent), 1);
  const [y, m] = month.split("-").map(Number);
  const count = new Date(y, m, 0).getDate();
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const totals = days.reduce((t, d) => ({ income: t.income + d.income, spent: t.spent + d.spent }), { income: 0, spent: 0 });
  const dayTxs = picked ? (txs.data ?? []).filter((t) => t.date === picked) : [];
  const weeks = Math.ceil((lead + count) / 7);

  return (
    <div className="grid gap-4 md:gap-5 xl:grid-cols-[1.6fr_1fr]">
      <Card>
        <CardHeader
          title="Calendar"
          subtitle="Tap a day to see its transactions · colour = how much you spent"
          action={
            <div className="text-right text-xs">
              <div>
                <span className="text-subtle">In </span>
                <Money cents={totals.income} tone="auto" />
              </div>
              <div>
                <span className="text-subtle">Out </span>
                <Money cents={totals.spent} />
              </div>
            </div>
          }
        />
        <div className="px-2 pb-4 sm:px-5">
          {q.isLoading ? (
            <Skeleton className="h-80" />
          ) : (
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
                const sel = picked === date;
                const a = d?.spent ? Math.round(6 + Math.min(1, d.spent / maxSpent) * 34) : 0;
                return (
                  <button
                    key={date}
                    disabled={future}
                    onClick={() => setPicked(sel ? null : date)}
                    className={cx(
                      "flex h-14 flex-col rounded-lg border p-1 text-left transition sm:h-20 sm:p-1.5",
                      sel ? "border-accent ring-1 ring-accent" : "border-border hover:border-border-strong",
                      future && "opacity-30",
                      date === today && !sel && "border-accent/60",
                    )}
                    style={{ background: a ? `color-mix(in oklab, var(--neg) ${a}%, transparent)` : undefined }}
                    aria-label={`${date}${d ? `: spent ${money(d.spent)}, income ${money(d.income)}` : ""}`}
                  >
                    <span className={cx("text-[10px] sm:text-[11px]", (lead + i) % 7 >= 5 ? "text-subtle" : "text-muted")}>{i + 1}</span>
                    <span className="mt-auto w-full text-right leading-tight" data-private>
                      {d && d.income > 0 && <span className="num block text-[10px] font-medium text-pos-fg sm:text-[11px]">+{short(d.income)}</span>}
                      {d && d.spent !== 0 && <span className="num block text-[10px] font-semibold sm:text-xs">{short(d.spent)}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-2 text-right text-[11px] text-subtle">{weeks} weeks · {days.filter((d) => d.spent > 0).length} spending days</div>
        </div>
      </Card>
      <Card className="overflow-hidden">
        <CardHeader
          title={picked ? new Date(`${picked}T12:00:00`).toLocaleDateString("en-SG", { weekday: "long", day: "numeric", month: "short" }) : "Pick a day"}
          action={
            picked && picked <= today ? (
              <Button size="sm" variant="ghost" onClick={() => openQuickAdd({ date: picked, accountId })} aria-label="Add a transaction on this day">
                <Plus className="size-3.5" /> Add
              </Button>
            ) : undefined
          }
          subtitle={
            picked && byDate.get(picked) ? (
              <>
                Spent <Money cents={byDate.get(picked)!.spent} />
                {byDate.get(picked)!.income > 0 && (
                  <>
                    {" "}· earned <Money cents={byDate.get(picked)!.income} tone="auto" />
                  </>
                )}
              </>
            ) : (
              "Its transactions appear here"
            )
          }
        />
        {picked ? (
          dayTxs.length ? (
            <Ledger txs={dayTxs} loading={txs.isLoading} categories={categories} onEdit={onEdit} searching={false} onAdd={(date) => openQuickAdd({ date, accountId })} />
          ) : (
            <div className="px-5 pb-6 text-sm text-subtle">Nothing recorded on this day.</div>
          )
        ) : (
          <div className="px-5 pb-6 text-sm text-subtle">Tap any day in the calendar.</div>
        )}
      </Card>
    </div>
  );
}
