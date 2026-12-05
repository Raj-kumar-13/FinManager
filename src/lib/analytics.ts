import type { AnalyticsCategory, AnalyticsMonth } from "./api";

export interface Slice {
  id: string;
  label: string;
  icon: string;
  value: number;
  color: string;
  members?: Slice[];
}

export const slotColor = (slot: number) => `var(--s${slot})`;

/** Sum several months' category maps into one. */
export function sumCategories(months: AnalyticsMonth[], field: "spend" | "earn" | "spendSub" | "earnSub" = "spend") {
  const out: Record<string, number> = {};
  for (const m of months) for (const [k, v] of Object.entries(m[field])) out[k] = (out[k] ?? 0) + v;
  return out;
}

/**
 * Category totals → chart slices. Categories with a stable colour slot (1–7) stay individual;
 * everything else folds into one "Other" slice (slot 8) so colours never get recycled.
 */
export function toSlices(totals: Record<string, number>, categories: AnalyticsCategory[], fold = true): { slices: Slice[]; all: Slice[] } {
  const meta = new Map(categories.map((c) => [c.id, c]));
  const all: Slice[] = Object.entries(totals)
    .filter(([, v]) => v > 0)
    .map(([id, value]) => {
      const c = meta.get(id);
      return { id, label: c?.name ?? "Unknown", icon: c?.icon ?? "circle", value, color: slotColor(c?.slot ?? 8) };
    })
    .sort((a, b) => b.value - a.value);
  if (!fold) return { slices: all, all };
  const main = all.filter((s) => (meta.get(s.id)?.slot ?? 8) < 8);
  const rest = all.filter((s) => (meta.get(s.id)?.slot ?? 8) === 8);
  const slices = [...main];
  if (rest.length === 1) slices.push(rest[0]);
  else if (rest.length > 1) slices.push({ id: "other", label: "Other", icon: "circle", value: rest.reduce((s, r) => s + r.value, 0), color: slotColor(8), members: rest });
  return { slices: slices.sort((a, b) => b.value - a.value), all };
}

/** Stacked-bar series keys: the categories holding slots 1–7 plus "Other". */
export function stackSeries(categories: AnalyticsCategory[]) {
  const main = categories.filter((c) => c.slot < 8 && c.kind === "expense").sort((a, b) => a.slot - b.slot);
  return [...main.map((c) => ({ key: c.id, label: c.name, color: slotColor(c.slot) })), { key: "other", label: "Other", color: slotColor(8) }];
}
export function stackRow(spend: Record<string, number>, categories: AnalyticsCategory[]) {
  const slotOf = new Map(categories.map((c) => [c.id, c.slot]));
  const row: Record<string, number> = { other: 0 };
  for (const [k, v] of Object.entries(spend)) {
    if (v <= 0) continue;
    const slot = slotOf.get(k) ?? 8;
    if (slot < 8) row[k] = (row[k] ?? 0) + v;
    else row.other += v;
  }
  return row;
}

/** Aggregate months into calendar years. */
export function byYear(months: AnalyticsMonth[]) {
  const map = new Map<string, AnalyticsMonth & { count: number }>();
  for (const m of months) {
    const y = m.month.slice(0, 4);
    const agg: AnalyticsMonth & { count: number } = map.get(y) ?? { month: y, income: 0, spent: 0, invested: 0, spend: {}, earn: {}, spendSub: {}, earnSub: {}, count: 0 };
    agg.income += m.income;
    agg.spent += m.spent;
    agg.invested = (agg.invested ?? 0) + (m.invested ?? 0);
    agg.count++;
    for (const [k, v] of Object.entries(m.spend)) agg.spend[k] = (agg.spend[k] ?? 0) + v;
    for (const [k, v] of Object.entries(m.earn)) agg.earn[k] = (agg.earn[k] ?? 0) + v;
    for (const [k, v] of Object.entries(m.spendSub ?? {})) agg.spendSub[k] = (agg.spendSub[k] ?? 0) + v;
    for (const [k, v] of Object.entries(m.earnSub ?? {})) agg.earnSub[k] = (agg.earnSub[k] ?? 0) + v;
    map.set(y, agg);
  }
  return [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
}
