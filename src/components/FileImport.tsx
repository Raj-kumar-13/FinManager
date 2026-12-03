import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, CandlestickChart, FileSpreadsheet, FileUp, History, Undo2, Wallet } from "lucide-react";
import { api, del, type Account } from "@/lib/api";
import type { BrokerCommitResult, BrokerPreview, BrokerRecord, ImportBatch, MMCommitResult, MMMapping, MMPreview } from "@/lib/importTypes";
import { useAccounts, useAction, useCategories } from "@/lib/queries";
import { ACCOUNT_TYPE_LABEL, relTime, shortDate } from "@/lib/format";
import { Badge, Button, Card, CardHeader, Field, Input, Money, Select, cx } from "./ui";

// ── Shared bits ───────────────────────────────────────────────────────────
function DropZone({ accept, busy, title, hint, onFile, disabled }: { accept: string; busy: boolean; title: string; hint: string; onFile: (f: File) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  return (
    <div
      onDragOver={(e) => (e.preventDefault(), setDrag(true))}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        const f = e.dataTransfer.files[0];
        if (f && !disabled) onFile(f);
      }}
      onClick={() => !disabled && input.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && input.current?.click()}
      className={cx(
        "grid cursor-pointer place-items-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors",
        drag ? "border-accent bg-accent/10" : "border-border-strong hover:border-accent/60 hover:bg-surface-2",
        disabled && "cursor-not-allowed opacity-60",
      )}
    >
      <div>
        <FileUp className={cx("mx-auto mb-3 size-8", busy ? "animate-pulse text-accent-fg" : "text-subtle")} />
        <div className="text-sm font-medium">{busy ? "Reading file…" : title}</div>
        <div className="mt-1 text-xs text-subtle">{hint}</div>
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
    </div>
  );
}

function upload<T>(path: string, file: File, fields: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("file", file);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return api<T>(path, { method: "POST", body: fd });
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "muted" | "warn" | "pos" }) {
  return (
    <div className="rounded-xl border border-border bg-surface-2 px-3 py-2">
      <div className="text-[11px] text-subtle">{label}</div>
      <div className={cx("num mt-0.5 text-sm font-semibold", tone === "muted" && "text-muted", tone === "warn" && "text-warn-fg", tone === "pos" && "text-pos-fg")}>{value}</div>
    </div>
  );
}

const Th = ({ children, right }: { children?: React.ReactNode; right?: boolean }) => <th className={cx("px-3 py-2 font-medium", right && "text-right")}>{children}</th>;
const tableHead = "border-b border-border text-left text-[11px] font-medium tracking-wide text-subtle uppercase";

function Steps({ items }: { items: React.ReactNode[] }) {
  return (
    <ol className="space-y-2.5 text-sm text-muted">
      {items.map((t, i) => (
        <li key={i} className="flex gap-3">
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent/15 text-xs font-semibold text-accent-fg">{i + 1}</span>
          <span>{t}</span>
        </li>
      ))}
    </ol>
  );
}

const range = (r: { from: string; to: string } | null) => (r ? (r.from === r.to ? shortDate(r.from) : `${shortDate(r.from)} – ${shortDate(r.to)} ${r.to.slice(0, 4)}`) : "—");
const accountLabel = (a: Account) => `${a.institution ? `${a.institution} · ` : ""}${a.name}`;

// ── Money Manager ─────────────────────────────────────────────────────────
const MM_TYPES = ["checking", "savings", "credit_card", "cash", "brokerage", "retirement", "loan", "other"];

export function MoneyManagerImport() {
  const accounts = (useAccounts().data ?? []).filter((a) => !a.archived);
  const categories = useCategories().data ?? [];
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<MMPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [acc, setAcc] = useState<Record<string, string>>({}); // account id | "new" | "skip"
  const [accType, setAccType] = useState<Record<string, string>>({});
  const [cat, setCat] = useState<Record<string, string>>({}); // category id | "create" | "none"

  const load = async (f: File) => {
    if (!/\.(xlsx|xls|csv)$/i.test(f.name)) return toast.error("Use the .xlsx (or .xls / .csv) file Money Manager exports");
    setBusy(true);
    try {
      const p = await upload<MMPreview>("/import/moneymanager/preview", f);
      setFile(f);
      setPreview(p);
      setAcc(Object.fromEntries(p.accounts.map((a) => [a.name, a.suggestion ? String(a.suggestion) : "new"])));
      setAccType(Object.fromEntries(p.accounts.map((a) => [a.name, a.guessedType])));
      setCat(Object.fromEntries(p.categories.map((c) => [c.key, c.suggestion ? String(c.suggestion) : "create"])));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const commit = useAction(
    () => {
      const mapping: MMMapping = {
        accountMap: Object.fromEntries(
          preview!.accounts.map((a) => [
            a.name,
            acc[a.name] === "skip" ? null : acc[a.name] === "new" ? { create: { name: a.name, type: accType[a.name] ?? "checking", currency: a.currency } } : Number(acc[a.name]),
          ]),
        ),
        categoryMap: Object.fromEntries(preview!.categories.map((c) => [c.key, cat[c.key] === "create" ? "create" : cat[c.key] === "none" ? null : Number(cat[c.key])])),
      };
      return upload<MMCommitResult>("/import/moneymanager/commit", file!, { mapping: JSON.stringify(mapping) });
    },
    {
      success: (r) => {
        const n = r.inserted.expense + r.inserted.income + r.inserted.transfer + r.inserted.adjustment;
        return `Imported ${n} transactions${r.duplicates ? ` · ${r.duplicates} already here` : ""}${r.createdAccounts.length ? ` · ${r.createdAccounts.length} new accounts` : ""}`;
      },
    },
  );

  const reset = () => (setFile(null), setPreview(null));

  if (!preview)
    return (
      <div className="grid gap-4 md:gap-5 lg:grid-cols-[1.4fr_1fr]">
        <Card className="p-5">
          <h2 className="mb-1 text-base font-semibold">Import from Money Manager</h2>
          <p className="mb-4 text-sm text-muted">
            Bring in your history — or top up every month. Rows you've imported before are recognised and skipped, so overlapping exports are safe.
          </p>
          <DropZone accept=".xlsx,.xls,.csv" busy={busy} title="Drop your Money Manager export, or click to choose" hint="Excel (.xlsx / .xls) or CSV · max 15 MB · nothing is written until you confirm" onFile={load} />
        </Card>
        <Card className="p-5">
          <h3 className="mb-3 text-sm font-semibold">How to export</h3>
          <Steps
            items={[
              <>
                In Money Manager open <b className="text-fg">Settings → Backup → Export data to Excel</b>, pick the period, and share the file to your computer (email, Drive…).
              </>,
              "Drop it here. You'll see what was found and map each Money Manager account and category to FinManager ones (or create them).",
              "Transfers between accounts become transfers; balance edits are skipped unless you map them. One click undoes the whole import.",
            ]}
          />
        </Card>
      </div>
    );

  const inserted = preview.counts.expense + preview.counts.income + preview.counts.transfer + preview.counts.adjustment;
  const catOptions = (kind: string) => categories.filter((c) => c.kind === kind);

  return (
    <div className="space-y-4 md:space-y-5">
      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <FileSpreadsheet className="size-5 text-accent-fg" />
          <div className="min-w-0">
            <div className="truncate font-semibold">{preview.filename}</div>
            <div className="text-xs text-subtle">Money Manager export · {range(preview.dateRange)}</div>
          </div>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={reset}>
            Choose another file
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Expenses" value={preview.counts.expense} />
          <Stat label="Income" value={preview.counts.income} />
          <Stat label="Transfers" value={preview.counts.transfer} />
          <Stat label="Balance edits" value={preview.counts.adjustment} tone="muted" />
          <Stat label="Already imported" value={preview.duplicates} tone="muted" />
          <Stat label="Unreadable rows" value={preview.skipped} tone={preview.skipped ? "warn" : "muted"} />
        </div>
      </Card>

      {inserted === 0 ? (
        <Card className="p-6 text-center text-sm text-muted">Everything in this file is already in FinManager — nothing new to import.</Card>
      ) : (
        <>
          <div className="grid gap-4 md:gap-5 xl:grid-cols-2">
            <Card className="overflow-hidden">
              <CardHeader title="Accounts" subtitle="Where each Money Manager account's transactions should go" icon={<Wallet className="size-3.5" />} />
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-sm">
                  <thead>
                    <tr className={tableHead}>
                      <Th>Money Manager</Th>
                      <Th />
                      <Th>FinManager account</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.accounts.map((a) => (
                      <tr key={a.name} className="border-b border-border/60 last:border-0">
                        <td className="px-3 py-2">
                          <div className="font-medium">{a.name}</div>
                          <div className="text-[11px] text-subtle">
                            {a.rows} rows · {a.currency}
                          </div>
                        </td>
                        <td className="px-1 text-subtle">
                          <ArrowRight className="size-3.5" />
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-2">
                            <Select value={acc[a.name] ?? "new"} onChange={(e) => setAcc({ ...acc, [a.name]: e.target.value })} className="min-w-44 flex-1">
                              <option value="new">+ Create “{a.name}”</option>
                              {accounts.map((x) => (
                                <option key={x.id} value={x.id}>
                                  {accountLabel(x)}
                                </option>
                              ))}
                              <option value="skip">Skip these rows</option>
                            </Select>
                            {acc[a.name] === "new" && (
                              <Select value={accType[a.name] ?? "checking"} onChange={(e) => setAccType({ ...accType, [a.name]: e.target.value })} className="w-36" aria-label="New account type">
                                {MM_TYPES.map((t) => (
                                  <option key={t} value={t}>
                                    {ACCOUNT_TYPE_LABEL[t] ?? t}
                                  </option>
                                ))}
                              </Select>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader title="Categories" subtitle="Subcategories that match a FinManager category by name use it automatically" />
              <div className="max-h-[420px] overflow-auto">
                <table className="w-full min-w-[480px] text-sm">
                  <thead className="sticky top-0 bg-surface">
                    <tr className={tableHead}>
                      <Th>Money Manager</Th>
                      <Th />
                      <Th>FinManager category</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.categories.map((c) => (
                      <tr key={c.key} className="border-b border-border/60 last:border-0">
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5 font-medium">
                            {c.name}
                            <Badge tone={c.kind === "income" ? "pos" : "neutral"}>{c.kind}</Badge>
                          </div>
                          <div className="max-w-56 truncate text-[11px] text-subtle" title={c.subcategories.join(", ")}>
                            {c.rows} rows{c.subcategories.length ? ` · ${c.subcategories.join(", ")}` : ""}
                          </div>
                        </td>
                        <td className="px-1 text-subtle">
                          <ArrowRight className="size-3.5" />
                        </td>
                        <td className="px-3 py-2">
                          <Select value={cat[c.key] ?? "create"} onChange={(e) => setCat({ ...cat, [c.key]: e.target.value })} className="w-full min-w-44">
                            <option value="create">+ Create “{c.name}”</option>
                            {catOptions(c.kind).map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.name}
                              </option>
                            ))}
                            <option value="none">Leave uncategorised</option>
                          </Select>
                        </td>
                      </tr>
                    ))}
                    {!preview.categories.length && (
                      <tr>
                        <td colSpan={3} className="px-3 py-4 text-center text-xs text-muted">
                          No categories in this file
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>

          <Card className="overflow-hidden">
            <CardHeader title="Latest rows" subtitle={`Showing ${preview.sample.length} of ${inserted} new transactions`} />
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className={tableHead}>
                    <Th>Date</Th>
                    <Th>Account</Th>
                    <Th>Category</Th>
                    <Th>Note</Th>
                    <Th right>Amount</Th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((r, i) => (
                    <tr key={i} className="border-b border-border/60 last:border-0">
                      <td className="px-3 py-2 text-xs whitespace-nowrap text-muted">{shortDate(r.date)}</td>
                      <td className="px-3 py-2 text-xs">{r.kind === "transfer" ? `${r.account || "Outside"} → ${r.toAccount || "Outside"}` : r.account}</td>
                      <td className="px-3 py-2 text-xs text-muted">{r.kind === "transfer" ? "Transfer" : r.kind === "adjustment" ? "Balance edit" : [r.category, r.subcategory].filter(Boolean).join(" · ")}</td>
                      <td className="max-w-64 truncate px-3 py-2">{r.note || r.description}</td>
                      <td className="px-3 py-2 text-right">
                        <Money cents={r.amount} currency={r.currency} tone={r.kind === "transfer" ? "muted" : "auto"} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="text-xs text-subtle">You can undo the whole import afterwards.</span>
            <Button variant="ghost" onClick={reset}>
              Cancel
            </Button>
            <Button variant="primary" size="lg" loading={commit.isPending} onClick={() => commit.mutateAsync(undefined).then(reset, () => {})}>
              Import {inserted} transactions
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Brokers ───────────────────────────────────────────────────────────────
const FORMAT_LABEL: Record<string, string> = {
  "ibkr-activity": "IBKR activity statement",
  "ibkr-flex": "IBKR Flex query",
  moomoo: "Moomoo order history",
  generic: "Generic trades file",
};

/** Amount with its currency code — broker files mix USD, SGD, HKD… so "$" alone is ambiguous. */
const amt = (n: number, cur: string) => `${n.toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}${cur ? ` ${cur}` : ""}`;

function RecordRow({ r }: { r: BrokerRecord }) {
  if (r.kind === "trade")
    return (
      <>
        <td className="px-3 py-2">
          <Badge tone={r.side === "buy" ? "accent" : "warn"}>{r.side}</Badge>
        </td>
        <td className="px-3 py-2 font-medium">{r.symbol}</td>
        <td className="num px-3 py-2 text-right whitespace-nowrap" data-private>
          {r.quantity.toLocaleString()} @ {amt(r.price, r.currency)}
        </td>
        <td className="num px-3 py-2 text-right whitespace-nowrap text-muted" data-private>
          {r.fees ? amt(r.fees, r.currency) : "—"}
        </td>
      </>
    );
  if (r.kind === "dividend")
    return (
      <>
        <td className="px-3 py-2">
          <Badge tone="pos">dividend</Badge>
        </td>
        <td className="px-3 py-2 font-medium">{r.symbol}</td>
        <td className="num px-3 py-2 text-right whitespace-nowrap" data-private>
          {amt(r.amount, r.currency)}
        </td>
        <td className="num px-3 py-2 text-right whitespace-nowrap text-muted" data-private>
          {r.tax ? `${amt(r.tax, r.currency)} tax` : "—"}
        </td>
      </>
    );
  return (
    <>
      <td className="px-3 py-2">
        <Badge>{r.cashKind}</Badge>
      </td>
      <td className="max-w-56 truncate px-3 py-2 text-xs text-muted">{r.description}</td>
      <td className="num px-3 py-2 text-right whitespace-nowrap" data-private>
        {amt(r.amount, r.currency)}
      </td>
      <td className="px-3 py-2" />
    </>
  );
}

export function BrokerImport() {
  const all = (useAccounts().data ?? []).filter((a) => !a.archived);
  const brokers = all.filter((a) => a.type === "brokerage" || a.isInvestment);
  const banks = all.filter((a) => ["checking", "savings", "cash"].includes(a.type));
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<BrokerPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [accountId, setAccountId] = useState<string>("");
  const [depositFrom, setDepositFrom] = useState<string>("");
  const [symbols, setSymbols] = useState<Record<string, string>>({});

  const load = async (f: File, acct = accountId) => {
    if (!/\.(csv|txt|xlsx|xls)$/i.test(f.name)) return toast.error("Use a .csv (or .xlsx) export from your broker");
    setBusy(true);
    try {
      const p = await upload<BrokerPreview>("/import/broker/preview", f, acct ? { accountId: acct } : {});
      setFile(f);
      setPreview(p);
      if (!acct && p.accountId) setAccountId(String(p.accountId));
      setSymbols((prev) => Object.fromEntries(p.symbols.map((s) => [s.raw, prev[s.raw] ?? s.suggested])));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const commit = useAction(
    () =>
      upload<BrokerCommitResult>("/import/broker/commit", file!, {
        accountId,
        mapping: JSON.stringify({ symbolMap: symbols }),
        ...(depositFrom ? { depositAccountId: depositFrom } : {}),
      }),
    {
      success: (r) =>
        [`Imported ${r.trades} trades`, r.dividends && `${r.dividends} dividends`, r.cash && `${r.cash} cash movements`, r.feesUpdated && `fees added to ${r.feesUpdated} existing trades`, r.duplicates && `${r.duplicates} already here`]
          .filter(Boolean)
          .join(" · "),
    },
  );
  const reset = () => (setFile(null), setPreview(null));

  if (!preview)
    return (
      <div className="grid gap-4 md:gap-5 lg:grid-cols-[1.4fr_1fr]">
        <Card className="p-5">
          <h2 className="mb-1 text-base font-semibold">Import trades & fees from your broker</h2>
          <p className="mb-4 text-sm text-muted">Commissions, platform and exchange fees come straight from the broker's file — no typing. Trades you already logged by hand are matched and get their fees filled in.</p>
          <Field label="Brokerage account (optional — guessed from the file)" className="mb-4">
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Detect automatically</option>
              {brokers.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a)}
                </option>
              ))}
            </Select>
          </Field>
          <DropZone accept=".csv,.txt,.xlsx,.xls" busy={busy} title="Drop an IBKR or Moomoo export, or click to choose" hint="CSV (or Excel) · max 15 MB · nothing is written until you confirm" onFile={(f) => load(f)} />
        </Card>
        <Card className="p-5">
          <h3 className="mb-3 text-sm font-semibold">Where to get the file</h3>
          <Steps
            items={[
              <>
                <b className="text-fg">IBKR</b>: Performance & Reports → Statements → <i>Activity</i> statement, period of your choice, format <b className="text-fg">CSV</b>. Trades, dividends + withholding tax, deposits, fees and interest are all read. A Flex Query CSV with trades also works.
              </>,
              <>
                <b className="text-fg">Moomoo</b>: in the desktop app, open order history for your account and export it (CSV). Export formats differ between versions — the preview below shows exactly what was detected before anything is saved.
              </>,
              "Check the Yahoo symbols (SGX shares need “.SI”, HK shares “.HK”) and import. Re-importing an overlapping period is safe; one click undoes it.",
            ]}
          />
        </Card>
      </div>
    );

  const c = preview.counts;
  const total = c.buys + c.sells + c.dividends + c.deposits + c.fees + c.interest;
  return (
    <div className="space-y-4 md:space-y-5">
      <Card className="p-5">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <CandlestickChart className="size-5 text-accent-fg" />
          <div className="min-w-0">
            <div className="truncate font-semibold">{preview.filename}</div>
            <div className="text-xs text-subtle">
              {FORMAT_LABEL[preview.format]} · {range(preview.dateRange)}
            </div>
          </div>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={reset}>
            Choose another file
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          <Stat label="Buys" value={c.buys} />
          <Stat label="Sells" value={c.sells} />
          <Stat label="Dividends" value={c.dividends} />
          <Stat label="Deposits / withdrawals" value={c.deposits} />
          <Stat label="Fees & interest" value={c.fees + c.interest} />
          <Stat label="Fees filled in" value={preview.feesUpdatable} tone={preview.feesUpdatable ? "pos" : "muted"} />
          <Stat label="Already imported" value={preview.duplicates} tone="muted" />
        </div>
        {(preview.feeTotals.length > 0 || preview.skipped.length > 0) && (
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
            {preview.feeTotals.length > 0 && (
              <span>
                Trading fees in file:{" "}
                <b className="num text-fg" data-private>
                  {preview.feeTotals.map((f) => amt(f.amount, f.currency === "?" ? "" : f.currency)).join(" + ")}
                </b>
              </span>
            )}
            {preview.skipped.map((s) => (
              <span key={s.reason} className="text-warn-fg">
                Skipped {s.count} · {s.reason}
              </span>
            ))}
          </div>
        )}
      </Card>

      <div className="grid gap-4 md:gap-5 xl:grid-cols-[1fr_1.3fr]">
        <Card className="p-5">
          <div className="grid gap-3">
            <Field label="Import into">
              <Select
                value={accountId}
                onChange={(e) => {
                  setAccountId(e.target.value);
                  if (file && e.target.value) load(file, e.target.value);
                }}
              >
                <option value="">Choose brokerage account…</option>
                {brokers.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountLabel(a)} · {a.currency}
                  </option>
                ))}
              </Select>
            </Field>
            {c.deposits > 0 && (
              <Field label="Deposits came from" hint="Pick your bank to record both sides of each transfer.">
                <Select value={depositFrom} onChange={(e) => setDepositFrom(e.target.value)}>
                  <option value="">Outside FinManager (deposit only)</option>
                  {banks.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountLabel(a)}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>
          {preview.symbols.length > 0 && (
            <div className="mt-5">
              <div className="mb-2 text-[11px] font-medium tracking-wide text-subtle uppercase">Symbols → Yahoo Finance</div>
              <div className="max-h-80 space-y-1.5 overflow-auto pr-1">
                {preview.symbols.map((s) => (
                  <div key={s.raw} className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{s.raw}</div>
                      <div className="truncate text-[11px] text-subtle">
                        {s.name || "—"} · {s.count}×{s.currency ? ` · ${s.currency}` : ""}
                      </div>
                    </div>
                    <ArrowRight className="size-3.5 shrink-0 text-subtle" />
                    <div className="w-32 shrink-0">
                      <Input value={symbols[s.raw] ?? s.suggested} onChange={(e) => setSymbols({ ...symbols, [s.raw]: e.target.value.toUpperCase() })} className="num h-8 text-xs" aria-label={`Yahoo symbol for ${s.raw}`} />
                    </div>
                    <span className="w-12 shrink-0">{s.known && (symbols[s.raw] ?? s.suggested) === s.suggested && <Badge tone="pos" title="Already in your portfolio">known</Badge>}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>

        <Card className="overflow-hidden">
          <CardHeader title="Latest rows" subtitle={total ? `Showing ${preview.sample.length} of ${total} new rows` : "Nothing new in this file"} />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className={tableHead}>
                  <Th>Date</Th>
                  <Th>Type</Th>
                  <Th>Symbol</Th>
                  <Th right>Amount</Th>
                  <Th right>Fees</Th>
                </tr>
              </thead>
              <tbody>
                {preview.sample.map((r, i) => (
                  <tr key={i} className="border-b border-border/60 last:border-0">
                    <td className="px-3 py-2 text-xs whitespace-nowrap text-muted">{shortDate(r.date)}</td>
                    <RecordRow r={r} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button variant="ghost" onClick={reset}>
          Cancel
        </Button>
        <Button variant="primary" size="lg" disabled={!accountId || (total === 0 && !preview.feesUpdatable)} loading={commit.isPending} onClick={() => commit.mutateAsync(undefined).then(reset, () => {})}>
          Import {total} rows{preview.feesUpdatable ? ` + fill ${preview.feesUpdatable} fees` : ""}
        </Button>
      </div>
    </div>
  );
}

// ── Recent imports (undo) ─────────────────────────────────────────────────
const KIND_LABEL = (k: string) => (k === "moneymanager" ? "Money Manager" : k.startsWith("broker:") ? (FORMAT_LABEL[k.slice(7)] ?? "Broker") : k);

export function RecentImports() {
  const q = useQuery({ queryKey: ["imports"], queryFn: () => api<ImportBatch[]>("/imports") });
  const undo = useAction((id: string) => del<{ transactions: number; trades: number; feesRestored: number }>(`/imports/${id}`), {
    success: (r) => `Import undone · removed ${r.transactions} transactions and ${r.trades} trades`,
  });
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <Card className="overflow-hidden">
      <CardHeader title="Recent imports" subtitle="Undo removes everything that import added" icon={<History className="size-3.5" />} />
      <ul>
        {list.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 px-5 py-2.5 text-sm">
            <span className="flex min-w-0 flex-1 basis-64 items-center gap-2">
              <Badge tone={b.kind === "moneymanager" ? "accent" : "neutral"} className="shrink-0">
                {KIND_LABEL(b.kind)}
              </Badge>
              <span className="min-w-0 truncate" title={b.filename}>
                {b.filename}
              </span>
            </span>
            <span className="text-xs text-muted">
              {[b.transactions && `${b.transactions} transactions`, b.trades && `${b.trades} trades`, typeof b.summary.feesUpdated === "number" && b.summary.feesUpdated ? `${b.summary.feesUpdated} fees` : ""].filter(Boolean).join(" · ") ||
                "nothing new"}
            </span>
            <span className="text-xs text-subtle">{relTime(`${b.createdAt.replace(" ", "T")}Z`)}</span>
            <Button
              size="sm"
              variant="ghost"
              loading={undo.isPending && undo.variables === b.id}
              onClick={() => confirm(`Undo the import of “${b.filename}”? Everything it added will be removed.`) && undo.mutate(b.id)}
            >
              <Undo2 className="size-3.5" /> Undo
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
