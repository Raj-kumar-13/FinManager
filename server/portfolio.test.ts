import { describe, expect, it } from "vitest";
import { db } from "./db.js";
import { portfolio } from "./routes/portfolio.js";
import { accountValues } from "./services/ledger.js";

// A made-up currency so no other test's FX rates interfere: 1 PFX = 1.5 base (SGD).
db.prepare("INSERT OR REPLACE INTO fx_rates(currency, rate) VALUES ('PFX', 1.5)").run();
db.prepare(
  "INSERT OR REPLACE INTO securities(symbol, name, asset_class, currency, price, prev_close, price_at, manual_price) VALUES ('PF-TEST', 'Test Co', 'equity', 'PFX', 12, 12, datetime('now'), 1)",
).run();

const acct = (name: string, currency: string) => Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES (?, 'brokerage', ?)").run(name, currency).lastInsertRowid);
const json = async <T>(path: string, init?: RequestInit) => {
  const res = await portfolio.request(path, init);
  return { status: res.status, body: (await res.json()) as T };
};
type App = { accountId: number; deposits: number; cash: number; holdings: number; value: number; profit: number };

describe("portfolio per-app breakdown is in base currency", () => {
  const broker = acct("pf-broker-sgd", "SGD");
  // Deposit S$1,000 (from outside FinManager), then buy 20 × PFX 10 = PFX 200 = S$300.
  db.prepare("INSERT INTO transactions(date, account_id, amount, merchant, kind) VALUES ('2032-01-02', ?, 100000, 'Deposit', 'transfer')").run(broker);
  db.prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees, note) VALUES ('2032-01-05', ?, 'PF-TEST', 'buy', 20, 10, 0, '')").run(broker);

  it("values SGD cash plus foreign holdings converted at FX, matching Net Worth", async () => {
    const { body } = await json<{ apps: App[]; holdings: { accountId: number; symbol: string; valueBase: number; currency: string }[] }>("/portfolio");
    const app = body.apps.find((a) => a.accountId === broker)!;
    // Cash: S$1,000 − S$300 = S$700. Holdings: 20 × PFX 12 = PFX 240 = S$360.
    expect(app).toMatchObject({ deposits: 100000, cash: 70000, holdings: 36000, value: 106000, profit: 6000 });
    const nw = accountValues().find((a) => a.id === broker)!;
    expect(app.value).toBe(nw.valueBase);
    const h = body.holdings.find((x) => x.accountId === broker && x.symbol === "PF-TEST")!;
    expect(h).toMatchObject({ currency: "PFX", valueBase: 36000 });
  });

  it("edits a trade and recalculates", async () => {
    const id = (db.prepare("SELECT id FROM trades WHERE account_id = ?").get(broker) as { id: number }).id;
    const r = await json(`/trades/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: "2032-01-05", accountId: broker, symbol: "PF-TEST", type: "buy", quantity: 20, price: 11, fees: 1, note: "fixed price" }),
    });
    expect(r.status).toBe(200);
    const { body } = await json<{ apps: App[] }>("/portfolio");
    // Cost now PFX 221 = S$331.50 → cash S$668.50.
    expect(body.apps.find((a) => a.accountId === broker)!.cash).toBe(66850);
  });

  it("rejects an edit that would oversell", async () => {
    db.prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees, note) VALUES ('2032-02-01', ?, 'PF-TEST', 'sell', 10, 12, 0, '')").run(broker);
    const buy = (db.prepare("SELECT id FROM trades WHERE account_id = ? AND type = 'buy'").get(broker) as { id: number }).id;
    // HttpError → 400 is mapped by the app's error handler; on the bare route it surfaces as an error response.
    const res = await portfolio.request(`/trades/${buy}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: "2032-01-05", accountId: broker, symbol: "PF-TEST", type: "buy", quantity: 5, price: 11 }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((db.prepare("SELECT quantity FROM trades WHERE id = ?").get(buy) as { quantity: number }).quantity).toBe(20);
  });
});
