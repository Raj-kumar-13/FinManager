import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, CircleCheck, CircleX, Clock, Gift, Settings2 } from "lucide-react";
import { api } from "@/lib/api";
import { money, pct, shortDate } from "@/lib/format";
import type { CardCashback, CashbackPeriod, MinCheck } from "@/lib/cashbackTypes";
import { Badge, Button, Modal, Money, Segmented, Skeleton, cx } from "./ui";
import { CashbackEditor } from "./CashbackEditor";

export const useAllCashback = () => useQuery({ queryKey: ["cashback"], queryFn: () => api<CardCashback[]>("/cashback") });
const useCardCashback = (id: number, enabled: boolean) => useQuery({ queryKey: ["cashback", id], queryFn: () => api<CardCashback>(`/cards/${id}/cashback`), enabled });

const fmt = (c: number, currency: string, decimals?: number) => money(c, { currency, decimals });

/** Compact cashback row for a credit-card tile. Opens the detail / rules dialog. */
export function CashbackRow({ cardId }: { cardId: number }) {
  const { data: all } = useAllCashback();
  const [open, setOpen] = useState<null | "overview" | "rules">(null);
  const cb = all?.find((x) => x.cardId === cardId);
  if (!all) return null;
  const p = cb?.current;

  return (
    <>
      {!cb?.rules || !p ? (
        <button type="button" onClick={() => setOpen("rules")} className="mt-3 inline-flex items-center gap-1.5 self-start text-[11px] font-medium text-subtle hover:text-fg">
          <Gift className="size-3.5" /> Set up cashback tracking
        </button>
      ) : (
        <button type="button" onClick={() => setOpen("overview")} className="mt-3 -mx-2 rounded-xl px-2 py-2 text-left transition-colors hover:bg-surface-2" aria-label={`Cashback for ${cb.name}: ${p.label}`}>
          <div className="flex items-center gap-2">
            <Gift className="size-3.5 shrink-0 text-accent-fg" />
            <span className="min-w-0 flex-1 truncate text-[11px] text-subtle">
              <span className="font-medium text-muted">Cashback</span> · {periodName(cb, p)}
              {p.open && p.daysLeft != null ? ` · ${p.daysLeft}d left` : ""}
            </span>
            <Money cents={p.cashback} currency={cb.currency} className="text-sm font-semibold" />
            <ChevronRight className="size-3.5 shrink-0 text-subtle" />
          </div>
          {p.cap != null && <CapBar value={p.cashback} cap={p.cap} className="mt-1.5" />}
          {p.minSpend && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {p.tier && (
                <span className={cx("mr-0.5 text-[10px] font-medium", p.tier.index == null ? "text-warn-fg" : "text-muted")}>
                  {p.tier.index == null ? "No tier yet" : `Tier ${p.tier.index + 1}`}
                </span>
              )}
              {p.minSpend.checks.map((c) => (
                <MinPill key={c.from} c={c} currency={cb.currency} compact={p.minSpend!.checks.length > 1} />
              ))}
            </div>
          )}
        </button>
      )}
      {open && <CashbackDialog cardId={cardId} tab={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function periodName(cb: CardCashback, p: CashbackPeriod) {
  if (cb.period === "cycle" && !cb.cycleFallback) return `Cycle ${p.label}`;
  return p.label;
}

function CapBar({ value, cap, className }: { value: number; cap: number; className?: string }) {
  const w = cap > 0 ? Math.min(100, (value / cap) * 100) : 0;
  return (
    <div className={cx("h-1.5 overflow-hidden rounded-full bg-surface-3", className)} role="progressbar" aria-valuenow={Math.round(w)} aria-valuemin={0} aria-valuemax={100} aria-label="Progress to cashback cap">
      <div className={cx("h-full rounded-full", w >= 100 ? "bg-pos" : "bg-accent")} style={{ width: `${w}%` }} />
    </div>
  );
}

function minText(c: MinCheck, currency: string) {
  const parts: string[] = [];
  if (c.required) parts.push(`${fmt(c.spend, currency, 0)} of ${fmt(c.required, currency, 0)}`);
  if (c.requiredCount) parts.push(`${c.count}/${c.requiredCount} purchases`);
  return parts.join(" · ");
}

/** Met / missed / in progress — always shown with an icon, never colour alone. */
function MinPill({ c, currency, compact }: { c: MinCheck; currency: string; compact?: boolean }) {
  const Icon = c.status === "met" ? CircleCheck : c.status === "missed" ? CircleX : Clock;
  const tone = c.status === "met" ? "pos" : c.status === "missed" ? "neg" : "neutral";
  const status = c.status === "met" ? "minimum met" : c.status === "missed" ? "minimum missed" : "in progress";
  return (
    <Badge tone={tone} title={`${c.label}: ${minText(c, currency)} — ${status}`}>
      <Icon className="size-3" />
      {compact ? c.label : "Min. spend"}
      <span data-private className="num opacity-80">
        {c.required ? fmt(c.spend, currency, 0) : `${c.count}×`}
      </span>
    </Badge>
  );
}

// ── Detail dialog ────────────────────────────────────────────────────────
export function CashbackDialog({ cardId, tab: initial, onClose }: { cardId: number; tab: "overview" | "rules"; onClose: () => void }) {
  const { data } = useCardCashback(cardId, true);
  const [tab, setTab] = useState(initial);
  const showTabs = !!data?.rules;
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={data ? `${data.name} · cashback` : "Cashback"} description={data?.rules ? undefined : "Track the cashback this card earns, by category"} wide>
      {!data ? (
        <div className="space-y-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-40" />
        </div>
      ) : (
        <>
          {showTabs && (
            <Segmented
              className="mb-5"
              value={tab}
              onChange={setTab}
              options={[
                { value: "overview", label: "Overview" },
                { value: "rules", label: <span className="inline-flex items-center gap-1.5"><Settings2 className="size-3.5" /> Rules</span> },
              ]}
            />
          )}
          {tab === "overview" && data.rules && data.current ? <Overview cb={data} onEdit={() => setTab("rules")} /> : <CashbackEditor data={data} onDone={() => (data.rules ? setTab("overview") : onClose())} />}
        </>
      )}
    </Modal>
  );
}

function Overview({ cb, onEdit }: { cb: CardCashback; onEdit: () => void }) {
  const p = cb.current!;
  const cur = cb.currency;
  const r = cb.rules!;
  const gated = p.minSpend?.met === false;
  return (
    <div className="space-y-6">
      {/* Current period headline */}
      <section>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-[11px] font-medium text-subtle">
              {periodName(cb, p)}
              {p.open && p.daysLeft != null ? ` · ends in ${p.daysLeft} day${p.daysLeft === 1 ? "" : "s"}` : ""}
            </div>
            <Money cents={p.cashback} currency={cur} className="mt-0.5 block text-3xl font-semibold tracking-tight" />
            <div className="mt-1 text-xs text-muted">
              {p.open ? "earned so far" : "earned"} on <Money cents={p.spend} currency={cur} decimals={0} /> eligible spend
              {p.excluded > 0 && (
                <>
                  {" "}
                  (+<Money cents={p.excluded} currency={cur} decimals={0} /> excluded)
                </>
              )}
            </div>
          </div>
          <div className="text-right text-xs text-muted">
            {p.projected != null && (
              <div>
                On pace for <Money cents={p.projected} currency={cur} className="font-semibold text-fg" />
              </div>
            )}
            <div className="mt-0.5">
              This year: received <Money cents={cb.ytdReceived} currency={cur} className="font-semibold text-fg" /> · estimated <Money cents={cb.ytd} currency={cur} />
            </div>
            {cb.history[0] && (
              <div className="mt-0.5">
                {shortPeriod(cb.history[0])}:{" "}
                {cb.history[0].received != null ? (
                  <>
                    received <Money cents={cb.history[0].received} currency={cur} className="font-semibold text-fg" />
                    {cb.history[0].receivedBy.length > 1 && ` (${cb.history[0].receivedBy.map((x) => `${x.name} ${fmt(x.amount, cur)}`).join(" + ")})`}
                  </>
                ) : (
                  "not credited yet"
                )}{" "}
                · est. <Money cents={cb.history[0].cashback} currency={cur} />
              </div>
            )}
          </div>
        </div>
        {p.cap != null && (
          <div className="mt-3">
            <div className="mb-1 flex justify-between text-[11px] text-subtle">
              <span>{p.capped ? "Cap reached" : "Towards the cap"}</span>
              <span data-private className="num">
                {fmt(Math.min(p.cashback, p.cap), cur)} / {fmt(p.cap, cur)}
              </span>
            </div>
            <CapBar value={p.cashback} cap={p.cap} />
          </div>
        )}
        {gated && (
          <p className="mt-3 rounded-lg bg-neg/10 px-3 py-2 text-xs text-neg-fg">
            No spend tier reached in every month — no cashback this period. You would have earned <Money cents={p.potential} currency={cur} />.
          </p>
        )}
      </section>

      {/* Spend tiers */}
      {p.tier && (
        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Spend tiers</h3>
          <ul className="space-y-1">
            {p.tier.tiers.map((t, i) => {
              const current = p.tier!.index === i;
              return (
                <li key={i} className={cx("flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs", current ? "border-accent/50 bg-accent/10" : "border-border")}>
                  <span className="w-12 font-medium">Tier {i + 1}</span>
                  <span className="flex-1 text-muted" data-private>
                    {fmt(t.minMonthly, cur)}
                    {r.period === "quarter" ? " every month" : ""} → {+(t.rate * 100).toFixed(2)}%{t.cap != null ? `, up to ${fmt(t.cap, cur)}` : ""}
                  </span>
                  <span className={cx("font-medium", t.status === "met" ? "text-pos-fg" : t.status === "missed" ? "text-neg-fg" : "text-subtle")}>
                    {current ? (p.open ? "on track" : "earned") : t.status === "met" ? "met" : t.status === "missed" ? "missed" : "in progress"}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Minimum spend */}
      {p.minSpend && (
        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">{p.tier ? `Each month vs tier ${(p.tier.index ?? 0) + 1}` : "Minimum spend"}</h3>
          <div className={cx("grid gap-2", p.minSpend.checks.length > 1 ? "grid-cols-3" : "grid-cols-1")}>
            {p.minSpend.checks.map((c) => {
              const Icon = c.status === "met" ? CircleCheck : c.status === "missed" ? CircleX : Clock;
              return (
                <div key={c.from} className="rounded-xl border border-border p-2.5">
                  <div className={cx("flex items-center gap-1 text-[11px] font-medium", c.status === "met" ? "text-pos-fg" : c.status === "missed" ? "text-neg-fg" : "text-muted")}>
                    <Icon className="size-3.5" />
                    {p.minSpend!.checks.length > 1 ? c.label : "This period"} · {c.status === "met" ? "met" : c.status === "missed" ? "missed" : "in progress"}
                  </div>
                  <div className="mt-1 text-xs text-muted" data-private>
                    {minText(c, cur)}
                  </div>
                  {c.required > 0 && (
                    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3">
                      <div className={cx("h-full rounded-full", c.status === "met" ? "bg-pos" : c.status === "missed" ? "bg-neg" : "bg-accent")} style={{ width: `${Math.min(100, (c.spend / c.required) * 100)}%` }} />
                    </div>
                  )}
                  {c.status === "pending" && c.required > c.spend && (
                    <div className="mt-1 text-[10px] text-subtle">
                      <span data-private>{fmt(c.required - c.spend, cur, 0)}</span> to go by {shortDate(c.to)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Per-rule breakdown */}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Breakdown</h3>
          <Button size="sm" variant="ghost" type="button" onClick={onEdit}>
            <Settings2 className="size-3.5" /> Edit rules
          </Button>
        </div>
        <div className="overflow-hidden rounded-xl border border-border">
          <table className="w-full text-xs">
            <thead className="bg-surface-2 text-[11px] text-subtle">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Rule</th>
                <th className="px-3 py-2 text-right font-medium">Rate</th>
                <th className="px-3 py-2 text-right font-medium">Spend</th>
                <th className="px-3 py-2 text-right font-medium">Earned</th>
              </tr>
            </thead>
            <tbody>
              {p.rules.map((rule) => (
                <tr key={rule.name + rule.base} className="border-t border-border">
                  <td className="px-3 py-2">
                    <div className={cx(rule.base && "text-muted")}>{rule.name}</div>
                    {rule.cap != null && (
                      <div className="mt-1 flex items-center gap-2">
                        <CapBar value={rule.uncapped} cap={rule.cap} className="w-20" />
                        <span className="text-[10px] text-subtle" data-private>
                          cap {fmt(rule.cap, cur)}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="num px-3 py-2 text-right text-muted">{pct(rule.rate, { decimals: rule.rate * 100 < 1 ? 2 : 1 })}</td>
                  <td className="px-3 py-2 text-right">
                    <Money cents={rule.spend} currency={cur} decimals={0} tone="muted" />
                  </td>
                  <td className="px-3 py-2 text-right font-medium">
                    <Money cents={rule.earned} currency={cur} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {r.note && <p className="mt-2 text-[11px] text-subtle">{r.note}</p>}
      </section>

      {/* History */}
      <History cb={cb} />
    </div>
  );
}

function History({ cb }: { cb: CardCashback }) {
  const periods = [...cb.history].reverse().concat(cb.current ? [cb.current] : []);
  const max = Math.max(1, ...periods.map((p) => Math.max(p.cashback, p.potential)));
  return (
    <section>
      <h3 className="mb-3 text-xs font-semibold tracking-wide text-muted uppercase">Recent periods</h3>
      <div className="flex h-28 items-end gap-3" role="img" aria-label="Cashback per period">
        {periods.map((p) => (
          <div key={p.key} className="flex h-full flex-1 flex-col items-center justify-end gap-1" title={`${p.label}: ${fmt(p.cashback, cb.currency)}${p.minSpend?.met === false ? " (minimum missed)" : ""}`}>
            <Money cents={p.cashback} currency={cb.currency} className="text-[10px] text-muted" />
            <div className="relative flex w-full max-w-12 flex-1 items-end">
              {/* Missed periods: outline of what could have been earned. */}
              {p.cashback < p.potential && <div className="absolute bottom-0 w-full rounded-t-[3px] border border-dashed border-border-strong" style={{ height: `${(p.potential / max) * 100}%` }} />}
              <div className={cx("relative w-full rounded-t-[3px]", p.open ? "bg-accent/35" : "bg-accent/80")} style={{ height: `${Math.max(2, (p.cashback / max) * 100)}%` }} />
            </div>
            <div className="w-full truncate text-center text-[10px] text-subtle">{p.open ? "Now" : shortPeriod(p)}</div>
            <div className="w-full truncate text-center text-[10px]" title="Actually credited for this period">
              {p.received != null ? <Money cents={p.received} currency={cb.currency} tone="pos" /> : <span className="text-subtle">—</span>}
            </div>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[10px] text-subtle">
        Bars are estimates from your rules; the green figure under each is what was actually credited (income in your cashback categories during the following period). Dashed outline: cashback missed because a minimum wasn't met. Lighter bar: current period so far.
      </p>
    </section>
  );
}

const shortPeriod = (p: CashbackPeriod) => (p.key.startsWith("quarter:") ? p.label.split(" ·")[0] : p.key.startsWith("cycle:") ? shortDate(p.to) : p.label);
