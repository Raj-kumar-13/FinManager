import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeftRight, ArrowRight, ChevronDown, CircleCheck, FileText, TriangleAlert } from "lucide-react";
import { api } from "@/lib/api";
import type { StatementCommitResult, StatementPreview, StatementPreviewResponse } from "@/lib/importTypes";
import { useAccounts, useAction } from "@/lib/queries";
import { shortDate } from "@/lib/format";
import { Badge, Button, Card, CardHeader, Field, Input, Money, Select, cx } from "./ui";

function send<T>(path: string, file: File, fields: Record<string, string>) {
  const fd = new FormData();
  fd.append("file", file);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return api<T>(path, { method: "POST", body: fd });
}

export const previewStatement = (file: File, fields: Record<string, string> = {}) => send<StatementPreviewResponse>("/import/statement/preview", file, fields);

const FORMAT_LABEL: Record<StatementPreview["format"], string> = { "uob-card": "credit card statement", "uob-bank": "account statement" };
const period = (p: { from: string; to: string }) => `${shortDate(p.from)} – ${shortDate(p.to)} ${p.to.slice(0, 4)}`;

function Check({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} aria-label={label} className="size-4 shrink-0 accent-[var(--color-accent)]" />;
}

function Group({ title, subtitle, count, children, defaultOpen = true, tone }: { title: string; subtitle: string; count: number; children: React.ReactNode; defaultOpen?: boolean; tone?: "warn" | "pos" }) {
  const [open, setOpen] = useState(defaultOpen);
  if (!count) return null;
  return (
    <Card className="overflow-hidden">
      <button type="button" className="w-full text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <CardHeader
          title={
            <span className="flex items-center gap-2">
              {title}
              <Badge tone={tone === "warn" ? "warn" : tone === "pos" ? "pos" : "neutral"}>{count}</Badge>
            </span>
          }
          subtitle={subtitle}
          action={<ChevronDown className={cx("size-4 text-subtle transition-transform", open && "rotate-180")} />}
        />
      </button>
      {open && <ul className="divide-y divide-border/60 border-t border-border/60">{children}</ul>}
    </Card>
  );
}

/** Review of a bank / card statement against the ledger: add what's missing, correct what differs, drop what isn't real. */
export function StatementReconcile({ file, initial, onDone }: { file: File; initial: StatementPreview; onDone: () => void }) {
  const accounts = (useAccounts().data ?? []).filter((a) => !a.archived && (initial.format === "uob-card" ? a.type === "credit_card" : ["checking", "savings", "cash"].includes(a.type)));
  const [p, setP] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [include, setInclude] = useState<Record<string, boolean>>({}); // new / previously left-out rows
  const [apply, setApply] = useState<Record<string, boolean>>({}); // fix rows
  const [remove, setRemove] = useState<Record<number, boolean>>({}); // ledger rows not on the statement
  const [names, setNames] = useState<Record<string, string>>({});
  const [showMatched, setShowMatched] = useState(false);

  const reload = async (fields: { accountId?: string; section?: string }) => {
    setBusy(true);
    try {
      const r = await previewStatement(file, { section: fields.section ?? p.section, ...(fields.accountId ?? p.accountId ? { accountId: String(fields.accountId ?? p.accountId) } : {}) });
      if (r.recognized) {
        setP(r);
        setInclude({});
        setApply({});
        setRemove({});
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const added = p.rows.filter((r) => r.status === "new" || r.status === "skipped");
  const fixes = p.rows.filter((r) => r.status === "fix");
  const matched = p.rows.filter((r) => r.status === "matched");
  const isIn = (r: (typeof added)[number]) => include[r.id] ?? r.status === "new";
  const isApplied = (r: (typeof fixes)[number]) => apply[r.id] ?? true;

  const totals = useMemo(() => {
    let after = p.ledgerBalance ?? 0,
      pending = 0;
    for (const r of added) if (isIn(r)) after += r.effect;
    for (const r of fixes) if (isApplied(r)) after += r.effect;
    for (const m of p.missing) {
      if (remove[m.id]) after -= m.amount;
      else if (m.recent) pending += m.amount;
    }
    return { after, pending, counts: { add: added.filter(isIn).length, fix: fixes.filter(isApplied).length, remove: p.missing.filter((m) => remove[m.id]).length } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p, include, apply, remove]);

  const commit = useAction(
    () =>
      send<StatementCommitResult>("/import/statement/commit", file, {
        decisions: JSON.stringify({
          accountId: p.accountId,
          section: p.section,
          skip: added.filter((r) => r.status === "new" && !isIn(r)).map((r) => r.id),
          restore: added.filter((r) => r.status === "skipped" && isIn(r)).map((r) => r.id),
          keep: fixes.filter((r) => !isApplied(r)).map((r) => r.id),
          remove: p.missing.filter((m) => remove[m.id]).map((m) => m.id),
          merchants: Object.fromEntries(Object.entries(names).filter(([id, v]) => v.trim() && v !== added.find((r) => r.id === id)?.merchant)),
        }),
      }),
    {
      success: (r) =>
        [r.added && `Added ${r.added}`, r.fixed && `corrected ${r.fixed}`, r.removed && `removed ${r.removed}`, r.linked && `${r.linked} paired as transfers`].filter(Boolean).join(" · ") ||
        "Statement checked — your ledger already matches",
    },
  );

  const sectionLabel = p.sections.find((s) => s.key === p.section)?.label ?? "";
  const balanced = p.statementBalance != null && totals.after === p.statementBalance;
  const balancedLater = !balanced && p.statementBalance != null && totals.pending !== 0 && totals.after - totals.pending === p.statementBalance;
  const failed = p.checks.filter((c) => !c.ok);
  const nothing = !totals.counts.add && !totals.counts.fix && !totals.counts.remove;

  return (
    <div className="space-y-4 md:space-y-5">
      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <FileText className="size-5 text-accent-fg" />
          <div className="min-w-0">
            <div className="truncate font-semibold">{p.filename}</div>
            <div className="text-xs text-subtle">
              {p.institution} {FORMAT_LABEL[p.format]} · {period(p.period)}
              {sectionLabel && ` · ${sectionLabel} ••${p.section}`}
            </div>
          </div>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={onDone}>
            Choose another file
          </Button>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="FinManager account">
            <Select value={p.accountId ?? ""} disabled={busy} onChange={(e) => e.target.value && reload({ accountId: e.target.value })}>
              {!p.accountId && <option value="">Choose account…</option>}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.institution ? `${a.institution} · ` : ""}
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
          {p.sections.length > 1 && (
            <Field label="Card / account on this statement">
              <Select value={p.section} disabled={busy} onChange={(e) => reload({ section: e.target.value })}>
                {p.sections.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label} ••{s.key} · {s.rows} rows
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>

        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
          {p.checks.map((c) => (
            <span key={c.label} className={cx("flex items-center gap-1.5", c.ok ? "text-muted" : "text-warn-fg")} title={c.detail}>
              {c.ok ? <CircleCheck className="size-3.5 text-pos-fg" /> : <TriangleAlert className="size-3.5" />}
              {c.label}
              {!c.ok && <span className="num">· {c.detail}</span>}
            </span>
          ))}
        </div>
        {failed.length > 0 && <p className="mt-2 text-xs text-warn-fg">The rows read from this PDF don't add up to its totals — check the list carefully before applying.</p>}

        {p.accountId && p.statementBalance != null && (
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="rounded-xl border border-border bg-surface-2 px-3 py-2">
              <div className="text-[11px] text-subtle">Statement balance · {shortDate(p.period.to)}</div>
              <Money cents={p.statementBalance} className="mt-0.5 text-sm font-semibold" />
            </div>
            <div className="rounded-xl border border-border bg-surface-2 px-3 py-2">
              <div className="text-[11px] text-subtle">FinManager now</div>
              <Money cents={p.ledgerBalance} className="mt-0.5 text-sm font-semibold" />
            </div>
            <div className={cx("rounded-xl border px-3 py-2", balanced || balancedLater ? "border-pos/40 bg-pos/10" : "border-warn/40 bg-warn/10")}>
              <div className="text-[11px] text-subtle">After applying</div>
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
                <Money cents={totals.after} className="text-sm font-semibold" />
                <span className="text-[11px] text-muted">
                  {balanced ? (
                    "matches the statement"
                  ) : balancedLater ? (
                    <>
                      matches once <Money cents={totals.pending} className="text-[11px]" /> of recent charges post
                    </>
                  ) : (
                    <>
                      off by <Money cents={totals.after - p.statementBalance} className="text-[11px]" />
                    </>
                  )}
                </span>
              </div>
            </div>
          </div>
        )}
      </Card>

      {!p.accountId ? (
        <Card className="p-6 text-center text-sm text-muted">Choose the FinManager account this statement belongs to.</Card>
      ) : (
        <>
          <Group title="Missing from FinManager" subtitle="On the statement, not in your ledger — ticked rows are added" count={added.length} tone="pos">
            {added.map((r) => (
              <li key={r.id} className={cx("flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 text-sm", !isIn(r) && "opacity-60")}>
                <Check on={isIn(r)} onChange={(v) => setInclude({ ...include, [r.id]: v })} label={`Add ${r.merchant}`} />
                <span className="num w-14 shrink-0 text-xs text-muted">{shortDate(r.date)}</span>
                <div className="min-w-0 flex-1 basis-48">
                  <Input value={names[r.id] ?? r.merchant} onChange={(e) => setNames({ ...names, [r.id]: e.target.value })} className="h-8 text-xs" aria-label="Description" disabled={!isIn(r)} data-private />
                  <div className="mt-0.5 truncate text-[11px] text-subtle" title={r.description} data-private>
                    {r.description}
                  </div>
                </div>
                <span className="flex shrink-0 items-center gap-1.5">
                  {r.status === "skipped" && <Badge title="You left this row out in an earlier import">left out before</Badge>}
                  {r.transfer ? (
                    <Badge tone="accent" title={r.transfer.accountName ? `Pairs with “${r.transfer.merchant}” on ${r.transfer.accountName}` : "Recorded as a transfer (not spending or income)"}>
                      <ArrowLeftRight className="mr-1 inline size-3" />
                      {r.transfer.accountName ?? "transfer"}
                    </Badge>
                  ) : (
                    r.category && <Badge>{r.category}</Badge>
                  )}
                </span>
                <Money cents={r.amount} tone="auto" className="w-24 shrink-0 text-right" />
              </li>
            ))}
          </Group>

          <Group title="Different in FinManager" subtitle="Same transaction with another date or amount — ticked rows are corrected to the statement" count={fixes.length} tone="warn">
            {fixes.map((r) => (
              <li key={r.id} className={cx("flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 text-sm", !isApplied(r) && "opacity-60")}>
                <Check on={isApplied(r)} onChange={(v) => setApply({ ...apply, [r.id]: v })} label={`Correct ${r.merchant}`} />
                <div className="min-w-0 flex-1 basis-48">
                  <div className="truncate" data-private>
                    {r.match!.merchant || r.merchant}
                  </div>
                  <div className="truncate text-[11px] text-subtle" data-private>
                    Statement: {r.description}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-xs">
                  <span className="text-muted line-through decoration-subtle">
                    {r.fix?.date && <span className="num mr-2">{shortDate(r.match!.date)}</span>}
                    {r.fix?.amount != null && <Money cents={r.match!.amount} />}
                  </span>
                  <ArrowRight className="size-3.5 text-subtle" />
                  <span className="font-medium">
                    {r.fix?.date && <span className="num mr-2">{shortDate(r.fix.date)}</span>}
                    {r.fix?.amount != null && <Money cents={r.fix.amount} tone="auto" />}
                  </span>
                </div>
              </li>
            ))}
          </Group>

          <Group
            title="In FinManager, not on this statement"
            subtitle="Dated in this period but the bank has no such row — tick to delete (e.g. a duplicate or a cancelled charge)"
            count={p.missing.length}
            tone="warn"
          >
            {p.missing.map((m) => (
              <li key={m.id} className={cx("flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 text-sm", remove[m.id] && "bg-neg/5")}>
                <Check on={!!remove[m.id]} onChange={(v) => setRemove({ ...remove, [m.id]: v })} label={`Delete ${m.merchant}`} />
                <span className="num w-14 shrink-0 text-xs text-muted">{shortDate(m.date)}</span>
                <div className="min-w-0 flex-1 basis-48">
                  <div className={cx("truncate", remove[m.id] && "line-through")} data-private>
                    {m.merchant || "—"}
                  </div>
                  {m.note && (
                    <div className="truncate text-[11px] text-subtle" data-private>
                      {m.note}
                    </div>
                  )}
                </div>
                <span className="flex shrink-0 items-center gap-1.5">
                  {m.recent && <Badge title="Charged in the last days of the cycle — it probably posts on the next statement">may post next cycle</Badge>}
                  {m.transfer && <Badge>transfer</Badge>}
                </span>
                <Money cents={m.amount} tone="auto" className="w-24 shrink-0 text-right" />
              </li>
            ))}
          </Group>

          {matched.length > 0 && (
            <Card className="px-5 py-3 text-sm">
              <button type="button" className="flex w-full items-center gap-2 text-left text-muted" onClick={() => setShowMatched(!showMatched)} aria-expanded={showMatched}>
                <CircleCheck className="size-4 text-pos-fg" />
                {matched.length} statement rows already match your ledger
                <ChevronDown className={cx("ml-auto size-4 transition-transform", showMatched && "rotate-180")} />
              </button>
              {showMatched && (
                <ul className="mt-2 divide-y divide-border/60">
                  {matched.map((r) => (
                    <li key={r.id} className="flex items-center gap-3 py-1.5 text-xs">
                      <span className="num w-14 shrink-0 text-muted">{shortDate(r.date)}</span>
                      <span className="min-w-0 flex-1 truncate" data-private>
                        {r.match!.merchant || r.merchant}
                      </span>
                      <Money cents={r.amount} tone="auto" />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="text-xs text-subtle">One click undoes it afterwards (Recent imports).</span>
            <Button variant="ghost" onClick={onDone}>
              Cancel
            </Button>
            <Button variant="primary" size="lg" disabled={busy} loading={commit.isPending} onClick={() => commit.mutateAsync(undefined).then(onDone, () => {})}>
              {nothing
                ? "Mark statement as checked"
                : [totals.counts.add && `Add ${totals.counts.add}`, totals.counts.fix && `correct ${totals.counts.fix}`, totals.counts.remove && `delete ${totals.counts.remove}`].filter(Boolean).join(" · ")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
