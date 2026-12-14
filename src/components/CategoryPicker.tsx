import { useMemo, useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import type { Category } from "@/lib/api";
import { CategoryIcon } from "./icons";
import { cx } from "./ui";

/** Top-level categories with their subcategories, most-used first (a parent's uses include its subs'). */
export function categoryTree(categories: Category[], kind?: "expense" | "income") {
  const list = kind ? categories.filter((c) => c.kind === kind) : categories;
  const subs = new Map<number, Category[]>();
  for (const c of list) if (c.parent_id) subs.set(c.parent_id, [...(subs.get(c.parent_id) ?? []), c]);
  const uses = (c: Category) => (c.uses ?? 0) + (subs.get(c.id) ?? []).reduce((s, x) => s + (x.uses ?? 0), 0);
  return list
    .filter((c) => !c.parent_id)
    .map((c) => ({ ...c, children: (subs.get(c.id) ?? []).sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0)), total: uses(c) }))
    .sort((a, b) => b.total - a.total);
}

/** One kind's categories in stored order, each top-level followed by its subcategories (for plain <select>s). */
export function orderedCats(categories: Category[], kind: string) {
  const list = categories.filter((c) => c.kind === kind);
  const tops = list.filter((c) => c.parent_id == null || !list.some((p) => p.id === c.parent_id));
  return tops.flatMap((t) => [{ c: t, sub: false }, ...list.filter((c) => c.parent_id === t.id).map((c) => ({ c, sub: true }))]);
}

/** "Travel › Flights" for a subcategory, "Travel" for a top-level one. */
export function categoryLabel(categories: Category[], id: number | null | undefined) {
  const c = categories.find((x) => x.id === id);
  if (!c) return null;
  const p = c.parent_id ? categories.find((x) => x.id === c.parent_id) : null;
  return p ? `${p.name} › ${c.name}` : c.name;
}

const chip = (active: boolean) =>
  cx(
    "inline-flex h-8 items-center gap-1.5 rounded-full border pr-3 pl-1 text-xs font-medium transition-colors",
    active ? "border-accent/60 bg-accent/15 text-fg" : "border-border bg-surface-2 text-muted hover:text-fg",
  );

/**
 * Two-step category choice: pick the category, then (if it has any) narrow it down to a
 * subcategory — "Travel" then "Flights / Hotels / Transport". Picking only the category is fine too.
 */
export function CategoryPicker({
  categories,
  kind,
  value,
  onChange,
  limit = 8,
}: {
  categories: Category[];
  kind: "expense" | "income";
  value: number | null;
  onChange: (id: number | null) => void;
  /** How many top-level categories to show before "+N more" (0 = all). */
  limit?: number;
}) {
  const tree = useMemo(() => categoryTree(categories, kind), [categories, kind]);
  const [showAll, setShowAll] = useState(false);
  const selected = categories.find((c) => c.id === value);
  const parentId = selected?.parent_id ?? selected?.id ?? null;
  const parent = tree.find((p) => p.id === parentId);
  const shown = !limit || showAll ? tree : tree.slice(0, limit).concat(tree.slice(limit).filter((p) => p.id === parentId));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {shown.map((p) => {
          const active = p.id === parentId;
          return (
            <button type="button" key={p.id} onClick={() => onChange(active ? null : p.id)} className={chip(active)} aria-pressed={active}>
              <CategoryIcon icon={p.icon} className="size-6 rounded-full [&_svg]:size-3.5" tone={active ? "pos" : "neutral"} />
              {p.name}
              {p.children.length > 0 && <ChevronRight className={cx("-mr-1 size-3 opacity-50 transition-transform", active && "rotate-90")} />}
            </button>
          );
        })}
        {limit > 0 && !showAll && tree.length > limit && (
          <button type="button" onClick={() => setShowAll(true)} className="h-8 rounded-full border border-dashed border-border-strong px-3 text-xs text-muted hover:text-fg">
            +{tree.length - limit} more
          </button>
        )}
      </div>
      {parent && parent.children.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-surface-2/50 p-1.5 animate-fade-up">
          <span className="px-1.5 text-[11px] font-medium text-subtle">{parent.name} ›</span>
          {[{ id: parent.id, name: "General" }, ...parent.children].map((s) => {
            const active = value === s.id;
            return (
              <button
                type="button"
                key={s.id}
                onClick={() => onChange(s.id)}
                aria-pressed={active}
                className={cx("h-7 rounded-full border px-2.5 text-xs font-medium transition-colors", active ? "border-accent/60 bg-accent/15 text-fg" : "border-border bg-surface text-muted hover:text-fg")}
              >
                {s.name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Compact searchable list for popovers: categories with expandable subcategories. */
export function CategoryMenu({ categories, kind, value, onPick }: { categories: Category[]; kind: "expense" | "income"; value: number | null; onPick: (id: number | null) => void }) {
  const tree = useMemo(() => categoryTree(categories, kind), [categories, kind]);
  const [q, setQ] = useState("");
  const current = categories.find((c) => c.id === value);
  const [open, setOpen] = useState<number | null>(current?.parent_id ?? current?.id ?? null);
  const needle = q.trim().toLowerCase();
  const rows = needle
    ? tree.flatMap((p) => {
        const hit = p.name.toLowerCase().includes(needle);
        const subs = p.children.filter((s) => hit || s.name.toLowerCase().includes(needle));
        return hit || subs.length ? [{ ...p, children: subs, forceOpen: subs.length > 0 }] : [];
      })
    : tree.map((p) => ({ ...p, forceOpen: false }));
  const item = "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-surface-2";
  return (
    <div>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find category…" className="mb-1 h-8 w-full rounded-lg bg-surface-2 px-2.5 text-xs outline-none" />
      <ul className="max-h-72 overflow-y-auto">
        {rows.map((p) => {
          const expanded = p.children.length > 0 && (p.forceOpen || open === p.id);
          return (
            <li key={p.id}>
              <div className="flex items-center">
                <button type="button" onClick={() => onPick(p.id)} className={item}>
                  <CategoryIcon icon={p.icon} className="size-6 [&_svg]:size-3.5" />
                  <span className="flex-1 truncate">{p.name}</span>
                  {p.id === value && <Check className="size-3.5 text-accent-fg" />}
                </button>
                {p.children.length > 0 && !p.forceOpen && (
                  <button
                    type="button"
                    onClick={() => setOpen(open === p.id ? null : p.id)}
                    aria-label={`${expanded ? "Hide" : "Show"} ${p.name} subcategories`}
                    className="grid size-7 shrink-0 place-items-center rounded-lg text-subtle hover:bg-surface-2 hover:text-fg"
                  >
                    <ChevronRight className={cx("size-3.5 transition-transform", expanded && "rotate-90")} />
                  </button>
                )}
              </div>
              {expanded && (
                <ul className="mb-1 ml-5 border-l border-border pl-1.5">
                  {p.children.map((s) => (
                    <li key={s.id}>
                      <button type="button" onClick={() => onPick(s.id)} className={item}>
                        <span className="flex-1 truncate">{s.name}</span>
                        {s.id === value && <Check className="size-3.5 text-accent-fg" />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {!rows.length && <li className="px-2 py-3 text-center text-xs text-subtle">No match</li>}
      </ul>
    </div>
  );
}
