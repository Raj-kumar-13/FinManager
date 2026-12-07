import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { CircleCheck, FileUp, FlaskConical, Mail, Pencil, Plus, RefreshCw, Trash2, Webhook } from "lucide-react";
import { api, del, patch, post, type ParseResult, type Rule } from "@/lib/api";
import { useAccounts, useAction, useInbox, useMeta, useRules } from "@/lib/queries";
import { relTime, shortDate } from "@/lib/format";
import { Badge, Button, Card, CardHeader, Chip, EmptyState, Field, Input, Kbd, Modal, Money, Segmented, Select, Skeleton, cx } from "@/components/ui";
import { InboxReviewCard, confidenceInfo } from "@/components/InboxItems";
import { SOURCE_META } from "@/components/icons";
import { BrokerImport, MoneyManagerImport, RecentImports } from "@/components/FileImport";
import { StatementReconcile, previewStatement } from "@/components/StatementImport";
import type { StatementPreview } from "@/lib/importTypes";

type Tab = "review" | "import" | "rules";

export default function InboxPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab) || "review";
  const setTab = (t: Tab) => setParams(t === "review" ? {} : { tab: t }, { replace: true });
  const meta = useMeta().data;
  return (
    <div className="space-y-4 md:space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: "review", label: <>Review queue{meta?.inboxPending ? <span className="num ml-1.5 rounded-full bg-warn/20 px-1.5 text-[10px] text-warn-fg">{meta.inboxPending}</span> : null}</> },
            { value: "import", label: "Import files" },
            { value: "rules", label: "Rules & sources" },
          ]}
        />
      </div>
      {tab === "review" && <Review />}
      {tab === "import" && <ImportPanel />}
      {tab === "rules" && <RulesPanel />}
    </div>
  );
}

// ── Review queue ──────────────────────────────────────────────────────────
function Review() {
  const [status, setStatus] = useState<"pending" | "approved" | "dismissed">("pending");
  const q = useInbox(status);
  // Un-approving changes the ledger and the pending badge too, so refresh everything (useAction does).
  const undo = useAction((id: number) => post(`/inbox/${id}/undo`), { success: "Moved back to pending" });
  const items = q.data ?? [];
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  const high = items.filter((i) => i.confidence >= 0.95 && i.account_id && !i.possible_duplicate_of && i.amount != null);
  const bulk = useAction(() => post<{ results: { ok: boolean }[] }>("/inbox/bulk", { ids: high.map((i) => i.id), action: "approve" }), {
    success: (r) => `Approved ${r.results.filter((x) => x.ok).length} high-confidence items`,
  });

  useEffect(() => setActive((a) => Math.min(a, Math.max(0, items.length - 1))), [items.length]);
  useEffect(() => {
    if (status !== "pending") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea, [role=dialog]")) return;
      if (e.key === "j" || e.key === "ArrowDown") (e.preventDefault(), setActive((a) => Math.min(items.length - 1, a + 1)));
      if (e.key === "k" || e.key === "ArrowUp") (e.preventDefault(), setActive((a) => Math.max(0, a - 1)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items.length, status]);
  useEffect(() => refs.current[active]?.scrollIntoView({ block: "nearest", behavior: "smooth" }), [active]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Chip active={status === "pending"} onClick={() => setStatus("pending")}>
          Pending
        </Chip>
        <Chip active={status === "approved"} onClick={() => setStatus("approved")}>
          Approved
        </Chip>
        <Chip active={status === "dismissed"} onClick={() => setStatus("dismissed")}>
          Dismissed
        </Chip>
        {status === "pending" && items.length > 0 && (
          <span className="ml-auto hidden items-center gap-1.5 text-xs text-subtle md:flex">
            <Kbd>J</Kbd>/<Kbd>K</Kbd> move · <Kbd>A</Kbd> approve · <Kbd>D</Kbd> dismiss
          </span>
        )}
        {status === "pending" && high.length > 1 && (
          <Button size="sm" variant="success" onClick={() => bulk.mutate(undefined)} loading={bulk.isPending} className="md:ml-2">
            <CircleCheck className="size-3.5" /> Approve {high.length} high-confidence
          </Button>
        )}
      </div>

      {q.isLoading ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : !items.length ? (
        <Card>
          <EmptyState icon={<CircleCheck className="size-5 text-pos-fg" />} title={status === "pending" ? "Inbox zero" : `Nothing ${status}`}>
            {status === "pending" ? "Parsed bank alerts and imported statements land here for a quick check before they reach your ledger." : undefined}
          </EmptyState>
        </Card>
      ) : status === "pending" ? (
        <div className="space-y-3">
          {items.map((it, i) => (
            <div key={it.id} ref={(el) => void (refs.current[i] = el)} onFocusCapture={() => setActive(i)} onMouseDown={() => setActive(i)}>
              <InboxReviewCard item={it} active={i === active} />
            </div>
          ))}
        </div>
      ) : (
        <Card className="overflow-hidden">
          <ul>
            {items.map((it) => {
              const S = SOURCE_META[it.source];
              return (
                <li key={it.id} className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5 last:border-0">
                  <S.icon className="size-4 text-subtle" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{it.merchant || "—"}</div>
                    <div className="truncate text-xs text-subtle">
                      {it.sender || S.label} · {it.date ? shortDate(it.date) : "—"} · {it.parser}
                    </div>
                  </div>
                  <Money cents={it.amount} currency={it.currency ?? undefined} className="text-sm" />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => undo.mutate(it.id)}
                  >
                    Undo
                  </Button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}

// ── Import ────────────────────────────────────────────────────────────────
type ImportSource = "bank" | "moneymanager" | "broker";

function ImportPanel() {
  const [params, setParams] = useSearchParams();
  const src = (params.get("src") as ImportSource) || "bank";
  const setSrc = (v: ImportSource) => setParams(v === "bank" ? { tab: "import" } : { tab: "import", src: v }, { replace: true });
  return (
    <div className="space-y-4 md:space-y-5">
      <Segmented
        value={src}
        onChange={setSrc}
        options={[
          { value: "bank", label: "Bank statement" },
          { value: "moneymanager", label: "Money Manager" },
          { value: "broker", label: "Broker (IBKR / Moomoo)" },
        ]}
        className="max-w-full overflow-x-auto"
      />
      {src === "bank" && <BankImport />}
      {src === "moneymanager" && <MoneyManagerImport />}
      {src === "broker" && <BrokerImport />}
      <RecentImports />
    </div>
  );
}

function BankImport() {
  const accounts = useAccounts().data ?? [];
  const meta = useMeta().data;
  const [accountId, setAccountId] = useState<number | "">("");
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ staged: number; duplicates: number; skipped: number; file: string } | null>(null);
  const [statement, setStatement] = useState<{ file: File; preview: StatementPreview } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [, setParams] = useSearchParams();

  const upload = async (file: File) => {
    const kind = /\.pdf$/i.test(file.name) ? "pdf" : /\.(csv|txt)$/i.test(file.name) ? "csv" : null;
    if (!kind) return toast.error("Use a .csv or .pdf file");
    setBusy(true);
    setResult(null);
    try {
      // Statements we know the layout of are read exactly and reconciled against the ledger.
      if (kind === "pdf") {
        const p = await previewStatement(file, accountId ? { accountId: String(accountId) } : {});
        if (p.recognized) return setStatement({ file, preview: p });
        if (p.broker) {
          toast.info("That's a moomoo statement — import it under Broker.");
          return setParams({ tab: "import", src: "broker" }, { replace: true });
        }
      }
      if (!accountId) return toast.error("Choose which account this statement is for first");
      if (kind === "pdf" && !meta?.ai.enabled) return toast.error("This PDF layout isn't built in, and reading other PDFs needs the local AI (Ollama). Export a CSV from your bank instead.");
      const fd = new FormData();
      fd.append("file", file);
      fd.append("accountId", String(accountId));
      const r = await api<{ staged: number; duplicates: number; skipped: number }>(`/import/${kind}`, { method: "POST", body: fd });
      setResult({ ...r, file: file.name });
      window.dispatchEvent(new Event("fm:refresh"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (statement) return <StatementReconcile key={statement.file.name + statement.file.lastModified} file={statement.file} initial={statement.preview} onDone={() => setStatement(null)} />;

  return (
    <div className="grid gap-4 md:gap-5 lg:grid-cols-[1.4fr_1fr]">
      <Card className="p-5">
        <h2 className="mb-1 text-base font-semibold">Drop a bank or credit-card statement</h2>
        <p className="mb-4 text-sm text-muted">
          UOB card and account PDFs are checked line by line against your ledger: missing rows are added, wrong dates or amounts corrected, extras flagged. Other statements are de-duplicated and staged in the review queue.
        </p>
        <Field label="Statement belongs to (optional for UOB PDFs)" className="mb-4">
          <Select value={accountId} onChange={(e) => setAccountId(e.target.value ? Number(e.target.value) : "")}>
            <option value="">Choose account…</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.institution ? `${a.institution} · ` : ""}
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <div
          onDragOver={(e) => (e.preventDefault(), setDrag(true))}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const f = e.dataTransfer.files[0];
            if (f) upload(f);
          }}
          onClick={() => input.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === "Enter" && input.current?.click()}
          className={cx(
            "grid cursor-pointer place-items-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-colors",
            drag ? "border-accent bg-accent/10" : "border-border-strong hover:border-accent/60 hover:bg-surface-2",

          )}
        >
          <div>
            <FileUp className={cx("mx-auto mb-3 size-8", busy ? "animate-pulse text-accent-fg" : "text-subtle")} />
            <div className="text-sm font-medium">{busy ? "Reading statement…" : "Drag & drop, or click to choose"}</div>
            <div className="mt-1 text-xs text-subtle">UOB card / account PDF · CSV (any bank) · other PDFs {meta?.ai.enabled ? "via local AI" : "need Ollama"} · max 15 MB</div>
          </div>
          <input ref={input} type="file" accept=".csv,.txt,.pdf" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        </div>
        {result && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-pos/30 bg-pos/10 px-4 py-3 text-sm animate-fade-up">
            <CircleCheck className="size-4 text-pos-fg" />
            <span>
              <b>{result.file}</b>: {result.staged} staged for review, {result.duplicates} duplicates skipped{result.skipped ? `, ${result.skipped} unreadable rows` : ""}.
            </span>
            {result.staged > 0 && (
              <Button size="sm" variant="success" className="ml-auto" onClick={() => setParams({})}>
                Review now
              </Button>
            )}
          </div>
        )}
      </Card>
      <Card className="p-5 text-sm">
        <h3 className="mb-3 font-semibold">How it works</h3>
        <ol className="space-y-3 text-muted">
          <li className="flex gap-3">
            <Step n={1} />
            <span>
              UOB credit-card and account statements are read exactly, and their totals are checked against the PDF. You review what gets added, corrected or deleted; one click undoes it. Other PDFs are read by your local model, CSV columns are
              detected automatically — nothing leaves your server.
            </span>
          </li>
          <li className="flex gap-3">
            <Step n={2} />
            <span>Rows already in your ledger (same amount, same or nearby day) are matched, not duplicated. Card payments and transfers pair with the other account's row.</span>
          </li>
          <li className="flex gap-3">
            <Step n={3} />
            <span>New rows get a category guessed from your past choices. After applying, the account balance should match the statement's.</span>
          </li>
        </ol>
      </Card>
    </div>
  );
}
const Step = ({ n }: { n: number }) => <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent/15 text-xs font-semibold text-accent-fg">{n}</span>;

// ── Rules & sources ───────────────────────────────────────────────────────
function RulesPanel() {
  const rules = useRules();
  const meta = useMeta().data;
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const check = useAction(() => post<{ lastError: string | null; lastFetched: number }>("/automations/imap/check"), {
    success: (r) => (r.lastError ? undefined : `Checked mailbox · ${r.lastFetched} new message(s)`),
  });
  const toggle = useAction((r: Rule) => patch(`/rules/${r.id}`, { enabled: !r.enabled }));

  return (
    <div className="space-y-4 md:space-y-5">
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-start gap-3">
            <span className="grid size-9 place-items-center rounded-xl bg-accent/15 text-accent-fg">
              <Mail className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold">Mailbox poller (IMAP)</h3>
                {meta?.imap.configured ? (
                  meta.imap.lastError ? (
                    <Badge tone="neg">Error</Badge>
                  ) : (
                    <Badge tone="pos">Connected</Badge>
                  )
                ) : (
                  <Badge>Not configured</Badge>
                )}
              </div>
              <p className="mt-1 text-xs text-muted">
                {meta?.imap.configured ? (
                  <>
                    Last checked {relTime(meta.imap.lastCheck)} · {meta.imap.lastFetched} new last run
                  </>
                ) : (
                  <>
                    Set <code className="rounded bg-surface-3 px-1">IMAP_HOST</code>, <code className="rounded bg-surface-3 px-1">IMAP_USER</code>, <code className="rounded bg-surface-3 px-1">IMAP_PASSWORD</code> in <code>.env</code>. Only messages from rule senders are read; nothing is modified.
                  </>
                )}
              </p>
              {meta?.imap.lastError && <p className="mt-2 rounded-lg bg-neg/10 px-2 py-1.5 text-xs text-neg-fg">{meta.imap.lastError}</p>}
            </div>
            {meta?.imap.configured && (
              <Button size="sm" onClick={() => check.mutate(undefined)} loading={check.isPending}>
                <RefreshCw className="size-3.5" /> Check now
              </Button>
            )}
          </div>
        </Card>
        <Card className="p-5">
          <div className="flex items-start gap-3">
            <span className="grid size-9 place-items-center rounded-xl bg-accent/15 text-accent-fg">
              <Webhook className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold">Push webhook</h3>
                {meta?.ingestWebhook ? <Badge tone="pos">Enabled</Badge> : <Badge>Disabled</Badge>}
              </div>
              <p className="mt-1 text-xs text-muted">For n8n, Gmail Apps Script or mail filters. Set <code className="rounded bg-surface-3 px-1">INGEST_TOKEN</code>, then:</p>
              <pre className="mt-2 overflow-x-auto rounded-lg bg-surface-2 p-2 font-mono text-[11px] text-muted">{`POST /api/ingest/email
Authorization: Bearer $INGEST_TOKEN
{"from":"…","subject":"…","text":"…"}`}</pre>
            </div>
          </div>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader
          title="Parsing rules"
          subtitle="Fast regex first → local LLM fallback for odd formats → generic heuristic"
          action={
            <Button size="sm" variant="primary" onClick={() => setEditing("new")}>
              <Plus className="size-3.5" /> New rule
            </Button>
          }
        />
        {rules.isLoading ? (
          <Skeleton className="m-4 h-32" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-y border-border text-left text-[11px] tracking-wide text-subtle uppercase">
                  <th className="px-4 py-2 font-medium">Rule</th>
                  <th className="px-3 py-2 font-medium">Sender</th>
                  <th className="px-3 py-2 font-medium">Account</th>
                  <th className="px-3 py-2 text-right font-medium">Matches</th>
                  <th className="px-3 py-2 font-medium">Enabled</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {rules.data?.map((r) => (
                  <tr key={r.id} className="border-b border-border/60 last:border-0">
                    <td className="px-4 py-2.5">
                      <div className="font-medium">{r.name}</div>
                      <div className="text-xs text-subtle">
                        {r.direction === "debit" ? "Money out" : "Money in"}
                        {r.last_hit_at ? ` · last match ${relTime(r.last_hit_at.replace(" ", "T") + "Z")}` : " · never matched"}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-muted">{r.sender || "any"}</td>
                    <td className="px-3 py-2.5 text-xs">{r.account_name ?? <span className="text-warn-fg">Auto (by currency)</span>}</td>
                    <td className="num px-3 py-2.5 text-right">{r.hits}</td>
                    <td className="px-3 py-2.5">
                      <button type="button"
                        role="switch"
                        aria-checked={!!r.enabled}
                        onClick={() => toggle.mutate(r)}
                        className={cx("relative h-5 w-9 rounded-full transition-colors", r.enabled ? "bg-pos" : "bg-surface-3")}
                        aria-label={`Toggle ${r.name}`}
                      >
                        <span className={cx("absolute top-0.5 size-4 rounded-full bg-white shadow transition-all", r.enabled ? "left-[18px]" : "left-0.5")} />
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
                        <Pencil className="size-3.5" /> Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <RuleTester />

      <Modal open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={editing === "new" ? "New parsing rule" : "Edit rule"} wide>
        {editing && <RuleForm rule={editing === "new" ? undefined : editing} onDone={() => setEditing(null)} />}
      </Modal>
    </div>
  );
}

function ResultView({ r, matched }: { r: ParseResult; matched?: string[] }) {
  if (!r.ok) return <div className="rounded-xl bg-neg/10 px-3 py-2 text-sm text-neg-fg">{r.error ?? "No match"}</div>;
  const c = confidenceInfo(r.confidence);
  return (
    <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
      {[
        ["Amount", <Money key="a" cents={r.amount} currency={r.currency ?? undefined} tone="auto" />],
        ["Merchant", r.merchant || <span className="text-warn-fg">missing</span>],
        ["Date", r.date ?? <span className="text-warn-fg">missing</span>],
        [
          "Parser",
          <span key="p" className="flex items-center gap-1">
            {r.parser} <Badge tone={c.tone}>{Math.round(r.confidence * 100)}%</Badge>
          </span>,
        ],
      ].map(([k, v]) => (
        <div key={String(k)} className="rounded-xl border border-border bg-surface-2 px-3 py-2">
          <div className="text-[11px] text-subtle">{k}</div>
          <div className="mt-0.5 truncate font-medium">{v}</div>
        </div>
      ))}
      {matched && <div className="col-span-full text-xs text-subtle">Rules matching this sender: {matched.length ? matched.join(", ") : "none"}</div>}
    </div>
  );
}

function RuleTester() {
  const [from, setFrom] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [res, setRes] = useState<{ result: ParseResult; matchedRules: string[] } | null>(null);
  const test = useAction(() => post<{ result: ParseResult; matchedRules: string[] }>("/rules/test", { from, subject, text }));
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center gap-2">
        <FlaskConical className="size-4 text-accent-fg" />
        <h3 className="font-semibold">Test with a real email</h3>
        <span className="text-xs text-subtle">Dry-run — nothing is saved</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From">
          <Input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="ibanking.alert@dbs.com" />
        </Field>
        <Field label="Subject">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Card Transaction Alert" />
        </Field>
      </div>
      <Field label="Email body" className="mt-3">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} placeholder="Paste the alert text here…" className="w-full rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs focus:border-accent focus:outline-none" />
      </Field>
      <div className="mt-3 flex items-center gap-3">
        <Button variant="primary" disabled={!text} loading={test.isPending} onClick={async () => setRes(await test.mutateAsync(undefined))}>
          Run parser
        </Button>
      </div>
      {res && (
        <div className="mt-4 animate-fade-up">
          <ResultView r={res.result} matched={res.matchedRules} />
        </div>
      )}
    </Card>
  );
}

function RuleForm({ rule, onDone }: { rule?: Rule; onDone: () => void }) {
  const accounts = useAccounts().data ?? [];
  const [name, setName] = useState(rule?.name ?? "");
  const [sender, setSender] = useState(rule?.sender ?? "");
  const [subject, setSubject] = useState(rule?.subject ?? "");
  const [pattern, setPattern] = useState(rule?.pattern ?? String.raw`Amount:\s*(?<currency>[A-Z]{3})\s?(?<amount>[\d,]+\.\d{2}).*?To:\s*(?<merchant>[^\n]+)`);
  const [direction, setDirection] = useState<"debit" | "credit">(rule?.direction ?? "debit");
  const [accountId, setAccountId] = useState<number | null>(rule?.account_id ?? null);
  const [sample, setSample] = useState("");
  const [preview, setPreview] = useState<ParseResult | null>(null);
  const save = useAction(() => (rule ? patch(`/rules/${rule.id}`, { name, sender, subject, pattern, direction, accountId }) : post("/rules", { name, sender, subject, pattern, direction, accountId })), { success: "Rule saved" });
  const remove = useAction(() => del(`/rules/${rule!.id}`), { success: "Rule deleted" });

  useEffect(() => {
    if (!sample) return setPreview(null);
    const t = setTimeout(() => {
      post<{ result: ParseResult }>("/rules/test", { text: sample, pattern })
        .then((r) => setPreview(r.result))
        .catch((e) => setPreview({ ok: false, error: (e as Error).message } as ParseResult));
    }, 300);
    return () => clearTimeout(t);
  }, [sample, pattern]);

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync(undefined);
        onDone();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} required placeholder="DBS card alert" />
        </Field>
        <Field label="Sender contains">
          <Input value={sender} onChange={(e) => setSender(e.target.value)} placeholder="alerts@bank.com" />
        </Field>
        <Field label="Subject contains (optional)">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
      </div>
      <Field label="Pattern (regular expression)" hint={<>Named groups: <code>(?&lt;amount&gt;…)</code> required; <code>merchant</code>, <code>date</code>, <code>currency</code> optional. Case-insensitive, <code>.</code> matches newlines.</>}>
        <textarea value={pattern} onChange={(e) => setPattern(e.target.value)} rows={3} className="w-full rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs focus:border-accent focus:outline-none" spellCheck={false} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Direction">
          <Select value={direction} onChange={(e) => setDirection(e.target.value as "debit" | "credit")}>
            <option value="debit">Money out (purchase / debit)</option>
            <option value="credit">Money in (refund / credit)</option>
          </Select>
        </Field>
        <Field label="Book into account">
          <Select value={accountId ?? ""} onChange={(e) => setAccountId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Auto (first account in that currency)</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Live preview — paste a sample email">
        <textarea value={sample} onChange={(e) => setSample(e.target.value)} rows={4} className="w-full rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs focus:border-accent focus:outline-none" placeholder="Paste a real alert to see what this rule extracts…" />
      </Field>
      {preview && <ResultView r={preview} />}
      <div className="flex items-center gap-2 border-t border-border pt-4">
        {rule && (
          <Button
            type="button"
            variant="danger"
            onClick={async () => {
              if (!confirm(`Delete rule “${rule.name}”?`)) return;
              await remove.mutateAsync(undefined);
              onDone();
            }}
          >
            <Trash2 className="size-4" /> Delete
          </Button>
        )}
        <span className="ml-auto" />
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!name || !pattern.includes("(?<amount>")}>
          Save rule
        </Button>
      </div>
    </form>
  );
}
