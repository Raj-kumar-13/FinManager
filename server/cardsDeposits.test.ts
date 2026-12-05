import { describe, expect, it } from "vitest";
import { db } from "./db.js";
import { cardSummaries, closingDay, dueDateFor, statementDate } from "./services/cards.js";
import { accruedOn, createPlacement, deletePlacement, listPlacements, maturePlacement } from "./services/placements.js";
import { accountValues } from "./services/ledger.js";

const acct = (name: string, type: string, extra: Record<string, unknown> = {}) =>
  Number(
    db
      .prepare("INSERT INTO accounts(name, type, currency, opening_balance, statement_day, due_day, credit_limit) VALUES (?, ?, 'SGD', ?, ?, ?, ?)")
      .run(name, type, extra.opening ?? 0, extra.statementDay ?? null, extra.dueDay ?? null, extra.limit ?? 0).lastInsertRowid,
  );
const tx = (date: string, account: number, amount: number, kind = "expense") =>
  db.prepare("INSERT INTO transactions(date, account_id, amount, merchant, kind) VALUES (?, ?, ?, 'x', ?)").run(date, account, amount, kind);

describe("credit-card billing cycle dates", () => {
  it("treats the statement day as the first day of a new cycle", () => {
    const card = acct("zz-card-7", "credit_card", { statementDay: 7, dueDay: 25 });
    const c = cardSummaries("2026-12-04").find((x) => x.id === card)!;
    if (!c.configured) throw new Error("not configured");
    expect(c.currentCycle).toMatchObject({ from: "2026-11-07", closes: "2026-12-06" });
    expect(c.lastStatement).toMatchObject({ opened: "2026-10-07", closed: "2026-11-06" });
    expect(closingDay(1)).toBe(31);
  });
  it("finds the latest closed statement", () => {
    expect(statementDate(15, "2026-12-03")).toBe("2026-11-15");
    expect(statementDate(15, "2026-12-15")).toBe("2026-12-15");
    expect(statementDate(15, "2026-12-03", 1)).toBe("2026-10-15");
  });
  it("clamps to short months", () => {
    expect(statementDate(31, "2026-03-01")).toBe("2026-02-28");
    expect(statementDate(30, "2026-03-05", 0)).toBe("2026-02-28");
  });
  it("puts the due date after the statement", () => {
    expect(dueDateFor("2026-11-15", 15, 5)).toBe("2026-12-05"); // due day before statement day → next month
    expect(dueDateFor("2026-11-02", 2, 25)).toBe("2026-11-25"); // due day after → same month
  });
  it("computes amount due, payments and the open cycle", () => {
    const card = acct("zz-card", "credit_card", { statementDay: 11, dueDay: 1, limit: 500000 }); // new cycle on the 11th → closes on the 10th
    const bank = acct("zz-bank-3", "checking", { opening: 1_000_000 });
    tx("2026-10-20", card, -10000); // previous cycle → on the Nov 10 statement
    tx("2026-11-05", card, -5000);
    tx("2026-11-12", card, -2500); // open cycle
    tx("2026-11-20", card, 6000, "transfer"); // partial payment
    tx("2026-11-20", bank, -6000, "transfer");
    const c = cardSummaries("2026-11-25").find((x) => x.id === card)!;
    expect(c.configured).toBe(true);
    if (!c.configured) return;
    expect(c.lastStatement.closed).toBe("2026-11-10");
    expect(c.lastStatement.balance).toBe(15000);
    expect(c.lastStatement.due).toBe(9000);
    expect(c.lastStatement.dueDate).toBe("2026-12-01");
    expect(c.lastStatement.status).toBe("due");
    expect(c.currentCycle.spent).toBe(2500);
    expect(c.owed).toBe(11500);
    expect(c.utilization).toBeCloseTo(0.023);
  });
});

describe("T-bills & deposits", () => {
  it("accrues linearly and stops once matured", () => {
    const p = { start_date: "2026-01-01", maturity_date: "2026-07-02", principal: 98_500, maturity_value: 100_000, status: "active" as const };
    expect(accruedOn(p, "2025-12-31")).toBe(0);
    expect(accruedOn(p, "2026-04-02")).toBe(750); // 91 of 182 days
    expect(accruedOn(p, "2026-08-01")).toBe(1500);
    expect(accruedOn({ ...p, status: "matured" }, "2026-07-02")).toBe(0);
  });

  it("books purchase and maturity so value and deposits reconcile", () => {
    const bank = acct("zz-bank-1", "checking", { opening: 5_000_000 });
    const tb = acct("zz-tbills", "fixed_income");
    const id = createPlacement({ accountId: tb, kind: "tbill", label: "BS25 6M", startDate: "2025-01-02", maturityDate: "2025-07-03", principal: 9_850_000, maturityValue: 10_000_000, fromAccountId: bank, payoutAccountId: bank });
    // Past maturity → matured immediately: bank gets principal + interest back, T-bill account is empty.
    const vals = accountValues();
    expect(vals.find((a) => a.id === tb)!.valueBase).toBe(0);
    expect(vals.find((a) => a.id === bank)!.cashBalance).toBe(5_000_000 + 150_000);
    expect(vals.find((a) => a.id === tb)!.isInvestment).toBe(false);
    const interest = db.prepare("SELECT amount, kind FROM transactions WHERE external_id = ?").get(`placement:${id}:interest`) as { amount: number; kind: string };
    expect(interest).toEqual({ amount: 150_000, kind: "income" });
    deletePlacement(id);
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE external_id LIKE ?").get(`placement:${id}:%`)).toEqual({ n: 0 });
  });

  it("includes accrued interest while active and supports early redemption", () => {
    const bank = acct("zz-bank-2", "checking", { opening: 2_000_000 });
    const fd = acct("zz-fd", "fixed_income");
    const id = createPlacement({ accountId: fd, kind: "fd", label: "", startDate: "2026-01-01", maturityDate: "2099-01-01", principal: 1_000_000, maturityValue: 3_000_000, fromAccountId: bank, payoutAccountId: bank });
    const v = accountValues().find((a) => a.id === fd)!;
    expect(v.accrued).toBeGreaterThan(0);
    expect(v.valueBase).toBe(1_000_000 + v.accrued);
    maturePlacement(id, { date: "2026-06-01", amount: 1_010_000 });
    const p = listPlacements().find((x) => x.id === id)!;
    expect(p.status).toBe("matured");
    expect(p.interest).toBe(10_000);
    expect(accountValues().find((a) => a.id === bank)!.cashBalance).toBe(2_000_000 + 10_000);
  });

  it("rolls a matured T-bill into the next one without counting new money", () => {
    const tb = acct("T-bills (roll)", "fixed_income");
    const deposits = () => (db.prepare("SELECT COALESCE(SUM(amount), 0) s FROM transactions WHERE account_id = ? AND kind = 'transfer'").get(tb) as { s: number }).s;
    createPlacement({ accountId: tb, kind: "tbill", label: "first", startDate: "2025-01-02", maturityDate: "2025-07-03", principal: 9_850_000, maturityValue: 10_000_000 });
    expect(deposits()).toBe(9_850_000); // new money
    // Rollover funded from the 10,000,000 payout sitting in the account → no new deposit.
    createPlacement({ accountId: tb, kind: "tbill", label: "roll", startDate: "2025-07-04", maturityDate: "2026-01-02", principal: 9_870_000, maturityValue: 10_000_000 });
    expect(deposits()).toBe(9_850_000);
    // A bigger third one only tops up the shortfall: idle = 10,000,000 payout + 130,000 roll interest.
    createPlacement({ accountId: tb, kind: "fd", label: "big", startDate: "2026-01-05", maturityDate: "2026-07-05", principal: 15_000_000, maturityValue: 15_200_000 });
    expect(deposits()).toBe(9_850_000 + (15_000_000 - 10_130_000));
    const v = accountValues().find((a) => a.id === tb)!;
    expect(v.valueBase - v.netDeposits).toBe(150_000 + 130_000 + 200_000); // profit = all interest
  });

  it("keeps tracking-only placements out of net worth, investments and transactions", () => {
    const tb = acct("T-bills (tracking only)", "fixed_income");
    const id = createPlacement({
      accountId: tb,
      kind: "tbill",
      label: "BS26 tracking",
      startDate: "2026-01-01",
      maturityDate: "2099-01-01",
      principal: 1_000_000,
      maturityValue: 1_200_000,
      trackingOnly: true,
    });
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE external_id LIKE ?").get(`placement:${id}:%`)).toEqual({ n: 0 });
    const v = accountValues().find((a) => a.id === tb)!;
    expect(v.valueBase).toBe(0);
    expect(v.netDeposits).toBe(0);
    expect(v.accrued).toBe(0);
    const p = listPlacements().find((x) => x.id === id)!;
    expect(p.trackingOnly).toBe(true);
    expect(p.interest).toBe(200_000);
    maturePlacement(id, { date: "2026-06-01", amount: 1_050_000 });
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE external_id LIKE ?").get(`placement:${id}:%`)).toEqual({ n: 0 });
    expect(accountValues().find((a) => a.id === tb)!.valueBase).toBe(0);
  });
});

describe("CPF auto-contributions", () => {
  it("derives the contribution from take-home pay", async () => {
    const { contributionFromTakeHome } = await import("./services/cpf.js");
    expect(contributionFromTakeHome(4000_00, 2026)).toBe(1850_00); // gross 5,000 × 37%
    expect(contributionFromTakeHome(6800_00, 2026)).toBe(2960_00); // above the $8,000 ceiling → capped
    expect(contributionFromTakeHome(6800_00, 2025)).toBe(2738_00); // 2025 ceiling $7,400
    expect(contributionFromTakeHome(0, 2026)).toBe(0);
  });

  it("credits on the 18th of the next month, only for months with salary, once", async () => {
    const { bookCpf, saveCpfSettings } = await import("./services/cpf.js");
    const cpf = acct("zz-cpf", "retirement");
    const bank = acct("zz-bank-salary", "checking");
    const salaryCat = Number(db.prepare("INSERT INTO categories(name, kind) VALUES ('Salary', 'income')").run().lastInsertRowid);
    const pay = (date: string, amt: number) => db.prepare("INSERT INTO transactions(date, account_id, amount, category_id, kind) VALUES (?, ?, ?, ?, 'income')").run(date, bank, amt, salaryCat);
    pay("2026-08-25", 4000_00);
    pay("2026-10-25", 4000_00); // no salary in September
    saveCpfSettings({ enabled: true, accountId: cpf, mode: "salary", day: 18, since: "2026-08" });
    expect(bookCpf("2026-11-17")).toBe(1); // Aug salary → 18 Sep; Oct's isn't due until 18 Nov
    expect(bookCpf("2026-11-18")).toBe(1); // Oct salary → 18 Nov
    expect(bookCpf("2026-11-30")).toBe(0); // idempotent
    const rows = db.prepare("SELECT date, amount, kind FROM transactions WHERE account_id = ? ORDER BY date").all(cpf);
    expect(rows).toEqual([
      { date: "2026-09-18", amount: 1850_00, kind: "adjustment" },
      { date: "2026-11-18", amount: 1850_00, kind: "adjustment" },
    ]);
    saveCpfSettings({ enabled: false });
  });
});
