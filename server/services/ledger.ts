import { db } from "../db.js";
import { config } from "../config.js";
import { accruedByAccount } from "./placements.js";

// ── Dates ─────────────────────────────────────────────────────────────────
export const today = () => localDate(new Date());
export function localDate(d: Date) {
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 10);
}
export function currentMonth() {
  return today().slice(0, 7);
}
export function monthBounds(month: string) {
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const endDate = new Date(Date.UTC(y, m, 0)); // last day of month
  const end = endDate.toISOString().slice(0, 10);
  return { start, end, days: endDate.getUTCDate() };
}
export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}
export const isMonth = (s: unknown): s is string => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

// ── FX ────────────────────────────────────────────────────────────────────
export const LIABILITY_TYPES = new Set(["credit_card", "loan"]);

export function fxRates(): Record<string, number> {
  const rows = db.prepare("SELECT currency, rate FROM fx_rates").all() as { currency: string; rate: number }[];
  const map: Record<string, number> = { [config.baseCurrency]: 1 };
  for (const r of rows) map[r.currency] = r.rate;
  return map;
}
/** Convert minor units in `currency` to base-currency minor units. Unknown currencies pass through 1:1. */
export function toBase(cents: number, currency: string, fx = fxRates()) {
  return Math.round(cents * (fx[currency] ?? 1));
}

// ── Holdings (weighted average cost) ──────────────────────────────────────
export interface Holding {
  accountId: number;
  symbol: string;
  quantity: number;
  avgCost: number; // per share, security currency
  costBasis: number; // security currency (major units)
  realized: number;
  dividends: number;
}

export function computeHoldings(): Holding[] {
  const trades = db
    .prepare("SELECT account_id, symbol, type, quantity, price, fees FROM trades ORDER BY date, id")
    .all() as { account_id: number; symbol: string; type: string; quantity: number; price: number; fees: number }[];
  const map = new Map<string, Holding>();
  for (const t of trades) {
    const key = `${t.account_id}:${t.symbol}`;
    let h = map.get(key);
    if (!h) {
      h = { accountId: t.account_id, symbol: t.symbol, quantity: 0, avgCost: 0, costBasis: 0, realized: 0, dividends: 0 };
      map.set(key, h);
    }
    if (t.type === "buy") {
      h.costBasis += t.quantity * t.price + t.fees;
      h.quantity += t.quantity;
    } else if (t.type === "sell") {
      const avg = h.quantity > 0 ? h.costBasis / h.quantity : 0;
      const qty = Math.min(t.quantity, h.quantity);
      h.realized += qty * t.price - t.fees - avg * qty;
      h.costBasis -= avg * qty;
      h.quantity -= qty;
      if (h.quantity < 1e-9) {
        h.quantity = 0;
        h.costBasis = 0;
      }
    } else if (t.type === "dividend") {
      // Dividends: `price` holds the total cash amount received (net of `fees` / withholding).
      h.dividends += t.price - t.fees;
    }
    h.avgCost = h.quantity > 0 ? h.costBasis / h.quantity : 0;
  }
  return [...map.values()];
}

export interface SecurityRow {
  symbol: string;
  name: string;
  asset_class: string;
  region: string;
  sector: string;
  currency: string;
  price: number | null;
  prev_close: number | null;
  price_at: string | null;
  manual_price: number;
}
export function securitiesMap() {
  const rows = db.prepare("SELECT * FROM securities").all() as SecurityRow[];
  return new Map(rows.map((r) => [r.symbol, r]));
}

// ── Accounts ──────────────────────────────────────────────────────────────
export interface AccountRow {
  id: number;
  name: string;
  institution: string | null;
  type: string;
  currency: string;
  opening_balance: number;
  color: string | null;
  archived: number;
  sort: number;
  statement_day: number | null;
  due_day: number | null;
  credit_limit: number;
}

export function accountValues(opts: { includeArchived?: boolean } = {}) {
  const fx = fxRates();
  const accounts = db
    .prepare(`SELECT * FROM accounts ${opts.includeArchived ? "" : "WHERE archived = 0"} ORDER BY sort, id`)
    .all() as AccountRow[];
  const sums = db
    .prepare("SELECT account_id, SUM(amount) total, MAX(date) last FROM transactions GROUP BY account_id")
    .all() as { account_id: number; total: number; last: string }[];
  const sumMap = new Map(sums.map((s) => [s.account_id, s]));
  const holdings = computeHoldings();
  const secs = securitiesMap();

  const tradeCash = tradeCashFlows(fx);
  const deposits = transferTotals();
  const accrued = accruedByAccount();

  const holdingsByAccount = new Map<number, { value: number; cost: number }>();
  for (const h of holdings) {
    if (h.quantity <= 0) continue;
    const s = secs.get(h.symbol);
    const price = s?.price ?? h.avgCost;
    const cur = s?.currency ?? config.baseCurrency;
    const agg = holdingsByAccount.get(h.accountId) ?? { value: 0, cost: 0 };
    agg.value += toBase(Math.round(h.quantity * price * 100), cur, fx);
    agg.cost += toBase(Math.round(h.costBasis * 100), cur, fx);
    holdingsByAccount.set(h.accountId, agg);
  }

  return accounts.map((a) => {
    const s = sumMap.get(a.id);
    const cash = a.opening_balance + (s?.total ?? 0) + Math.round((tradeCash.get(a.id) ?? 0) / (fx[a.currency] ?? 1));
    const hv = holdingsByAccount.get(a.id) ?? { value: 0, cost: 0 };
    const interest = accrued.get(a.id) ?? 0; // T-bills / deposits: interest earned so far, not yet paid
    const valueBase = toBase(cash + interest, a.currency, fx) + hv.value;
    // Money you put in: opening balance + transfers in − transfers out (base cents).
    const netDeposits = toBase(a.opening_balance + (deposits.get(a.id) ?? 0), a.currency, fx);
    return {
      ...a,
      archived: !!a.archived,
      isLiability: LIABILITY_TYPES.has(a.type),
      cashBalance: cash, // native currency cents
      accrued: interest, // native cents (fixed-income accounts)
      holdingsValue: hv.value, // base cents
      holdingsCost: hv.cost, // base cents
      valueBase, // base cents (negative for liabilities)
      netDeposits,
      isInvestment: INVESTMENT_TYPES.has(a.type) || tradeCash.has(a.id),
      lastActivity: s?.last ?? null,
    };
  });
}
export type AccountValue = ReturnType<typeof accountValues>[number];

/**
 * Cash effect of trades per account, in BASE cents (buys spend cash, sells & dividends add it).
 * Converted at current FX — exact for same-currency accounts, approximate for cross-currency ones.
 */
export function tradeCashFlows(fx = fxRates()) {
  const rows = db
    .prepare(
      `SELECT t.account_id, s.currency,
         SUM(CASE t.type WHEN 'buy' THEN -(t.quantity * t.price + t.fees)
                         WHEN 'sell' THEN t.quantity * t.price - t.fees
                         ELSE t.price - t.fees END) flow
       FROM trades t JOIN securities s ON s.symbol = t.symbol GROUP BY t.account_id, s.currency`,
    )
    .all() as { account_id: number; currency: string; flow: number }[];
  const map = new Map<number, number>();
  for (const r of rows) map.set(r.account_id, (map.get(r.account_id) ?? 0) + toBase(Math.round(r.flow * 100), r.currency, fx));
  return map;
}

/** Net transfers per account (native cents). */
export function transferTotals() {
  const rows = db.prepare("SELECT account_id, SUM(amount) total FROM transactions WHERE kind = 'transfer' GROUP BY account_id").all() as { account_id: number; total: number }[];
  return new Map(rows.map((r) => [r.account_id, r.total]));
}

export const LIQUID_TYPES = new Set(["checking", "savings", "cash"]);
export const INVESTMENT_TYPES = new Set(["brokerage", "fixed_income"]);

export function balanceSheet() {
  const accts = accountValues();
  let assets = 0,
    liabilities = 0,
    cash = 0,
    invested = 0;
  for (const a of accts) {
    if (a.isLiability) liabilities += a.valueBase;
    else assets += a.valueBase;
    if (LIQUID_TYPES.has(a.type)) cash += a.valueBase;
    invested += a.holdingsValue;
    if (a.type === "retirement" || a.type === "fixed_income") invested += a.valueBase - a.holdingsValue;
  }
  return { accounts: accts, assets, liabilities, netWorth: assets + liabilities, cash, invested };
}

// ── Cash flow ─────────────────────────────────────────────────────────────
// "Cash flow" is everyday income and spending. Money moving into investments (broker / T-bill
// accounts, or expenses logged under an *investing* category such as "Stocks") is not spending —
// it's counted separately as "invested", which is part of what you saved.
const INV_TYPES_SQL = "('brokerage','fixed_income')";
/** SQL (aliases t = transactions, a = accounts): the row belongs to an investment account. */
export const ON_INVEST_ACCOUNT = `a.type IN ${INV_TYPES_SQL}`;
/** SQL: the row's category (or its parent) is marked as investing. */
export const IN_INVEST_CATEGORY = `EXISTS (SELECT 1 FROM categories ki LEFT JOIN categories kp ON kp.id = ki.parent_id
  WHERE ki.id = t.category_id AND (ki.investing = 1 OR kp.investing = 1))`;
/** SQL: a transfer whose other side is an investment account. */
export const TRANSFER_WITH_INVEST = `(t.kind = 'transfer' AND t.transfer_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM transactions o JOIN accounts oa ON oa.id = o.account_id
  WHERE o.transfer_id = t.transfer_id AND o.id != t.id AND oa.type IN ${INV_TYPES_SQL}))`;
/** SQL: income/expense rows that count as everyday cash flow. */
export const FLOW_ROW = `t.kind IN ('income','expense') AND NOT ${ON_INVEST_ACCOUNT} AND NOT ${IN_INVEST_CATEGORY}`;
/** SQL: any row that is investing activity (hidden from the cash-flow ledger by default). */
export const INVEST_ROW = `(${ON_INVEST_ACCOUNT} OR ${TRANSFER_WITH_INVEST} OR (t.kind = 'expense' AND ${IN_INVEST_CATEGORY}))`;

/**
 * Net money put into investments over a range (base cents): transfers into broker / T-bill
 * accounts from anywhere that isn't itself an investment account (withdrawals subtract), plus
 * expenses logged under investing categories. Moves between two investment accounts don't count.
 */
export function investedBetween(start: string, end: string, accountId?: number) {
  const fx = fxRates();
  const acc = accountId ? " AND (t.account_id = @acc OR EXISTS (SELECT 1 FROM transactions x WHERE x.transfer_id = t.transfer_id AND x.account_id = @acc))" : "";
  const rows = db
    .prepare(
      `SELECT t.amount, a.currency FROM transactions t JOIN accounts a ON a.id = t.account_id
       WHERE t.date BETWEEN @start AND @end AND t.kind = 'transfer' AND ${ON_INVEST_ACCOUNT}
         AND NOT (t.transfer_id IS NOT NULL AND EXISTS (SELECT 1 FROM transactions o JOIN accounts oa ON oa.id = o.account_id
           WHERE o.transfer_id = t.transfer_id AND o.id != t.id AND oa.type IN ${INV_TYPES_SQL}))${acc}
       UNION ALL
       SELECT -t.amount, a.currency FROM transactions t JOIN accounts a ON a.id = t.account_id
       WHERE t.date BETWEEN @start AND @end AND t.kind = 'expense' AND NOT ${ON_INVEST_ACCOUNT} AND ${IN_INVEST_CATEGORY}${accountId ? " AND t.account_id = @acc" : ""}`,
    )
    .all({ start, end, acc: accountId }) as { amount: number; currency: string }[];
  return rows.reduce((s, r) => s + toBase(r.amount, r.currency, fx), 0);
}

/**
 * Income/expense totals (base cents) for a date range — transfers, adjustments and investing excluded.
 * saved = income − spent (the savings rate); invested is the part of it that went into investments,
 * kept = what stayed as cash.
 */
export function cashflow(start: string, end: string) {
  const fx = fxRates();
  const rows = db
    .prepare(
      `SELECT t.kind, t.amount, a.currency FROM transactions t JOIN accounts a ON a.id = t.account_id
       WHERE t.date BETWEEN ? AND ? AND ${FLOW_ROW}`,
    )
    .all(start, end) as { kind: string; amount: number; currency: string }[];
  let income = 0,
    spent = 0;
  for (const r of rows) {
    const v = toBase(r.amount, r.currency, fx);
    if (r.kind === "income") income += v;
    else spent += -v; // expenses are negative amounts; refunds (positive) reduce spend
  }
  const invested = investedBetween(start, end);
  const saved = income - spent;
  return { income, spent, invested, saved, kept: saved - invested, surplus: saved, savingsRate: income > 0 ? saved / income : null };
}

/** Spending per category, rolled up to top-level categories (subcategories count towards their parent). */
export function spendByCategory(start: string, end: string) {
  const fx = fxRates();
  const rows = db
    .prepare(
      `SELECT COALESCE(k.parent_id, t.category_id) category_id, t.amount, a.currency
       FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories k ON k.id = t.category_id
       WHERE t.date BETWEEN ? AND ? AND t.kind = 'expense' AND ${FLOW_ROW}`,
    )
    .all(start, end) as { category_id: number | null; amount: number; currency: string }[];
  const map = new Map<number | null, number>();
  for (const r of rows) map.set(r.category_id, (map.get(r.category_id) ?? 0) - toBase(r.amount, r.currency, fx));
  return map;
}

// ── Merchant normalisation & category learning ───────────────────────────
export function normalizeMerchant(m: string) {
  return m
    .toLowerCase()
    .replace(/\*.*$/, "") // "GRAB*FOOD 1234" → "grab"
    .replace(/[^a-z0-9 &]/g, " ")
    .replace(/\b(pte|ltd|sg|singapore|sgp|co|inc|llc)\b/g, "")
    .replace(/\d{3,}/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function guessCategory(merchant: string): number | null {
  const norm = normalizeMerchant(merchant);
  if (!norm) return null;
  const rules = db.prepare("SELECT pattern, category_id FROM merchant_rules ORDER BY length(pattern) DESC, hits DESC").all() as {
    pattern: string;
    category_id: number;
  }[];
  for (const r of rules) if (norm.includes(r.pattern) || (norm.length >= 4 && r.pattern.includes(norm))) return r.category_id;
  // Fall back to the category most recently used with a similar merchant.
  const prev = db
    .prepare("SELECT category_id FROM transactions WHERE category_id IS NOT NULL AND lower(merchant) LIKE ? ORDER BY date DESC LIMIT 1")
    .get(`%${norm.split(" ")[0]}%`) as { category_id: number } | undefined;
  return prev?.category_id ?? null;
}

export function learnMerchant(merchant: string, categoryId: number | null) {
  const norm = normalizeMerchant(merchant);
  if (!norm || !categoryId) return;
  db.prepare(
    `INSERT INTO merchant_rules(pattern, category_id) VALUES (?, ?)
     ON CONFLICT(pattern) DO UPDATE SET category_id = excluded.category_id, hits = hits + 1`,
  ).run(norm, categoryId);
}

/** Find an existing transaction that looks like the same real-world event. */
export function findDuplicate(accountId: number | null, date: string, amount: number): number | null {
  const row = db
    .prepare(
      `SELECT id FROM transactions WHERE amount = ? AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days')
       ${accountId ? "AND account_id = ?" : ""} ORDER BY abs(julianday(date) - julianday(?)) LIMIT 1`,
    )
    .get(...(accountId ? [amount, date, date, accountId, date] : [amount, date, date, date])) as { id: number } | undefined;
  return row?.id ?? null;
}
