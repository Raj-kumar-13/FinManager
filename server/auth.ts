import crypto from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { db, getSetting, setSetting } from "./db.js";
import { config } from "./config.js";

const COOKIE = "fm_session";
const SESSION_DAYS = 30;

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}
export function verifyPassword(pw: string, stored: string) {
  const [, saltHex, hashHex] = stored.split("$");
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, "hex"), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, "hex"));
}

export const isSetUp = () => !!getSetting<string | null>("passwordHash", null);
export function setPassword(pw: string) {
  setSetting("passwordHash", hashPassword(pw));
}

function isSecure(c: Context) {
  return config.cookieSecure || c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https:");
}

export function createSession(c: Context) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  db.prepare("INSERT INTO sessions(token_hash, expires_at, user_agent) VALUES (?, ?, ?)").run(sha256(token), expires.toISOString(), c.req.header("user-agent") ?? "");
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure: isSecure(c), path: "/", expires });
}

export function destroySession(c: Context) {
  const token = getCookie(c, COOKIE);
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  deleteCookie(c, COOKIE, { path: "/" });
}

export function destroyAllSessions() {
  db.prepare("DELETE FROM sessions").run();
}

export function hasValidSession(c: Context) {
  const token = getCookie(c, COOKIE);
  if (!token) return false;
  const row = db.prepare("SELECT expires_at FROM sessions WHERE token_hash = ?").get(sha256(token)) as { expires_at: string } | undefined;
  if (!row) return false;
  if (new Date(row.expires_at) < new Date()) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
    return false;
  }
  return true;
}

/** Bearer token for machine-to-machine ingestion (n8n, Apps Script, mail hooks). */
export function hasIngestToken(c: Context) {
  if (!config.ingestToken) return false;
  const h = c.req.header("authorization") ?? "";
  const given = h.startsWith("Bearer ") ? h.slice(7) : "";
  const a = Buffer.from(sha256(given)),
    b = Buffer.from(sha256(config.ingestToken));
  return crypto.timingSafeEqual(a, b);
}

export const requireAuth: MiddlewareHandler = async (c, next) => {
  if (!hasValidSession(c)) return c.json({ error: "Not signed in" }, 401);
  // Defence-in-depth against CSRF on top of SameSite=Lax: mutating requests must be same-origin.
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("origin");
    const host = c.req.header("x-forwarded-host") ?? c.req.header("host");
    if (origin && host) {
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        /* "null" or garbage → blocked below */
      }
      if (originHost !== host) return c.json({ error: "Cross-origin request blocked" }, 403);
    }
  }
  await next();
};

// ── Login throttling (per IP, in memory) ──────────────────────────────────
const attempts = new Map<string, { count: number; until: number }>();
export function loginThrottle(ip: string) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (a && a.until > now && a.count >= 8) return Math.ceil((a.until - now) / 1000);
  return 0;
}
export function recordLoginFailure(ip: string) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.until < now) attempts.set(ip, { count: 1, until: now + 15 * 60_000 });
  else a.count++;
}
export const clearLoginFailures = (ip: string) => attempts.delete(ip);
