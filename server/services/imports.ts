import { extractText, getDocumentProxy } from "unpdf";
import { db } from "../db.js";
import { ollamaJSON } from "./ollama.js";
import { parseAmountToCents, parseLooseDate } from "./parser.js";
import { createInboxItem } from "./inbox.js";
import { findDuplicate } from "./ledger.js";
import { num } from "./fileImports/common.js";
import { HttpError } from "./inbox.js";

// ── CSV ───────────────────────────────────────────────────────────────────
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    q = false;
  const delim = (text.split("\n")[0].match(/;/g)?.length ?? 0) > (text.split("\n")[0].match(/,/g)?.length ?? 0) ? ";" : ",";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === delim) row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f.trim())) rows.push(row);
      (row = []), (field = "");
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

const find = (headers: string[], ...needles: RegExp[]) => headers.findIndex((h) => needles.some((n) => n.test(h)));

/** Bank CSVs vary wildly; detect the header row and the date/description/amount (or debit/credit) columns. */
export function detectColumns(rows: string[][]) {
  for (let h = 0; h < Math.min(rows.length, 15); h++) {
    const headers = rows[h].map((x) => x.trim().toLowerCase());
    const date = find(headers, /^(transaction |posting |value )?date$/, /date/);
    const desc = find(headers, /description|merchant|details|narrative|reference|payee|particulars/);
    const amount = find(headers, /^amount|amount \(|^amt/);
    const debit = find(headers, /debit|withdrawal|money out|paid out/);
    const credit = find(headers, /credit|deposit|money in|paid in/);
    if (date >= 0 && desc >= 0 && (amount >= 0 || debit >= 0)) return { headerRow: h, date, desc, amount, debit, credit };
  }
  return null;
}

export function importCsv(text: string, accountId: number) {
  const acct = db.prepare("SELECT id, currency, type FROM accounts WHERE id = ?").get(accountId) as { id: number; currency: string; type: string } | undefined;
  if (!acct) throw new HttpError(400, "Unknown account");
  const rows = parseCsv(text.replace(/^﻿/, ""));
  const cols = detectColumns(rows);
  if (!cols) throw new HttpError(422, "Couldn't find Date / Description / Amount columns in this CSV");
  let staged = 0,
    duplicates = 0,
    skipped = 0;
  db.transaction(() => {
    for (const r of rows.slice(cols.headerRow + 1)) {
      const date = parseLooseDate(r[cols.date]);
      let cents: number | null = null;
      if (cols.amount >= 0 && r[cols.amount]?.trim()) {
        const raw = r[cols.amount].trim();
        const v = parseAmountToCents(raw);
        const negative = (num(raw) ?? 0) < 0;
        // Credit-card exports usually list purchases as positive numbers.
        cents = v == null ? null : acct.type === "credit_card" ? (negative ? v : -v) : negative ? -v : v;
      } else {
        const d = parseAmountToCents(r[cols.debit]);
        const c = cols.credit >= 0 ? parseAmountToCents(r[cols.credit]) : null;
        cents = d ? -d : c ? c : null;
      }
      const merchant = (r[cols.desc] ?? "").replace(/\s+/g, " ").trim();
      if (!date || cents == null || cents === 0) {
        skipped++;
        continue;
      }
      if (findDuplicate(accountId, date, cents) || pendingDuplicate(accountId, date, cents, merchant)) {
        duplicates++;
        continue;
      }
      createInboxItem({ source: "csv", date, merchant, amount: cents, currency: acct.currency, accountId, confidence: 0.9, parser: "csv", raw: r.join(" | ") });
      staged++;
    }
  })();
  return { staged, duplicates, skipped };
}

/** Same row already staged (e.g. the same CSV imported twice before review). */
function pendingDuplicate(accountId: number, date: string, cents: number, merchant: string) {
  return !!db
    .prepare("SELECT 1 FROM inbox_items WHERE status = 'pending' AND account_id = ? AND date = ? AND amount = ? AND merchant = ? LIMIT 1")
    .get(accountId, date, cents, merchant.replace(/\s+/g, " ").trim().slice(0, 80));
}

// ── PDF statements (local LLM) ────────────────────────────────────────────
export async function importStatementPdf(buf: ArrayBuffer, accountId: number) {
  const acct = db.prepare("SELECT id, currency, type FROM accounts WHERE id = ?").get(accountId) as { id: number; currency: string; type: string } | undefined;
  if (!acct) throw new HttpError(400, "Unknown account");
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: true });
  if (!text.trim()) throw new HttpError(422, "This PDF has no text layer (scanned image?). Export a CSV from your bank instead.");

  // Chunk long statements so small local models stay accurate.
  const chunks = text.match(/[\s\S]{1,6000}/g) ?? [];
  let staged = 0,
    duplicates = 0;
  for (const chunk of chunks) {
    const out = await ollamaJSON<{ transactions?: { date: string; description: string; amount: number; type: "debit" | "credit" }[] }>(
      `You read bank/credit-card statement text and list every transaction line.
Respond ONLY with JSON: {"transactions":[{"date":"YYYY-MM-DD","description":string,"amount":number (positive),"type":"debit"|"credit"}]}.
Debit = purchase/charge/withdrawal. Credit = payment received/refund/deposit. Skip balances, subtotals, interest summaries and headers.`,
      chunk,
      180_000,
    );
    for (const t of out.transactions ?? []) {
      const date = parseLooseDate(t.date);
      if (!date || typeof t.amount !== "number") continue;
      const cents = Math.round(Math.abs(t.amount) * 100) * (t.type === "credit" ? 1 : -1);
      if (findDuplicate(accountId, date, cents) || pendingDuplicate(accountId, date, cents, t.description ?? "")) {
        duplicates++;
        continue;
      }
      createInboxItem({ source: "statement", date, merchant: (t.description ?? "").trim().slice(0, 80), amount: cents, currency: acct.currency, accountId, confidence: 0.75, parser: "llm", raw: JSON.stringify(t) });
      staged++;
    }
  }
  return { staged, duplicates, skipped: 0 };
}
