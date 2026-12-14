import crypto from "node:crypto";
import { db } from "../../db.js";
import { HttpError } from "../inbox.js";
import { fxRates, guessCategory, learnMerchant, normalizeMerchant } from "../ledger.js";
import { scheduleRebuild } from "../history.js";
import { takeSnapshot } from "../snapshots.js";
import { bestNameMatch, createBatch, edited, finishBatch, isSkipped, joinTransfer, recordSkips, skippedIds, transferCandidates, type Overrides, type Relinked, type TransferCandidate } from "./common.js";
import { looksLikeTransfer, rowMerchant, type Statement, type StatementRow } from "./statements.js";

/**
 * Reconciles a bank / card statement against the ledger of one account:
 *  - "matched": already in FinManager (same amount, same day — or the posting day for cards)
 *  - "fix": in FinManager but with a different date or amount → corrected to the statement's
 *  - "new": missing from FinManager → added (paired with the other leg when it's a transfer between your accounts)
 *  - missing: in FinManager for this period but not on the statement → listed, removed only if you tick them
 * The statement's closing balance is compared with the ledger's balance on the statement date before and after.
 */

interface LedgerTx {
  id: number;
  date: string;
  amount: number;
  merchant: string;
  note: string;
  kind: string;
  transfer_id: string | null;
  external_id: string | null;
}
interface Account {
  id: number;
  name: string;
  institution: string | null;
  type: string;
  currency: string;
  opening_balance: number;
}

export type ReconcileStatus = "new" | "matched" | "fix" | "skipped";

interface PlannedRow extends StatementRow {
  merchant: string;
  status: ReconcileStatus;
  match: LedgerTx | null;
  fix: { date?: string; amount?: number } | null;
  counterpart: TransferCandidate | null;
  transfer: boolean;
  categoryId: number | null;
}

const DAY = 86_400_000;
const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY;
const tokens = (s: string) => new Set(normalizeMerchant(s).split(" ").filter((t) => t.length >= 3));

function similar(r: PlannedRow, t: LedgerTx) {
  const a = tokens(`${r.merchant} ${r.description} ${r.detail.join(" ")}`);
  const b = tokens(`${t.merchant} ${t.note}`);
  for (const x of a) if (b.has(x)) return true;
  const na = normalizeMerchant(r.merchant),
    nb = normalizeMerchant(t.merchant);
  return na.length >= 3 && nb.length >= 3 && (na.includes(nb) || nb.includes(na));
}

/** Days between a ledger row and a statement row; cards count the posting day (and anything between) as the same. */
function distance(r: PlannedRow, t: LedgerTx) {
  if (r.postDate && t.date >= r.date && t.date <= r.postDate) return 0;
  return Math.min(daysApart(t.date, r.date), r.postDate ? daysApart(t.date, r.postDate) : Infinity);
}

export function suggestStatementAccount(stmt: Statement, label: string) {
  const types = stmt.format === "uob-card" ? ["credit_card"] : ["checking", "savings"];
  const accts = (db.prepare("SELECT id, name, institution, type FROM accounts WHERE archived = 0").all() as { id: number; name: string; institution: string | null; type: string }[]).filter((a) =>
    types.includes(a.type),
  );
  const inst = (a: (typeof accts)[number]) => `${a.institution ?? ""} ${a.name}`;
  const fromBank = accts.filter((a) => new RegExp(`\\b${stmt.institution}\\b`, "i").test(inst(a)));
  return (bestNameMatch(label, fromBank) ?? fromBank[0] ?? bestNameMatch(`${stmt.institution} ${label}`, accts, (a) => a.institution ?? "") ?? accts[0])?.id ?? null;
}

function plan(stmt: Statement, sectionKey: string, accountId: number) {
  const section = stmt.sections.find((s) => s.key === sectionKey) ?? stmt.sections[0];
  const account = db.prepare("SELECT id, name, institution, type, currency, opening_balance FROM accounts WHERE id = ?").get(accountId) as Account | undefined;
  if (!account) throw new HttpError(400, "Choose which account this statement belongs to");
  if (account.currency !== section.currency) throw new HttpError(400, `This statement is in ${section.currency} but ${account.name} is a ${account.currency} account`);

  const ids = new Set(section.rows.map((r) => r.id));
  const earliest = section.rows.reduce((m, r) => (r.date < m ? r.date : m), stmt.period.from);
  const ledger = (
    db
      .prepare(
        `SELECT id, date, amount, merchant, note, kind, transfer_id, external_id FROM transactions
         WHERE account_id = ? AND date BETWEEN date(?, '-7 days') AND date(?, '+7 days') ORDER BY date, id`,
      )
      .all(account.id, earliest, stmt.period.to) as LedgerTx[]
  ).filter((t) => !t.external_id?.startsWith("stmt:") || ids.has(t.external_id)); // rows from another statement are spoken for

  const removed = skippedIds();
  const rows: PlannedRow[] = section.rows.map((r) => ({
    ...r,
    merchant: rowMerchant(stmt.format, r),
    status: "new",
    match: null,
    fix: null,
    counterpart: null,
    transfer: false,
    categoryId: null,
  }));

  // Match statement rows to ledger rows, strictest rule first; each ledger row is used once.
  const used = new Set<number>();
  const take = (r: PlannedRow, t: LedgerTx) => {
    used.add(t.id);
    r.match = t;
    const fix: { date?: string; amount?: number } = {};
    if (t.external_id !== r.id) {
      if (t.amount !== r.amount) fix.amount = r.amount;
      if (distance(r, t) > 0) fix.date = r.date;
    }
    r.fix = Object.keys(fix).length ? fix : null;
    r.status = r.fix ? "fix" : "matched";
  };
  for (const r of rows) {
    const t = ledger.find((x) => x.external_id === r.id && !used.has(x.id));
    if (t) take(r, t);
  }
  const passes: ((r: PlannedRow, t: LedgerTx) => number | null)[] = [
    (r, t) => (t.amount === r.amount && distance(r, t) === 0 ? 0 : null),
    (r, t) => (t.amount === r.amount && distance(r, t) <= 3 && (distance(r, t) <= 1 || similar(r, t)) ? distance(r, t) : null),
    (r, t) => (Math.sign(t.amount) === Math.sign(r.amount) && distance(r, t) <= 3 && similar(r, t) ? distance(r, t) + Math.abs(t.amount - r.amount) / Math.max(1, Math.abs(r.amount)) : null),
    (r, t) => (t.amount === r.amount && distance(r, t) <= 7 && similar(r, t) ? distance(r, t) : null),
  ];
  for (const score of passes)
    for (const r of rows) {
      if (r.match) continue;
      let best: LedgerTx | null = null,
        bestScore = Infinity;
      for (const t of ledger) {
        if (used.has(t.id)) continue;
        const s = score(r, t);
        if (s != null && s < bestScore) (best = t), (bestScore = s);
      }
      if (best) take(r, best);
    }

  // What's left on the statement is missing from FinManager.
  const claimed = new Set<number>();
  for (const r of rows) {
    if (r.match) continue;
    if (removed.has(r.id)) r.status = "skipped";
    const xfer = looksLikeTransfer(stmt.format, r);
    r.counterpart = transferCandidates({ notAccount: account.id, currency: account.currency, amount: r.amount, date: r.date }).find((c) => !claimed.has(c.id) && (xfer || c.kind === "transfer")) ?? null;
    if (r.counterpart) claimed.add(r.counterpart.id);
    r.transfer = !!r.counterpart || (xfer && (stmt.format === "uob-card" || /^Bill Payment/i.test(r.description)));
    r.categoryId = r.transfer ? null : guessCategory(r.merchant);
  }

  // In FinManager for this period but not on the statement.
  const recentFrom = new Date(Date.parse(stmt.period.to) - 4 * DAY).toISOString().slice(0, 10);
  const missing = ledger
    .filter((t) => !used.has(t.id) && t.date >= stmt.period.from && t.date <= stmt.period.to)
    .map((t) => ({ ...t, recent: stmt.format === "uob-card" && t.date >= recentFrom }));

  const ledgerBalance = (
    db.prepare("SELECT ? + COALESCE(SUM(amount), 0) b FROM transactions WHERE account_id = ? AND date <= ?").get(account.opening_balance, account.id, stmt.period.to) as { b: number }
  ).b;
  // A fresh account with nothing before this statement: its starting balance can come from the statement's opening one.
  const before = (db.prepare("SELECT COUNT(*) n FROM transactions WHERE account_id = ? AND date < ?").get(account.id, earliest) as { n: number }).n;
  const openingFix = !before && section.opening != null && section.opening !== account.opening_balance ? { from: account.opening_balance, to: section.opening } : null;
  return { section, account, rows, missing, ledgerBalance, openingFix };
}

const within = (date: string, to: string) => date <= to;

export function previewStatement(stmt: Statement, filename: string, opts: { section?: string | null; accountId?: number | null }) {
  const section = stmt.sections.find((s) => s.key === opts.section) ?? stmt.sections[0];
  const accountId = opts.accountId ?? suggestStatementAccount(stmt, section.label);
  const base = {
    recognized: true as const,
    format: stmt.format,
    institution: stmt.institution,
    filename,
    period: stmt.period,
    sections: stmt.sections.map((s) => ({ key: s.key, label: s.label, currency: s.currency, rows: s.rows.length })),
    section: section.key,
    accountId,
    checks: section.checks,
    statementBalance: section.closing,
  };
  if (!accountId) return { ...base, ledgerBalance: null, openingFix: null, rows: [], missing: [] };
  const p = plan(stmt, section.key, accountId);
  const cats = new Map((db.prepare("SELECT id, name FROM categories").all() as { id: number; name: string }[]).map((c) => [c.id, c.name]));
  const to = stmt.period.to;
  return {
    ...base,
    ledgerBalance: p.ledgerBalance,
    /** Set when the account has no history before this statement and its starting balance differs from the statement's opening balance. */
    openingFix: p.openingFix,
    rows: p.rows.map((r) => ({
      id: r.id,
      date: r.date,
      postDate: r.postDate,
      description: r.description, // the bank's own label ("PAYNOW-FAST", "COFFEE HOUSE 1234 SINGAPORE"), for recognising the row

      merchant: r.merchant,
      amount: r.amount,
      status: r.status,
      match: r.match && { id: r.match.id, date: r.match.date, amount: r.match.amount, merchant: r.match.merchant },
      fix: r.fix,
      /** Suggested: a transfer paired with a row on another account, one-sided (accountId null, e.g. a card payment from an untracked bank), or none. */
      transfer: r.counterpart
        ? { accountId: r.counterpart.account_id, accountName: r.counterpart.account_name, merchant: r.counterpart.merchant }
        : r.transfer
          ? { accountId: null, accountName: null, merchant: "" }
          : null,
      categoryId: r.categoryId,
      category: r.categoryId ? (cats.get(r.categoryId) ?? null) : null,
      /** Change to the balance on the statement date if this row is applied (added / corrected). */
      effect:
        r.status === "fix" && r.match
          ? (within(r.fix?.date ?? r.match.date, to) ? (r.fix?.amount ?? r.match.amount) : 0) - (within(r.match.date, to) ? r.match.amount : 0)
          : r.status === "new" || r.status === "skipped"
            ? within(r.date, to)
              ? r.amount
              : 0
            : 0,
    })),
    missing: p.missing.map((t) => ({ id: t.id, date: t.date, amount: t.amount, merchant: t.merchant, note: t.note, kind: t.kind, recent: t.recent, transfer: !!t.transfer_id })),
  };
}

export interface StatementDecisions {
  accountId: number;
  section: string;
  /** New rows to leave out (remembered for re-imports) / previously left-out rows to add after all. */
  skip: string[];
  restore: string[];
  /** Rows marked "fix" to leave as they are in FinManager. */
  keep: string[];
  /** Ledger rows not on the statement to delete. */
  remove: number[];
  /** Take the account's starting balance from the statement (only offered when it has no earlier history). */
  setOpening?: boolean;
  /** Label a new row lands with. */
  merchants: Record<string, string>;
  /** Your choice for a new row: a category (null = uncategorised), or a transfer with another account ("outside" = an account FinManager doesn't track). */
  choices?: Record<string, { categoryId: number | null } | { transfer: number | "outside" }>;
}

export function commitStatement(stmt: Statement, filename: string, d: StatementDecisions) {
  const p = plan(stmt, d.section, d.accountId);
  const overrides: Overrides = {};
  for (const id of d.skip) overrides[id] = { skip: true };
  for (const id of d.restore) overrides[id] = { skip: false };
  const remembered = skippedIds();
  const keep = new Set(d.keep);
  const missingIds = new Set(p.missing.map((t) => t.id));
  const result = { batchId: "", added: 0, fixed: 0, matched: 0, linked: 0, removed: 0, left: 0 };
  const fixes: { id: number; date: string; amount: number; external_id: string | null }[] = [];
  const relinked: Relinked[] = [];
  const deleted: Record<string, unknown>[] = [];
  let earliest: string | null = null;
  const touch = (date: string) => (earliest = !earliest || date < earliest ? date : earliest);

  db.transaction(() => {
    const batch = createBatch(`statement:${stmt.format}`, filename);
    result.batchId = batch;
    const skips = recordSkips(
      "statement",
      p.rows.filter((r) => !r.match).map((r) => r.id),
      overrides,
      remembered,
    );
    const update = db.prepare("UPDATE transactions SET date = ?, amount = ?, external_id = ? WHERE id = ?");
    const insert = db.prepare(
      "INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source, transfer_id, import_batch, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'statement', ?, ?, ?)",
    );
    const paired = new Set(p.rows.map((r) => r.counterpart?.id).filter((x): x is number => x != null));
    const incomeCat = (id: number | null) => (id ? (db.prepare("SELECT kind FROM categories WHERE id = ?").get(id) as { kind: string } | undefined)?.kind === "income" : false);

    for (const r of p.rows) {
      const t = r.match;
      if (t) {
        const apply = r.status === "fix" && !keep.has(r.id);
        const date = apply && r.fix?.date ? r.fix.date : t.date;
        const amount = apply && r.fix?.amount != null ? r.fix.amount : t.amount;
        const ext = t.external_id ?? r.id; // remembered, so the next import of this statement matches it exactly
        if (date !== t.date || amount !== t.amount || ext !== t.external_id) {
          fixes.push({ id: t.id, date: t.date, amount: t.amount, external_id: t.external_id });
          update.run(date, amount, ext, t.id);
        }
        if (apply) {
          result.fixed++;
          touch(t.date), touch(date);
          // Keep the other leg of a transfer in step.
          const partner = t.transfer_id
            ? (db.prepare("SELECT t.id, t.date, t.amount, t.external_id, a.currency FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.transfer_id = ? AND t.id != ?").get(t.transfer_id, t.id) as
                | { id: number; date: string; amount: number; external_id: string | null; currency: string }
                | undefined)
            : undefined;
          if (partner) {
            const pAmount = amount !== t.amount && partner.currency === p.account.currency ? -amount : partner.amount;
            const pDate = date !== t.date ? date : partner.date;
            if (pAmount !== partner.amount || pDate !== partner.date) {
              fixes.push({ id: partner.id, date: partner.date, amount: partner.amount, external_id: partner.external_id });
              update.run(pDate, pAmount, partner.external_id, partner.id);
            }
          }
        } else {
          result.matched++;
          if (r.status === "fix") result.left++;
        }
        continue;
      }
      if (isSkipped(r.id, overrides, remembered)) continue;
      const merchant = edited(d.merchants[r.id], r.merchant, 120) || r.merchant;
      const choice = d.choices?.[r.id] ?? (r.counterpart ? { transfer: r.counterpart.account_id } : r.transfer ? { transfer: "outside" as const } : { categoryId: r.categoryId });
      let tid: string | null = null;
      let categoryId: number | null = null;
      if ("transfer" in choice) {
        if (choice.transfer === "outside") tid = crypto.randomUUID();
        else {
          const other = db.prepare("SELECT id, name, currency FROM accounts WHERE id = ? AND id != ?").get(choice.transfer, p.account.id) as { id: number; name: string; currency: string } | undefined;
          if (!other) throw new HttpError(400, "The account picked for a transfer no longer exists");
          // Pair with the other side when it's already in that account, otherwise add it there.
          const existing =
            r.counterpart?.account_id === other.id
              ? r.counterpart
              : other.currency === p.account.currency
                ? transferCandidates({ notAccount: p.account.id, accountId: other.id, currency: other.currency, amount: r.amount, date: r.date }).find((c) => !paired.has(c.id))
                : undefined;
          if (existing) {
            paired.add(existing.id);
            tid = joinTransfer(existing.id, relinked);
            result.linked++;
          } else {
            tid = crypto.randomUUID();
            const fx = fxRates();
            const otherAmount = other.currency === p.account.currency ? -r.amount : Math.round((-r.amount * (fx[p.account.currency] ?? 1)) / (fx[other.currency] ?? 1));
            insert.run(r.date, other.id, otherAmount, null, `${r.amount < 0 ? "From" : "To"} ${p.account.name}`, "", "transfer", tid, batch, null);
          }
        }
      } else {
        categoryId = choice.categoryId;
        if (d.choices?.[r.id] && categoryId) learnMerchant(merchant, categoryId);
      }
      const kind = tid ? "transfer" : r.amount < 0 ? "expense" : incomeCat(categoryId) || (!categoryId && p.account.type !== "credit_card") ? "income" : "expense";
      insert.run(r.date, p.account.id, r.amount, categoryId, merchant, "", kind, tid, batch, r.id);
      result.added++;
      touch(r.date);
    }

    let openingBefore: { accountId: number; value: number } | null = null;
    if (d.setOpening && p.openingFix) {
      openingBefore = { accountId: p.account.id, value: p.account.opening_balance };
      db.prepare("UPDATE accounts SET opening_balance = ? WHERE id = ?").run(p.openingFix.to, p.account.id);
      touch(stmt.period.from);
    }

    for (const id of d.remove) {
      if (!missingIds.has(id)) continue;
      const row = db.prepare("SELECT * FROM transactions WHERE id = ?").get(id) as Record<string, unknown> | undefined;
      if (!row) continue;
      // A transfer goes with its other leg, or that account would keep money that never moved.
      const legs = row.transfer_id ? (db.prepare("SELECT * FROM transactions WHERE transfer_id = ?").all(row.transfer_id) as Record<string, unknown>[]) : [row];
      for (const leg of legs) {
        deleted.push(leg);
        db.prepare("DELETE FROM transactions WHERE id = ?").run(leg.id);
        touch(leg.date as string);
      }
      result.removed++;
    }

    // Nothing changed (statement already reconciled): no entry in Recent imports.
    if (!fixes.length && !relinked.length && !deleted.length && !result.added && !openingBefore && !skips.added.length && !skips.restored.length) {
      db.prepare("DELETE FROM import_batches WHERE id = ?").run(batch);
      result.batchId = "";
      return;
    }
    finishBatch(batch, {
      format: stmt.format,
      accountId: p.account.id,
      period: stmt.period,
      ...result,
      batchId: undefined,
      from: earliest,
      fixes,
      relinked,
      deleted,
      openingBefore,
      skipsAdded: skips.added,
      skipsRestored: skips.restored,
    });
  })();

  if (earliest) scheduleRebuild(earliest);
  try {
    takeSnapshot();
  } catch {
    /* best-effort */
  }
  return result;
}
