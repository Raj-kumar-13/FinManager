import { Hono, type Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { stream } from "hono/streaming";
import { z } from "zod";
import fs from "node:fs";
import path from "node:path";
import { db, getSetting, setSetting } from "../db.js";
import { config } from "../config.js";
import {
  clearLoginFailures,
  createSession,
  destroyAllSessions,
  destroySession,
  hasValidSession,
  isSetUp,
  loginThrottle,
  recordLoginFailure,
  setPassword,
  verifyPassword,
} from "../auth.js";
import { balanceSheet, cashflow, computeHoldings, currentMonth, monthBounds, securitiesMap, shiftMonth, spendByCategory } from "../services/ledger.js";
import { ollamaError, ollamaStatus, ollamaStream, type ChatMessage } from "../services/ollama.js";
import { isEmpty, rebackfillDemo, seedDefaults, seedDemo } from "../services/seed.js";
import { takeSnapshot } from "../services/snapshots.js";
import { HttpError } from "../services/inbox.js";
import { refreshPrices } from "../services/prices.js";
import { body } from "./util.js";

// ── Public auth endpoints ─────────────────────────────────────────────────
export const auth = new Hono();
function ip(c: Context) {
  if (config.trustProxy) {
    const fwd = c.req.header("x-forwarded-for")?.split(",")[0].trim();
    if (fwd) return fwd;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

auth.get("/status", (c) => c.json({ setUp: isSetUp(), authed: hasValidSession(c) }));

auth.post("/setup", async (c) => {
  if (isSetUp()) throw new HttpError(409, "Already set up");
  const { password } = await body(c, z.object({ password: z.string().min(10, "Use at least 10 characters").max(200) }));
  setPassword(password);
  seedDefaults();
  createSession(c);
  return c.json({ ok: true });
});

auth.post("/login", async (c) => {
  const who = ip(c);
  const wait = loginThrottle(who);
  if (wait) throw new HttpError(429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} min.`);
  const { password } = await body(c, z.object({ password: z.string().max(200) }));
  const hash = getSetting<string | null>("passwordHash", null);
  if (!hash || !verifyPassword(password, hash)) {
    recordLoginFailure(who);
    await new Promise((r) => setTimeout(r, 400)); // slow down guessing
    throw new HttpError(401, "Incorrect password");
  }
  clearLoginFailures(who);
  createSession(c);
  return c.json({ ok: true });
});

auth.post("/logout", (c) => {
  destroySession(c);
  return c.json({ ok: true });
});

// ── Authenticated system endpoints ────────────────────────────────────────
export const system = new Hono();

system.post("/auth/password", async (c) => {
  const { current, next } = await body(c, z.object({ current: z.string(), next: z.string().min(10).max(200) }));
  const hash = getSetting<string>("passwordHash", "");
  if (!verifyPassword(current, hash)) throw new HttpError(401, "Current password is incorrect");
  setPassword(next);
  destroyAllSessions(); // sign out every other device
  createSession(c);
  return c.json({ ok: true });
});

/** Re-check the Ollama connection (Settings → Local AI → Test connection). */
system.get("/ai/status", async (c) => c.json(await ollamaStatus()));

system.get("/settings", async (c) =>
  c.json({
    baseCurrency: config.baseCurrency,
    autoApprove: getSetting("autoApprove", true),
    autoApproveThreshold: getSetting("autoApproveThreshold", 0.95),
    ollama: await ollamaStatus(),
    priceRefreshMinutes: config.priceRefreshMinutes,
    ingestWebhook: !!config.ingestToken,
    imapConfigured: !!config.imap.host,
    imapMailbox: config.imap.mailbox,
    imapUser: config.imap.user,
    dataDir: config.dataDir,
    empty: isEmpty(),
  }),
);
system.patch("/settings", async (c) => {
  const s = await body(c, z.object({ autoApprove: z.boolean().optional(), autoApproveThreshold: z.number().min(0.5).max(1).optional() }));
  if (s.autoApprove !== undefined) setSetting("autoApprove", s.autoApprove);
  if (s.autoApproveThreshold !== undefined) setSetting("autoApproveThreshold", s.autoApproveThreshold);
  return c.json({ ok: true });
});

system.post("/setup/demo", async (c) => {
  seedDemo();
  // Pull live prices first (bounded wait) so demo history ends at today's real quotes.
  await Promise.race([refreshPrices(), new Promise((r) => setTimeout(r, 20_000))]).catch(() => {});
  rebackfillDemo();
  takeSnapshot();
  return c.json({ ok: true });
});

/** Wipe all financial data (keeps password & sessions). Requires typing ERASE. A backup is written first. */
system.post("/reset", async (c) => {
  const { confirm } = await body(c, z.object({ confirm: z.literal("ERASE") }));
  void confirm;
  await db.backup(path.join(config.dataDir, `pre-reset-${Date.now()}.db`));
  db.transaction(() => {
    for (const t of ["inbox_items", "trades", "transactions", "snapshots", "portfolio_snapshots", "merchant_rules", "parse_rules", "securities", "fx_rates", "accounts", "categories"]) db.prepare(`DELETE FROM ${t}`).run();
    db.prepare("DELETE FROM settings WHERE key NOT IN ('passwordHash')").run();
  })();
  seedDefaults();
  return c.json({ ok: true });
});

/** Consistent point-in-time copy of the SQLite database. */
system.get("/backup", async (c) => {
  const file = path.join(config.dataDir, `backup-${Date.now()}.db`);
  await db.backup(file);
  const buf = fs.readFileSync(file);
  fs.unlinkSync(file);
  c.header("Content-Type", "application/octet-stream");
  c.header("Content-Disposition", `attachment; filename="finmanager-${new Date().toISOString().slice(0, 10)}.db"`);
  return c.body(buf);
});

system.get("/export/transactions.csv", (c) => {
  const rows = db
    .prepare(
      `SELECT t.date, a.name account, a.currency, t.amount / 100.0 amount, t.kind, k.name category, t.merchant, t.note, t.source
       FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories k ON k.id = t.category_id ORDER BY t.date`,
    )
    .all() as Record<string, unknown>[];
  const esc = (v: unknown) => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const header = ["date", "account", "currency", "amount", "kind", "category", "merchant", "note", "source"];
  const csv = [header.join(","), ...rows.map((r) => header.map((h) => esc(r[h])).join(","))].join("\n");
  c.header("Content-Type", "text/csv");
  c.header("Content-Disposition", `attachment; filename="transactions-${new Date().toISOString().slice(0, 10)}.csv"`);
  return c.body(csv);
});

// ── Local AI analyst ──────────────────────────────────────────────────────
function financialContext() {
  const fmt = (cents: number) => `${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  const bs = balanceSheet();
  const month = currentMonth();
  const lines: string[] = [`Base currency: ${config.baseCurrency}. Today: ${new Date().toISOString().slice(0, 10)}.`];
  lines.push(`Net worth ${fmt(bs.netWorth)} (assets ${fmt(bs.assets)}, liabilities ${fmt(bs.liabilities)}). Liquid cash ${fmt(bs.cash)}.`);
  lines.push("Accounts: " + bs.accounts.map((a) => `${a.institution ?? ""} ${a.name} [${a.type}] ${fmt(a.valueBase)}`).join("; "));
  const cats = new Map((db.prepare("SELECT id, name, budget FROM categories").all() as { id: number; name: string; budget: number }[]).map((k) => [k.id, k]));
  for (let i = 0; i < 4; i++) {
    const m = shiftMonth(month, -i);
    const { start, end } = monthBounds(m);
    const cf = cashflow(start, end);
    const spend = [...spendByCategory(start, end).entries()].sort((a, b) => b[1] - a[1]);
    lines.push(
      `${m}${i === 0 ? " (month to date)" : ""}: income ${fmt(cf.income)}, spent ${fmt(cf.spent)}, invested ${fmt(cf.invested)} (saved = income − spent; investing is not spending). By category: ` +
        spend.map(([id, v]) => `${id ? cats.get(id)?.name : "Uncategorized"} ${fmt(v)}`).join(", "),
    );
  }
  const secs = securitiesMap();
  const holdings = computeHoldings().filter((h) => h.quantity > 0);
  if (holdings.length)
    lines.push(
      "Holdings: " +
        holdings.map((h) => `${h.symbol} ${h.quantity} @ avg ${h.avgCost.toFixed(2)} now ${secs.get(h.symbol)?.price?.toFixed(2) ?? "?"} ${secs.get(h.symbol)?.currency ?? ""}`).join("; "),
    );
  const recent = db
    .prepare("SELECT t.date, t.merchant, t.amount, k.name cat FROM transactions t LEFT JOIN categories k ON k.id = t.category_id WHERE t.kind IN ('expense','income') ORDER BY t.date DESC LIMIT 40")
    .all() as { date: string; merchant: string; amount: number; cat: string | null }[];
  lines.push("Recent transactions: " + recent.map((r) => `${r.date} ${r.merchant} ${(r.amount / 100).toFixed(2)} [${r.cat ?? "uncategorized"}]`).join("; "));
  return lines.join("\n");
}

system.post("/ai/chat", async (c) => {
  const { messages } = await body(c, z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) })).min(1).max(40) }));
  const sys: ChatMessage = {
    role: "system",
    content: `You are a concise, numerate personal-finance analyst running locally on the user's own server. Use ONLY the data below; if something isn't in the data, say so. Show the arithmetic briefly when you compute something. Use short paragraphs or bullet lists. Amounts are in the base currency unless stated. Never invent transactions.

=== USER'S FINANCIAL DATA ===
${financialContext()}`,
  };
  c.header("Content-Type", "text/plain; charset=utf-8");
  c.header("X-Accel-Buffering", "no"); // let nginx/Caddy stream tokens through immediately
  return stream(c, async (s) => {
    const ctrl = new AbortController();
    s.onAbort(() => ctrl.abort());
    try {
      for await (const chunk of ollamaStream([sys, ...messages], ctrl.signal)) await s.write(chunk);
    } catch (e) {
      const msg = (e as Error).message?.startsWith("Ollama HTTP") ? (e as Error).message : ollamaError(e);
      console.error(`[ai] ${msg}`);
      await s.write(`\n\n⚠️ ${msg}`);
    }
  });
});
