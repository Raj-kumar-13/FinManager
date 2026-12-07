import { describe, expect, it } from "vitest";
import { db } from "./db.js";
import { core } from "./routes/core.js";
import { portfolio } from "./routes/portfolio.js";
import { parseLooseDate, senderMatches } from "./services/parser.js";
import { approveInboxItem, createInboxItem, HttpError } from "./services/inbox.js";
import { Hono } from "hono";

const acct = (name: string, type = "checking", currency = "SGD") =>
  Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES (?, ?, ?)").run(name, type, currency).lastInsertRowid);
const send = async (app: typeof core, path: string, method: string, data?: unknown) => {
  const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data) });
  return { status: res.status, body: (await res.json()) as any };
};

describe("email sender matching", () => {
  it("matches the exact address, including inside a display name", () => {
    expect(senderMatches("DBS <ibanking.alert@dbs.com>", "ibanking.alert@dbs.com")).toBe(true);
    expect(senderMatches("iBanking.Alert@DBS.com", "ibanking.alert@dbs.com")).toBe(true);
  });
  it("rejects look-alike addresses", () => {
    expect(senderMatches("ibanking.alert@dbs.com.evil.io", "ibanking.alert@dbs.com")).toBe(false);
    expect(senderMatches("fake-ibanking.alert@dbs.com", "ibanking.alert@dbs.com")).toBe(false);
  });
  it("a bare domain covers its addresses and subdomains only", () => {
    expect(senderMatches("alerts@mail.dbs.com", "dbs.com")).toBe(true);
    expect(senderMatches("alerts@dbs.com", "@dbs.com")).toBe(true);
    expect(senderMatches("alerts@notdbs.com", "dbs.com")).toBe(false);
  });
});

describe("loose dates", () => {
  it("reads day-first, falls back to month-first when the day-first reading is impossible", () => {
    expect(parseLooseDate("05/03/2026")).toBe("2026-03-05");
    expect(parseLooseDate("12/25/2026")).toBe("2026-12-25");
  });
  it("never returns an impossible date", () => {
    expect(parseLooseDate("31 Feb 2026", "2026-03-01")).toBe("2026-03-01");
    expect(parseLooseDate("2026-13-01")).toBeNull();
  });
});

describe("transactions", () => {
  it("Undo after delete keeps the import / booking id", async () => {
    const bank = acct("rf-bank");
    const id = Number(
      db.prepare("INSERT INTO transactions(date, account_id, amount, merchant, kind, source, external_id) VALUES ('2034-01-18', ?, 5000, 'CPF', 'income', 'system', 'rf:cpf:2034-01')").run(bank).lastInsertRowid,
    );
    const del = await send(core, `/transactions/${id}`, "DELETE");
    expect(del.status).toBe(200);
    expect((await send(core, "/transactions/restore", "POST", { rows: del.body.deleted })).status).toBe(200);
    expect(db.prepare("SELECT external_id FROM transactions WHERE id = ?").get(id)).toEqual({ external_id: "rf:cpf:2034-01" });
  });
  it("moving a transfer's date moves both legs", async () => {
    const a = acct("rf-from");
    const b = acct("rf-to");
    const { body } = await send(core, "/transactions", "POST", { date: "2034-01-31", accountId: a, toAccountId: b, amount: 100_00, kind: "transfer" });
    await send(core, `/transactions/${body.ids[0]}`, "PATCH", { date: "2034-02-01" });
    const dates = db.prepare("SELECT date FROM transactions WHERE id IN (?, ?)").all(body.ids[0], body.ids[1]) as { date: string }[];
    expect(dates.map((d) => d.date)).toEqual(["2034-02-01", "2034-02-01"]);
  });
  it("clamps ?limit to at least one row", async () => {
    expect((await send(core, "/transactions?limit=-1&from=2034-01-01&to=2034-12-31", "GET")).status).toBe(200);
    expect((await send(core, "/transactions?limit=1.5", "GET")).body.length).toBe(1);
  });
});

describe("inbox approval", () => {
  db.prepare("INSERT OR REPLACE INTO fx_rates(currency, rate) VALUES ('RFX', 2)").run();
  const item = (accountId: number, amount: number, currency = "SGD") =>
    createInboxItem({ source: "email", date: "2034-03-03", merchant: "rf-shop", amount, currency, accountId, confidence: 0.1, parser: "test" })!;
  const row = (txId: number) => db.prepare("SELECT amount, kind FROM transactions WHERE id = ?").get(txId);

  it("converts an alert in another currency into the account's currency", () => {
    const bank = acct("rf-fx-bank");
    expect(row(approveInboxItem(item(bank, -100_00, "RFX"), {}))).toEqual({ amount: -200_00, kind: "expense" });
  });
  it("books money back on a card as a refund, not income", () => {
    const card = acct("rf-card", "credit_card");
    expect(row(approveInboxItem(item(card, 40_00), {}))).toEqual({ amount: 40_00, kind: "expense" });
  });
});

describe("trades", () => {
  it("won't delete a buy that a later sale depends on", async () => {
    const broker = acct("rf-broker", "brokerage");
    db.prepare(
      "INSERT OR REPLACE INTO securities(symbol, name, asset_class, currency, price, prev_close, price_at, manual_price) VALUES ('RF-T', 'RF', 'equity', 'SGD', 10, 10, datetime('now'), 1)",
    ).run();
    const ins = db.prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees, note) VALUES (?, ?, 'RF-T', ?, 10, 10, 0, '')");
    const buy = Number(ins.run("2034-01-02", broker, "buy").lastInsertRowid);
    ins.run("2034-02-02", broker, "sell");
    // Same error mapping as the real app (index.ts).
    const app = new Hono().route("/", portfolio);
    app.onError((e, c) => c.json({ error: e.message }, e instanceof HttpError ? (e.status as 400) : 500));
    const res = await send(app as unknown as typeof core, `/trades/${buy}`, "DELETE");
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/sale on 2034-02-02/);
  });
});
