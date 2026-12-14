import { CalendarClock, CircleAlert, CircleCheck, CreditCard, Pencil } from "lucide-react";
import type { CardSummary } from "@/lib/api";
import { useUI } from "@/lib/store";
import { money, ordinal, pct, shortDate } from "@/lib/format";
import { Badge, Button, Card, Money, cx } from "./ui";
import { CashbackRow } from "./CashbackPanel";

export function dueText(c: Extract<CardSummary, { configured: true }>) {
  const s = c.lastStatement;
  if (s.status === "nothing") return "No balance on last statement";
  if (s.status === "paid") return `Paid · statement ${shortDate(s.closed)}`;
  if (s.status === "overdue") return `Overdue since ${shortDate(s.dueDate)}`;
  return s.daysToDue === 0 ? "Due today" : `Due in ${s.daysToDue} day${s.daysToDue === 1 ? "" : "s"} · ${shortDate(s.dueDate)}`;
}

/**
 * `onOpen` makes the card a tap target (e.g. to show its spending). Clicks on inner controls — and
 * on anything rendered in a portal, like dialogs opened from the tile — are left alone.
 */
export function CreditCardTile({ c, onEdit, action, onOpen }: { c: CardSummary; onEdit: () => void; action?: React.ReactNode; onOpen?: () => void }) {
  const { openQuickAdd } = useUI();
  const cardProps = onOpen
    ? {
        onClick: (e: React.MouseEvent<HTMLDivElement>) => {
          const t = e.target as HTMLElement;
          if (!e.currentTarget.contains(t) || t.closest("button, a, input, select, textarea, label, [role=button]")) return;
          if (window.getSelection()?.toString()) return; // selecting text, not tapping
          onOpen();
        },
        className: "cursor-pointer transition-colors hover:border-border-strong",
      }
    : { className: "" };
  // Keyboard / screen-reader entry point for the same action.
  const openLabel = `Show spending on ${c.name}`;
  const head = (
    <div className="flex items-start gap-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl text-white" style={{ background: c.color ?? "var(--surface-3)" }}>
        <CreditCard className="size-4" />
      </span>
      <button onClick={onEdit} className="min-w-0 flex-1 text-left" title="Edit card">
        <div className="truncate text-sm font-semibold">{c.name}</div>
        <div className="truncate text-xs text-subtle">
          {c.institution ? `${c.institution} · ` : ""}
          {c.configured ? `Cycle starts ${ordinal(c.statementDay)} · due ${ordinal(c.dueDay)}` : "Billing cycle not set"}
        </div>
      </button>
      {action ?? (
        <Button size="icon" variant="ghost" className="size-8" onClick={onEdit} aria-label="Edit card">
          <Pencil className="size-3.5" />
        </Button>
      )}
    </div>
  );

  if (!c.configured)
    return (
      <Card onClick={cardProps.onClick} className={cx("flex flex-col p-4", cardProps.className)}>
        {head}
        <OpenArea onOpen={onOpen} label={openLabel} className="mt-4">
          <Money cents={c.owed} currency={c.currency} className={cx("text-xl font-semibold", c.owed > 0 && "text-neg-fg")} />
          <div className="text-[11px] text-subtle">currently owed</div>
        </OpenArea>
        <Button size="sm" variant="secondary" className="mt-4 self-start" onClick={onEdit}>
          <CalendarClock className="size-3.5" /> Set statement & due day
        </Button>
        <CashbackRow cardId={c.id} />
      </Card>
    );

  const s = c.lastStatement;
  const cyc = c.currentCycle;
  const tone = s.status === "overdue" ? "neg" : s.status === "due" ? (s.daysToDue <= 5 ? "warn" : "accent") : "pos";
  const max = Math.max(...c.history.map((h) => h.spent), 1);
  return (
    <Card onClick={cardProps.onClick} className={cx("flex flex-col p-4", cardProps.className)}>
      {head}

      <OpenArea onOpen={onOpen} label={openLabel} className="mt-4 grid grid-cols-2 gap-3">
        <div>
          <div className="text-[11px] font-medium text-subtle">Statement balance</div>
          <Money cents={s.status === "due" || s.status === "overdue" ? s.due : s.balance} currency={c.currency} className="mt-0.5 block text-xl font-semibold tracking-tight" />
          <Badge tone={tone} className="mt-1">
            {s.status === "paid" || s.status === "nothing" ? <CircleCheck className="size-3" /> : s.status === "overdue" ? <CircleAlert className="size-3" /> : <CalendarClock className="size-3" />}
            {dueText(c)}
          </Badge>
          {s.cashback > 0 && (
            <div className="mt-1 text-[11px] text-subtle">
              after <Money cents={s.cashback} currency={c.currency} tone="pos" /> cashback credited
            </div>
          )}
        </div>
        <div>
          <div className="text-[11px] font-medium text-subtle">This cycle so far</div>
          <Money cents={cyc.spent} currency={c.currency} className="mt-0.5 block text-xl font-semibold tracking-tight" />
          <div className="mt-1 text-[11px] text-subtle">
            {shortDate(cyc.from)} → {shortDate(cyc.closes)} · closes in {cyc.daysLeft}d
          </div>
        </div>
      </OpenArea>

      {/* Spend per statement: last 6 closed + the open cycle (lighter). */}
      <div className="mt-4">
        <div className="flex h-14 items-end gap-1" role="img" aria-label="Spending per statement">
          {c.history.map((h) => (
            <div key={h.closes} className="group relative flex h-full flex-1 flex-col justify-end">
              <div className={cx("w-full rounded-t-[3px]", h.open ? "bg-accent/35" : "bg-accent/80")} style={{ height: `${Math.max(3, (h.spent / max) * 100)}%` }} />
              <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded-md border border-border bg-surface px-2 py-1 text-[11px] whitespace-nowrap shadow-lg group-hover:block">
                {h.open ? "Open cycle" : `Statement ${shortDate(h.closes)}`}: <b data-private>{money(h.spent, { currency: c.currency })}</b>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[10px] text-subtle">
          <span>{shortDate(c.history[0].closes)}</span>
          <span>spend per statement</span>
          <span>now</span>
        </div>
      </div>

      {c.creditLimit > 0 && (
        <div className="mt-3">
          <div className="flex justify-between text-[11px] text-subtle">
            <span>
              <span data-private>{money(c.owed, { decimals: 0, currency: c.currency })}</span> of <span data-private>{money(c.creditLimit, { decimals: 0, currency: c.currency })}</span> limit
            </span>
            <span className="num">{pct(c.utilization)}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div className={cx("h-full rounded-full", (c.utilization ?? 0) > 0.7 ? "bg-neg" : (c.utilization ?? 0) > 0.3 ? "bg-warn" : "bg-pos")} style={{ width: `${Math.min(100, (c.utilization ?? 0) * 100)}%` }} />
          </div>
        </div>
      )}

      <CashbackRow cardId={c.id} />

      <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
        <span className="min-w-0 flex-1 truncate text-[11px] text-subtle">
          {cyc.top.length ? `Top: ${cyc.top.map((t) => t.name ?? "Uncategorized").join(", ")}` : `${cyc.count} transactions this cycle`}
        </span>
        {(s.status === "due" || s.status === "overdue") && (
          <Button size="sm" variant="primary" onClick={() => openQuickAdd({ tab: "transfer", toAccountId: c.id, amount: s.due, note: `${c.name} payment` })}>
            Pay {money(s.due, { decimals: 0, currency: c.currency })}
          </Button>
        )}
      </div>
    </Card>
  );
}

/** The balance area: a real button when the tile is openable (keyboard + screen readers), else a plain div. */
function OpenArea({ onOpen, label, className, children }: { onOpen?: () => void; label: string; className?: string; children: React.ReactNode }) {
  if (!onOpen) return <div className={className}>{children}</div>;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className={cx("-m-1 rounded-xl p-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent", className)}
    >
      {children}
    </div>
  );
}
