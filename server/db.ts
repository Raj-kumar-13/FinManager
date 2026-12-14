import Database, { type Database as DB } from "better-sqlite3";
import path from "node:path";
import { config } from "./config.js";

export const db: DB = new Database(path.join(config.dataDir, "finmanager.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

/**
 * Money convention: every monetary amount is an INTEGER in minor units (cents)
 * of the owning account's currency. Sign convention: money in = positive,
 * money out = negative. Liabilities therefore carry negative balances.
 * Security prices/quantities are REAL (fractional shares are common).
 */
const SCHEMA = `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    user_agent TEXT
  );

  CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    institution TEXT,
    type TEXT NOT NULL CHECK (type IN ('checking','savings','brokerage','retirement','cash','credit_card','loan','property','fixed_income','other')),
    currency TEXT NOT NULL,
    opening_balance INTEGER NOT NULL DEFAULT 0,
    color TEXT,
    archived INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    statement_day INTEGER CHECK (statement_day BETWEEN 1 AND 31), -- credit cards: day a new billing cycle starts
    due_day INTEGER CHECK (due_day BETWEEN 1 AND 31),             -- credit cards: payment due day
    credit_limit INTEGER NOT NULL DEFAULT 0,
    rewards TEXT                                                  -- credit cards: cashback rules as JSON (services/cashback.ts)
  );

  CREATE TABLE categories (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    group_name TEXT NOT NULL DEFAULT 'Other',
    kind TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense','income')),
    icon TEXT NOT NULL DEFAULT 'circle',
    sort INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    -- One level of nesting: a category with parent_id is a subcategory (e.g. Travel → Flights).
    parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    -- Expense categories that are really investing (e.g. "Stocks"): counted as invested, not spent.
    investing INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX categories_parent ON categories(parent_id);

  -- File imports (Money Manager, broker statements) — lets a whole import be undone.
  CREATE TABLE import_batches (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    filename TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Import rows the user removed in a preview; re-importing the same file skips them silently.
  CREATE TABLE import_skips (
    external_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE transactions (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    merchant TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('expense','income','transfer','adjustment')),
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','email','csv','statement','system')),
    transfer_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    import_batch TEXT REFERENCES import_batches(id) ON DELETE SET NULL,
    external_id TEXT
  );
  CREATE INDEX tx_date ON transactions(date);
  CREATE INDEX tx_account ON transactions(account_id, date);
  CREATE INDEX tx_category ON transactions(category_id, date);
  CREATE INDEX tx_external ON transactions(external_id);

  CREATE TABLE parse_rules (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    sender TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    pattern TEXT NOT NULL,
    direction TEXT NOT NULL DEFAULT 'debit' CHECK (direction IN ('debit','credit')),
    account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    hits INTEGER NOT NULL DEFAULT 0,
    last_hit_at TEXT
  );

  CREATE TABLE merchant_rules (
    id INTEGER PRIMARY KEY,
    pattern TEXT NOT NULL UNIQUE,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
    hits INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE inbox_items (
    id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    source TEXT NOT NULL CHECK (source IN ('email','csv','statement')),
    message_id TEXT UNIQUE,
    sender TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    raw TEXT NOT NULL DEFAULT '',
    date TEXT,
    merchant TEXT NOT NULL DEFAULT '',
    amount INTEGER,
    currency TEXT,
    account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    confidence REAL NOT NULL DEFAULT 0,
    parser TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','dismissed')),
    possible_duplicate_of INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
    transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL
  );
  CREATE INDEX inbox_status ON inbox_items(status, created_at);

  CREATE TABLE securities (
    symbol TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT '',
    asset_class TEXT NOT NULL DEFAULT 'equity' CHECK (asset_class IN ('equity','etf','bond','reit','crypto','commodity','cash','other')),
    region TEXT NOT NULL DEFAULT '',
    sector TEXT NOT NULL DEFAULT '',
    currency TEXT NOT NULL,
    price REAL,
    prev_close REAL,
    price_at TEXT,
    manual_price INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE trades (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL REFERENCES securities(symbol) ON UPDATE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('buy','sell','dividend')),
    quantity REAL NOT NULL DEFAULT 0,
    price REAL NOT NULL DEFAULT 0,
    fees REAL NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    import_batch TEXT REFERENCES import_batches(id) ON DELETE SET NULL,
    external_id TEXT
  );
  CREATE INDEX trades_symbol ON trades(account_id, symbol, date);
  CREATE INDEX trades_external ON trades(external_id);

  -- One row per T-bill / fixed deposit / SSB held inside a 'fixed_income' account.
  CREATE TABLE placements (
    id INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'tbill' CHECK (kind IN ('tbill','fd','ssb','bond','other')),
    label TEXT NOT NULL DEFAULT '',
    start_date TEXT NOT NULL,
    maturity_date TEXT NOT NULL,
    principal INTEGER NOT NULL,       -- amount paid in (account currency cents)
    maturity_value INTEGER NOT NULL,  -- amount paid out at maturity
    rate REAL,                        -- annual yield / rate as entered, informational
    from_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    payout_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    tracking_only INTEGER NOT NULL DEFAULT 0, -- 1 = only remember dates & yield; nothing is booked
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','matured')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX placements_account ON placements(account_id, status);

  CREATE TABLE fx_rates (
    currency TEXT PRIMARY KEY,
    rate REAL NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- One row per account per day, value in BASE currency cents.
  CREATE TABLE snapshots (
    date TEXT NOT NULL,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    value INTEGER NOT NULL,
    PRIMARY KEY (date, account_id)
  );

  -- Portfolio market value vs invested capital over time (BASE cents).
  CREATE TABLE portfolio_snapshots (
    date TEXT PRIMARY KEY,
    value INTEGER NOT NULL,
    cost INTEGER NOT NULL
  );
`;

/**
 * Bump when SCHEMA changes. There are no in-place upgrades: a database made by a different
 * version is refused, and you start again with a fresh one.
 */
const SCHEMA_VERSION = 1;

function initSchema() {
  const version = db.pragma("user_version", { simple: true }) as number;
  if (version === SCHEMA_VERSION) return;
  const hasTables = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get();
  if (version !== 0 || hasTables)
    throw new Error(
      `${path.join(config.dataDir, "finmanager.db")} was created by a different FinManager version (schema ${version}, expected ${SCHEMA_VERSION}). ` +
        "Move it aside and restart to begin with a fresh database.",
    );
  db.transaction(() => {
    db.exec(SCHEMA);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  })();
}
initSchema();
// Additive tables (safe on existing databases, so no schema-version bump).
// Daily FX history: rate = base-currency units per 1 unit of `currency`, as of that day.
db.exec(`CREATE TABLE IF NOT EXISTS fx_history (
  date TEXT NOT NULL,
  currency TEXT NOT NULL,
  rate REAL NOT NULL,
  PRIMARY KEY (currency, date)
)`);
// 1 = the amount was edited by hand in the review card (in the account's currency, so not converted again).
if (!(db.prepare("SELECT 1 FROM pragma_table_info('inbox_items') WHERE name = 'amount_edited'").get()))
  db.exec("ALTER TABLE inbox_items ADD COLUMN amount_edited INTEGER NOT NULL DEFAULT 0");

// ── Settings helpers ──────────────────────────────────────────────────────
export function getSetting<T>(key: string, fallback: T): T {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}
export function setSetting(key: string, value: unknown) {
  db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    JSON.stringify(value),
  );
}
