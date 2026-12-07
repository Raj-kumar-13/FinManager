import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { AnalyticsCategory } from "@/lib/api";
import { toSlices } from "@/lib/analytics";
import { money, pct } from "@/lib/format";
import { Donut } from "./charts";
import { CategoryIcon } from "./icons";
import { cx } from "./ui";

/**
 * "Where the money went": donut (top categories + Other) and a full ranked list.
 * Selecting a category (slice or row) reports its id — used to filter the ledger.
 */
export function SpendingBreakdown({
  totals,
  categories,
  selected,
  onSelect,
  average,
  averageLabel = "avg",
  centerLabel = "Spent",
  emptyText = "No spending in this period.",
  layout = "stacked",
  subTotals,
  positiveIsGood = false,
  currency,
}: {
  totals: Record<string, number>;
  categories: AnalyticsCategory[];
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  average?: Record<string, number>;
  averageLabel?: string;
  centerLabel?: string;
  emptyText?: string;
  layout?: "stacked" | "side";
  /** Leaf-category totals; when given, categories with subcategories can be expanded. */
  subTotals?: Record<string, number>;
  /** True for income (higher = green, lower = red); false for spending (higher = red, lower = green). */
  positiveIsGood?: boolean;
  /** Currency of the totals (default: base currency) — e.g. a USD account's own view. */
  currency?: string;
}) {
  const { slices, all } = useMemo(() => toSlices(totals, categories), [totals, categories]);
  const total = all.reduce((s, x) => s + x.value, 0);
  const max = all[0]?.value ?? 1;
  // A selected subcategory highlights its parent.
  const selectedTop = (selected && categories.find((c) => c.id === selected)?.parent) || selected;
  const selectedSlice = slices.find((s) => s.id === selectedTop || s.members?.some((m) => m.id === selectedTop));
  const [expanded, setExpanded] = useState<string | null>(null);
  const subsOf = (id: string) => {
    if (!subTotals) return [];
    const kids = categories.filter((c) => c.parent === id);
    if (!kids.length) return [];
    return [{ id, name: "General" }, ...kids]
      .map((c) => ({ id: c.id, name: c.name, value: subTotals[c.id] ?? 0 }))
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value);
  };
  if (!all.length) return <div className="grid h-40 place-items-center text-sm text-subtle">{emptyText}</div>;
  return (
    <div className={cx("flex flex-col gap-5", layout === "side" && "lg:flex-row lg:items-start")}>
      <div className="flex justify-center lg:shrink-0">
        <Donut
          data={slices.map((s) => ({ label: s.label, value: s.value, color: s.color }))}
          selected={selectedSlice?.label ?? null}
          onSelect={(label) => {
            const s = slices.find((x) => x.label === label);
            onSelect?.(!s || s.id === "other" ? null : s.id);
          }}
          centerLabel={centerLabel}
          currency={currency}
          size={196}
          legend={false}
        />
      </div>
      <ul className="min-w-0 flex-1 space-y-0.5">
        {all.map((s) => {
          const avg = average?.[s.id];
          const diff = avg ? (s.value - avg) / avg : null;
          const subs = subsOf(s.id);
          const open = subs.length > 0 && (expanded === s.id || selectedTop === s.id);
          return (
            <li key={s.id}>
              <button
                onClick={() => {
                  if (onSelect) onSelect(selected === s.id ? null : s.id);
                  if (subs.length) setExpanded(expanded === s.id ? null : s.id);
                }}
                aria-pressed={selected === s.id}
                aria-expanded={subs.length ? open : undefined}
                className={cx("flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors", selected === s.id ? "bg-accent/10 ring-1 ring-accent/40" : "hover:bg-surface-2")}
              >
                <span className="relative">
                  <CategoryIcon icon={s.icon} className="size-8" />
                  <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-surface" style={{ background: s.color }} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="truncate">{s.label}</span>
                      {subs.length > 0 && <ChevronRight className={cx("size-3 shrink-0 text-subtle transition-transform", open && "rotate-90")} />}
                    </span>
                    <span className="flex shrink-0 items-baseline gap-2">
                      {diff != null && Math.abs(diff) >= 0.05 && (
                        <span className={cx("num text-[11px] whitespace-nowrap", (positiveIsGood ? diff > 0 : diff < 0) ? "text-pos-fg" : "text-neg-fg")} title={`${money(avg ?? 0, { currency })} ${averageLabel}`}>
                          {diff > 0 ? "▲" : "▼"}
                          {pct(Math.abs(diff), { decimals: 0 })} vs {averageLabel}
                        </span>
                      )}
                      <span className="num font-medium" data-private>
                        {money(s.value, { decimals: 0, currency })}
                      </span>
                    </span>
                  </span>
                  <span className="mt-1 flex items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
                      <span className="block h-full rounded-full" style={{ width: `${(s.value / max) * 100}%`, background: s.color }} />
                    </span>
                    <span className="num w-10 text-right text-[11px] text-muted">{pct(total ? s.value / total : 0, { decimals: 0 })}</span>
                  </span>
                </span>
              </button>
              {open && (
                <ul className="mt-0.5 mb-1.5 ml-[1.6rem] space-y-0.5 border-l border-border pl-3">
                  {subs.map((x) => (
                    <li key={x.id}>
                      <button
                        type="button"
                        onClick={() => onSelect?.(selected === x.id ? s.id : x.id)}
                        disabled={!onSelect}
                        aria-pressed={selected === x.id}
                        className={cx(
                          "flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs transition-colors disabled:cursor-default",
                          selected === x.id ? "bg-accent/10 text-fg ring-1 ring-accent/40" : "text-muted enabled:hover:bg-surface-2 enabled:hover:text-fg",
                        )}
                      >
                        <span className="flex-1 truncate">{x.name}</span>
                        <span className="num w-10 text-right text-[11px] text-subtle">{pct(s.value ? x.value / s.value : 0, { decimals: 0 })}</span>
                        <span className="num w-20 text-right font-medium" data-private>
                          {money(x.value, { decimals: 0, currency })}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
