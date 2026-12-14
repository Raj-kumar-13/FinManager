// Thin typed client for the FinManager API. All money is integer cents.

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.status === 401 && !path.startsWith("/auth")) {
    window.dispatchEvent(new Event("fm:unauthorized"));
  }
  const ct = res.headers.get("content-type") ?? "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string })?.error ?? res.statusText);
  return data as T;
}

export const post = <T = unknown>(path: string, json: unknown = {}) => api<T>(path, { method: "POST", json });
export const patch = <T = unknown>(path: string, json: unknown) => api<T>(path, { method: "PATCH", json });
export const put = <T = unknown>(path: string, json: unknown) => api<T>(path, { method: "PUT", json });
/** POST a file (multipart) plus plain form fields. */
export function upload<T = unknown>(path: string, file: File, fields: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("file", file);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return api<T>(path, { method: "POST", body: fd });
}
export const del = <T = unknown>(path: string) => api<T>(path, { method: "DELETE" });

// ── Types (mirror server responses) ───────────────────────────────────────
export interface Meta {
  baseCurrency: string;
  pricesUpdatedAt: string | null;
  fx: Record<string, number>;
  inboxPending: number;
  uncategorized: number;
  ai: { enabled: boolean; model: string };
  imap: { configured: boolean; lastCheck: string | null; lastError: string | null; lastFetched: number };
  ingestWebhook: boolean;
  today: string;
}

export type AccountType = "checking" | "savings" | "brokerage" | "retirement" | "cash" | "credit_card" | "loan" | "property" | "fixed_income" | "other";
export interface Account {
  id: number;
  name: string;
  institution: string | null;
  type: AccountType;
  currency: string;
  opening_balance: number;
  color: string | null;
  archived: boolean;
  isLiability: boolean;
  cashBalance: number;
  holdingsValue: number;
  holdingsCost: number;
  valueBase: number;
  netDeposits: number;
  isInvestment: boolean;
  lastActivity: string | null;
  spark: number[];
  accrued: number;
  statement_day: number | null;
  due_day: number | null;
  credit_limit: number;
  /** Credit-card cashback rules (JSON) — see src/lib/cashbackTypes.ts. */
  rewards: string | null;
}

export interface CardCycle {
  closed: string;
  opened: string;
  balance: number;
  paid: number;
  /** Cashback / income credited to the card since the statement closed; it lowers `due`. */
  cashback: number;
  due: number;
  dueDate: string;
  status: "nothing" | "paid" | "due" | "overdue";
  daysToDue: number;
}
interface CardBase {
  id: number;
  name: string;
  institution: string | null;
  currency: string;
  color: string | null;
  owed: number;
  creditLimit: number;
  utilization: number | null;
}
export type CardSummary =
  | (CardBase & { configured: false })
  | (CardBase & {
      configured: true;
      statementDay: number;
      dueDay: number;
      lastStatement: CardCycle;
      currentCycle: { from: string; closes: string; spent: number; count: number; daysLeft: number; top: { name: string | null; icon: string | null; s: number }[] };
      history: { closes: string; spent: number; open: boolean }[];
    });

export type PlacementKind = "tbill" | "fd" | "ssb" | "bond" | "other";
export interface Placement {
  id: number;
  account_id: number;
  account_name: string;
  currency: string;
  kind: PlacementKind;
  label: string;
  start_date: string;
  maturity_date: string;
  principal: number;
  maturity_value: number;
  rate: number | null;
  from_account_id: number | null;
  payout_account_id: number | null;
  /** 1 = only remembers dates & yield; nothing is booked. */
  tracking_only: number;
  from_name: string | null;
  payout_name: string | null;
  status: "active" | "matured";
  interest: number;
  accrued: number;
  termDays: number;
  daysLeft: number;
  yield: number;
}

export interface Category {
  id: number;
  name: string;
  group_name: string;
  kind: "expense" | "income";
  icon: string;
  sort: number;
  uses?: number;
  /** Set on subcategories (one level deep). */
  parent_id: number | null;
  /** Expense category that is really investing (e.g. "Stocks"): counted as invested, not spent. */
  investing: number;
}

export type TxKind = "expense" | "income" | "transfer" | "adjustment";
export type TxSource = "manual" | "email" | "csv" | "statement" | "system";
export interface Transaction {
  id: number;
  date: string;
  account_id: number;
  amount: number;
  category_id: number | null;
  merchant: string;
  note: string;
  kind: TxKind;
  source: TxSource;
  transfer_id: string | null;
  account_name: string;
  institution: string | null;
  currency: string;
  category_name: string | null;
  /** Parent category name when the category is a subcategory. */
  category_parent: string | null;
  category_icon: string | null;
  /** Transfers: the account on the other side (null = outside FinManager). */
  counter_account: string | null;
}

export interface InboxItem {
  id: number;
  created_at: string;
  source: "email" | "csv" | "statement";
  sender: string;
  subject: string;
  raw: string;
  date: string | null;
  merchant: string;
  amount: number | null;
  currency: string | null;
  account_id: number | null;
  account_name: string | null;
  category_id: number | null;
  category_name?: string | null;
  confidence: number;
  parser: string;
  status: "pending" | "approved" | "dismissed";
  possible_duplicate_of: number | null;
  dup_merchant?: string | null;
  dup_date?: string | null;
  dup_amount?: number | null;
}

export interface Flow {
  income: number;
  spent: number;
  invested: number;
  saved: number;
  kept: number;
}
export interface Delta {
  value: number | null;
  prev: number | null;
}
export interface Dashboard {
  month: string;
  kpis: { netWorth: Delta; cash: Delta; invested: Delta; savingsRate: Delta };
  assets: number;
  liabilities: number;
  /** saved = income − spent (savings rate); invested = part of it moved into investments; kept = saved − invested. */
  cashflow: Flow & { savingsRate: number | null; prev: Flow; comparedTo: string };
  allocation: { label: string; value: number }[];
  netWorthSeries: { date: string; value: number }[];
  inbox: { pending: number; items: InboxItem[] };
  topCategories: { id: number; name: string; icon: string; spent: number }[];
}

export interface Holding {
  accountId: number;
  accountName: string;
  institution: string;
  symbol: string;
  name: string;
  assetClass: string;
  region: string;
  sector: string;
  currency: string;
  quantity: number;
  avgCost: number;
  price: number;
  prevClose: number | null;
  priceAt: string | null;
  manualPrice: boolean;
  valueBase: number;
  costBase: number;
  plBase: number;
  plPct: number;
  dayChangeBase: number;
  dividendsBase: number;
  realizedBase: number;
  weight: number;
}
export interface InvestApp {
  accountId: number;
  name: string;
  institution: string | null;
  currency: string;
  color: string | null;
  deposits: number;
  cash: number;
  holdings: number;
  value: number;
  profit: number;
  profitPct: number | null;
  unrealized: number;
  realized: number;
  dividends: number;
  other: number;
  /** Uninvested cash in the account's own currency. */
  cashNative: number;
}
export interface PerfDay {
  date: string;
  value: number;
  deposits: number;
  pnl: number;
  ret: number | null;
}
export interface AnalyticsMonth {
  month: string;
  income: number;
  spent: number;
  /** By top-level category (subcategories rolled up). */
  spend: Record<string, number>;
  earn: Record<string, number>;
  /** By leaf category, for drilling into a parent. */
  spendSub: Record<string, number>;
  earnSub: Record<string, number>;
  /** Everyday view only: money moved into investments that month (part of what was saved). */
  invested?: number;
}
export interface AnalyticsCategory {
  id: string;
  name: string;
  icon: string;
  group: string;
  kind: string;
  /** Parent category id for subcategories. */
  parent: string | null;
  slot: number;
}
export interface Portfolio {
  baseCurrency: string;
  fx: Record<string, number>;
  pricesUpdatedAt: string | null;
  lastRefresh: { updated: string[]; failed: { symbol: string; error: string }[]; at: string } | null;
  summary: { value: number; cost: number; pl: number; plPct: number; dayChange: number; dayChangePct: number; realized: number; dividends: number };
  holdings: Holding[];
  history: { date: string; value: number; cost: number }[];
  apps: InvestApp[];
  totals: { deposits: number; cash: number; value: number; profit: number; profitPct: number | null; unrealized: number; realized: number; dividends: number; other: number };
}
export interface Trade {
  id: number;
  date: string;
  account_id: number;
  account_name: string;
  symbol: string;
  type: "buy" | "sell" | "dividend";
  quantity: number;
  price: number;
  fees: number;
  note: string;
  currency: string;
}

export interface NetWorthPoint {
  date: string;
  cash: number;
  investments: number;
  fixedIncome: number;
  retirement: number;
  other: number;
  liabilities: number;
  net: number;
}

export interface Rule {
  id: number;
  name: string;
  sender: string;
  subject: string;
  pattern: string;
  direction: "debit" | "credit";
  account_id: number | null;
  account_name: string | null;
  enabled: number;
  hits: number;
  last_hit_at: string | null;
}

export interface ParseResult {
  ok: boolean;
  amount: number | null;
  currency: string | null;
  merchant: string;
  date: string | null;
  accountId: number | null;
  confidence: number;
  parser: string;
  error?: string;
}

export interface OllamaStatus {
  configured: boolean;
  reachable: boolean;
  url: string;
  model: string;
  models: string[];
  modelFound: boolean;
  error: string | null;
}
export interface Settings {
  autoApprove: boolean;
  autoApproveThreshold: number;
  ollama: OllamaStatus;
  dataDir: string;
  empty: boolean;
}
