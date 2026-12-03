import crypto from "node:crypto";
import { db } from "../../db.js";
import { config } from "../../config.js";
import { HttpError } from "../inbox.js";
import { fxRates, learnMerchant } from "../ledger.js";
import { scheduleRebuild } from "../history.js";
import { takeSnapshot } from "../snapshots.js";
import { bestNameMatch, col, createBatch, detectDayOrder, finishBatch, lc, num, occurrenceKeys, parseDateTime, str, toCents, type Table } from "./common.js";

/**
 * Money Manager (Realbyte) "Export data to Excel".
 * Typical headers: Period · Accounts · Category · Subcategory · Note · SGD · Income/Expense · Description · Amount · Currency · Accounts
 */
export type MMKind = "expense" | "income" | "transfer" | "adjustment";
export interface MMRecord {
  kind: MMKind;
  date: string;
  time: string;
  account: string;
  /** Transfers: the other account (may be "" when unknown → treated as outside FinManager). */
  toAccount: string;
  /** Positive cents in `currency` (the source account's currency). */
  amount: number;
  /** Transfers: cents received in the destination currency when the paired row says so. */
  toAmount: number | null;
  currency: string;
  toCurrency: string | null;
  /** Adjustments keep their sign. */
  sign: 1 | -1;
  category: string;
  subcategory: string;
  note: string;
  description: string;
  extId: string;
}

interface Cols {
  date: number;
  account: number;
  category: number;
  subcategory: number;
  note: number;
  description: number;
  amount: number;
  currency: number;
  base: number;
  type: number;
}

function detect(rows: Table): { headerRow: number; cols: Cols } {
  for (let h = 0; h < Math.min(rows.length, 10); h++) {
    const hs = rows[h].map((x) => lc(x));
    const type = col(hs, /^income\s*\/\s*expense$/, /^inc(ome)?\.?\s*\/\s*exp/, /^type$/, /income.*expense/);
    const date = col(hs, /^period$/, /^date$/, /^date\s*\/?\s*time$/, /date/);
    const amount = col(hs, /^amount$/);
    const base = hs.findIndex((x, i) => /^[a-z]{3}$/.test(x) && i !== amount && x !== "sub" && rows[h][i] === String(rows[h][i]).toUpperCase());
    if (type >= 0 && date >= 0 && (amount >= 0 || base >= 0))
      return {
        headerRow: h,
        cols: {
          type,
          date,
          amount,
          base,
          account: col(hs, /^accounts?$/, /^account name$/, /account/),
          category: col(hs, /^category$/, /category/),
          subcategory: col(hs, /^sub\s*-?\s*category$/, /subcat/),
          note: col(hs, /^note$/, /^memo$/, /^contents?$/),
          description: col(hs, /^description$/, /^desc/),
          currency: col(hs, /^currency$/),
        },
      };
  }
  throw new HttpError(422, "This doesn't look like a Money Manager export — couldn't find the Period / Income/Expense / Amount columns.");
}

function kindOf(type: string, category: string): { kind: MMKind; dir?: "out" | "in" } | null {
  const t = type.toLowerCase();
  if (/modif|bal\b|bal\.|balance|adjust/.test(t) || /modified bal/i.test(category)) return { kind: "adjustment" };
  if (/trans/.test(t)) return { kind: "transfer", dir: /in\b|-in|in$/.test(t) && !/out/.test(t) ? "in" : /out/.test(t) ? "out" : undefined };
  if (/^inc|income/.test(t)) return { kind: "income" };
  if (/^exp|expense|^ex\b/.test(t)) return { kind: "expense" };
  return null;
}

export function parseMoneyManager(rows: Table) {
  const { headerRow, cols } = detect(rows);
  const data = rows.slice(headerRow + 1);
  const order = detectDayOrder(data.map((r) => r[cols.date]));
  const base = cols.base >= 0 ? str(rows[headerRow][cols.base]).toUpperCase() : config.baseCurrency;
  const get = (r: Table[number], i: number) => (i >= 0 ? str(r[i]) : "");

  interface Raw extends Omit<MMRecord, "extId" | "toAmount" | "toCurrency"> {
    dir?: "out" | "in";
    baseAmount: number | null;
    key: string;
  }
  const raws: Raw[] = [];
  let skipped = 0;
  for (const r of data) {
    const dt = parseDateTime(r[cols.date], order);
    const k = kindOf(get(r, cols.type), get(r, cols.category));
    const amtRaw = cols.amount >= 0 && num(r[cols.amount]) != null ? num(r[cols.amount]) : cols.base >= 0 ? num(r[cols.base]) : null;
    if (!dt || !k || amtRaw == null || amtRaw === 0) {
      skipped++;
      continue;
    }
    const currency = (cols.amount >= 0 && num(r[cols.amount]) != null ? get(r, cols.currency).toUpperCase() : "") || base;
    const rec: Raw = {
      kind: k.kind,
      dir: k.dir,
      date: dt.date,
      time: dt.time,
      account: get(r, cols.account),
      toAccount: "",
      amount: Math.abs(toCents(amtRaw)),
      currency: /^[A-Z]{3}$/.test(currency) ? currency : base,
      sign: k.kind === "adjustment" ? (amtRaw < 0 || /exp|out|-/i.test(get(r, cols.type)) ? -1 : 1) : k.kind === "expense" ? -1 : 1,
      category: get(r, cols.category),
      subcategory: get(r, cols.subcategory),
      note: get(r, cols.note),
      description: get(r, cols.description),
      baseAmount: cols.base >= 0 ? num(r[cols.base]) : null,
      key: "",
    };
    if (!rec.account) {
      skipped++;
      continue;
    }
    rec.key = [rec.date, rec.time, rec.account, rec.category, rec.subcategory, rec.amount, rec.note, rec.description, get(r, cols.type)].join("|");
    raws.push(rec);
  }

  // Pair transfer legs: Transfer-Out (A → category B) with Transfer-In (B ← category A), same day (and time if present).
  const ins = raws.filter((r) => r.kind === "transfer" && r.dir === "in");
  const used = new Set<Raw>();
  const out: Omit<MMRecord, "extId">[] = [];
  const keys: string[] = [];
  for (const r of raws) {
    if (r.kind !== "transfer") {
      out.push({ ...r, toAmount: null, toCurrency: null });
      keys.push(r.key);
      continue;
    }
    if (r.dir === "in") continue; // handled from the out side, or below if unpaired
    const match = ins.find(
      (i) =>
        !used.has(i) &&
        i.date === r.date &&
        (!i.time || !r.time || i.time === r.time) &&
        (!r.category || normEq(i.account, r.category)) &&
        (!i.category || normEq(i.category, r.account)) &&
        (i.currency !== r.currency || i.amount === r.amount || (i.baseAmount != null && i.baseAmount === r.baseAmount)),
    );
    if (match) used.add(match);
    out.push({
      ...r,
      toAccount: match?.account ?? r.category,
      toAmount: match && match.currency !== r.currency ? match.amount : null,
      toCurrency: match?.currency ?? null,
      category: "",
      subcategory: "",
    });
    keys.push(r.key);
  }
  for (const i of ins) {
    if (used.has(i)) continue;
    // Unpaired incoming leg: money from `category` (or outside) into `account`.
    out.push({ ...i, account: i.category, toAccount: i.account, toAmount: null, toCurrency: null, category: "", subcategory: "", currency: i.currency });
    keys.push(i.key);
  }
  const ids = occurrenceKeys(keys, (k) => k);
  const records: MMRecord[] = out.map((r, i) => ({ ...r, extId: `mm:${ids[i]}` }));
  records.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  return { records, skipped, baseCurrency: base };
}

const normEq = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// ── Preview ───────────────────────────────────────────────────────────────
function guessType(name: string) {
  const n = name.toLowerCase();
  if (/card|visa|master|amex|credit|\bcc\b/.test(n)) return "credit_card";
  if (/cash|wallet|purse/.test(n)) return "cash";
  if (/saving/.test(n)) return "savings";
  if (/cpf|srs|retire/.test(n)) return "retirement";
  if (/ibkr|moomoo|tiger|broker|invest|stock|syfe|endowus|stashaway/.test(n)) return "brokerage";
  if (/loan|mortgage/.test(n)) return "loan";
  return "checking";
}

const existing = (r: MMRecord) => !!db.prepare("SELECT 1 FROM transactions WHERE external_id = ? LIMIT 1").get(r.extId);

const catKey = (kind: string, name: string) => `${kind}|${name}`;

export function previewMoneyManager(rows: Table, filename: string) {
  const { records, skipped, baseCurrency } = parseMoneyManager(rows);
  const accounts = db.prepare("SELECT id, name, institution, type, currency FROM accounts WHERE archived = 0").all() as { id: number; name: string; institution: string | null; type: string; currency: string }[];
  const cats = db.prepare("SELECT id, name, kind FROM categories WHERE archived = 0").all() as { id: number; name: string; kind: string }[];

  const acc = new Map<string, { rows: number; currencies: Map<string, number> }>();
  const bump = (name: string, cur: string | null) => {
    if (!name) return;
    const a = acc.get(name) ?? { rows: 0, currencies: new Map() };
    a.rows++;
    if (cur) a.currencies.set(cur, (a.currencies.get(cur) ?? 0) + 1);
    acc.set(name, a);
  };
  const catMap = new Map<string, { name: string; kind: string; rows: number; subcategories: Set<string> }>();
  const counts = { expense: 0, income: 0, transfer: 0, adjustment: 0 };
  let duplicates = 0;
  for (const r of records) {
    if (existing(r)) {
      duplicates++;
      continue;
    }
    counts[r.kind]++;
    bump(r.account, r.currency);
    if (r.kind === "transfer") bump(r.toAccount, r.toCurrency);
    if ((r.kind === "expense" || r.kind === "income") && r.category) {
      const k = catKey(r.kind, r.category);
      const c = catMap.get(k) ?? { name: r.category, kind: r.kind, rows: 0, subcategories: new Set<string>() };
      c.rows++;
      if (r.subcategory) c.subcategories.add(r.subcategory);
      catMap.set(k, c);
    }
  }
  return {
    format: "moneymanager" as const,
    filename,
    baseCurrency,
    total: records.length,
    skipped,
    duplicates,
    counts,
    dateRange: records.length ? { from: records[0].date, to: records[records.length - 1].date } : null,
    accounts: [...acc.entries()]
      .sort((a, b) => b[1].rows - a[1].rows)
      .map(([name, a]) => {
        const currency = [...a.currencies.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? baseCurrency;
        const guessedType = guessType(name);
        // A card must never be suggested for a bank account (or vice versa), however similar the names.
        const pool = accounts.filter((o) => (o.type === "credit_card") === (guessedType === "credit_card"));
        const m = bestNameMatch(name, pool, (o) => o.institution ?? "");
        return { name, rows: a.rows, currency, guessedType, suggestion: m?.id ?? null };
      }),
    categories: [...catMap.entries()]
      .sort((a, b) => b[1].rows - a[1].rows)
      .map(([key, c]) => {
        const same = cats.filter((x) => x.kind === c.kind);
        const m = same.find((x) => normEq(x.name, c.name)) ?? bestNameMatch(c.name, same);
        return { key, name: c.name, kind: c.kind, rows: c.rows, subcategories: [...c.subcategories].slice(0, 8), suggestion: m?.id ?? null };
      }),
    sample: records.filter((r) => !existing(r)).slice(-25).reverse().map(publicRecord),
  };
}

const publicRecord = (r: MMRecord) => ({
  kind: r.kind,
  date: r.date,
  account: r.account,
  toAccount: r.toAccount,
  amount: r.kind === "transfer" ? -r.amount : r.amount * r.sign,
  currency: r.currency,
  category: r.category,
  subcategory: r.subcategory,
  note: r.note,
  description: r.description,
});

// ── Commit ────────────────────────────────────────────────────────────────
export type AccountTarget = number | { create: { name: string; type: string; currency: string } } | null;
export interface MMMapping {
  accountMap: Record<string, AccountTarget>;
  categoryMap: Record<string, number | "create" | null>;
}

const ACCOUNT_TYPES = new Set(["checking", "savings", "brokerage", "retirement", "cash", "credit_card", "loan", "property", "fixed_income", "other"]);

export function commitMoneyManager(rows: Table, filename: string, mapping: MMMapping) {
  const { records } = parseMoneyManager(rows);
  const fresh = records.filter((r) => !existing(r));
  const missing = new Set<string>();
  for (const r of fresh) {
    if (!(r.account in mapping.accountMap)) missing.add(r.account);
    if (r.kind === "transfer" && r.toAccount && !(r.toAccount in mapping.accountMap)) missing.add(r.toAccount);
  }
  if (missing.size) throw new HttpError(400, `Choose a FinManager account for: ${[...missing].slice(0, 5).join(", ")}`);

  const fx = fxRates();
  const convert = (cents: number, from: string, to: string) => (from === to ? cents : Math.round((cents * (fx[from] ?? 1)) / (fx[to] ?? 1)));

  const result = { batchId: "", inserted: { expense: 0, income: 0, transfer: 0, adjustment: 0 }, duplicates: records.length - fresh.length, skippedUnmapped: 0, createdAccounts: [] as number[], createdCategories: [] as number[] };
  let earliest: string | null = null;

  db.transaction(() => {
    const batch = createBatch("moneymanager", filename);
    result.batchId = batch;

    // Resolve / create accounts.
    const accId = new Map<string, { id: number; currency: string } | null>();
    const sortBase = (db.prepare("SELECT COALESCE(MAX(sort), 0) s FROM accounts").get() as { s: number }).s;
    let n = 0;
    for (const [name, target] of Object.entries(mapping.accountMap)) {
      if (target == null) accId.set(name, null);
      else if (typeof target === "number") {
        const a = db.prepare("SELECT id, currency FROM accounts WHERE id = ?").get(target) as { id: number; currency: string } | undefined;
        if (!a) throw new HttpError(400, `Unknown account #${target}`);
        accId.set(name, a);
      } else {
        const c = target.create;
        const type = ACCOUNT_TYPES.has(c.type) ? c.type : "checking";
        const cur = /^[A-Z]{3}$/.test(c.currency) ? c.currency : config.baseCurrency;
        const info = db.prepare("INSERT INTO accounts(name, institution, type, currency, opening_balance, sort) VALUES (?, ?, ?, ?, 0, ?)").run((c.name || name).slice(0, 80), null, type, cur, sortBase + ++n);
        const id = Number(info.lastInsertRowid);
        result.createdAccounts.push(id);
        accId.set(name, { id, currency: cur });
      }
    }

    // Resolve / create categories.
    const cats = db.prepare("SELECT id, name, kind FROM categories WHERE archived = 0").all() as { id: number; name: string; kind: string }[];
    const catId = new Map<string, number | null>();
    const sortCat = (db.prepare("SELECT COALESCE(MAX(sort), 0) s FROM categories").get() as { s: number }).s;
    let cn = 0;
    const resolveCat = (kind: string, name: string, sub: string): number | null => {
      if (sub) {
        const bySub = cats.find((c) => c.kind === kind && normEq(c.name, sub));
        if (bySub) return bySub.id;
      }
      const key = catKey(kind, name);
      if (catId.has(key)) return catId.get(key)!;
      const t = mapping.categoryMap[key];
      let id: number | null = null;
      if (typeof t === "number") id = cats.some((c) => c.id === t) ? t : null;
      else if (t === "create" && name) {
        const info = db
          .prepare("INSERT INTO categories(name, group_name, kind, icon, sort) VALUES (?, ?, ?, 'circle', ?)")
          .run(name.slice(0, 60), kind === "income" ? "Income" : "Other", kind, sortCat + ++cn);
        id = Number(info.lastInsertRowid);
        result.createdCategories.push(id);
        cats.push({ id, name, kind });
      }
      catId.set(key, id);
      return id;
    };

    const ins = db.prepare(
      "INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source, transfer_id, import_batch, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'csv', ?, ?, ?)",
    );
    for (const r of fresh) {
      const from = r.account ? accId.get(r.account) : null;
      const to = r.kind === "transfer" && r.toAccount ? accId.get(r.toAccount) : null;
      if (!from && !(r.kind === "transfer" && to)) {
        result.skippedUnmapped++;
        continue;
      }
      const merchant = (r.note || r.description || r.category || (r.kind === "transfer" ? "Transfer" : "")).replace(/\s+/g, " ").slice(0, 120);
      const note = [r.subcategory, r.note && r.description ? r.description : ""].filter(Boolean).join(" · ").slice(0, 500);
      if (r.kind === "transfer") {
        const tid = crypto.randomUUID();
        if (from) ins.run(r.date, from.id, -convert(r.amount, r.currency, from.currency), null, merchant, note, "transfer", tid, batch, r.extId);
        if (to) {
          const recv = r.toAmount != null && r.toCurrency ? convert(r.toAmount, r.toCurrency, to.currency) : convert(r.amount, r.currency, to.currency);
          ins.run(r.date, to.id, recv, null, merchant, note, "transfer", tid, batch, r.extId);
        }
      } else {
        const cents = convert(r.amount, r.currency, from!.currency) * r.sign;
        const cat = r.kind === "adjustment" ? null : resolveCat(r.kind, r.category, r.subcategory);
        ins.run(r.date, from!.id, cents, cat, merchant, note, r.kind, null, batch, r.extId);
        if (cat && merchant) learnMerchant(merchant, cat);
      }
      result.inserted[r.kind]++;
      if (!earliest || r.date < earliest) earliest = r.date;
    }
    finishBatch(batch, { format: "moneymanager", ...result, batchId: undefined, from: earliest, to: fresh.at(-1)?.date ?? null });
  })();

  if (earliest) scheduleRebuild(earliest);
  try {
    takeSnapshot();
  } catch {
    /* snapshot is best-effort */
  }
  return result;
}

