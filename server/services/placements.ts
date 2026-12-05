import crypto from "node:crypto";
import { db } from "../db.js";
import { HttpError } from "./inbox.js";
import { today } from "./ledger.js";

/**
 * T-bills, fixed deposits, SSBs… each is a "placement" inside a `fixed_income` account.
 *
 * Booking model (so net worth, cash flow and portfolio all stay consistent):
 *  - open:   transfer `principal` from the funding account into the fixed-income account
 *            (or a one-sided deposit when it was paid from somewhere untracked);
 *  - accrue: while active, the account's value includes interest accrued linearly
 *            from principal to maturity value (no transactions);
 *  - mature: book the interest as income ("Interest" category) in the fixed-income account,
 *            then transfer the maturity value to the payout account (if any).
 * Every booked row carries external_id `placement:<id>:<leg>` so edits/deletes can unbook cleanly.
 */
export interface Placement {
  id: number;
  account_id: number;
  kind: "tbill" | "fd" | "ssb" | "bond" | "other";
  label: string;
  start_date: string;
  maturity_date: string;
  principal: number;
  maturity_value: number;
  rate: number | null;
  from_account_id: number | null;
  payout_account_id: number | null;
  tracking_only: number;
  status: "active" | "matured";
}

const KIND_LABEL: Record<Placement["kind"], string> = { tbill: "T-bill", fd: "Fixed deposit", ssb: "SSB", bond: "Bond", other: "Placement" };

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Interest accrued by the end of `day` (account currency cents). Matured placements have already booked it. */
export function accruedOn(p: Pick<Placement, "start_date" | "maturity_date" | "principal" | "maturity_value" | "status">, day: string) {
  if (day < p.start_date) return 0;
  if (p.status === "matured" && day >= p.maturity_date) return 0;
  const total = days(p.start_date, p.maturity_date);
  const frac = total <= 0 ? 1 : Math.min(1, days(p.start_date, day) / total);
  return Math.round((p.maturity_value - p.principal) * frac);
}

/** Accrued interest per fixed-income account (native cents) as of `day`. */
export function accruedByAccount(day = today()) {
  const rows = db.prepare("SELECT * FROM placements WHERE status = 'active' AND tracking_only = 0").all() as Placement[];
  const map = new Map<number, number>();
  for (const p of rows) map.set(p.account_id, (map.get(p.account_id) ?? 0) + accruedOn(p, day));
  return map;
}

export function interestCategoryId() {
  const row = db.prepare("SELECT id FROM categories WHERE kind = 'income' AND archived = 0 AND lower(name) LIKE '%interest%' ORDER BY id LIMIT 1").get() as { id: number } | undefined;
  if (row) return row.id;
  const sort = (db.prepare("SELECT COALESCE(MAX(sort), 0) + 1 s FROM categories").get() as { s: number }).s;
  return Number(db.prepare("INSERT INTO categories(name, group_name, kind, icon, sort) VALUES ('Interest', 'Income', 'income', 'percent', ?)").run(sort).lastInsertRowid);
}

const acct = (id: number) => db.prepare("SELECT id, name, type, currency FROM accounts WHERE id = ?").get(id) as { id: number; name: string; type: string; currency: string } | undefined;
const ins = () => db.prepare("INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source, transfer_id, external_id) VALUES (?, ?, ?, ?, ?, '', ?, 'system', ?, ?)");
const title = (p: Placement) => p.label || KIND_LABEL[p.kind];

/**
 * Cash sitting idle in the fixed-income account on `date` (e.g. a matured T-bill's payout waiting to roll):
 * its balance minus the principal of every other placement still running that day.
 */
function idleCash(p: Placement) {
  const bal = db
    .prepare("SELECT a.opening_balance + COALESCE((SELECT SUM(amount) FROM transactions WHERE account_id = a.id AND date <= ?), 0) b FROM accounts a WHERE a.id = ?")
    .get(p.start_date, p.account_id) as { b: number };
  const locked = db
    .prepare("SELECT COALESCE(SUM(principal), 0) s FROM placements WHERE account_id = ? AND id != ? AND tracking_only = 0 AND start_date <= ? AND (maturity_date > ? OR status = 'active')")
    .get(p.account_id, p.id, p.start_date, p.start_date) as { s: number };
  return Math.max(0, bal.b - locked.s);
}

function bookOpen(p: Placement) {
  if (p.tracking_only) return;
  const tid = crypto.randomUUID();
  const label = `${title(p)} purchase`;
  // Reuse cash already sitting in the account first (rollovers, or money you moved in earlier);
  // only the shortfall is new money — taken from `from_account_id` if set, else from outside FinManager.
  const topUp = p.principal - Math.min(p.principal, idleCash(p));
  if (topUp <= 0) return;
  if (p.from_account_id) {
    ins().run(p.start_date, p.from_account_id, -topUp, null, label, "transfer", tid, `placement:${p.id}:open-from`);
    ins().run(p.start_date, p.account_id, topUp, null, label, "transfer", tid, `placement:${p.id}:open`);
    return;
  }
  ins().run(p.start_date, p.account_id, topUp, null, `${title(p)} — money in`, "transfer", tid, `placement:${p.id}:open`);
}

function bookMaturity(p: Placement) {
  if (p.tracking_only) return;
  const interest = p.maturity_value - p.principal;
  if (interest) ins().run(p.maturity_date, p.account_id, interest, interestCategoryId(), `${title(p)} interest`, "income", null, `placement:${p.id}:interest`);
  if (p.payout_account_id) {
    const tid = crypto.randomUUID();
    const label = `${title(p)} matured`;
    ins().run(p.maturity_date, p.account_id, -p.maturity_value, null, label, "transfer", tid, `placement:${p.id}:close`);
    ins().run(p.maturity_date, p.payout_account_id, p.maturity_value, null, label, "transfer", tid, `placement:${p.id}:close-to`);
  }
}

function unbook(id: number, legs: "all" | "maturity") {
  const like = legs === "all" ? `placement:${id}:%` : null;
  if (like) db.prepare("DELETE FROM transactions WHERE external_id LIKE ?").run(like);
  else db.prepare("DELETE FROM transactions WHERE external_id IN (?, ?, ?)").run(`placement:${id}:interest`, `placement:${id}:close`, `placement:${id}:close-to`);
}

export interface PlacementInput {
  accountId: number;
  kind: Placement["kind"];
  label: string;
  startDate: string;
  maturityDate: string;
  principal: number;
  maturityValue: number;
  rate?: number | null;
  fromAccountId?: number | null;
  payoutAccountId?: number | null;
  trackingOnly?: boolean;
}

function validate(i: PlacementInput) {
  const a = acct(i.accountId);
  if (!a || a.type !== "fixed_income") throw new HttpError(400, "Pick a 'T-bills & deposits' account");
  if (i.maturityDate <= i.startDate) throw new HttpError(400, "Maturity must be after the start date");
  if (i.maturityValue < i.principal) throw new HttpError(400, "Maturity value can't be less than the amount paid");
  if (i.trackingOnly) return;
  for (const other of [i.fromAccountId, i.payoutAccountId]) {
    if (!other) continue;
    const o = acct(other);
    if (!o) throw new HttpError(400, "Unknown account");
    if (o.id === a.id) throw new HttpError(400, "Pay from / to a different account");
    if (o.currency !== a.currency) throw new HttpError(400, `${o.name} is in ${o.currency}; this account is ${a.currency}`);
  }
}

/** Book (or re-book) everything for a placement, maturing it if its date has passed. */
function book(id: number) {
  const p = db.prepare("SELECT * FROM placements WHERE id = ?").get(id) as Placement;
  bookOpen(p);
  if (p.maturity_date <= today()) {
    db.prepare("UPDATE placements SET status = 'matured' WHERE id = ?").run(id);
    bookMaturity(p);
  }
}

export function createPlacement(i: PlacementInput) {
  validate(i);
  return db.transaction(() => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO placements(account_id, kind, label, start_date, maturity_date, principal, maturity_value, rate, from_account_id, payout_account_id, tracking_only)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          i.accountId,
          i.kind,
          i.label,
          i.startDate,
          i.maturityDate,
          i.principal,
          i.maturityValue,
          i.rate ?? null,
          i.trackingOnly ? null : (i.fromAccountId ?? null),
          i.trackingOnly ? null : (i.payoutAccountId ?? null),
          i.trackingOnly ? 1 : 0,
        ).lastInsertRowid,
    );
    book(id);
    return id;
  })();
}

export function updatePlacement(id: number, i: PlacementInput) {
  validate(i);
  db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM placements WHERE id = ?").get(id)) throw new HttpError(404, "Not found");
    unbook(id, "all");
    db.prepare(
      `UPDATE placements SET account_id = ?, kind = ?, label = ?, start_date = ?, maturity_date = ?, principal = ?, maturity_value = ?, rate = ?,
         from_account_id = ?, payout_account_id = ?, tracking_only = ?, status = 'active' WHERE id = ?`,
    ).run(
      i.accountId,
      i.kind,
      i.label,
      i.startDate,
      i.maturityDate,
      i.principal,
      i.maturityValue,
      i.rate ?? null,
      i.trackingOnly ? null : (i.fromAccountId ?? null),
      i.trackingOnly ? null : (i.payoutAccountId ?? null),
      i.trackingOnly ? 1 : 0,
      id,
    );
    book(id);
  })();
}

/** Returns the start date (history from then on changes), or null if it didn't exist. */
export function deletePlacement(id: number): string | null {
  return db.transaction(() => {
    const p = db.prepare("SELECT start_date FROM placements WHERE id = ?").get(id) as { start_date: string } | undefined;
    unbook(id, "all");
    db.prepare("DELETE FROM placements WHERE id = ?").run(id);
    return p?.start_date ?? null;
  })();
}

/** Redeem early (or confirm a different payout): maturity moves to `date` with the given amount. */
export function maturePlacement(id: number, opts: { date?: string; amount?: number } = {}) {
  db.transaction(() => {
    const p = db.prepare("SELECT * FROM placements WHERE id = ?").get(id) as Placement | undefined;
    if (!p) throw new HttpError(404, "Not found");
    unbook(id, "maturity");
    const date = opts.date ?? (p.maturity_date <= today() ? p.maturity_date : today());
    if (date < p.start_date) throw new HttpError(400, "Can't mature before the start date");
    const mv = opts.amount ?? (date === p.maturity_date ? p.maturity_value : p.principal + accruedOn(p, date));
    db.prepare("UPDATE placements SET status = 'matured', maturity_date = ?, maturity_value = ? WHERE id = ?").run(date, mv, id);
    bookMaturity({ ...p, maturity_date: date, maturity_value: mv });
  })();
}

/** Daily job: mature everything whose date has come. Returns how many matured. */
export function matureDue() {
  const due = db.prepare("SELECT id FROM placements WHERE status = 'active' AND maturity_date <= ?").all(today()) as { id: number }[];
  for (const d of due) maturePlacement(d.id);
  return due.length;
}

export function listPlacements() {
  const rows = db
    .prepare(
      `SELECT p.*, a.name account_name, a.currency, f.name from_name, o.name payout_name
       FROM placements p JOIN accounts a ON a.id = p.account_id
       LEFT JOIN accounts f ON f.id = p.from_account_id LEFT JOIN accounts o ON o.id = p.payout_account_id
       ORDER BY p.status, p.maturity_date`,
    )
    .all() as (Placement & { account_name: string; currency: string; from_name: string | null; payout_name: string | null })[];
  const t = today();
  return rows.map((p) => {
    const term = Math.max(1, days(p.start_date, p.maturity_date));
    const interest = p.maturity_value - p.principal;
    return {
      ...p,
      trackingOnly: !!p.tracking_only,
      interest,
      accrued: p.status === "active" ? accruedOn(p, t) : interest,
      termDays: term,
      daysLeft: p.status === "active" ? Math.max(0, days(t, p.maturity_date)) : 0,
      // Simple annualised yield on the amount paid — comparable across tenors.
      yield: p.principal ? (interest / p.principal) * (365 / term) : 0,
    };
  });
}
