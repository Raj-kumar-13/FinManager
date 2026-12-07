import { Fragment, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, CandlestickChart, CircleCheck, FileSpreadsheet, FileUp, History, TriangleAlert, Undo2, Wallet } from "lucide-react";
import { api, del, type Account, type Category } from "@/lib/api";
import type { BrokerCommitResult, BrokerPreview, BrokerRecord, BrokerRow, ImportBatch, MMCommitResult, MMMapping, MMPreview, MMRow, MMSubTarget, Overrides } from "@/lib/importTypes";
import { useAccounts, useAction, useCategories } from "@/lib/queries";
import { ACCOUNT_TYPE_LABEL, relTime, shortDate } from "@/lib/format";
import { Badge, Button, Card, CardHeader, Field, Input, Money, Select, cx } from "./ui";
import { ImportReview, isIncluded, overridesFor, reviewCounts } from "./FileImportReview";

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

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Same-kind categories, each parent followed by its subcategories. */
function orderedCats(categories: Category[], kind: string) {
  const list = categories.filter((c) => c.kind === kind);
  const tops = list.filter((c) => c.parent_id == null || !list.some((p) => p.id === c.parent_id));
  return tops.flatMap((t) => [{ c: t, sub: false }, ...list.filter((c) => c.parent_id === t.id).map((c) => ({ c, sub: true }))]);
}

/** Where a Money Manager subcategory goes when you haven't picked: a same-named child of the chosen parent, else any same-named category, else a new subcategory. */
function autoSub(categories: Category[], kind: string, parent: string, name: string): string {
  const pid = Number(parent) || null;
  const pool = categories.filter((c) => c.kind === kind && same(c.name, name) && c.id !== pid);
  const hit = (pid ? pool.find((c) => c.parent_id === pid) : undefined) ?? pool[0];
  if (hit) return String(hit.id);
  if (parent === "none") return "parent";
  if (pid && categories.find((c) => c.id === pid)?.parent_id != null) return "parent"; // one level only
  return "create";
}

const mmSearch = (r: MMRow) => `${r.account} ${r.toAccount} ${r.category} ${r.subcategory} ${r.description} ${r.kind}`;
const mmContext = (r: MMRow) =>
  r.kind === "transfer" ? (
    <span className="text-muted">
      {r.account || "Outside"} → {r.toAccount || "Outside"}
    </span>
  ) : (
    <span>
      <span className="text-muted">{r.account}</span>
      <span className="text-subtle"> · </span>
      {r.kind === "adjustment" ? <span className="text-subtle">Balance edit</span> : [r.category, r.subcategory].filter(Boolean).join(" › ") || <span className="text-subtle">Uncategorised</span>}
    </span>
  );
const mmAmount = (r: MMRow) => <Money cents={r.amount} currency={r.currency} tone={r.kind === "transfer" ? "muted" : "auto"} />;
const mmBadge = (r: MMRow) => (r.kind === "transfer" ? <Badge>transfer</Badge> : r.kind === "adjustment" ? <Badge>balance edit</Badge> : r.kind === "income" ? <Badge tone="pos">income</Badge> : null);

export function MoneyManagerImport() {
  const accounts = (useAccounts().data ?? []).filter((a) => !a.archived);
  const categories = useCategories().data ?? [];
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<MMPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [acc, setAcc] = useState<Record<string, string>>({}); // account id | "new" | "skip"
  const [accType, setAccType] = useState<Record<string, string>>({});
  const [cat, setCat] = useState<Record<string, string>>({}); // category id | "create" | "none"
  const [sub, setSub] = useState<Record<string, string>>({}); // explicit choices: category id | "create" | "parent"
  const [ov, setOv] = useState<Overrides>({});
  const subValue = (catKey: string, kind: string, key: string, name: string) => sub[key] ?? autoSub(categories, kind, cat[catKey] ?? "create", name);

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
      setSub({});
      setOv({});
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
        subcategoryMap: Object.fromEntries(
          preview!.categories.flatMap((c) =>
            c.subcategories.map((s): [string, MMSubTarget] => {
              const v = subValue(c.key, c.kind, s.key, s.name);
              return [s.key, v === "create" || v === "parent" ? v : Number(v)];
            }),
          ),
        ),
        overrides: overridesFor(preview!.rows, ov),
      };
      return upload<MMCommitResult>("/import/moneymanager/commit", file!, { mapping: JSON.stringify(mapping) });
    },
    {
      success: (r) => {
        const n = r.inserted.expense + r.inserted.income + r.inserted.transfer + r.inserted.adjustment;
        return `Imported ${n} transactions${r.removed ? ` · ${r.removed} left out` : ""}${r.duplicates ? ` · ${r.duplicates} already here` : ""}${r.createdAccounts.length ? ` · ${r.createdAccounts.length} new accounts` : ""}`;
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
              "Drop it here. Map each Money Manager account, category and subcategory to FinManager ones (or create them).",
              "Review every row: fix descriptions or notes, or untick rows you don't want. Rows you leave out stay out of future imports too.",
              "Transfers between accounts become transfers; balance edits are skipped unless you map them. One click undoes the whole import.",
            ]}
          />
        </Card>
      </div>
    );

  const live = { expense: 0, income: 0, transfer: 0, adjustment: 0 };
  for (const r of preview.rows) if (isIncluded(r, ov)) live[r.kind]++;
  const rc = reviewCounts(preview.rows, ov);
  const inserted = rc.included;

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
          <Stat label="Expenses" value={live.expense} />
          <Stat label="Income" value={live.income} />
          <Stat label="Transfers" value={live.transfer} />
          <Stat label="Balance edits" value={live.adjustment} tone="muted" />
          <Stat label="Already imported" value={preview.duplicates} tone="muted" />
          <Stat label={rc.removed ? "Removed by you" : "Unreadable rows"} value={rc.removed || preview.skipped} tone={rc.removed || preview.skipped ? "warn" : "muted"} />
        </div>
      </Card>

      {rc.candidates === 0 ? (
        <Card className="p-6 text-center text-sm text-muted">Everything in this file is already in FinManager — nothing new to import.</Card>
      ) : (
        <>
          <div className="grid gap-4 md:gap-5 xl:grid-cols-2">
            <Card className="overflow-hidden">
              <CardHeader title="Accounts" subtitle="Where each Money Manager account's transactions should go" icon={<Wallet className="size-3.5" />} />
              <div>
                <table className="w-full table-fixed text-sm">
                  {/* Fits the screen: names wrap, pickers shrink — no sideways scrolling on phones. */}
                  <colgroup>
                    <col className="w-[40%]" />
                    <col className="w-5" />
                    <col />
                  </colgroup>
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
              <CardHeader title="Categories" subtitle="Money Manager subcategories become FinManager subcategories under the category you pick" />
              <div>
                <table className="w-full table-fixed text-sm">
                  {/* Fits the screen: names wrap, pickers shrink — no sideways scrolling on phones. */}
                  <colgroup>
                    <col className="w-[40%]" />
                    <col className="w-5" />
                    <col />
                  </colgroup>
                  <thead>
                    <tr className={tableHead}>
                      <Th>Money Manager</Th>
                      <Th />
                      <Th>FinManager category</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.categories.map((c) => {
                      const parent = cat[c.key] ?? "create";
                      const parentCat = categories.find((x) => String(x.id) === parent);
                      const parentName = parent === "create" ? c.name : parentCat?.name;
                      const canCreate = parent === "create" || (parentCat != null && parentCat.parent_id == null);
                      return (
                        <Fragment key={c.key}>
                          <tr className={cx("border-border/60", !c.subcategories.length && "border-b")}>
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-1.5 font-medium">
                                {c.name}
                                <Badge tone={c.kind === "income" ? "pos" : "neutral"}>{c.kind}</Badge>
                              </div>
                              <div className="text-[11px] text-subtle">
                                {c.rows} rows{c.subcategories.length ? ` · ${c.subcategories.length} subcategories` : ""}
                              </div>
                            </td>
                            <td className="px-1 text-subtle">
                              <ArrowRight className="size-3.5" />
                            </td>
                            <td className="px-3 py-2">
                              <Select value={parent} onChange={(e) => setCat({ ...cat, [c.key]: e.target.value })} className="w-full min-w-44" aria-label={`FinManager category for ${c.name}`}>
                                <option value="create">+ Create “{c.name}”</option>
                                {orderedCats(categories, c.kind).map(({ c: x, sub: isSub }) => (
                                  <option key={x.id} value={x.id}>
                                    {isSub ? `\u00a0\u00a0\u00a0↳ ${x.name}` : x.name}
                                  </option>
                                ))}
                                <option value="none">Leave uncategorised</option>
                              </Select>
                            </td>
                          </tr>
                          {c.subcategories.map((s, i) => {
                            const v = subValue(c.key, c.kind, s.key, s.name);
                            const children = categories.filter((x) => x.kind === c.kind && parentCat && x.parent_id === parentCat.id);
                            const others = orderedCats(categories, c.kind).filter(({ c: x }) => !children.some((ch) => ch.id === x.id) && String(x.id) !== parent);
                            return (
                              <tr key={s.key} className={cx("border-border/60", i === c.subcategories.length - 1 && "border-b")}>
                                <td className="py-1 pr-3 pl-7 text-xs">
                                  <span className="text-subtle">↳ </span>
                                  {s.name}
                                  <span className="text-subtle"> · {s.rows}</span>
                                </td>
                                <td className="px-1 text-subtle">
                                  <ArrowRight className="size-3" />
                                </td>
                                <td className="px-3 py-1">
                                  <Select
                                    value={v}
                                    onChange={(e) => setSub({ ...sub, [s.key]: e.target.value })}
                                    className={cx("h-8 w-full min-w-44 text-xs", sub[s.key] === undefined && "text-muted")}
                                    aria-label={`FinManager category for ${c.name} › ${s.name}`}
                                  >
                                    {canCreate && <option value="create">+ New subcategory “{s.name}”{parentName ? ` under ${parentName}` : ""}</option>}
                                    {children.length > 0 && (
                                      <optgroup label={`Under ${parentCat!.name}`}>
                                        {children.map((x) => (
                                          <option key={x.id} value={x.id}>
                                            {x.name}
                                          </option>
                                        ))}
                                      </optgroup>
                                    )}
                                    <option value="parent">{parent === "none" ? "Uncategorised" : `Just “${parentName ?? c.name}”`} (subcategory in note)</option>
                                    <optgroup label="Other categories">
                                      {others.map(({ c: x, sub: isSub }) => (
                                        <option key={x.id} value={x.id}>
                                          {isSub ? `${categories.find((pp) => pp.id === x.parent_id)?.name ?? ""} › ${x.name}` : x.name}
                                        </option>
                                      ))}
                                    </optgroup>
                                  </Select>
                                </td>
                              </tr>
                            );
                          })}
                        </Fragment>
                      );
                    })}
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

          <ImportReview
            rows={preview.rows}
            overrides={ov}
            onChange={setOv}
            searchText={mmSearch}
            context={mmContext}
            amount={mmAmount}
            badge={mmBadge}
            merchantLabel="Description"
            noun="transactions"
          />

          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="text-xs text-subtle">You can undo the whole import afterwards.</span>
            <Button variant="ghost" onClick={reset}>
              Cancel
            </Button>
            <Button variant="primary" size="lg" disabled={inserted === 0} loading={commit.isPending} onClick={() => commit.mutateAsync(undefined).then(reset, () => {})}>
              Import {inserted.toLocaleString()} transactions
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
  "moomoo-statement": "Moomoo monthly statement",
  generic: "Generic trades file",
};

/** Amount with its currency code — broker files mix USD, SGD, HKD… so "$" alone is ambiguous. */
const amt = (n: number, cur: string) => `${n.toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}${cur ? ` ${cur}` : ""}`;

const brokerKind = (r: BrokerRecord) => (r.kind === "trade" ? r.side : r.kind === "dividend" ? "dividend" : r.cashKind);
const brokerSearch = (r: BrokerRow) => `${brokerKind(r)} ${r.kind === "cash" ? r.description : `${r.symbol} ${r.name}`} ${r.currency}`;
const brokerContext = (r: BrokerRow) => (
  <span className="flex items-center gap-1.5">
    <Badge tone={r.kind === "trade" ? (r.side === "buy" ? "accent" : "warn") : r.kind === "dividend" ? "pos" : "neutral"}>{brokerKind(r)}</Badge>
    {r.kind !== "cash" && (
      <span className="min-w-0 truncate">
        <b className="font-medium">{r.symbol}</b>
        {r.name && <span className="text-subtle"> · {r.name}</span>}
      </span>
    )}
  </span>
);
const brokerReadonly = (r: BrokerRow) =>
  r.kind === "trade" ? (
    <span className="num text-xs text-muted" data-private>
      {r.quantity.toLocaleString()} @ {amt(r.price, r.currency)}
    </span>
  ) : r.kind === "dividend" ? (
    <span className="text-xs text-muted">Dividend{r.tax ? ` · ${amt(r.tax, r.currency)} tax withheld` : ""}</span>
  ) : null;
const brokerAmount = (r: BrokerRow) => (
  <span className="num whitespace-nowrap" data-private>
    {r.kind === "trade" ? (
      <>
        {amt(r.quantity * r.price, r.currency)}
        <span className="block text-[11px] text-subtle">{r.fees ? `fees ${amt(r.fees, r.currency)}` : "no fees"}</span>
      </>
    ) : (
      amt(r.amount, r.currency)
    )}
  </span>
);
const brokerBadge = (r: BrokerRow) => (r.status === "fees" ? <Badge tone="pos" title="Matches a trade you typed by hand — importing fills in its fees">fills fees</Badge> : null);
const brokerEditable = (r: BrokerRow) => r.kind === "cash";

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
  const [ov, setOv] = useState<Overrides>({});

  const load = async (f: File, acct = accountId) => {
    if (!/\.(csv|txt|xlsx|xls|pdf)$/i.test(f.name)) return toast.error("Use a .csv (or .xlsx) export from your broker, or a moomoo monthly statement PDF");
    setBusy(true);
    try {
      const p = await upload<BrokerPreview>("/import/broker/preview", f, acct ? { accountId: acct } : {});
      setFile(f);
      setPreview(p);
      if (!acct && p.accountId) setAccountId(String(p.accountId));
      setSymbols((prev) => Object.fromEntries(p.symbols.map((s) => [s.raw, prev[s.raw] ?? s.suggested])));
      // Keep review choices when only the target account changed (same file, same row ids).
      if (f !== file) setOv({});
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
        mapping: JSON.stringify({ symbolMap: symbols, overrides: overridesFor(preview!.rows, ov) }),
        ...(depositFrom ? { depositAccountId: depositFrom } : {}),
      }),
    {
      success: (r) =>
        [
          `Imported ${r.trades} trades`,
          r.dividends && `${r.dividends} dividends`,
          r.cash && `${r.cash} cash movements`,
          r.feesUpdated && `fees added to ${r.feesUpdated} existing trades`,
          r.removed && `${r.removed} left out`,
          r.duplicates && `${r.duplicates} already here`,
        ]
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
          <DropZone
            accept=".csv,.txt,.xlsx,.xls,.pdf"
            busy={busy}
            title="Drop an IBKR or Moomoo export, or click to choose"
            hint="CSV (or Excel) · moomoo monthly statement PDF · max 15 MB · nothing is written until you confirm"
            onFile={(f) => load(f)}
          />
        </Card>
        <Card className="p-5">
          <h3 className="mb-3 text-sm font-semibold">Where to get the file</h3>
          <Steps
            items={[
              <>
                <b className="text-fg">IBKR</b>: Performance & Reports → Statements → <i>Activity</i> statement, period of your choice, format <b className="text-fg">CSV</b>. Trades, dividends + withholding tax, deposits, fees and interest are all read. A Flex Query CSV with trades also works.
              </>,
              <>
                <b className="text-fg">Moomoo</b>: the <b className="text-fg">monthly statement PDF</b> (Account → Statements) brings in deposits, withdrawals and dividends, and checks your holdings against it. For trades, also export the
                order history (CSV) from the desktop app — the preview shows exactly what was detected before anything is saved.
              </>,
              "Check the Yahoo symbols (SGX shares need “.SI”, HK shares “.HK”) and import. Re-importing an overlapping period is safe; one click undoes it.",
            ]}
          />
        </Card>
      </div>
    );

  const c = { buys: 0, sells: 0, dividends: 0, deposits: 0, fees: 0, interest: 0 };
  let feeFills = 0;
  for (const r of preview.rows) {
    if (!isIncluded(r, ov)) continue;
    if (r.status === "fees") feeFills++;
    else if (r.kind === "trade") c[r.side === "buy" ? "buys" : "sells"]++;
    else if (r.kind === "dividend") c.dividends++;
    else c[r.cashKind === "deposit" ? "deposits" : r.cashKind === "fee" ? "fees" : "interest"]++;
  }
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
          <Stat label="Fees filled in" value={feeFills} tone={feeFills ? "pos" : "muted"} />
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
        {preview.checks.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs">
            {preview.checks.map((ch) => (
              <span key={ch.label} className={cx("flex items-center gap-1.5", ch.ok ? "text-muted" : "text-warn-fg")} title={ch.detail}>
                {ch.ok ? <CircleCheck className="size-3.5 text-pos-fg" /> : <TriangleAlert className="size-3.5" />}
                {ch.label}
                {!ch.ok && <span>· {ch.detail}</span>}
              </span>
            ))}
          </div>
        )}
      </Card>

      {preview.positions.length > 0 && (
        <Card className="overflow-hidden">
          <CardHeader
            title="Holdings on the statement"
            subtitle={accountId ? "Compared with the shares your trades in this account add up to" : "Choose the account to compare with your trades"}
            icon={<Wallet className="size-3.5" />}
          />
          <table className="w-full text-sm">
            <thead>
              <tr className={tableHead}>
                <Th>Symbol</Th>
                <Th right>Statement</Th>
                <Th right>FinManager</Th>
              </tr>
            </thead>
            <tbody>
              {preview.positions.map((p) => (
                <tr key={p.symbol} className="border-b border-border/60 last:border-0">
                  <td className="px-3 py-2">
                    <div className="font-medium">{p.held == null ? p.symbol : p.yahoo}</div>
                    <div className="truncate text-[11px] text-subtle">
                      {p.name} · {p.currency}
                    </div>
                  </td>
                  <td className="num px-3 py-2 text-right" data-private>
                    {p.quantity.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {p.held == null ? (
                      <span className="text-xs text-subtle">fund · not tracked</span>
                    ) : (
                      <span className={cx("num inline-flex items-center gap-1.5", !p.ok && "text-warn-fg")} data-private>
                        {p.held.toLocaleString()}
                        {p.ok ? <CircleCheck className="size-3.5 text-pos-fg" /> : <TriangleAlert className="size-3.5" />}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Card className="p-5">
        <div className="grid gap-3 md:grid-cols-2">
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
            <div className="grid max-h-80 gap-x-6 gap-y-1.5 overflow-auto pr-1 md:grid-cols-2">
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


      <ImportReview
        rows={preview.rows}
        overrides={ov}
        onChange={setOv}
        searchText={brokerSearch}
        context={brokerContext}
        amount={brokerAmount}
        badge={brokerBadge}
        merchantEditable={brokerEditable}
        readonlyMerchant={brokerReadonly}
        merchantLabel="Description"
      />

      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button variant="ghost" onClick={reset}>
          Cancel
        </Button>
        <Button variant="primary" size="lg" disabled={!accountId || (total === 0 && !feeFills)} loading={commit.isPending} onClick={() => commit.mutateAsync(undefined).then(reset, () => {})}>
          Import {total.toLocaleString()} rows{feeFills ? ` + fill ${feeFills} fees` : ""}
        </Button>
      </div>
    </div>
  );
}

// ── Recent imports (undo) ─────────────────────────────────────────────────
const STATEMENT_LABEL: Record<string, string> = { "uob-card": "UOB card statement", "uob-bank": "UOB account statement" };
const KIND_LABEL = (k: string) =>
  k === "moneymanager" ? "Money Manager" : k.startsWith("broker:") ? (FORMAT_LABEL[k.slice(7)] ?? "Broker") : k.startsWith("statement:") ? (STATEMENT_LABEL[k.slice(10)] ?? "Statement") : k;
const n = (v: unknown) => (typeof v === "number" ? v : 0);

export function RecentImports() {
  const q = useQuery({ queryKey: ["imports"], queryFn: () => api<ImportBatch[]>("/imports") });
  const undo = useAction((id: string) => del<{ transactions: number; trades: number; feesRestored: number }>(`/imports/${id}`), {
    success: (r) => `Import undone · removed ${r.transactions} transactions and ${r.trades} trades`,
  });
  const list = q.data ?? [];
  if (!list.length) return null;
  return (
    <Card className="overflow-hidden">
      <CardHeader title="Recent imports" subtitle="Undo removes what an import added and puts back what it corrected or deleted" icon={<History className="size-3.5" />} />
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
              {(b.kind.startsWith("statement:")
                ? [n(b.summary.added) && `${n(b.summary.added)} added`, n(b.summary.fixed) && `${n(b.summary.fixed)} corrected`, n(b.summary.removed) && `${n(b.summary.removed)} deleted`]
                : [b.transactions && `${b.transactions} transactions`, b.trades && `${b.trades} trades`, n(b.summary.feesUpdated) && `${n(b.summary.feesUpdated)} fees`]
              )
                .filter(Boolean)
                .join(" · ") || "nothing new"}
            </span>
            <span className="text-xs text-subtle">{relTime(`${b.createdAt.replace(" ", "T")}Z`)}</span>
            <Button
              size="sm"
              variant="ghost"
              loading={undo.isPending && undo.variables === b.id}
              onClick={() => confirm(`Undo the import of “${b.filename}”? Everything it added will be removed${b.kind.startsWith("statement:") ? ", and corrected or deleted rows are put back" : ""}.`) && undo.mutate(b.id)}
            >
              <Undo2 className="size-3.5" /> Undo
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
