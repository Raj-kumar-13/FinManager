import { z } from "zod";
import { db } from "../db.js";
import { HttpError } from "./inbox.js";
import { closingDay, statementDate } from "./cards.js";
import { today } from "./ledger.js";

/**
 * Credit-card cashback tracking. Each card can carry a rules document (accounts.rewards, JSON):
 * a reward period (statement cycle / calendar quarter / calendar month), a base rate, bonus
 * rules by category (a parent category includes its subcategories) or merchant keyword, caps,
 * excluded categories and minimum-spend conditions (per period, or in every calendar month of
 * the period — e.g. quarterly cards that need a minimum spend each month).
 *
 * Spending = `expense` transactions on the card (refunds — positive expenses — reduce it).
 * Payments and other transfers never count. Amounts are in the card's currency.
 */

const zCentsOpt = z.number().int().nonnegative().safe().nullish();
const zRate = z.number().min(0).max(1);
const zIds = z.array(z.number().int().positive()).max(200).transform((ids) => [...new Set(ids)]);

export const rewardRulesSchema = z.object({
  period: z.enum(["cycle", "quarter", "month"]),
  /** Quarterly cards: the month a quarter starts in (1 = Jan/Apr/Jul/Oct, 2 = Feb/May/Aug/Nov, …). */
  quarterStartMonth: z.number().int().min(1).max(12).default(1),
  baseRate: zRate.default(0),
  bonus: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        categoryIds: zIds.default([]),
        merchantKeywords: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
        /** "any": category OR merchant keyword. "all": both (e.g. Food & Dining bought via "grabfood"). */
        match: z.enum(["any", "all"]).default("any"),
        rate: zRate,
        capPerPeriod: zCentsOpt,
      }),
    )
    .max(20)
    .default([]),
  capPerPeriod: zCentsOpt,
  /**
   * Spend tiers (UOB One style): reach `minMonthly` in every month of the period (each calendar month
   * of a quarter) to earn `rate` on eligible spend, capped at `cap` per period. Highest tier met wins;
   * none met = no cashback. Empty = a flat `baseRate`.
   */
  tiers: z
    .array(z.object({ minMonthly: z.number().int().nonnegative().safe(), rate: zRate, cap: zCentsOpt }))
    .max(6)
    .default([])
    .transform((t) => [...t].sort((a, b) => a.minMonthly - b.minMonthly)),
  /** "instead": bonus spend earns the bonus rate rather than the base. "extra": bonus is added on top of the base. */
  bonusMode: z.enum(["instead", "extra"]).default("instead"),
  minSpend: z.object({ amount: z.number().int().positive().safe(), per: z.enum(["period", "month"]) }).nullish(),
  /** Minimum number of purchases per calendar month (per period for cycle/month periods). */
  minTransactions: z.number().int().positive().max(1000).nullish(),
  /** "all" (default): nothing is earned unless the minimum is met. "bonus": only bonus rates need it. */
  minSpendGates: z.enum(["all", "bonus"]).default("all"),
  excludeCategoryIds: zIds.default([]),
  note: z.string().trim().max(300).default(""),
});
export type RewardRules = z.infer<typeof rewardRulesSchema>;

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthStart = (y: number, m: number) => {
  while (m < 1) (m += 12), y--;
  while (m > 12) (m -= 12), y++;
  return { y, m, from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDay(y, m))}` };
};
const shortD = (d: string) => `${Number(d.slice(8))} ${MON[Number(d.slice(5, 7)) - 1]}`;

export interface Period {
  key: string;
  label: string;
  from: string; // inclusive
  to: string; // inclusive
}

/** The reward period containing `ref`, or `back` periods before it. */
export function periodFor(kind: RewardRules["period"], statementDay: number | null, ref: string, back = 0, quarterStartMonth = 1): Period {
  const [y, m] = ref.split("-").map(Number);
  if (kind === "cycle" && statementDay) {
    // A cycle runs from the day after one statement closes up to and including the next close
    // (same convention as cards.ts). `ref` on a closing day belongs to the cycle that closes.
    const last = statementDate(statementDay, ref);
    const openEnd = last === ref ? ref : statementDate(statementDay, addDays(last, 40));
    const end = statementDate(statementDay, openEnd, back);
    const start = addDays(statementDate(statementDay, openEnd, back + 1), 1);
    return { key: `cycle:${end}`, label: `${shortD(start)} → ${shortD(end)}`, from: start, to: end };
  }
  if (kind === "quarter") {
    const off = (((quarterStartMonth - 1) % 3) + 3) % 3; // 0 = calendar quarters
    const q0 = Math.floor((m - 1 - off) / 3) * 3 + 1 + off - back * 3;
    const a = monthStart(y, q0);
    const b = monthStart(y, q0 + 2);
    const span = `${MON[a.m - 1]}–${MON[b.m - 1]}`;
    if (off === 0) {
      const q = Math.floor((a.m - 1) / 3) + 1;
      return { key: `quarter:${a.y}-Q${q}`, label: `Q${q} ${a.y} · ${span}`, from: a.from, to: b.to };
    }
    return { key: `quarter:${a.from.slice(0, 7)}`, label: `${span} ${b.y}`, from: a.from, to: b.to };
  }
  const a = monthStart(y, m - back);
  return { key: `month:${a.from.slice(0, 7)}`, label: `${MON[a.m - 1]} ${a.y}`, from: a.from, to: a.to };
}

/** Calendar months overlapping a period (used for per-month minimum spend). */
function monthsOf(p: Period) {
  const out: { label: string; from: string; to: string }[] = [];
  let [y, m] = p.from.split("-").map(Number);
  for (;;) {
    const s = monthStart(y, m);
    if (s.from > p.to) break;
    out.push({ label: MON[s.m - 1], from: s.from < p.from ? p.from : s.from, to: s.to > p.to ? p.to : s.to });
    m++;
  }
  return out;
}

export interface Tx {
  date: string;
  amount: number;
  category_id: number | null;
  merchant: string;
}
export interface RuleResult {
  name: string;
  rate: number;
  spend: number;
  earned: number; // after this rule's cap
  uncapped: number;
  cap: number | null;
  base: boolean;
}
export interface MinCheck {
  label: string;
  from: string;
  to: string;
  spend: number;
  count: number;
  required: number;
  requiredCount: number | null;
  status: "met" | "missed" | "pending";
}
export interface PeriodResult extends Period {
  open: boolean;
  spend: number; // eligible spend
  excluded: number;
  count: number;
  rules: RuleResult[];
  potential: number; // cashback if minimum-spend conditions are met (after caps)
  cashback: number; // what the period earns given the conditions (pending checks count as met)
  cap: number | null;
  capped: boolean;
  minSpend: null | { per: "period" | "month"; amount: number; minTransactions: number | null; met: boolean | null; checks: MinCheck[] };
  /** Spend tiers: which one this period is on (null = none), and each tier's status. */
  tier: null | { index: number | null; tiers: { minMonthly: number; rate: number; cap: number | null; status: "met" | "missed" | "pending" }[] };
  daysLeft: number | null;
  projected: number | null; // open period: cashback at the current pace
  projectedSpend: number | null;
}

/** Expand category ids to include subcategories of any parent in the list. */
export function expandCategories(ids: number[]) {
  if (!ids.length) return new Set<number>();
  const ph = ids.map(() => "?").join(",");
  const rows = db.prepare(`SELECT id FROM categories WHERE id IN (${ph}) OR parent_id IN (${ph})`).all(...ids, ...ids) as { id: number }[];
  return new Set([...ids, ...rows.map((r) => r.id)]);
}

interface Compiled {
  rules: RewardRules;
  bonus: { name: string; rate: number; cap: number | null; cats: Set<number>; kws: string[]; all: boolean }[];
  excluded: Set<number>;
}
export function compile(rules: RewardRules): Compiled {
  return {
    rules,
    bonus: rules.bonus.map((b) => ({ name: b.name, rate: b.rate, cap: b.capPerPeriod ?? null, cats: expandCategories(b.categoryIds), kws: b.merchantKeywords.map((k) => k.toLowerCase()), all: b.match === "all" && b.categoryIds.length > 0 && b.merchantKeywords.length > 0 })),
    excluded: expandCategories(rules.excludeCategoryIds),
  };
}

/** Index of the bonus rule a transaction falls under (first match wins), -1 = base rate, null = excluded. */
function classify(c: Compiled, t: Tx): number | null {
  if (t.category_id != null && c.excluded.has(t.category_id)) return null;
  const m = t.merchant.toLowerCase();
  const i = c.bonus.findIndex((b) => {
    const cat = t.category_id != null && b.cats.has(t.category_id);
    const kw = b.kws.some((k) => m.includes(k));
    return b.all ? cat && kw : cat || kw;
  });
  return i;
}

/** Cashback from per-bucket spend (bonus rules then base), with caps. */
function earn(c: Compiled, spend: number[], baseSpend: number, bonusAllowed: boolean, baseRate = c.rules.baseRate, baseCap: number | null = null) {
  const extra = c.rules.bonusMode === "extra";
  const rules: RuleResult[] = c.bonus.map((b, i) => {
    const s = Math.max(0, spend[i]);
    // Without the bonus (minimum missed) this spend earns the base rate instead ("instead" mode), or nothing extra.
    const rate = bonusAllowed ? b.rate : extra ? 0 : baseRate;
    const uncapped = Math.round(s * rate);
    return { name: b.name, rate, spend: s, uncapped, earned: bonusAllowed && b.cap != null ? Math.min(uncapped, b.cap) : uncapped, cap: b.cap, base: false };
  });
  // "extra": base cashback is earned on all eligible spend, bonus categories included.
  const bs = Math.max(0, baseSpend + (extra ? spend.reduce((a, x) => a + Math.max(0, x), 0) : 0));
  const baseUncapped = Math.round(bs * baseRate);
  rules.push({
    name: !c.bonus.length ? "All eligible spend" : extra ? "Base cashback (all spend)" : "Everything else",
    rate: baseRate,
    spend: bs,
    uncapped: baseUncapped,
    earned: baseCap != null ? Math.min(baseUncapped, baseCap) : baseUncapped,
    cap: baseCap,
    base: true,
  });
  const sum = rules.reduce((a, r) => a + r.earned, 0);
  const cap = c.rules.capPerPeriod ?? null;
  return { rules, total: cap != null ? Math.min(sum, cap) : sum, capped: cap != null && sum >= cap && sum > 0 };
}

export function computePeriod(c: Compiled, p: Period, txs: Tx[], ref: string): PeriodResult {
  const open = p.to >= ref;
  const inP = txs.filter((t) => t.date >= p.from && t.date <= p.to);
  const spend = c.bonus.map(() => 0);
  let base = 0;
  let excluded = 0;
  let count = 0;
  for (const t of inP) {
    const k = classify(c, t);
    if (k === null) {
      excluded -= t.amount;
      continue;
    }
    if (t.amount < 0) count++;
    if (k >= 0) spend[k] -= t.amount;
    else base -= t.amount;
  }
  const eligible = Math.max(0, spend.reduce((a, s) => a + s, 0) + base);

  // Minimum-spend checks: each calendar month for per-month minimums on quarterly periods; otherwise the whole period.
  const r = c.rules;
  let minSpend: PeriodResult["minSpend"] = null;
  if (r.minSpend || r.minTransactions) {
    const per = r.minSpend?.per ?? "month";
    const windows = per === "month" && r.period === "quarter" ? monthsOf(p) : [{ label: p.label, from: p.from, to: p.to }];
    const checks: MinCheck[] = windows.map((w) => {
      let s = 0;
      let n = 0;
      for (const t of inP) {
        if (t.date < w.from || t.date > w.to || classify(c, t) === null) continue;
        s -= t.amount;
        if (t.amount < 0) n++;
      }
      const required = r.minSpend?.amount ?? 0;
      const requiredCount = r.minTransactions ?? null;
      const ok = s >= required && (requiredCount == null || n >= requiredCount);
      return { label: w.label, from: w.from, to: w.to, spend: Math.max(0, s), count: n, required, requiredCount, status: ok ? "met" : w.to >= ref ? "pending" : "missed" };
    });
    const met = checks.some((x) => x.status === "missed") ? false : checks.every((x) => x.status === "met") ? true : null;
    minSpend = { per, amount: r.minSpend?.amount ?? 0, minTransactions: r.minTransactions ?? null, met, checks };
  }

  // Spend tiers: per month of the period (whole period for cycle/month cards).
  let tier: PeriodResult["tier"] = null;
  let tierRate = r.baseRate;
  let tierCap: number | null = null;
  let noTier = false;
  if (r.tiers.length) {
    const windows = r.period === "quarter" ? monthsOf(p) : [{ label: p.label, from: p.from, to: p.to }];
    const sums = windows.map((w) => {
      let sw = 0;
      let n = 0;
      for (const t of inP) {
        if (t.date < w.from || t.date > w.to || classify(c, t) === null) continue;
        sw -= t.amount;
        if (t.amount < 0) n++;
      }
      return { ...w, spend: Math.max(0, sw), count: n, ended: w.to < ref };
    });
    const minN = r.minTransactions ?? 0;
    const statusOf = (min: number) => {
      const st = sums.map((w) => (w.spend >= min && w.count >= minN ? "met" : w.ended ? "missed" : "pending"));
      return st.includes("missed") ? "missed" : st.every((x) => x === "met") ? "met" : "pending";
    };
    const tiers = r.tiers.map((t) => ({ ...t, cap: t.cap ?? null, status: statusOf(t.minMonthly) as "met" | "missed" | "pending" }));
    // Closed periods: highest tier met. Open: highest tier still reachable that every finished month met
    // (in progress counts, like other minimums) — but only if the months so far are on track for it.
    let index: number | null = null;
    tiers.forEach((t, i) => {
      if (t.status === "met" || (open && t.status === "pending" && sums.every((w) => !w.ended || (w.spend >= t.minMonthly && w.count >= minN)))) index = i;
    });
    // No tier → nothing earned; "potential" shows what the first tier would pay.
    if (index === null) noTier = true;
    ({ rate: tierRate, cap: tierCap } = tiers[index ?? 0]);
    tier = { index, tiers };
    // Month-by-month checks against the tier being earned (or the first tier if none).
    const target = tiers[index ?? 0];
    const checks: MinCheck[] = sums.map((w) => ({
      label: w.label,
      from: w.from,
      to: w.to,
      spend: w.spend,
      count: w.count,
      required: target.minMonthly,
      requiredCount: r.minTransactions ?? null,
      status: w.spend >= target.minMonthly && w.count >= minN ? "met" : w.ended ? "missed" : "pending",
    }));
    const met = checks.some((x) => x.status === "missed") ? false : checks.every((x) => x.status === "met") ? true : null;
    minSpend = { per: r.period === "quarter" ? "month" : "period", amount: target.minMonthly, minTransactions: r.minTransactions ?? null, met, checks };
  }

  const full = earn(c, spend, base, true, tierRate, tierCap);
  const gated = noTier || (!r.tiers.length && minSpend?.met === false);
  const actual = gated ? (!noTier && r.minSpendGates === "bonus" ? earn(c, spend, base, false) : { ...full, total: 0 }) : full;

  let projected: number | null = null;
  let projectedSpend: number | null = null;
  let daysLeft: number | null = null;
  if (open) {
    const total = daysBetween(p.from, p.to) + 1;
    const elapsed = Math.min(total, Math.max(1, daysBetween(p.from, ref) + 1));
    daysLeft = Math.max(0, daysBetween(ref, p.to));
    const f = total / elapsed;
    projectedSpend = Math.round(eligible * f);
    // Already-missed minimums stay missed; otherwise assume the pace holds.
    projected = gated && (noTier || r.minSpendGates === "all") ? 0 : earn(c, spend.map((s) => s * f), base * f, !gated, tierRate, tierCap).total;
  }

  return {
    ...p,
    open,
    spend: eligible,
    excluded: Math.max(0, excluded),
    count,
    rules: actual.rules,
    potential: full.total,
    cashback: actual.total,
    cap: r.capPerPeriod ?? null,
    capped: actual.capped,
    minSpend,
    tier,
    daysLeft,
    projected,
    projectedSpend,
  };
}

interface CardRow {
  id: number;
  name: string;
  currency: string;
  type: string;
  statement_day: number | null;
  rewards: string | null;
}

export function parseRules(json: string | null): RewardRules | null {
  if (!json) return null;
  try {
    const r = rewardRulesSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export function cardCashback(card: CardRow, ref = today()) {
  const rules = parseRules(card.rewards);
  const base = { cardId: card.id, name: card.name, currency: card.currency, rules, period: rules?.period ?? null, cycleFallback: rules?.period === "cycle" && !card.statement_day };
  if (!rules) return { ...base, current: null, history: [] as PeriodResult[], ytd: 0, ytdSpend: 0 };

  const c = compile(rules);
  // statement_day is the day a new cycle starts; periods work on the closing day.
  const close = card.statement_day ? closingDay(card.statement_day) : null;
  const current = periodFor(rules.period, close, ref, 0, rules.quarterStartMonth);
  const yearStart = `${ref.slice(0, 4)}-01-01`;
  const periods: Period[] = [current];
  for (let k = 1; k <= 24; k++) {
    const p = periodFor(rules.period, close, ref, k, rules.quarterStartMonth);
    if (k > 4 && p.to < yearStart) break;
    periods.push(p);
  }
  const from = periods[periods.length - 1].from;
  const txs = db
    .prepare("SELECT date, amount, category_id, merchant FROM transactions WHERE account_id = ? AND kind = 'expense' AND date BETWEEN ? AND ? ORDER BY date")
    .all(card.id, from, current.to) as Tx[];
  const results = periods.map((p) => computePeriod(c, p, txs, ref));
  // Year to date: periods whose reward lands this year (they end this year), the open one so far included.
  const thisYear = results.filter((p) => p.to >= yearStart);
  return {
    ...base,
    current: results[0],
    history: results.slice(1, 5),
    ytd: thisYear.reduce((a, p) => a + p.cashback, 0),
    ytdSpend: thisYear.reduce((a, p) => a + p.spend, 0),
  };
}
export type CardCashback = ReturnType<typeof cardCashback>;

const cardQuery = "SELECT id, name, currency, type, statement_day, rewards FROM accounts WHERE type = 'credit_card'";

export function cashbackFor(id: number, ref = today()) {
  const card = db.prepare(`${cardQuery} AND id = ?`).get(id) as CardRow | undefined;
  if (!card) throw new HttpError(404, "Credit card not found");
  return cardCashback(card, ref);
}

export function allCashback(ref = today()) {
  return (db.prepare(`${cardQuery} AND archived = 0 ORDER BY sort, id`).all() as CardRow[]).map((c) => cardCashback(c, ref));
}

export function saveRewards(id: number, rules: RewardRules | null) {
  const card = db.prepare(`${cardQuery} AND id = ?`).get(id) as CardRow | undefined;
  if (!card) throw new HttpError(404, "Credit card not found");
  db.prepare("UPDATE accounts SET rewards = ? WHERE id = ?").run(rules ? JSON.stringify(rules) : null, id);
}
