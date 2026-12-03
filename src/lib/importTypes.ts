// Request/response shapes for /api/import/{moneymanager,broker}/* and /api/imports.

export interface MMPreview {
  format: "moneymanager";
  filename: string;
  baseCurrency: string;
  total: number;
  skipped: number;
  duplicates: number;
  counts: { expense: number; income: number; transfer: number; adjustment: number };
  dateRange: { from: string; to: string } | null;
  accounts: { name: string; rows: number; currency: string; guessedType: string; suggestion: number | null }[];
  categories: { key: string; name: string; kind: "expense" | "income"; rows: number; subcategories: string[]; suggestion: number | null }[];
  sample: {
    kind: "expense" | "income" | "transfer" | "adjustment";
    date: string;
    account: string;
    toAccount: string;
    amount: number;
    currency: string;
    category: string;
    subcategory: string;
    note: string;
    description: string;
  }[];
}

export type MMAccountTarget = number | { create: { name: string; type: string; currency: string } } | null;
export interface MMMapping {
  accountMap: Record<string, MMAccountTarget>;
  categoryMap: Record<string, number | "create" | null>;
}
export interface MMCommitResult {
  batchId: string;
  inserted: { expense: number; income: number; transfer: number; adjustment: number };
  duplicates: number;
  skippedUnmapped: number;
  createdAccounts: number[];
  createdCategories: number[];
}

export type BrokerFormat = "ibkr-activity" | "ibkr-flex" | "moomoo" | "generic";
export type BrokerRecord =
  | { kind: "trade"; date: string; symbol: string; name: string; market: string; currency: string; side: "buy" | "sell"; quantity: number; price: number; fees: number }
  | { kind: "dividend"; date: string; symbol: string; name: string; market: string; currency: string; amount: number; tax: number }
  | { kind: "cash"; cashKind: "deposit" | "fee" | "interest"; date: string; currency: string; amount: number; description: string };

export interface BrokerPreview {
  format: BrokerFormat;
  filename: string;
  accountId: number | null;
  total: number;
  counts: { buys: number; sells: number; dividends: number; deposits: number; fees: number; interest: number };
  duplicates: number;
  feesUpdatable: number;
  feeTotals: { currency: string; amount: number }[];
  skipped: { reason: string; count: number }[];
  dateRange: { from: string; to: string } | null;
  symbols: { raw: string; suggested: string; name: string; currency: string; count: number; known: boolean }[];
  sample: BrokerRecord[];
}
export interface BrokerCommitResult {
  batchId: string;
  trades: number;
  dividends: number;
  cash: number;
  duplicates: number;
  feesUpdated: number;
}

export interface ImportBatch {
  id: string;
  kind: string; // "moneymanager" | "broker:<format>"
  filename: string;
  createdAt: string;
  transactions: number;
  trades: number;
  summary: Record<string, unknown> & { from?: string | null };
}
