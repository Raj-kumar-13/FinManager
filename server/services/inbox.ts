import { db, getSetting } from "../db.js";
import { config } from "../config.js";
import { convert, findDuplicate, guessCategory, learnMerchant, today } from "./ledger.js";
import { parseEmail, type EmailInput } from "./parser.js";
import { historyChanged } from "./history.js";

export interface NewInboxItem {
  source: "email" | "csv" | "statement";
  messageId?: string | null;
  sender?: string;
  subject?: string;
  raw?: string;
  date: string | null;
  merchant: string;
  amount: number | null;
  currency: string | null;
  accountId: number | null;
  confidence: number;
  parser: string;
}

export function defaultAccountForCurrency(currency: string | null) {
  const row = db
    .prepare("SELECT id FROM accounts WHERE archived = 0 AND currency = ? AND type IN ('checking','credit_card') ORDER BY sort, id LIMIT 1")
    .get(currency ?? config.baseCurrency) as { id: number } | undefined;
  return row?.id ?? null;
}

/** Stage a parsed transaction for review. Returns null if the message was already ingested. */
export function createInboxItem(item: NewInboxItem): number | null {
  if (item.messageId) {
    const exists = db.prepare("SELECT id FROM inbox_items WHERE message_id = ?").get(item.messageId);
    if (exists) return null;
  }
  const accountId = item.accountId ?? defaultAccountForCurrency(item.currency);
  const dup = item.amount != null && item.date ? findDuplicate(accountId, item.date, item.amount) : null;
  const categoryId = item.merchant ? guessCategory(item.merchant) : null;
  const info = db
    .prepare(
      `INSERT INTO inbox_items(source, message_id, sender, subject, raw, date, merchant, amount, currency, account_id, category_id, confidence, parser, possible_duplicate_of)
       VALUES (@source, @messageId, @sender, @subject, @raw, @date, @merchant, @amount, @currency, @accountId, @categoryId, @confidence, @parser, @dup)`,
    )
    .run({
      source: item.source,
      messageId: item.messageId ?? null,
      sender: item.sender ?? "",
      subject: item.subject ?? "",
      raw: (item.raw ?? "").slice(0, 8000),
      date: item.date,
      merchant: item.merchant,
      amount: item.amount,
      currency: item.currency,
      accountId,
      categoryId,
      confidence: item.confidence,
      parser: item.parser,
      dup,
    });
  const id = Number(info.lastInsertRowid);

  // Auto-approve only when: enabled, high confidence, complete, and not a suspected duplicate.
  const threshold = getSetting("autoApproveThreshold", 0.95);
  const autoApprove = getSetting("autoApprove", true);
  if (autoApprove && item.confidence >= threshold && !dup && accountId && item.amount != null && item.date && categoryId) {
    approveInboxItem(id, {});
  }
  return id;
}

export interface ApproveOverrides {
  date?: string;
  merchant?: string;
  amount?: number;
  accountId?: number;
  categoryId?: number | null;
  note?: string;
}

export function approveInboxItem(id: number, o: ApproveOverrides) {
  const txId = db.transaction(() => {
    const item = db.prepare("SELECT * FROM inbox_items WHERE id = ?").get(id) as any;
    if (!item) throw new HttpError(404, "Inbox item not found");
    if (item.status !== "pending") throw new HttpError(409, `Item already ${item.status}`);
    const amount = o.amount ?? item.amount;
    const accountId = o.accountId ?? item.account_id;
    if (amount == null) throw new HttpError(400, "Amount is required");
    if (!accountId) throw new HttpError(400, "Choose an account first");
    const categoryId = o.categoryId !== undefined ? o.categoryId : item.category_id;
    const merchant = o.merchant ?? item.merchant;
    const acct = db.prepare("SELECT type, currency FROM accounts WHERE id = ?").get(accountId) as { type: string; currency: string } | undefined;
    if (!acct) throw new HttpError(400, "Account not found");
    // An alert in another currency (USD 100 on an SGD card) is booked in the account's currency at today's rate,
    // unless a different amount was typed in by hand (the review screen sends the alert's amount back unchanged).
    let booked = amount;
    let note = o.note ?? "";
    // Typed by hand now, or in a saved draft (the review card saves on blur, often just before Approve).
    const typed = !!item.amount_edited || (o.amount !== undefined && o.amount !== item.amount);
    if (!typed && item.currency && item.currency !== acct.currency) {
      booked = convert(amount, item.currency, acct.currency, item.date ?? today());
      note ||= `${item.currency} ${(Math.abs(amount) / 100).toFixed(2)} at today's rate`;
    }
    // Money in on a card, or under a spending category, is a refund (reduces spending), not income.
    const cat = categoryId ? (db.prepare("SELECT kind FROM categories WHERE id = ?").get(categoryId) as { kind: string } | undefined) : undefined;
    const kind = booked < 0 ? "expense" : cat ? (cat.kind === "income" ? "income" : "expense") : acct.type === "credit_card" ? "expense" : "income";
    const info = db
      .prepare(
        `INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(o.date ?? item.date ?? today(), accountId, booked, categoryId, merchant, note, kind, item.source === "email" ? "email" : item.source);
    const txId = Number(info.lastInsertRowid);
    db.prepare("UPDATE inbox_items SET status = 'approved', transaction_id = ?, category_id = ?, account_id = ? WHERE id = ?").run(txId, categoryId, accountId, id);
    if (categoryId) learnMerchant(merchant, categoryId);
    return txId;
  })();
  historyChanged((db.prepare("SELECT date FROM transactions WHERE id = ?").get(txId) as { date: string }).date);
  return txId;
}

export function dismissInboxItem(id: number) {
  const r = db.prepare("UPDATE inbox_items SET status = 'dismissed' WHERE id = ? AND status = 'pending'").run(id);
  if (!r.changes) throw new HttpError(409, "Item is not pending");
}

/** Reverses approve/dismiss — powers the "Undo" toast. */
export function undoInboxItem(id: number) {
  const date = db.transaction(() => {
    const item = db.prepare("SELECT status, transaction_id FROM inbox_items WHERE id = ?").get(id) as { status: string; transaction_id: number | null } | undefined;
    if (!item) throw new HttpError(404, "Inbox item not found");
    if (item.status === "pending") return;
    // The ledger entry was deleted separately — re-queuing would risk a double booking.
    if (item.status === "approved" && !item.transaction_id) throw new HttpError(409, "Its transaction was already deleted from the ledger");
    const tx = item.transaction_id
      ? (db.prepare("SELECT date, transfer_id FROM transactions WHERE id = ?").get(item.transaction_id) as { date: string; transfer_id: string | null } | undefined)
      : undefined;
    // Turned into a transfer since: both legs go, or the other account keeps money that never moved.
    if (tx?.transfer_id) db.prepare("DELETE FROM transactions WHERE transfer_id = ?").run(tx.transfer_id);
    else if (item.transaction_id) db.prepare("DELETE FROM transactions WHERE id = ?").run(item.transaction_id);
    db.prepare("UPDATE inbox_items SET status = 'pending', transaction_id = NULL WHERE id = ?").run(id);
    return tx?.date ?? null;
  })();
  if (date) historyChanged(date);
}

export async function ingestEmail(email: EmailInput) {
  const parsed = await parseEmail(email);
  if (!parsed.ok) return { id: null, parsed };
  const id = createInboxItem({
    source: "email",
    messageId: email.messageId ?? null,
    sender: email.from,
    subject: email.subject,
    raw: email.text,
    date: parsed.date,
    merchant: parsed.merchant,
    amount: parsed.amount,
    currency: parsed.currency,
    accountId: parsed.accountId,
    confidence: parsed.confidence,
    parser: parsed.parser,
  });
  return { id, parsed };
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
