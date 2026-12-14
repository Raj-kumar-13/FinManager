import { describe, expect, it } from "vitest";
import { db } from "./db.js";
import type { z } from "zod";
import { cardSummaries } from "./services/cards.js";
import { cashbackFor, periodFor, rewardRulesSchema, saveRewards, type RewardRules } from "./services/cashback.js";

const card = (name: string, statementDay: number | null = null) =>
  Number(db.prepare("INSERT INTO accounts(name, type, currency, opening_balance, statement_day, due_day) VALUES (?, 'credit_card', 'SGD', 0, ?, ?)").run(name, statementDay, statementDay ? 1 : null).lastInsertRowid);
const cat = (name: string, parent: number | null = null) =>
  Number(db.prepare("INSERT INTO categories(name, group_name, kind, icon, sort, parent_id) VALUES (?, 'cb', 'expense', 'tag', 999, ?)").run(name, parent).lastInsertRowid);
const tx = (account: number, date: string, amount: number, category: number | null = null, merchant = "shop", kind = "expense") =>
  db.prepare("INSERT INTO transactions(date, account_id, amount, category_id, merchant, kind) VALUES (?, ?, ?, ?, ?, ?)").run(date, account, amount, category, merchant, kind);
const rules = (r: z.input<typeof rewardRulesSchema>): RewardRules => rewardRulesSchema.parse(r);

describe("reward periods", () => {
  it("uses calendar quarters, wrapping the year", () => {
    expect(periodFor("quarter", null, "2026-11-15")).toMatchObject({ from: "2026-10-01", to: "2026-12-31", label: "Q4 2026 · Oct–Dec" });
    expect(periodFor("quarter", null, "2026-11-15", 1)).toMatchObject({ from: "2026-07-01", to: "2026-09-30" });
    expect(periodFor("quarter", null, "2026-02-01", 1)).toMatchObject({ from: "2025-10-01", to: "2025-12-31", key: "quarter:2025-Q4" });
  });
  it("supports quarters that don't start in January", () => {
    expect(periodFor("quarter", null, "2026-01-15", 0, 2)).toMatchObject({ from: "2025-11-01", to: "2026-01-31", label: "Nov–Jan 2026" });
    expect(periodFor("quarter", null, "2026-02-01", 0, 2)).toMatchObject({ from: "2026-02-01", to: "2026-04-30" });
    expect(periodFor("quarter", null, "2026-02-01", 1, 2)).toMatchObject({ from: "2025-11-01", to: "2026-01-31" });
    expect(periodFor("quarter", null, "2026-12-10", 0, 3)).toMatchObject({ from: "2026-12-01", to: "2027-02-28" });
  });
  it("follows the statement cycle (closing day belongs to the closing cycle)", () => {
    expect(periodFor("cycle", 24, "2026-12-04")).toMatchObject({ from: "2026-11-25", to: "2026-12-24" });
    expect(periodFor("cycle", 24, "2026-11-24")).toMatchObject({ from: "2026-10-25", to: "2026-11-24" });
    expect(periodFor("cycle", 24, "2026-12-04", 1)).toMatchObject({ from: "2026-10-25", to: "2026-11-24" });
    expect(periodFor("cycle", 31, "2026-03-05")).toMatchObject({ from: "2026-03-01", to: "2026-03-31" });
  });
  it("falls back to calendar months without a statement day", () => {
    expect(periodFor("cycle", null, "2026-12-04")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(periodFor("month", null, "2026-01-10", 1)).toMatchObject({ from: "2025-12-01", to: "2025-12-31", label: "Dec 2025" });
  });
});

describe("cashback", () => {
  it("quarterly card: bonus by parent category incl. subcategories, caps, exclusions, refunds, per-month minimum", () => {
    const travel = cat("cb-Travel");
    const flights = cat("cb-Flights", travel);
    const insurance = cat("cb-Insurance");
    const c = card("cb-quarterly");
    saveRewards(c, rules({ period: "quarter", tiers: [{ minMonthly: 50000, rate: 0.01 }], bonus: [{ name: "Travel", categoryIds: [travel], merchantKeywords: [], rate: 0.05, capPerPeriod: 1000 }], excludeCategoryIds: [insurance] }));

    // Q3: July met, August only reaches the minimum with excluded spend → missed → nothing earned.
    tx(c, "2026-07-03", -20000, flights);
    tx(c, "2026-07-09", -40000);
    tx(c, "2026-08-02", -100000, insurance);
    tx(c, "2026-08-05", -30000);
    tx(c, "2026-09-05", -60000);
    tx(c, "2026-09-06", 5000, null, "Card payment", "transfer"); // payments never count

    // Q4 (open on 15 Nov): travel 50k − 10k refund, capped at $10; base 60k in Oct; Nov in progress.
    tx(c, "2026-10-02", -50000, flights);
    tx(c, "2026-10-03", 10000, flights, "refund");
    tx(c, "2026-10-04", -60000);
    tx(c, "2026-11-02", -20000);

    const r = cashbackFor(c, "2026-11-15");
    const q4 = r.current!;
    expect(q4.label).toBe("Q4 2026 · Oct–Dec");
    expect(q4.spend).toBe(120000);
    expect(q4.rules[0]).toMatchObject({ name: "Travel", spend: 40000, uncapped: 2000, earned: 1000 });
    expect(q4.rules[1]).toMatchObject({ base: true, spend: 80000, earned: 800 });
    expect(q4.minSpend!.checks.map((x) => x.status)).toEqual(["met", "pending", "pending"]);
    expect(q4.minSpend!.met).toBeNull();
    expect(q4.cashback).toBe(1800);
    expect(q4.projected).toBeGreaterThan(1800);

    const q3 = r.history[0];
    expect(q3.from).toBe("2026-07-01");
    expect(q3.excluded).toBe(100000);
    expect(q3.minSpend!.checks.map((x) => x.status)).toEqual(["met", "missed", "met"]);
    expect(q3.minSpend!.met).toBe(false);
    expect(q3.potential).toBe(1000 + 1300); // 20k flights @5% (=$10 cap) + 130k base @1%
    expect(q3.cashback).toBe(0);
    expect(q3.projected).toBeNull();
    expect(r.ytd).toBe(1800);
  });

  it("statement-cycle card: merchant keywords and an overall cap", () => {
    const c = card("cb-cycle", 11); // new cycle on the 11th → closes on the 10th
    saveRewards(c, rules({ period: "cycle", baseRate: 0, capPerPeriod: 500, bonus: [{ name: "Rides", categoryIds: [], merchantKeywords: ["grab"], rate: 0.1 }] }));
    tx(c, "2026-11-10", -1000, null, "Grab ride"); // closes with the 10 Nov statement
    tx(c, "2026-11-12", -3000, null, "Grab ride");
    tx(c, "2026-11-20", -4000, null, "GRABFOOD SG");
    tx(c, "2026-11-21", -9000, null, "Supermarket");

    const r = cashbackFor(c, "2026-11-25");
    expect(r.current).toMatchObject({ from: "2026-11-11", to: "2026-12-10", spend: 16000, cashback: 500, capped: true, potential: 500 });
    expect(r.current!.rules[0]).toMatchObject({ spend: 7000, earned: 700 });
    expect(r.history[0]).toMatchObject({ from: "2026-10-11", to: "2026-11-10", cashback: 100, capped: false });
  });

  it("can require both the category and the merchant (Food only via GrabFood)", () => {
    const food = cat("cb-Food");
    const c = card("cb-and-match");
    saveRewards(c, rules({ period: "month", bonus: [{ name: "GrabFood", categoryIds: [food], merchantKeywords: ["grabfood"], match: "all", rate: 0.1 }] }));
    tx(c, "2026-10-05", -2000, food, "GRABFOOD SG"); // both → bonus
    tx(c, "2026-10-06", -3000, food, "Hawker stall"); // food, wrong merchant → base
    tx(c, "2026-10-07", -4000, null, "GrabFood"); // merchant, no category → base
    const oct = cashbackFor(c, "2026-11-15").history[0];
    expect(oct.rules[0]).toMatchObject({ spend: 2000, earned: 200 });
  });

  it("rejects non-cards and clears rules", () => {
    const bank = Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES ('cb-bank', 'checking', 'SGD')").run().lastInsertRowid);
    expect(() => cashbackFor(bank)).toThrow(/not found/);
    const c = card("cb-clear");
    saveRewards(c, rules({ period: "month" }));
    expect(cashbackFor(c).rules).not.toBeNull();
    saveRewards(c, null);
    expect(cashbackFor(c)).toMatchObject({ rules: null, current: null });
  });
});

describe("spend tiers (UOB One style)", () => {
  it("pays the highest tier met in every month of the quarter, bonus on top", () => {
    const dining = cat("cb-tier-Dining");
    const c = card("cb-tiers");
    saveRewards(
      c,
      rules({
        period: "quarter",
        tiers: [
          { minMonthly: 60000, rate: 0.03, cap: 6000 },
          { minMonthly: 100000, rate: 0.03, cap: 10000 },
        ],
        minTransactions: 2,
        bonusMode: "extra",
        bonus: [{ name: "Dining", categoryIds: [dining], merchantKeywords: [], rate: 0.05, capPerPeriod: 2000 }],
      }),
    );
    // Q3: Jul 1,200 / Aug 700 / Sep 1,100 → only the $600 tier holds every month.
    for (const [d, amt] of [["2026-07-05", 60000], ["2026-07-06", 60000], ["2026-08-05", 35000], ["2026-08-06", 35000], ["2026-09-05", 55000], ["2026-09-06", 55000]] as const) tx(c, d, -amt);
    tx(c, "2026-08-10", -20000, dining); // 3 Aug purchases → Aug 900
    const q3 = cashbackFor(c, "2026-11-15").history[0];
    expect(q3.tier!.index).toBe(0);
    // Base 3% on all 3,200 = 96 → capped at 60; dining extra 5% of 200 = 10.
    expect(q3.cashback).toBe(6000 + 1000);
  });

  it("earns nothing when a month misses every tier (incl. too few purchases)", () => {
    const c = card("cb-tiers-miss");
    saveRewards(c, rules({ period: "quarter", tiers: [{ minMonthly: 60000, rate: 0.03, cap: null }], minTransactions: 2 }));
    tx(c, "2026-07-05", -70000);
    tx(c, "2026-07-06", -100);
    tx(c, "2026-08-05", -90000); // only one purchase in August
    tx(c, "2026-09-05", -40000);
    tx(c, "2026-09-06", -40000);
    const q3 = cashbackFor(c, "2026-11-15").history[0];
    expect(q3.tier!.index).toBeNull();
    expect(q3.cashback).toBe(0);
    expect(q3.minSpend!.checks.map((x) => x.status)).toEqual(["met", "missed", "met"]);
  });
});

describe("cashback actually credited", () => {
  const income = (name: string) => Number(db.prepare("INSERT INTO categories(name, group_name, kind, icon, sort) VALUES (?, 'cb', 'income', 'tag', 999)").run(name).lastInsertRowid);
  const base = income("Base Cashback");
  const extra = income("Additional Cashback");

  it("is the cashback-category income booked in the period after, next to the estimate", () => {
    const id = card("cb-received");
    saveRewards(id, rules({ period: "quarter", baseRate: 0.01 }));
    tx(id, "2026-08-10", -1000_00); // Q3 spend → estimated 10.00
    tx(id, "2026-10-25", 5_00, base, "UOB cashback", "income");
    tx(id, "2026-10-25", 7_00, extra, "UOB cashback", "income");
    const cb = cashbackFor(id, "2026-11-20");
    expect(cb.current!.received).toBeNull(); // Q4 still open
    const q3 = cb.history[0];
    expect(q3).toMatchObject({ from: "2026-07-01", cashback: 10_00, received: 12_00 });
    expect(q3.receivedBy).toEqual([
      { name: "Base Cashback", amount: 5_00 },
      { name: "Additional Cashback", amount: 7_00 },
    ]);
    expect(cb.history[1].received).toBe(0); // Q2: Q3 is over and nothing came in
    expect(cb.ytdReceived).toBe(12_00);
  });

  it("not yet credited while the following period is still running", () => {
    const id = card("cb-pending");
    saveRewards(id, rules({ period: "quarter", baseRate: 0.01 }));
    tx(id, "2026-08-10", -500_00);
    expect(cashbackFor(id, "2026-10-15").history[0].received).toBeNull();
  });

  it("cashback credited after the statement closes lowers the amount due", () => {
    const id = Number(db.prepare("INSERT INTO accounts(name, type, currency, opening_balance, statement_day, due_day) VALUES ('cb-bill', 'credit_card', 'SGD', 0, 6, 28)").run().lastInsertRowid);
    tx(id, "2026-10-20", -100_00);
    tx(id, "2026-11-10", 15_00, base, "UOB cashback", "income");
    tx(id, "2026-11-12", 50_00, null, "Payment", "transfer");
    const s = cardSummaries("2026-11-20").find((c) => c.id === id)!;
    if (!s.configured) throw new Error("card not configured");
    expect(s.lastStatement).toMatchObject({ closed: "2026-11-05", balance: 100_00, paid: 50_00, cashback: 15_00, due: 35_00, status: "due" });
  });
});
