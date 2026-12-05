import { useEffect, useState } from "react";
import { Landmark, MoreHorizontal, Pencil, Plus, Trash2, Undo2 } from "lucide-react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { del, post, put, type Placement, type PlacementKind } from "@/lib/api";
import { useAccounts, useAction, usePlacements } from "@/lib/queries";
import { localToday, money, parseMoneyInput, pct, shortDate } from "@/lib/format";
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Money, Segmented, Select, Skeleton, cx } from "./ui";

const KIND: Record<PlacementKind, string> = { tbill: "T-bill", fd: "Fixed deposit", ssb: "SSB", bond: "Bond", other: "Other" };
const dayMs = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / dayMs);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * dayMs).toISOString().slice(0, 10);
const addMonths = (d: string, n: number) => {
  const [y, m, day] = d.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(day, last))).toISOString().slice(0, 10);
};
const fullDate = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" });

export function FixedIncomeCard() {
  const q = usePlacements();
  const [editing, setEditing] = useState<Placement | "new" | null>(null);
  const [redeeming, setRedeeming] = useState<Placement | null>(null);
  const [showMatured, setShowMatured] = useState(false);
  const list = q.data ?? [];
  const active = list.filter((p) => p.status === "active").sort((a, b) => a.maturity_date.localeCompare(b.maturity_date));
  const matured = list.filter((p) => p.status === "matured").sort((a, b) => b.maturity_date.localeCompare(a.maturity_date));
  const trackedActive = active.filter((p) => !p.tracking_only);
  const trackedMatured = matured.filter((p) => !p.tracking_only);
  const placed = trackedActive.reduce((s, p) => s + p.principal, 0);
  const accrued = trackedActive.reduce((s, p) => s + p.accrued, 0);
  const earned = trackedMatured.reduce((s, p) => s + p.interest, 0);
  const activePrincipal = active.reduce((s, p) => s + p.principal, 0);
  const avgYield = activePrincipal ? active.reduce((s, p) => s + p.yield * p.principal, 0) / activePrincipal : null;
  const trackingCount = active.filter((p) => p.tracking_only).length;
  const remove = useAction((id: number) => del(`/placements/${id}`), { success: "Removed — its bookings were undone" });

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="T-bills & deposits"
        subtitle={active.length ? `${active.length} active${trackingCount ? ` (${trackingCount} tracking only)` : ""} · next matures ${shortDate(active[0].maturity_date)} (${active[0].daysLeft}d)` : "Treasury bills, fixed deposits and SSBs"}
        action={
          <Button size="sm" variant="primary" onClick={() => setEditing("new")}>
            <Plus className="size-3.5" /> Add
          </Button>
        }
      />
      {q.isLoading ? (
        <div className="px-5 pb-5">
          <Skeleton className="h-32" />
        </div>
      ) : !list.length ? (
        <EmptyState icon={<Landmark className="size-5" />} title="No T-bills or deposits yet" action={<Button variant="primary" onClick={() => setEditing("new")}>Add a T-bill or deposit</Button>}>
          Record what you paid and what you'll get back. Interest accrues daily into your net worth, and on maturity the payout lands back in your bank account automatically.
        </EmptyState>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-px border-y border-border bg-border sm:grid-cols-4">
            <Stat label="Placed now" value={<Money cents={placed} />} />
            <Stat label="Interest accrued" value={<Money cents={accrued} sign tone="auto" />} />
            <Stat label="Avg yield (active)" value={<span className="num">{avgYield == null ? "—" : pct(avgYield, { decimals: 2 })}</span>} />
            <Stat label="Interest received" value={<Money cents={earned} sign tone="auto" />} />
          </div>
          <ul>
            {active.map((p) => (
              <PlacementRow key={p.id} p={p} onEdit={() => setEditing(p)} onRedeem={() => setRedeeming(p)} onDelete={() => confirm(`Delete ${p.label || KIND[p.kind]}? Its purchase, interest and payout bookings are removed too.`) && remove.mutate(p.id)} />
            ))}
          </ul>
          {matured.length > 0 && (
            <div className="border-t border-border">
              <button type="button" className="w-full px-5 py-2.5 text-left text-xs font-medium text-muted hover:text-fg" onClick={() => setShowMatured((v) => !v)}>
                {showMatured ? "Hide" : "Show"} {matured.length} matured · <Money cents={earned} sign tone="auto" /> interest received
              </button>
              {showMatured && (
                <ul className="opacity-80">
                  {matured.map((p) => (
                    <PlacementRow key={p.id} p={p} onEdit={() => setEditing(p)} onDelete={() => confirm(`Delete ${p.label || KIND[p.kind]}? Its bookings are removed too.`) && remove.mutate(p.id)} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
      <Modal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={editing === "new" ? "Add T-bill or deposit" : "Edit"} description="Interest accrues daily; at maturity the payout is booked automatically." wide>
        {editing && <PlacementForm p={editing === "new" ? undefined : editing} onDone={() => setEditing(null)} />}
      </Modal>
      <Modal open={!!redeeming} onOpenChange={(o) => !o && setRedeeming(null)} title="Redeem early" description="Records the payout now (or on the date you choose) with the amount actually received.">
        {redeeming && <RedeemForm p={redeeming} onDone={() => setRedeeming(null)} />}
      </Modal>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="bg-surface px-4 py-3">
      <div className="text-[11px] text-subtle">{label}</div>
      <div className="mt-0.5 text-sm font-semibold">{value}</div>
    </div>
  );
}

function PlacementRow({ p, onEdit, onRedeem, onDelete }: { p: Placement; onEdit: () => void; onRedeem?: () => void; onDelete: () => void }) {
  const done = p.status === "matured";
  const progress = done ? 1 : Math.min(1, Math.max(0, (p.termDays - p.daysLeft) / p.termDays));
  return (
    <li className="group flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border/60 px-4 py-3 last:border-0 sm:flex-nowrap sm:px-5">
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex items-center gap-2">
          <Badge tone={p.kind === "tbill" ? "accent" : "neutral"}>{KIND[p.kind]}</Badge>
          {!!p.tracking_only && <Badge tone="neutral">Tracking only</Badge>}
          <span className="truncate text-sm font-medium">{p.label || p.account_name}</span>
        </div>
        <div className="mt-1.5 flex items-center gap-2 text-[11px] text-subtle">
          <span className="whitespace-nowrap">{shortDate(p.start_date)}</span>
          <div className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-surface-3" title={`${Math.round(progress * 100)}% of term`}>
            <div className={cx("h-full rounded-full", done ? "bg-pos/60" : "bg-accent")} style={{ width: `${progress * 100}%` }} />
          </div>
          <span className="whitespace-nowrap">{fullDate(p.maturity_date)}</span>
        </div>
        <div className="mt-1 text-[11px] text-subtle">
          {p.account_name}
          {p.payout_name ? ` → pays out to ${p.payout_name}` : ""}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-4 text-right text-sm sm:w-[340px]">
        <div>
          <div className="text-[10px] text-subtle uppercase">Paid</div>
          <Money cents={p.principal} currency={p.currency} decimals={0} />
        </div>
        <div>
          <div className="text-[10px] text-subtle uppercase">{done ? "Received" : "At maturity"}</div>
          <Money cents={p.maturity_value} currency={p.currency} decimals={0} />
          <div className="num text-[11px] text-pos-fg" data-private>
            +{money(p.interest, { currency: p.currency })}
          </div>
        </div>
        <div>
          <div className="text-[10px] text-subtle uppercase">Yield</div>
          <span className="num">{pct(p.yield, { decimals: 2 })}</span>
          <div className="text-[11px] text-subtle">{done ? "matured" : `${p.daysLeft}d left`}</div>
        </div>
      </div>
      <Dropdown.Root>
        <Dropdown.Trigger asChild>
          <Button size="icon" variant="ghost" className="size-8" aria-label="Actions">
            <MoreHorizontal className="size-4" />
          </Button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content align="end" sideOffset={4} className="z-50 min-w-40 rounded-xl border border-border bg-surface p-1 text-sm shadow-xl">
            <Dropdown.Item onSelect={onEdit} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none data-[highlighted]:bg-surface-2">
              <Pencil className="size-3.5" /> Edit
            </Dropdown.Item>
            {onRedeem && (
              <Dropdown.Item onSelect={onRedeem} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none data-[highlighted]:bg-surface-2">
                <Undo2 className="size-3.5" /> Redeem early
              </Dropdown.Item>
            )}
            <Dropdown.Item onSelect={onDelete} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-neg-fg outline-none data-[highlighted]:bg-surface-2">
              <Trash2 className="size-3.5" /> Delete
            </Dropdown.Item>
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
    </li>
  );
}

const TENORS: Record<PlacementKind, { label: string; to: (start: string) => string }[]> = {
  tbill: [
    { label: "6 months", to: (s) => addDays(s, 182) },
    { label: "1 year", to: (s) => addDays(s, 364) },
  ],
  fd: [3, 6, 9, 12, 24].map((m) => ({ label: m < 12 ? `${m}M` : `${m / 12}Y`, to: (s: string) => addMonths(s, m) })),
  ssb: [{ label: "10 years", to: (s) => addMonths(s, 120) }],
  bond: [],
  other: [],
};
const DEFAULT_ACCOUNT_NAME: Record<PlacementKind, string> = { tbill: "SGS T-bills", fd: "Fixed deposits", ssb: "Singapore Savings Bonds", bond: "Bonds", other: "Deposits" };

function PlacementForm({ p, onDone }: { p?: Placement; onDone: () => void }) {
  const accounts = useAccounts().data ?? [];
  const holders = accounts.filter((a) => a.type === "fixed_income");
  const [kind, setKind] = useState<PlacementKind>(p?.kind ?? "tbill");
  const [label, setLabel] = useState(p?.label ?? "");
  const [accountId, setAccountId] = useState<number | "new">(p?.account_id ?? holders[0]?.id ?? "new");
  const [newName, setNewName] = useState(DEFAULT_ACCOUNT_NAME[p?.kind ?? "tbill"]);
  const [start, setStart] = useState(p?.start_date ?? localToday());
  const [maturity, setMaturity] = useState(p?.maturity_date ?? addDays(localToday(), 182));
  const [paid, setPaid] = useState(p ? (p.principal / 100).toFixed(2) : "");
  const [back, setBack] = useState(p ? (p.maturity_value / 100).toFixed(2) : "");
  const [rate, setRate] = useState(p?.rate != null ? (p.rate * 100).toFixed(2) : "");
  // "untracked" = track maturity & yield only; "external" = outside FinManager (counts in net worth); else a bank account id.
  const [fromVal, setFromVal] = useState<string>(p ? (p.tracking_only ? "untracked" : p.from_account_id ? String(p.from_account_id) : "external") : "untracked");
  const sources = accounts.filter((a) => !a.archived && ["checking", "savings", "cash"].includes(a.type));
  // Accounts may still be loading when the form opens — fill sensible defaults once they arrive.
  const [defaulted, setDefaulted] = useState(!!p);
  useEffect(() => {
    if (defaulted || !accounts.length) return;
    setDefaulted(true);
    if (holders[0]) setAccountId(holders.find((h) => /t-?bill/i.test(h.name))?.id ?? holders[0].id);
  }, [accounts.length, defaulted, holders]);
  const days = Math.max(1, daysBetween(start, maturity));
  const holder = accounts.find((a) => a.id === accountId);
  const cur = holder?.currency ?? accounts.find((a) => a.type === "checking")?.currency ?? "SGD";

  // T-bills are quoted by face value & cut-off yield (price = face / (1 + y·d/365)); deposits by principal & rate.
  const recompute = (next: { paid?: string; back?: string; rate?: string; days?: number }) => {
    const r = Number(next.rate ?? rate) / 100;
    const d = next.days ?? days;
    if (!r) return;
    if (kind === "tbill") {
      const face = parseMoneyInput(next.back ?? back);
      if (face) setPaid((face / (1 + (r * d) / 365) / 100).toFixed(2));
    } else {
      const principal = parseMoneyInput(next.paid ?? paid);
      if (principal) setBack(((principal * (1 + (r * d) / 365)) / 100).toFixed(2));
    }
  };
  const paidC = parseMoneyInput(paid);
  const backC = parseMoneyInput(back);
  const interest = paidC && backC ? backC - paidC : null;
  const impliedYield = paidC && interest != null ? (interest / paidC) * (365 / days) : null;

  const save = useAction(
    async () => {
      let acct = accountId;
      if (acct === "new") acct = (await post<{ id: number }>("/accounts", { name: newName, institution: kind === "tbill" ? "CDP" : "", type: "fixed_income", currency: cur, color: "#14b8a6" })).id;
      const trackingOnly = fromVal === "untracked";
      const fromAccountId = fromVal !== "untracked" && fromVal !== "external" ? Number(fromVal) : null;
      const body = {
        accountId: acct,
        kind,
        label,
        startDate: start,
        maturityDate: maturity,
        principal: paidC,
        maturityValue: backC,
        rate: rate ? Number(rate) / 100 : null,
        fromAccountId,
        payoutAccountId: trackingOnly ? null : (p?.payout_account_id ?? null),
        trackingOnly,
      };
      return p ? put(`/placements/${p.id}`, body) : post("/placements", body);
    },
    { success: p ? "Updated" : fromVal === "untracked" ? "Added (tracking only)" : "Added — purchase booked" },
  );

  const first = kind === "tbill" ? "back" : "paid";
  const paidField = (
    <Field label={kind === "tbill" ? "Amount paid (cost)" : "Amount placed"} hint={kind === "tbill" ? "Worked out from face value & yield — edit if your bank charged differently." : undefined}>
      <Input inputMode="decimal" value={paid} onChange={(e) => (setPaid(e.target.value), recompute({ paid: e.target.value }))} className="num" placeholder="0.00" />
    </Field>
  );
  const backField = (
    <Field label={kind === "tbill" ? "Face value (paid back at maturity)" : "Paid out at maturity"}>
      <Input inputMode="decimal" value={back} onChange={(e) => (setBack(e.target.value), recompute({ back: e.target.value }))} className="num" placeholder="0.00" />
    </Field>
  );

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync(undefined);
        onDone();
      }}
    >
      <Segmented
        value={kind}
        onChange={(k) => {
          setKind(k);
          // New entries jump to the usual tenor (T-bill 6 months, FD 6 months).
          const newMaturity = !p ? (k === "fd" ? addMonths(start, 6) : addDays(start, 182)) : maturity;
          setMaturity(newMaturity);
          const d = Math.max(1, daysBetween(start, newMaturity));
          // Each kind is entered from a different side: T-bills from face value, deposits from the amount placed.
          const r = Number(rate) / 100;
          if (r) {
            if (k === "tbill" && parseMoneyInput(back)) setPaid((parseMoneyInput(back)! / (1 + (r * d) / 365) / 100).toFixed(2));
            if (k === "fd" && parseMoneyInput(paid)) setBack(((parseMoneyInput(paid)! * (1 + (r * d) / 365)) / 100).toFixed(2));
          }
          if (accountId === "new") setNewName(DEFAULT_ACCOUNT_NAME[k]);
          else if (!p) {
            const re = k === "tbill" ? /t-?bill/i : /deposit|\bfd\b/i;
            const match = holders.find((h) => re.test(h.name));
            if (match) setAccountId(match.id);
          }
        }}
        options={(["tbill", "fd"] as PlacementKind[]).map((k) => ({ value: k, label: KIND[k] }))}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name (optional)">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kind === "tbill" ? "e.g. BS25123Z" : "e.g. 12-month promo FD"} />
        </Field>
        <Field label="Held in">
          {accountId === "new" ? (
            <div className="flex gap-2">
              <Input value={newName} onChange={(e) => setNewName(e.target.value)} />
              {holders.length > 0 && (
                <Button type="button" variant="ghost" onClick={() => setAccountId(holders[0].id)}>
                  Existing
                </Button>
              )}
            </div>
          ) : (
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value === "new" ? "new" : Number(e.target.value))}>
              {holders.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
              <option value="new">+ New account…</option>
            </Select>
          )}
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={kind === "tbill" ? "Issue date" : "Start date"}>
          <Input type="date" value={start} onChange={(e) => (setStart(e.target.value), recompute({ days: Math.max(1, daysBetween(e.target.value, maturity)) }))} />
        </Field>
        <Field label="Maturity date" hint={`${days} days`}>
          <Input type="date" value={maturity} onChange={(e) => (setMaturity(e.target.value), recompute({ days: Math.max(1, daysBetween(start, e.target.value)) }))} />
        </Field>
      </div>
      {TENORS[kind].length > 0 && (
        <div className="-mt-2 flex flex-wrap gap-1.5">
          {TENORS[kind].map((t) => (
            <button
              type="button"
              key={t.label}
              onClick={() => {
                const m = t.to(start);
                setMaturity(m);
                recompute({ days: Math.max(1, daysBetween(start, m)) });
              }}
              className={cx("rounded-full border px-2.5 py-1 text-xs", maturity === t.to(start) ? "border-accent bg-accent/10 text-accent-fg" : "border-border text-muted hover:text-fg")}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {first === "back" ? backField : paidField}
        <Field label={kind === "tbill" ? "Cut-off yield % p.a." : "Interest rate % p.a."}>
          <Input inputMode="decimal" value={rate} onChange={(e) => (setRate(e.target.value), recompute({ rate: e.target.value }))} className="num" placeholder="e.g. 2.95" />
        </Field>
        {first === "back" ? paidField : backField}
      </div>
      <div className="rounded-xl bg-surface-2 px-4 py-3 text-sm">
        {interest == null ? (
          <span className="text-muted">Enter the amounts to see the interest.</span>
        ) : interest < 0 ? (
          <span className="text-neg-fg">The payout is less than what you paid.</span>
        ) : (
          <>
            You earn <Money cents={interest} currency={cur} className="font-semibold text-pos-fg" /> over {days} days
            {impliedYield != null && <span className="text-muted"> · {pct(impliedYield, { decimals: 2 })} p.a. simple</span>}
          </>
        )}
      </div>
      <Field
        label="New money comes from"
        hint={
          fromVal === "untracked"
            ? "Only keeps track of maturity date and interest rate — excluded from your net worth, investments and cash flow."
            : fromVal === "external"
              ? "Counts in your net worth & portfolio (or rolls over matured cash), without touching your tracked bank accounts."
              : "Recorded as a transfer from that account (so it isn't counted as spending)."
        }
      >
        <Select value={fromVal} onChange={(e) => setFromVal(e.target.value)}>
          <option value="untracked">Track only — exclude from net worth & investments</option>
          <option value="external">Outside FinManager / rollover (include in net worth)</option>
          {sources.map((a) => (
            <option key={a.id} value={a.id}>
              {a.institution ? `${a.institution} · ` : ""}
              {a.name}
            </option>
          ))}
        </Select>
      </Field>
      {fromVal !== "untracked" && (
        <p className="text-xs text-subtle">
          Cash already in {accountId === "new" ? newName : (holder?.name ?? "the account")} is used first (a matured T-bill you're rolling over, or money you moved in earlier); only the rest is new
          money. At maturity the payout stays there, ready for the next one.
        </p>
      )}
      <div className="flex justify-end border-t border-border pt-4">
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!paidC || !backC || (interest ?? -1) < 0 || maturity <= start || (accountId === "new" && !newName.trim())}>
          {p ? "Save" : "Add"}
        </Button>
      </div>
    </form>
  );
}

function RedeemForm({ p, onDone }: { p: Placement; onDone: () => void }) {
  const [date, setDate] = useState(localToday());
  const [amount, setAmount] = useState(((p.principal + p.accrued) / 100).toFixed(2));
  const cents = parseMoneyInput(amount);
  const save = useAction(() => post(`/placements/${p.id}/mature`, { date, amount: cents }), { success: "Redeemed — payout booked" });
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync(undefined);
        onDone();
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date">
          <Input type="date" value={date} min={p.start_date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label={`Amount received (${p.currency})`} hint={`Paid ${money(p.principal, { currency: p.currency })}`}>
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="num" />
        </Field>
      </div>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!cents || cents < p.principal * 0.5}>
          Redeem
        </Button>
      </div>
    </form>
  );
}
