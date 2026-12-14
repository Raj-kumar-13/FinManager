import { Hono } from "hono";
import { z } from "zod";
import { db, getSetting } from "../db.js";
import { config } from "../config.js";
import { accountValues, computeHoldings, fxRates, securitiesMap, toBase, today } from "../services/ledger.js";
import { rebuildHistoryFromMarket, scheduleRebuild } from "../services/history.js";
import { lookupSecurity, refreshPrices } from "../services/prices.js";
import { HttpError } from "../services/inbox.js";
import { takeSnapshot } from "../services/snapshots.js";
import { body, idParam, zCurrency, zDate } from "./util.js";

export const portfolio = new Hono();


const ASSET_CLASSES = ["equity", "etf", "bond", "reit", "crypto", "commodity", "cash", "other"] as const;

portfolio.get("/portfolio", (c) => {
  const fx = fxRates();
  const secs = securitiesMap();
  const accounts = new Map(
    (db.prepare("SELECT id, name, institution, currency FROM accounts").all() as { id: number; name: string; institution: string; currency: string }[]).map((a) => [a.id, a]),
  );
  const all = computeHoldings();
  // Shares bought today: their "today" change runs from the price paid, not yesterday's close.
  const todays = new Map(
    (db.prepare("SELECT account_id || ':' || symbol k, SUM(quantity) q, SUM(quantity * price + fees) c FROM trades WHERE type = 'buy' AND date = ? GROUP BY k").all(today()) as {
      k: string;
      q: number;
      c: number;
    }[]).map((r) => [r.k, r]),
  );
  let value = 0,
    cost = 0,
    day = 0,
    realized = 0,
    dividends = 0;
  const holdings = all
    .filter((h) => h.quantity > 0)
    .map((h) => {
      const s = secs.get(h.symbol);
      const cur = s?.currency ?? config.baseCurrency;
      const price = s?.price ?? h.avgCost;
      const valueBase = toBase(Math.round(h.quantity * price * 100), cur, fx);
      const costBase = h.costBase; // at each purchase's exchange rate
      const bought = todays.get(`${h.accountId}:${h.symbol}`);
      const boughtQ = Math.min(h.quantity, bought?.q ?? 0);
      const heldQ = h.quantity - boughtQ;
      const dayNative = (s?.prev_close ? heldQ * (price - s.prev_close) : 0) + (boughtQ ? boughtQ * price - (bought!.c * boughtQ) / bought!.q : 0);
      const dayChangeBase = toBase(Math.round(dayNative * 100), cur, fx);
      value += valueBase;
      cost += costBase;
      day += dayChangeBase;
      const acct = accounts.get(h.accountId);
      return {
        accountId: h.accountId,
        accountName: acct?.name ?? "?",
        institution: acct?.institution ?? "",
        symbol: h.symbol,
        name: s?.name ?? h.symbol,
        assetClass: s?.asset_class ?? "equity",
        region: s?.region ?? "",
        sector: s?.sector ?? "",
        currency: cur,
        quantity: h.quantity,
        avgCost: h.avgCost,
        price,
        prevClose: s?.prev_close ?? null,
        priceAt: s?.price_at ?? null,
        manualPrice: !!s?.manual_price,
        valueBase,
        costBase,
        plBase: valueBase - costBase,
        plPct: costBase ? (valueBase - costBase) / costBase : 0,
        dayChangeBase,
        dividendsBase: h.dividendsBase,
        realizedBase: h.realizedBase,
        weight: 0,
      };
    });
  for (const h of all) {
    realized += h.realizedBase;
    dividends += h.dividendsBase;
  }
  for (const h of holdings) h.weight = value ? h.valueBase / value : 0;
  holdings.sort((a, b) => b.valueBase - a.valueBase);

  const history = db.prepare("SELECT date, value, cost FROM portfolio_snapshots ORDER BY date").all();

  // Per investment app: what went in vs what it's worth now.
  const holdingsAgg = new Map<number, { unrealized: number; realized: number; dividends: number }>();
  for (const h of all) {
    const cur = secs.get(h.symbol)?.currency ?? config.baseCurrency;
    const s = secs.get(h.symbol);
    const agg = holdingsAgg.get(h.accountId) ?? { unrealized: 0, realized: 0, dividends: 0 };
    if (h.quantity > 0) agg.unrealized += toBase(Math.round(h.quantity * (s?.price ?? h.avgCost) * 100), cur, fx) - h.costBase;
    agg.realized += h.realizedBase;
    agg.dividends += h.dividendsBase;
    holdingsAgg.set(h.accountId, agg);
  }
  // Brokerage accounts (and any account with trades). T-bills & deposits are shown separately, not here.
  const apps = accountValues()
    .filter((a) => a.isInvestment)
    .map((a) => {
      const profit = a.valueBase - a.netDeposits;
      const g = holdingsAgg.get(a.id) ?? { unrealized: 0, realized: 0, dividends: 0 };
      return {
        accountId: a.id,
        name: a.name,
        institution: a.institution,
        currency: a.currency,
        color: a.color,
        deposits: a.netDeposits,
        cash: a.valueBase - a.holdingsValue,
        cashNative: a.cashBalance, // in the account's own currency
        holdings: a.holdingsValue,
        value: a.valueBase,
        profit,
        profitPct: a.netDeposits > 0 ? profit / a.netDeposits : null,
        ...g,
        other: profit - g.unrealized - g.realized - g.dividends,
      };
    });
  const totals = apps.reduce(
    (t, a) => ({ deposits: t.deposits + a.deposits, cash: t.cash + a.cash, value: t.value + a.value, profit: t.profit + a.profit, unrealized: t.unrealized + a.unrealized, realized: t.realized + a.realized, dividends: t.dividends + a.dividends, other: t.other + a.other }),
    { deposits: 0, cash: 0, value: 0, profit: 0, unrealized: 0, realized: 0, dividends: 0, other: 0 },
  );
  return c.json({
    apps,
    totals: { ...totals, profitPct: totals.deposits > 0 ? totals.profit / totals.deposits : null },
    baseCurrency: config.baseCurrency,
    fx,
    pricesUpdatedAt: getSetting<string | null>("pricesUpdatedAt", null),
    lastRefresh: getSetting("lastPriceRefresh", null),
    summary: { value, cost, pl: value - cost, plPct: cost ? (value - cost) / cost : 0, dayChange: day, dayChangePct: value - day ? day / (value - day) : 0, realized, dividends },
    holdings,
    history,
  });
});

portfolio.get("/trades", (c) => {
  const symbol = c.req.query("symbol");
  const accountId = c.req.query("accountId");
  const rows = db
    .prepare(
      `SELECT t.*, a.name account_name, s.currency FROM trades t JOIN accounts a ON a.id = t.account_id JOIN securities s ON s.symbol = t.symbol
       WHERE (@symbol IS NULL OR t.symbol = @symbol) AND (@acc IS NULL OR t.account_id = @acc) ORDER BY t.date DESC, t.id DESC LIMIT 500`,
    )
    .all({ symbol: symbol ?? null, acc: accountId ? Number(accountId) : null });
  return c.json(rows);
});

const tradeSchema = z.object({
  date: zDate,
  accountId: z.number().int().positive(),
  symbol: z.string().trim().min(1).max(20).transform((s) => s.toUpperCase()),
  type: z.enum(["buy", "sell", "dividend"]),
  quantity: z.number().nonnegative().default(0),
  price: z.number().nonnegative(), // per-share for buy/sell; total cash for dividend
  fees: z.number().nonnegative().default(0),
  note: z.string().max(200).default(""),
  // Only needed when the symbol is new and can't be looked up online.
  name: z.string().max(80).optional(),
  currency: zCurrency.optional(),
  assetClass: z.enum(ASSET_CLASSES).optional(),
});

type TradeInput = z.infer<typeof tradeSchema>;

/** Replay a position with `t` in place (replacing trade `skipId` when editing): a backdated sell must not oversell. */
function checkNoOversell(t: TradeInput, skipId?: number) {
  const hist = db
    .prepare("SELECT date, type, quantity FROM trades WHERE account_id = ? AND symbol = ? AND type != 'dividend' AND id != ? ORDER BY date, id")
    .all(t.accountId, t.symbol, skipId ?? -1) as { date: string; type: string; quantity: number }[];
  const mine = t.type === "dividend" ? [] : [{ date: t.date, type: t.type, quantity: t.quantity }];
  const seq = [...hist.filter((x) => x.date <= t.date), ...mine, ...hist.filter((x) => x.date > t.date)];
  let held = 0;
  for (const x of seq) {
    held += x.type === "buy" ? x.quantity : -x.quantity;
    if (held < -1e-9) throw new HttpError(400, `That would sell more ${t.symbol} than you held on ${x.date}`);
  }
}

/** Make sure the security exists (looked up online, else from what the user provided). */
async function ensureSecurity(t: TradeInput) {
  const exists = db.prepare("SELECT 1 FROM securities WHERE symbol = ?").get(t.symbol);
  if (!exists) {
    let name = t.name ?? "",
      currency = t.currency,
      price: number | null = null,
      prev: number | null = null;
    try {
      const q = await lookupSecurity(t.symbol);
      name ||= q.name ?? "";
      currency ??= q.currency ?? undefined;
      price = q.price;
      prev = q.prevClose;
    } catch {
      /* offline or unknown symbol — fall back to what the user provided */
    }
    if (!currency) throw new HttpError(400, `Couldn't look up ${t.symbol}. Provide its currency to add it manually.`);
    db.prepare("INSERT INTO securities(symbol, name, asset_class, currency, price, prev_close, price_at, manual_price) VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?)").run(
      t.symbol,
      name,
      t.assetClass ?? ("equity"),
      currency.toUpperCase(),
      // A dividend's `price` is the total cash received, not a share price: leave it unpriced (valued at cost).
      price ?? (t.type === "dividend" ? null : t.price),
      prev,
      price == null ? 1 : 0,
    );
  }
}

function checkTrade(t: TradeInput) {
  if (t.type !== "dividend" && t.quantity <= 0) throw new HttpError(400, "Quantity must be greater than 0");
  if (!db.prepare("SELECT 1 FROM accounts WHERE id = ?").get(t.accountId)) throw new HttpError(400, "Unknown account");
}

portfolio.post("/trades", async (c) => {
  const t = await body(c, tradeSchema);
  checkTrade(t);
  await ensureSecurity(t);
  if (t.type === "sell") checkNoOversell(t);
  const info = db
    .prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(t.date, t.accountId, t.symbol, t.type, t.quantity, t.price, t.fees, t.note);
  takeSnapshot();
  scheduleRebuild(t.date);
  return c.json({ id: Number(info.lastInsertRowid) }, 201);
});

/** Fix a trade (e.g. an import got the price wrong). Cost basis and history are recalculated. */
portfolio.patch("/trades/:id", async (c) => {
  const id = idParam(c);
  const old = db.prepare("SELECT date, account_id, symbol FROM trades WHERE id = ?").get(id) as { date: string; account_id: number; symbol: string } | undefined;
  if (!old) throw new HttpError(404, "Trade not found");
  const t = await body(c, tradeSchema);
  checkTrade(t);
  await ensureSecurity(t);
  // The edited trade, and the position it left (if account/symbol changed), must both stay valid.
  checkNoOversell(t, id);
  if (old.account_id !== t.accountId || old.symbol !== t.symbol) {
    const others = db.prepare("SELECT date, type, quantity FROM trades WHERE account_id = ? AND symbol = ? AND type != 'dividend' AND id != ? ORDER BY date, id").all(old.account_id, old.symbol, id) as { date: string; type: string; quantity: number }[];
    let held = 0;
    for (const x of others) {
      held += x.type === "buy" ? x.quantity : -x.quantity;
      if (held < -1e-9) throw new HttpError(400, `Moving this trade would leave ${old.symbol} oversold on ${x.date}`);
    }
  }
  db.prepare("UPDATE trades SET date = ?, account_id = ?, symbol = ?, type = ?, quantity = ?, price = ?, fees = ?, note = ? WHERE id = ?").run(
    t.date,
    t.accountId,
    t.symbol,
    t.type,
    t.type === "dividend" ? 0 : t.quantity,
    t.price,
    t.fees,
    t.note,
    id,
  );
  takeSnapshot();
  scheduleRebuild(old.date < t.date ? old.date : t.date);
  return c.json({ ok: true });
});

portfolio.delete("/trades/:id", (c) => {
  const id = idParam(c);
  const row = db.prepare("SELECT date, account_id, symbol, type FROM trades WHERE id = ?").get(id) as { date: string; account_id: number; symbol: string; type: string } | undefined;
  // Removing a buy mustn't leave a later sale selling shares you no longer had.
  if (row?.type === "buy") {
    const rest = db
      .prepare("SELECT date, type, quantity FROM trades WHERE account_id = ? AND symbol = ? AND type != 'dividend' AND id != ? ORDER BY date, id")
      .all(row.account_id, row.symbol, id) as { date: string; type: string; quantity: number }[];
    let held = 0;
    for (const x of rest) {
      held += x.type === "buy" ? x.quantity : -x.quantity;
      if (held < -1e-9) throw new HttpError(400, `Delete the ${row.symbol} sale on ${x.date} first — it sells shares this buy provided`);
    }
  }
  db.prepare("DELETE FROM trades WHERE id = ?").run(id);
  if (row) scheduleRebuild(row.date);
  takeSnapshot();
  return c.json({ ok: true });
});

portfolio.get("/securities/lookup", async (c) => {
  const symbol = (c.req.query("symbol") ?? "").trim().toUpperCase();
  if (!symbol) throw new HttpError(400, "symbol is required");
  const local = db.prepare("SELECT * FROM securities WHERE symbol = ?").get(symbol);
  if (local) return c.json({ source: "local", ...(local as object) });
  try {
    const q = await lookupSecurity(symbol);
    return c.json({ source: "online", symbol, name: q.name, currency: q.currency, price: q.price });
  } catch (e) {
    throw new HttpError(404, (e as Error).message);
  }
});

portfolio.patch("/securities/:symbol", async (c) => {
  const symbol = c.req.param("symbol").toUpperCase();
  const p = await body(
    c,
    z.object({
      name: z.string().max(80).optional(),
      assetClass: z.enum(ASSET_CLASSES).optional(),
      region: z.string().max(40).optional(),
      sector: z.string().max(40).optional(),
      price: z.number().positive().optional(), // setting a price switches to manual pricing
      manualPrice: z.boolean().optional(),
    }),
  );
  const map: Record<string, unknown> = { name: p.name, asset_class: p.assetClass, region: p.region, sector: p.sector };
  if (p.price !== undefined) Object.assign(map, { price: p.price, manual_price: 1, price_at: new Date().toISOString() });
  if (p.manualPrice !== undefined) map.manual_price = p.manualPrice ? 1 : 0;
  const keys = Object.keys(map).filter((k) => map[k] !== undefined);
  if (keys.length) db.prepare(`UPDATE securities SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE symbol = @symbol`).run({ ...Object.fromEntries(keys.map((k) => [k, map[k]])), symbol });
  takeSnapshot();
  return c.json({ ok: true });
});

portfolio.post("/prices/refresh", async (c) => {
  const r = await refreshPrices();
  takeSnapshot();
  return c.json(r);
});

/** Daily P&L series: pnl = Δvalue − Δdeposits; ret = time-weighted daily return. */
portfolio.get("/portfolio/performance", (c) => {
  const rows = db.prepare("SELECT date, value, cost FROM portfolio_snapshots ORDER BY date").all() as { date: string; value: number; cost: number }[];
  const out: { date: string; value: number; deposits: number; pnl: number; ret: number | null }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const p = rows[i - 1],
      r = rows[i];
    const flow = r.cost - p.cost;
    const pnl = r.value - p.value - flow;
    const base = p.value + flow; // deposits assumed at start of day
    out.push({ date: r.date, value: r.value, deposits: r.cost, pnl, ret: base > 0 ? pnl / base : null });
  }
  return c.json({ days: out, rebuiltAt: getSetting<string | null>("historyRebuiltAt", null) });
});

portfolio.post("/portfolio/rebuild-history", async (c) => c.json(await rebuildHistoryFromMarket()));
