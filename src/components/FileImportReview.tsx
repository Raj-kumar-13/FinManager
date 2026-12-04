import { useDeferredValue, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, RotateCcw, Search, Undo2, X } from "lucide-react";
import type { Overrides, RowOverride } from "@/lib/importTypes";
import { shortDate } from "@/lib/format";
import { Badge, Button, Card, CardHeader, Chip, Input, cx } from "./ui";

/** The fields every reviewable import row has (Money Manager rows, broker rows). */
export interface ReviewRow {
  id: string;
  status: string; // "new" | "duplicate" | "skipped" | (broker) "fees"
  date: string;
  merchant: string;
  note: string;
}

const isDup = (r: ReviewRow) => r.status === "duplicate";
/** Whether a row will be left out: your choice in this review, else what you chose in an earlier import. */
export const isRemoved = (r: ReviewRow, ov: Overrides) => !isDup(r) && (ov[r.id]?.skip ?? r.status === "skipped");
export const isIncluded = (r: ReviewRow, ov: Overrides) => !isDup(r) && !isRemoved(r, ov);
const isEdited = (r: ReviewRow, o: RowOverride | undefined) => !!o && ((o.merchant !== undefined && o.merchant !== r.merchant) || (o.note !== undefined && o.note !== r.note));

/** Only what differs from the defaults goes to the server. */
export function overridesFor(rows: ReviewRow[], ov: Overrides): Overrides {
  const out: Overrides = {};
  for (const r of rows) {
    const o = ov[r.id];
    if (!o || isDup(r)) continue;
    const x: RowOverride = {};
    if (o.skip !== undefined && o.skip !== (r.status === "skipped")) x.skip = o.skip;
    if (o.merchant !== undefined && o.merchant.trim() !== r.merchant) x.merchant = o.merchant;
    if (o.note !== undefined && o.note.trim() !== r.note) x.note = o.note;
    if (Object.keys(x).length) out[r.id] = x;
  }
  return out;
}

export function reviewCounts(rows: ReviewRow[], ov: Overrides) {
  let included = 0,
    removed = 0,
    edited = 0,
    duplicates = 0;
  for (const r of rows) {
    if (isDup(r)) duplicates++;
    else if (isRemoved(r, ov)) removed++;
    else {
      included++;
      if (isEdited(r, ov[r.id])) edited++;
    }
  }
  return { included, removed, edited, duplicates, candidates: included + removed };
}

type Filter = "all" | "new" | "edited" | "removed" | "duplicate";
const PAGE = 50;

function EditCell({ value, original, onChange, placeholder, label, disabled }: { value: string; original: string; onChange: (v: string | undefined) => void; placeholder?: string; label: string; disabled?: boolean }) {
  const changed = value !== original;
  return (
    <div className="relative min-w-0">
      <Input
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === original ? undefined : e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        title={changed ? `Was: ${original || "(empty)"}` : undefined}
        className={cx("h-8 text-xs", changed && "border-accent/60 bg-accent/10 pr-7", disabled && "opacity-60")}
        data-private
      />
      {changed && !disabled && (
        <button type="button" onClick={() => onChange(undefined)} className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-subtle hover:text-fg" title={`Reset to “${original || "(empty)"}”`} aria-label={`Reset ${label}`}>
          <RotateCcw className="size-3" />
        </button>
      )}
    </div>
  );
}

/**
 * Full row review before an import: search, filter, remove/restore rows, edit the text a row lands with.
 * Duplicates (already imported) are shown read-only.
 */
export function ImportReview<R extends ReviewRow>({
  rows,
  overrides,
  onChange,
  searchText,
  context,
  amount,
  merchantEditable = () => true,
  merchantLabel = "Description",
  readonlyMerchant,
  badge,
  noun = "rows",
}: {
  rows: R[];
  overrides: Overrides;
  onChange: (ov: Overrides) => void;
  searchText: (r: R) => string;
  /** What/where: account, category, type… */
  context: (r: R) => React.ReactNode;
  amount: (r: R) => React.ReactNode;
  merchantEditable?: (r: R) => boolean;
  merchantLabel?: string;
  /** Shown instead of the description input when it isn't editable (e.g. a trade). */
  readonlyMerchant?: (r: R) => React.ReactNode;
  badge?: (r: R) => React.ReactNode;
  noun?: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim().toLowerCase());
  const [page, setPage] = useState(0);

  const counts = useMemo(() => reviewCounts(rows, overrides), [rows, overrides]);
  const haystack = useMemo(() => new Map(rows.map((r) => [r.id, `${searchText(r)} ${r.merchant} ${r.note} ${r.date}`.toLowerCase()])), [rows, searchText]);

  const shown = useMemo(
    () =>
      rows.filter((r) => {
        const o = overrides[r.id];
        if (filter === "new" && !isIncluded(r, overrides)) return false;
        if (filter === "removed" && !isRemoved(r, overrides)) return false;
        if (filter === "duplicate" && !isDup(r)) return false;
        if (filter === "edited" && !(isIncluded(r, overrides) && isEdited(r, o))) return false;
        if (!q) return true;
        const h = `${haystack.get(r.id)} ${o?.merchant ?? ""} ${o?.note ?? ""}`.toLowerCase();
        return q.split(/\s+/).every((t) => h.includes(t));
      }),
    [rows, overrides, filter, q, haystack],
  );
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const p = Math.min(page, pages - 1);
  const slice = shown.slice(p * PAGE, p * PAGE + PAGE);

  const set = (id: string, patch: Partial<RowOverride>) => {
    const next = { ...(overrides[id] ?? {}), ...patch };
    for (const k of Object.keys(next) as (keyof RowOverride)[]) if (next[k] === undefined) delete next[k];
    const ov = { ...overrides };
    if (Object.keys(next).length) ov[id] = next;
    else delete ov[id];
    onChange(ov);
  };
  const bulk = (skip: boolean) => {
    const ov = { ...overrides };
    for (const r of shown) if (!isDup(r)) ov[r.id] = { ...(ov[r.id] ?? {}), skip };
    onChange(ov);
  };
  const shownActionable = shown.filter((r) => !isDup(r));
  const go = (f: Filter) => (setFilter(f), setPage(0));

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Review rows"
        subtitle={
          <>
            Importing <b className="num text-fg">{counts.included.toLocaleString()}</b> of {counts.candidates.toLocaleString()} {noun}
            {counts.removed > 0 && ` · ${counts.removed.toLocaleString()} removed`}
            {counts.edited > 0 && ` · ${counts.edited.toLocaleString()} edited`}
            {counts.duplicates > 0 && ` · ${counts.duplicates.toLocaleString()} already imported`}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 pb-3 md:px-5">
        <div className="relative min-w-48 flex-1 basis-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-subtle" />
          <Input value={query} onChange={(e) => (setQuery(e.target.value), setPage(0))} placeholder="Search description, note, account, category…" className="h-8 pl-8 text-xs" aria-label="Search rows" />
          {query && (
            <button type="button" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-subtle hover:text-fg" aria-label="Clear search">
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Chip active={filter === "all"} onClick={() => go("all")} count={rows.length}>
            All
          </Chip>
          <Chip active={filter === "new"} onClick={() => go("new")} count={counts.included}>
            New
          </Chip>
          {counts.edited > 0 && (
            <Chip active={filter === "edited"} onClick={() => go("edited")} count={counts.edited}>
              Edited
            </Chip>
          )}
          <Chip active={filter === "removed"} onClick={() => go("removed")} count={counts.removed} tone="warn">
            Removed
          </Chip>
          <Chip active={filter === "duplicate"} onClick={() => go("duplicate")} count={counts.duplicates}>
            Duplicates
          </Chip>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs text-muted md:px-5">
        <span>
          {shown.length.toLocaleString()} shown{q || filter !== "all" ? ` of ${rows.length.toLocaleString()}` : ""}
        </span>
        <span className="ml-auto flex gap-1.5">
          <Button size="sm" variant="ghost" disabled={!shownActionable.some((r) => isIncluded(r, overrides))} onClick={() => bulk(true)}>
            <X className="size-3.5" /> Remove all shown
          </Button>
          <Button size="sm" variant="ghost" disabled={!shownActionable.some((r) => isRemoved(r, overrides))} onClick={() => bulk(false)}>
            <Undo2 className="size-3.5" /> Restore all shown
          </Button>
        </span>
      </div>

      <div className="hidden grid-cols-[28px_minmax(0,1.1fr)_minmax(0,1.2fr)_minmax(0,1fr)_120px] gap-x-3 border-y border-border bg-surface-2/50 px-4 py-1.5 text-[11px] font-medium tracking-wide text-subtle uppercase sm:grid md:px-5">
        <span />
        <span>Date · details</span>
        <span>{merchantLabel}</span>
        <span>Note</span>
        <span className="text-right">Amount</span>
      </div>
      <ul>
        {slice.map((r) => {
          const o = overrides[r.id];
          const dup = isDup(r);
          const removed = isRemoved(r, overrides);
          const locked = dup || removed;
          return (
            <li
              key={r.id}
              className={cx(
                "grid grid-cols-[28px_minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 border-b border-border/60 px-4 py-2 last:border-0 sm:grid-cols-[28px_minmax(0,1.1fr)_minmax(0,1.2fr)_minmax(0,1fr)_120px] sm:items-center md:px-5",
                removed && "bg-warn/5",
                dup && "opacity-55",
              )}
            >
              <span className="pt-0.5 sm:pt-0">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-accent)]"
                  checked={!dup && !removed}
                  disabled={dup}
                  onChange={(e) => set(r.id, { skip: !e.target.checked })}
                  aria-label={dup ? "Already imported" : removed ? "Removed — tick to import" : "Will be imported — untick to remove"}
                  title={dup ? "Already imported" : removed ? (r.status === "skipped" && o?.skip === undefined ? "You removed this in an earlier import — tick to import it" : "Removed — tick to import") : "Untick to leave this row out"}
                />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="whitespace-nowrap text-muted">
                    {shortDate(r.date)} {r.date.slice(0, 4)}
                  </span>
                  {dup && <Badge>already imported</Badge>}
                  {removed && <Badge tone="warn">{r.status === "skipped" && o?.skip === undefined ? "removed earlier" : "removed"}</Badge>}
                  {badge?.(r)}
                </div>
                <div className={cx("mt-0.5 min-w-0 truncate text-xs", removed && "line-through decoration-subtle")}>{context(r)}</div>
              </div>
              <div className="order-3 col-span-2 col-start-2 min-w-0 sm:order-none sm:col-span-1 sm:col-start-auto">
                {merchantEditable(r) ? (
                  <EditCell value={o?.merchant ?? r.merchant} original={r.merchant} onChange={(v) => set(r.id, { merchant: v })} label={`${merchantLabel} for row on ${r.date}`} disabled={locked} placeholder={merchantLabel} />
                ) : (
                  <div className="truncate text-sm">{readonlyMerchant?.(r)}</div>
                )}
              </div>
              <div className="order-4 col-span-2 col-start-2 min-w-0 sm:order-none sm:col-span-1 sm:col-start-auto">
                <EditCell value={o?.note ?? r.note} original={r.note} onChange={(v) => set(r.id, { note: v })} label={`Note for row on ${r.date}`} disabled={locked} placeholder="Add a note" />
              </div>
              <div className={cx("order-2 text-right text-sm sm:order-none", removed && "line-through decoration-subtle")}>{amount(r)}</div>
            </li>
          );
        })}
        {!slice.length && <li className="px-5 py-8 text-center text-sm text-muted">{rows.length ? "No rows match" : "No rows in this file"}</li>}
      </ul>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-2 text-xs text-muted md:px-5">
          <span className="num">
            {(p * PAGE + 1).toLocaleString()}–{Math.min(shown.length, p * PAGE + PAGE).toLocaleString()} of {shown.length.toLocaleString()}
          </span>
          <Button size="icon" variant="ghost" disabled={p === 0} onClick={() => setPage(p - 1)} aria-label="Previous page">
            <ChevronLeft className="size-4" />
          </Button>
          <Button size="icon" variant="ghost" disabled={p >= pages - 1} onClick={() => setPage(p + 1)} aria-label="Next page">
            <ChevronRight className="size-4" />
          </Button>
        </div>
      )}
    </Card>
  );
}
