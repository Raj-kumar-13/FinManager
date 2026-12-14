import { Hono } from "hono";
import { z } from "zod";
import { db } from "../db.js";
import { approveInboxItem, dismissInboxItem, HttpError, undoInboxItem } from "../services/inbox.js";
import { applyRule, matchingRules, parseEmail } from "../services/parser.js";
import { imapStatus, pollImap } from "../services/imap.js";
import { importCsv, importStatementPdf } from "../services/imports.js";
import { body, idParam, zCents, zDate } from "./util.js";

export const inbox = new Hono();

inbox.get("/inbox", (c) => {
  const status = c.req.query("status") ?? "pending";
  const rows = db
    .prepare(
      `SELECT i.*, a.name account_name, a.currency account_currency, k.name category_name, k.icon category_icon,
         d.merchant dup_merchant, d.date dup_date, d.amount dup_amount
       FROM inbox_items i LEFT JOIN accounts a ON a.id = i.account_id LEFT JOIN categories k ON k.id = i.category_id
       LEFT JOIN transactions d ON d.id = i.possible_duplicate_of
       WHERE (@status = 'all' OR i.status = @status) ORDER BY i.date DESC, i.id DESC LIMIT 300`,
    )
    .all({ status });
  return c.json(rows);
});

const approveSchema = z.object({
  date: zDate.optional(),
  merchant: z.string().trim().max(80).optional(),
  amount: zCents.optional(),
  accountId: z.number().int().positive().optional(),
  categoryId: z.number().int().positive().nullable().optional(),
  note: z.string().max(500).optional(),
});

inbox.post("/inbox/:id/approve", async (c) => {
  const id = idParam(c);
  const o = await body(c, approveSchema);
  const txId = approveInboxItem(id, o);
  return c.json({ transactionId: txId });
});
inbox.post("/inbox/:id/dismiss", (c) => {
  dismissInboxItem(idParam(c));
  return c.json({ ok: true });
});
inbox.post("/inbox/:id/undo", (c) => {
  undoInboxItem(idParam(c));
  return c.json({ ok: true });
});
inbox.patch("/inbox/:id", async (c) => {
  const id = idParam(c);
  const p = await body(c, approveSchema);
  const map: Record<string, unknown> = { date: p.date, merchant: p.merchant, amount: p.amount, account_id: p.accountId, category_id: p.categoryId };
  // A draft with a different amount marks it as typed by hand, so approving doesn't convert it a second time.
  const cur = db.prepare("SELECT amount FROM inbox_items WHERE id = ?").get(id) as { amount: number | null } | undefined;
  if (p.amount !== undefined && cur && p.amount !== cur.amount) map.amount_edited = 1;
  const keys = Object.keys(map).filter((k) => map[k] !== undefined);
  if (keys.length) db.prepare(`UPDATE inbox_items SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id AND status = 'pending'`).run({ ...Object.fromEntries(keys.map((k) => [k, map[k]])), id });
  return c.json({ ok: true });
});

/** Approve many at once; returns per-item outcome so the UI can explain partial failures. */
inbox.post("/inbox/bulk", async (c) => {
  const { ids, action } = await body(c, z.object({ ids: z.array(z.number().int().positive()).max(500), action: z.enum(["approve", "dismiss"]) }));
  const results = ids.map((id) => {
    try {
      if (action === "approve") approveInboxItem(id, {});
      else dismissInboxItem(id);
      return { id, ok: true };
    } catch (e) {
      return { id, ok: false, error: (e as Error).message };
    }
  });
  return c.json({ results });
});

// ── Parsing rules ─────────────────────────────────────────────────────────
const ruleSchema = z.object({
  name: z.string().trim().min(1).max(60),
  sender: z.string().trim().max(120).default(""),
  subject: z.string().trim().max(120).default(""),
  pattern: z
    .string()
    .min(3)
    .max(2000)
    .refine((p) => {
      try {
        new RegExp(p, "is");
        return true;
      } catch {
        return false;
      }
    }, "Not a valid regular expression")
    .refine((p) => p.includes("(?<amount>"), "Pattern needs a named group (?<amount>…)"),
  direction: z.enum(["debit", "credit"]).default("debit"),
  accountId: z.number().int().positive().nullable().default(null),
  enabled: z.boolean().default(true),
});

inbox.get("/rules", (c) => c.json(db.prepare("SELECT r.*, a.name account_name FROM parse_rules r LEFT JOIN accounts a ON a.id = r.account_id ORDER BY r.id").all()));
inbox.post("/rules", async (c) => {
  const r = await body(c, ruleSchema);
  const info = db
    .prepare("INSERT INTO parse_rules(name, sender, subject, pattern, direction, account_id, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(r.name, r.sender, r.subject, r.pattern, r.direction, r.accountId, r.enabled ? 1 : 0);
  return c.json({ id: Number(info.lastInsertRowid) }, 201);
});
inbox.patch("/rules/:id", async (c) => {
  const id = idParam(c);
  const r = await body(c, ruleSchema.partial());
  const map: Record<string, unknown> = { name: r.name, sender: r.sender, subject: r.subject, pattern: r.pattern, direction: r.direction, account_id: r.accountId, enabled: r.enabled === undefined ? undefined : r.enabled ? 1 : 0 };
  const keys = Object.keys(map).filter((k) => map[k] !== undefined);
  if (keys.length) db.prepare(`UPDATE parse_rules SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...Object.fromEntries(keys.map((k) => [k, map[k]])), id });
  return c.json({ ok: true });
});
inbox.delete("/rules/:id", (c) => {
  db.prepare("DELETE FROM parse_rules WHERE id = ?").run(idParam(c));
  return c.json({ ok: true });
});

/** Dry-run: paste an email, see exactly what each strategy extracts. Nothing is saved. */
inbox.post("/rules/test", async (c) => {
  const e = await body(c, z.object({ from: z.string().default(""), subject: z.string().default(""), text: z.string().min(1).max(20000), pattern: z.string().optional() }));
  const email = { from: e.from, subject: e.subject, text: e.text };
  if (e.pattern) {
    const r = applyRule({ name: "draft", pattern: e.pattern, direction: "debit", account_id: null }, email);
    return c.json({ result: r ?? { ok: false, parser: "rule:draft", error: "Pattern did not match" }, matchedRules: [] });
  }
  const result = await parseEmail(email);
  return c.json({ result, matchedRules: matchingRules(email).map((r) => r.name) });
});

// ── Ingestion ─────────────────────────────────────────────────────────────
/** Body of POST /api/ingest/email (handled in index.ts so it accepts the ingest token as well as a session). */
export const emailSchema = z.object({
  messageId: z.string().max(300).optional(),
  from: z.string().max(300).default(""),
  subject: z.string().max(500).default(""),
  text: z.string().min(1).max(50000),
  date: z.string().optional(),
});

inbox.post("/import/:kind", async (c) => {
  const kind = c.req.param("kind");
  const form = await c.req.parseBody();
  const file = form.file;
  const accountId = Number(form.accountId);
  if (!(file instanceof File)) throw new HttpError(400, "Attach a file");
  if (!accountId) throw new HttpError(400, "Choose which account this statement belongs to");
  if (file.size > 15 * 1024 * 1024) throw new HttpError(413, "File too large (15 MB max)");
  if (kind === "csv") return c.json(importCsv(await file.text(), accountId));
  if (kind === "pdf") return c.json(await importStatementPdf(await file.arrayBuffer(), accountId));
  throw new HttpError(404, "Unknown import type");
});

inbox.get("/automations/status", (c) => {
  const counts = db.prepare("SELECT status, COUNT(*) n FROM inbox_items GROUP BY status").all() as { status: string; n: number }[];
  const sources = db.prepare("SELECT source, COUNT(*) n FROM transactions WHERE date >= date('now', '-30 days') GROUP BY source").all();
  return c.json({ imap: imapStatus(), counts: Object.fromEntries(counts.map((r) => [r.status, r.n])), sources30d: sources });
});
inbox.post("/automations/imap/check", async (c) => c.json(await pollImap()));
