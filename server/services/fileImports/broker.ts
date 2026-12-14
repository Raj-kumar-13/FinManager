import crypto from "node:crypto";
import { db } from "../../db.js";
import { HttpError } from "../inbox.js";
import { convert, fxHistory } from "../ledger.js";
import { lookupSecurity } from "../prices.js";
import { scheduleRebuild } from "../history.js";
import { takeSnapshot } from "../snapshots.js";
import {
  col,
  createBatch,
  detectDayOrder,
  edited,
  finishBatch,
  isSkipped,
  joinTransfer,
  lc,
  num,
  occurrenceKeys,
  parseDateTime,
  recordSkips,
  skippedIds,
  str,
  transferCandidates,
  type Cell,
  type DayOrder,
  type Overrides,
  type Relinked,
  type Table,
} from "./common.js";

export type BrokerFormat = "ibkr-activity" | "ibkr-flex" | "moomoo" | "generic" | "moomoo-statement";

export interface TradeRec {
  kind: "trade";
  date: string;
  symbol: string; // as written in the file
  name: string;
  market: string; // "SG", "HK", "US", exchange code… ("" if unknown)
  currency: string; // "" if unknown
  side: "buy" | "sell";
  quantity: number;
  price: number;
  fees: number; // positive, security currency
}
export interface DividendRec {
  kind: "dividend";
  date: string;
  symbol: string;
  name: string;
  market: string;
  currency: string;
  amount: number; // gross, major units
  tax: number; // withholding, positive
}
export interface CashRec {
  kind: "cash";
  cashKind: "deposit" | "fee" | "interest";
  date: string;
  currency: string;
  amount: number; // signed major units (deposit + / withdrawal −, fee −, interest ±)
  description: string;
}
export type BrokerRec = TradeRec | DividendRec | CashRec;

/** A statement's own consistency checks (rows add up to its printed totals). */
export interface StatementCheck {
  label: string;
  ok: boolean;
  detail: string;
}
/** A holding as printed on a broker statement. */
export interface StatementPosition {
  symbol: string;
  name: string;
  market: string;
  currency: string;
  quantity: number;
  fund: boolean;
}
export interface ParsedBroker {
  format: BrokerFormat;
  records: BrokerRec[];
  skipped: { reason: string; count: number }[];
  /** PDF statements only. */
  checks?: StatementCheck[];
  positions?: StatementPosition[];
  period?: { from: string; to: string } | null;
}
type Parsed = ParsedBroker;

const skip = (list: Map<string, number>, reason: string) => list.set(reason, (list.get(reason) ?? 0) + 1);
const skippedList = (m: Map<string, number>) => [...m.entries()].map(([reason, count]) => ({ reason, count }));

// ── IBKR Activity Statement (multi-section CSV) ───────────────────────────
function parseIbkrActivity(rows: Table): Parsed {
  const headers = new Map<string, string[]>();
  const sections = new Map<string, [string[], Cell[]][]>();
  const instruments = new Map<string, { exch: string; name: string }>();
  const skipped = new Map<string, number>();
  for (const r of rows) {
    const sec = str(r[0]),
      kind = str(r[1]);
    if (kind === "Header") headers.set(sec, r.slice(2).map((x) => lc(x)));
    else if (kind === "Data") {
      const h = headers.get(sec);
      if (!h) continue;
      const list = sections.get(sec) ?? [];
      list.push([h, r.slice(2)]);
      sections.set(sec, list);
    }
  }
  const rowsOf = (sec: string) => sections.get(sec) ?? [];
  const v = (h: string[], r: Cell[], ...names: RegExp[]) => {
    const i = col(h, ...names);
    return i >= 0 ? r[i] : undefined;
  };

  for (const [h, r] of rowsOf("Financial Instrument Information")) {
    const sym = str(v(h, r, /^symbol$/));
    if (sym) instruments.set(sym, { exch: str(v(h, r, /listing exch/, /exchange/)), name: str(v(h, r, /^description$/)) });
  }

  const records: BrokerRec[] = [];
  const trades = rowsOf("Trades");
  const hasOrder = trades.some(([h, r]) => /^order$/i.test(str(v(h, r, /datadiscriminator/))));
  for (const [h, r] of trades) {
    const disc = str(v(h, r, /datadiscriminator/));
    if (disc && !(hasOrder ? /^order$/i : /^trade$/i).test(disc)) continue; // ClosedLot / executions
    const asset = str(v(h, r, /asset category/));
    if (/forex|cash/i.test(asset)) {
      skip(skipped, "Currency conversions (Forex)");
      continue;
    }
    if (asset && !/stock|etf|fund|bond|share|warrant/i.test(asset)) {
      skip(skipped, `${asset} (not supported yet)`);
      continue;
    }
    const sym = str(v(h, r, /^symbol$/));
    const dt = parseDateTime(v(h, r, /date\/time/, /^date$/, /tradedate/), "mdy");
    const q = num(v(h, r, /^quantity$/));
    const p = num(v(h, r, /^t\. price$/, /trade price/, /^price$/));
    if (!sym || !dt || !q || p == null) {
      skip(skipped, "Unreadable trade rows");
      continue;
    }
    const inst = instruments.get(sym);
    records.push({
      kind: "trade",
      date: dt.date,
      symbol: sym,
      name: inst?.name ?? "",
      market: inst?.exch ?? "",
      currency: str(v(h, r, /^currency$/)).toUpperCase(),
      side: q < 0 ? "sell" : "buy",
      quantity: Math.abs(q),
      price: Math.abs(p),
      fees: Math.abs(num(v(h, r, /comm\/fee/, /commission/)) ?? 0),
    });
  }

  // Dividends (+ withholding tax on the same symbol & date).
  const divs = new Map<string, DividendRec>();
  const symOf = (desc: string) => desc.match(/^\s*([A-Z0-9.\- ]+?)\s*\(/)?.[1]?.trim() ?? "";
  for (const sec of ["Dividends", "Payment In Lieu Of Dividends"]) {
    for (const [h, r] of rowsOf(sec)) {
      const cur = str(v(h, r, /^currency$/));
      if (/^total/i.test(cur)) continue;
      const desc = str(v(h, r, /description/));
      const dt = parseDateTime(v(h, r, /^date$/, /pay date/), "mdy");
      const amt = num(v(h, r, /^amount$/));
      const sym = symOf(desc);
      if (!dt || amt == null || !sym) continue;
      const k = `${sym}|${dt.date}`;
      const d = divs.get(k) ?? { kind: "dividend", date: dt.date, symbol: sym, name: instruments.get(sym)?.name ?? "", market: instruments.get(sym)?.exch ?? "", currency: cur.toUpperCase(), amount: 0, tax: 0 };
      d.amount += amt;
      divs.set(k, d);
    }
  }
  for (const [h, r] of rowsOf("Withholding Tax")) {
    const cur = str(v(h, r, /^currency$/));
    if (/^total/i.test(cur)) continue;
    const desc = str(v(h, r, /description/));
    const dt = parseDateTime(v(h, r, /^date$/), "mdy");
    const amt = num(v(h, r, /^amount$/));
    if (!dt || amt == null) continue;
    const d = divs.get(`${symOf(desc)}|${dt.date}`);
    if (d) d.tax += -amt;
    else records.push({ kind: "cash", cashKind: "fee", date: dt.date, currency: cur.toUpperCase(), amount: amt, description: desc || "Withholding tax" });
  }
  for (const d of divs.values()) if (Math.abs(d.amount) > 1e-9) records.push(d);

  const cash = (sec: string, cashKind: CashRec["cashKind"]) => {
    for (const [h, r] of rowsOf(sec)) {
      const cur = str(v(h, r, /^currency$/));
      if (!cur || /^total/i.test(cur)) continue;
      const dt = parseDateTime(v(h, r, /settle date/, /^date$/), "mdy");
      const amt = num(v(h, r, /^amount$/));
      if (!dt || !amt) continue;
      const desc = str(v(h, r, /description/));
      records.push({ kind: "cash", cashKind: cashKind === "interest" && amt < 0 ? "fee" : cashKind, date: dt.date, currency: cur.toUpperCase(), amount: amt, description: desc });
    }
  };
  cash("Deposits & Withdrawals", "deposit");
  cash("Fees", "fee");
  cash("Interest", "interest");

  return { format: "ibkr-activity", records, skipped: skippedList(skipped) };
}

// ── Single-header-row formats (IBKR Flex, Moomoo, generic) ────────────────
const FEE_COL = /commission|platform fee|settlement|gst|stamp|levy|trading fee|trading activity|clearing|cdp|sec fee|\btaf\b|transaction fee|exchange fee|fee/i;
const NOT_FEE = /total|amount|net|proceeds|value|rate/i;

function findHeader(rows: Table, ok: (hs: string[]) => boolean) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const hs = rows[i].map((x) => lc(x));
    if (ok(hs)) return { i, hs };
  }
  return null;
}

function stripMarketPrefix(sym: string): { symbol: string; market: string } {
  const m = sym.match(/^(US|SG|HK|SH|SZ|JP|AU|CA|MY)\.(.+)$/i);
  return m ? { symbol: m[2], market: m[1].toUpperCase() } : { symbol: sym, market: "" };
}

function parseFlat(rows: Table, format: BrokerFormat, header: { i: number; hs: string[] }): Parsed {
  const hs = header.hs;
  const isFlex = format === "ibkr-flex";
  const c = {
    date: isFlex ? col(hs, /^tradedate$/, /^datetime$/, /^date\/time$/, /^date$/) : col(hs, /fill(ed)? time/, /deal time/, /trade time/, /trade date/, /^date$/, /order time/, /time/, /date/),
    symbol: col(hs, /^symbol$/, /^code$/, /stock code/, /^ticker$/, /symbol/),
    name: col(hs, /^name$/, /stock name/, /^description$/),
    side: col(hs, /^side$/, /^buy\/sell$/, /^direction$/, /trade side/, /^type$/, /^action$/, /side/),
    qtyFilled: col(hs, /^filled qty/, /^fill qty/, /filled quantity/, /deal qty/, /executed qty/),
    qty: col(hs, /^quantity$/, /^qty$/, /^shares$/, /^units$/),
    priceFilled: col(hs, /filled@avg price/, /^fill price/, /avg.*price/, /deal price/, /executed price/, /^tradeprice$/),
    price: col(hs, /^price$/, /^t\. price$/, /unit price/, /order price/),
    currency: col(hs, /^currencyprimary$/, /^currency$/, /currency/),
    market: col(hs, /^market$/, /^exchange$/, /listingexchange/, /^listing exch/),
    status: col(hs, /status/),
    asset: col(hs, /^assetclass$/, /asset/),
    amount: col(hs, /^amount$/, /^net amount$/),
    commission: isFlex ? col(hs, /^ibcommission$/, /commission/) : -1,
  };
  const feeCols = isFlex ? [c.commission].filter((i) => i >= 0) : hs.map((h, i) => (FEE_COL.test(h) && !NOT_FEE.test(h) ? i : -1)).filter((i) => i >= 0);
  const data = rows.slice(header.i + 1);
  const order: DayOrder = detectDayOrder(data.map((r) => r[c.date]));
  const records: BrokerRec[] = [];
  const skipped = new Map<string, number>();

  for (const r of data) {
    if (isFlex && /^(header|total)/i.test(str(r[0]))) continue;
    const status = c.status >= 0 ? lc(r[c.status]) : "";
    if (status && /cancel|fail|reject|expire|withdrawn|unfilled|not filled|pending|submitted/.test(status) && !/partial/.test(status)) {
      skip(skipped, "Cancelled / unfilled orders");
      continue;
    }
    const asset = c.asset >= 0 ? str(r[c.asset]) : "";
    if (/^(cash|fx|forex|opt|fut|fop)$/i.test(asset)) {
      skip(skipped, `${asset} rows (not supported yet)`);
      continue;
    }
    const rawSide = c.side >= 0 ? lc(r[c.side]) : "";
    const dt = parseDateTime(c.date >= 0 ? r[c.date] : undefined, order);
    const { symbol, market: prefMarket } = stripMarketPrefix(c.symbol >= 0 ? str(r[c.symbol]) : "");
    if (!symbol || !dt) {
      skip(skipped, "Rows without a date or symbol");
      continue;
    }
    const market = (c.market >= 0 ? str(r[c.market]) : "") || prefMarket;
    const currency = (c.currency >= 0 ? str(r[c.currency]) : "").toUpperCase();
    const name = c.name >= 0 ? str(r[c.name]) : "";

    if (/div/.test(rawSide)) {
      const amt = num(c.amount >= 0 ? r[c.amount] : c.price >= 0 ? r[c.price] : undefined);
      if (amt) records.push({ kind: "dividend", date: dt.date, symbol, name, market, currency, amount: Math.abs(amt), tax: 0 });
      continue;
    }
    // Moomoo's "Filled@Avg Price" is sometimes "100@12.340".
    let qty: number | null = null,
      price: number | null = null;
    const combo = c.priceFilled >= 0 ? str(r[c.priceFilled]).match(/^([\d,.]+)\s*@\s*([\d,.]+)$/) : null;
    if (combo) (qty = num(combo[1])), (price = num(combo[2]));
    qty ??= num(c.qtyFilled >= 0 ? r[c.qtyFilled] : undefined) ?? num(c.qty >= 0 ? r[c.qty] : undefined);
    price ??= num(c.priceFilled >= 0 ? r[c.priceFilled] : undefined) ?? num(c.price >= 0 ? r[c.price] : undefined);
    if (!qty || price == null || price === 0) {
      skip(skipped, qty === 0 ? "Cancelled / unfilled orders" : "Rows without quantity or price");
      continue;
    }
    let side: "buy" | "sell" | null = /sell|^s$|short/.test(rawSide) ? "sell" : /buy|^b$|long|cover/.test(rawSide) ? "buy" : null;
    if (!side) side = qty < 0 ? "sell" : "buy";
    const fees = feeCols.reduce((s, i) => s + Math.abs(num(r[i]) ?? 0), 0);
    records.push({ kind: "trade", date: dt.date, symbol, name, market, currency, side, quantity: Math.abs(qty), price: Math.abs(price), fees: Math.round(fees * 1e6) / 1e6 });
  }
  return { format, records, skipped: skippedList(skipped) };
}

export function parseBroker(rows: Table): Parsed {
  if (rows.some((r) => str(r[1]) === "Header" && /^(Trades|Statement|Account Information|Dividends)$/.test(str(r[0])))) return parseIbkrActivity(rows);
  const flex = findHeader(rows, (hs) => hs.includes("tradeprice") || hs.includes("ibcommission") || (hs.includes("symbol") && hs.includes("currencyprimary")));
  if (flex) return parseFlat(rows, "ibkr-flex", flex);
  const moo = findHeader(
    rows,
    (hs) => hs.some((h) => /side|direction|buy\/sell/.test(h)) && hs.some((h) => /^(symbol|code|stock code)$/.test(h)) && hs.some((h) => /fill|deal|filled|status|order/.test(h)),
  );
  if (moo) return parseFlat(rows, "moomoo", moo);
  const gen = findHeader(rows, (hs) => hs.some((h) => /date|time/.test(h)) && hs.some((h) => /symbol|ticker|code/.test(h)) && hs.some((h) => /qty|quantity|shares|units/.test(h)) && hs.some((h) => /price/.test(h)));
  if (gen) return parseFlat(rows, "generic", gen);
  throw new HttpError(422, "Couldn't recognise this file. Expected an IBKR activity statement / Flex query CSV or a Moomoo order-history export with Date, Symbol, Side, Quantity and Price columns.");
}

// ── Yahoo symbols ─────────────────────────────────────────────────────────
const SUFFIX: [RegExp, string][] = [
  [/^(SG|SGX|SES)$/i, ".SI"],
  [/^(HK|SEHK|HKEX)$/i, ".HK"],
  [/^(LSE|LN|UK)$/i, ".L"],
  [/^(ASX|AU)$/i, ".AX"],
  [/^(TSE|TSEJ|JP)$/i, ".T"],
  [/^(TSX|CA)$/i, ".TO"],
];
const CUR_SUFFIX: Record<string, string> = { SGD: ".SI", HKD: ".HK", GBP: ".L", GBX: ".L", AUD: ".AX", JPY: ".T", CAD: ".TO" };

export function suggestYahoo(raw: string, market: string, currency: string) {
  let s = raw.trim().toUpperCase().replace(/\s+/g, "-");
  if (/\.[A-Z]{1,3}$/.test(s) && !/^(BRK|BF)\./.test(s)) return s; // already suffixed
  s = s.replace(/\./g, "-");
  const suffix = SUFFIX.find(([re]) => re.test(market))?.[1] ?? (/^(US|NASDAQ|NYSE|ARCA|AMEX|BATS|ISLAND)$/i.test(market) ? "" : (CUR_SUFFIX[currency] ?? ""));
  if (suffix === ".HK" && /^\d+$/.test(s)) s = s.padStart(4, "0").slice(-4);
  return s + suffix;
}

// ── Keys, duplicates ──────────────────────────────────────────────────────
function keyed(records: BrokerRec[]) {
  const ids = occurrenceKeys(records, (r) =>
    r.kind === "trade"
      ? ["t", r.date, r.symbol, r.side, r.quantity, r.price].join("|")
      : r.kind === "dividend"
        ? ["d", r.date, r.symbol, r.amount.toFixed(4)].join("|")
        : ["c", r.cashKind, r.date, r.currency, r.amount.toFixed(4), r.description].join("|"),
  );
  return records.map((r, i) => ({ rec: r, extId: `brk:${ids[i]}` }));
}

const tradeExists = (extId: string) => !!db.prepare("SELECT 1 FROM trades WHERE external_id = ? LIMIT 1").get(extId);
const txExists = (extId: string) => !!db.prepare("SELECT 1 FROM transactions WHERE external_id = ? LIMIT 1").get(extId);

/** A cash movement already in the brokerage account (typed by hand or from a bank-side transfer): same amount, within 3 days. */
function cashManualMatch(accountId: number, cents: number, date: string, used: Set<number>) {
  const rows = db
    .prepare(
      `SELECT id FROM transactions WHERE account_id = ? AND amount = ? AND external_id IS NULL AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days')
       ORDER BY abs(julianday(date) - julianday(?)), id`,
    )
    .all(accountId, cents, date, date, date) as { id: number }[];
  const hit = rows.find((r) => !used.has(r.id));
  if (hit) used.add(hit.id);
  return hit?.id ?? null;
}

/** Shares held per symbol in one account, from its trades. */
function heldQuantities(accountId: number) {
  const rows = db
    .prepare("SELECT symbol, SUM(CASE type WHEN 'buy' THEN quantity WHEN 'sell' THEN -quantity ELSE 0 END) q FROM trades WHERE account_id = ? GROUP BY symbol")
    .all(accountId) as { symbol: string; q: number }[];
  return new Map(rows.map((r) => [r.symbol, r.q]));
}

const asParsed = (input: Table | ParsedBroker): ParsedBroker => (Array.isArray(input) ? parseBroker(input) : input);

/** A manually-entered trade for the same event (the user typed it before importing). */
function manualMatch(accountId: number, symbol: string, r: TradeRec | DividendRec) {
  if (r.kind === "trade") {
    const tol = Math.max(0.005, r.price * 0.002);
    return db
      .prepare(
        `SELECT id, fees FROM trades WHERE account_id = ? AND symbol = ? AND type = ? AND date = ? AND external_id IS NULL
         AND abs(quantity - ?) < 1e-6 AND abs(price - ?) <= ? LIMIT 1`,
      )
      .get(accountId, symbol, r.side, r.date, r.quantity, r.price, tol) as { id: number; fees: number } | undefined;
  }
  return db
    .prepare(
      `SELECT id, fees FROM trades WHERE account_id = ? AND symbol = ? AND type = 'dividend' AND date BETWEEN date(?, '-3 days') AND date(?, '+3 days')
       AND external_id IS NULL AND (abs(price - ?) < 0.01 OR abs(price - fees - ?) < 0.01) LIMIT 1`,
    )
    .get(accountId, symbol, r.date, r.date, r.amount, r.amount - r.tax) as { id: number; fees: number } | undefined;
}

function suggestAccount(format: BrokerFormat) {
  const accts = db.prepare("SELECT id, name, institution, type FROM accounts WHERE archived = 0").all() as { id: number; name: string; institution: string | null; type: string }[];
  const re = format.startsWith("ibkr") ? /ibkr|interactive/i : format === "moomoo" ? /moomoo|futu/i : null;
  const hit = re ? accts.find((a) => re.test(`${a.name} ${a.institution ?? ""}`)) : null;
  return hit?.id ?? accts.find((a) => a.type === "brokerage")?.id ?? null;
}

/** Label a cash row lands with in the ledger. */
const cashLabel = (r: CashRec) => r.description || (r.cashKind === "deposit" ? (r.amount > 0 ? "Deposit" : "Withdrawal") : r.cashKind === "fee" ? "Broker fee" : "Interest");

/** "fees" = matches a trade you typed by hand; importing fills in its fees. */
export type BrokerRowStatus = "new" | "fees" | "duplicate" | "skipped";

export function previewBroker(input: Table | ParsedBroker, filename: string, accountId?: number | null) {
  const parsed = asParsed(input);
  const acct = accountId ?? suggestAccount(parsed.format);
  const acctCurrency = acct ? ((db.prepare("SELECT currency FROM accounts WHERE id = ?").get(acct) as { currency: string } | undefined)?.currency ?? null) : null;
  const fxOn = fxHistory();
  const usedCash = new Set<number>();
  const known = new Set((db.prepare("SELECT symbol FROM securities").all() as { symbol: string }[]).map((s) => s.symbol));
  const removed = skippedIds();
  const symbols = new Map<string, { raw: string; suggested: string; name: string; currency: string; count: number; known: boolean }>();
  const counts = { buys: 0, sells: 0, dividends: 0, deposits: 0, fees: 0, interest: 0 };
  const feeTotals = new Map<string, number>();
  let duplicates = 0,
    feesUpdatable = 0,
    previouslyRemoved = 0;
  const list: (BrokerRec & { id: string; status: BrokerRowStatus; merchant: string; note: string })[] = [];
  for (const { rec, extId } of keyed(parsed.records)) {
    let status: BrokerRowStatus = "new";
    if (rec.kind !== "cash") {
      const sug = suggestYahoo(rec.symbol, rec.market, rec.currency);
      const s = symbols.get(rec.symbol) ?? { raw: rec.symbol, suggested: sug, name: rec.name, currency: rec.currency, count: 0, known: known.has(sug) };
      s.count++;
      s.name ||= rec.name;
      symbols.set(rec.symbol, s);
      if (tradeExists(extId)) status = "duplicate";
      else {
        const m = acct ? manualMatch(acct, sug, rec) : undefined;
        if (m) status = rec.kind === "trade" && !m.fees && rec.fees > 0 ? "fees" : "duplicate";
      }
    } else if (txExists(extId)) status = "duplicate";
    else if (acct && acctCurrency && cashManualMatch(acct, convert(Math.round(rec.amount * 100), rec.currency || acctCurrency, acctCurrency, rec.date, fxOn), rec.date, usedCash)) status = "duplicate";
    if (status !== "duplicate" && removed.has(extId)) status = "skipped";
    list.push({ ...rec, id: extId, status, merchant: rec.kind === "cash" ? cashLabel(rec) : "", note: "" });
    if (status === "duplicate") duplicates++;
    else if (status === "skipped") previouslyRemoved++;
    else if (status === "fees") feesUpdatable++;
    else if (rec.kind === "trade") {
      counts[rec.side === "buy" ? "buys" : "sells"]++;
      if (rec.fees) feeTotals.set(rec.currency || "?", (feeTotals.get(rec.currency || "?") ?? 0) + rec.fees);
    } else if (rec.kind === "dividend") counts.dividends++;
    else counts[rec.cashKind === "deposit" ? "deposits" : rec.cashKind === "fee" ? "fees" : "interest"]++;
  }
  const dates = parsed.records.map((r) => r.date).sort();
  // Statement holdings vs what your trades add up to (funds without a ticker aren't tracked as trades).
  const held = acct ? heldQuantities(acct) : new Map<string, number>();
  const positions = (parsed.positions ?? []).map((p) => {
    const symbol = suggestYahoo(p.symbol, p.market === "SGX" ? "SG" : p.market, p.currency);
    const have = p.fund ? null : Math.round((held.get(symbol) ?? 0) * 1e6) / 1e6;
    return { ...p, yahoo: symbol, held: have, ok: have == null || Math.abs(have - p.quantity) < 1e-6 };
  });
  return {
    format: parsed.format,
    checks: parsed.checks ?? [],
    positions,
    period: parsed.period ?? null,
    filename,
    accountId: acct,
    total: parsed.records.length,
    counts,
    duplicates,
    previouslyRemoved,
    feesUpdatable,
    feeTotals: [...feeTotals.entries()].map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 })),
    skipped: parsed.skipped,
    dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    symbols: [...symbols.values()].sort((a, b) => b.count - a.count),
    /** Every row, newest first; `id` is stable across re-imports — use it for overrides. */
    rows: list.map((r, i) => ({ r, i })).sort((a, b) => b.r.date.localeCompare(a.r.date) || b.i - a.i).map(({ r }) => r),
  };
}

// ── Commit ────────────────────────────────────────────────────────────────
export interface BrokerCommit {
  accountId: number;
  symbolMap: Record<string, string>;
  /** Optional bank account the deposits came from (two-legged transfers instead of one-sided). */
  depositAccountId?: number | null;
  /** Keyed by preview row id: remove rows, or edit a cash row's label (`merchant`) / any row's note. */
  overrides?: Overrides;
}

async function ensureSecurities(needed: Map<string, { name: string; currency: string; price: number }>, fallbackCurrency: string) {
  const known = new Set((db.prepare("SELECT symbol FROM securities").all() as { symbol: string }[]).map((s) => s.symbol));
  const missing = [...needed.entries()].filter(([s]) => !known.has(s));
  const looked = await Promise.all(
    missing.map(async ([sym, info]) => {
      try {
        const q = await Promise.race([lookupSecurity(sym), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 8000))]);
        return { sym, info, q };
      } catch {
        return { sym, info, q: null };
      }
    }),
  );
  const ins = db.prepare("INSERT OR IGNORE INTO securities(symbol, name, asset_class, currency, price, prev_close, price_at, manual_price) VALUES (?, ?, ?, ?, ?, ?, datetime('now'), 0)");
  for (const { sym, info, q } of looked) {
    const name = q?.name || info.name || sym;
    const cls = /\betf\b|index fund|ucits|trust\b.*units/i.test(name) ? "etf" : /reit/i.test(name) ? "reit" : "equity";
    ins.run(sym, name, cls, (q?.currency || info.currency || fallbackCurrency).toUpperCase(), q?.price ?? info.price, q?.prevClose ?? null);
  }
}

export async function commitBroker(input: Table | ParsedBroker, filename: string, opts: BrokerCommit) {
  const parsed = asParsed(input);
  const acct = db.prepare("SELECT id, name, currency FROM accounts WHERE id = ?").get(opts.accountId) as { id: number; name: string; currency: string } | undefined;
  if (!acct) throw new HttpError(400, "Choose which brokerage account this file is for");
  const bank = opts.depositAccountId ? (db.prepare("SELECT id, currency FROM accounts WHERE id = ?").get(opts.depositAccountId) as { id: number; currency: string } | undefined) : undefined;
  const overrides = opts.overrides ?? {};
  const remembered = skippedIds();
  const all = keyed(parsed.records);
  const exists = ({ rec, extId }: (typeof all)[number]) => (rec.kind === "cash" ? txExists(extId) : tradeExists(extId));
  const notHere = all.filter((x) => !exists(x));
  const items = all.filter((x) => exists(x) || !isSkipped(x.extId, overrides, remembered));
  const sym = (r: TradeRec | DividendRec) => (opts.symbolMap[r.symbol] || suggestYahoo(r.symbol, r.market, r.currency)).trim().toUpperCase();

  // Securities must exist before trades reference them (network lookups happen outside the DB transaction).
  const needed = new Map<string, { name: string; currency: string; price: number }>();
  for (const { rec } of items) if (rec.kind !== "cash") needed.set(sym(rec), { name: rec.name, currency: rec.currency, price: rec.kind === "trade" ? rec.price : 0 });
  await ensureSecurities(needed, acct.currency);

  const fxOn = fxHistory();
  // At the rate of the row's day, as trades are (ledger.replayTrades), so cash doesn't drift with FX.
  const toCents = (major: number, from: string, to: string, date: string) => convert(Math.round(major * 100), from, to, date, fxOn);
  const result = { batchId: "", trades: 0, dividends: 0, cash: 0, duplicates: 0, feesUpdated: 0, removed: all.length - items.length };
  const feeUpdates: { id: number; prevFees: number }[] = [];
  const relinked: Relinked[] = [];
  const usedCash = new Set<number>();
  let earliest: string | null = null;

  db.transaction(() => {
    const batch = createBatch(`broker:${parsed.format}`, filename);
    result.batchId = batch;
    const skips = recordSkips(
      "broker",
      notHere.map((x) => x.extId),
      overrides,
      remembered,
    );
    const insTrade = db.prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees, note, import_batch, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const insTx = db.prepare(
      "INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source, transfer_id, import_batch, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'statement', ?, ?, ?)",
    );
    const interestCat = (db.prepare("SELECT id FROM categories WHERE kind = 'income' AND archived = 0 AND lower(name) LIKE '%interest%' LIMIT 1").get() as { id: number } | undefined)?.id ?? null;

    for (const { rec, extId } of items) {
      if (rec.kind === "cash") {
        if (txExists(extId)) {
          result.duplicates++;
          continue;
        }
        const cents = toCents(rec.amount, rec.currency || acct.currency, acct.currency, rec.date);
        if (cashManualMatch(acct.id, cents, rec.date, usedCash)) {
          result.duplicates++;
          continue;
        }
        const label = edited(overrides[extId]?.merchant, cashLabel(rec), 120) || cashLabel(rec);
        const note = edited(overrides[extId]?.note, "", 500);
        if (rec.cashKind === "deposit") {
          // The bank side may already be in the ledger (alert, statement import) — pair with it instead of adding a second one.
          const bankCents = bank ? -toCents(rec.amount, rec.currency || acct.currency, bank.currency, rec.date) : 0;
          const existing = bank ? transferCandidates({ notAccount: acct.id, accountId: bank.id, currency: bank.currency, amount: -bankCents, date: rec.date }).find((c) => !usedCash.has(c.id)) : undefined;
          if (existing) usedCash.add(existing.id);
          const tid = existing ? joinTransfer(existing.id, relinked) : crypto.randomUUID();
          insTx.run(rec.date, acct.id, cents, null, label, note, "transfer", tid, batch, extId);
          if (bank && !existing) insTx.run(rec.date, bank.id, bankCents, null, `${rec.amount > 0 ? "Deposit to" : "Withdrawal from"} ${acct.name}`, note, "transfer", tid, batch, extId);
        } else if (rec.cashKind === "interest") insTx.run(rec.date, acct.id, cents, interestCat, label, note, "income", null, batch, extId);
        else insTx.run(rec.date, acct.id, cents, null, label, note, "adjustment", null, batch, extId);
        result.cash++;
      } else {
        if (tradeExists(extId)) {
          result.duplicates++;
          continue;
        }
        const symbol = sym(rec);
        const note = edited(overrides[extId]?.note, "", 500);
        const m = manualMatch(acct.id, symbol, rec);
        if (m) {
          if (rec.kind === "trade" && !m.fees && rec.fees > 0) {
            db.prepare("UPDATE trades SET fees = ?, external_id = ? WHERE id = ?").run(rec.fees, extId, m.id);
            feeUpdates.push({ id: m.id, prevFees: m.fees });
            result.feesUpdated++;
          } else result.duplicates++;
          if (!earliest || rec.date < earliest) earliest = rec.date;
          continue;
        }
        if (rec.kind === "trade") {
          insTrade.run(rec.date, acct.id, symbol, rec.side, rec.quantity, rec.price, rec.fees, note, batch, extId);
          result.trades++;
        } else {
          insTrade.run(rec.date, acct.id, symbol, "dividend", 0, rec.amount, rec.tax, note, batch, extId);
          result.dividends++;
        }
      }
      if (!earliest || rec.date < earliest) earliest = rec.date;
    }
    finishBatch(batch, { format: parsed.format, ...result, batchId: undefined, feeUpdates, relinked, skipsAdded: skips.added, skipsRestored: skips.restored, from: earliest, accountId: acct.id });
  })();

  if (earliest) scheduleRebuild(earliest);
  try {
    takeSnapshot();
  } catch {
    /* best-effort */
  }
  return result;
}

