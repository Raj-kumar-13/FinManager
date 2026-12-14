import { db, setSetting, getSetting } from "../db.js";
import { config } from "../config.js";
import { recordFx } from "./ledger.js";

const UA = "Mozilla/5.0 (compatible; FinManager/0.1; self-hosted)";
/** LSE/JSE/TASE quote in minor units (GBp, ZAc, ILA); maps them to the major currency. */
export const MINOR: Record<string, string> = { GBp: "GBP", GBX: "GBP", ZAc: "ZAR", ILA: "ILS" };

/** Yahoo Finance chart endpoint — free, no key, supports equities, ETFs, SGX (*.SI), crypto (BTC-USD) and FX (USDSGD=X). */
export async function yahooChart(symbol: string, query: string, timeoutMs = 10_000): Promise<any> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${query}`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${symbol}: HTTP ${res.status}`);
  return ((await res.json()) as any)?.chart?.result?.[0];
}

interface Quote {
  price: number;
  prevClose: number | null;
  currency: string | null;
  name: string | null;
}

export async function lookupSecurity(symbol: string): Promise<Quote> {
  const r = await yahooChart(symbol, "range=5d&interval=1d");
  const meta = r?.meta;
  if (!meta || typeof meta.regularMarketPrice !== "number") throw new Error(`${symbol}: no price in response`);
  // chartPreviousClose is the close *before the window*; use yesterday's close from the series.
  const closes: (number | null)[] = r?.indicators?.quote?.[0]?.close ?? [];
  const valid = closes.filter((x): x is number => typeof x === "number");
  let prevClose: number | null = valid.length >= 2 ? valid[valid.length - 2] : (meta.previousClose ?? null);
  let price: number = meta.regularMarketPrice;
  let currency: string | null = meta.currency ?? null;
  if (currency && MINOR[currency]) {
    price /= 100;
    if (prevClose != null) prevClose /= 100;
    currency = MINOR[currency];
  }
  return {
    price,
    prevClose,
    currency,
    name: meta.longName ?? meta.shortName ?? null,
  };
}

let running: Promise<RefreshResult> | null = null;
export interface RefreshResult {
  updated: string[];
  failed: { symbol: string; error: string }[];
  at: string;
}

export function refreshPrices(): Promise<RefreshResult> {
  // Coalesce concurrent refreshes (scheduler + button press).
  running ??= doRefresh().finally(() => (running = null));
  return running;
}

async function doRefresh(): Promise<RefreshResult> {
  const updated: string[] = [];
  const failed: { symbol: string; error: string }[] = [];
  const now = new Date().toISOString();

  // FX for every non-base currency in use.
  const currencies = db
    .prepare(
      `SELECT DISTINCT currency FROM accounts WHERE currency != @base
       UNION SELECT DISTINCT currency FROM securities WHERE currency != @base`,
    )
    .all({ base: config.baseCurrency }) as { currency: string }[];
  for (const { currency } of currencies) {
    const pair = `${currency}${config.baseCurrency}=X`;
    try {
      const q = await lookupSecurity(pair);
      db.prepare(
        "INSERT INTO fx_rates(currency, rate, updated_at) VALUES (?, ?, ?) ON CONFLICT(currency) DO UPDATE SET rate = excluded.rate, updated_at = excluded.updated_at",
      ).run(currency, q.price, now);
      updated.push(pair);
    } catch (e) {
      failed.push({ symbol: pair, error: (e as Error).message });
    }
  }

  if (updated.length) recordFx();

  // Only refresh securities that are actually held (or were traded) and aren't manually priced.
  const symbols = db
    .prepare("SELECT symbol FROM securities WHERE manual_price = 0 AND symbol IN (SELECT DISTINCT symbol FROM trades)")
    .all() as { symbol: string }[];
  for (const { symbol } of symbols) {
    try {
      const q = await lookupSecurity(symbol);
      db.prepare("UPDATE securities SET price = ?, prev_close = ?, price_at = ?, name = CASE WHEN name = '' THEN ? ELSE name END WHERE symbol = ?").run(
        q.price,
        q.prevClose,
        now,
        q.name ?? "",
        symbol,
      );
      updated.push(symbol);
    } catch (e) {
      failed.push({ symbol, error: (e as Error).message });
    }
  }

  const result = { updated, failed, at: now };
  if (updated.length || !getSetting("pricesUpdatedAt", null)) setSetting("pricesUpdatedAt", now);
  setSetting("lastPriceRefresh", result);
  return result;
}
