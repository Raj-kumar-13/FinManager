import { db, setSetting, getSetting } from "../db.js";
import { config } from "../config.js";
import { recordFx } from "./ledger.js";

const UA = "Mozilla/5.0 (compatible; FinManager/0.1; self-hosted)";

interface Quote {
  price: number;
  prevClose: number | null;
  currency: string | null;
  name: string | null;
}

/** Yahoo Finance chart endpoint — free, no key, supports equities, ETFs, SGX (*.SI), crypto (BTC-USD) and FX (USDSGD=X). */
async function yahooQuote(symbol: string): Promise<Quote> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${symbol}: HTTP ${res.status}`);
  const json = (await res.json()) as any;
  const meta = json?.chart?.result?.[0]?.meta;
  if (!meta || typeof meta.regularMarketPrice !== "number") throw new Error(`${symbol}: no price in response`);
  // chartPreviousClose is the close *before the window*; use yesterday's close from the series.
  const closes: (number | null)[] = json?.chart?.result?.[0]?.indicators?.quote?.[0]?.close ?? [];
  const valid = closes.filter((x): x is number => typeof x === "number");
  let prevClose: number | null = valid.length >= 2 ? valid[valid.length - 2] : (meta.previousClose ?? null);
  let price: number = meta.regularMarketPrice;
  let currency: string | null = meta.currency ?? null;
  // LSE/JSE/TASE quote in minor units (GBp, ZAc, ILA) — normalise to major units.
  const minor: Record<string, string> = { GBp: "GBP", GBX: "GBP", ZAc: "ZAR", ILA: "ILS" };
  if (currency && minor[currency]) {
    price /= 100;
    if (prevClose != null) prevClose /= 100;
    currency = minor[currency];
  }
  return {
    price,
    prevClose,
    currency,
    name: meta.longName ?? meta.shortName ?? null,
  };
}

export async function lookupSecurity(symbol: string) {
  return yahooQuote(symbol);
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
      const q = await yahooQuote(pair);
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
      const q = await yahooQuote(symbol);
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
