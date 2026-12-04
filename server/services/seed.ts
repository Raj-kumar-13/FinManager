import { db, setSetting } from "../db.js";
import { dueDateFor, closingDay, statementDate } from "./cards.js";
import { createPlacement } from "./placements.js";
import { bookCpf, saveCpfSettings } from "./cpf.js";
import { dateRange, replayHistory } from "./history.js";
import { config } from "../config.js";
import { localDate, today, toBase, fxRates } from "./ledger.js";
import { createInboxItem } from "./inbox.js";

export const DEFAULT_CATEGORIES: [group: string, name: string, icon: string, kind: "expense" | "income", budget: number][] = [
  ["Income", "Salary", "briefcase", "income", 0],
  ["Income", "Bonus", "award", "income", 0],
  ["Income", "Interest & Dividends", "percent", "income", 0],
  ["Income", "Other Income", "plus-circle", "income", 0],
  ["Fixed Bills", "Rent / Mortgage", "home", "expense", 2000_00],
  ["Fixed Bills", "Utilities", "zap", "expense", 150_00],
  ["Fixed Bills", "Phone & Internet", "wifi", "expense", 80_00],
  ["Fixed Bills", "Insurance", "shield", "expense", 220_00],
  ["Fixed Bills", "Subscriptions", "repeat", "expense", 40_00],
  ["Daily Essentials", "Groceries", "shopping-cart", "expense", 450_00],
  ["Daily Essentials", "Food & Dining", "utensils", "expense", 500_00],
  ["Daily Essentials", "Transport", "train", "expense", 180_00],
  ["Daily Essentials", "Health", "heart-pulse", "expense", 80_00],
  ["Lifestyle", "Shopping", "shopping-bag", "expense", 250_00],
  ["Lifestyle", "Entertainment", "clapperboard", "expense", 120_00],
  ["Lifestyle", "Travel", "plane", "expense", 300_00],
  ["Lifestyle", "Personal Care", "sparkles", "expense", 60_00],
  ["Lifestyle", "Gifts & Donations", "gift", "expense", 100_00],
  ["Other", "Fees & Charges", "receipt", "expense", 0],
  ["Other", "Miscellaneous", "circle", "expense", 100_00],
];

/**
 * Starter rules for common Singapore bank alerts. Bank templates change —
 * paste a real alert into the rule tester (Settings → Email parsing) to verify.
 */
export const STARTER_RULES = [
  {
    name: "DBS/POSB card alert",
    sender: "ibanking.alert@dbs.com",
    subject: "",
    pattern: String.raw`Date\s*&\s*Time:\s*(?<date>\d{1,2}\s+\w{3}(?:\s+\d{4})?).*?Amount:\s*(?<currency>[A-Z]{3})\s?(?<amount>[\d,]+\.\d{2}).*?To:\s*(?<merchant>[^\n]+)`,
    direction: "debit",
  },
  {
    name: "UOB card alert",
    sender: "unialerts@uobgroup.com",
    subject: "",
    pattern: String.raw`transaction of (?<currency>[A-Z]{3})\s?(?<amount>[\d,]+\.\d{2}).*?on (?<date>\d{1,2}[/\-]\d{1,2}[/\-]\d{2,4}) at (?<merchant>.+?)\.\s`,
    direction: "debit",
  },
  {
    name: "OCBC card alert",
    sender: "notifications@ocbc.com",
    subject: "",
    pattern: String.raw`(?<currency>SGD|USD)\s?(?<amount>[\d,]+\.\d{2}).*?at (?<merchant>.+?) on (?<date>\d{1,2}\s\w{3}\s?\d{0,4})`,
    direction: "debit",
  },
];

export function seedDefaults() {
  const hasCats = db.prepare("SELECT COUNT(*) n FROM categories").get() as { n: number };
  if (!hasCats.n) {
    const ins = db.prepare("INSERT INTO categories(group_name, name, icon, kind, budget, sort) VALUES (?, ?, ?, ?, ?, ?)");
    DEFAULT_CATEGORIES.forEach(([g, n, i, k, b], idx) => ins.run(g, n, i, k, b, idx));
  }
  const hasRules = db.prepare("SELECT COUNT(*) n FROM parse_rules").get() as { n: number };
  if (!hasRules.n) {
    const ins = db.prepare("INSERT INTO parse_rules(name, sender, subject, pattern, direction) VALUES (@name, @sender, @subject, @pattern, @direction)");
    for (const r of STARTER_RULES) ins.run(r);
  }
}

// ── Demo data ─────────────────────────────────────────────────────────────
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

export function isEmpty() {
  return !(db.prepare("SELECT COUNT(*) n FROM accounts").get() as { n: number }).n;
}

export function seedDemo() {
  if (!isEmpty()) throw new Error("Database already has accounts — refusing to seed demo data");
  seedDefaults();
  const rand = rng(42);
  const between = (a: number, b: number) => a + rand() * (b - a);
  const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
  const cat = (name: string) => (db.prepare("SELECT id FROM categories WHERE name = ?").get(name) as { id: number }).id;

  const base = config.baseCurrency;
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 12, 1);
  const iso = (d: Date) => localDate(d);

  db.transaction(() => {
    const acct = db.prepare("INSERT INTO accounts(name, institution, type, currency, opening_balance, color, sort) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const A = {
      dbs: Number(acct.run("Multiplier Account", "DBS", "checking", base, 8_000_00, "#ef4444", 0).lastInsertRowid),
      uob: Number(acct.run("One Account", "UOB", "savings", base, 25_000_00, "#3b82f6", 1).lastInsertRowid),
      hysa: Number(acct.run("FastSaver", "CIMB", "savings", base, 15_000_00, "#dc2626", 2).lastInsertRowid),
      cash: Number(acct.run("Wallet", "Cash", "cash", base, 150_00, "#a3a3a3", 3).lastInsertRowid),
      ibkr: Number(acct.run("Interactive Brokers", "IBKR", "brokerage", "USD", 30_000_00, "#e11d48", 4).lastInsertRowid),
      moomoo: Number(acct.run("Moomoo SG", "Moomoo", "brokerage", base, 20_000_00, "#f97316", 5).lastInsertRowid),
      cpf: Number(acct.run("CPF (OA + SA + MA)", "CPF Board", "retirement", base, 68_000_00, "#10b981", 6).lastInsertRowid),
      citi: Number(acct.run("Rewards Card", "Citi", "credit_card", base, 0, "#0ea5e9", 7).lastInsertRowid),
      uobCard: Number(acct.run("One Card", "UOB", "credit_card", base, 0, "#1d4ed8", 8).lastInsertRowid),
      tbills: Number(acct.run("SGS T-bills", "CDP", "fixed_income", base, 0, "#14b8a6", 9).lastInsertRowid),
      fd: Number(acct.run("Fixed Deposit", "CIMB", "fixed_income", base, 0, "#0d9488", 10).lastInsertRowid),
    };
    // Two cards on different billing cycles.
    const cycle = db.prepare("UPDATE accounts SET statement_day = ?, due_day = ?, credit_limit = ? WHERE id = ?");
    cycle.run(24, 14, 12_000_00, A.citi);
    cycle.run(5, 28, 8_000_00, A.uobCard);

    const tx = db.prepare(
      "INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source, transfer_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    // Subcategories: Travel → Flights / Hotels / Getting around.
    const travel = cat("Travel");
    const sub = db.prepare("INSERT INTO categories(group_name, name, icon, kind, sort, parent_id) VALUES ('Lifestyle', ?, 'plane', 'expense', 100, ?)");
    for (const n of ["Flights", "Hotels", "Getting around"]) sub.run(n, travel);
    const expense = (d: Date, acc: number, amt: number, c: string, m: string, source = "manual") =>
      tx.run(iso(d), acc, -Math.round(amt * 100), cat(c), m, "", "expense", source, null);
    const income = (d: Date, acc: number, amt: number, c: string, m: string) => tx.run(iso(d), acc, Math.round(amt * 100), cat(c), m, "", "income", "manual", null);
    const transfer = (d: Date, from: number, to: number, amt: number, note: string, received = amt) => {
      const id = `t${Math.floor(rand() * 1e12)}`;
      tx.run(iso(d), from, -Math.round(amt * 100), null, note, "", "transfer", "manual", id);
      tx.run(iso(d), to, Math.round(received * 100), null, note, "", "transfer", "manual", id);
    };

    const todayD = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    for (let m = 0; m <= 12; m++) {
      const y = start.getFullYear(),
        mo = start.getMonth() + m;
      const day = (d: number) => new Date(y, mo, d);
      const inPast = (d: Date) => d <= todayD;
      // Groceries & transport go on the UOB card (cashback categories), everything else on Citi.
      const card = (d: Date, amt: number, c: string, merchant: string, source = "manual") => {
        if (!inPast(d)) return;
        expense(d, c === "Groceries" || c === "Transport" ? A.uobCard : A.citi, amt, c, merchant, source);
      };
      if (inPast(day(1))) expense(day(1), A.dbs, 2000, "Rent / Mortgage", "Rent — landlord transfer");
      if (inPast(day(3))) card(day(3), between(95, 165), "Utilities", "SP Group");
      card(day(5), 45, "Phone & Internet", "Singtel");
      if (inPast(day(6))) expense(day(6), A.dbs, 212.4, "Insurance", "Great Eastern");
      card(day(8), 19.98, "Subscriptions", "Netflix");
      card(day(9), 10.98, "Subscriptions", "Spotify");
      if (inPast(day(25))) {
        income(day(25), A.dbs, 6800, "Salary", "Acme Pte Ltd — Salary");
        if (m % 12 === 11) income(day(25), A.dbs, 6800, "Bonus", "Acme Pte Ltd — 13th month bonus");
        transfer(day(26), A.dbs, A.uob, 300, "Monthly savings sweep");
      }
      // Monthly investing: deposits into the brokerage apps (before the buys on the 5th).
      if (inPast(day(3))) {
        transfer(day(3), A.dbs, A.ibkr, 1000, "Deposit to IBKR", Math.round((1000 / 1.34) * 100) / 100);
        transfer(day(3), A.dbs, A.moomoo, 600, "Deposit to Moomoo");
      }
      if (inPast(day(28))) income(day(28), A.uob, between(55, 75), "Interest & Dividends", "UOB One interest");
      if (inPast(day(28))) income(day(28), A.hysa, between(35, 45), "Interest & Dividends", "CIMB interest");

      for (let w = 0; w < 4; w++) card(day(2 + w * 7), between(60, 140), "Groceries", pick(["NTUC FairPrice", "Cold Storage", "Sheng Siong", "Don Don Donki"]), pick(["manual", "email"]));
      for (let i = 0; i < 24; i++) {
        const d = day(1 + Math.floor(rand() * 28));
        if (!inPast(d)) continue;
        const merchant = pick(["GrabFood", "Toast Box", "Kopitiam", "Ya Kun", "foodpanda", "Hawker — chicken rice", "Starbucks", "Saizeriya"]);
        if (merchant.startsWith("Hawker") || merchant === "Kopitiam") expense(d, A.cash, between(4, 9), "Food & Dining", merchant);
        else card(d, between(6, 38), "Food & Dining", merchant, pick(["manual", "email"]));
      }
      for (let i = 0; i < 12; i++) card(day(1 + Math.floor(rand() * 28)), between(1.2, 22), "Transport", pick(["SimplyGo", "SimplyGo", "Grab", "Gojek"]), "email");
      for (let i = 0; i < 3; i++) card(day(1 + Math.floor(rand() * 28)), between(15, 120), "Shopping", pick(["Shopee", "Lazada", "Uniqlo", "IKEA"]), "email");
      card(day(14), between(15, 60), "Entertainment", pick(["Golden Village", "Steam", "Shaw Theatres"]));
      card(day(16), between(30, 90), "Health", pick(["Guardian", "Watsons", "Raffles Medical"]));
      if (m % 4 === 1) {
        card(day(18), between(250, 700), "Flights", pick(["Scoot", "Singapore Airlines", "AirAsia"]));
        card(day(19), between(150, 500), "Hotels", pick(["Agoda", "Booking.com", "Airbnb"]));
        card(day(19), between(20, 80), "Getting around", pick(["Grab (overseas)", "Klook rail pass"]));
      }
      // Monthly investing: a standing transfer into the broker (counts as invested, not spent).
      if (inPast(day(26))) transfer(day(26), A.dbs, A.moomoo, 500, "Monthly investing");
      card(day(20), between(25, 60), "Personal Care", pick(["Supercuts", "Sephora"]));
      if (inPast(day(10))) transfer(day(10), A.dbs, A.cash, 200, "ATM withdrawal");
    }

    // Card bills: pay each statement in full three days before it's due.
    const todayIso = iso(todayD);
    const owedAt = db.prepare("SELECT COALESCE(-SUM(amount), 0) owed FROM transactions WHERE account_id = ? AND date <= ?");
    for (const [cardId, sd, dd, label] of [[A.citi, 24, 14, "Citi card payment"], [A.uobCard, 5, 28, "UOB card payment"]] as const) {
      for (let k = 13; k >= 0; k--) {
        const closed = statementDate(closingDay(sd), todayIso, k);
        const payDay = new Date(`${dueDateFor(closed, closingDay(sd), dd)}T12:00:00`);
        payDay.setDate(payDay.getDate() - 3);
        if (payDay > todayD) continue;
        const owed = (owedAt.get(cardId, closed) as { owed: number }).owed;
        if (owed > 0) transfer(payDay, A.dbs, cardId, owed / 100, label);
      }
    }

    // Securities + trades
    const sec = db.prepare("INSERT INTO securities(symbol, name, asset_class, region, sector, currency, price, prev_close, price_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))");
    const S: [string, string, string, string, string, string, number][] = [
      ["VOO", "Vanguard S&P 500 ETF", "etf", "US", "Broad Market", "USD", 612.4],
      ["AAPL", "Apple Inc.", "equity", "US", "Technology", "USD", 248.1],
      ["MSFT", "Microsoft Corp.", "equity", "US", "Technology", "USD", 498.7],
      ["NVDA", "NVIDIA Corp.", "equity", "US", "Technology", "USD", 182.3],
      ["ES3.SI", "SPDR Straits Times Index ETF", "etf", "SG", "Broad Market", "SGD", 4.21],
      ["D05.SI", "DBS Group Holdings", "equity", "SG", "Financials", "SGD", 52.8],
      ["A17U.SI", "CapitaLand Ascendas REIT", "reit", "SG", "Real Estate", "SGD", 2.71],
    ];
    for (const [sym, name, cls, region, sector, cur, price] of S) sec.run(sym, name, cls, region, sector, cur, price, price * (1 + (rand() - 0.5) * 0.02));

    const trade = db.prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const buy = (monthsAgo: number, acc: number, sym: string, qty: number, priceFactor: number) => {
      const p = S.find((s) => s[0] === sym)![6] * priceFactor;
      trade.run(iso(new Date(now.getFullYear(), now.getMonth() - monthsAgo, 5)), acc, sym, "buy", qty, Math.round(p * 100) / 100, acc === A.ibkr ? 1 : 0.99);
    };
    for (let i = 12; i >= 1; i--) buy(i, A.ibkr, "VOO", 3, 0.82 + (12 - i) * 0.014);
    buy(11, A.ibkr, "AAPL", 25, 0.86);
    buy(9, A.ibkr, "MSFT", 12, 0.9);
    buy(7, A.ibkr, "NVDA", 40, 0.7);
    buy(3, A.ibkr, "NVDA", 15, 1.08);
    trade.run(iso(new Date(now.getFullYear(), now.getMonth() - 1, 20)), A.ibkr, "NVDA", "sell", 10, 189.5, 1);
    for (let i = 12; i >= 2; i -= 2) buy(i, A.moomoo, "ES3.SI", 500, 0.9 + (12 - i) * 0.01);
    buy(10, A.moomoo, "D05.SI", 200, 0.82);
    buy(6, A.moomoo, "A17U.SI", 2000, 1.04);
    trade.run(iso(new Date(now.getFullYear(), now.getMonth() - 2, 15)), A.moomoo, "D05.SI", "dividend", 0, 108, 0);

    db.prepare("INSERT INTO fx_rates(currency, rate) VALUES ('USD', 1.34) ON CONFLICT(currency) DO NOTHING").run();

    // T-bills rolled every 6 months, plus a 12-month fixed deposit.
    const tbill = (start: Date, face: number, y: number) => {
      const maturity = new Date(start);
      maturity.setDate(maturity.getDate() + 182);
      const cost = Math.round((face / (1 + (y * 182) / 365)) * 100);
      createPlacement({ accountId: A.tbills, kind: "tbill", label: `6-month T-bill ${iso(start).slice(2, 7).replace("-", "")}`, startDate: iso(start), maturityDate: iso(maturity), principal: cost, maturityValue: face * 100, rate: y });
      return maturity;
    };
    const firstMatures = tbill(new Date(now.getFullYear(), now.getMonth() - 11, 14), 20_000, 0.0335);
    tbill(new Date(firstMatures.getFullYear(), firstMatures.getMonth(), firstMatures.getDate() + 1), 20_000, 0.0291); // rolled over
    tbill(new Date(now.getFullYear(), now.getMonth() - 2, 9), 5_000, 0.0268);
    const fdStart = new Date(now.getFullYear(), now.getMonth() - 7, 2);
    const fdEnd = new Date(fdStart.getFullYear() + 1, fdStart.getMonth(), fdStart.getDate());
    createPlacement({ accountId: A.fd, kind: "fd", label: "12-month promo FD", startDate: iso(fdStart), maturityDate: iso(fdEnd), principal: 10_000_00, maturityValue: Math.round(10_000_00 * (1 + 0.028)), rate: 0.028 });

    // CPF: credited on the 18th for the previous month's salary, derived from take-home pay.
    saveCpfSettings({ enabled: true, accountId: A.cpf, mode: "salary", day: 18, since: iso(start).slice(0, 7) });
    bookCpf();

    // Back-fill daily snapshots so the trajectory charts have history.
    backfillSnapshots(start, rand);
    setSetting("demo", true);
    setSetting("historyVersion", 2);

    // A few unreviewed bank alerts for the Action Inbox.
    const rules = db.prepare("SELECT id FROM parse_rules WHERE name LIKE 'DBS%'").get() as { id: number } | undefined;
    if (rules) db.prepare("UPDATE parse_rules SET account_id = ? WHERE id = ?").run(A.dbs, rules.id);
    db.prepare("UPDATE parse_rules SET account_id = ? WHERE name LIKE 'UOB%'").run(A.uob);
    const d0 = today();
    const demoAlerts = [
      { m: "GRABFOOD*SG", amt: -18.5, from: "ibanking.alert@dbs.com", acc: A.dbs, conf: 0.9, subj: "Card Transaction Alert" },
      { m: "NTUC FAIRPRICE - TAMPINES", amt: -42.1, from: "unialerts@uobgroup.com", acc: A.uob, conf: 0.98, subj: "UOB - Transaction Alert" },
      { m: "", amt: -128.0, from: "alerts@someotherbank.com", acc: null, conf: 0.55, subj: "You made a payment" },
    ];
    demoAlerts.forEach((a, i) =>
      createInboxItem({
        source: "email",
        messageId: `demo-${i}-${Date.now()}`,
        sender: a.from,
        subject: a.subj,
        raw:
          i === 0
            ? `Transaction Alerts\nDate & Time: ${new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short" })} 12:41 (SGT)\nAmount: SGD18.50\nFrom: DBS/POSB card ending 1234\nTo: GRABFOOD*SG\n\nIf unauthorised, please call 1800 111 1111.`
            : i === 1
              ? `A transaction of SGD 42.10 was made with your UOB Card ending 5678 on ${new Date().toLocaleDateString("en-GB")} at NTUC FAIRPRICE - TAMPINES. If unauthorised, please call 24/7 Fraud Hotline now.`
              : `Dear customer, a payment of $128.00 was made from your account. Thank you for banking with us.`,
        date: d0,
        merchant: a.m,
        amount: Math.round(a.amt * 100),
        currency: base,
        accountId: a.acc,
        confidence: a.conf,
        parser: i === 2 ? "heuristic" : i === 0 ? "rule:DBS/POSB card alert" : "rule:UOB card alert",
      }),
    );
    // Demo should show the review flow, so un-approve anything auto-approved above.
    db.prepare("UPDATE inbox_items SET status = 'pending' WHERE status = 'approved' AND message_id LIKE 'demo-%'").run();
    db.prepare("DELETE FROM transactions WHERE id IN (SELECT transaction_id FROM inbox_items WHERE message_id LIKE 'demo-%' AND transaction_id IS NOT NULL)").run();
    db.prepare("UPDATE inbox_items SET transaction_id = NULL WHERE message_id LIKE 'demo-%'").run();
  })();
}

/** Re-generate demo history after live prices arrive, so the series ends at the real price (no jump). */
export function rebackfillDemo() {
  const first = (db.prepare("SELECT MIN(date) d FROM transactions").get() as { d: string }).d;
  if (first) backfillSnapshots(new Date(`${first}T12:00:00`), rng(7));
}

/** Synthetic daily price paths that end at today's price, then a full replay — no network needed. */
function backfillSnapshots(start: Date, rand: () => number) {
  const fx = fxRates();
  const days = dateRange(localDate(start), localDate(new Date()));
  const secs = db.prepare("SELECT symbol, price FROM securities").all() as { symbol: string; price: number }[];
  const paths = new Map<string, number[]>();
  for (const s of secs) {
    const path = new Array<number>(days.length);
    let p = s.price;
    for (let i = days.length - 1; i >= 0; i--) {
      path[i] = p;
      p = p / (1 + 0.0006 + (rand() - 0.5) * 0.022);
    }
    paths.set(s.symbol, path);
  }
  replayHistory(
    days,
    (sym, i) => paths.get(sym)?.[i] ?? null,
    (cur) => fx[cur] ?? 1,
  );
}
