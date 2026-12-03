import {
  Award,
  Banknote,
  Briefcase,
  Building2,
  Circle,
  CirclePlus,
  Clapperboard,
  CreditCard,
  FileSpreadsheet,
  FileText,
  Gift,
  HeartPulse,
  House,
  Landmark,
  Mail,
  Percent,
  PiggyBank,
  Plane,
  Receipt,
  Repeat,
  Scale,
  Shield,
  ShoppingBag,
  ShoppingCart,
  Sparkles,
  Train,
  TrendingUp,
  Utensils,
  Wallet,
  Wifi,
  Zap,
  Hand,
  Settings2,
  type LucideIcon,
} from "lucide-react";
import { cx } from "./ui";

export const CATEGORY_ICONS: Record<string, LucideIcon> = {
  briefcase: Briefcase,
  award: Award,
  percent: Percent,
  "plus-circle": CirclePlus,
  home: House,
  zap: Zap,
  wifi: Wifi,
  shield: Shield,
  repeat: Repeat,
  "shopping-cart": ShoppingCart,
  utensils: Utensils,
  train: Train,
  "heart-pulse": HeartPulse,
  "shopping-bag": ShoppingBag,
  clapperboard: Clapperboard,
  plane: Plane,
  sparkles: Sparkles,
  gift: Gift,
  receipt: Receipt,
  circle: Circle,
  banknote: Banknote,
  "piggy-bank": PiggyBank,
};

export function CategoryIcon({ icon, className, tone = "neutral" }: { icon?: string | null; className?: string; tone?: "neutral" | "pos" | "warn" | "neg" }) {
  const I = (icon && CATEGORY_ICONS[icon]) || Circle;
  return (
    <span
      className={cx(
        "grid size-8 shrink-0 place-items-center rounded-lg",
        tone === "neutral" && "bg-surface-3 text-muted",
        tone === "pos" && "bg-pos/12 text-pos-fg",
        tone === "warn" && "bg-warn/15 text-warn-fg",
        tone === "neg" && "bg-neg/12 text-neg-fg",
        className,
      )}
    >
      <I className="size-4" aria-hidden />
    </span>
  );
}

export const ACCOUNT_ICONS: Record<string, LucideIcon> = {
  checking: Landmark,
  savings: PiggyBank,
  brokerage: TrendingUp,
  retirement: Building2,
  cash: Wallet,
  credit_card: CreditCard,
  loan: Scale,
  property: House,
  fixed_income: Landmark,
  other: Circle,
};

export const SOURCE_META: Record<string, { icon: LucideIcon; label: string }> = {
  manual: { icon: Hand, label: "Manual" },
  email: { icon: Mail, label: "Email auto" },
  csv: { icon: FileSpreadsheet, label: "CSV import" },
  statement: { icon: FileText, label: "Statement" },
  system: { icon: Settings2, label: "System" },
};
