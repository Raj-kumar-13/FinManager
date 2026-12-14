import { db, setSetting } from "../db.js";
import { config } from "../config.js";
import { fxRates, localDate } from "./ledger.js";
import { accruedOn, type Placement } from "./placements.js";

/**
 * Rebuilds daily snapshots (per account) and portfolio snapshots by replaying
 * every transaction and trade day by day, valuing holdings with a price series.
 *
 * Portfolio snapshot semantics: value = total value of investment accounts
 * (cash + holdings), cost = net deposits into them. Daily P&L is therefore
 * Δvalue − Δdeposits, which is what the performance calendar shows.
 */
export type PriceAt = (symbol: string, dayIndex: number) => number | null;
export type FxAt = (currency: string, dayIndex: number) => number;

interface Acct {
  id: number;
  type: string;
  currency: string;
  opening_balance: number;
  created: string;
}

export function dateRange(start: string, end: string) {
  const days: string[] = [];
  const d = new Date(`${start}T12:00:00`);
  const stop = new Date(`${end}T12:00:00`);
  for (; d <= stop; d.setDate(d.getDate() + 1)) days.push(localDate(d));
  return days;
}

export function historyStart() {
  const row = db
    // Accounts count from when they were created: their opening balance is part of history from then on.
    .prepare(
      "SELECT MIN(d) d FROM (SELECT MIN(date) d FROM transactions UNION ALL SELECT MIN(date) FROM trades UNION ALL SELECT MIN(date(created_at)) FROM accounts WHERE archived = 0)",
    )
    .get() as { d: string | null };
  return row.d;
}

export function replayHistory(days: string[], priceAt: PriceAt, fxAt: FxAt) {
  if (!days.length) return;
  // Archived accounts are left out of net worth everywhere (balance sheet, live snapshots), so here too.
  const accounts = db.prepare("SELECT id, type, currency, opening_balance, date(created_at) created FROM accounts WHERE archived = 0").all() as Acct[];
  const txs = db.prepare("SELECT date, account_id, amount, kind FROM transactions WHERE date >= ? ORDER BY date").all(days[0]) as {
    date: string;
    account_id: number;
    amount: number;
    kind: string;
  }[];
  const trades = db
    .prepare("SELECT t.date, t.account_id, t.symbol, t.type, t.quantity, t.price, t.fees, s.currency FROM trades t JOIN securities s ON s.symbol = t.symbol WHERE t.date >= ? ORDER BY t.date, t.id")
    .all(days[0]) as { date: string; account_id: number; symbol: string; type: string; quantity: number; price: number; fees: number; currency: string }[];
  const secCur = new Map((db.prepare("SELECT symbol, currency FROM securities").all() as { symbol: string; currency: string }[]).map((s) => [s.symbol, s.currency]));
  const investIds = new Set([...accounts.filter((a) => a.type === "brokerage").map((a) => a.id), ...trades.map((t) => t.account_id)]);
  const placements = db.prepare("SELECT * FROM placements WHERE tracking_only = 0").all() as Placement[];

  const cash = new Map(accounts.map((a) => [a.id, a.opening_balance])); // native cents
  const deposits = new Map(accounts.map((a) => [a.id, a.opening_balance])); // native cents
  const traded = new Set<number>(); // accounts with any trade so far
  const acctCur = new Map(accounts.map((a) => [a.id, a.currency]));
  const qty = new Map<string, number>(); // "acct:symbol" → shares
  const cost = new Map<string, number>(); // "acct:symbol" → cost basis, security currency
  let ti = 0,
    tri = 0;

  const snap = db.prepare("INSERT OR REPLACE INTO snapshots(date, account_id, value) VALUES (?, ?, ?)");
  const psnap = db.prepare("INSERT OR REPLACE INTO portfolio_snapshots(date, value, cost) VALUES (?, ?, ?)");
  db.transaction(() => {
    db.prepare("DELETE FROM snapshots WHERE date >= ?").run(days[0]);
    db.prepare("DELETE FROM portfolio_snapshots WHERE date >= ?").run(days[0]);
    days.forEach((day, i) => {
      while (ti < txs.length && txs[ti].date <= day) {
        const t = txs[ti++];
        cash.set(t.account_id, (cash.get(t.account_id) ?? 0) + t.amount);
        if (t.kind === "transfer") deposits.set(t.account_id, (deposits.get(t.account_id) ?? 0) + t.amount);
      }
      while (tri < trades.length && trades[tri].date <= day) {
        const t = trades[tri++];
        const k = `${t.account_id}:${t.symbol}`;
        const q = qty.get(k) ?? 0,
          c = cost.get(k) ?? 0;
        let flow = 0;
        if (t.type === "buy") {
          qty.set(k, q + t.quantity);
          cost.set(k, c + t.quantity * t.price + t.fees);
          flow = -(t.quantity * t.price + t.fees);
        } else if (t.type === "sell") {
          // Capped at what was held, as in ledger.replayTrades.
          const sold = Math.min(q, t.quantity);
          qty.set(k, q - sold);
          cost.set(k, q ? c - (c / q) * sold : 0);
          flow = sold * t.price - t.fees;
        } else flow = t.price - t.fees;
        // Into the account's own currency at that day's rate (as in ledger.replayTrades).
        const cur = acctCur.get(t.account_id) ?? config.baseCurrency;
        cash.set(t.account_id, (cash.get(t.account_id) ?? 0) + Math.round((flow * 100 * fxAt(t.currency, i)) / fxAt(cur, i)));
        traded.add(t.account_id);
      }

      let pValue = 0,
        pCost = 0;
      for (const a of accounts) {
        if (a.created > day && !(cash.get(a.id) ?? 0) && !traded.has(a.id)) continue;
        let native = cash.get(a.id) ?? 0;
        for (const p of placements) if (p.account_id === a.id) native += accruedOn(p, day);
        let v = native * fxAt(a.currency, i);
        for (const [k, q] of qty) {
          if (q <= 1e-9 || !k.startsWith(`${a.id}:`)) continue;
          const sym = k.slice(k.indexOf(":") + 1);
          const px = priceAt(sym, i) ?? ((cost.get(k) ?? 0) / q);
          v += q * px * 100 * fxAt(secCur.get(sym) ?? config.baseCurrency, i);
        }
        const value = Math.round(v);
        snap.run(day, a.id, value);
        if (investIds.has(a.id)) {
          pValue += value;
          pCost += Math.round((deposits.get(a.id) ?? 0) * fxAt(a.currency, i));
        }
      }
      if (pValue || pCost) psnap.run(day, pValue, pCost);
    });
  })();
}

// ── Market-data rebuild ───────────────────────────────────────────────────
/** Keep the daily FX closes so cash flow and cost basis can use the rate of the day (see ledger.fxHistory). */
function saveFxSeries(currency: string, series: Map<string, number>) {
  const up = db.prepare("INSERT INTO fx_history(date, currency, rate) VALUES (?, ?, ?) ON CONFLICT(currency, date) DO UPDATE SET rate = excluded.rate");
  db.transaction(() => {
    for (const [date, rate] of series) if (rate > 0) up.run(date, currency, rate);
  })();
}
const UA = "Mozilla/5.0 (compatible; FinManager/0.1; self-hosted)";
const MINOR: Record<string, string> = { GBp: "GBP", GBX: "GBP", ZAc: "ZAR", ILA: "ILS" };

async function dailyCloses(symbol: string, from: string): Promise<Map<string, number>> {
  const p1 = Math.floor(new Date(`${from}T00:00:00Z`).getTime() / 1000) - 7 * 86400;
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=1d`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${symbol}: HTTP ${res.status}`);
  const json = (await res.json()) as any;
  const r = json?.chart?.result?.[0];
  const ts: number[] = r?.timestamp ?? [];
  const closes: (number | null)[] = r?.indicators?.quote?.[0]?.close ?? [];
  const off: number = r?.meta?.gmtoffset ?? 0;
  const div = MINOR[r?.meta?.currency] ? 100 : 1;
  const out = new Map<string, number>();
  ts.forEach((t, i) => {
    const c = closes[i];
    if (typeof c === "number") out.set(new Date((t + off) * 1000).toISOString().slice(0, 10), c / div);
  });
  return out;
}

/** Forward-filled lookup array aligned with `days`. */
function align(days: string[], series: Map<string, number>, fallback: number | null) {
  const arr: (number | null)[] = new Array(days.length);
  let last: number | null = null;
  // Seed with the latest value before the window so the first days aren't empty.
  const before = [...series.keys()].filter((d) => d < days[0]).sort();
  if (before.length) last = series.get(before[before.length - 1])!;
  days.forEach((d, i) => {
    if (series.has(d)) last = series.get(d)!;
    arr[i] = last ?? fallback;
  });
  return arr;
}

let rebuilding: Promise<RebuildResult> | null = null;
export interface RebuildResult {
  days: number;
  symbols: number;
  failed: string[];
}

export function rebuildHistoryFromMarket(): Promise<RebuildResult> {
  rebuilding ??= doRebuild().finally(() => (rebuilding = null));
  return rebuilding;
}

async function doRebuild(): Promise<RebuildResult> {
  const start = historyStart();
  // Nothing before `start` is real any more (e.g. the earliest transaction was deleted or moved later).
  clearHistoryBefore(start);
  if (!start) return { days: 0, symbols: 0, failed: [] };
  const days = dateRange(start, localDate(new Date()));
  const secs = db.prepare("SELECT symbol, currency, price, manual_price FROM securities WHERE symbol IN (SELECT DISTINCT symbol FROM trades)").all() as {
    symbol: string;
    currency: string;
    price: number | null;
    manual_price: number;
  }[];
  const failed: string[] = [];
  const priceArr = new Map<string, (number | null)[]>();
  for (const s of secs) {
    if (s.manual_price) continue; // unlisted → falls back to cost until the manual price applies
    try {
      priceArr.set(s.symbol, align(days, await dailyCloses(s.symbol, start), null));
    } catch {
      failed.push(s.symbol);
    }
  }
  // Last trade price as a fallback series for symbols with no market data.
  const tradePx = db.prepare("SELECT symbol, date, price FROM trades WHERE type != 'dividend' ORDER BY date").all() as { symbol: string; date: string; price: number }[];
  for (const s of secs) {
    if (priceArr.has(s.symbol)) continue;
    const m = new Map<string, number>();
    for (const t of tradePx) if (t.symbol === s.symbol) m.set(t.date, t.price);
    const arr = align(days, m, null);
    if (s.price != null) arr[arr.length - 1] = s.price;
    priceArr.set(s.symbol, arr);
  }

  const current = fxRates();
  const currencies = db.prepare("SELECT DISTINCT currency FROM accounts UNION SELECT DISTINCT currency FROM securities").all() as { currency: string }[];
  const fxArr = new Map<string, number[]>();
  for (const { currency } of currencies) {
    if (currency === config.baseCurrency) continue;
    try {
      const series = await dailyCloses(`${currency}${config.baseCurrency}=X`, start);
      saveFxSeries(currency, series);
      fxArr.set(currency, align(days, series, current[currency] ?? 1).map((v) => v ?? current[currency] ?? 1));
    } catch {
      failed.push(`${currency}${config.baseCurrency}=X`);
    }
  }

  replayHistory(
    days,
    (sym, i) => priceArr.get(sym)?.[i] ?? null,
    (cur, i) => (cur === config.baseCurrency ? 1 : (fxArr.get(cur)?.[i] ?? current[cur] ?? 1)),
  );
  setSetting("historyRebuiltAt", new Date().toISOString());
  return { days: days.length, symbols: secs.length, failed };
}

/** Drop daily snapshots before `start` (all of them when there's no history left). */
export function clearHistoryBefore(start: string | null) {
  db.transaction(() => {
    if (start) {
      db.prepare("DELETE FROM snapshots WHERE date < ?").run(start);
      db.prepare("DELETE FROM portfolio_snapshots WHERE date < ?").run(start);
    } else {
      db.prepare("DELETE FROM snapshots").run();
      db.prepare("DELETE FROM portfolio_snapshots").run();
    }
  })();
}

/**
 * A ledger change that may touch past days (a backdated transaction, an edited date, a deletion): rebuild the
 * daily history in the background. Pass the dates involved; none = everything (e.g. an account archived).
 */
export function historyChanged(...dates: (string | null | undefined)[]) {
  const start = historyStart();
  // History now starts later than before (earliest row deleted / moved): rebuild from the beginning.
  const first = db.prepare("SELECT MIN(date) d FROM snapshots").get() as { d: string | null };
  if (first.d && (!start || first.d < start)) {
    clearHistoryBefore(start);
    if (start) scheduleRebuild(start);
    return;
  }
  const d = dates.filter((x): x is string => !!x).sort()[0] ?? start;
  if (d) scheduleRebuild(d);
}

/** Past-dated changes (backdated trades, imports, T-bills) alter history — rebuild it in the background. */
let rebuildTimer: NodeJS.Timeout | null = null;
export function scheduleRebuild(date: string) {
  if (date >= localDate(new Date())) return;
  if (rebuildTimer) clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => rebuildHistoryFromMarket().catch((e) => console.warn("[history]", (e as Error).message)), 3000);
}
