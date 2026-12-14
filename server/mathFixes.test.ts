import { describe, expect, it, vi } from "vitest";

// No network: history rebuilds and security lookups are stubbed.
vi.mock("./services/history.js", async (orig) => ({ ...(await orig<typeof import("./services/history.js")>()), scheduleRebuild: vi.fn() }));
vi.mock("./services/prices.js", async (orig) => ({
  ...(await orig<typeof import("./services/prices.js")>()),
  lookupSecurity: vi.fn(async () => {
    throw new Error("offline");
  }),
}));

const { db } = await import("./db.js");
const { core } = await import("./routes/core.js");
const { portfolio } = await import("./routes/portfolio.js");
const { system } = await import("./routes/system.js");
const { inbox } = await import("./routes/inbox.js");
const { approveInboxItem, undoInboxItem } = await import("./services/inbox.js");
const { cashflow, accountValues, computeHoldings, today, convert } = await import("./services/ledger.js");
const { historyChanged, rebuildHistoryFromMarket } = await import("./services/history.js");
const { parseLooseDate, parseEmail } = await import("./services/parser.js");
const { bookCpf, saveCpfSettings, contributionFromTakeHome, cpfShares } = await import("./services/cpf.js");

const acct = (name: string, type = "checking", currency = "SGD", opening = 0) =>
  Number(db.prepare("INSERT INTO accounts(name, type, currency, opening_balance) VALUES (?, ?, ?, ?)").run(name, type, currency, opening).lastInsertRowid);
const tx = (account: number, date: string, amount: number, kind = "expense", categoryId: number | null = null) =>
  Number(db.prepare("INSERT INTO transactions(date, account_id, amount, kind, merchant, category_id) VALUES (?, ?, ?, ?, 'x', ?)").run(date, account, amount, kind, categoryId).lastInsertRowid);
const json = (data: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
const setFx = (cur: string, rate: number) => db.prepare("INSERT INTO fx_rates(currency, rate) VALUES (?, ?) ON CONFLICT(currency) DO UPDATE SET rate = excluded.rate").run(cur, rate);
const fxDay = (cur: string, date: string, rate: number) => db.prepare("INSERT OR REPLACE INTO fx_history(date, currency, rate) VALUES (?, ?, ?)").run(date, cur, rate);
const security = (symbol: string, currency: string, price: number | null, prev: number | null = null) =>
  db.prepare("INSERT INTO securities(symbol, name, currency, price, prev_close) VALUES (?, ?, ?, ?, ?)").run(symbol, symbol, currency, price, prev);
const trade = (account: number, date: string, symbol: string, type: string, quantity: number, price: number, fees = 0) =>
  db.prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees) VALUES (?, ?, ?, ?, ?, ?, ?)").run(date, account, symbol, type, quantity, price, fees);

setFx("USD", 1.4); // "today"
fxDay("USD", "2034-07-01", 1.3); // the rate back then

describe("1. reconciling with a past date", () => {
  it("compares with that day's balance, not today's", async () => {
    const id = acct("mf-recon");
    tx(id, "2026-06-01", 1000_00, "income");
    tx(id, "2026-06-10", -200_00); // after the reconcile date
    const r1 = (await (await core.request(`/accounts/${id}/reconcile`, json({ balance: 1000_00, date: "2026-06-05" }))).json()) as { adjusted: number };
    expect(r1.adjusted).toBe(0);
    const r2 = (await (await core.request(`/accounts/${id}/reconcile`, json({ balance: 1100_00, date: "2026-06-05" }))).json()) as { adjusted: number };
    expect(r2.adjusted).toBe(100_00);
    expect(accountValues().find((a) => a.id === id)!.cashBalance).toBe(900_00);
  });
});

describe("2. approving a foreign-currency alert", () => {
  it("converts even when the review screen sends the alert's amount back unchanged", () => {
    const card = acct("mf-card", "credit_card");
    const item = Number(db.prepare("INSERT INTO inbox_items(source, merchant, amount, currency, account_id, date) VALUES ('email', 'Shop', -10000, 'USD', ?, '2034-08-05')").run(card).lastInsertRowid);
    const txId = approveInboxItem(item, { amount: -10000, accountId: card });
    expect((db.prepare("SELECT amount FROM transactions WHERE id = ?").get(txId) as { amount: number }).amount).toBe(-13000); // at that day's rate (1.30)
  });
  it("keeps a different amount typed by hand as it is", () => {
    const card = acct("mf-card2", "credit_card");
    const item = Number(db.prepare("INSERT INTO inbox_items(source, merchant, amount, currency, account_id, date) VALUES ('email', 'Shop', -10000, 'USD', ?, '2026-11-02')").run(card).lastInsertRowid);
    const txId = approveInboxItem(item, { amount: -13321, accountId: card });
    expect((db.prepare("SELECT amount FROM transactions WHERE id = ?").get(txId) as { amount: number }).amount).toBe(-13321);
  });
});

describe("5. deleting the earliest transaction", () => {
  it("drops daily history from before the new start", () => {
    const id = acct("mf-history");
    db.prepare("INSERT INTO snapshots(date, account_id, value) VALUES ('1990-01-01', ?, 5)").run(id);
    historyChanged();
    expect(db.prepare("SELECT COUNT(*) n FROM snapshots WHERE date = '1990-01-01'").get()).toEqual({ n: 0 });
  });
});

describe("6. a dividend for a symbol that can't be looked up", () => {
  it("doesn't save the dividend total as the share price", async () => {
    const brk = acct("mf-div", "brokerage");
    const res = await portfolio.request("/trades", json({ date: "2034-07-02", accountId: brk, symbol: "MFDIV", type: "dividend", price: 350, currency: "SGD" }));
    expect(res.status).toBeLessThan(300);
    expect(db.prepare("SELECT price FROM securities WHERE symbol = 'MFDIV'").get()).toEqual({ price: null });
  });
});

describe("7 + 15. CPF", () => {
  it("follows CPF's rounding: total to the dollar, your share rounded down", () => {
    expect(cpfShares(5003_75)).toEqual({ total: 1851_00, employee: 1000_00, employer: 851_00 });
  });
  it("adds payslip deductions back before working out gross pay", () => {
    // 4,000 take-home + 3 CDAC → gross 5,003.75 → 37% = 1,851.39 → 1,851
    expect(contributionFromTakeHome(4000_00, 2026, 3_00)).toBe(1851_00);
    expect(contributionFromTakeHome(4000_00, 2026)).toBe(1850_00);
  });
  it("books into a CPF account held in another currency at the right size", () => {
    const bank = acct("mf-salary-bank");
    const salary = Number(db.prepare("INSERT INTO categories(name, group_name, kind, icon) VALUES ('mf Salary', 'Income', 'income', 'tag')").run().lastInsertRowid);
    tx(bank, "2034-03-25", 4000_00, "income", salary);
    const cpfUsd = acct("mf-cpf-usd", "retirement", "USD");
    saveCpfSettings({ enabled: true, accountId: cpfUsd, mode: "salary", day: 18, since: "2034-03", otherDeductions: 0 });
    bookCpf("2034-04-30");
    saveCpfSettings({ enabled: false });
    const row = db.prepare("SELECT amount FROM transactions WHERE account_id = ? AND external_id = 'cpf:2034-03'").get(cpfUsd) as { amount: number };
    expect(row.amount).toBe(Math.round(1850_00 / 1.4)); // SGD 1,850 held as USD
  });
});

describe("8 + 9. email alerts", () => {
  it("ignores an unparseable date from a webhook instead of failing", () => {
    expect(() => parseLooseDate(null, "Today 10:32")).not.toThrow();
    expect(parseLooseDate(null, "Today 10:32")).toBeNull();
    expect(parseLooseDate("12 Dec 2026", "Today 10:32")).toBe("2026-12-12");
  });
  it("reads a bare $ amount", async () => {
    const r = await parseEmail({ text: "You spent $12.50 at Starbucks on your card.", subject: "Card alert", from: "alerts@bank.example", date: "Today 10:32" });
    expect(r).toMatchObject({ ok: true, amount: -1250 });
  });
});

describe("10. cash flow in another currency", () => {
  it("uses the exchange rate of the day, not today's", () => {
    const usd = acct("mf-usd-card", "credit_card", "USD");
    tx(usd, "2034-07-05", -100_00);
    expect(cashflow("2034-07-01", "2034-07-31").spent).toBe(130_00);
  });
});

describe("11, 12, 13, 14. investments", () => {
  it("cost basis at the purchase day's rate, so P&L includes currency moves", () => {
    const brk = acct("mf-brk-usd", "brokerage", "USD");
    security("MFUSD", "USD", 10);
    trade(brk, "2034-07-01", "MFUSD", "buy", 10, 10);
    const h = computeHoldings().find((x) => x.symbol === "MFUSD")!;
    expect(h.costBase).toBe(130_00); // 100 USD at 1.30; worth 140 SGD now → +10 SGD from the currency
  });
  it("cash in an SGD account buying USD shares moves at the trade day's rate", () => {
    const brk = acct("mf-brk-sgd", "brokerage", "SGD", 1000_00);
    security("MFUSD2", "USD", 10);
    trade(brk, "2034-07-01", "MFUSD2", "buy", 10, 10);
    expect(accountValues().find((a) => a.id === brk)!.cashBalance).toBe(1000_00 - 130_00);
  });
  it("a sell bigger than the position is capped everywhere: position, proceeds and cash", () => {
    const brk = acct("mf-oversell", "brokerage", "SGD");
    security("MFOVER", "SGD", 5);
    trade(brk, "2034-07-01", "MFOVER", "buy", 10, 2);
    trade(brk, "2034-07-02", "MFOVER", "sell", 15, 3);
    const h = computeHoldings().find((x) => x.symbol === "MFOVER")!;
    expect(h).toMatchObject({ quantity: 0, realized: 10 });
    expect(accountValues().find((a) => a.id === brk)!.cashBalance).toBe(-20_00 + 30_00);
  });
  it("today's change for shares bought today runs from the price paid", async () => {
    const brk = acct("mf-today", "brokerage", "SGD");
    security("MFTODAY", "SGD", 12, 10);
    trade(brk, today(), "MFTODAY", "buy", 10, 11);
    const p = (await (await portfolio.request("/portfolio")).json()) as { holdings: { symbol: string; dayChangeBase: number }[] };
    expect(p.holdings.find((x) => x.symbol === "MFTODAY")!.dayChangeBase).toBe(10_00); // (12 − 11) × 10, not (12 − 10) × 10
  });
});

describe("CSV export", () => {
  it("neutralises formulas in text cells", async () => {
    const id = acct("mf-csv");
    db.prepare("INSERT INTO transactions(date, account_id, amount, kind, merchant) VALUES ('2034-07-03', ?, -100, 'expense', '=HYPERLINK(\"http://x\")')").run(id);
    const csv = await (await system.request("/export/transactions.csv")).text();
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toMatch(/,-1(\.0+)?,/); // numbers untouched
  });
});

// ── Second review (Devin pr-review standard) ─────────────────────────────
describe("review: inbox", () => {
  const foreignItem = (account: number) =>
    Number(db.prepare("INSERT INTO inbox_items(source, merchant, amount, currency, account_id, date) VALUES ('email', 'Shop', -10000, 'USD', ?, '2034-08-05')").run(account).lastInsertRowid);

  it("an amount edited in a saved draft isn't converted again on approve", async () => {
    const card = acct("rv-draft", "credit_card");
    const item = foreignItem(card);
    await inbox.request(`/inbox/${item}`, json({ amount: -14000 }, "PATCH")); // draft saved on blur, before Approve
    const txId = approveInboxItem(item, { amount: -14000, accountId: card });
    expect((db.prepare("SELECT amount FROM transactions WHERE id = ?").get(txId) as { amount: number }).amount).toBe(-14000);
  });

  it("undo removes both legs once the approved row became a transfer", async () => {
    const bank = acct("rv-undo-bank");
    const tbills = acct("rv-undo-tbills", "fixed_income");
    const item = Number(db.prepare("INSERT INTO inbox_items(source, merchant, amount, currency, account_id, date) VALUES ('email', 'T-bill', -2000000, 'SGD', ?, '2034-08-06')").run(bank).lastInsertRowid);
    const txId = approveInboxItem(item, { accountId: bank });
    await core.request(`/transactions/${txId}/to-transfer`, json({ toAccountId: tbills }));
    undoInboxItem(item);
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE account_id IN (?, ?)").get(bank, tbills)).toEqual({ n: 0 });
  });
});

describe("review: history rebuilds", () => {
  it("a rebuild asked for while one runs triggers one more pass", async () => {
    const fetchMock = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await rebuildHistoryFromMarket();
      const one = fetchMock.mock.calls.length; // fetches per pass
      fetchMock.mockClear();
      const a = rebuildHistoryFromMarket();
      const b = rebuildHistoryFromMarket(); // e.g. a second import right after the first
      await Promise.all([a, b]);
      expect(fetchMock.mock.calls.length).toBe(one * 2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("review: imports use the rate of the row's day", () => {
  it("convert() takes the day's rate", () => {
    expect(convert(100_00, "USD", "SGD", "2034-07-02")).toBe(130_00);
    expect(convert(130_00, "SGD", "USD", "2034-07-02")).toBe(100_00);
    expect(convert(500, "SGD", "SGD", "2034-07-02")).toBe(500);
  });
});
