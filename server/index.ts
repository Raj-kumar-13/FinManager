import { ollamaStatus } from "./services/ollama.js";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { secureHeaders } from "hono/secure-headers";
import { compress } from "hono/compress";
import { bodyLimit } from "hono/body-limit";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { db, getSetting } from "./db.js";
import { rebuildHistoryFromMarket } from "./services/history.js";
import { hasIngestToken, hasValidSession, requireAuth } from "./auth.js";
import { HttpError, ingestEmail } from "./services/inbox.js";
import { takeSnapshot } from "./services/snapshots.js";
import { refreshPrices } from "./services/prices.js";
import { imapEnabled, pollImap } from "./services/imap.js";
import { core } from "./routes/core.js";
import { portfolio } from "./routes/portfolio.js";
import { inbox, emailSchema } from "./routes/inbox.js";
import { auth, system } from "./routes/system.js";
import { fileImports } from "./routes/fileImports.js";
import { cardsDeposits } from "./routes/cardsDeposits.js";
import { cashback } from "./routes/cashback.js";
import { matureDue } from "./services/placements.js";
import { bookCpf } from "./services/cpf.js";
import { body } from "./routes/util.js";

const app = new Hono();

app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"], // charts set inline styles
      imgSrc: ["'self'", "data:", "blob:"],
      fontSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
    },
    referrerPolicy: "no-referrer",
  }),
);
app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
app.use("/api/*", compress());
// Reject oversized bodies before parsing (protects the unauthenticated login endpoint too).
app.use("/api/*", async (c, next) => {
  const limit = c.req.path.startsWith("/api/import/") ? 16 * 1024 * 1024 : 256 * 1024;
  return bodyLimit({ maxSize: limit, onError: (cx) => cx.json({ error: "Request body too large" }, 413) })(c, next);
});

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  console.error(err);
  return c.json({ error: config.isProd ? "Internal error" : err.message }, 500);
});

app.get("/api/health", (c) => {
  db.prepare("SELECT 1").get();
  return c.json({ ok: true });
});
app.route("/api/auth", auth);

// Machine ingestion: Bearer INGEST_TOKEN *or* a browser session.
app.post("/api/ingest/email", async (c) => {
  if (!hasIngestToken(c) && !hasValidSession(c)) return c.json({ error: "Unauthorized" }, 401);
  const r = await ingestEmail(await body(c, emailSchema));
  return c.json(r, r.id ? 201 : 200);
});

const api = new Hono();
api.use("*", requireAuth);
// After any successful write, refresh today's snapshot (debounced) so charts stay current.
let snapTimer: NodeJS.Timeout | null = null;
api.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET" && c.res.status < 400) {
    if (snapTimer) clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      try {
        takeSnapshot();
      } catch (e) {
        console.warn("[snapshot]", (e as Error).message);
      }
    }, 1500);
  }
});
api.route("/", core);
api.route("/", portfolio);
api.route("/", inbox);
api.route("/", system);
api.route("/", fileImports);
api.route("/", cardsDeposits);
api.route("/", cashback);
app.route("/api", api);
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

// ── Static SPA (production) ───────────────────────────────────────────────
const distDir = path.resolve(process.cwd(), "dist");
if (fs.existsSync(distDir)) {
  app.use(
    "/assets/*",
    async (c, next) => {
      await next();
      c.header("Cache-Control", "public, max-age=31536000, immutable");
    },
    serveStatic({ root: "./dist" }),
  );
  app.use("*", serveStatic({ root: "./dist" }));
  const index = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
  app.get("*", (c) => c.html(index));
}

// ── Background jobs ───────────────────────────────────────────────────────
function every(minutes: number, name: string, fn: () => unknown) {
  if (minutes <= 0) return;
  const run = async () => {
    try {
      await fn();
    } catch (e) {
      console.warn(`[job:${name}]`, (e as Error).message);
    }
  };
  setTimeout(run, 5_000);
  setInterval(run, minutes * 60_000).unref();
}
every(60, "snapshot", () => {
  // T-bills / deposits that reached maturity pay out first, so the snapshot sees the cash.
  if (matureDue()) console.log("[placements] matured due placements");
  if (bookCpf()) console.log("[cpf] booked contributions");
  takeSnapshot();
});
// v2 changed portfolio history to "value vs deposits"; v3 separates T-bills from brokerage history & excludes tracking-only placements.
if (getSetting("historyVersion", 1) < 3 && !getSetting("demo", false) && db.prepare("SELECT 1 FROM trades LIMIT 1").get()) {
  setTimeout(() => rebuildHistoryFromMarket().catch((e) => console.warn("[history]", (e as Error).message)), 10_000);
}
every(config.priceRefreshMinutes, "prices", async () => {
  await refreshPrices();
  takeSnapshot();
});
if (imapEnabled()) every(config.imap.pollMinutes, "imap", pollImap);

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`FinManager listening on http://localhost:${info.port}  (data: ${config.dataDir})`);
  // Say up front whether the AI is usable, with the reason if not (shows in `docker logs finmanager`).
  if (config.ollama.url)
    void ollamaStatus().then((st) =>
      st.error ? console.warn(`[ollama] ${st.error}`) : console.log(`[ollama] connected to ${st.url}, model ${st.model}`),
    );
});

// A 24/7 server should log and keep going rather than die on a stray async error.
process.on("unhandledRejection", (e) => console.error("[unhandledRejection]", e));
process.on("uncaughtException", (e) => console.error("[uncaughtException]", e));

const shutdown = () => {
  db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
