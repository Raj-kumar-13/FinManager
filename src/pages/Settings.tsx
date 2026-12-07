import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bot, Database, PiggyBank, Download, KeyRound, LogOut, Monitor, Moon, Palette, Plus, Sun, Tags, Trash2, Zap } from "lucide-react";
import { api, del, patch, post, type Category, type OllamaStatus } from "@/lib/api";
import { useAction, useCategories, useSettings } from "@/lib/queries";
import { useUI } from "@/lib/store";
import { Badge, Button, Card, Field, Input, Modal, Segmented, Select, Skeleton, cx } from "@/components/ui";
import { CATEGORY_ICONS, CategoryIcon } from "@/components/icons";
import { signOut } from "@/components/AppShell";
import { CpfSettings } from "@/components/CpfSettings";

export default function SettingsPage() {
  const s = useSettings().data;
  return (
    <div className="mx-auto max-w-4xl space-y-4 md:space-y-5">
      <Appearance />
      <Categories />
      <Section icon={<PiggyBank className="size-4" />} title="CPF contributions" subtitle="Credited automatically from your salary">
        <CpfSettings />
      </Section>
      <Section icon={<Zap className="size-4" />} title="Automation" subtitle="How parsed transactions flow into your ledger">
        {!s ? <Skeleton className="h-16" /> : <AutoApprove autoApprove={s.autoApprove} threshold={s.autoApproveThreshold} />}
      </Section>
      <Section icon={<Bot className="size-4" />} title="Local AI (Ollama)" subtitle="Powers the analyst drawer, odd-format email parsing and PDF statements">
        {!s ? (
          <Skeleton className="h-12" />
        ) : (
          <OllamaPanel initial={s.ollama} />
        )}
      </Section>
      <DataSection empty={s?.empty} dataDir={s?.dataDir} />
      <Security />
    </div>
  );
}

function Section({ icon, title, subtitle, children, action }: { icon: React.ReactNode; title: string; subtitle?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Card className="p-5">
      <div className="mb-4 flex items-start gap-3">
        <span className="grid size-8 place-items-center rounded-lg bg-surface-3 text-muted">{icon}</span>
        <div className="flex-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          {subtitle && <p className="text-xs text-muted">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

function Appearance() {
  const { theme, setTheme, privacy, togglePrivacy } = useUI();
  return (
    <Section icon={<Palette className="size-4" />} title="Appearance & privacy">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-sm">Theme</div>
          <div className="text-xs text-subtle">Dark is tuned for OLED phones</div>
        </div>
        <Segmented
          value={theme}
          onChange={setTheme}
          options={[
            { value: "dark", label: <span className="flex items-center gap-1.5"><Moon className="size-3.5" />Dark</span> },
            { value: "light", label: <span className="flex items-center gap-1.5"><Sun className="size-3.5" />Light</span> },
            { value: "system", label: <span className="flex items-center gap-1.5"><Monitor className="size-3.5" />System</span> },
          ]}
        />
      </div>
      <div className="mt-4 flex items-center justify-between gap-4 border-t border-border pt-4">
        <div>
          <div className="text-sm">Privacy mode</div>
          <div className="text-xs text-subtle">Blurs every amount until you hover. Remembered on this device. Shortcut: H</div>
        </div>
        <button type="button" role="switch" aria-checked={privacy} onClick={togglePrivacy} className={cx("relative h-6 w-11 rounded-full transition-colors", privacy ? "bg-accent" : "bg-surface-3")} aria-label="Privacy mode">
          <span className={cx("absolute top-0.5 size-5 rounded-full bg-white shadow transition-all", privacy ? "left-[22px]" : "left-0.5")} />
        </button>
      </div>
    </Section>
  );
}

function OllamaPanel({ initial }: { initial: OllamaStatus }) {
  const [st, setSt] = useState(initial);
  useEffect(() => setSt(initial), [initial]); // follow /settings refetches
  const [testing, setTesting] = useState(false);
  const test = async () => {
    setTesting(true);
    try {
      setSt(await api<OllamaStatus>("/ai/status"));
    } finally {
      setTesting(false);
    }
  };
  const ok = st.reachable && st.modelFound;
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        {!st.configured ? <Badge>Not configured</Badge> : ok ? <Badge tone="pos">Connected</Badge> : st.reachable ? <Badge tone="warn">Model missing</Badge> : <Badge tone="neg">Unreachable</Badge>}
        <span className="text-muted">
          Model <code className="rounded bg-surface-3 px-1">{st.model}</code>
          {st.url && (
            <>
              {" "}
              at <code className="rounded bg-surface-3 px-1">{st.url}</code>
            </>
          )}
        </span>
        {st.configured && (
          <Button size="sm" onClick={test} loading={testing} className="ml-auto">
            Test connection
          </Button>
        )}
      </div>
      {st.error && <p className="rounded-lg bg-neg/10 px-3 py-2 text-xs text-neg-fg">{st.error}</p>}
      {st.reachable && st.models.length > 0 && <p className="text-xs text-subtle">Models on this server: {st.models.join(", ")}</p>}
      {!st.configured && (
        <p className="text-xs text-subtle">
          Set <code>OLLAMA_URL</code> and <code>OLLAMA_MODEL</code> in <code>.env</code>, then <code>docker compose up -d</code>. See the README for running alongside an existing Ollama container.
        </p>
      )}
    </div>
  );
}

function Categories() {
  const cats = useCategories().data;
  const [editing, setEditing] = useState<{ c?: Category; parentId?: number } | null>(null);
  // Top-level categories by group, each followed by its subcategories.
  const groups = new Map<string, Category[]>();
  for (const c of cats ?? []) {
    if (c.parent_id) continue;
    const g = c.kind === "income" ? "Income" : c.group_name;
    groups.set(g, [...(groups.get(g) ?? []), c]);
  }
  const subsOf = (id: number) => (cats ?? []).filter((x) => x.parent_id === id);
  return (
    <Section
      icon={<Tags className="size-4" />}
      title="Categories"
      subtitle="Used to group spending in the Cash flow breakdowns. Add subcategories to split one up (Travel → Flights, Hotels, Transport)."
      action={
        <Button size="sm" variant="primary" onClick={() => setEditing({})}>
          <Plus className="size-3.5" /> Add
        </Button>
      }
    >
      {!cats ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {[...groups.entries()].map(([g, list]) => (
            <div key={g}>
              <div className="mb-1 text-[11px] font-medium tracking-wide text-subtle uppercase">{g}</div>
              <ul className="space-y-0.5">
                {list.map((c) => {
                  const subs = subsOf(c.id);
                  return (
                    <li key={c.id}>
                      <div className="group flex items-center rounded-lg hover:bg-surface-2">
                        <button type="button" onClick={() => setEditing({ c })} className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left text-sm">
                          <CategoryIcon icon={c.icon} className="size-7" />
                          <span className="flex-1 truncate">{c.name}</span>
                          {c.investing ? <Badge tone="accent">Investing</Badge> : null}
                          {c.uses ? <span className="num text-xs text-subtle">{c.uses}</span> : null}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditing({ parentId: c.id })}
                          className="mr-1 inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] text-subtle hover:bg-surface-3 hover:text-fg sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
                          aria-label={`Add a subcategory to ${c.name}`}
                        >
                          <Plus className="size-3" /> Sub
                        </button>
                      </div>
                      {subs.length > 0 && (
                        <ul className="mb-1 ml-[1.35rem] border-l border-border pl-3">
                          {subs.map((s) => (
                            <li key={s.id}>
                              <button type="button" onClick={() => setEditing({ c: s })} className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[13px] text-muted hover:bg-surface-2 hover:text-fg">
                                <span className="flex-1 truncate">{s.name}</span>
                                {s.uses ? <span className="num text-xs text-subtle">{s.uses}</span> : null}
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
      <Modal
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.c ? (editing.c.parent_id ? "Edit subcategory" : "Edit category") : editing?.parentId ? "New subcategory" : "New category"}
      >
        {editing && (
          <CategoryForm
            c={editing.c}
            parentId={editing.c ? editing.c.parent_id : (editing.parentId ?? null)}
            all={cats ?? []}
            groups={[...new Set((cats ?? []).map((c) => c.group_name))]}
            onDone={() => setEditing(null)}
          />
        )}
      </Modal>
    </Section>
  );
}

function CategoryForm({ c, parentId: initialParent, all, groups, onDone }: { c?: Category; parentId: number | null; all: Category[]; groups: string[]; onDone: () => void }) {
  const [name, setName] = useState(c?.name ?? "");
  const [group, setGroup] = useState(c?.group_name ?? groups[1] ?? "Other");
  const initialKind = c?.kind ?? all.find((x) => x.id === initialParent)?.kind ?? "expense";
  const [kind, setKind] = useState<"expense" | "income">(initialKind);
  const [icon, setIcon] = useState(c?.icon ?? all.find((x) => x.id === initialParent)?.icon ?? "circle");
  const [parentId, setParentId] = useState<number | null>(initialParent);
  const [investing, setInvesting] = useState(!!c?.investing);
  const hasSubs = !!c && all.some((x) => x.parent_id === c.id);
  // Possible parents: top-level categories of the same kind (never itself).
  const parents = all.filter((x) => !x.parent_id && x.kind === kind && x.id !== c?.id);
  const isSub = parentId != null;
  const save = useAction(() => {
    const body = { name, group: kind === "income" ? "Income" : group, kind, icon, parentId, ...(kind === "expense" && !isSub ? { investing } : {}) };
    return c ? patch(`/categories/${c.id}`, body) : post("/categories", body);
  }, { success: "Category saved" });
  const remove = useAction(() => del(`/categories/${c!.id}`), { success: hasSubs ? "Category and its subcategories archived — past transactions keep them" : "Category archived — past transactions keep it" });
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await save.mutateAsync(undefined);
        onDone();
      }}
    >
      {!isSub && (
        <Segmented
          value={kind}
          onChange={(k) => {
            setKind(k);
            setParentId(null);
          }}
          options={[
            { value: "expense", label: "Expense" },
            { value: "income", label: "Income" },
          ]}
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </Field>
        <Field label="Subcategory of" hint={hasSubs ? "Has its own subcategories, so it stays top-level" : undefined}>
          <Select value={parentId ?? ""} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)} disabled={hasSubs}>
            <option value="">— None (top level) —</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        {kind === "expense" && !isSub && (
          <Field label="Group">
            <Input value={group} onChange={(e) => setGroup(e.target.value)} list="groups" />
            <datalist id="groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
        )}
      </div>
      {kind === "expense" && !isSub && (
        <label className="flex items-start gap-2.5 rounded-xl border border-border bg-surface-2/50 p-3 text-sm">
          <input type="checkbox" checked={investing} onChange={(e) => setInvesting(e.target.checked)} className="mt-0.5 size-4 accent-[var(--color-accent)]" />
          <span>
            <span className="font-medium">This is investing, not spending</span>
            <span className="block text-xs text-subtle">
              For things like "Stocks" logged as expenses in Money Manager. They're left out of spending and counted as <em>invested</em> on the Command Center.
            </span>
          </span>
        </label>
      )}
      <Field label="Icon">
        <div className="flex flex-wrap gap-1.5">
          {Object.keys(CATEGORY_ICONS).map((k) => (
            <button type="button" key={k} onClick={() => setIcon(k)} className={cx("rounded-lg ring-offset-2 ring-offset-surface", icon === k && "ring-2 ring-accent")} aria-label={k}>
              <CategoryIcon icon={k} />
            </button>
          ))}
        </div>
      </Field>
      <div className="flex gap-2 border-t border-border pt-4">
        {c && (
          <Button type="button" variant="danger" onClick={async () => (await remove.mutateAsync(undefined), onDone())}>
            <Trash2 className="size-4" /> Archive
          </Button>
        )}
        <Button type="submit" variant="primary" className="ml-auto" loading={save.isPending} disabled={!name}>
          Save
        </Button>
      </div>
    </form>
  );
}

function AutoApprove({ autoApprove, threshold }: { autoApprove: boolean; threshold: number }) {
  const save = useAction((b: Record<string, unknown>) => patch("/settings", b), { success: "Saved" });
  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div>Auto-approve confident matches</div>
          <div className="text-xs text-subtle">Skips the review queue when a rule extracts everything, the category is known and it isn't a possible duplicate.</div>
        </div>
        <button type="button" role="switch" aria-checked={autoApprove} onClick={() => save.mutate({ autoApprove: !autoApprove })} className={cx("relative h-6 w-11 shrink-0 rounded-full transition-colors", autoApprove ? "bg-pos" : "bg-surface-3")} aria-label="Auto-approve">
          <span className={cx("absolute top-0.5 size-5 rounded-full bg-white shadow transition-all", autoApprove ? "left-[22px]" : "left-0.5")} />
        </button>
      </div>
      {autoApprove && (
        <Field label="Minimum confidence">
          <Select value={threshold} onChange={(e) => save.mutate({ autoApproveThreshold: Number(e.target.value) })} className="w-48">
            {[0.9, 0.95, 0.98].map((t) => (
              <option key={t} value={t}>
                {Math.round(t * 100)}%{t === 0.95 ? " (recommended)" : ""}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </div>
  );
}

function DataSection({ empty, dataDir }: { empty?: boolean; dataDir?: string }) {
  const qc = useQueryClient();
  const [resetOpen, setResetOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const demo = useAction(() => post("/setup/demo"), { success: "Demo data loaded" });
  const reset = async () => {
    try {
      await post("/reset", { confirm: confirmText });
      qc.invalidateQueries();
      setResetOpen(false);
      toast.success("All data erased. A backup was saved first.");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Section icon={<Database className="size-4" />} title="Data & backups" subtitle={dataDir ? `SQLite database in ${dataDir}` : undefined}>
      <div className="flex flex-wrap gap-2">
        <a href="/api/backup">
          <Button>
            <Download className="size-4" /> Download full backup (.db)
          </Button>
        </a>
        <a href="/api/export/transactions.csv">
          <Button>
            <Download className="size-4" /> Export transactions (CSV)
          </Button>
        </a>
        {empty && (
          <Button onClick={() => demo.mutate(undefined)} loading={demo.isPending}>
            Load demo data
          </Button>
        )}
        <Button variant="danger" className="sm:ml-auto" onClick={() => setResetOpen(true)}>
          <Trash2 className="size-4" /> Erase all data
        </Button>
      </div>
      <Modal open={resetOpen} onOpenChange={setResetOpen} title="Erase all financial data?" description="Accounts, transactions, holdings, rules and history are removed. Your password stays. A backup file is written to the data folder first.">
        <Field label='Type "ERASE" to confirm'>
          <Input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoFocus />
        </Field>
        <Button variant="danger" className="mt-4 w-full" disabled={confirmText !== "ERASE"} onClick={reset}>
          Erase everything
        </Button>
      </Modal>
    </Section>
  );
}

function Security() {
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useAction(() => post("/auth/password", { current, next }), { success: "Password changed — other devices were signed out" });
  return (
    <Section icon={<KeyRound className="size-4" />} title="Security">
      <form
        className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
        onSubmit={async (e) => {
          e.preventDefault();
          await change.mutateAsync(undefined);
          setCurrent("");
          setNext("");
        }}
      >
        <Field label="Current password">
          <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password (10+ chars)">
          <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Button type="submit" disabled={!current || next.length < 10} loading={change.isPending}>
          Change
        </Button>
      </form>
      <div className="mt-4 flex justify-end border-t border-border pt-4">
        <Button variant="ghost" onClick={() => signOut(qc)}>
          <LogOut className="size-4" /> Sign out of this device
        </Button>
      </div>
    </Section>
  );
}
