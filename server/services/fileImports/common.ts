import crypto from "node:crypto";
import * as XLSX from "xlsx";
import { db } from "../../db.js";
import { HttpError } from "../inbox.js";
import { parseCsv } from "../imports.js";

/** A spreadsheet cell as read from CSV (string) or Excel (string | number | boolean). */
export type Cell = string | number | boolean | null | undefined;
export type Table = Cell[][];

/** Reads .xlsx / .xls / .csv into rows. Excel dates stay as serial numbers (timezone-free). */
export function readTable(buf: ArrayBuffer | Uint8Array, filename: string): Table {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (/\.(xlsx|xlsm|xls|ods)$/i.test(filename) || (bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf)) {
    let wb: XLSX.WorkBook;
    try {
      wb = XLSX.read(bytes, { type: "array", cellDates: false, dense: true });
    } catch {
      throw new HttpError(422, "Couldn't read this spreadsheet. Try exporting it again, or save it as CSV.");
    }
    const ws = wb.Sheets[wb.SheetNames[0]];
    if (!ws) throw new HttpError(422, "The spreadsheet is empty");
    const rows = XLSX.utils.sheet_to_json<Cell[]>(ws, { header: 1, raw: true, defval: "", blankrows: false });
    return rows.filter((r) => r.some((c) => c !== "" && c != null));
  }
  const text = new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  return parseCsv(text);
}

export const str = (c: Cell) => (c == null ? "" : String(c)).trim();
export const lc = (c: Cell) => str(c).toLowerCase();

/** Stable short hash for de-duplication keys. */
export function hashKey(...parts: (string | number | null | undefined)[]) {
  return crypto.createHash("sha1").update(parts.map((p) => (p == null ? "" : String(p))).join("␟")).digest("hex").slice(0, 24);
}

/** Adds an occurrence index so identical rows in one file (two coffees, same day) stay distinct but stable. */
export function occurrenceKeys<T>(items: T[], key: (t: T) => string) {
  const seen = new Map<string, number>();
  return items.map((t) => {
    const k = key(t);
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return hashKey(k, n);
  });
}

/** Number from a cell: handles "1,234.56", "(12.50)", "-3", "USD 4.20", "12.5-". Returns null when no digits. */
export function num(c: Cell): number | null {
  if (typeof c === "number") return Number.isFinite(c) ? c : null;
  const s = str(c);
  if (!/\d/.test(s)) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/^[A-Za-z$€£¥\s]+/, "")) || /-$/.test(s) || /\bDR\b/i.test(s);
  let t = s.replace(/[^\d.,]/g, "");
  const lastDot = t.lastIndexOf("."),
    lastComma = t.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ",";
    t = t.split(dec === "." ? "," : ".").join("").replace(dec, ".");
  } else if (lastComma >= 0) {
    t = /^\d{1,3}(,\d{3})+$/.test(t) || !/,\d{1,2}$/.test(t) ? t.replace(/,/g, "") : t.replace(",", ".");
  } else if ((t.match(/\./g) ?? []).length > 1) t = t.replace(/\./g, "");
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

export const toCents = (n: number) => Math.round(n * 100);

// ── Dates ─────────────────────────────────────────────────────────────────
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");
const valid = (y: number, m: number, d: number) => y > 1970 && y < 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

export type DayOrder = "dmy" | "mdy";

/** Looks at every numeric a/b/yyyy date in a column to decide day-first vs month-first. Defaults to day-first (SG). */
export function detectDayOrder(values: Cell[]): DayOrder {
  let dmy = 0,
    mdy = 0;
  for (const v of values) {
    if (typeof v !== "string") continue;
    const m = v.match(/^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (!m) continue;
    if (+m[1] > 12) dmy++;
    if (+m[2] > 12) mdy++;
  }
  return mdy > dmy ? "mdy" : "dmy";
}

/** Parses a date/datetime cell → { date: YYYY-MM-DD, time: "HH:MM:SS" | "" }. */
export function parseDateTime(c: Cell, order: DayOrder = "dmy"): { date: string; time: string } | null {
  if (c == null || c === "") return null;
  if (typeof c === "number") {
    if (c > 19000101 && c < 22000101 && Number.isInteger(c)) return parseDateTime(String(c), order);
    if (c < 1 || c > 100000) return null;
    const d = XLSX.SSF.parse_date_code(c);
    if (!d || !valid(d.y, d.m, d.d)) return null;
    const time = d.H || d.M || d.S ? `${pad(d.H)}:${pad(d.M)}:${pad(Math.floor(d.S))}` : "";
    return { date: `${d.y}-${pad(d.m)}-${pad(d.d)}`, time };
  }
  const s = str(c);
  const tm = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?/i);
  let time = "";
  if (tm) {
    let h = +tm[1];
    if (tm[4]) h = (h % 12) + (/pm/i.test(tm[4]) ? 12 : 0);
    time = `${pad(h)}:${tm[2]}:${tm[3] ?? "00"}`;
  }
  let m: RegExpMatchArray | null;
  let y = 0,
    mo = 0,
    d = 0;
  if ((m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{4})(\d{2})(\d{2})(?:\D|$)/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/))) {
    const yy = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    const a = +m[1],
      b = +m[2];
    const dayFirst = a > 12 ? true : b > 12 ? false : order === "dmy";
    [y, mo, d] = dayFirst ? [yy, b, a] : [yy, a, b];
  } else if ((m = s.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/)) && MONTHS[m[2].toLowerCase()]) [y, mo, d] = [+m[3], MONTHS[m[2].toLowerCase()], +m[1]];
  else if ((m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/)) && MONTHS[m[1].toLowerCase()]) [y, mo, d] = [+m[3], MONTHS[m[1].toLowerCase()], +m[2]];
  else return null;
  if (!valid(y, mo, d)) return null;
  return { date: `${y}-${pad(mo)}-${pad(d)}`, time };
}

/** Index of the first header matching any pattern (headers already lower-cased). */
export const col = (headers: string[], ...res: RegExp[]) => {
  for (const re of res) {
    const i = headers.findIndex((h) => re.test(h));
    if (i >= 0) return i;
  }
  return -1;
};

// ── Batches ───────────────────────────────────────────────────────────────
export function createBatch(kind: string, filename: string) {
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO import_batches(id, kind, filename) VALUES (?, ?, ?)").run(id, kind, filename.slice(0, 200));
  return id;
}
export function finishBatch(id: string, summary: unknown) {
  db.prepare("UPDATE import_batches SET summary = ? WHERE id = ?").run(JSON.stringify(summary), id);
}

/** Normalises names for fuzzy matching ("DBS Multiplier a/c" ~ "Multiplier"). */
export const normName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function bestNameMatch<T extends { id: number; name: string }>(name: string, options: T[], extra?: (o: T) => string): T | null {
  const n = normName(name);
  if (!n) return null;
  const full = (o: T) => normName(`${o.name} ${extra?.(o) ?? ""}`);
  const exact = options.find((o) => normName(o.name) === n);
  if (exact) return exact;
  const contains = options.find((o) => (normName(o.name).length >= 3 && n.includes(normName(o.name))) || (n.length >= 3 && full(o).includes(n)));
  if (contains) return contains;
  const toks = n.split(" ").filter((t) => t.length >= 3);
  let best: T | null = null,
    score = 0;
  for (const o of options) {
    const ot = new Set(full(o).split(" "));
    const s = toks.filter((t) => ot.has(t)).length;
    if (s > score) (score = s), (best = o);
  }
  // One shared word ("savings", "uob") isn't enough when the name has several.
  return score >= Math.min(2, toks.length) ? best : null;
}

// ── Per-row review (edit / remove before importing) ───────────────────────
/** What the user changed on one preview row. `skip: false` restores a row removed in an earlier import. */
export interface RowOverride {
  skip?: boolean;
  merchant?: string;
  note?: string;
}
export type Overrides = Record<string, RowOverride>;
export type RowStatus = "new" | "duplicate" | "skipped";

/** external_ids the user removed in earlier imports — re-imports leave them out unless restored. */
export const skippedIds = () => new Set((db.prepare("SELECT external_id FROM import_skips").all() as { external_id: string }[]).map((r) => r.external_id));

/** Whether a not-yet-imported row should be left out: an explicit choice wins, else the remembered one. */
export const isSkipped = (extId: string, overrides: Overrides, remembered: Set<string>) => overrides[extId]?.skip ?? remembered.has(extId);

/** Persists removals / restorations; returns what changed so undo can put it back. */
export function recordSkips(kind: string, candidates: string[], overrides: Overrides, remembered: Set<string>) {
  const added: string[] = [],
    restored: string[] = [];
  const ins = db.prepare("INSERT OR IGNORE INTO import_skips(external_id, kind) VALUES (?, ?)");
  const rm = db.prepare("DELETE FROM import_skips WHERE external_id = ?");
  for (const id of new Set(candidates)) {
    const skip = isSkipped(id, overrides, remembered);
    if (skip && !remembered.has(id)) ins.run(id, kind), added.push(id);
    else if (!skip && remembered.has(id)) rm.run(id), restored.push(id);
  }
  return { added, restored };
}

/** Edited text, trimmed and whitespace-collapsed, or the original when the user didn't change it. */
export const edited = (value: string | undefined, fallback: string, max: number) => (value === undefined ? fallback : value.replace(/\s+/g, " ").trim()).slice(0, max);

// ── Transfers between your own accounts ──────────────────────────────────
/** How a ledger row looked before an import made it a transfer leg — undo puts it back. */
export interface Relinked {
  id: number;
  kind: string;
  category_id: number | null;
  transfer_id: string | null;
}

export interface TransferCandidate {
  id: number;
  account_id: number;
  account_name: string;
  date: string;
  amount: number;
  merchant: string;
  kind: string;
  transfer_id: string | null;
}

/**
 * The other side of a transfer already in the ledger: same amount the opposite way, within 4 days, on another account in
 * the same currency, and not already paired. `accountId` narrows it to one account.
 */
export function transferCandidates(o: { notAccount: number; accountId?: number | null; currency: string; amount: number; date: string }) {
  return db
    .prepare(
      `SELECT t.id, t.account_id, a.name account_name, t.date, t.amount, t.merchant, t.kind, t.transfer_id
       FROM transactions t JOIN accounts a ON a.id = t.account_id
       WHERE t.account_id != ? ${o.accountId ? "AND t.account_id = ?" : ""} AND a.archived = 0 AND a.currency = ? AND t.amount = ?
         AND t.date BETWEEN date(?, '-4 days') AND date(?, '+4 days')
         AND (t.transfer_id IS NULL OR (SELECT COUNT(*) FROM transactions p WHERE p.transfer_id = t.transfer_id) = 1)
       ORDER BY abs(julianday(t.date) - julianday(?)), t.id LIMIT 10`,
    )
    .all(...[o.notAccount, ...(o.accountId ? [o.accountId] : []), o.currency, -o.amount, o.date, o.date, o.date]) as TransferCandidate[];
}

/** Makes an existing row the other leg of a transfer and returns the transfer id to give the new leg. */
export function joinTransfer(txId: number, relinked: Relinked[]): string {
  const t = db.prepare("SELECT id, kind, category_id, transfer_id FROM transactions WHERE id = ?").get(txId) as Relinked;
  relinked.push({ ...t });
  const tid = t.transfer_id ?? crypto.randomUUID();
  db.prepare("UPDATE transactions SET kind = 'transfer', transfer_id = ?, category_id = NULL WHERE id = ?").run(tid, txId);
  return tid;
}
