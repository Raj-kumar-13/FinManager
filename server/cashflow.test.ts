import { describe, expect, it } from "vitest";
import { db } from "./db.js";
import { cashflow, spendByCategory } from "./services/ledger.js";

// A month nobody else's tests touch, so global cash-flow totals are ours alone.
const M = { start: "2031-05-01", end: "2031-05-31" };
const acct = (name: string, type: string) => Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES (?, ?, 'SGD')").run(name, type).lastInsertRowid);
const category = (name: string, extra: { parent?: number; investing?: boolean } = {}) =>
  Number(
    db
      .prepare("INSERT INTO categories(name, group_name, kind, icon, parent_id, investing) VALUES (?, 'Test', 'expense', 'circle', ?, ?)")
      .run(name, extra.parent ?? null, extra.investing ? 1 : 0).lastInsertRowid,
  );
const tx = (date: string, account: number, amount: number, kind: string, categoryId: number | null = null, transferId: string | null = null) =>
  db.prepare("INSERT INTO transactions(date, account_id, amount, category_id, merchant, kind, transfer_id) VALUES (?, ?, ?, ?, 'x', ?, ?)").run(date, account, amount, categoryId, kind, transferId);

describe("cash flow keeps investing separate", () => {
  const bank = acct("cf-bank", "checking");
  const broker = acct("cf-broker", "brokerage");
  const broker2 = acct("cf-broker-2", "brokerage");
  const tbills = acct("cf-tbills", "fixed_income");
  const travel = category("cf-Travel");
  const flights = category("cf-Flights", { parent: travel });
  const stocks = category("cf-Stocks", { investing: true });

  tx("2031-05-01", bank, 5000_00, "income");
  tx("2031-05-03", bank, -300_00, "expense", travel);
  tx("2031-05-04", bank, -700_00, "expense", flights);
  // Bank → broker: invested, not spent.
  tx("2031-05-05", bank, -1000_00, "transfer", null, "cf-t1");
  tx("2031-05-05", broker, 1000_00, "transfer", null, "cf-t1");
  // Broker → broker: neither.
  tx("2031-05-06", broker, -200_00, "transfer", null, "cf-t2");
  tx("2031-05-06", broker2, 200_00, "transfer", null, "cf-t2");
  // Money Manager-style "Stocks" expense: invested.
  tx("2031-05-07", bank, -400_00, "expense", stocks);
  // A T-bill bought with money from outside FinManager (one-sided): capital-guaranteed, not counted as investing.
  tx("2031-05-08", tbills, 600_00, "transfer");
  // Dividends / fees on the broker aren't everyday income or spending.
  tx("2031-05-09", broker, 30_00, "income");
  tx("2031-05-09", broker, -5_00, "expense");

  it("counts only everyday income and spending", () => {
    const cf = cashflow(M.start, M.end);
    expect(cf.income).toBe(5000_00);
    expect(cf.spent).toBe(1000_00);
    expect(cf.saved).toBe(4000_00);
    expect(cf.savingsRate).toBeCloseTo(0.8);
  });
  it("reports money moved into brokerage investments, and what was kept as cash", () => {
    const cf = cashflow(M.start, M.end);
    expect(cf.invested).toBe(1000_00 + 400_00);
    expect(cf.kept).toBe(4000_00 - 1400_00);
  });
  it("rolls subcategories up into their parent", () => {
    const spend = spendByCategory(M.start, M.end);
    expect(spend.get(travel)).toBe(1000_00);
    expect(spend.has(flights)).toBe(false);
    expect(spend.has(stocks)).toBe(false);
  });
});
