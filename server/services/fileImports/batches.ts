import { db } from "../../db.js";
import { HttpError } from "../inbox.js";
import { scheduleRebuild } from "../history.js";
import { takeSnapshot } from "../snapshots.js";
import type { Relinked } from "./common.js";

const TX_COLUMNS = ["id", "date", "account_id", "amount", "category_id", "merchant", "note", "kind", "source", "transfer_id", "created_at", "import_batch", "external_id"];

/** Puts back a transaction a statement import deleted — same id when it's still free, and only references that still exist. */
function restoreRow(row: Record<string, unknown>) {
  if (!db.prepare("SELECT 1 FROM accounts WHERE id = ?").get(row.account_id)) return;
  const r = { ...row };
  if (r.category_id != null && !db.prepare("SELECT 1 FROM categories WHERE id = ?").get(r.category_id)) r.category_id = null;
  if (r.import_batch != null && !db.prepare("SELECT 1 FROM import_batches WHERE id = ?").get(r.import_batch)) r.import_batch = null;
  if (db.prepare("SELECT 1 FROM transactions WHERE id = ?").get(r.id)) delete r.id;
  const cols = TX_COLUMNS.filter((c) => c in r);
  db.prepare(`INSERT INTO transactions(${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => r[c] as string | number | null));
}

export function listBatches() {
  const rows = db
    .prepare(
      `SELECT b.id, b.kind, b.filename, b.summary, b.created_at,
         (SELECT COUNT(*) FROM transactions t WHERE t.import_batch = b.id) tx,
         (SELECT COUNT(*) FROM trades r WHERE r.import_batch = b.id) trades
       FROM import_batches b ORDER BY b.created_at DESC, b.rowid DESC LIMIT 50`,
    )
    .all() as { id: string; kind: string; filename: string; summary: string; created_at: string; tx: number; trades: number }[];
  return rows.map((r) => {
    let summary: Record<string, unknown> = {};
    try {
      summary = JSON.parse(r.summary);
    } catch {
      /* ignore */
    }
    for (const k of ["feeUpdates", "skipsAdded", "skipsRestored", "fixes", "relinked", "deleted", "openingBefore"]) delete summary[k];
    return { id: r.id, kind: r.kind, filename: r.filename, createdAt: r.created_at, transactions: r.tx, trades: r.trades, summary };
  });
}

/** Removes everything a batch inserted, restores trade fees it filled in, and drops accounts/categories it created if now unused. */
export function undoBatch(id: string) {
  const b = db.prepare("SELECT summary FROM import_batches WHERE id = ?").get(id) as { summary: string } | undefined;
  if (!b) throw new HttpError(404, "Import not found");
  let s: {
    feeUpdates?: { id: number; prevFees: number }[];
    createdAccounts?: number[];
    createdCategories?: number[];
    skipsAdded?: string[];
    skipsRestored?: string[];
    /** Statement reconciles: rows it corrected, rows it made a transfer leg, rows it deleted — as they were before. */
    fixes?: { id: number; date: string; amount: number; external_id: string | null }[];
    relinked?: Relinked[];
    deleted?: Record<string, unknown>[];
    openingBefore?: { accountId: number; value: number } | null;
    from?: string | null;
  } = {};
  try {
    s = JSON.parse(b.summary);
  } catch {
    /* ignore */
  }
  const earliest = (
    db
      .prepare("SELECT MIN(d) d FROM (SELECT MIN(date) d FROM transactions WHERE import_batch = ? UNION ALL SELECT MIN(date) FROM trades WHERE import_batch = ?)")
      .get(id, id) as { d: string | null }
  ).d;
  const removed = db.transaction(() => {
    // Existing rows the import paired with its own rows go back to how they were (and are kept).
    const kept = new Set<number>();
    for (const r of s.relinked ?? []) {
      db.prepare("UPDATE transactions SET kind = ?, category_id = ?, transfer_id = ? WHERE id = ?").run(r.kind, r.category_id, r.transfer_id, r.id);
      kept.add(r.id);
    }
    // Imported rows later turned into transfers have a partner leg outside the batch — remove it too.
    const partners = db
      .prepare("SELECT id FROM transactions WHERE import_batch IS NOT ? AND transfer_id IN (SELECT transfer_id FROM transactions WHERE import_batch = ? AND transfer_id IS NOT NULL)")
      .all(id, id) as { id: number }[];
    for (const p of partners) if (!kept.has(p.id)) db.prepare("DELETE FROM transactions WHERE id = ?").run(p.id);
    const tx = db.prepare("DELETE FROM transactions WHERE import_batch = ?").run(id).changes;
    const tr = db.prepare("DELETE FROM trades WHERE import_batch = ?").run(id).changes;
    for (const f of s.feeUpdates ?? []) db.prepare("UPDATE trades SET fees = ?, external_id = NULL WHERE id = ?").run(f.prevFees, f.id);
    for (const f of [...(s.fixes ?? [])].reverse()) db.prepare("UPDATE transactions SET date = ?, amount = ?, external_id = ? WHERE id = ?").run(f.date, f.amount, f.external_id, f.id);
    for (const row of s.deleted ?? []) restoreRow(row);
    if (s.openingBefore) db.prepare("UPDATE accounts SET opening_balance = ? WHERE id = ?").run(s.openingBefore.value, s.openingBefore.accountId);
    for (const a of s.createdAccounts ?? []) {
      const used = db.prepare("SELECT (SELECT COUNT(*) FROM transactions WHERE account_id = ?) + (SELECT COUNT(*) FROM trades WHERE account_id = ?) n").get(a, a) as { n: number };
      if (!used.n) db.prepare("DELETE FROM accounts WHERE id = ?").run(a);
    }
    // Newest first, so subcategories go before the parents they were created under.
    for (const c of [...(s.createdCategories ?? [])].reverse()) {
      const used = db.prepare("SELECT (SELECT COUNT(*) FROM transactions WHERE category_id = ?) + (SELECT COUNT(*) FROM categories WHERE parent_id = ?) n").get(c, c) as { n: number };
      if (!used.n) db.prepare("DELETE FROM categories WHERE id = ?").run(c);
    }
    // Rows removed during review are remembered per import; undo forgets those choices (and re-remembers restored ones).
    const kind = (db.prepare("SELECT kind FROM import_batches WHERE id = ?").get(id) as { kind: string }).kind.replace(/:.*$/, "");
    for (const x of s.skipsAdded ?? []) db.prepare("DELETE FROM import_skips WHERE external_id = ?").run(x);
    for (const x of s.skipsRestored ?? []) db.prepare("INSERT OR IGNORE INTO import_skips(external_id, kind) VALUES (?, ?)").run(x, kind);
    db.prepare("DELETE FROM import_batches WHERE id = ?").run(id);
    return { transactions: tx, trades: tr, feesRestored: s.feeUpdates?.length ?? 0 };
  })();
  const from = [earliest, s.from, ...(s.fixes ?? []).map((f) => f.date)].filter((d): d is string => !!d).sort()[0];
  if (from) scheduleRebuild(from);
  try {
    takeSnapshot();
  } catch {
    /* best-effort */
  }
  return removed;
}
