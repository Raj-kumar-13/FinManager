import { db, getSetting, setSetting } from "../db.js";
import { fxRates, monthBounds, shiftMonth, toBase, today } from "./ledger.js";

/**
 * Automatic CPF contributions. Employers pay CPF for month M's salary during month M+1
 * (typically credited around the 18th), so on `day` of M+1 we credit the CPF account with
 * the contribution for M — either a fixed amount, or derived from the take-home salary you
 * recorded for M (Salary category).
 *
 * Derivation (employee aged 55 and below): total = 37% (20% employee + 17% employer) of
 * ordinary wages, capped at the monthly Ordinary Wage ceiling. Take-home ≈ gross − 20%·min(gross, ceiling),
 * so gross = take-home / 0.8 below the cap, or take-home + 20%·ceiling above it.
 * Bonuses (additional wages) aren't included — log those separately if you want.
 */
export interface CpfSettings {
  enabled: boolean;
  accountId: number | null;
  mode: "salary" | "fixed";
  fixedAmount: number; // cents, used when mode = fixed
  day: number; // day of the following month it's credited
  since: string; // first salary month covered (YYYY-MM)
  asIncome: boolean; // count contributions as income in cash flow (default: no — net worth only)
}

export const CPF_DEFAULTS: CpfSettings = { enabled: false, accountId: null, mode: "salary", fixedAmount: 0, day: 18, since: shiftMonth(today().slice(0, 7), -1), asIncome: false };

/** Monthly Ordinary Wage ceiling (SGD) by year. */
export function owCeiling(year: number) {
  if (year >= 2026) return 8000_00;
  if (year === 2025) return 7400_00;
  if (year === 2024) return 6800_00;
  return 6300_00;
}
export const EMPLOYEE_RATE = 0.2;
export const TOTAL_RATE = 0.37;

/** Contribution (cents) implied by a month's take-home salary (cents). */
export function contributionFromTakeHome(takeHome: number, year: number) {
  if (takeHome <= 0) return 0;
  const cap = owCeiling(year);
  const gross = takeHome <= cap * (1 - EMPLOYEE_RATE) ? takeHome / (1 - EMPLOYEE_RATE) : takeHome + cap * EMPLOYEE_RATE;
  return Math.round(TOTAL_RATE * Math.min(gross, cap));
}

export const cpfSettings = () => ({ ...CPF_DEFAULTS, ...getSetting<Partial<CpfSettings>>("cpf", {}) });
export function saveCpfSettings(s: Partial<CpfSettings>) {
  setSetting("cpf", { ...cpfSettings(), ...s });
}

/** Take-home salary credited in a month, in base-currency cents. */
function salaryIn(month: string) {
  const { start, end } = monthBounds(month);
  const fx = fxRates();
  const rows = db
    .prepare(
      `SELECT SUM(t.amount) s, a.currency FROM transactions t JOIN categories k ON k.id = t.category_id JOIN accounts a ON a.id = t.account_id
       WHERE t.kind = 'income' AND lower(k.name) LIKE '%salary%' AND t.date BETWEEN ? AND ? GROUP BY a.currency`,
    )
    .all(start, end) as { s: number; currency: string }[];
  return rows.reduce((sum, r) => sum + toBase(r.s, r.currency, fx), 0);
}

const creditDate = (salaryMonth: string, day: number) => {
  const next = shiftMonth(salaryMonth, 1);
  return `${next}-${String(Math.min(day, monthBounds(next).days)).padStart(2, "0")}`;
};

function contributionCategory() {
  const row = db.prepare("SELECT id FROM categories WHERE kind = 'income' AND lower(name) LIKE 'cpf%' AND archived = 0 LIMIT 1").get() as { id: number } | undefined;
  if (row) return row.id;
  const sort = (db.prepare("SELECT COALESCE(MAX(sort), 0) + 1 s FROM categories").get() as { s: number }).s;
  return Number(db.prepare("INSERT INTO categories(name, group_name, kind, icon, sort) VALUES ('CPF contributions', 'Income', 'income', 'piggy-bank', ?)").run(sort).lastInsertRowid);
}

/** What would be credited for a salary month (null = nothing, e.g. no salary recorded). */
export function plannedContribution(s: CpfSettings, salaryMonth: string) {
  const amount = s.mode === "fixed" ? s.fixedAmount : contributionFromTakeHome(salaryIn(salaryMonth), Number(salaryMonth.slice(0, 4)));
  return amount > 0 ? { salaryMonth, date: creditDate(salaryMonth, s.day), amount } : null;
}

/** Book every contribution that's due and not yet booked. Idempotent (external_id `cpf:<salary month>`). */
export function bookCpf(ref = today()) {
  const s = cpfSettings();
  if (!s.enabled || !s.accountId) return 0;
  const acct = db.prepare("SELECT id FROM accounts WHERE id = ? AND archived = 0").get(s.accountId);
  if (!acct) return 0;
  const exists = db.prepare("SELECT 1 FROM transactions WHERE external_id = ?");
  const ins = db.prepare("INSERT INTO transactions(date, account_id, amount, category_id, merchant, note, kind, source, external_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'system', ?)");
  let booked = 0;
  for (let m = s.since; creditDate(m, s.day) <= ref; m = shiftMonth(m, 1)) {
    if (exists.get(`cpf:${m}`)) continue;
    const plan = plannedContribution(s, m);
    if (!plan) continue;
    const label = new Date(`${m}-15T12:00:00`).toLocaleDateString("en-SG", { month: "short", year: "numeric" });
    ins.run(plan.date, s.accountId, plan.amount, s.asIncome ? contributionCategory() : null, `CPF contribution — ${label} salary`, s.mode === "salary" ? "Estimated from take-home salary" : "", s.asIncome ? "income" : "adjustment", `cpf:${m}`);
    booked++;
  }
  return booked;
}

/** Settings plus the next credit and recent bookings, for the settings screen. */
export function cpfOverview(ref = today()) {
  const s = cpfSettings();
  const thisMonth = ref.slice(0, 7);
  // The next credit is for last month's salary if its date hasn't passed, otherwise this month's.
  const candidates = [shiftMonth(thisMonth, -1), thisMonth].filter((m) => creditDate(m, s.day) > ref);
  const nextMonth = candidates[0] ?? thisMonth;
  const next = { salaryMonth: nextMonth, date: creditDate(nextMonth, s.day), salary: salaryIn(nextMonth), planned: plannedContribution(s, nextMonth)?.amount ?? 0 };
  const recent = db
    .prepare("SELECT date, amount, merchant FROM transactions WHERE external_id LIKE 'cpf:%' ORDER BY date DESC LIMIT 6")
    .all() as { date: string; amount: number; merchant: string }[];
  return { settings: s, next, recent, ceiling: owCeiling(Number(thisMonth.slice(0, 4))) };
}
