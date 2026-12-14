let BASE = "SGD";
export const setBaseCurrency = (c: string) => (BASE = c);
export const baseCurrency = () => BASE;

const fmtCache = new Map<string, Intl.NumberFormat>();
function nf(currency: string, opts: { compact?: boolean; decimals?: number; sign?: boolean }) {
  const key = `${currency}|${opts.compact}|${opts.decimals}|${opts.sign}`;
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-SG", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      notation: opts.compact ? "compact" : "standard",
      minimumFractionDigits: opts.compact ? 0 : (opts.decimals ?? 2),
      maximumFractionDigits: opts.compact ? 1 : (opts.decimals ?? 2),
      signDisplay: opts.sign ? "exceptZero" : "auto",
    });
    fmtCache.set(key, f);
  }
  return f;
}

/** cents → "$1,234.56". Uses "−" (true minus) for legibility. */
export function money(cents: number | null | undefined, opts: { currency?: string; compact?: boolean; decimals?: number; sign?: boolean } = {}) {
  if (cents == null || Number.isNaN(cents)) return "—";
  return nf(opts.currency ?? BASE, opts)
    .format(cents / 100)
    .replace("-", "−");
}

export function pct(v: number | null | undefined, opts: { sign?: boolean; decimals?: number } = {}) {
  if (v == null || !Number.isFinite(v)) return "—";
  const s = (v * 100).toFixed(opts.decimals ?? 1);
  return `${opts.sign && v > 0 ? "+" : ""}${s.replace("-", "−")}%`;
}

export function qty(n: number) {
  return n.toLocaleString("en-SG", { maximumFractionDigits: 4 });
}
export function price(n: number, currency: string) {
  return nf(currency, { decimals: n < 10 ? 3 : 2 }).format(n);
}

// Dollar currencies all render as a bare "$" with narrow symbols — say which one where it matters.
const DOLLAR_PREFIX: Record<string, string> = { SGD: "S$", USD: "US$", HKD: "HK$", AUD: "A$", CAD: "C$", NZD: "NZ$", TWD: "NT$" };
const explicitSymbol = (formatted: string, currency: string) => (DOLLAR_PREFIX[currency] ? formatted.replace("$", DOLLAR_PREFIX[currency]) : formatted);

/** Like `money`, but never ambiguous: "S$1,234.56", "US$12.30", "€5.00". Defaults to the base currency. */
export function moneyX(cents: number | null | undefined, opts: { currency?: string; compact?: boolean; decimals?: number; sign?: boolean } = {}) {
  if (cents == null || Number.isNaN(cents)) return "—";
  return explicitSymbol(money(cents, opts), opts.currency ?? BASE);
}
/** Like `price`, with an explicit currency symbol ("US$187.20"). */
export function priceX(n: number, currency: string) {
  return explicitSymbol(price(n, currency), currency);
}
/** "S$" / "US$" / "€" — the label used for a currency in column headers. */
export function currencySymbol(currency: string = BASE) {
  return DOLLAR_PREFIX[currency] ?? nf(currency, {}).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
}

/** "1,234.5" / "1234.50" / "$12" → cents. */
export function parseMoneyInput(s: string): number | null {
  const n = Number(s.replace(/[^\d.-]/g, ""));
  return s.trim() && Number.isFinite(n) ? Math.round(n * 100) : null;
}

export function relTime(iso: string | null | undefined) {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const d = (s: string) => new Date(`${s}T00:00:00`);
export function dateLabel(s: string, today = localToday()) {
  if (s === today) return "Today";
  if (s === addDays(today, -1)) return "Yesterday";
  return d(s).toLocaleDateString("en-SG", { weekday: "short", day: "numeric", month: "short", year: s.slice(0, 4) !== today.slice(0, 4) ? "numeric" : undefined });
}
export const shortDate = (s: string) => d(s).toLocaleDateString("en-SG", { day: "numeric", month: "short" });
export function monthLabel(m: string, long = false) {
  return d(`${m}-01`).toLocaleDateString("en-SG", { month: long ? "long" : "short", year: "numeric" });
}
export function localToday() {
  const n = new Date();
  return new Date(n.getTime() - n.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export function addDays(s: string, n: number) {
  const x = d(s);
  x.setDate(x.getDate() + n);
  return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export function shiftMonth(m: string, delta: number) {
  const [y, mo] = m.split("-").map(Number);
  const x = new Date(Date.UTC(y, mo - 1 + delta, 1));
  return x.toISOString().slice(0, 7);
}

export const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  checking: "Bank account",
  savings: "Savings",
  brokerage: "Brokerage",
  retirement: "Retirement / CPF",
  cash: "Cash",
  credit_card: "Credit card",
  loan: "Loan",
  property: "Property",
  fixed_income: "T-bills & deposits",
  other: "Other asset",
};

/** 1 → "1st", 22 → "22nd", 13 → "13th". */
/** "UOB · One Account", or just the name when there is no institution. */
export const accountLabel = (a: { institution: string | null; name: string }) => (a.institution?.trim() ? `${a.institution.trim()} · ${a.name}` : a.name);
export const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
