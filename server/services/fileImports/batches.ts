import { db } from "../../db.js";
import { HttpError } from "../inbox.js";
import { scheduleRebuild } from "../history.js";
import { takeSnapshot } from "../snapshots.js";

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
    delete summary.feeUpdates;
    delete summary.skipsAdded;
    delete summary.skipsRestored;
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
    const tx = db.prepare("DELETE FROM transactions WHERE import_batch = ?").run(id).changes;
    const tr = db.prepare("DELETE FROM trades WHERE import_batch = ?").run(id).changes;
    for (const f of s.feeUpdates ?? []) db.prepare("UPDATE trades SET fees = ?, external_id = NULL WHERE id = ?").run(f.prevFees, f.id);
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
    const kind = (db.prepare("SELECT kind FROM import_batches WHERE id = ?").get(id) as { kind: string }).kind.startsWith("broker") ? "broker" : "moneymanager";
    for (const x of s.skipsAdded ?? []) db.prepare("DELETE FROM import_skips WHERE external_id = ?").run(x);
    for (const x of s.skipsRestored ?? []) db.prepare("INSERT OR IGNORE INTO import_skips(external_id, kind) VALUES (?, ?)").run(x, kind);
    db.prepare("DELETE FROM import_batches WHERE id = ?").run(id);
    return { transactions: tx, trades: tr, feesRestored: s.feeUpdates?.length ?? 0 };
  })();
  if (earliest) scheduleRebuild(earliest);
  try {
    takeSnapshot();
  } catch {
    /* best-effort */
  }
  return removed;
}
