import { hashKey, occurrenceKeys } from "./common.js";
import { lineText, type PdfLine } from "./pdf.js";
import type { BrokerRec, CashRec, DividendRec, ParsedBroker, StatementCheck, StatementPosition } from "./broker.js";

/**
 * Deterministic readers for PDF statements, working on positioned lines (see pdf.ts):
 *  - UOB credit card statements (any number of cards per statement)
 *  - UOB deposit account statements ("Statement of Account", e.g. One Account)
 *  - moomoo monthly account statements (cash movements, dividends, ending positions) → broker records
 * Every reader cross-checks its rows against the statement's own totals, so a layout change shows up as a
 * failed check instead of silently wrong numbers.
 */

export type StatementFormat = "uob-card" | "uob-bank";

export interface StatementRow {
  /** Stable across re-imports of the same statement (and overlapping ones). */
  id: string;
  date: string; // transaction date
  postDate: string | null; // cards: posting date
  description: string; // main description line, as printed
  detail: string[]; // continuation lines (bank: reference, counterparty, purpose)
  ref: string;
  amount: number; // cents, account's point of view: money out / charges negative
  balance: number | null; // bank: running balance after this row
}

export interface StatementSection {
  key: string; // last digits of the card / account number
  label: string; // "UOB ONE CARD", "One Account"
  currency: string;
  opening: number | null; // cents, account's point of view (card balance owed is negative)
  closing: number | null;
  rows: StatementRow[];
  checks: StatementCheck[];
}

export interface Statement {
  format: StatementFormat;
  institution: string;
  period: { from: string; to: string };
  sections: StatementSection[];
}

// ── Shared helpers ────────────────────────────────────────────────────────
const MONTHS: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const MONEY = /^[+-]?[\d,]+\.\d{2}(\s*(CR|DR))?$/i;
const isMoney = (s: string) => MONEY.test(s.trim());
const pad = (n: number) => String(n).padStart(2, "0");

/** "1,234.56" / "+500.00" / "12.00 CR" → signed cents (CR positive, DR negative, otherwise the sign shown). */
function moneyCents(s: string) {
  const t = s.trim();
  const v = Math.round(Number(t.replace(/[^\d.]/g, "")) * 100);
  if (/CR$/i.test(t)) return v;
  if (/DR$/i.test(t) || t.startsWith("-")) return -v;
  return v;
}

/** "16 SEP" / "01 Sep" → day + month. */
function dayMonth(s: string) {
  const m = /^(\d{1,2}) ([A-Za-z]{3})$/.exec(s.trim());
  const month = m && MONTHS[m[2].toUpperCase()];
  return m && month ? { d: Number(m[1]), m: month } : null;
}

/** "06 OCT 2026" / "30 Sep 2026" → ISO date. */
function fullDate(s: string) {
  const m = /(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/.exec(s);
  const month = m && MONTHS[m[2].toUpperCase()];
  return m && month ? `${m[3]}-${pad(month)}-${pad(Number(m[1]))}` : null;
}

/** Day + month without a year, placed at or before `ref` (statements never list future-dated rows). */
function withYear(dm: { d: number; m: number }, ref: string) {
  const y = Number(ref.slice(0, 4)) - (dm.m > Number(ref.slice(5, 7)) ? 1 : 0);
  return `${y}-${pad(dm.m)}-${pad(dm.d)}`;
}

function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const fmt = (cents: number) => (cents / 100).toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function totalsCheck(label: string, expected: number | null, actual: number): StatementCheck {
  if (expected == null) return { label, ok: false, detail: "Couldn't find this total on the statement" };
  return { label, ok: expected === actual, detail: expected === actual ? fmt(expected) : `statement ${fmt(expected)} · rows add up to ${fmt(actual)}` };
}

function keyRows(format: string, section: string, rows: Omit<StatementRow, "id">[]): StatementRow[] {
  const ids = occurrenceKeys(rows, (r) => [format, section, r.date, r.amount, r.ref || [r.description, ...r.detail].join(" ")].join("|"));
  return rows.map((r, i) => ({ ...r, id: `stmt:${ids[i]}` }));
}

const isUob = (lines: PdfLine[]) => lines.some((l) => /United Overseas Bank|uobgroup\.com|uob\.com\.sg/i.test(lineText(l)));

// ── UOB credit card ───────────────────────────────────────────────────────
const CARD_NO = /^((?:[\dX*]{4}-){3}\d{4})\b/;

export function parseUobCard(lines: PdfLine[]): Statement | null {
  const texts = lines.map(lineText);
  if (!isUob(lines) || !texts.some((t) => /Statement Date/.test(t)) || !texts.some((t) => /Description of Transaction/.test(t))) return null;
  let stmtDate: string | null = null;
  for (const l of lines) {
    const i = l.items.findIndex((it) => /^Statement Date$/i.test(it.s));
    if (i >= 0) stmtDate = l.items.slice(i + 1).map((it) => fullDate(it.s)).find(Boolean) ?? null;
    if (stmtDate) break;
  }
  if (!stmtDate) return null;

  type Sec = Omit<StatementSection, "rows" | "checks"> & { rows: Omit<StatementRow, "id">[] };
  const sections = new Map<string, Sec>();
  let cur: Sec | null = null;
  let last: Omit<StatementRow, "id"> | null = null;
  let page = 0;
  lines.forEach((l, li) => {
    if (l.page !== page) (page = l.page), (last = null);
    const t = lineText(l);
    if (/End of Transaction Details/i.test(t)) return void ((cur = null), (last = null));
    const first = l.items[0];
    const card = CARD_NO.exec(first.s);
    // The card's own header line ("1234-…-5678 NAME"), not the summary / payment-slip tables that carry amounts.
    if (card && !l.items.some((it) => isMoney(it.s))) {
      const key = card[1].slice(-4);
      const prev = lines[li - 1];
      const label = prev && prev.page === l.page && !CARD_NO.test(prev.items[0].s) ? lineText(prev) : "Card";
      cur = sections.get(key) ?? { key, label, currency: "SGD", opening: null, closing: null, rows: [] };
      sections.set(key, cur);
      last = null;
      return;
    }
    if (!cur) return;
    const money = l.items.filter((it) => it.x > 300 && isMoney(it.s));
    // Card amounts are owed unless marked "CR": charges reduce the card's balance, credits add to it.
    const amount = money.length ? (/CR$/i.test(money[money.length - 1].s) ? 1 : -1) * Math.abs(moneyCents(money[money.length - 1].s)) : null;
    if (/^PREVIOUS BALANCE/i.test(t) && amount != null) return void (cur.opening = amount);
    if (/^SUB TOTAL/i.test(t)) return;
    if (/^TOTAL BALANCE FOR/i.test(t) && amount != null) return void ((cur.closing = amount), (last = null));
    const post = dayMonth(first.s);
    const trans = l.items[1] && dayMonth(l.items[1].s);
    if (post && trans && amount != null) {
      const desc = l.items.slice(2).filter((it) => !money.includes(it));
      last = {
        date: withYear(trans, stmtDate!),
        postDate: withYear(post, stmtDate!),
        description: desc.map((it) => it.s).join(" "),
        detail: [],
        ref: "",
        amount,
        balance: null,
      };
      cur.rows.push(last);
      return;
    }
    if (last && first.x >= 120 && !money.length) {
      const ref = /^Ref No\.?\s*:\s*(\S+)/i.exec(t);
      if (ref) last.ref = ref[1];
      else last.detail.push(t);
    }
  });
  if (!sections.size) return null;

  // The day after the same date last month, clamped to that month's length (31 Mar → after 28 Feb, not "31 Feb").
  const [sy, sm, sd] = stmtDate.split("-").map(Number);
  const prevLast = new Date(Date.UTC(sy, sm - 1, 0)).getUTCDate();
  const from = addDays(new Date(Date.UTC(sy, sm - 2, Math.min(sd, prevLast))).toISOString().slice(0, 10), 1);
  return {
    format: "uob-card",
    institution: "UOB",
    period: { from, to: stmtDate },
    sections: [...sections.values()].map((s) => {
      const rows = keyRows("uob-card", s.key, groupTransit(s.rows, stmtDate!));
      const sum = rows.reduce((a, r) => a + r.amount, 0);
      const checks = [totalsCheck("Previous balance + transactions = new balance", s.closing, (s.opening ?? 0) + sum)];
      return { ...s, rows, checks };
    }),
  };
}

/** "BUS/MRT 123456789 SINGAPORE" — public-transport fares (SimplyGo), one line per day. */
const TRANSIT = /^BUS\s*\/\s*MRT\b/i;
export const TRANSIT_MERCHANT = "Bus/MRT";

/**
 * Daily bus / MRT fares are one transaction per statement: dated on the last trip day, for the total
 * (refunds / CR lines included). The statement date in the key keeps it stable across re-imports.
 */
const dm = (d: string) => `${Number(d.slice(8))} ${Object.keys(MONTHS)[Number(d.slice(5, 7)) - 1][0]}${Object.keys(MONTHS)[Number(d.slice(5, 7)) - 1].slice(1).toLowerCase()}`;

function groupTransit(rows: Omit<StatementRow, "id">[], stmtDate: string): Omit<StatementRow, "id">[] {
  const fares = rows.filter((r) => TRANSIT.test(r.description));
  if (fares.length < 2) return rows;
  const dates = fares.map((r) => r.date).sort();
  const lastFare = fares.reduce((a, r) => (r.date >= a.date ? r : a));
  const days = new Set(dates).size;
  const merged: Omit<StatementRow, "id"> = {
    date: lastFare.date,
    postDate: fares.map((r) => r.postDate ?? r.date).sort().at(-1) ?? null,
    description: `BUS/MRT · ${fares.length} charges on ${days} day${days === 1 ? "" : "s"}, ${dm(dates[0])} – ${dm(dates.at(-1)!)}`,
    detail: [],
    ref: `transit:${stmtDate}`,
    amount: fares.reduce((a, r) => a + r.amount, 0),
    balance: null,
  };
  // Keep it where the last fare was, so the statement order still reads naturally.
  const out = rows.filter((r) => !TRANSIT.test(r.description) || r === lastFare);
  out[out.indexOf(lastFare)] = merged;
  return out;
}

// ── UOB deposit account ───────────────────────────────────────────────────
const ACCT_NO = /\d{3}-\d{3}-\d{3}-\d/;

export function parseUobBank(lines: PdfLine[]): Statement | null {
  const texts = lines.map(lineText);
  if (!isUob(lines) || !texts.some((t) => /Statement of Account/i.test(t)) || !texts.some((t) => /Account Transaction Details/i.test(t))) return null;
  const period = texts.map((t) => /Period:\s*(\d{1,2} \w{3} \d{4}) to (\d{1,2} \w{3} \d{4})/i.exec(t)).find(Boolean);
  const from = period && fullDate(period[1]);
  const to = period && fullDate(period[2]);
  if (!from || !to) return null;

  type Sec = Omit<StatementSection, "rows" | "checks"> & { rows: Omit<StatementRow, "id">[]; withdrawals: number | null; deposits: number | null; balanceBreaks: number };
  const sections = new Map<string, Sec>();
  let cur: Sec | null = null;
  let last: Omit<StatementRow, "id"> | null = null;
  let expectHeader = false;
  let cols: { w: number; d: number; b: number } | null = null;
  let prevBal: number | null = null;
  let page = 0;
  /** Which column an amount sits in, by the header positions (amounts are right-aligned under them). */
  const column = (x: number) => (!cols ? null : x >= (cols.d + cols.b) / 2 ? "b" : x >= (cols.w + cols.d) / 2 ? "d" : "w");

  for (const l of lines) {
    if (l.page !== page) (page = l.page), (last = null);
    const t = lineText(l);
    const first = l.items[0];
    if (/^Account Transaction Details/i.test(t)) {
      expectHeader = true;
      last = null;
      continue;
    }
    if (expectHeader) {
      expectHeader = false;
      const no = l.items.find((it) => ACCT_NO.test(it.s));
      const key = (no ? no.s.match(ACCT_NO)![0] : t).replace(/\D/g, "").slice(-4) || "account";
      const label = no ? l.items.filter((it) => it !== no).map((it) => it.s).join(" ").replace(/\(continued\)/i, "").trim() || "Account" : t;
      if (!sections.has(key)) prevBal = null;
      cur = sections.get(key) ?? { key, label, currency: "SGD", opening: null, closing: null, rows: [], withdrawals: null, deposits: null, balanceBreaks: 0 };
      sections.set(key, cur);
      continue;
    }
    if (/^Date$/i.test(first.s) && /Withdrawals/i.test(t)) {
      const at = (re: RegExp) => l.items.find((it) => re.test(it.s))?.x;
      const w = at(/^Withdrawals/i),
        d = at(/^Deposits/i),
        b = at(/^Balance/i);
      if (w != null && d != null && b != null) cols = { w, d, b };
      last = null;
      continue;
    }
    if (/End of Transaction Details/i.test(t)) {
      cur = null;
      last = null;
      continue;
    }
    if (!cur) continue;
    const money = l.items.filter((it) => it.x > 250 && isMoney(it.s));
    const by = (c: string) => money.find((it) => column(it.x) === c);
    if (/^Total$/i.test(first.s) && money.length) {
      const w = by("w"),
        d = by("d"),
        b = by("b");
      cur.withdrawals = w ? moneyCents(w.s) : 0;
      cur.deposits = d ? moneyCents(d.s) : 0;
      if (b) cur.closing = moneyCents(b.s);
      last = null;
      continue;
    }
    const dm = first.x < 100 ? dayMonth(first.s) : null;
    if (dm) {
      const desc = l.items.slice(1).filter((it) => !money.includes(it)).map((it) => it.s).join(" ");
      const balItem = by("b");
      const balance = balItem ? moneyCents(balItem.s) : null;
      if (/^BALANCE B\/F/i.test(desc)) {
        cur.opening ??= balance;
        prevBal = balance;
        last = null;
        continue;
      }
      const w = by("w"),
        d = by("d");
      let amount = w ? -Math.abs(moneyCents(w.s)) : d ? Math.abs(moneyCents(d.s)) : 0;
      // The running balance is the ground truth for direction; it also catches misread columns.
      if (balance != null && prevBal != null) {
        const delta = balance - prevBal;
        if (Math.abs(delta) === Math.abs(amount)) amount = delta;
        else cur.balanceBreaks++;
      }
      if (balance != null) prevBal = balance;
      else if (prevBal != null) prevBal += amount;
      last = { date: withYear(dm, to), postDate: null, description: desc, detail: [], ref: "", amount, balance };
      cur.rows.push(last);
      continue;
    }
    if (last && first.x >= 100 && !money.length && !/^Page \d+ of \d+$/i.test(t)) {
      if (/^(PIB|MBK|IB|ATM|FT)\d{6,}$/i.test(t) && !last.ref) last.ref = t;
      last.detail.push(t);
    }
  }
  if (!sections.size) return null;

  return {
    format: "uob-bank",
    institution: "UOB",
    period: { from, to },
    sections: [...sections.values()].map(({ withdrawals, deposits, balanceBreaks, ...s }) => {
      const rows = keyRows("uob-bank", s.key, s.rows);
      const out = rows.filter((r) => r.amount < 0).reduce((a, r) => a - r.amount, 0);
      const inn = rows.filter((r) => r.amount > 0).reduce((a, r) => a + r.amount, 0);
      const checks = [
        totalsCheck("Total withdrawals", withdrawals, out),
        totalsCheck("Total deposits", deposits, inn),
        totalsCheck("Opening balance + transactions = closing balance", s.closing, (s.opening ?? 0) + inn - out),
      ];
      if (balanceBreaks) checks.push({ label: "Running balance", ok: false, detail: `${balanceBreaks} row(s) don't follow the printed running balance` });
      return { ...s, rows, checks };
    }),
  };
}

/** Recognises a bank / card statement PDF this app can read exactly; null for anything else. */
export function parseStatement(lines: PdfLine[]): Statement | null {
  return parseUobCard(lines) ?? parseUobBank(lines);
}

// ── Labels for the ledger ─────────────────────────────────────────────────
/** Purpose codes, references and boilerplate in bank detail lines — not the counterparty. */
const NOISE = [/^[A-Z]{0,4}\d{6,}$/i, /^\d[\d\s-]*$/, /^PayNow Transfer$/i, /^PAYNOW OTHR$/i, /^(OTHR|SALA|GOVT|BEXP|SUPP|IVPT|COLL|BONU|COMM|DIVD|INTE|PENS|RENT|TAXS|TRAD|UBIL)\b/];

/** Ledger label for a statement row: the counterparty for bank rows, a tidied merchant name for card rows. */
export function rowMerchant(format: StatementFormat, r: Pick<StatementRow, "description" | "detail">) {
  if (format === "uob-bank") {
    const who = r.detail.find((d) => !NOISE.some((re) => re.test(d)) && /[A-Za-z]{2}/.test(d));
    if (/^Bill Payment/i.test(r.description) && who) return `Bill payment · ${who.replace(/^mBK-/i, "")}`;
    return (who ?? r.description).slice(0, 80);
  }
  if (format === "uob-card" && TRANSIT.test(r.description)) return TRANSIT_MERCHANT;
  const cleaned = r.description
    .replace(/\s+(SINGAPORE|SGP|SG)(\s+\d+)?$/i, "")
    .split(" ")
    .filter((w) => !(/\d/.test(w) && (w.replace(/\D/g, "").length >= 5 || w.length >= 8))) // card refs, terminal / order ids
    .join(" ")
    .replace(/\*\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || r.description).slice(0, 80);
}

/** Rows that move money between your own accounts (card bill payments, fund transfers). */
export function looksLikeTransfer(format: StatementFormat, r: Pick<StatementRow, "description" | "amount">) {
  if (format === "uob-card") return r.amount > 0 && /\bPAYMT\b|\bPAYMENT\b/i.test(r.description);
  return /^(Bill Payment|Funds Trf|Fund Transfer|Transfer)/i.test(r.description);
}

// ── moomoo monthly statement → broker records ─────────────────────────────
/** Re-joins a cell that wrapped over several lines; a word cut mid-way ("Ca" + "sh") is glued back together. */
const joinWrapped = (parts: string[]) => parts.reduce((a, p) => (!a ? p : /[a-z]$/.test(a) && /^[a-z]/.test(p) ? a + p : `${a} ${p}`), "").replace(/\s+/g, " ").trim();
const MARKET: Record<string, string> = { SGD: "SG", USD: "US", HKD: "HK", CNH: "CN", JPY: "JP" };

export function parseMoomooStatement(lines: PdfLine[]): ParsedBroker | null {
  const texts = lines.map(lineText);
  if (!texts.some((t) => /Monthly Statement of .*Account/i.test(t)) || !texts.some((t) => /moomoo/i.test(t))) return null;
  const monthLine = texts.map((t) => /^([A-Z][a-z]{2}) (\d{4})$/.exec(t)).find(Boolean);
  const mm = monthLine && MONTHS[monthLine[1].toUpperCase()];
  const period = mm ? { from: `${monthLine![2]}-${pad(mm)}-01`, to: addDays(new Date(Date.UTC(Number(monthLine![2]), mm, 1)).toISOString().slice(0, 10), -1) } : null;

  // Ending positions first: names for dividend rows and the holdings check.
  const positions: StatementPosition[] = [];
  const start = texts.findIndex((t) => /^Ending Positions/i.test(t));
  if (start >= 0) {
    let qtyX: number | null = null;
    let boundary = start; // name lines of the next position start after this line
    for (let i = start; i < lines.length; i++) {
      const l = lines[i];
      const q = l.items.find((it) => it.s === "Quantity");
      if (q && l.items.some((it) => /^Symbol$/i.test(it.s))) {
        qtyX = q.x;
        boundary = i;
        continue;
      }
      // Data row: exchange then a currency code; the name wraps above it (and into its first cell), the symbol sits just below.
      const ex = l.items.find((it) => it.x > 90);
      const cur = l.items.find((it) => /^[A-Z]{3}$/.test(it.s) && it.x > 150 && it.x < 220);
      if (qtyX == null || !ex || !cur || ex === cur || !/^(--|[A-Z]{2,6})$/.test(ex.s)) continue;
      const qty = l.items
        .filter((it) => it.x > 240 && /^[\d,]+(\.\d+)?$/.test(it.s) && Math.abs(it.x - qtyX!) < 40)
        .sort((a, b) => Math.abs(a.x - qtyX!) - Math.abs(b.x - qtyX!))[0];
      const name: string[] = [];
      for (let j = boundary + 1; j < i; j++) if (lines[j].page === l.page && lines[j].items.length === 1 && lines[j].items[0].x < 90) name.push(lines[j].items[0].s);
      if (l.items[0].x < 90) name.push(l.items[0].s);
      // The name can also wrap below the row ("Stock ETF"); the symbol is the first code-like line after it.
      let symbol = "";
      for (let j = i + 1; j < lines.length && j <= i + 3; j++) {
        const b = lines[j];
        if (b.page !== l.page || b.items.length !== 1 || b.items[0].x >= 90 || l.y - b.y > 25) break;
        if (/^[A-Z0-9.]{1,12}$/.test(b.items[0].s) && !/^[A-Z][a-z]/.test(b.items[0].s)) {
          symbol = b.items[0].s;
          boundary = j;
          break;
        }
        name.push(b.items[0].s);
      }
      if (!symbol) boundary = i;
      if (!symbol || !qty) continue;
      positions.push({ symbol, name: joinWrapped(name), market: ex.s === "--" ? "" : ex.s, currency: cur.s, quantity: Number(qty.s.replace(/,/g, "")), fund: ex.s === "--" });
    }
  }
  const nameOf = new Map(positions.map((p) => [p.symbol, p.name]));

  // "Changes in Cash": one table per currency — Date/Time | Type | Amount | Comment (comments wrap above and below the row).
  const records: BrokerRec[] = [];
  const checks: StatementCheck[] = [];
  const skipped = new Map<string, number>();
  type Table = { cur: string; cols: { date: number; type: number; amount: number; comment: number }; rows: { y: number; page: number; date: string; type: string; amount: number; comment: string[] }[]; comments: { y: number; page: number; s: string }[]; total: number | null; start: number | null; end: number | null; buySell: number };
  const tables: Table[] = [];
  let t: Table | null = null;
  for (const l of lines) {
    const at = (re: RegExp) => l.items.find((it) => re.test(it.s))?.x;
    const dateX = at(/^Date\/Time$/i),
      typeX = at(/^Type$/i),
      amtX = at(/^Amount$/i),
      comX = at(/^Comment$/i);
    if (dateX != null && typeX != null && amtX != null && /^[A-Z]{3}$/.test(l.items[0].s)) {
      t = { cur: l.items[0].s, cols: { date: dateX, type: typeX, amount: amtX, comment: comX ?? amtX + 120 }, rows: [], comments: [], total: null, start: null, end: null, buySell: 0 };
      tables.push(t);
      continue;
    }
    if (!t) continue;
    if (/^Ending Positions/i.test(lineText(l))) {
      t = null;
      continue;
    }
    const left = l.items.filter((it) => it.x < t!.cols.date - 20);
    const label = left[0]?.s ?? "";
    const leftVal = left.find((it) => isMoney(it.s));
    if (/^Starting Cash$/i.test(label) && leftVal) t.start = moneyCents(leftVal.s);
    if (/^Ending Cash$/i.test(label) && leftVal) t.end = moneyCents(leftVal.s);
    for (const it of l.items) if (it.x >= t.cols.comment - 10) t.comments.push({ y: l.y, page: l.page, s: it.s });
    const near = (x: number) => l.items.find((it) => Math.abs(it.x - x) < 45 && it.x < t!.cols.comment - 10);
    const typ = near(t.cols.type)?.s ?? "";
    const amt = l.items.find((it) => Math.abs(it.x - t!.cols.amount) < 45 && isMoney(it.s));
    const dt = l.items.find((it) => Math.abs(it.x - t!.cols.date) < 30 && /^\d{4}\/\d{2}\/\d{2}/.test(it.s));
    if (new RegExp(`^${t.cur} Total$`, "i").test(typ) && amt) t.total = moneyCents(amt.s);
    else if (/^(Buy|Sell) (Amount|Fee)$/i.test(typ) && amt) t.buySell += Math.abs(moneyCents(amt.s));
    else if (dt && amt) t.rows.push({ y: l.y, page: l.page, date: dt.s.slice(0, 10).replace(/\//g, "-"), type: typ, amount: moneyCents(amt.s), comment: [] });
  }

  for (const tb of tables) {
    // Each comment fragment belongs to the nearest row on its page.
    for (const c of tb.comments) {
      let best: (typeof tb.rows)[number] | null = null,
        d = 12;
      for (const r of tb.rows) if (r.page === c.page && Math.abs(r.y - c.y) < d) (best = r), (d = Math.abs(r.y - c.y));
      best?.comment.push(c.s);
    }
    const sum = tb.rows.reduce((a, r) => a + r.amount, 0);
    if (tb.rows.length || tb.total) checks.push(totalsCheck(`${tb.cur} cash movements`, tb.total, sum));
    if (tb.start != null && tb.end != null && tb.buySell === 0 && (tb.start || tb.end || sum))
      checks.push({ label: `${tb.cur} starting + movements = ending cash`, ok: tb.start + sum === tb.end, detail: `${fmt(tb.start)} → ${fmt(tb.end)}` });
    if (tb.buySell)
      checks.push({ label: `${tb.cur} trades`, ok: false, detail: "This statement has trades. Their rows aren't read from the PDF — import moomoo's order-history CSV for them." });

    for (const r of tb.rows) {
      const comment = r.comment.join(" ").replace(/\s+/g, " ").replace(/\/ /g, "/").trim();
      const amount = r.amount / 100;
      const div = /^([A-Z0-9]{1,10}(?:\.[A-Z]{1,3})?)\s+.*\bDIVIDEND\b/i.exec(comment);
      const tax = /^([A-Z0-9]{1,10}(?:\.[A-Z]{1,3})?)\s+.*\bTAX\b/i.exec(comment);
      if (div && amount > 0) {
        const rec: DividendRec = { kind: "dividend", date: r.date, symbol: div[1], name: nameOf.get(div[1]) ?? "", market: MARKET[tb.cur] ?? "", currency: tb.cur, amount, tax: 0 };
        records.push(rec);
      } else if (tax && amount < 0) {
        const d = [...records].reverse().find((x): x is DividendRec => x.kind === "dividend" && x.symbol === tax[1] && x.currency === tb.cur);
        if (d) d.tax = Math.round((d.tax - amount) * 100) / 100;
        else records.push({ kind: "cash", cashKind: "fee", date: r.date, currency: tb.cur, amount, description: comment || r.type });
      } else if (/^Cash In Out$/i.test(r.type) || /deposit|withdraw/i.test(r.type)) {
        records.push({ kind: "cash", cashKind: "deposit", date: r.date, currency: tb.cur, amount, description: "" } satisfies CashRec);
      } else if (/interest/i.test(`${r.type} ${comment}`)) {
        records.push({ kind: "cash", cashKind: "interest", date: r.date, currency: tb.cur, amount, description: comment || r.type });
      } else if (r.amount) {
        records.push({ kind: "cash", cashKind: "fee", date: r.date, currency: tb.cur, amount, description: [r.type, comment].filter(Boolean).join(" · ") });
        skipped.set(`"${r.type}" rows booked as adjustments`, (skipped.get(`"${r.type}" rows booked as adjustments`) ?? 0) + 1);
      }
    }
  }
  if (!tables.length) return null;
  return {
    format: "moomoo-statement",
    records,
    skipped: [...skipped.entries()].map(([reason, count]) => ({ reason, count })),
    checks,
    positions,
    period,
  };
}

/** Fingerprint of a statement's identity, so the batch list can show the same file twice as such. */
export const statementKey = (s: Statement, section: string) => hashKey(s.format, section, s.period.from, s.period.to);
