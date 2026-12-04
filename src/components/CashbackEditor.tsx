import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown, Plus, Trash2 } from "lucide-react";
import { post, put, type Category } from "@/lib/api";
import { useAction, useCategories } from "@/lib/queries";
import { parseMoneyInput } from "@/lib/format";
import type { CardCashback, RewardPeriod, RewardRules } from "@/lib/cashbackTypes";
import { Button, Field, Input, Segmented, Select, cx } from "./ui";
import { CategoryIcon } from "./icons";

// ── Draft (form strings) ⇄ rules ─────────────────────────────────────────
interface TierDraft {
  min: string;
  rate: string;
  cap: string;
}
interface BonusDraft {
  name: string;
  cats: number[];
  kws: string[]; // kept from older rules; not edited here
  rate: string;
  cap: string;
}
interface Draft {
  period: RewardPeriod;
  quarterStart: number;
  tiers: TierDraft[];
  minTx: string;
  bonusMode: "instead" | "extra";
  bonus: BonusDraft[];
  cap: string;
  exclude: number[];
  note: string;
}

const pctStr = (r: number | null | undefined) => (r == null || r === 0 ? "" : String(+(r * 100).toFixed(4)));
const centsStr = (c: number | null | undefined) => (c == null || c === 0 ? "" : String(c / 100));
const emptyTier = (): TierDraft => ({ min: "", rate: "", cap: "" });
const emptyBonus = (): BonusDraft => ({ name: "", cats: [], kws: [], rate: "", cap: "" });

function toDraft(r: RewardRules | null): Draft {
  // Older rules (flat base rate + minimum spend) become a single tier.
  const tiers: TierDraft[] = r?.tiers?.length
    ? r.tiers.map((t) => ({ min: centsStr(t.minMonthly), rate: pctStr(t.rate), cap: centsStr(t.cap) }))
    : [{ min: centsStr(r?.minSpend?.amount), rate: pctStr(r?.baseRate), cap: "" }];
  return {
    period: r?.period ?? "month",
    quarterStart: r?.quarterStartMonth ?? 1,
    tiers,
    minTx: r?.minTransactions ? String(r.minTransactions) : "",
    bonusMode: r?.bonusMode ?? "instead",
    bonus: (r?.bonus ?? []).map((b) => ({ name: b.name, cats: b.categoryIds, kws: b.merchantKeywords, rate: pctStr(b.rate), cap: centsStr(b.capPerPeriod) })),
    cap: centsStr(r?.capPerPeriod),
    exclude: r?.excludeCategoryIds ?? [],
    note: r?.note ?? "",
  };
}

const TEMPLATE_NOTE = "Template — fill in the rates and caps from your card's current terms.";
const TEMPLATES: { label: string; hint: string; draft: Draft }[] = [
  {
    label: "Quarterly with spend tiers",
    hint: "e.g. UOB One — hit a tier's minimum in every month of the quarter; extra cashback on selected categories",
    draft: {
      period: "quarter",
      quarterStart: 1,
      tiers: [
        { min: "600", rate: "", cap: "" },
        { min: "1000", rate: "", cap: "" },
        { min: "2000", rate: "", cap: "" },
      ],
      minTx: "10",
      bonusMode: "extra",
      bonus: [emptyBonus()],
      cap: "",
      exclude: [],
      note: TEMPLATE_NOTE,
    },
  },
  {
    label: "Monthly / per statement cycle",
    hint: "e.g. MariBank — a base rate, higher rate on some categories",
    draft: { period: "cycle", quarterStart: 1, tiers: [emptyTier()], minTx: "", bonusMode: "instead", bonus: [emptyBonus()], cap: "", exclude: [], note: TEMPLATE_NOTE },
  },
];

function parsePct(s: string, label: string, required = false): number {
  if (!s.trim()) {
    if (required) throw new Error(`${label}: enter a rate`);
    return 0;
  }
  const n = Number(s.replace("%", ""));
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error(`${label}: rate must be between 0 and 100%`);
  return n / 100;
}
function parseCents(s: string, label: string): number | null {
  if (!s.trim()) return null;
  const c = parseMoneyInput(s);
  if (c == null || c < 0) throw new Error(`${label}: enter an amount`);
  return c;
}

function fromDraft(d: Draft): RewardRules {
  const minTx = d.minTx.trim() ? Math.round(Number(d.minTx)) : null;
  if (minTx != null && !(minTx > 0)) throw new Error("Minimum purchases: enter a whole number");
  const tiers = d.tiers
    .filter((t) => t.min.trim() || t.rate.trim() || t.cap.trim())
    .map((t, i) => ({ minMonthly: parseCents(t.min, `Tier ${i + 1} minimum`) ?? 0, rate: parsePct(t.rate, `Tier ${i + 1}`, true), cap: parseCents(t.cap, `Tier ${i + 1} cap`) }));
  // One tier with no minimum and no cap is just a flat base rate.
  const flat = tiers.length <= 1 && !tiers[0]?.minMonthly && tiers[0]?.cap == null && !minTx;
  return {
    period: d.period,
    quarterStartMonth: d.quarterStart,
    baseRate: flat ? (tiers[0]?.rate ?? 0) : 0,
    tiers: flat ? [] : tiers,
    minTransactions: minTx,
    minSpend: null,
    minSpendGates: "all",
    bonusMode: d.bonusMode,
    capPerPeriod: parseCents(d.cap, "Overall cap"),
    excludeCategoryIds: d.exclude,
    note: d.note.trim(),
    bonus: d.bonus
      .filter((b) => b.cats.length || b.kws.length || b.rate.trim())
      .map((b, i) => {
        const name = b.name.trim() || `Bonus ${i + 1}`;
        if (!b.cats.length && !b.kws.length) throw new Error(`${name}: pick at least one category`);
        return { name, categoryIds: b.cats, merchantKeywords: b.kws, match: "any" as const, rate: parsePct(b.rate, name, true), capPerPeriod: parseCents(b.cap, `${name} cap`) };
      }),
  };
}

// ── Editor ────────────────────────────────────────────────────────────────
export function CashbackEditor({ data, onDone }: { data: CardCashback; onDone: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(data.rules));
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(!!(data.rules?.excludeCategoryIds.length || data.rules?.capPerPeriod));
  const save = useAction((rules: RewardRules | null) => put(`/cards/${data.cardId}/rewards`, { rules }), { success: (_, r) => (r ? "Cashback rules saved" : "Cashback tracking removed") });
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const setTier = (i: number, patch: Partial<TierDraft>) => setD((x) => ({ ...x, tiers: x.tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)) }));
  const setBonus = (i: number, patch: Partial<BonusDraft>) => setD((x) => ({ ...x, bonus: x.bonus.map((b, j) => (j === i ? { ...b, ...patch } : b)) }));
  const quarterly = d.period === "quarter";
  const per = quarterly ? "quarter" : d.period === "cycle" ? "cycle" : "month";
  const inWhen = quarterly ? "every month of the quarter" : d.period === "cycle" ? "the statement cycle" : "the month";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const rules = fromDraft(d);
      setError(null);
      save.mutate(rules, { onSuccess: onDone });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      {!data.rules && (
        <div>
          <div className="mb-2 text-xs font-medium text-muted">Start from a template</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {TEMPLATES.map((t) => (
              <button key={t.label} type="button" onClick={() => setD(t.draft)} className="rounded-xl border border-border bg-surface-2 p-3 text-left transition-colors hover:border-border-strong">
                <div className="text-sm font-medium">{t.label}</div>
                <div className="mt-0.5 text-[11px] text-subtle">{t.hint}</div>
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-subtle">Templates only set up the structure. Fill in the rates and caps from your card's current terms — banks change them.</p>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Cashback is paid per">
          <Segmented
            value={d.period}
            onChange={(period) => set({ period })}
            options={[
              { value: "month", label: "Month" },
              { value: "cycle", label: "Statement cycle" },
              { value: "quarter", label: "Quarter" },
            ]}
          />
        </Field>
        {quarterly && (
          <Field label="Quarters run">
            <Select value={d.quarterStart} onChange={(e) => set({ quarterStart: Number(e.target.value) })}>
              <option value={1}>Jan–Mar · Apr–Jun · Jul–Sep · Oct–Dec</option>
              <option value={2}>Feb–Apr · May–Jul · Aug–Oct · Nov–Jan</option>
              <option value={3}>Mar–May · Jun–Aug · Sep–Nov · Dec–Feb</option>
            </Select>
          </Field>
        )}
      </div>
      {d.period === "cycle" && data.cycleFallback && <p className="-mt-3 text-[11px] text-warn-fg">This card has no statement day yet, so calendar months are used. Set it via Edit card.</p>}

      {/* Base cashback / spend tiers */}
      <section className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <div className="text-xs font-medium text-muted">{d.tiers.length > 1 ? "Base cashback tiers" : "Base cashback"}</div>
            <div className="text-[11px] text-subtle">
              {d.tiers.length > 1 ? `The highest tier you reach in ${inWhen} applies. Miss it in any month and that tier doesn't count.` : "Leave the minimum blank if there isn't one."}
            </div>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => set({ tiers: [...d.tiers, emptyTier()] })}>
            <Plus className="size-3.5" /> Tier
          </Button>
        </div>
        <div className="rounded-xl border border-border bg-surface-2/50 p-2">
          <div className="grid grid-cols-[1fr_4.5rem_1fr_2rem] gap-2 px-1 pb-1 text-[11px] text-subtle">
            <span>Min. spend {quarterly ? "each month" : `in the ${per}`}</span>
            <span>Rate %</span>
            <span>Cap per {per}</span>
            <span />
          </div>
          {d.tiers.map((t, i) => (
            <div key={i} className="grid grid-cols-[1fr_4.5rem_1fr_2rem] items-center gap-2 py-0.5">
              <Input inputMode="decimal" value={t.min} onChange={(e) => setTier(i, { min: e.target.value })} placeholder="None" className="h-8" aria-label={`Tier ${i + 1} minimum`} />
              <Input inputMode="decimal" value={t.rate} onChange={(e) => setTier(i, { rate: e.target.value })} placeholder="%" className="h-8" aria-label={`Tier ${i + 1} rate`} />
              <Input inputMode="decimal" value={t.cap} onChange={(e) => setTier(i, { cap: e.target.value })} placeholder="No cap" className="h-8" aria-label={`Tier ${i + 1} cap`} />
              {d.tiers.length > 1 ? (
                <button type="button" onClick={() => set({ tiers: d.tiers.filter((_, j) => j !== i) })} className="grid size-8 place-items-center rounded-md text-subtle hover:bg-surface-3 hover:text-fg" aria-label="Remove tier">
                  <Trash2 className="size-3.5" />
                </button>
              ) : (
                <span />
              )}
            </div>
          ))}
        </div>
        <label className="flex items-center gap-2 text-xs text-muted">
          <span className="shrink-0">At least</span>
          <span className="w-16 shrink-0">
            <Input inputMode="numeric" value={d.minTx} onChange={(e) => set({ minTx: e.target.value })} placeholder="0" className="h-8" />
          </span>
          <span>purchases {quarterly ? "each month" : `in the ${per}`} to qualify</span>
        </label>
      </section>

      {/* Bonus categories */}
      <section className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <div className="text-xs font-medium text-muted">Bonus categories</div>
            <div className="text-[11px] text-subtle">Categories or subcategories that earn more. Add a subcategory with “+ Sub” in the list (e.g. Food → GrabFood).</div>
          </div>
          <Button type="button" size="sm" variant="ghost" onClick={() => set({ bonus: [...d.bonus, emptyBonus()] })}>
            <Plus className="size-3.5" /> Bonus
          </Button>
        </div>
        {d.bonus.map((b, i) => (
          <div key={i} className="space-y-2 rounded-xl border border-border bg-surface-2/50 p-3">
            <div className="flex items-center gap-2">
              <Input value={b.name} onChange={(e) => setBonus(i, { name: e.target.value })} placeholder="Name, e.g. Dining & Grab" className="h-8 flex-1" />
              <button type="button" onClick={() => set({ bonus: d.bonus.filter((_, j) => j !== i) })} className="grid size-8 place-items-center rounded-md text-subtle hover:bg-surface-3 hover:text-fg" aria-label="Remove bonus">
                <Trash2 className="size-4" />
              </button>
            </div>
            <CategoryMultiSelect value={b.cats} onChange={(cats) => setBonus(i, { cats })} placeholder="Pick categories / subcategories" />
            <div className="grid grid-cols-2 gap-2">
              <Field label={d.bonusMode === "extra" ? "Extra rate %" : "Rate %"}>
                <Input inputMode="decimal" value={b.rate} onChange={(e) => setBonus(i, { rate: e.target.value })} placeholder="%" className="h-8" />
              </Field>
              <Field label={`Bonus cap per ${per}`}>
                <Input inputMode="decimal" value={b.cap} onChange={(e) => setBonus(i, { cap: e.target.value })} placeholder="No cap" className="h-8" />
              </Field>
            </div>
            {b.kws.length > 0 && <p className="text-[11px] text-subtle">Also matches merchants containing: {b.kws.join(", ")}</p>}
          </div>
        ))}
        {d.bonus.length > 0 && (
          <Field label="Bonus rate is">
            <Select value={d.bonusMode} onChange={(e) => set({ bonusMode: e.target.value as Draft["bonusMode"] })}>
              <option value="extra">Added on top of the base cashback</option>
              <option value="instead">Instead of the base rate</option>
            </Select>
          </Field>
        )}
      </section>

      {more ? (
        <>
          <Field label={`Overall cap per ${per}`} hint="Maximum total cashback. Leave blank for none.">
            <Input inputMode="decimal" value={d.cap} onChange={(e) => set({ cap: e.target.value })} placeholder="No cap" />
          </Field>
          <Field label="Never earns cashback" hint="e.g. insurance, top-ups, government payments — also don't count towards the minimum.">
            <CategoryMultiSelect value={d.exclude} onChange={(exclude) => set({ exclude })} placeholder="No exclusions" />
          </Field>
        </>
      ) : (
        <button type="button" onClick={() => setMore(true)} className="text-xs font-medium text-accent-fg hover:underline">
          + Overall cap or excluded categories
        </button>
      )}

      <Field label="Note">
        <Input value={d.note} onChange={(e) => set({ note: e.target.value })} placeholder="Optional, e.g. terms as of Dec 2026" />
      </Field>

      {error && <p className="rounded-lg bg-neg/10 px-3 py-2 text-xs text-neg-fg">{error}</p>}

      <div className="flex items-center justify-between gap-2 border-t border-border pt-4">
        {data.rules ? (
          <Button type="button" variant="danger" onClick={() => save.mutate(null, { onSuccess: onDone })}>
            Stop tracking
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" variant="primary" loading={save.isPending}>
          Save rules
        </Button>
      </div>
    </form>
  );
}

// ── Category multi-select, grouped parent → subcategories ────────────────
export function CategoryMultiSelect({ value, onChange, placeholder = "Pick categories" }: { value: number[]; onChange: (v: number[]) => void; placeholder?: string }) {
  const { data: cats = [] } = useCategories();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<number | null>(null); // parent id with the "new subcategory" input open
  const [newName, setNewName] = useState("");
  const create = useAction((v: { parentId: number; name: string }) => post<{ id: number }>("/categories", { name: v.name, kind: "expense", parentId: v.parentId }), {
    success: (_, v) => `Added ${v.name}`,
  });
  const tree = useMemo(() => {
    const exp = cats.filter((c) => c.kind === "expense");
    const kids = new Map<number, Category[]>();
    for (const c of exp) if (c.parent_id != null) kids.set(c.parent_id, [...(kids.get(c.parent_id) ?? []), c]);
    return exp.filter((c) => c.parent_id == null || !exp.some((p) => p.id === c.parent_id)).map((p) => ({ p, subs: kids.get(p.id) ?? [] }));
  }, [cats]);
  const byId = useMemo(() => new Map(cats.map((c) => [c.id, c])), [cats]);
  const sel = new Set(value);
  const toggle = (id: number, subs: Category[] = []) => {
    if (sel.has(id)) onChange(value.filter((v) => v !== id));
    else onChange([...value.filter((v) => !subs.some((s) => s.id === v)), id]); // parent supersedes its subs
  };
  const needle = q.trim().toLowerCase();
  const match = (c: Category) => !needle || c.name.toLowerCase().includes(needle);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className="flex min-h-9 w-full items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 text-left text-sm hover:border-border-strong">
          <span className="flex min-w-0 flex-1 flex-wrap gap-1">
            {value.length ? (
              value.map((id) => {
                const c = byId.get(id);
                const parent = c?.parent_id != null ? byId.get(c.parent_id) : null;
                return (
                  <span key={id} className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent-fg">
                    {parent ? `${parent.name} › ` : ""}
                    {c?.name ?? `#${id}`}
                    {c && c.parent_id == null && tree.find((t) => t.p.id === id)?.subs.length ? " (all)" : ""}
                  </span>
                );
              })
            ) : (
              <span className="text-subtle">{placeholder}</span>
            )}
          </span>
          <ChevronDown className="size-3.5 shrink-0 opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} className="z-[60] w-[min(320px,90vw)] rounded-xl border border-border bg-surface p-1 shadow-xl">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find category…" className="mb-1 h-8 w-full rounded-lg bg-surface-2 px-2.5 text-xs outline-none" />
          <ul className="max-h-72 overflow-y-auto">
            {tree
              .filter(({ p, subs }) => match(p) || subs.some(match))
              .map(({ p, subs }) => {
                const parentOn = sel.has(p.id);
                return (
                  <li key={p.id}>
                    <div className="group flex items-center">
                      <div className="min-w-0 flex-1">
                        <Option c={p} on={parentOn} onClick={() => toggle(p.id, subs)} />
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setAdding(adding === p.id ? null : p.id);
                          setNewName("");
                        }}
                        className="ml-0.5 inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[11px] text-subtle hover:bg-surface-2 hover:text-fg"
                        aria-label={`Add a subcategory to ${p.name}`}
                      >
                        <Plus className="size-3" /> Sub
                      </button>
                    </div>
                    {subs.filter((s) => match(s) || match(p)).map((s) => (
                      <Option
                        key={s.id}
                        c={s}
                        sub
                        on={parentOn || sel.has(s.id)}
                        implied={parentOn}
                        // With the whole parent ticked, tapping a subcategory narrows the selection to just it.
                        onClick={() => (parentOn ? onChange([...value.filter((v) => v !== p.id), s.id]) : toggle(s.id))}
                      />
                    ))}
                    {adding === p.id && (
                      <form
                        className="flex items-center gap-1.5 py-1 pr-1 pl-8"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const name = newName.trim();
                          if (!name) return;
                          const r = await create.mutateAsync({ parentId: p.id, name });
                          onChange([...value.filter((v) => v !== p.id), r.id]);
                          setAdding(null);
                        }}
                      >
                        <input
                          autoFocus
                          value={newName}
                          onChange={(e) => setNewName(e.target.value)}
                          placeholder={`New under ${p.name}, e.g. GrabFood`}
                          className="h-7 min-w-0 flex-1 rounded-md bg-surface-2 px-2 text-xs outline-none ring-accent focus:ring-1"
                        />
                        <Button type="submit" size="sm" variant="primary" loading={create.isPending} disabled={!newName.trim()}>
                          Add
                        </Button>
                      </form>
                    )}
                  </li>
                );
              })}
          </ul>
          {value.length > 0 && (
            <button type="button" onClick={() => onChange([])} className="mt-1 w-full rounded-lg px-2 py-1.5 text-left text-xs text-muted hover:bg-surface-2">
              Clear selection
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Option({ c, on, sub, implied, onClick }: { c: Category; on: boolean; sub?: boolean; implied?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={implied ? "Included with its parent — tap to pick only this subcategory" : undefined}
      className={cx("flex w-full items-center gap-2 rounded-lg py-1.5 pr-2 text-left text-xs hover:bg-surface-2", implied && "opacity-60", sub ? "pl-8" : "pl-2")}
    >
      {!sub && <CategoryIcon icon={c.icon} className="size-6 [&_svg]:size-3.5" />}
      <span className="flex-1 truncate">{c.name}</span>
      <span className={cx("grid size-4 place-items-center rounded border", on ? "border-accent bg-accent text-white" : "border-border-strong")}>{on && <Check className="size-3" />}</span>
    </button>
  );
}
