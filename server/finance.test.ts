import { describe, expect, it, beforeAll } from "vitest";
import { db } from "./db.js";
import { applyRule, parseAmountToCents, parseLooseDate } from "./services/parser.js";
import { computeHoldings, findDuplicate, normalizeMerchant } from "./services/ledger.js";
import { detectColumns, parseCsv } from "./services/imports.js";
import { STARTER_RULES } from "./services/seed.js";

describe("amount parsing", () => {
  it.each([
    ["1,234.56", 123456],
    ["SGD18.50", 1850],
    ["$ 42.1", 4210],
    ["1.234,56", 123456],
    ["-12.00", 1200],
    ["7", 700],
  ])("%s → %i cents", (raw, cents) => expect(parseAmountToCents(raw)).toBe(cents));
  it("returns null for junk", () => expect(parseAmountToCents("abc")).toBeNull());
});

describe("date parsing (day-first, bank formats)", () => {
  it.each([
    ["2026-12-03", "2026-12-03"],
    ["03/12/2026", "2026-12-03"],
    ["03/12/26", "2026-12-03"],
    ["3 Dec 2026", "2026-12-03"],
    ["Dec 3, 2026", "2026-12-03"],
  ])("%s → %s", (raw, iso) => expect(parseLooseDate(raw)).toBe(iso));
  it("fills the year from the email date", () => expect(parseLooseDate("02 Dec", "2026-12-05T10:00:00Z")).toBe("2026-12-02"));
});

describe("starter bank rules", () => {
  it("parses a DBS card alert", () => {
    const r = applyRule({ ...STARTER_RULES[0], account_id: 1 } as never, {
      from: "ibanking.alert@dbs.com",
      subject: "Card Transaction Alert",
      text: "Transaction Alerts\nDate & Time: 02 Dec 18:20 (SGT)\nAmount: SGD23.40\nFrom: DBS/POSB card ending 1234\nTo: TOAST BOX - BUGIS\n",
      date: "2026-12-02T10:20:00Z",
    });
    expect(r).toMatchObject({ ok: true, amount: -2340, currency: "SGD", merchant: "TOAST BOX - BUGIS", date: "2026-12-02" });
    expect(r!.confidence).toBeGreaterThanOrEqual(0.95);
  });
  it("parses a UOB card alert", () => {
    const r = applyRule({ ...STARTER_RULES[1], account_id: null } as never, {
      from: "unialerts@uobgroup.com",
      subject: "",
      text: "A transaction of SGD 42.10 was made with your UOB Card ending 5678 on 03/12/2026 at NTUC FAIRPRICE - TAMPINES. If unauthorised, call now.",
    });
    expect(r).toMatchObject({ amount: -4210, merchant: "NTUC FAIRPRICE - TAMPINES", date: "2026-12-03" });
  });
});

describe("merchant normalisation", () => {
  it("strips processor noise so rules generalise", () => {
    expect(normalizeMerchant("GRABFOOD*SG 123456")).toBe("grabfood");
    expect(normalizeMerchant("NTUC FairPrice Pte Ltd")).toBe("ntuc fairprice");
  });
});

describe("CSV import column detection", () => {
  it("handles debit/credit layouts with preamble rows", () => {
    const rows = parseCsv('Account Statement\n\nTransaction Date,Description,Debit Amount,Credit Amount\n01 Dec 2026,"GRAB, SINGAPORE",12.30,\n02 Dec 2026,SALARY,,5000.00\n');
    const cols = detectColumns(rows)!;
    expect(cols).toMatchObject({ headerRow: 1, date: 0, desc: 1, debit: 2, credit: 3 });
    expect(rows[2][1]).toBe("GRAB, SINGAPORE");
  });
});

describe("holdings — weighted average cost", () => {
  beforeAll(() => {
    db.prepare("INSERT INTO accounts(id, name, type, currency) VALUES (900, 'Test broker', 'brokerage', 'USD')").run();
    db.prepare("INSERT INTO securities(symbol, currency, price) VALUES ('TST', 'USD', 20)").run();
    const t = db.prepare("INSERT INTO trades(date, account_id, symbol, type, quantity, price, fees) VALUES (?, 900, 'TST', ?, ?, ?, ?)");
    t.run("2026-01-01", "buy", 10, 10, 0); // cost 100
    t.run("2026-02-01", "buy", 10, 20, 0); // cost 300, avg 15
    t.run("2026-03-01", "sell", 5, 30, 1); // realised 5*30 - 1 - 5*15 = 74
    t.run("2026-04-01", "dividend", 0, 12, 2); // 10 net
  });
  it("tracks quantity, avg cost, realised P&L and dividends", () => {
    const h = computeHoldings().find((x) => x.symbol === "TST")!;
    expect(h.quantity).toBe(15);
    expect(h.avgCost).toBeCloseTo(15);
    expect(h.costBasis).toBeCloseTo(225);
    expect(h.realized).toBeCloseTo(74);
    expect(h.dividends).toBeCloseTo(10);
  });
});

describe("duplicate detection", () => {
  it("matches same account + amount within ±3 days", () => {
    db.prepare("INSERT INTO accounts(id, name, type, currency) VALUES (901, 'Card', 'credit_card', 'SGD')").run();
    const id = Number(db.prepare("INSERT INTO transactions(date, account_id, amount, kind) VALUES ('2026-12-01', 901, -4210, 'expense')").run().lastInsertRowid);
    expect(findDuplicate(901, "2026-12-03", -4210)).toBe(id);
    expect(findDuplicate(901, "2026-12-08", -4210)).toBeNull();
    expect(findDuplicate(901, "2026-12-02", -4211)).toBeNull();
  });
});

describe("hardening regressions", () => {
  it("regex rules stay fast on adversarial email bodies (ReDoS cap)", () => {
    const evil = "SGD 1.00 at x on ".repeat(5000);
    const t0 = performance.now();
    for (const rule of STARTER_RULES) applyRule({ ...rule, account_id: null } as never, { from: "", subject: "", text: evil });
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});
