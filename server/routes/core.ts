import { Hono } from "hono";
import { z } from "zod";
import crypto from "node:crypto";
import { db, getSetting } from "../db.js";
import { config } from "../config.js";
import {
  fxHistory,
  replayTrades,
  accountValues,
  balanceSheet,
  cashflow,
  computeHoldings,
  currentMonth,
  FLOW_ROW,
  fxRates,
  INVEST_ROW,
  investedBetween,
  isMonth,
  learnMerchant,
  LIQUID_TYPES,
  localDate,
  monthBounds,
  securitiesMap,
  shiftMonth,
  spendByCategory,
  today,
  toBase,
} from "../services/ledger.js";
import { HttpError } from "../services/inbox.js";
import { refreshPrices } from "../services/prices.js";
import { historyChanged } from "../services/history.js";
import { imapStatus } from "../services/imap.js";
import { ollamaEnabled } from "../services/ollama.js";
import { body, idParam, zCents, zCurrency, zDate } from "./util.js";

export const core = new Hono();

const monthParam = (m: string | undefined) => (isMonth(m) ? m : currentMonth());

// ── Meta (top bar status) ────────────────────────────────────────────────
core.get("/meta", (c) => {
  const pending = (db.prepare("SELECT COUNT(*) n FROM inbox_items WHERE status = 'pending'").get() as { n: number }).n;
  const uncategorized = (db.prepare("SELECT COUNT(*) n FROM transactions WHERE category_id IS NULL AND kind IN ('expense','income')").get() as { n: number }).n;
  return c.json({
    baseCurrency: config.baseCurrency,
    pricesUpdatedAt: getSetting<string | null>("pricesUpdatedAt", null),
    lastPriceRefresh: getSetting("lastPriceRefresh", null),
    fx: fxRates(),
    inboxPending: pending,
    uncategorized,
    ai: { enabled: ollamaEnabled(), model: config.ollama.model },
    imap: imapStatus(),
    ingestWebhook: !!config.ingestToken,
    today: today(),
  });
});

// ── Snapshots helpers ─────────────────────────────────────────────────────
function snapshotTotalsAt(date: string) {
  // Most recent snapshot on/before `date`, per account.
  const rows = db
    .prepare(
      `SELECT a.type, s.value FROM snapshots s JOIN accounts a ON a.id = s.account_id
       WHERE s.date = (SELECT MAX(date) FROM snapshots WHERE date <= ?)`,
    )
    .all(date) as { type: string; value: number }[];
  if (!rows.length) return null;
  let net = 0,
    cash = 0,
    invested = 0;
  for (const r of rows) {
    net += r.value;
    if (LIQUID_TYPES.has(r.type)) cash += r.value;
    if (r.type === "brokerage") invested += r.value;
  }
  return { net, cash, invested };
}

function daysAgo(n: number) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localDate(d);
}

// ── Dashboard ─────────────────────────────────────────────────────────────
core.get("/dashboard", (c) => {
  const month = monthParam(c.req.query("month"));
  const { start, end } = monthBounds(month);
  const prevMonth = shiftMonth(month, -1);
  const pb = monthBounds(prevMonth);
  const bs = balanceSheet();
  const prev = snapshotTotalsAt(daysAgo(30));
  const cf = cashflow(start, end);
  // Month-to-date must be compared with the same point last month, not a full month.
  const t = today();
  const isCurrent = month === t.slice(0, 7);
  const prevEnd = isCurrent ? `${prevMonth}-${String(Math.min(Number(t.slice(8, 10)), pb.days)).padStart(2, "0")}` : pb.end;
  const pcf = cashflow(pb.start, prevEnd);
  const pcfFull = cashflow(pb.start, pb.end);

  // Allocation by asset class across all assets.
  const fx = fxRates();
  const secs = securitiesMap();
  const alloc = new Map<string, number>();
  const add = (k: string, v: number) => v > 0 && alloc.set(k, (alloc.get(k) ?? 0) + v);
  for (const h of computeHoldings()) {
    if (h.quantity <= 0) continue;
    const s = secs.get(h.symbol);
    const v = toBase(Math.round(h.quantity * (s?.price ?? h.avgCost) * 100), s?.currency ?? config.baseCurrency, fx);
    const cls = s?.asset_class ?? "equity";
    add(cls === "etf" || cls === "equity" ? "Equities" : cls === "reit" ? "REITs" : cls === "bond" ? "Bonds" : cls === "crypto" ? "Crypto" : "Other", v);
  }
  for (const a of bs.accounts) {
    if (a.isLiability) continue;
    if (LIQUID_TYPES.has(a.type)) add("Cash", a.valueBase);
    else if (a.type === "retirement") add("Retirement", a.valueBase - a.holdingsValue);
    else if (a.type === "brokerage") add("Cash", a.valueBase - a.holdingsValue);
    else if (a.type === "property") add("Property", a.valueBase);
    else if (a.type === "fixed_income") add("T-bills & deposits", a.valueBase);
    else if (!a.holdingsValue) add("Other", a.valueBase);
  }

  const series = db.prepare("SELECT date, SUM(value) value FROM snapshots GROUP BY date ORDER BY date").all() as { date: string; value: number }[];
  const pending = db
    .prepare(
      `SELECT i.*, a.name account_name FROM inbox_items i LEFT JOIN accounts a ON a.id = i.account_id
       WHERE i.status = 'pending' ORDER BY i.created_at DESC LIMIT 4`,
    )
    .all();
  const pendingCount = (db.prepare("SELECT COUNT(*) n FROM inbox_items WHERE status='pending'").get() as { n: number }).n;

  const spend = spendByCategory(start, end);
  const cats = db.prepare("SELECT id, name, icon FROM categories WHERE kind = 'expense' AND archived = 0 AND parent_id IS NULL").all() as { id: number; name: string; icon: string }[];
  const topCategories = cats
    .map((k) => ({ ...k, spent: spend.get(k.id) ?? 0 }))
    .filter((k) => k.spent > 0)
    .sort((a, b) => b.spent - a.spent)
    .slice(0, 5);

  return c.json({
    month,
    kpis: {
      netWorth: { value: bs.netWorth, prev: prev?.net ?? null },
      cash: { value: bs.cash, prev: prev?.cash ?? null },
      invested: { value: bs.invested, prev: prev?.invested ?? null },
      savingsRate: { value: cf.savingsRate, prev: pcfFull.savingsRate },
    },
    assets: bs.assets,
    liabilities: bs.liabilities,
    cashflow: { ...cf, prev: pcf, comparedTo: isCurrent ? "same point last month" : "last month" },
    allocation: [...alloc.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value),
    netWorthSeries: series,
    inbox: { pending: pendingCount, items: pending },
    topCategories,
  });
});

// ── Accounts ──────────────────────────────────────────────────────────────
const ACCOUNT_TYPES = ["checking", "savings", "brokerage", "retirement", "cash", "credit_card", "loan", "property", "fixed_income", "other"] as const;

core.get("/accounts", (c) => {
  const accts = accountValues({ includeArchived: c.req.query("archived") === "1" });
  const since = daysAgo(90);
  const hist = db.prepare("SELECT account_id, date, value FROM snapshots WHERE date >= ? ORDER BY date").all(since) as { account_id: number; date: string; value: number }[];
  const byAcc = new Map<number, number[]>();
  for (const h of hist) {
    const arr = byAcc.get(h.account_id) ?? [];
    arr.push(h.value);
    byAcc.set(h.account_id, arr);
  }
  return c.json(
    accts.map((a) => {
      const series = byAcc.get(a.id) ?? [];
      const step = Math.max(1, Math.floor(series.length / 30));
      return { ...a, spark: series.filter((_, i) => i % step === 0 || i === series.length - 1) };
    }),
  );
});

const accountSchema = z.object({
  name: z.string().trim().min(1).max(60),
  institution: z.string().trim().max(60).optional().default(""),
  type: z.enum(ACCOUNT_TYPES),
  currency: zCurrency.default(config.baseCurrency),
  openingBalance: zCents.default(0),
  color: z.string().max(20).nullish(),
  // Credit cards: billing cycle & limit.
  statementDay: z.number().int().min(1).max(31).nullish(),
  dueDay: z.number().int().min(1).max(31).nullish(),
  creditLimit: zCents.min(0).nullish(),
});

core.post("/accounts", async (c) => {
  const a = await body(c, accountSchema);
  const balance = ["credit_card", "loan"].includes(a.type) ? -Math.abs(a.openingBalance) : a.openingBalance;
  const sort = (db.prepare("SELECT COALESCE(MAX(sort), 0) + 1 s FROM accounts").get() as { s: number }).s;
  const info = db
    .prepare("INSERT INTO accounts(name, institution, type, currency, opening_balance, color, sort, statement_day, due_day, credit_limit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(a.name, a.institution, a.type, a.currency, balance, a.color ?? null, sort, a.statementDay ?? null, a.dueDay ?? null, a.creditLimit ?? 0);
  // New currency? Fetch its FX rate now instead of counting it 1:1 until the next scheduled refresh.
  if (a.currency !== config.baseCurrency && !fxRates()[a.currency]) refreshPrices().catch(() => {});
  return c.json({ id: Number(info.lastInsertRowid) }, 201);
});

core.patch("/accounts/:id", async (c) => {
  const id = idParam(c);
  const a = await body(c, accountSchema.partial().extend({ archived: z.boolean().optional(), sort: z.number().int().optional() }));
  const fields: Record<string, unknown> = {};
  if (a.name !== undefined) fields.name = a.name;
  if (a.institution !== undefined) fields.institution = a.institution;
  if (a.type !== undefined) fields.type = a.type;
  if (a.color !== undefined) fields.color = a.color;
  if (a.archived !== undefined) fields.archived = a.archived ? 1 : 0;
  if (a.sort !== undefined) fields.sort = a.sort;
  if (a.statementDay !== undefined) fields.statement_day = a.statementDay;
  if (a.dueDay !== undefined) fields.due_day = a.dueDay;
  if (a.creditLimit !== undefined) fields.credit_limit = a.creditLimit ?? 0;
  const keys = Object.keys(fields);
  if (keys.length) db.prepare(`UPDATE accounts SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...fields, id });
  // Archived accounts are left out of net worth on every day, not just today.
  if (a.archived !== undefined) historyChanged();
  return c.json({ ok: true });
});

core.delete("/accounts/:id", (c) => {
  const id = idParam(c);
  const used = db.prepare("SELECT (SELECT COUNT(*) FROM transactions WHERE account_id = ?) + (SELECT COUNT(*) FROM trades WHERE account_id = ?) n").get(id, id) as { n: number };
  // Never silently destroy history: accounts with activity are archived instead.
  if (used.n) db.prepare("UPDATE accounts SET archived = 1 WHERE id = ?").run(id);
  else db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
  if (used.n) historyChanged();
  return c.json({ ok: true, archived: used.n > 0 });
});

/** Type in the real balance; we book the difference as an adjustment. */
core.post("/accounts/:id/reconcile", async (c) => {
  const id = idParam(c);
  const { balance, date } = await body(c, z.object({ balance: zCents, date: zDate.optional() }));
  const acct = accountValues({ includeArchived: true }).find((a) => a.id === id);
  if (!acct) throw new HttpError(404, "Account not found");
  const target = acct.isLiability ? -Math.abs(balance) : balance;
  // A past date compares with the balance on that day; later activity must not leak into the adjustment.
  const asOf = date && date < today() ? date : null;
  const before = asOf
    ? acct.opening_balance +
      (db.prepare("SELECT COALESCE(SUM(amount), 0) s FROM transactions WHERE account_id = ? AND date <= ?").get(id, asOf) as { s: number }).s +
      (replayTrades(undefined, asOf).cash.get(id) ?? 0)
    : acct.cashBalance;
  const diff = target - before;
  if (diff === 0) return c.json({ adjusted: 0 });
  db.prepare("INSERT INTO transactions(date, account_id, amount, merchant, note, kind, source) VALUES (?, ?, ?, 'Balance reconciliation', '', 'adjustment', 'manual')").run(
    date ?? today(),
    id,
    diff,
  );
  historyChanged(date);
  return c.json({ adjusted: diff });
});

// ── Net worth history ─────────────────────────────────────────────────────
core.get("/networth/history", (c) => {
  const rows = db
    .prepare("SELECT s.date, a.type, SUM(s.value) value FROM snapshots s JOIN accounts a ON a.id = s.account_id GROUP BY s.date, a.type ORDER BY s.date")
    .all() as { date: string; type: string; value: number }[];
  const byDate = new Map<string, { date: string; cash: number; investments: number; fixedIncome: number; retirement: number; other: number; liabilities: number; net: number }>();
  for (const r of rows) {
    const d = byDate.get(r.date) ?? { date: r.date, cash: 0, investments: 0, fixedIncome: 0, retirement: 0, other: 0, liabilities: 0, net: 0 };
    const k = LIQUID_TYPES.has(r.type)
      ? "cash"
      : r.type === "brokerage"
        ? "investments"
        : r.type === "fixed_income"
          ? "fixedIncome"
          : r.type === "retirement"
            ? "retirement"
            : r.type === "credit_card" || r.type === "loan"
              ? "liabilities"
              : "other";
    d[k] += r.value;
    d.net += r.value;
    byDate.set(r.date, d);
  }
  const all = [...byDate.values()];
  // Month-end table rows for the snapshot table.
  const monthly = all.filter((d, i) => i === all.length - 1 || all[i + 1].date.slice(0, 7) !== d.date.slice(0, 7));
  return c.json({ daily: all, monthly });
});

// ── Categories ────────────────────────────────────────────────────────────
core.get("/categories", (c) =>
  c.json(
    db
      .prepare(
        `SELECT k.*, (SELECT COUNT(*) FROM transactions t WHERE t.category_id = k.id AND t.date >= date('now', '-90 days')) uses
         FROM categories k WHERE archived = 0 ORDER BY sort, id`,
      )
      .all(),
  ),
);

const categorySchema = z.object({
  name: z.string().trim().min(1).max(40),
  group: z.string().trim().min(1).max(40).default("Other"),
  kind: z.enum(["expense", "income"]).default("expense"),
  icon: z.string().max(40).default("circle"),
  // Subcategory of another (top-level) category of the same kind; null = top level.
  parentId: z.number().int().positive().nullish(),
  // Expense category that is really investing (e.g. "Stocks") — counted as invested, not spent.
  investing: z.boolean().optional(),
});

/** One level only: the parent must be top-level, same kind, and not the category itself. */
function checkParent(parentId: number | null | undefined, kind: string | undefined, selfId?: number) {
  if (!parentId) return null;
  if (parentId === selfId) throw new HttpError(400, "A category can't be its own parent");
  const p = db.prepare("SELECT id, kind, parent_id FROM categories WHERE id = ? AND archived = 0").get(parentId) as { id: number; kind: string; parent_id: number | null } | undefined;
  if (!p) throw new HttpError(400, "Parent category not found");
  if (p.parent_id) throw new HttpError(400, "Subcategories can't have their own subcategories");
  if (kind && p.kind !== kind) throw new HttpError(400, "Parent must be the same kind (expense / income)");
  if (selfId && db.prepare("SELECT 1 FROM categories WHERE parent_id = ? AND archived = 0").get(selfId)) throw new HttpError(400, "This category has subcategories, so it must stay top-level");
  return parentId;
}

core.post("/categories", async (c) => {
  const k = await body(c, categorySchema);
  const parent = checkParent(k.parentId, k.kind);
  // Subcategories inherit the parent's group so lists stay together.
  const group = parent ? (db.prepare("SELECT group_name g FROM categories WHERE id = ?").get(parent) as { g: string }).g : k.group;
  const sort = (db.prepare("SELECT COALESCE(MAX(sort), 0) + 1 s FROM categories").get() as { s: number }).s;
  const info = db
    .prepare("INSERT INTO categories(name, group_name, kind, icon, sort, parent_id, investing) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(k.name, group, k.kind, k.icon, sort, parent, k.investing ? 1 : 0);
  return c.json({ id: Number(info.lastInsertRowid) }, 201);
});
core.patch("/categories/:id", async (c) => {
  const id = idParam(c);
  const k = await body(c, categorySchema.partial().extend({ group: z.string().trim().min(1).max(40).optional(), kind: z.enum(["expense", "income"]).optional(), icon: z.string().max(40).optional() }));
  const cur = db.prepare("SELECT kind FROM categories WHERE id = ?").get(id) as { kind: string } | undefined;
  if (!cur) throw new HttpError(404, "Category not found");
  const map: Record<string, unknown> = { name: k.name, group_name: k.group, kind: k.kind, icon: k.icon, investing: k.investing === undefined ? undefined : k.investing ? 1 : 0 };
  if (k.parentId !== undefined) map.parent_id = checkParent(k.parentId, k.kind ?? cur.kind, id);
  const keys = Object.keys(map).filter((x) => map[x] !== undefined);
  if (keys.length) db.prepare(`UPDATE categories SET ${keys.map((x) => `${x} = @${x}`).join(", ")} WHERE id = @id`).run({ ...Object.fromEntries(keys.map((x) => [x, map[x]])), id });
  return c.json({ ok: true });
});
core.delete("/categories/:id", (c) => {
  const id = idParam(c);
  // Archiving a parent archives its subcategories too (their transactions keep them).
  db.prepare("UPDATE categories SET archived = 1 WHERE id = ? OR parent_id = ?").run(id, id);
  return c.json({ ok: true });
});

// ── Transactions ──────────────────────────────────────────────────────────
core.get("/transactions", (c) => {
  const q = c.req.query();
  const where: string[] = [];
  const params: Record<string, unknown> = {};
  if (isMonth(q.month)) {
    const b = monthBounds(q.month);
    where.push("t.date BETWEEN @start AND @end");
    Object.assign(params, { start: b.start, end: b.end });
  }
  // Explicit range (e.g. a credit-card billing cycle) instead of a calendar month.
  if (!isMonth(q.month) && /^\d{4}-\d{2}-\d{2}$/.test(q.from ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(q.to ?? "")) {
    where.push("t.date BETWEEN @from AND @to");
    Object.assign(params, { from: q.from, to: q.to });
  }
  if (q.q) {
    where.push("(t.merchant LIKE @q OR t.note LIKE @q OR k.name LIKE @q OR kp.name LIKE @q)");
    params.q = `%${q.q}%`;
  }
  if (q.categoryId && Number.isInteger(Number(q.categoryId)) && Number(q.categoryId) > 0) {
    // A parent category includes its subcategories.
    where.push("(t.category_id = @cat OR t.category_id IN (SELECT id FROM categories WHERE parent_id = @cat))");
    params.cat = Number(q.categoryId);
  }
  if (q.accountId) {
    where.push("t.account_id = @acc");
    params.acc = Number(q.accountId);
  }
  if (q.kind && ["expense", "income", "transfer", "adjustment"].includes(q.kind)) {
    where.push("t.kind = @kind");
    params.kind = q.kind;
  }
  if (q.source && ["manual", "email", "csv", "statement", "system"].includes(q.source)) {
    where.push("t.source = @source");
    params.source = q.source;
  }
  // flow=1 hides investing (brokerage accounts, transfers into them, investing categories)
  // unless asked for; looking at a single account always shows everything on it.
  if (q.investing === "1") where.push(INVEST_ROW);
  else if (q.flow === "1" && !q.accountId) where.push(`NOT ${INVEST_ROW}`);
  if (q.uncategorized === "1") where.push("t.category_id IS NULL AND t.kind IN ('expense','income')");
  const sql = `SELECT t.*, a.name account_name, a.currency, a.institution, k.name category_name, kp.name category_parent,
      COALESCE(k.icon, kp.icon) category_icon,
      CASE WHEN t.transfer_id IS NOT NULL THEN (SELECT oa.name FROM transactions o JOIN accounts oa ON oa.id = o.account_id
        WHERE o.transfer_id = t.transfer_id AND o.id != t.id LIMIT 1) END counter_account
    FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories k ON k.id = t.category_id
    LEFT JOIN categories kp ON kp.id = k.parent_id
    ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY t.date DESC, t.id DESC LIMIT ${Math.min(Math.max(Math.trunc(Number(q.limit)) || 500, 1), 2000)}`;
  return c.json(db.prepare(sql).all(params));
});

const categoryName = (id: number | null | undefined) =>
  id ? ((db.prepare("SELECT name FROM categories WHERE id = ?").get(id) as { name: string } | undefined)?.name ?? "") : "";

const txSchema = z.object({
  date: zDate,
  accountId: z.number().int().positive(),
  amount: zCents.positive(), // always positive; `kind` decides the sign
  kind: z.enum(["expense", "income", "transfer"]),
  categoryId: z.number().int().positive().nullish(),
  merchant: z.string().trim().max(80).default(""),
  note: z.string().trim().max(500).default(""),
  toAccountId: z.number().int().positive().optional(),
  toAmount: zCents.positive().optional(), // for cross-currency transfers
  // One-sided transfer with money coming from / going to somewhere FinManager doesn't track.
  external: z.enum(["from", "to"]).optional(),
});

core.post("/transactions", async (c) => {
  const t = await body(c, txSchema);
  const ins = db.prepare("INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source, transfer_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?)");
  if (t.kind === "transfer" && t.external) {
    const tid = crypto.randomUUID();
    const amount = t.external === "from" ? t.amount : -t.amount; // from outside → money in
    const info = ins.run(t.date, t.accountId, amount, null, t.merchant || (amount > 0 ? "Deposit" : "Withdrawal"), t.note, "transfer", tid);
    historyChanged(t.date);
    return c.json({ ids: [Number(info.lastInsertRowid)] }, 201);
  }
  if (t.kind === "transfer") {
    if (!t.toAccountId || t.toAccountId === t.accountId) throw new HttpError(400, "Pick a different destination account");
    const tid = crypto.randomUUID();
    const label = t.merchant || "Transfer";
    const ids = db.transaction(() => [
      Number(ins.run(t.date, t.accountId, -t.amount, null, label, t.note, "transfer", tid).lastInsertRowid),
      Number(ins.run(t.date, t.toAccountId!, t.toAmount ?? t.amount, null, label, t.note, "transfer", tid).lastInsertRowid),
    ])();
    historyChanged(t.date);
    return c.json({ ids }, 201);
  }
  const amount = t.kind === "expense" ? -t.amount : t.amount;
  // No description typed → use the category's name, so the ledger reads "Groceries" rather than a blank row.
  const info = ins.run(t.date, t.accountId, amount, t.categoryId ?? null, t.merchant || categoryName(t.categoryId), t.note, t.kind, null);
  if (t.categoryId && t.merchant) learnMerchant(t.merchant, t.categoryId);
  historyChanged(t.date);
  return c.json({ ids: [Number(info.lastInsertRowid)] }, 201);
});

core.patch("/transactions/:id", async (c) => {
  const id = idParam(c);
  const p = await body(
    c,
    z.object({
      date: zDate.optional(),
      categoryId: z.number().int().positive().nullable().optional(),
      merchant: z.string().trim().max(80).optional(),
      note: z.string().trim().max(500).optional(),
      amount: zCents.optional(), // signed
      accountId: z.number().int().positive().optional(),
    }),
  );
  const cur = db.prepare("SELECT * FROM transactions WHERE id = ?").get(id) as { date: string; merchant: string; kind: string; category_id: number | null; transfer_id: string | null } | undefined;
  if (!cur) throw new HttpError(404, "Transaction not found");
  // A transfer has two legs; changing one side's amount/account would unbalance it.
  if (cur.kind === "transfer" && (p.amount !== undefined || p.accountId !== undefined)) throw new HttpError(400, "Delete and re-create a transfer to change its amount or accounts");
  // Kind is kept as-is: a positive "expense" is a refund and should reduce that category's spend, not count as income.
  // Clearing the description falls back to the category's name, as when adding.
  const merchant = p.merchant === "" && cur.kind !== "transfer" ? categoryName(p.categoryId !== undefined ? p.categoryId : cur.category_id) : p.merchant;
  const map: Record<string, unknown> = { date: p.date, category_id: p.categoryId, merchant, note: p.note, amount: p.amount, account_id: p.accountId };
  const keys = Object.keys(map).filter((k) => map[k] !== undefined);
  db.transaction(() => {
    if (keys.length) db.prepare(`UPDATE transactions SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...Object.fromEntries(keys.map((k) => [k, map[k]])), id });
    // Both legs of a transfer move together, or the two accounts would disagree about when it happened.
    if (p.date && cur.transfer_id) db.prepare("UPDATE transactions SET date = ? WHERE transfer_id = ?").run(p.date, cur.transfer_id);
  })();
  if (p.categoryId && (p.merchant || (p.merchant === undefined && cur.merchant))) learnMerchant(p.merchant || cur.merchant, p.categoryId);
  // Moving a row to another day, account or amount changes every balance from the earlier of the two dates.
  if (p.date !== undefined || p.amount !== undefined || p.accountId !== undefined) historyChanged(cur.date, p.date);
  return c.json({ ok: true });
});

/**
 * Turn an expense / income into a transfer with another account — e.g. a 20k "expense" that was really
 * money moved into your T-bills account. The row keeps its date, text and import id (so re-imports
 * still skip it); a matching row is added on the other account.
 */
core.post("/transactions/:id/to-transfer", async (c) => {
  const id = idParam(c);
  const p = await body(c, z.object({ toAccountId: z.number().int().positive(), toAmount: zCents.positive().optional() }));
  const cur = db.prepare("SELECT t.*, a.currency FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?").get(id) as
    | { id: number; date: string; account_id: number; amount: number; merchant: string; note: string; kind: string; transfer_id: string | null; currency: string }
    | undefined;
  if (!cur) throw new HttpError(404, "Transaction not found");
  if (cur.kind !== "expense" && cur.kind !== "income") throw new HttpError(400, "Only expenses and income can be turned into a transfer");
  if (p.toAccountId === cur.account_id) throw new HttpError(400, "Pick a different account");
  const other = db.prepare("SELECT id, currency FROM accounts WHERE id = ?").get(p.toAccountId) as { id: number; currency: string } | undefined;
  if (!other) throw new HttpError(400, "Account not found");
  // Same currency: mirror the amount. Different: use what the user says arrived, else today's FX.
  const fx = fxRates();
  const mirrored = other.currency === cur.currency ? Math.abs(cur.amount) : Math.round(Math.abs(toBase(cur.amount, cur.currency, fx)) / (fx[other.currency] ?? 1));
  const otherAmount = (p.toAmount ?? mirrored) * (cur.amount < 0 ? 1 : -1);
  const tid = crypto.randomUUID();
  db.transaction(() => {
    db.prepare("UPDATE transactions SET kind = 'transfer', category_id = NULL, transfer_id = ? WHERE id = ?").run(tid, id);
    db.prepare("INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source, transfer_id) VALUES (?, ?, ?, NULL, ?, ?, 'transfer', 'manual', ?)").run(
      cur.date,
      other.id,
      otherAmount,
      cur.merchant || "Transfer",
      cur.note,
      tid,
    );
  })();
  historyChanged(cur.date);
  return c.json({ ok: true });
});

core.delete("/transactions/:id", (c) => {
  const id = idParam(c);
  const row = db.prepare("SELECT * FROM transactions WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  if (!row) throw new HttpError(404, "Transaction not found");
  const rows = row.transfer_id ? (db.prepare("SELECT * FROM transactions WHERE transfer_id = ?").all(row.transfer_id) as Record<string, unknown>[]) : [row];
  db.transaction(() => {
    for (const r of rows) db.prepare("DELETE FROM transactions WHERE id = ?").run(r.id);
  })();
  historyChanged(...rows.map((r) => r.date as string));
  return c.json({ deleted: rows }); // returned so the client can offer Undo
});

/** Re-insert rows previously returned by DELETE (Undo). */
core.post("/transactions/restore", async (c) => {
  const row = z.object({
    id: z.number().int().positive(),
    date: zDate,
    account_id: z.number().int().positive(),
    amount: z.number().int().safe(),
    category_id: z.number().int().positive().nullable(),
    merchant: z.string().max(200),
    note: z.string().max(1000),
    kind: z.enum(["expense", "income", "transfer", "adjustment"]),
    source: z.enum(["manual", "email", "csv", "statement", "system"]),
    transfer_id: z.string().max(100).nullable(),
    created_at: z.string().max(40),
    // Kept so CPF / T-bill / import bookkeeping still recognises the row (no double booking after Undo).
    import_batch: z.string().max(100).nullable().default(null),
    external_id: z.string().max(300).nullable().default(null),
  });
  const { rows } = await body(c, z.object({ rows: z.array(row).max(10) }));
  const ins = db.prepare(
    `INSERT INTO transactions(id, date, account_id, amount, category_id, merchant, note, kind, source, transfer_id, created_at, import_batch, external_id)
     VALUES (@id, @date, @account_id, @amount, @category_id, @merchant, @note, @kind, @source, @transfer_id, @created_at,
       (SELECT id FROM import_batches WHERE id = @import_batch), @external_id)`,
  );
  db.transaction(() => {
    for (const r of rows) ins.run(r);
  })();
  historyChanged(...rows.map((r) => r.date));
  return c.json({ ok: true });
});

core.get("/merchants", (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const rows = db
    .prepare(
      `SELECT merchant, category_id, COUNT(*) n, MAX(date) last,
        (SELECT amount FROM transactions t2 WHERE t2.merchant = t.merchant ORDER BY date DESC LIMIT 1) last_amount,
        (SELECT account_id FROM transactions t2 WHERE t2.merchant = t.merchant ORDER BY date DESC LIMIT 1) last_account
       FROM transactions t WHERE merchant != '' AND kind IN ('expense','income') AND merchant LIKE ?
       GROUP BY merchant ORDER BY n DESC, last DESC LIMIT 8`,
    )
    .all(`%${q}%`);
  return c.json(rows);
});

// ── Spending analytics (powers Monthly / Yearly views and the "where it went" pies) ──
/** Per-day income & spending (base cents) for a month — powers the cash-flow calendar. */
/**
 * Which income/expense rows to analyse. Everyday cash flow by default (investing excluded);
 * `?accountId=` scopes to one account and shows all of its income & spending.
 */
function flowScope(accountId: string | undefined) {
  const acc = Number(accountId);
  if (!(Number.isInteger(acc) && acc > 0)) return { sql: FLOW_ROW, acc: undefined, accountType: null as string | null };
  const row = db.prepare("SELECT type FROM accounts WHERE id = ?").get(acc) as { type: string } | undefined;
  const isBroker = row?.type === "brokerage";
  return { sql: isBroker ? "t.kind IN ('income','expense','transfer') AND t.account_id = @acc" : "t.kind IN ('income','expense') AND t.account_id = @acc", acc, accountType: row?.type ?? null };
}

core.get("/analytics/daily", (c) => {
  const month = monthParam(c.req.query("month"));
  const { start, end } = monthBounds(month);
  const scope = flowScope(c.req.query("accountId"));
  const fxOn = fxHistory();
  const rows = db
    .prepare(
      `SELECT t.date, t.kind, t.amount, a.currency FROM transactions t JOIN accounts a ON a.id = t.account_id
       WHERE t.date BETWEEN @start AND @end AND ${scope.sql}`,
    )
    .all({ start, end, acc: scope.acc }) as { date: string; kind: string; amount: number; currency: string }[];
  const days = new Map<string, { date: string; income: number; spent: number; count: number }>();
  for (const r of rows) {
    const d = days.get(r.date) ?? { date: r.date, income: 0, spent: 0, count: 0 };
    const v = Math.round(r.amount * fxOn(r.currency, r.date));
    if (r.kind === "income" || (r.kind === "transfer" && v >= 0)) d.income += v;
    else d.spent += -v;
    d.count++;
    days.set(r.date, d);
  }
  return c.json({ month, days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) });
});

/**
 * Monthly income & spending by category. `spend` / `earn` roll subcategories up into their parent
 * (what the charts show); `spendSub` / `earnSub` keep the leaf categories for drill-down.
 */
core.get("/analytics/monthly", (c) => {
  const fxOn = fxHistory();
  const scope = flowScope(c.req.query("accountId"));
  // `?day=N` counts only days 1–N of every month — for fair "so far this month vs the same point
  // in earlier months" comparisons while a month is still in progress.
  const dayQ = Number(c.req.query("day"));
  const upToDay = Number.isInteger(dayQ) && dayQ >= 1 && dayQ < 31 ? dayQ : null;
  const dayFilter = upToDay ? " AND CAST(substr(t.date, 9, 2) AS INTEGER) <= @day" : "";
  const rows = db
    .prepare(
      `SELECT substr(t.date, 1, 7) month, t.date day, t.kind, t.category_id, k.parent_id,
         CASE WHEN t.kind = 'transfer' AND t.amount >= 0 THEN 'in' WHEN t.kind = 'transfer' THEN 'out' ELSE '' END dir,
         SUM(t.amount) total, a.currency
       FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories k ON k.id = t.category_id
       WHERE ${scope.sql}${dayFilter} GROUP BY t.date, t.kind, dir, t.category_id, a.currency ORDER BY t.date`,
    )
    .all({ acc: scope.acc, day: upToDay ?? undefined }) as { month: string; day: string; kind: string; category_id: number | null; parent_id: number | null; dir: string; total: number; currency: string }[];
  type M = { month: string; income: number; spent: number; spend: Record<string, number>; earn: Record<string, number>; spendSub: Record<string, number>; earnSub: Record<string, number> };
  const months = new Map<string, M>();
  const allTime = new Map<string, number>();
  const add = (o: Record<string, number>, k: string, v: number) => (o[k] = (o[k] ?? 0) + v);
  for (const r of rows) {
    const m = months.get(r.month) ?? { month: r.month, income: 0, spent: 0, spend: {}, earn: {}, spendSub: {}, earnSub: {} };
    const v = Math.round(r.total * fxOn(r.currency, r.day)); // at that day's rate
    const isIn = r.kind === "income" || (r.kind === "transfer" && r.dir === "in");
    const leaf = r.kind === "transfer" ? (r.dir === "in" ? "transfer_in" : "transfer_out") : String(r.category_id ?? "none");
    const key = r.kind === "transfer" ? leaf : r.parent_id ? String(r.parent_id) : leaf;
    if (isIn) {
      m.income += v;
      add(m.earn, key, v);
      add(m.earnSub, leaf, v);
    } else {
      m.spent -= v; // refunds (positive expense rows) reduce spend
      add(m.spend, key, -v);
      add(m.spendSub, leaf, -v);
      allTime.set(key, (allTime.get(key) ?? 0) - v);
    }
    months.set(r.month, m);
  }
  // Stable colour slots: the 7 biggest spending categories of all time get slots 1–7, the rest fold into "Other" (8).
  const ranked = [...allTime.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const cats = db.prepare("SELECT id, name, icon, group_name, kind, parent_id FROM categories").all() as { id: number; name: string; icon: string; group_name: string; kind: string; parent_id: number | null }[];
  const extraCats =
    scope.accountType === "brokerage"
      ? [
          { id: "transfer_in", name: "Deposits", icon: "arrow-down-left", group: "Transfers", kind: "income", parent: null, slot: 3 },
          { id: "transfer_out", name: "Withdrawals", icon: "arrow-up-right", group: "Transfers", kind: "expense", parent: null, slot: ranked.indexOf("transfer_out") },
        ]
      : [];
  const categories = [
    ...cats.map((k) => ({ id: String(k.id), name: k.name, icon: k.icon, group: k.group_name, kind: k.kind, parent: k.parent_id ? String(k.parent_id) : null, slot: ranked.indexOf(String(k.id)) })),
    { id: "none", name: "Uncategorized", icon: "circle", group: "Other", kind: "expense", parent: null, slot: ranked.indexOf("none") },
    ...extraCats,
  ].map((k) => ({ ...k, slot: k.id === "transfer_in" ? 3 : k.slot >= 0 && k.slot < 7 ? k.slot + 1 : 8 }));
  // Everyday view: how much of each month's savings went into investments.
  if (!scope.acc)
    for (const m of months.values()) {
      const b = monthBounds(m.month);
      const end = upToDay && upToDay < b.days ? `${m.month}-${String(upToDay).padStart(2, "0")}` : b.end;
      (m as M & { invested?: number }).invested = investedBetween(b.start, end);
    }
  // Month-end bank/cash balances (or the scoped account's balance) for the Cashflow → Monthly line chart.
  const balRows = scope.acc
    ? (db.prepare("SELECT date, value FROM snapshots WHERE account_id = ? ORDER BY date").all(scope.acc) as { date: string; value: number }[])
    : (db
        .prepare("SELECT s.date, SUM(s.value) value FROM snapshots s JOIN accounts a ON a.id = s.account_id WHERE a.type IN ('checking','savings','cash') GROUP BY s.date ORDER BY s.date")
        .all() as { date: string; value: number }[]);
  const balances = balRows.filter((d, i) => i === balRows.length - 1 || balRows[i + 1].date.slice(0, 7) !== d.date.slice(0, 7)).map((d) => ({ month: d.date.slice(0, 7), balance: d.value }));
  // Where the ledger starts (any kind of row, e.g. an opening deposit or reconciliation), so years without
  // income or spending can still be browsed.
  const first = (
    scope.acc
      ? db.prepare("SELECT MIN(date) d FROM transactions WHERE account_id = ?").get(scope.acc)
      : db.prepare("SELECT MIN(t.date) d FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE a.archived = 0").get()
  ) as { d: string | null };
  return c.json({ months: [...months.values()], categories, balances, firstMonth: first.d?.slice(0, 7) ?? null });
});
