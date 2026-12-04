import { Gift, Lightbulb } from "lucide-react";
import type { Category } from "@/lib/api";
import type { CardCashback } from "@/lib/cashbackTypes";
import { money } from "@/lib/format";
import { useAllCashback } from "./CashbackPanel";

/** Bonus rule (if any) of a card that covers this category — a parent category covers its subcategories. */
function bonusFor(cb: CardCashback, categoryId: number, categories: Category[]) {
  const parent = categories.find((c) => c.id === categoryId)?.parent_id ?? null;
  const rules = cb.rules;
  if (!rules) return null;
  const i = rules.bonus.findIndex((b) => b.categoryIds.includes(categoryId) || (parent != null && b.categoryIds.includes(parent)));
  if (i < 0) return null;
  const b = rules.bonus[i];
  const result = cb.current?.rules.find((r) => !r.base && r.name === b.name);
  const left = b.capPerPeriod != null && result ? Math.max(0, b.capPerPeriod - result.earned) : null;
  return { name: b.name, rate: b.rate, extra: rules.bonusMode === "extra", left };
}

const pct = (r: number) => `${+(r * 100).toFixed(2)}%`;
const periodWord = (cb: CardCashback) => (cb.period === "quarter" ? "quarter" : cb.period === "cycle" ? "cycle" : "month");

/**
 * Shown while adding / editing an expense: whether this card earns bonus cashback on the chosen
 * category, how much of the bonus cap is left — and if another card would earn a bonus instead.
 */
export function CashbackHint({ accountId, categoryId, categories }: { accountId: number | undefined; categoryId: number | null; categories: Category[] }) {
  const { data: all } = useAllCashback();
  if (!all || !categoryId) return null;
  const here = all.find((c) => c.cardId === accountId);
  const hit = here ? bonusFor(here, categoryId, categories) : null;
  if (here && hit) {
    const full = hit.left === 0;
    return (
      <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-pos/10 px-2.5 py-1.5 text-[11px] text-pos-fg">
        <Gift className="mt-px size-3.5 shrink-0" />
        <span>
          <span className="font-semibold">{hit.name}</span>: {pct(hit.rate)}
          {hit.extra ? " extra" : ""} cashback on {here.name}
          {hit.left != null && (full ? ` — bonus cap reached this ${periodWord(here)}` : ` · ${money(hit.left)} of bonus left this ${periodWord(here)}`)}
        </span>
      </p>
    );
  }
  // Another card would earn a bonus on this category.
  const other = all
    .filter((c) => c.cardId !== accountId)
    .map((c) => ({ c, b: bonusFor(c, categoryId, categories) }))
    .find((x) => x.b && x.b.left !== 0);
  if (!other?.b) return null;
  return (
    <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-surface-2 px-2.5 py-1.5 text-[11px] text-muted">
      <Lightbulb className="mt-px size-3.5 shrink-0 text-warn-fg" />
      <span>
        Tip: <span className="font-medium text-fg">{other.c.name}</span> earns {pct(other.b.rate)}
        {other.b.extra ? " extra" : ""} cashback on {other.b.name}.
      </span>
    </p>
  );
}
