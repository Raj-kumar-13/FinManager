import { beforeAll, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";

vi.mock("./services/prices.js", async (orig) => ({
  ...(await orig<typeof import("./services/prices.js")>()),
  lookupSecurity: vi.fn(async () => {
    throw new Error("offline in tests");
  }),
}));
vi.mock("./services/history.js", async (orig) => ({ ...(await orig<typeof import("./services/history.js")>()), scheduleRebuild: vi.fn() }));

const { db } = await import("./db.js");
const { readTable, parseDateTime, num, detectDayOrder } = await import("./services/fileImports/common.js");
const { parseMoneyManager, previewMoneyManager, commitMoneyManager } = await import("./services/fileImports/moneyManager.js");
const { parseBroker, previewBroker, commitBroker, suggestYahoo } = await import("./services/fileImports/broker.js");
const { listBatches, undoBatch } = await import("./services/fileImports/batches.js");

const enc = (s: string) => new TextEncoder().encode(s);

function account(name: string, type: string, currency = "SGD") {
  return Number(db.prepare("INSERT INTO accounts(name, institution, type, currency) VALUES (?, ?, ?, ?)").run(name, null, type, currency).lastInsertRowid);
}
function category(name: string, kind = "expense") {
  const row = db.prepare("SELECT id FROM categories WHERE name = ? AND kind = ?").get(name, kind) as { id: number } | undefined;
  return row?.id ?? Number(db.prepare("INSERT INTO categories(name, kind) VALUES (?, ?)").run(name, kind).lastInsertRowid);
}

describe("cell helpers", () => {
  it.each([
    ["1,234.56", 1234.56],
    ["(12.50)", -12.5],
    ["-3", -3],
    ["USD 4.20", 4.2],
    ["1.234,56", 1234.56],
    ["1,000", 1000],
    ["abc", null],
  ])("num(%s) = %s", (raw, v) => expect(num(raw)).toBe(v));
  it("parses Excel serial dates with time", () => expect(parseDateTime(45366.5)).toEqual({ date: "2024-03-15", time: "12:00:00" }));
  it("detects month-first files", () => expect(detectDayOrder(["03/15/2024", "04/01/2024"])).toBe("mdy"));
  it("handles yyyy/mm/dd and compact dates", () => {
    expect(parseDateTime("2024/03/15 10:30:00 SGT")?.date).toBe("2024-03-15");
    expect(parseDateTime("20240315")?.date).toBe("2024-03-15");
    expect(parseDateTime("Mar 15, 2024 10:30:00 ET")?.date).toBe("2024-03-15");
  });
});

// ── Money Manager ─────────────────────────────────────────────────────────
const MM_HEADER = ["Period", "Accounts", "Category", "Subcategory", "Note", "SGD", "Income/Expense", "Description", "Amount", "Currency", "Accounts"];
const MM_ROWS = [
  ["01/11/2026 08:00:00", "DBS", "Salary", "", "ACME Pte Ltd", 5000, "Income", "", 5000, "SGD", 5000],
  ["02/11/2026 12:30:00", "Citi Rewards", "Food", "Lunch", "Toast Box", 6.5, "Exp.", "kaya set", 6.5, "SGD", 6.5],
  ["02/11/2026 12:30:00", "Citi Rewards", "Food", "Lunch", "Toast Box", 6.5, "Exp.", "kaya set", 6.5, "SGD", 6.5], // same coffee twice
  ["03/11/2026 09:00:00", "DBS", "Citi Rewards", "", "Card bill", 13, "Transfer-Out", "", 13, "SGD", 13],
  ["03/11/2026 09:00:00", "Citi Rewards", "DBS", "", "Card bill", 13, "Transfer-In", "", 13, "SGD", 13],
  ["04/11/2026 10:00:00", "Cash", "Modified Bal.", "", "", 20, "Expense", "", 20, "SGD", 20],
  ["15/11/2026 10:00:00", "DBS", "Groceries", "", "FairPrice", 85.2, "Expense", "", 85.2, "SGD", 85.2],
];

function mmXlsx(rows: unknown[][]) {
  const ws = XLSX.utils.aoa_to_sheet([MM_HEADER, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

describe("Money Manager import", () => {
  let dbs: number;
  beforeAll(() => {
    dbs = account("DBS Multiplier", "checking");
    category("Groceries");
  });

  it("parses rows, pairs transfers and marks balance edits as adjustments", () => {
    const { records } = parseMoneyManager(readTable(mmXlsx(MM_ROWS), "mm.xlsx"));
    expect(records.map((r) => r.kind)).toEqual(["income", "expense", "expense", "transfer", "adjustment", "expense"]);
    const t = records.find((r) => r.kind === "transfer")!;
    expect([t.account, t.toAccount, t.amount]).toEqual(["DBS", "Citi Rewards", 1300]);
    expect(records[1].extId).not.toBe(records[2].extId);
    expect(records.find((r) => r.kind === "adjustment")!.sign).toBe(-1);
  });

  it("previews with account & category suggestions", () => {
    const p = previewMoneyManager(readTable(mmXlsx(MM_ROWS), "mm.xlsx"), "mm.xlsx");
    expect(p.counts).toEqual({ expense: 3, income: 1, transfer: 1, adjustment: 1 });
    expect(p.dateRange).toEqual({ from: "2026-11-01", to: "2026-11-15" });
    const acc = Object.fromEntries(p.accounts.map((a) => [a.name, a]));
    expect(acc["DBS"].suggestion).toBe(dbs);
    expect(acc["Citi Rewards"].guessedType).toBe("checking");
    expect(acc["Cash"].guessedType).toBe("cash");
    expect(p.categories.find((c) => c.name === "Groceries")?.suggestion).toBe(category("Groceries"));
  });

  it("commits, de-duplicates a re-import (CSV too) and undoes", () => {
    const rows = readTable(mmXlsx(MM_ROWS), "mm.xlsx");
    const mapping = {
      accountMap: { DBS: dbs, "Citi Rewards": { create: { name: "Citi Rewards", type: "credit_card", currency: "SGD" } }, Cash: null },
      categoryMap: { "income|Salary": "create" as const, "expense|Food": "create" as const, "expense|Groceries": category("Groceries") },
    };
    const r = commitMoneyManager(rows, "mm.xlsx", mapping);
    expect(r.inserted).toEqual({ expense: 3, income: 1, transfer: 1, adjustment: 0 });
    expect(r.skippedUnmapped).toBe(1);
    const card = r.createdAccounts[0];
    expect((db.prepare("SELECT SUM(amount) s FROM transactions WHERE account_id = ?").get(card) as { s: number }).s).toBe(-1300 + 1300);
    const legs = db.prepare("SELECT account_id, amount FROM transactions WHERE import_batch = ? AND kind = 'transfer' ORDER BY amount").all(r.batchId);
    expect(legs).toEqual([
      { account_id: dbs, amount: -1300 },
      { account_id: card, amount: 1300 },
    ]);
    const lunch = db.prepare("SELECT merchant, note FROM transactions WHERE import_batch = ? AND amount = -650 LIMIT 1").get(r.batchId);
    expect(lunch).toEqual({ merchant: "Toast Box", note: "Lunch · kaya set" });

    // The same data again, as CSV (dates as text) with one new row → only the new row lands.
    const csv = [MM_HEADER, ...MM_ROWS, ["20/11/2026 10:00:00", "DBS", "Groceries", "", "Sheng Siong", 12, "Expense", "", 12, "SGD", 12]]
      .map((row) => row.map((c) => (typeof c === "string" && c.includes(",") ? `"${c}"` : c)).join(","))
      .join("\n");
    const again = previewMoneyManager(readTable(enc(csv), "mm.csv"), "mm.csv");
    expect(again.duplicates).toBe(5); // income, 2 lunches, the paired transfer, groceries (the unmapped Cash edit never landed)
    const r2 = commitMoneyManager(readTable(enc(csv), "mm.csv"), "mm.csv", { ...mapping, accountMap: { ...mapping.accountMap, "Citi Rewards": card } });
    expect(r2.inserted.expense).toBe(1);

    expect(listBatches()[0].id).toBe(r2.batchId);
    undoBatch(r2.batchId);
    const u = undoBatch(r.batchId);
    expect(u.transactions).toBe(6); // 4 + both transfer legs
    expect(db.prepare("SELECT id FROM accounts WHERE id = ?").get(card)).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE external_id LIKE 'mm:%'").get()).toEqual({ n: 0 });
  });
});

describe("Money Manager review: edit, remove, subcategories", () => {
  // Distinct dates / names so these rows never collide with other tests' external ids.
  const ROWS = [
    ["01/07/2025 08:00:00", "zz-OCBC", "Travel", "Flight", "Scoot", 320, "Expense", "SIN-BKK", 320, "SGD", 320],
    ["02/07/2025 09:00:00", "zz-OCBC", "Travel", "Hotel", "Agoda", 410, "Expense", "", 410, "SGD", 410],
    ["03/07/2025 10:00:00", "zz-OCBC", "Travel", "Taxi", "Grab", 18, "Expense", "", 18, "SGD", 18],
    ["04/07/2025 11:00:00", "zz-OCBC", "Food", "", "Kopitiam", 5, "Expense", "", 5, "SGD", 5],
    ["05/07/2025 12:00:00", "zz-OCBC", "zz-Wallet", "", "Top up", 50, "Transfer-Out", "", 50, "SGD", 50],
    ["05/07/2025 12:00:00", "zz-Wallet", "zz-OCBC", "", "Top up", 50, "Transfer-In", "", 50, "SGD", 50],
  ];
  let ocbc: number, wallet: number, travel: number, hotel: number;
  const rows = () => readTable(mmXlsx(ROWS), "rev.xlsx");
  beforeAll(() => {
    ocbc = account("zz-OCBC", "checking");
    wallet = account("zz-Wallet", "cash");
    travel = category("zz-Travel");
    hotel = Number(db.prepare("INSERT INTO categories(name, kind, parent_id) VALUES ('Hotel', 'expense', ?)").run(travel).lastInsertRowid);
  });
  const base = () => ({ accountMap: { "zz-OCBC": ocbc, "zz-Wallet": wallet }, categoryMap: { "expense|Travel": travel, "expense|Food": category("Food") } });

  it("previews every row with a stable id, status and subcategory suggestions", () => {
    const p = previewMoneyManager(rows(), "rev.xlsx");
    expect(p.rows).toHaveLength(5); // the transfer pair is one row
    expect(p.rows.every((r) => r.status === "new" && r.id.startsWith("mm:"))).toBe(true);
    expect(p.rows.find((r) => r.kind === "transfer")).toMatchObject({ account: "zz-OCBC", toAccount: "zz-Wallet", merchant: "Top up" });
    expect(p.rows.find((r) => r.subcategory === "Flight")).toMatchObject({ merchant: "Scoot", note: "SIN-BKK" });
    const t = p.categories.find((c) => c.name === "Travel")!;
    expect(t.suggestion).toBe(travel);
    expect(Object.fromEntries(t.subcategories.map((s) => [s.name, s.suggestion]))).toEqual({ Flight: null, Hotel: hotel, Taxi: null });
  });

  it("applies edits and removals, remembers removals, and keeps dedup on edited rows", () => {
    const p = previewMoneyManager(rows(), "rev.xlsx");
    const id = (pred: (r: (typeof p.rows)[number]) => boolean) => p.rows.find(pred)!.id;
    const flight = id((r) => r.subcategory === "Flight"),
      taxi = id((r) => r.subcategory === "Taxi"),
      transfer = id((r) => r.kind === "transfer"),
      food = id((r) => r.category === "Food");
    const r = commitMoneyManager(rows(), "rev.xlsx", {
      ...base(),
      subcategoryMap: { "expense|Travel|Flight": "create", "expense|Travel|Hotel": hotel, "expense|Travel|Taxi": "parent" },
      overrides: { [flight]: { merchant: "  Scoot   TR 612 ", note: "Bangkok trip" }, [transfer]: { skip: true }, [food]: { skip: true } },
    });
    expect(r).toMatchObject({ inserted: { expense: 3, income: 0, transfer: 0, adjustment: 0 }, removed: 2, edited: 1 });
    // The removed transfer pair: neither leg landed.
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE external_id = ?").get(transfer)).toEqual({ n: 0 });

    const got = db.prepare("SELECT t.merchant, t.note, c.name cat, c.parent_id FROM transactions t LEFT JOIN categories c ON c.id = t.category_id WHERE t.import_batch = ? ORDER BY t.date").all(r.batchId);
    expect(got).toEqual([
      { merchant: "Scoot TR 612", note: "Bangkok trip", cat: "Flight", parent_id: travel },
      { merchant: "Agoda", note: "", cat: "Hotel", parent_id: travel },
      { merchant: "Grab", note: "Taxi", cat: "zz-Travel", parent_id: null }, // "use parent only" keeps the subcategory in the note
    ]);
    expect(r.createdCategories).toHaveLength(1);
    const flightCat = r.createdCategories[0];
    expect(db.prepare("SELECT group_name, kind FROM categories WHERE id = ?").get(flightCat)).toEqual(db.prepare("SELECT group_name, kind FROM categories WHERE id = ?").get(travel));
    // Learned rule uses the edited text.
    expect(db.prepare("SELECT COUNT(*) n FROM merchant_rules WHERE category_id = ? AND pattern = 'scoot tr'").get(flightCat)).toEqual({ n: 1 });

    // Re-import: edited row is still a duplicate, removed rows come back as "skipped", and stay out by default.
    const again = previewMoneyManager(rows(), "rev.xlsx");
    const status = Object.fromEntries(again.rows.map((x) => [x.id, x.status]));
    expect(status[flight]).toBe("duplicate");
    expect([status[transfer], status[food]]).toEqual(["skipped", "skipped"]);
    expect(again.previouslyRemoved).toBe(2);
    const r2 = commitMoneyManager(rows(), "rev.xlsx", base());
    expect(r2).toMatchObject({ inserted: { expense: 0, transfer: 0 }, removed: 2, duplicates: 3 });

    // Restore one removed row.
    const r3 = commitMoneyManager(rows(), "rev.xlsx", { ...base(), overrides: { [transfer]: { skip: false } } });
    expect(r3.inserted.transfer).toBe(1);
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE external_id = ?").get(transfer)).toEqual({ n: 2 });
    expect(db.prepare("SELECT 1 x FROM import_skips WHERE external_id = ?").get(transfer)).toBeUndefined();
    expect(db.prepare("SELECT 1 x FROM import_skips WHERE external_id = ?").get(food)).toEqual({ x: 1 });

    // Undo the restore → the removal is remembered again; undo the first import → its subcategory & removals go.
    undoBatch(r3.batchId);
    expect(db.prepare("SELECT 1 x FROM import_skips WHERE external_id = ?").get(transfer)).toEqual({ x: 1 });
    undoBatch(r2.batchId);
    undoBatch(r.batchId);
    expect(db.prepare("SELECT id FROM categories WHERE id = ?").get(flightCat)).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) n FROM import_skips WHERE external_id IN (?, ?)").get(transfer, food)).toEqual({ n: 0 });
    expect(previewMoneyManager(rows(), "rev.xlsx").rows.every((x) => x.status === "new")).toBe(true);
  });

  it("creates a parent and its subcategories together, and undo removes both", () => {
    const r = commitMoneyManager(rows(), "rev.xlsx", {
      accountMap: { "zz-OCBC": ocbc, "zz-Wallet": wallet },
      categoryMap: { "expense|Travel": "create", "expense|Food": null },
      subcategoryMap: { "expense|Travel|Flight": "create", "expense|Travel|Hotel": "create", "expense|Travel|Taxi": "create" },
    });
    expect(r.createdCategories).toHaveLength(4);
    const parent = db.prepare("SELECT id FROM categories WHERE id = ? AND parent_id IS NULL AND name = 'Travel'").get(r.createdCategories[0]) as { id: number };
    expect(parent).toBeTruthy();
    expect(db.prepare("SELECT COUNT(*) n FROM categories WHERE parent_id = ?").get(parent.id)).toEqual({ n: 3 });
    const food = db.prepare("SELECT category_id, note FROM transactions WHERE import_batch = ? AND merchant = 'Kopitiam'").get(r.batchId);
    expect(food).toEqual({ category_id: null, note: "" });
    undoBatch(r.batchId);
    expect(db.prepare("SELECT COUNT(*) n FROM categories WHERE id IN (" + r.createdCategories.join(",") + ")").get()).toEqual({ n: 0 });
  });
});

// ── Brokers ───────────────────────────────────────────────────────────────
const IBKR_ACTIVITY = `Statement,Header,Field Name,Field Value
Statement,Data,Title,Activity Statement
Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code
Trades,Data,Order,Stocks,USD,AAPL,"2026-03-02, 10:15:00",10,180.5,181,-1805,-1.0,1806,0,5,O
Trades,Data,Order,Stocks,USD,AAPL,"2026-06-02, 10:15:00",-4,200,200,800,-1.02,-722.4,76.58,0,C
Trades,Data,Order,Stocks,SGD,D05,"2026-04-01, 09:30:00","1,000",35.2,35.3,-35200,-12.5,35212.5,0,100,O
Trades,SubTotal,,Stocks,USD,AAPL,,6,,,-1005,-2.02,,,,
Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,,Proceeds,Comm in USD,,,MTM in USD,Code
Trades,Data,Order,Forex,USD,USD.SGD,"2026-03-01, 09:00:00",1000,1.34,,-1340,-2,,,0,
Dividends,Header,Currency,Date,Description,Amount
Dividends,Data,USD,2026-05-15,AAPL(US0378331005) Cash Dividend USD 0.25 per Share (Ordinary Dividend),2.5
Dividends,Data,Total,,,2.5
Withholding Tax,Header,Currency,Date,Description,Amount,Code
Withholding Tax,Data,USD,2026-05-15,AAPL(US0378331005) Cash Dividend USD 0.25 per Share - US Tax,-0.75,
Deposits & Withdrawals,Header,Currency,Settle Date,Description,Amount
Deposits & Withdrawals,Data,USD,2026-02-27,Electronic Fund Transfer,5000
Deposits & Withdrawals,Data,Total,,,5000
Fees,Header,Subtitle,Currency,Date,Description,Amount
Fees,Data,Other Fees,USD,2026-03-03,Market data fee,-1.5
Interest,Header,Currency,Date,Description,Amount
Interest,Data,USD,2026-03-05,USD Credit Interest for Feb-2026,0.42
Financial Instrument Information,Header,Asset Category,Symbol,Description,Conid,Security ID,Listing Exch,Multiplier,Type,Code
Financial Instrument Information,Data,Stocks,AAPL,APPLE INC,265598,US0378331005,NASDAQ,1,COMMON,
Financial Instrument Information,Data,Stocks,D05,DBS GROUP HOLDINGS LTD,1234,SG1L01001701,SGX,1,COMMON,
`;

const IBKR_FLEX = `"ClientAccountID","CurrencyPrimary","AssetClass","Symbol","Description","ListingExchange","TradeDate","Quantity","TradePrice","IBCommission","Buy/Sell"
"U123","USD","STK","MSFT","MICROSOFT CORP","NASDAQ","20260310","5","400.1","-1","BUY"
"U123","HKD","STK","700","TENCENT","SEHK","20260311","100","380","-18","BUY"
"U123","USD","CASH","USD.SGD","","IDEALFX","20260311","100","1.34","-2","BUY"
`;

const MOOMOO = `Side,Symbol,Name,Order Price,Order Qty,Status,Filled@Avg Price,Fill Time,Currency,Market,Commission,Platform Fees,Settlement Fees,GST,Total
Buy,D05,DBS,35.00,200,Filled,200@35.000,2026/04/02 10:00:00 SGT,SGD,SG,0.99,1.00,0.80,0.25,7003.04
Sell,US.NVDA,NVIDIA,150,10,Filled,10@150.50,"Apr 3, 2026 10:00:00 ET",USD,,0.99,1.00,0.02,,1503.00
Buy,AAPL,Apple,170,5,Cancelled,0@0,2026/04/04 10:00:00,USD,US,0,0,0,0,0
`;

describe("broker imports", () => {
  it("suggests Yahoo symbols", () => {
    expect(suggestYahoo("D05", "SG", "SGD")).toBe("D05.SI");
    expect(suggestYahoo("700", "SEHK", "HKD")).toBe("0700.HK");
    expect(suggestYahoo("BRK B", "NYSE", "USD")).toBe("BRK-B");
    expect(suggestYahoo("AAPL", "NASDAQ", "USD")).toBe("AAPL");
    expect(suggestYahoo("ES3", "", "SGD")).toBe("ES3.SI");
  });

  it("parses an IBKR activity statement", () => {
    const p = parseBroker(readTable(enc(IBKR_ACTIVITY), "a.csv"));
    expect(p.format).toBe("ibkr-activity");
    const trades = p.records.filter((r) => r.kind === "trade");
    expect(trades).toHaveLength(3);
    expect(trades[1]).toMatchObject({ side: "sell", quantity: 4, price: 200, fees: 1.02 });
    expect(trades[2]).toMatchObject({ symbol: "D05", market: "SGX", quantity: 1000, fees: 12.5 });
    expect(p.records.find((r) => r.kind === "dividend")).toMatchObject({ amount: 2.5, tax: 0.75 });
    expect(p.records.filter((r) => r.kind === "cash").map((r) => r.kind === "cash" && r.cashKind)).toEqual(["deposit", "fee", "interest"]);
    expect(p.skipped).toEqual([{ reason: "Currency conversions (Forex)", count: 1 }]);
  });

  it("parses IBKR flex and Moomoo exports", () => {
    const f = parseBroker(readTable(enc(IBKR_FLEX), "f.csv"));
    expect(f.format).toBe("ibkr-flex");
    expect(f.records).toHaveLength(2);
    expect(f.records[1]).toMatchObject({ symbol: "700", market: "SEHK", fees: 18, date: "2026-03-11" });
    const m = parseBroker(readTable(enc(MOOMOO), "m.csv"));
    expect(m.format).toBe("moomoo");
    expect(m.records).toHaveLength(2);
    expect(m.records[0]).toMatchObject({ side: "buy", symbol: "D05", quantity: 200, price: 35, fees: 3.04, date: "2026-04-02" });
    expect(m.records[1]).toMatchObject({ side: "sell", symbol: "NVDA", market: "US", quantity: 10, price: 150.5, fees: 2.01 });
    expect(m.skipped[0]).toMatchObject({ count: 1 });
  });

  it("commits trades, fills fees on a matching manual trade, de-duplicates and undoes", async () => {
    const ibkr = account("IBKR test", "brokerage", "USD");
    const bank = account("Bank for IBKR", "checking", "SGD");
    db.prepare("INSERT OR IGNORE INTO securities(symbol, name, currency, price) VALUES ('AAPL', 'Apple', 'USD', 200)").run();
    // The user typed the first buy by hand, without fees.
    const manual = Number(db.prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees) VALUES ('2026-03-02', ?, 'AAPL', 'buy', 10, 180.5, 0)").run(ibkr).lastInsertRowid);

    const rows = readTable(enc(IBKR_ACTIVITY), "a.csv");
    const prev = previewBroker(rows, "a.csv", ibkr);
    expect(prev.feesUpdatable).toBe(1);
    expect(prev.counts).toMatchObject({ buys: 1, sells: 1, dividends: 1, deposits: 1, fees: 1, interest: 1 });
    expect(prev.symbols.find((s) => s.raw === "D05")?.suggested).toBe("D05.SI");

    const r = await commitBroker(rows, "a.csv", { accountId: ibkr, symbolMap: {}, depositAccountId: bank });
    expect(r).toMatchObject({ trades: 2, dividends: 1, cash: 3, feesUpdated: 1 });
    expect((db.prepare("SELECT fees FROM trades WHERE id = ?").get(manual) as { fees: number }).fees).toBe(1);
    expect(db.prepare("SELECT currency, manual_price FROM securities WHERE symbol = 'D05.SI'").get()).toEqual({ currency: "SGD", manual_price: 0 });
    const legs = db.prepare("SELECT account_id, kind FROM transactions WHERE import_batch = ? AND kind = 'transfer'").all(r.batchId);
    expect(legs).toHaveLength(2);

    const again = await commitBroker(rows, "a.csv", { accountId: ibkr, symbolMap: {} });
    expect(again).toMatchObject({ trades: 0, dividends: 0, cash: 0, feesUpdated: 0 });
    expect(again.duplicates).toBe(7);
    undoBatch(again.batchId);

    const u = undoBatch(r.batchId);
    expect(u).toEqual({ transactions: 4, trades: 3, feesRestored: 1 });
    expect(db.prepare("SELECT fees, external_id FROM trades WHERE id = ?").get(manual)).toEqual({ fees: 0, external_id: null });

    // Review: remove the D05 buy and the market-data fee, relabel the deposit.
    const p = previewBroker(rows, "a.csv", ibkr);
    expect(p.rows).toHaveLength(7);
    expect(p.rows.find((x) => x.kind === "trade" && x.symbol === "AAPL" && x.side === "buy")?.status).toBe("fees");
    const d05 = p.rows.find((x) => x.kind === "trade" && x.symbol === "D05")!.id;
    const fee = p.rows.find((x) => x.kind === "cash" && x.cashKind === "fee")!.id;
    const dep = p.rows.find((x) => x.kind === "cash" && x.cashKind === "deposit")!;
    expect(dep.merchant).toBe("Electronic Fund Transfer");
    const r2 = await commitBroker(rows, "a.csv", { accountId: ibkr, symbolMap: {}, overrides: { [d05]: { skip: true }, [fee]: { skip: true }, [dep.id]: { merchant: "From DBS", note: "Feb top-up" } } });
    expect(r2).toMatchObject({ trades: 1, cash: 2, removed: 2, feesUpdated: 1 });
    expect(db.prepare("SELECT merchant, note FROM transactions WHERE external_id = ?").get(dep.id)).toEqual({ merchant: "From DBS", note: "Feb top-up" });
    const p2 = previewBroker(rows, "a.csv", ibkr);
    expect(p2.rows.filter((x) => x.status === "skipped").map((x) => x.id).sort()).toEqual([d05, fee].sort());
    expect(p2.previouslyRemoved).toBe(2);
    const v = undoBatch(r2.batchId);
    expect(db.prepare("SELECT COUNT(*) n FROM import_skips WHERE external_id IN (?, ?)").get(d05, fee)).toEqual({ n: 0 });
    expect(v.trades).toBe(2); // the AAPL sell + the dividend
  });

  it("keeps the original undo behaviour", async () => {
    const ibkr = account("IBKR test 2", "brokerage", "USD");
    const rows = readTable(enc(IBKR_ACTIVITY), "a.csv");
    const r = await commitBroker(rows, "a.csv", { accountId: ibkr, symbolMap: {} });
    const u = undoBatch(r.batchId);
    expect(u).toEqual({ transactions: 3, trades: 4, feesRestored: 0 });
  });
});
