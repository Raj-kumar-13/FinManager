import { describe, expect, it, vi } from "vitest";

vi.mock("./services/prices.js", async (orig) => ({
  ...(await orig<typeof import("./services/prices.js")>()),
  lookupSecurity: vi.fn(async () => {
    throw new Error("offline in tests");
  }),
}));
vi.mock("./services/history.js", async (orig) => ({ ...(await orig<typeof import("./services/history.js")>()), scheduleRebuild: vi.fn() }));

const { db } = await import("./db.js");
const { parseUobCard, parseStatement, parseMoomooStatement, rowMerchant } = await import("./services/fileImports/statements.js");
const { previewStatement, commitStatement } = await import("./services/fileImports/reconcile.js");
const { previewBroker, commitBroker } = await import("./services/fileImports/broker.js");
const { undoBatch } = await import("./services/fileImports/batches.js");
type PdfLine = import("./services/fileImports/pdf.js").PdfLine;

// Synthetic statements laid out like the real PDFs (positions in points). All names and numbers are made up.
const line = (page: number, y: number, ...items: [number, string][]): PdfLine => ({ page, y, items: items.map(([x, s]) => ({ x, s })) });
const FOOTER = (p: number) => line(p, 19, [36, "United Overseas Bank Limited • 80 Raffles Place"]);

const card = (amounts = { coffee: "4.50" }): PdfLine[] => [
  line(1, 730, [380, "Statement Date"], [504, "06 JAN 2035"]),
  line(1, 583, [61, "TEST CARD"], [152, "1111-2222-3333-4444"], [257, "A N OTHER"], [421, "95.50"], [523, "50.00"]),
  line(1, 529, [61, "TEST CARD"]),
  line(1, 508, [61, "1111-2222-3333-4444 A N OTHER"]),
  line(1, 489, [63, "Post"], [103, "Trans"], [149, "Description of Transaction"], [474, "Transaction Amount"]),
  line(1, 480, [63, "Date"], [103, "Date"], [530, "SGD"]),
  line(1, 459, [149, "PREVIOUS BALANCE"], [515, "200.00"]),
  line(1, 438, [61, "16 DEC"], [103, "16 DEC"], [149, "PAYMT THRU E-BANK/HOMEB/CYBERB (EP55)"], [515, "200.00 CR"]),
  line(1, 417, [61, "20 DEC"], [103, "18 DEC"], [149, "COFFEE HOUSE 12345678 SINGAPORE"], [530, amounts.coffee]),
  line(1, 408, [149, "Ref No. : 11112222333344445555"]),
  line(1, 387, [61, "03 JAN"], [103, "30 DEC"], [149, "BOOKSHOP SINGAPORE"], [526, "60.00"]),
  line(1, 378, [149, "Ref No. : 11112222333344446666"]),
  FOOTER(1),
  line(2, 761, [519, "Page 2 of 2"]),
  line(2, 735, [61, "TEST CARD"]),
  line(2, 714, [61, "1111-2222-3333-4444 A N OTHER (continued)"]),
  line(2, 695, [63, "Post"], [103, "Trans"], [149, "Description of Transaction"], [474, "Transaction Amount"]),
  line(2, 665, [61, "05 JAN"], [103, "04 JAN"], [149, "GROCER SINGAPORE"], [526, "31.00"]),
  line(2, 656, [149, "Ref No. : 11112222333344447777"]),
  line(2, 425, [149, "SUB TOTAL"], [515, "95.50"]),
  line(2, 404, [149, "TOTAL BALANCE FOR TEST CARD"], [515, "95.50"]),
  line(2, 368, [50, "------ End of Transaction Details ------"]),
  line(2, 176, [99, "1111-2222-3333-4444"], [265, "95.50"], [380, "50.00"]),
  FOOTER(2),
];

const bank = (): PdfLine[] => [
  line(1, 576, [47, "Statement of Account"]),
  line(1, 564, [47, "Period: 01 Mar 2035 to 31 Mar 2035"]),
  FOOTER(1),
  line(2, 687, [52, "Account Transaction Details"]),
  line(2, 668, [52, "One Account"], [112, "000-111-222-3"]),
  line(2, 645, [52, "Date"], [120, "Description"], [344, "Withdrawals"], [435, "Deposits"], [517, "Balance"]),
  line(2, 638, [372, "SGD"], [451, "SGD"], [530, "SGD"]),
  line(2, 622, [52, "01 Mar"], [120, "BALANCE B/F"], [510, "1,000.00"]),
  line(2, 604, [52, "02 Mar"], [120, "PAYNOW-FAST"], [367, "38.30"], [510, "961.70"]),
  line(2, 594, [120, "PIB3503020000000001"]),
  line(2, 585, [120, "NOODLE STALL"]),
  line(2, 575, [120, "OTHR Transfer"]),
  line(2, 558, [52, "05 Mar"], [120, "Bill Payment"], [356, "95.50"], [510, "866.20"]),
  line(2, 549, [120, "mBK-UOB Cards"]),
  line(2, 540, [120, "1111222233334444"]),
  FOOTER(2),
  line(3, 744, [518, "Page 3 of 3"]),
  line(3, 722, [52, "Account Transaction Details"]),
  line(3, 703, [52, "One Account"], [112, "000-111-222-3 (continued)"]),
  line(3, 682, [52, "Date"], [120, "Description"], [344, "Withdrawals"], [435, "Deposits"], [517, "Balance"]),
  line(3, 622, [52, "25 Mar"], [120, "Inward CR - GIRO"], [435, "3,000.00"], [510, "3,866.20"]),
  line(3, 613, [120, "SALA Salary Payment"]),
  line(3, 604, [120, "ACME PTE LTD"]),
  line(3, 254, [120, "Total"], [352, "133.80"], [431, "3,000.00"], [505, "3,866.20"]),
  line(3, 236, [47, "------ End of Transaction Details ------"]),
  FOOTER(3),
];

const moomoo = (): PdfLine[] => [
  line(1, 576, [669, "Monthly Statement of Margin Account (0000) - Securities"]),
  line(1, 569, [776, "Mar 2035"]),
  line(1, 553, [53, "SGD"], [287, "Date/Time"], [418, "Type"], [549, "Amount"], [680, "Comment"]),
  line(1, 536, [287, "-"], [418, "Buy Amount"], [549, "0.00"]),
  line(1, 529, [53, "Starting Cash"], [243, "10.00"]),
  line(1, 505, [53, "Ending Cash"], [235, "522.00"]),
  line(1, 474, [53, "Ending Unsettled Cash"], [243, "0.00"], [680, "FAST0000000001"]),
  line(1, 469, [287, "2035/03/05 08:59:44"], [418, "Cash In Out"], [549, "+500.00"]),
  line(1, 455, [680, "S68 CASH DIVIDEND AT SGD0.125/"]),
  line(1, 452, [287, "2035/03/11 09:43:09"], [418, "Corporate Action"], [549, "+12.00"]),
  line(1, 448, [680, "SGD0.115 PER SHARE"]),
  line(1, 381, [418, "SGD Total"], [549, "512.00"]),
  line(2, 214, [44, "Ending Positions"]),
  line(2, 177, [50, "Symbol"], [112, "Exchange"], [175, "Currency"], [253, "Settled Quantity"], [310, "Unsettled Quantity"], [399, "Quantity"], [459, "Multiplier"]),
  line(2, 158, [50, "Singapore"]),
  line(2, 153, [50, "Exchange"], [112, "SGX"], [175, "SGD"], [287, "100"], [352, "0"], [413, "100"], [480, "1"]),
  line(2, 149, [50, "S68"]),
  line(2, 22, [44, "Moomoo Financial Singapore Pte. Ltd."]),
];

function account(name: string, institution: string, type: string, opening = 0) {
  return Number(db.prepare("INSERT INTO accounts(name, institution, type, currency, opening_balance) VALUES (?, ?, ?, 'SGD', ?)").run(name, institution, type, opening).lastInsertRowid);
}
function tx(accountId: number, date: string, amount: number, merchant: string, kind = amount < 0 ? "expense" : "income") {
  return Number(db.prepare("INSERT INTO transactions(date, account_id, amount, merchant, kind) VALUES (?, ?, ?, ?, ?)").run(date, accountId, amount, merchant, kind).lastInsertRowid);
}
const get = (id: number) => db.prepare("SELECT * FROM transactions WHERE id = ?").get(id) as { date: string; amount: number; kind: string; transfer_id: string | null; external_id: string | null } | undefined;

describe("statement readers", () => {
  it("reads a UOB card statement across pages, with years, signs and totals", () => {
    const s = parseUobCard(card())!;
    expect(s.format).toBe("uob-card");
    expect(s.period).toEqual({ from: "2034-12-07", to: "2035-01-06" });
    expect(s.sections).toHaveLength(1);
    const sec = s.sections[0];
    expect(sec).toMatchObject({ key: "4444", label: "TEST CARD", opening: -20000, closing: -9550 });
    expect(sec.rows.map((r) => [r.date, r.postDate, r.amount])).toEqual([
      ["2034-12-16", "2034-12-16", 20000],
      ["2034-12-18", "2034-12-20", -450],
      ["2034-12-30", "2035-01-03", -6000],
      ["2035-01-04", "2035-01-05", -3100],
    ]);
    expect(sec.rows[1].ref).toBe("11112222333344445555");
    expect(rowMerchant("uob-card", sec.rows[1])).toBe("COFFEE HOUSE");
    expect(sec.checks.every((c) => c.ok)).toBe(true);
    // Stable ids: reading the same statement twice gives the same ids.
    expect(parseUobCard(card())!.sections[0].rows.map((r) => r.id)).toEqual(sec.rows.map((r) => r.id));
  });

  it("flags a statement whose rows don't add up", () => {
    const s = parseUobCard(card({ coffee: "4.60" }))!;
    expect(s.sections[0].checks[0].ok).toBe(false);
  });

  it("reads a UOB account statement: direction from the running balance, counterparty as the label", () => {
    const s = parseStatement(bank())!;
    expect(s.format).toBe("uob-bank");
    expect(s.period).toEqual({ from: "2035-03-01", to: "2035-03-31" });
    const sec = s.sections[0];
    expect(sec).toMatchObject({ key: "2223", label: "One Account", opening: 100000, closing: 386620 });
    expect(sec.rows.map((r) => [r.date, r.amount, rowMerchant("uob-bank", r)])).toEqual([
      ["2035-03-02", -3830, "NOODLE STALL"],
      ["2035-03-05", -9550, "Bill payment · UOB Cards"],
      ["2035-03-25", 300000, "ACME PTE LTD"],
    ]);
    expect(sec.checks.map((c) => c.ok)).toEqual([true, true, true]);
  });

  it("reads a moomoo monthly statement into broker records with checks and positions", () => {
    const p = parseMoomooStatement(moomoo())!;
    expect(p.format).toBe("moomoo-statement");
    expect(p.period).toEqual({ from: "2035-03-01", to: "2035-03-31" });
    expect(p.records).toEqual([
      { kind: "cash", cashKind: "deposit", date: "2035-03-05", currency: "SGD", amount: 500, description: "" },
      { kind: "dividend", date: "2035-03-11", symbol: "S68", name: "Singapore Exchange", market: "SG", currency: "SGD", amount: 12, tax: 0 },
    ]);
    expect(p.checks!.every((c) => c.ok)).toBe(true);
    expect(p.positions).toEqual([{ symbol: "S68", name: "Singapore Exchange", market: "SGX", currency: "SGD", quantity: 100, fund: false }]);
    expect(parseStatement(moomoo())).toBeNull();
  });
});

describe("statement reconcile", () => {
  it("adds what's missing, corrects dates/amounts, pairs the card payment, flags extras — and undo restores it all", () => {
    const cardId = account("One Card", "UOB", "credit_card", -20000);
    const bankId = account("Everyday", "OCBC", "checking");
    const coffee = tx(cardId, "2034-12-18", -450, "Coffee House");
    const book = tx(cardId, "2034-12-30", -5500, "Bookshop");
    const grocer = tx(cardId, "2035-01-02", -3100, "Grocer");
    const taxi = tx(cardId, "2034-12-20", -1200, "Taxi");
    const billPaid = tx(bankId, "2034-12-16", -20000, "UOB card bill");

    const stmt = parseUobCard(card())!;
    // Suggests a UOB card when you don't pick (the shared test DB has several, so pick explicitly below).
    const suggested = previewStatement(stmt, "jan.pdf", {}).accountId;
    expect(db.prepare("SELECT type, institution FROM accounts WHERE id = ?").get(suggested)).toEqual({ type: "credit_card", institution: "UOB" });
    const p = previewStatement(stmt, "jan.pdf", { accountId: cardId });
    const by = Object.fromEntries(p.rows.map((r) => [r.merchant, r]));
    expect(by["COFFEE HOUSE"]).toMatchObject({ status: "matched", match: { id: coffee } });
    expect(by["BOOKSHOP"]).toMatchObject({ status: "fix", fix: { amount: -6000 }, match: { id: book } });
    expect(by["GROCER"]).toMatchObject({ status: "fix", fix: { date: "2035-01-04" }, match: { id: grocer } });
    expect(by["PAYMT THRU E-BANK/HOMEB/CYBERB (EP55)"]).toMatchObject({ status: "new", transfer: { accountName: "Everyday" } });
    expect(p.missing.map((m) => m.id)).toEqual([taxi]);
    expect(p.ledgerBalance).toBe(-20000 - 450 - 5500 - 3100 - 1200);
    const after = p.ledgerBalance! + p.rows.reduce((a, r) => a + r.effect, 0) - p.missing.reduce((a, m) => a + m.amount, 0);
    expect(after).toBe(p.statementBalance);

    const r = commitStatement(stmt, "jan.pdf", { accountId: cardId, section: "4444", skip: [], restore: [], keep: [], remove: [taxi], merchants: {} });
    expect(r).toMatchObject({ added: 1, fixed: 2, matched: 1, linked: 1, removed: 1 });
    expect(get(book)!.amount).toBe(-6000);
    expect(get(grocer)!.date).toBe("2035-01-04");
    expect(get(taxi)).toBeUndefined();
    const pay = db.prepare("SELECT * FROM transactions WHERE import_batch = ?").get(r.batchId) as { kind: string; transfer_id: string; amount: number };
    expect(pay).toMatchObject({ kind: "transfer", amount: 20000 });
    expect(get(billPaid)).toMatchObject({ kind: "transfer", transfer_id: pay.transfer_id });

    // Re-reading the same statement: everything lines up, balance matches.
    const again = previewStatement(stmt, "jan.pdf", { accountId: cardId });
    expect(again.rows.every((x) => x.status === "matched")).toBe(true);
    expect(again.missing).toEqual([]);
    expect(again.ledgerBalance).toBe(again.statementBalance);
    expect(commitStatement(stmt, "jan.pdf", { accountId: cardId, section: "4444", skip: [], restore: [], keep: [], remove: [], merchants: {} })).toMatchObject({ batchId: "", matched: 4 });

    undoBatch(r.batchId);
    expect(get(book)!.amount).toBe(-5500);
    expect(get(grocer)!.date).toBe("2035-01-02");
    expect(get(coffee)!.external_id).toBeNull();
    expect(get(taxi)).toMatchObject({ date: "2034-12-20", amount: -1200 });
    expect(get(billPaid)).toMatchObject({ kind: "expense", transfer_id: null });
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE account_id = ?").get(cardId)).toEqual({ n: 4 });
  });

  it("respects left-out rows and rows kept as they are", () => {
    const cardId = account("Spare Card", "UOB", "credit_card", -20000);
    const book = tx(cardId, "2034-12-30", -5500, "Bookshop");
    const stmt = parseUobCard(card())!;
    const p = previewStatement(stmt, "jan.pdf", { accountId: cardId });
    const grocerId = p.rows.find((x) => x.merchant === "GROCER")!.id;
    const bookId = p.rows.find((x) => x.merchant === "BOOKSHOP")!.id;
    const r = commitStatement(stmt, "jan.pdf", { accountId: cardId, section: "4444", skip: [grocerId], restore: [], keep: [bookId], remove: [], merchants: { [p.rows[1].id]: "Coffee" } });
    expect(r).toMatchObject({ added: 2, fixed: 0, left: 1 });
    expect(get(book)!.amount).toBe(-5500);
    expect(db.prepare("SELECT merchant FROM transactions WHERE external_id = ?").get(p.rows[1].id)).toEqual({ merchant: "Coffee" });
    // The left-out row stays out next time.
    expect(previewStatement(stmt, "jan.pdf", { accountId: cardId }).rows.find((x) => x.id === grocerId)!.status).toBe("skipped");
    undoBatch(r.batchId);
    expect(previewStatement(stmt, "jan.pdf", { accountId: cardId }).rows.find((x) => x.id === grocerId)!.status).toBe("new");
  });

  it("uses your category / transfer choice per row, and saves no statement noise as notes", () => {
    const cardId = account("Choice Card", "UOB", "credit_card", -20000);
    const bankId = account("Choice Bank", "OCBC", "checking");
    const cat = Number(db.prepare("INSERT INTO categories(name, kind) VALUES ('Books test', 'expense')").run().lastInsertRowid);
    const stmt = parseUobCard(card())!;
    const p = previewStatement(stmt, "jan.pdf", { accountId: cardId });
    const id = (m: string) => p.rows.find((x) => x.merchant === m)!.id;
    const payment = id("PAYMT THRU E-BANK/HOMEB/CYBERB (EP55)");
    const r = commitStatement(stmt, "jan.pdf", {
      accountId: cardId,
      section: "4444",
      skip: [],
      restore: [],
      keep: [],
      remove: [],
      merchants: {},
      choices: { [id("BOOKSHOP")]: { categoryId: cat }, [payment]: { transfer: bankId }, [id("GROCER")]: { categoryId: null } },
    });
    const row = (ext: string) => db.prepare("SELECT * FROM transactions WHERE external_id = ?").get(ext) as { category_id: number | null; kind: string; transfer_id: string | null; note: string };
    expect(row(id("BOOKSHOP"))).toMatchObject({ category_id: cat, kind: "expense", note: "" });
    expect(row(id("GROCER"))).toMatchObject({ category_id: null, kind: "expense" });
    // No bank row to pair with → the other leg is created on the chosen account.
    const leg = db.prepare("SELECT * FROM transactions WHERE account_id = ? AND transfer_id = ?").get(bankId, row(payment).transfer_id) as { amount: number; kind: string };
    expect(leg).toMatchObject({ amount: -20000, kind: "transfer" });
    undoBatch(r.batchId);
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE account_id IN (?, ?)").get(cardId, bankId)).toEqual({ n: 0 });
  });

  it("offers the statement's opening balance as a fresh account's starting balance, and undo puts it back", () => {
    const cardId = account("Fresh Card", "UOB", "credit_card", 0);
    const stmt = parseUobCard(card())!;
    const p = previewStatement(stmt, "jan.pdf", { accountId: cardId });
    expect(p.openingFix).toEqual({ from: 0, to: -20000 });
    const r = commitStatement(stmt, "jan.pdf", { accountId: cardId, section: "4444", skip: [], restore: [], keep: [], remove: [], merchants: {}, setOpening: true });
    const again = previewStatement(stmt, "jan.pdf", { accountId: cardId });
    expect(again.openingFix).toBeNull();
    expect(again.ledgerBalance).toBe(again.statementBalance);
    undoBatch(r.batchId);
    expect(db.prepare("SELECT opening_balance b FROM accounts WHERE id = ?").get(cardId)).toEqual({ b: 0 });
  });

  it("adds a statement's bus / MRT fares as one transaction", () => {
    const lines = card();
    // Three daily fares (one refunded in part) around the coffee row; the statement totals are adjusted to match.
    const fares = [
      line(1, 430, [61, "19 DEC"], [103, "17 DEC"], [149, "BUS/MRT 123456789 SINGAPORE"], [530, "2.10"]),
      line(1, 400, [61, "21 DEC"], [103, "19 DEC"], [149, "BUS/MRT 123456789 SINGAPORE"], [530, "3.40"]),
      line(1, 395, [61, "22 DEC"], [103, "20 DEC"], [149, "BUS/MRT 123456789 SINGAPORE"], [530, "0.50 CR"]),
    ];
    const at = lines.findIndex((l) => l.items.some((it) => it.s === "BOOKSHOP SINGAPORE"));
    lines.splice(at, 0, ...fares);
    for (const l of lines) for (const it of l.items) if (it.s === "95.50") it.s = "100.50";
    const stmt = parseUobCard(lines)!;
    const rows = stmt.sections[0].rows;
    const transit = rows.filter((r) => /BUS\/MRT/.test(r.description));
    expect(transit).toHaveLength(1);
    expect(transit[0]).toMatchObject({ date: "2034-12-20", amount: -500 });
    expect(transit[0].description).toBe("BUS/MRT · 3 charges on 3 days, 17 Dec – 20 Dec");
    expect(rowMerchant("uob-card", transit[0])).toBe("Bus/MRT");
    expect(stmt.sections[0].checks.every((c) => c.ok)).toBe(true);
    expect(parseUobCard(lines)!.sections[0].rows.find((r) => r.amount === -500)!.id).toBe(transit[0].id); // stable on re-import
  });

  it("a statement dated at a month end covers the whole month (31 Mar → from 1 Mar)", () => {
    const lines = card();
    for (const l of lines) for (const it of l.items) if (it.s === "06 JAN 2035") it.s = "31 MAR 2035";
    expect(parseUobCard(lines)!.period).toEqual({ from: "2035-03-01", to: "2035-03-31" });
  });

  it("removing a transfer that isn't on the statement removes both legs (undo restores both)", () => {
    const cardId = account("Leg Card", "UOB", "credit_card", -20000);
    const bankId = account("Leg Bank", "OCBC", "checking");
    const tid = "leg-transfer-test";
    const leg = (acc: number, amt: number) =>
      Number(db.prepare("INSERT INTO transactions(date, account_id, amount, merchant, kind, transfer_id) VALUES ('2034-12-28', ?, ?, 'Moved', 'transfer', ?)").run(acc, amt, tid).lastInsertRowid);
    const onCard = leg(cardId, 500_00);
    leg(bankId, -500_00);
    const stmt = parseUobCard(card())!;
    const p = previewStatement(stmt, "jan.pdf", { accountId: cardId });
    expect(p.missing.map((m) => m.id)).toContain(onCard);
    const r = commitStatement(stmt, "jan.pdf", { accountId: cardId, section: "4444", skip: [], restore: [], keep: [], remove: [onCard], merchants: {} });
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE transfer_id = ?").get(tid)).toEqual({ n: 0 });
    undoBatch(r.batchId);
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE transfer_id = ?").get(tid)).toEqual({ n: 2 });
  });

  it("rejects an account in another currency", () => {
    const usd = Number(db.prepare("INSERT INTO accounts(name, type, currency) VALUES ('USD card', 'credit_card', 'USD')").run().lastInsertRowid);
    expect(() => previewStatement(parseUobCard(card())!, "jan.pdf", { accountId: usd })).toThrow(/SGD/);
  });
});

describe("moomoo statement import", () => {
  it("imports deposits and dividends, pairs the deposit with the bank row already there, and checks holdings", async () => {
    const broker = account("moomoo", "Moomoo", "brokerage");
    const bankId = account("Savings", "DBS", "savings");
    const sent = tx(bankId, "2035-03-04", -50000, "To moomoo");
    const parsed = parseMoomooStatement(moomoo())!;
    const p = previewBroker(parsed, "mar.pdf", broker);
    expect(p.counts).toMatchObject({ deposits: 1, dividends: 1 });
    expect(p.positions).toEqual([expect.objectContaining({ symbol: "S68", yahoo: "S68.SI", quantity: 100, held: 0, ok: false })]);
    expect(p.checks.every((c) => c.ok)).toBe(true);

    const r = await commitBroker(parsed, "mar.pdf", { accountId: broker, symbolMap: {}, depositAccountId: bankId });
    expect(r).toMatchObject({ cash: 1, dividends: 1 });
    const dep = db.prepare("SELECT * FROM transactions WHERE account_id = ? AND import_batch = ?").get(broker, r.batchId) as { transfer_id: string };
    expect(get(sent)).toMatchObject({ kind: "transfer", transfer_id: dep.transfer_id });
    expect(db.prepare("SELECT COUNT(*) n FROM transactions WHERE account_id = ?").get(bankId)).toEqual({ n: 1 });

    // Re-import: nothing new.
    expect(previewBroker(parsed, "mar.pdf", broker).duplicates).toBe(2);
    undoBatch(r.batchId);
    expect(get(sent)).toMatchObject({ kind: "expense", transfer_id: null });
    expect(db.prepare("SELECT COUNT(*) n FROM trades WHERE account_id = ?").get(broker)).toEqual({ n: 0 });
  });

  it("treats a deposit typed by hand in the brokerage account as already there", () => {
    const broker = account("moomoo 2", "Moomoo", "brokerage");
    tx(broker, "2035-03-06", 50000, "Top up", "transfer");
    const p = previewBroker(parseMoomooStatement(moomoo())!, "mar.pdf", broker);
    expect(p.rows.find((r) => r.kind === "cash")!.status).toBe("duplicate");
  });
});
