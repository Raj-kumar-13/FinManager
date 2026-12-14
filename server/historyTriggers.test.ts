import { describe, expect, it, vi, beforeEach } from "vitest";

// Ledger writes must ask for a history rebuild from the earliest day they touch; the rebuild itself hits the network.
vi.mock("./services/history.js", async (orig) => ({ ...(await orig<typeof import("./services/history.js")>()), historyChanged: vi.fn(), scheduleRebuild: vi.fn() }));

const { db } = await import("./db.js");
const { core } = await import("./routes/core.js");
const { cardsDeposits } = await import("./routes/cardsDeposits.js");
const history = await import("./services/history.js");
const { replayHistory, dateRange } = history;
const changed = vi.mocked(history.historyChanged);

const acct = (name: string) => Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES (?, 'savings', 'SGD')").run(name).lastInsertRowid);
const send = (path: string, data: unknown, method = "POST") => core.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
const earliest = () => changed.mock.calls.flat().filter((d): d is string => !!d).sort()[0];

describe("backdated ledger changes rebuild history", () => {
  beforeEach(() => changed.mockClear());

  it("moving a reconciliation to an earlier date rebuilds from that date", async () => {
    const id = acct("ht-recon");
    expect((await send(`/accounts/${id}/reconcile`, { balance: 500_00 })).status).toBe(200);
    const tx = db.prepare("SELECT id, date FROM transactions WHERE account_id = ?").get(id) as { id: number; date: string };
    changed.mockClear();
    expect((await send(`/transactions/${tx.id}`, { date: "2031-12-31" }, "PATCH")).status).toBe(200);
    expect(changed).toHaveBeenCalledWith(tx.date, "2031-12-31");
  });

  it("adding, reconciling, deleting and restoring past-dated rows all ask for a rebuild", async () => {
    const id = acct("ht-all");
    await send(`/accounts/${id}/reconcile`, { balance: 100_00, date: "2031-06-30" });
    expect(earliest()).toBe("2031-06-30");
    changed.mockClear();
    const r = (await (await send("/transactions", { date: "2031-07-01", accountId: id, amount: 25_00, kind: "transfer", external: "from" })).json()) as { ids: number[] };
    expect(earliest()).toBe("2031-07-01");
    changed.mockClear();
    const del = (await (await core.request(`/transactions/${r.ids[0]}`, { method: "DELETE" })).json()) as { deleted: unknown[] };
    expect(earliest()).toBe("2031-07-01");
    changed.mockClear();
    await send("/transactions/restore", { rows: del.deleted });
    expect(earliest()).toBe("2031-07-01");
  });

  it("moving a placement's start later rebuilds from the old start", async () => {
    const fi = Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES ('ht-placement', 'fixed_income', 'SGD')").run().lastInsertRowid);
    const body = { accountId: fi, kind: "tbill", startDate: "2031-01-05", maturityDate: "2031-07-05", principal: 1000_00, maturityValue: 1020_00, trackingOnly: true };
    const { id } = (await (await cardsDeposits.request("/placements", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as { id: number };
    changed.mockClear();
    await cardsDeposits.request(`/placements/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, startDate: "2031-03-05" }) });
    expect(earliest()).toBe("2031-01-05");
  });

  it("maturing an overdue placement rebuilds from its maturity date", async () => {
    const fi = Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES ('ht-mature', 'fixed_income', 'SGD')").run().lastInsertRowid);
    // Created with a future maturity (a past one matures straight away), then left overdue.
    const body = { accountId: fi, kind: "tbill", startDate: "2025-01-05", maturityDate: "2099-07-05", principal: 1000_00, maturityValue: 1020_00, trackingOnly: true };
    const { id } = (await (await cardsDeposits.request("/placements", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as { id: number };
    db.prepare("UPDATE placements SET maturity_date = '2025-07-05' WHERE id = ?").run(id);
    changed.mockClear();
    const r = await cardsDeposits.request(`/placements/${id}/mature`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(200);
    expect(earliest()).toBe("2025-07-05");
  });

  it("only date / amount / account edits rebuild (renaming doesn't)", async () => {
    const id = acct("ht-rename");
    const r = (await (await send("/transactions", { date: "2031-08-01", accountId: id, amount: 5_00, kind: "expense", merchant: "x" })).json()) as { ids: number[] };
    changed.mockClear();
    await send(`/transactions/${r.ids[0]}`, { merchant: "y" }, "PATCH");
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("history and year range with an opening balance before the first income or spending", () => {
  it("replays a reconciliation on its own date, and reports where the ledger starts", async () => {
    const id = acct("ht-replay");
    db.prepare("INSERT INTO transactions(date, account_id, amount, merchant, kind) VALUES ('2031-12-31', ?, 1000_00, 'Balance reconciliation', 'adjustment')").run(id);
    db.prepare("INSERT INTO transactions(date, account_id, amount, merchant, kind) VALUES ('2032-01-10', ?, -40_00, 'Lunch', 'expense')").run(id);
    replayHistory(dateRange("2031-12-30", "2032-01-11"), () => null, () => 1);
    const val = (d: string) => (db.prepare("SELECT value FROM snapshots WHERE account_id = ? AND date = ?").get(id, d) as { value: number } | undefined)?.value ?? 0;
    expect([val("2031-12-30"), val("2031-12-31"), val("2032-01-10")]).toEqual([0, 1000_00, 960_00]);

    const body = (await (await core.request(`/analytics/monthly?accountId=${id}`)).json()) as { months: { month: string }[]; firstMonth: string };
    expect(body.months.map((m) => m.month)).toEqual(["2032-01"]); // the reconciliation isn't income
    expect(body.firstMonth).toBe("2031-12");
  });
});
