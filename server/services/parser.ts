import { db } from "../db.js";
import { config } from "../config.js";
import { ollamaEnabled, ollamaJSON } from "./ollama.js";
import { localDate } from "./ledger.js";

export interface EmailInput {
  messageId?: string;
  from: string;
  subject: string;
  text: string;
  date?: string; // ISO; used when the body has no date
}

export interface ParseResult {
  ok: boolean;
  amount: number | null; // signed cents (debit negative)
  currency: string | null;
  merchant: string;
  date: string | null;
  accountId: number | null;
  confidence: number;
  parser: string; // "rule:<name>" | "heuristic" | "llm" | "none"
  error?: string;
}

interface RuleRow {
  id: number;
  name: string;
  sender: string;
  subject: string;
  pattern: string;
  direction: "debit" | "credit";
  account_id: number | null;
  enabled: number;
}

// ── Small parsing helpers ─────────────────────────────────────────────────
export function parseAmountToCents(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^\d.,-]/g, "");
  if (!/\d/.test(cleaned)) return null;
  // "1.234,56" (EU) vs "1,234.56" (US/SG): treat the last separator as decimal if followed by exactly 2 digits.
  const m = cleaned.match(/^-?[\d.,]*?([.,])(\d{1,2})$/);
  let normalized: string;
  if (m) {
    const dec = m[1];
    const thou = dec === "." ? "," : ".";
    normalized = cleaned.split(thou).join("").replace(dec, ".");
  } else normalized = cleaned.replace(/[.,]/g, "");
  const n = Number(normalized);
  return Number.isFinite(n) ? Math.round(Math.abs(n) * 100) : null;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Parses the date formats banks actually use. Day-first for numeric dates (SG/UK/AU convention). */
export function parseLooseDate(raw: string | undefined | null, fallback?: string): string | null {
  // An unparseable fallback (e.g. "Today 10:32" from a webhook) is ignored rather than throwing.
  const fbTime = fallback ? Date.parse(fallback) : NaN;
  const fb = Number.isFinite(fbTime) ? localDate(new Date(fbTime)) : null;
  if (!raw) return fb;
  const s = raw.trim();
  const pad = (n: number) => String(n).padStart(2, "0");
  const year = (y?: string) => (!y ? new Date(Number.isFinite(fbTime) ? fbTime : Date.now()).getFullYear() : y.length === 2 ? 2000 + Number(y) : Number(y));
  // A real calendar date or nothing (e.g. 31 Feb or a 13th month falls back).
  const ymd = (y: number, mo: number, d: number) => {
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return mo >= 1 && mo <= 12 && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? `${y}-${pad(mo)}-${pad(d)}` : null;
  };
  let m: RegExpMatchArray | null;
  if ((m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) return ymd(+m[1], +m[2], +m[3]) ?? fb;
  if ((m = s.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/))) {
    // Day-first, unless that's impossible and month-first works (12/25/2026).
    const [a, b] = [+m[1], +m[2]];
    return ymd(year(m[3]), b, a) ?? (b > 12 ? ymd(year(m[3]), a, b) : null) ?? fb;
  }
  if ((m = s.match(/(\d{1,2})\s*([A-Za-z]{3})[a-z]*\.?,?\s*(\d{4}|\d{2})?/)) && MONTHS[m[2].toLowerCase()])
    return ymd(year(m[3]), MONTHS[m[2].toLowerCase()], +m[1]) ?? fb;
  if ((m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s*(\d{4})?/)) && MONTHS[m[1].toLowerCase()])
    return ymd(year(m[3]), MONTHS[m[1].toLowerCase()], +m[2]) ?? fb;
  return fb;
}

const CURRENCY_ALIASES: Record<string, string> = { S$: "SGD", $: config.baseCurrency, US$: "USD", "€": "EUR", "£": "GBP", RM: "MYR", "¥": "JPY" };
function normCurrency(c?: string | null) {
  if (!c) return null;
  const t = c.trim().toUpperCase();
  return CURRENCY_ALIASES[t] ?? (/^[A-Z]{3}$/.test(t) ? t : null);
}

function cleanMerchant(m?: string | null) {
  return (m ?? "").replace(/\s+/g, " ").replace(/[.,;:]+$/, "").trim().slice(0, 80);
}

export function stripHtml(html: string) {
  return html
    .slice(0, 200_000)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/**
 * Bank alerts are short. Capping the text bounds the cost of user-supplied regexes
 * (lazy `.*?` patterns can go super-linear on long, adversarial bodies).
 */
const MAX_PARSE_CHARS = 6000;
function boundedText(email: Pick<EmailInput, "subject" | "text">) {
  return `${email.subject.slice(0, 300)}\n${email.text.slice(0, MAX_PARSE_CHARS)}`;
}

// ── Strategy 1: user-defined regex rules (fast, deterministic) ────────────
export function applyRule(rule: Pick<RuleRow, "name" | "pattern" | "direction" | "account_id">, email: EmailInput): ParseResult | null {
  let re: RegExp;
  try {
    re = new RegExp(rule.pattern, "is");
  } catch (e) {
    return { ok: false, amount: null, currency: null, merchant: "", date: null, accountId: null, confidence: 0, parser: `rule:${rule.name}`, error: `Invalid regex: ${(e as Error).message}` };
  }
  const m = boundedText(email).match(re);
  if (!m?.groups?.amount) return null;
  const cents = parseAmountToCents(m.groups.amount);
  if (cents == null) return null;
  const merchant = cleanMerchant(m.groups.merchant);
  const date = parseLooseDate(m.groups.date, email.date);
  const confidence = 0.8 + (merchant ? 0.1 : 0) + (m.groups.date ? 0.08 : 0);
  return {
    ok: true,
    amount: rule.direction === "credit" ? cents : -cents,
    currency: normCurrency(m.groups.currency) ?? config.baseCurrency,
    merchant,
    date,
    accountId: rule.account_id,
    confidence,
    parser: `rule:${rule.name}`,
  };
}

// ── Strategy 2: generic heuristic (works on many alert formats) ───────────
function heuristic(email: EmailInput): ParseResult | null {
  const text = boundedText(email);
  // `\b` can't precede a bare "$" (no word character before it), so currency codes and symbols are anchored separately.
  const amt = text.match(/(?:\b(SGD|USD|EUR|GBP|MYR|AUD)|(?<![A-Za-z0-9])(S\$|US\$|\$))\s?([\d,]+\.\d{2})\b/i);
  if (!amt) return null;
  const merchant = cleanMerchant(
    text.match(/\b(?:at|to|merchant[:\s]+)\s+([A-Z0-9][A-Za-z0-9 &'*.\-/]{2,40}?)(?=\s+(?:on|using|with|via|from)\b|[.\n,]|$)/)?.[1],
  );
  const credit = /\b(received|credited|incoming|refund|deposit)\b/i.test(text);
  const cents = parseAmountToCents(amt[3])!;
  return {
    ok: true,
    amount: credit ? cents : -cents,
    currency: normCurrency(amt[1] ?? amt[2]) ?? config.baseCurrency,
    merchant,
    date: parseLooseDate(text.match(/\b(\d{1,2}\s+[A-Za-z]{3}[a-z]*\s*\d{0,4}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})\b/)?.[1], email.date),
    accountId: null,
    confidence: merchant ? 0.6 : 0.4,
    parser: "heuristic",
  };
}

// ── Strategy 3: local LLM (handles odd formats, never leaves your server) ─
async function llm(email: EmailInput): Promise<ParseResult | null> {
  const system = `You extract a single card/bank transaction from a bank notification email.
Respond ONLY with JSON: {"is_transaction": boolean, "amount": number, "currency": "ISO-4217", "merchant": string, "date": "YYYY-MM-DD", "direction": "debit"|"credit", "confidence": number 0-1}.
Debit = money leaving the account (purchases, payments, withdrawals). If the email is marketing, an OTP or not a transaction, set is_transaction=false.`;
  const user = `From: ${email.from}\nSubject: ${email.subject}\nReceived: ${email.date ?? "unknown"}\n\n${email.text.slice(0, 4000)}`;
  const out = await ollamaJSON<{ is_transaction?: boolean; amount?: number; currency?: string; merchant?: string; date?: string; direction?: string; confidence?: number }>(system, user, 60_000);
  if (!out.is_transaction || typeof out.amount !== "number") return null;
  const cents = Math.round(Math.abs(out.amount) * 100);
  return {
    ok: true,
    amount: out.direction === "credit" ? cents : -cents,
    currency: normCurrency(out.currency) ?? config.baseCurrency,
    merchant: cleanMerchant(out.merchant),
    date: parseLooseDate(out.date, email.date),
    accountId: null,
    // LLM self-reported confidence is optimistic — cap it below the auto-approve threshold.
    confidence: Math.min(0.9, Math.max(0, out.confidence ?? 0.7)),
    parser: "llm",
  };
}

export function matchingRules(email: Pick<EmailInput, "from" | "subject">) {
  const rules = db.prepare("SELECT * FROM parse_rules WHERE enabled = 1 ORDER BY id").all() as RuleRow[];
  const subject = email.subject.toLowerCase();
  return rules.filter((r) => (!r.sender || senderMatches(email.from, r.sender)) && (!r.subject || subject.includes(r.subject.toLowerCase())));
}

/**
 * Whether a From header ("DBS <ibanking.alert@dbs.com>") is the rule's sender: the exact address, or for a
 * domain ("dbs.com" / "@dbs.com") any address at it or its subdomains. Never a substring —
 * "alerts@dbs.com.evil.io" must not pass as "alerts@dbs.com".
 */
export function senderMatches(fromHeader: string, sender: string) {
  const want = sender.trim().toLowerCase();
  const addrs = fromHeader.toLowerCase().match(/[^\s<>"',;:]+@[^\s<>"',;:]+/g) ?? [];
  return addrs.some((a) => {
    if (want.includes("@") && !want.startsWith("@")) return a === want;
    const domain = want.replace(/^@/, "");
    const host = a.slice(a.lastIndexOf("@") + 1);
    return host === domain || host.endsWith(`.${domain}`);
  });
}

/** Regex rules first → local LLM → generic heuristic. */
export async function parseEmail(email: EmailInput): Promise<ParseResult> {
  for (const rule of matchingRules(email)) {
    const r = applyRule(rule, email);
    if (r?.ok) {
      db.prepare("UPDATE parse_rules SET hits = hits + 1, last_hit_at = datetime('now') WHERE id = ?").run(rule.id);
      return r;
    }
  }
  if (ollamaEnabled()) {
    try {
      const r = await llm(email);
      if (r) return r;
    } catch (e) {
      console.warn("[parser] LLM fallback failed:", (e as Error).message);
    }
  }
  return heuristic(email) ?? { ok: false, amount: null, currency: null, merchant: "", date: null, accountId: null, confidence: 0, parser: "none", error: "No rule, LLM or heuristic could extract a transaction" };
}
