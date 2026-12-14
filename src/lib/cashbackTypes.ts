// Credit-card cashback — mirrors server/services/cashback.ts. Money in integer cents (card currency).

export type RewardPeriod = "cycle" | "quarter" | "month";

export interface BonusRule {
  name: string;
  categoryIds: number[]; // a parent category includes its subcategories
  merchantKeywords: string[];
  /** "any": category OR merchant keyword; "all": both must match. */
  match: "any" | "all";
  rate: number; // fraction, 0.05 = 5%
  capPerPeriod?: number | null;
}

export interface RewardRules {
  period: RewardPeriod;
  /** Quarterly cards: month a quarter starts in (1 = Jan/Apr/Jul/Oct, 2 = Feb/May/Aug/Nov, 3 = Mar/Jun/Sep/Dec). */
  quarterStartMonth: number;
  baseRate: number;
  bonus: BonusRule[];
  capPerPeriod?: number | null;
  /** Spend tiers: reach minMonthly in every month of the period for `rate`, capped at `cap` per period. */
  tiers: { minMonthly: number; rate: number; cap?: number | null }[];
  /** "extra": bonus rate is added on top of the base; "instead": replaces it. */
  bonusMode: "instead" | "extra";
  /** With tiers: minimum purchases per calendar month. */
  minTransactions?: number | null;
  excludeCategoryIds: number[];
  note: string;
}

export interface RuleResult {
  name: string;
  rate: number;
  spend: number;
  earned: number;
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

export interface CashbackPeriod {
  key: string;
  label: string;
  from: string;
  to: string;
  open: boolean;
  spend: number;
  excluded: number;
  count: number;
  rules: RuleResult[];
  potential: number;
  cashback: number;
  cap: number | null;
  capped: boolean;
  minSpend: null | { per: "period" | "month"; amount: number; minTransactions: number | null; met: boolean | null; checks: MinCheck[] };
  tier: null | { index: number | null; tiers: { minMonthly: number; rate: number; cap: number | null; status: "met" | "missed" | "pending" }[] };
  daysLeft: number | null;
  projected: number | null;
  projectedSpend: number | null;
  /** Actually credited for this period (cashback-category income in the following period); null = not credited yet. */
  received: number | null;
  receivedBy: { name: string; amount: number }[];
}

export interface CardCashback {
  cardId: number;
  name: string;
  currency: string;
  rules: RewardRules | null;
  period: RewardPeriod | null;
  /** Rules say "statement cycle" but the card has no statement day → calendar months are used. */
  cycleFallback: boolean;
  current: CashbackPeriod | null;
  history: CashbackPeriod[]; // newest first, up to 4 closed periods
  ytd: number;
  ytdSpend: number;
  /** Cashback actually credited to the card this calendar year. */
  ytdReceived: number;
}
