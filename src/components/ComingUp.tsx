import { Link } from "react-router-dom";
import { CalendarClock, CreditCard, Landmark } from "lucide-react";
import { useCards, usePlacements } from "@/lib/queries";
import { useUI } from "@/lib/store";
import { shortDate } from "@/lib/format";
import { Money, cx } from "./ui";

/** Card bills due and T-bills / deposits maturing in the next few weeks. Hidden when there's nothing. */
export function ComingUp() {
  const cards = useCards().data ?? [];
  const placements = usePlacements().data ?? [];
  const { openQuickAdd } = useUI();
  const items = [
    ...cards.flatMap((c) =>
      c.configured && (c.lastStatement.status === "due" || c.lastStatement.status === "overdue")
        ? [{ key: `c${c.id}`, sort: c.lastStatement.daysToDue, kind: "card" as const, c }]
        : [],
    ),
    ...placements.filter((p) => p.status === "active" && p.daysLeft <= 45).map((p) => ({ key: `p${p.id}`, sort: p.daysLeft, kind: "placement" as const, p })),
  ].sort((a, b) => a.sort - b.sort);
  if (!items.length) return null;
  return (
    <section aria-label="Coming up" className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pb-1">
      {items.map((it) =>
        it.kind === "card" ? (
          <button
            key={it.key}
            onClick={() => openQuickAdd({ tab: "transfer", toAccountId: it.c.id, amount: it.c.configured ? it.c.lastStatement.due : undefined, note: `${it.c.name} payment` })}
            className={cx(
              "flex min-w-64 snap-start items-center gap-3 rounded-2xl border bg-surface px-4 py-3 text-left transition hover:border-border-strong",
              it.c.configured && it.c.lastStatement.status === "overdue" ? "border-neg/50" : it.sort <= 5 ? "border-warn/50" : "border-border",
            )}
            title="Record the payment"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: it.c.color ?? "var(--surface-3)" }}>
              <CreditCard className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{it.c.name} bill</span>
              <span className={cx("text-xs", it.sort < 0 ? "text-neg-fg" : it.sort <= 5 ? "text-warn-fg" : "text-subtle")}>
                {it.sort < 0 ? "Overdue" : it.sort === 0 ? "Due today" : `Due in ${it.sort}d`} · {it.c.configured ? shortDate(it.c.lastStatement.dueDate) : ""}
              </span>
            </span>
            <Money cents={it.c.configured ? it.c.lastStatement.due : 0} currency={it.c.currency} className="font-semibold" />
          </button>
        ) : (
          <Link key={it.key} to="/portfolio" className="flex min-w-64 snap-start items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 transition hover:border-border-strong">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-teal-500/80 text-white">
              <Landmark className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{it.p.label || it.p.account_name} matures</span>
              <span className="flex items-center gap-1 text-xs text-subtle">
                <CalendarClock className="size-3" />
                {it.sort === 0 ? "Today" : `In ${it.sort}d`} · {shortDate(it.p.maturity_date)}
                {it.p.payout_name ? ` → ${it.p.payout_name}` : ""}
              </span>
            </span>
            <Money cents={it.p.maturity_value} currency={it.p.currency} decimals={0} className="font-semibold" />
          </Link>
        ),
      )}
    </section>
  );
}
