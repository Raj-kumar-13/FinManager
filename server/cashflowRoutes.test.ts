import { describe, expect, it } from "vitest";
import { db } from "./db.js";
import { core } from "./routes/core.js";

// Months nobody else's tests touch, so the global monthly totals here are ours alone.
const acct = (name: string) => Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES (?, 'checking', 'SGD')").run(name).lastInsertRowid);
const cat = (name: string) => Number(db.prepare("INSERT INTO categories(name, group_name, kind, icon) VALUES (?, 'Test', 'expense', 'circle')").run(name).lastInsertRowid);
const call = async <T>(path: string, init?: RequestInit) => {
  const res = await core.request(path, init);
  return { status: res.status, body: (await res.json()) as T };
};
const post = (path: string, data: unknown, method = "POST") => call<{ ids?: number[] }>(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
type Month = { month: string; income: number; spent: number; spend: Record<string, number> };

describe("monthly analytics up to a day of the month", () => {
  const bank = acct("cfr-bank");
  const food = cat("cfr-Food");
  const tx = (date: string, amount: number) =>
    db.prepare("INSERT INTO transactions(date, account_id, amount, category_id, merchant, kind) VALUES (?, ?, ?, ?, 'x', 'expense')").run(date, bank, amount, food);
  tx("2033-02-03", -10_00);
  tx("2033-02-20", -90_00);
  tx("2033-03-05", -40_00);

  it("counts every day by default", async () => {
    const { body } = await call<{ months: Month[] }>("/analytics/monthly");
    const feb = body.months.find((m) => m.month === "2033-02")!;
    expect(feb.spent).toBe(100_00);
    expect(feb.spend[String(food)]).toBe(100_00);
  });
  it("with ?day=7 counts only the first 7 days of each month", async () => {
    const { body } = await call<{ months: Month[] }>("/analytics/monthly?day=7");
    expect(body.months.find((m) => m.month === "2033-02")!.spent).toBe(10_00);
    expect(body.months.find((m) => m.month === "2033-03")!.spent).toBe(40_00);
  });
});

describe("a transaction without a description", () => {
  const bank = acct("cfr-desc-bank");
  const groceries = cat("cfr-Groceries");
  const merchantOf = (id: number) => (db.prepare("SELECT merchant FROM transactions WHERE id = ?").get(id) as { merchant: string }).merchant;

  it("is named after its category", async () => {
    const { status, body } = await post("/transactions", { date: "2033-02-10", accountId: bank, amount: 12_00, kind: "expense", categoryId: groceries });
    expect(status).toBe(201);
    expect(merchantOf(body.ids![0])).toBe("cfr-Groceries");
  });
  it("keeps a typed description, and falls back to the category when it's cleared", async () => {
    const { body } = await post("/transactions", { date: "2033-02-11", accountId: bank, amount: 5_00, kind: "expense", categoryId: groceries, merchant: "FairPrice" });
    const id = body.ids![0];
    expect(merchantOf(id)).toBe("FairPrice");
    await post(`/transactions/${id}`, { merchant: "" }, "PATCH");
    expect(merchantOf(id)).toBe("cfr-Groceries");
  });
  it("stays blank when there's no category either", async () => {
    const { body } = await post("/transactions", { date: "2033-02-12", accountId: bank, amount: 1_00, kind: "expense" });
    expect(merchantOf(body.ids![0])).toBe("");
  });
});
