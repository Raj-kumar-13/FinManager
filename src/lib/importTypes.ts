// Request/response shapes for /api/import/{moneymanager,broker}/* and /api/imports.

/** Per-row review status: "skipped" = you removed it in an earlier import (stays out unless restored). */
export type RowStatus = "new" | "duplicate" | "skipped";
/** Per-row review choices sent on commit, keyed by row id. `skip: false` restores a previously removed row. */
export interface RowOverride {
  skip?: boolean;
  merchant?: string;
  note?: string;
}
export type Overrides = Record<string, RowOverride>;

export interface MMRow {
  id: string;
  status: RowStatus;
  kind: "expense" | "income" | "transfer" | "adjustment";
  date: string;
  account: string;
  toAccount: string;
  amount: number;
  currency: string;
  category: string;
  subcategory: string;
  description: string;
  /** Text it will be imported with (editable). */
  merchant: string;
  note: string;
}
export interface MMSubcategory {
  key: string; // kind|Category|Subcategory
  name: string;
  rows: number;
  suggestion: number | null;
}
export interface MMPreview {
  format: "moneymanager";
  filename: string;
  baseCurrency: string;
  total: number;
  skipped: number;
  duplicates: number;
  previouslyRemoved: number;
  counts: { expense: number; income: number; transfer: number; adjustment: number };
  dateRange: { from: string; to: string } | null;
  accounts: { name: string; rows: number; currency: string; guessedType: string; suggestion: number | null }[];
  categories: { key: string; name: string; kind: "expense" | "income"; rows: number; subcategories: MMSubcategory[]; suggestion: number | null }[];
  rows: MMRow[];
}

export type MMAccountTarget = number | { create: { name: string; type: string; currency: string } } | null;
/** number = that category · "create" = new subcategory under the mapped parent · "parent" = parent only, subcategory kept in the note. */
export type MMSubTarget = number | "create" | "parent";
export interface MMMapping {
  accountMap: Record<string, MMAccountTarget>;
  categoryMap: Record<string, number | "create" | null>;
  subcategoryMap: Record<string, MMSubTarget>;
  overrides: Overrides;
}
export interface MMCommitResult {
  batchId: string;
  inserted: { expense: number; income: number; transfer: number; adjustment: number };
  duplicates: number;
  removed: number;
  edited: number;
  skippedUnmapped: number;
  createdAccounts: number[];
  createdCategories: number[];
}

export type BrokerFormat = "ibkr-activity" | "ibkr-flex" | "moomoo" | "generic" | "moomoo-statement";

/** A statement's own consistency check: its rows add up to the totals printed on it. */
export interface StatementCheck {
  label: string;
  ok: boolean;
  detail: string;
}
export type BrokerRecord =
  | { kind: "trade"; date: string; symbol: string; name: string; market: string; currency: string; side: "buy" | "sell"; quantity: number; price: number; fees: number }
  | { kind: "dividend"; date: string; symbol: string; name: string; market: string; currency: string; amount: number; tax: number }
  | { kind: "cash"; cashKind: "deposit" | "fee" | "interest"; date: string; currency: string; amount: number; description: string };
/** "fees" = matches a trade you typed by hand; importing fills in its fees. */
export type BrokerRowStatus = "new" | "fees" | "duplicate" | "skipped";
/** `merchant` = ledger label for cash rows (editable); `note` applies to every row. */
export type BrokerRow = BrokerRecord & { id: string; status: BrokerRowStatus; merchant: string; note: string };

export interface BrokerPreview {
  format: BrokerFormat;
  filename: string;
  accountId: number | null;
  total: number;
  counts: { buys: number; sells: number; dividends: number; deposits: number; fees: number; interest: number };
  duplicates: number;
  previouslyRemoved: number;
  feesUpdatable: number;
  feeTotals: { currency: string; amount: number }[];
  skipped: { reason: string; count: number }[];
  dateRange: { from: string; to: string } | null;
  symbols: { raw: string; suggested: string; name: string; currency: string; count: number; known: boolean }[];
  rows: BrokerRow[];
  /** moomoo statement PDFs: totals checks and ending holdings vs your trades (`held` null = fund, not tracked). */
  checks: StatementCheck[];
  positions: { symbol: string; yahoo: string; name: string; currency: string; quantity: number; held: number | null; ok: boolean }[];
  period: { from: string; to: string } | null;
}
export interface BrokerCommitResult {
  batchId: string;
  trades: number;
  dividends: number;
  cash: number;
  duplicates: number;
  feesUpdated: number;
  removed: number;
}

export interface ImportBatch {
  id: string;
  kind: string; // "moneymanager" | "broker:<format>" | "statement:<format>"
  filename: string;
  createdAt: string;
  transactions: number;
  trades: number;
  summary: Record<string, unknown> & { from?: string | null };
}

// ── Bank / card statement reconcile (/api/import/statement/*) ─────────────
export type StatementStatus = "new" | "matched" | "fix" | "skipped";
export interface StatementRowPreview {
  id: string;
  date: string;
  postDate: string | null;
  description: string;
  merchant: string;
  amount: number;
  /** new = missing from FinManager · matched = already there · fix = there with another date/amount · skipped = left out in an earlier import */
  status: StatementStatus;
  match: { id: number; date: string; amount: number; merchant: string } | null;
  fix: { date?: string; amount?: number } | null;
  /** Suggested transfer: paired with a row on `accountId`, or one-sided (null) for a card payment from an untracked bank. */
  transfer: { accountId: number | null; accountName: string | null; merchant: string } | null;
  /** Suggested category (learned from your past choices). */
  categoryId: number | null;
  category: string | null;
  /** Change to the balance on the statement date when this row is applied. */
  effect: number;
}
export interface StatementMissing {
  id: number;
  date: string;
  amount: number;
  merchant: string;
  note: string;
  kind: string;
  /** Cards: dated in the last days of the cycle — probably posts on the next statement. */
  recent: boolean;
  transfer: boolean;
}
export interface StatementPreview {
  recognized: true;
  format: "uob-card" | "uob-bank";
  institution: string;
  filename: string;
  period: { from: string; to: string };
  sections: { key: string; label: string; currency: string; rows: number }[];
  section: string;
  accountId: number | null;
  checks: StatementCheck[];
  statementBalance: number | null;
  ledgerBalance: number | null;
  /** The account has no history before this statement and starts at another balance than the statement's opening one. */
  openingFix: { from: number; to: number } | null;
  rows: StatementRowPreview[];
  missing: StatementMissing[];
}
export type StatementPreviewResponse = StatementPreview | { recognized: false; broker: boolean };
export interface StatementCommitResult {
  batchId: string;
  added: number;
  fixed: number;
  matched: number;
  linked: number;
  removed: number;
  left: number;
}
