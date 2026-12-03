import { useMemo } from "react";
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
}) {
  const { slices, all } = useMemo(() => toSlices(totals, categories), [totals, categories]);
  const total = all.reduce((s, x) => s + x.value, 0);
  const max = all[0]?.value ?? 1;
  const selectedSlice = slices.find((s) => s.id === selected || s.members?.some((m) => m.id === selected));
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
          size={196}
          legend={false}
        />
      </div>
      <ul className="min-w-0 flex-1 space-y-0.5">
        {all.map((s) => {
          const avg = average?.[s.id];
          const diff = avg ? (s.value - avg) / avg : null;
          return (
            <li key={s.id}>
              <button
                onClick={() => onSelect?.(selected === s.id ? null : s.id)}
                aria-pressed={selected === s.id}
                className={cx("flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors", selected === s.id ? "bg-accent/10 ring-1 ring-accent/40" : "hover:bg-surface-2")}
              >
                <span className="relative">
                  <CategoryIcon icon={s.icon} className="size-8" />
                  <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-surface" style={{ background: s.color }} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="truncate">{s.label}</span>
                    <span className="flex shrink-0 items-baseline gap-2">
                      {diff != null && Math.abs(diff) >= 0.05 && (
                        <span className={cx("num text-[11px] whitespace-nowrap", diff > 0 ? "text-neg-fg" : "text-pos-fg")} title={`${money(avg ?? 0)} ${averageLabel}`}>
                          {diff > 0 ? "▲" : "▼"}
                          {pct(Math.abs(diff), { decimals: 0 })} vs {averageLabel}
                        </span>
                      )}
                      <span className="num font-medium" data-private>
                        {money(s.value, { decimals: 0 })}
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
            </li>
          );
        })}
      </ul>
    </div>
  );
}
