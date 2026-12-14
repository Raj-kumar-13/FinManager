import { db } from "../db.js";
import { today } from "./ledger.js";

/**
 * Credit-card billing cycles. `statement_day` is the day a NEW cycle starts (e.g. 7 → cycles run
 * 7 Nov – 6 Dec), so a statement closes the day before it (`closingDay`, clamped to short months);
 * spending after that date belongs to the next statement. The bill for a statement is due on
 * the next `due_day` after it closes.
 */
const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-based
function onDay(y: number, m: number, day: number) {
  while (m < 1) (m += 12), y--;
  while (m > 12) (m -= 12), y++;
  return `${y}-${pad(m)}-${pad(Math.min(day, lastDay(y, m)))}`;
}
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The day a statement closes for a card whose cycle starts on `cycleStartDay` (1 → end of the previous month). */
export const closingDay = (cycleStartDay: number) => (cycleStartDay <= 1 ? 31 : cycleStartDay - 1);

/** Statement closing date `back` cycles before the latest one on or before `ref`. */
export function statementDate(statementDay: number, ref: string, back = 0) {
  const [y, m] = ref.split("-").map(Number);
  const thisMonth = onDay(y, m, statementDay);
  const base = thisMonth <= ref ? 0 : -1;
  return onDay(y, m + base - back, statementDay);
}
export function dueDateFor(statement: string, statementDay: number, dueDay: number) {
  const [y, m] = statement.split("-").map(Number);
  return onDay(y, dueDay > statementDay ? m : m + 1, dueDay);
}

interface CardRow {
  id: number;
  name: string;
  institution: string | null;
  currency: string;
  color: string | null;
  opening_balance: number;
  statement_day: number | null;
  due_day: number | null;
  credit_limit: number;
}

/**
 * Categories that record cashback actually credited (e.g. "Base Cashback", "Additional Cashback"): any category
 * with "cashback" in its name, plus its subcategories.
 */
export function cashbackCategoryIds() {
  const named = (db.prepare("SELECT id, name FROM categories").all() as { id: number; name: string }[]).filter((c) => /cash\s*-?\s*back/i.test(c.name)).map((c) => c.id);
  if (!named.length) return [];
  const ph = named.map(() => "?").join(",");
  return [...new Set([...named, ...(db.prepare(`SELECT id FROM categories WHERE parent_id IN (${ph})`).all(...named) as { id: number }[]).map((r) => r.id)])];
}

export function cardSummaries(ref = today()) {
  const cards = db
    .prepare("SELECT id, name, institution, currency, color, opening_balance, statement_day, due_day, credit_limit FROM accounts WHERE type = 'credit_card' AND archived = 0 ORDER BY sort, id")
    .all() as CardRow[];
  const balanceAt = db.prepare("SELECT COALESCE(SUM(amount), 0) s FROM transactions WHERE account_id = ? AND date <= ?");
  const paymentsBetween = db.prepare("SELECT COALESCE(SUM(amount), 0) s FROM transactions WHERE account_id = ? AND kind = 'transfer' AND amount > 0 AND date > ? AND date <= ?");
  // Cashback (and other income) credited to the card after the statement closed also pays the bill down.
  const creditsBetween = db.prepare("SELECT COALESCE(SUM(amount), 0) s FROM transactions WHERE account_id = ? AND kind = 'income' AND amount > 0 AND date > ? AND date <= ?");
  const spendBetween = db.prepare("SELECT COALESCE(-SUM(amount), 0) s, COUNT(*) n FROM transactions WHERE account_id = ? AND kind = 'expense' AND date > ? AND date <= ?");
  const topCats = db.prepare(
    `SELECT k.name, k.icon, -SUM(t.amount) s FROM transactions t LEFT JOIN categories k ON k.id = t.category_id
     WHERE t.account_id = ? AND t.kind = 'expense' AND t.date > ? AND t.date <= ? GROUP BY t.category_id ORDER BY s DESC LIMIT 3`,
  );
  const one = (stmt: { get: (...a: unknown[]) => unknown }, ...args: unknown[]) => (stmt.get(...args) as { s: number }).s;

  return cards.map((c) => {
    const owed = -(c.opening_balance + one(balanceAt, c.id, ref)); // positive = you owe
    const base = {
      id: c.id,
      name: c.name,
      institution: c.institution,
      currency: c.currency,
      color: c.color,
      owed,
      creditLimit: c.credit_limit,
      utilization: c.credit_limit > 0 ? owed / c.credit_limit : null,
    };
    if (!c.statement_day || !c.due_day) return { ...base, configured: false as const };

    const sd = closingDay(c.statement_day);
    const closed = statementDate(sd, ref);
    const prevClosed = statementDate(sd, ref, 1);
    const nextClose = statementDate(sd, addDays(closed, 40)); // the one after `closed`
    const due = dueDateFor(closed, sd, c.due_day);
    const statementBalance = -(c.opening_balance + one(balanceAt, c.id, closed));
    const paidSince = one(paymentsBetween, c.id, closed, ref);
    const cashbackSince = one(creditsBetween, c.id, closed, ref);
    const amountDue = Math.max(0, statementBalance - paidSince - cashbackSince);
    const cycle = spendBetween.get(c.id, closed, ref) as { s: number; n: number };
    const status: "nothing" | "paid" | "due" | "overdue" = statementBalance <= 0 ? "nothing" : amountDue === 0 ? "paid" : ref > due ? "overdue" : "due";

    // Spending per statement for the last 6 closed statements (oldest first) + the open cycle.
    const history = [];
    for (let k = 5; k >= 0; k--) {
      const end = statementDate(sd, ref, k);
      const start = statementDate(sd, ref, k + 1);
      history.push({ closes: end, spent: (spendBetween.get(c.id, start, end) as { s: number }).s, open: false });
    }
    history.push({ closes: nextClose, spent: cycle.s, open: true });

    return {
      ...base,
      configured: true as const,
      statementDay: c.statement_day,
      dueDay: c.due_day,
      lastStatement: { closed, opened: addDays(prevClosed, 1), balance: statementBalance, paid: paidSince, cashback: cashbackSince, due: amountDue, dueDate: due, status, daysToDue: daysBetween(ref, due) },
      currentCycle: { from: addDays(closed, 1), closes: nextClose, spent: cycle.s, count: cycle.n, daysLeft: daysBetween(ref, nextClose), top: topCats.all(c.id, closed, ref) as { name: string | null; icon: string | null; s: number }[] },
      history,
    };
  });
}
export type CardSummary = ReturnType<typeof cardSummaries>[number];
