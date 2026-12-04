import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { clsx } from "clsx";
import { ArrowDownRight, ArrowUpRight, LoaderCircle, Minus, X } from "lucide-react";
import { money, moneyX, pct } from "@/lib/format";

export const cx = clsx;

// ── Surfaces ──────────────────────────────────────────────────────────────
export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cx("min-w-0 rounded-2xl border border-border bg-surface shadow-card", className)} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, action, icon }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-[13px] font-semibold tracking-wide text-muted uppercase">
          {icon}
          {title}
        </h2>
        {subtitle && <p className="mt-0.5 text-xs text-subtle">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

// ── Money & deltas ────────────────────────────────────────────────────────
/** Every monetary figure goes through this so privacy-blur & tabular digits are guaranteed. */
export function Money({
  cents,
  currency,
  compact,
  sign,
  tone,
  className,
  decimals,
  explicit,
}: {
  cents: number | null | undefined;
  currency?: string;
  /** Always show which currency ("S$", "US$") instead of a bare "$". */
  explicit?: boolean;
  compact?: boolean;
  sign?: boolean;
  tone?: "auto" | "pos" | "neg" | "muted";
  className?: string;
  decimals?: number;
}) {
  const t = tone === "auto" ? ((cents ?? 0) > 0 ? "pos" : (cents ?? 0) < 0 ? "neg" : undefined) : tone;
  return (
    <span data-private className={cx("num whitespace-nowrap", t === "pos" && "text-pos-fg", t === "neg" && "text-neg-fg", t === "muted" && "text-muted", className)}>
      {(explicit ? moneyX : money)(cents, { currency, compact, sign, decimals })}
    </span>
  );
}

/** Change badge — direction is shown by arrow + sign, never by color alone. */
export function DeltaBadge({ value, prev, kind = "pct", invert, suffix }: { value: number | null; prev: number | null; kind?: "pct" | "pts"; invert?: boolean; suffix?: string }) {
  if (value == null || prev == null) return <span className="text-xs text-subtle">—</span>;
  let d: number;
  let label: string;
  if (kind === "pts") {
    d = value - prev;
    label = `${d > 0 ? "+" : d < 0 ? "−" : ""}${Math.abs(d * 100).toFixed(1)} pts`;
  } else {
    d = prev === 0 ? 0 : (value - prev) / Math.abs(prev);
    label = pct(d, { sign: true });
  }
  const good = invert ? d < 0 : d > 0;
  const flat = Math.abs(d) < 0.0005;
  const Icon = flat ? Minus : d > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cx(
        "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium num",
        flat ? "bg-surface-3 text-muted" : good ? "bg-pos/12 text-pos-fg" : "bg-neg/12 text-neg-fg",
      )}
    >
      <Icon className="size-3" aria-hidden />
      {label}
      {suffix && <span className="ml-0.5 font-sans font-normal opacity-70">{suffix}</span>}
    </span>
  );
}

// ── Buttons ───────────────────────────────────────────────────────────────
type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "success";
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: "sm" | "md" | "icon" | "lg"; loading?: boolean }>(
  function Button({ variant = "secondary", size = "md", loading, className, children, disabled, ...rest }, ref) {
    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        className={cx(
          "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors select-none disabled:pointer-events-none disabled:opacity-50",
          size === "sm" && "h-7 px-2.5 text-xs",
          size === "md" && "h-9 px-3.5 text-sm",
          size === "lg" && "h-11 px-5 text-sm",
          size === "icon" && "size-9",
          variant === "primary" && "bg-accent text-white shadow-sm hover:brightness-110 active:brightness-95",
          variant === "secondary" && "border border-border bg-surface-2 text-fg hover:border-border-strong hover:bg-surface-3",
          variant === "ghost" && "text-muted hover:bg-surface-2 hover:text-fg",
          variant === "danger" && "bg-neg/10 text-neg-fg hover:bg-neg/20",
          variant === "success" && "bg-pos/12 text-pos-fg hover:bg-pos/20",
          className,
        )}
        {...rest}
      >
        {loading && <LoaderCircle className="size-4 animate-spin" />}
        {children}
      </button>
    );
  },
);

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-border-strong bg-surface-2 px-1.5 py-px font-mono text-[10px] text-muted">{children}</kbd>;
}

// ── Form controls ─────────────────────────────────────────────────────────
const field = "h-9 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm text-fg placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 transition";
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx(field, className)} {...rest} />;
});
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <select ref={ref} className={cx(field, "appearance-none bg-[length:16px] bg-[right_8px_center] bg-no-repeat pr-8", className)} style={{ backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")` }} {...rest}>
      {children}
    </select>
  );
});
export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx("block", className)}>
      <span className="mb-1.5 block text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-subtle">{hint}</span>}
    </label>
  );
}

export function Segmented<T extends string>({ value, onChange, options, size = "md", className }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; size?: "sm" | "md"; className?: string }) {
  return (
    <div role="tablist" className={cx("inline-flex rounded-lg border border-border bg-surface-2 p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button" // never submit an enclosing form
          role="tab"
          aria-selected={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            "rounded-md font-medium transition-colors",
            size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-3 py-1 text-xs",
            value === o.value ? "bg-surface text-fg shadow-sm ring-1 ring-border-strong" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Chip({ active, onClick, children, count, tone }: { active?: boolean; onClick?: () => void; children: ReactNode; count?: number; tone?: "warn" }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cx(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors",
        active ? "border-accent/60 bg-accent/15 text-accent-fg" : "border-border bg-surface-2 text-muted hover:text-fg hover:border-border-strong",
      )}
    >
      {children}
      {count != null && count > 0 && <span className={cx("num rounded-full px-1.5 text-[10px]", tone === "warn" ? "bg-warn/20 text-warn-fg" : "bg-surface-3")}>{count}</span>}
    </button>
  );
}

// ── Progress (budget) ─────────────────────────────────────────────────────
export function budgetTone(spent: number, budget: number): "ok" | "warn" | "over" | "none" {
  if (!budget) return "none";
  const r = spent / budget;
  return r >= 1 ? "over" : r >= 0.8 ? "warn" : "ok";
}
export function Progress({ value, max, pace, className }: { value: number; max: number; pace?: number; className?: string }) {
  const tone = budgetTone(value, max);
  const w = max ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className={cx("relative h-1.5 w-full overflow-hidden rounded-full bg-surface-3", className)} role="progressbar" aria-valuenow={Math.round(w)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cx("h-full rounded-full transition-[width] duration-500", tone === "over" ? "bg-neg" : tone === "warn" ? "bg-warn" : "bg-pos")} style={{ width: `${w}%` }} />
      {pace != null && pace > 0 && pace < 1 && <div className="absolute top-0 h-full w-0.5 bg-fg/40" style={{ left: `${pace * 100}%` }} title="Where you'd be at an even pace" />}
    </div>
  );
}

// ── Feedback ──────────────────────────────────────────────────────────────
export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("skeleton", className)} />;
}
export function EmptyState({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
      <div className="mb-3 grid size-11 place-items-center rounded-xl bg-surface-3 text-muted">{icon}</div>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children && <p className="mt-1 max-w-sm text-sm text-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function Badge({ children, tone = "neutral", className, title }: { children: ReactNode; tone?: "neutral" | "pos" | "neg" | "warn" | "accent"; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={cx(
        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium",
        tone === "neutral" && "bg-surface-3 text-muted",
        tone === "pos" && "bg-pos/12 text-pos-fg",
        tone === "neg" && "bg-neg/12 text-neg-fg",
        tone === "warn" && "bg-warn/15 text-warn-fg",
        tone === "accent" && "bg-accent/15 text-accent-fg",
        className,
      )}
    >
      {children}
    </span>
  );
}

// ── Modal & sheet (Radix Dialog: focus trap, Esc, aria) ───────────────────
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  wide,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px]" />
        <Dialog.Content
          className={cx(
            "fixed z-50 border border-border bg-surface shadow-2xl focus:outline-none",
            // bottom sheet on phones, centered dialog on larger screens
            "inset-x-0 bottom-0 max-h-[92dvh] overflow-y-auto rounded-t-2xl pb-safe animate-sheet",
            "sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-h-[85dvh] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:animate-pop",
            wide ? "sm:w-[min(760px,94vw)]" : "sm:w-[min(480px,94vw)]",
          )}
        >
          <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-border bg-surface/95 px-5 py-4 backdrop-blur">
            <div>
              <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
              {description ? <Dialog.Description className="mt-0.5 text-xs text-muted">{description}</Dialog.Description> : <Dialog.Description className="sr-only">{title}</Dialog.Description>}
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close" className="-mr-2 -mt-1">
                <X className="size-4" />
              </Button>
            </Dialog.Close>
          </div>
          <div className="p-5">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cx("size-4 animate-spin text-muted", className)} />;
}
