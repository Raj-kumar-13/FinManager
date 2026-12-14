import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, put } from "@/lib/api";
import { useAccounts, useAction } from "@/lib/queries";
import { money, monthLabel, parseMoneyInput, shortDate } from "@/lib/format";
import { Button, Field, Input, Money, Segmented, Select, Skeleton, cx } from "./ui";

interface CpfOverview {
  settings: { enabled: boolean; accountId: number | null; mode: "salary" | "fixed"; fixedAmount: number; day: number; since: string; asIncome: boolean; otherDeductions: number };
  next: { salaryMonth: string; date: string; salary: number; planned: number };
  recent: { date: string; amount: number; merchant: string }[];
  ceiling: number;
}

/** Same maths as the server: 37% of gross (≤ 55), gross derived from take-home, capped at the OW ceiling. */
/** Mirrors server/services/cpf.ts: CPF rounds the total to the dollar and the employee share down to the dollar. */
function fromTakeHome(takeHome: number, ceiling: number, otherDeductions = 0) {
  const net = takeHome + otherDeductions;
  const gross = net <= ceiling * 0.8 ? net / 0.8 : net + ceiling * 0.2;
  const wage = Math.min(gross, ceiling);
  const total = Math.round((0.37 * wage) / 100) * 100;
  const employee = Math.floor((0.2 * wage) / 100) * 100;
  return { gross: Math.round(gross), total, employee, employer: total - employee };
}

export function CpfSettings() {
  const q = useQuery({ queryKey: ["cpf"], queryFn: () => api<CpfOverview>("/cpf") });
  const accounts = (useAccounts().data ?? []).filter((a) => a.type === "retirement");
  const [s, setS] = useState<CpfOverview["settings"] | null>(null);
  const [fixed, setFixed] = useState("");
  const [deductions, setDeductions] = useState("");
  const [tryTakeHome, setTryTakeHome] = useState("");
  useEffect(() => {
    if (q.data && !s) {
      setS({ ...q.data.settings, accountId: q.data.settings.accountId ?? accounts[0]?.id ?? null });
      setFixed(q.data.settings.fixedAmount ? (q.data.settings.fixedAmount / 100).toFixed(2) : "");
      setDeductions(q.data.settings.otherDeductions ? (q.data.settings.otherDeductions / 100).toFixed(2) : "");
    }
  }, [q.data, s, accounts]);
  const save = useAction((v: CpfOverview["settings"]) => put<CpfOverview & { booked: number }>("/cpf", v), {
    success: (r) => (r.booked ? `Saved — booked ${r.booked} contribution${r.booked > 1 ? "s" : ""}` : "Saved"),
  });
  if (!q.data || !s) return <Skeleton className="h-40" />;
  const o = q.data;
  const calc = parseMoneyInput(tryTakeHome) ? fromTakeHome(parseMoneyInput(tryTakeHome)!, o.ceiling, parseMoneyInput(deductions) ?? 0) : null;
  const set = (patch: Partial<CpfOverview["settings"]>) => setS({ ...s, ...patch });

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Your employer pays CPF for each month's salary during the following month. Turn this on and FinManager credits your CPF account on that day automatically: you only record your
        take-home salary as usual.
      </p>
      <label className="flex items-center gap-3 text-sm">
        <button
          type="button"
          role="switch"
          aria-checked={s.enabled}
          onClick={() => set({ enabled: !s.enabled })}
          className={cx("relative h-6 w-11 shrink-0 rounded-full transition-colors", s.enabled ? "bg-pos" : "bg-surface-3")}
        >
          <span className={cx("absolute top-0.5 size-5 rounded-full bg-white shadow transition-all", s.enabled ? "left-[22px]" : "left-0.5")} />
        </button>
        Credit CPF automatically
      </label>
      {s.enabled && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="CPF account">
              <Select value={s.accountId ?? ""} onChange={(e) => set({ accountId: Number(e.target.value) || null })}>
                {!accounts.length && <option value="">Add a Retirement / CPF account first</option>}
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Credited on day" hint="of the following month">
              <Select value={s.day} onChange={(e) => set({ day: Number(e.target.value) })}>
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Start from salary month" hint="Earlier months aren't back-filled">
              <Input type="month" value={s.since} onChange={(e) => e.target.value && set({ since: e.target.value })} />
            </Field>
          </div>
          <div className="space-y-2">
            <Segmented
              value={s.mode}
              onChange={(mode) => set({ mode })}
              options={[
                { value: "salary", label: "Work it out from my take-home salary" },
                { value: "fixed", label: "Fixed amount" },
              ]}
            />
            {s.mode === "salary" ? (
              <p className="text-xs text-subtle">
                Uses the income you record under a <b>Salary</b> category each month: 37% of gross (20% you + 17% employer, age 55 and below), capped at the{" "}
                <span data-private>{money(o.ceiling, { decimals: 0 })}</span> monthly wage ceiling. Months with no salary get nothing. Bonuses aren't included. If you're over 55
                or it doesn't match your CPF statement, use a fixed amount.
              </p>
            ) : null}
            {s.mode === "salary" ? (
              <Field label="Other monthly deductions on your payslip" hint="CDAC / SINDA / MBMF / ECF etc. — added back to work out your gross pay" className="max-w-xs">
                <Input inputMode="decimal" value={deductions} onChange={(e) => setDeductions(e.target.value)} className="num" placeholder="e.g. 3.00" />
              </Field>
            ) : (
              <Field label="Total monthly contribution (you + employer)" className="max-w-xs">
                <Input inputMode="decimal" value={fixed} onChange={(e) => setFixed(e.target.value)} className="num" placeholder="e.g. 2960.00" />
              </Field>
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-muted">
            <input type="checkbox" checked={s.asIncome} onChange={(e) => set({ asIncome: e.target.checked })} className="size-4 accent-[var(--accent)]" />
            Also count contributions as income in Cash flow (off = they only grow your net worth)
          </label>

          <div className="grid gap-3 rounded-xl bg-surface-2 p-4 text-sm sm:grid-cols-2">
            <div>
              <div className="text-[11px] font-medium text-subtle uppercase">Next credit</div>
              <div className="mt-1">
                {o.next.planned ? (
                  <>
                    <Money cents={o.next.planned} className="font-semibold" /> on {shortDate(o.next.date)} for {monthLabel(o.next.salaryMonth, true)} salary
                  </>
                ) : (
                  <span className="text-muted">
                    {shortDate(o.next.date)}: {s.mode === "salary" ? `waiting for ${monthLabel(o.next.salaryMonth, true)} salary to be recorded` : "set an amount"}
                  </span>
                )}
              </div>
              {o.recent.length > 0 && (
                <ul className="mt-3 space-y-0.5 text-xs text-muted">
                  {o.recent.map((r) => (
                    <li key={r.date} className="flex justify-between gap-3">
                      <span>{shortDate(r.date)}</span>
                      <Money cents={r.amount} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <div className="text-[11px] font-medium text-subtle uppercase">Try a take-home amount</div>
              <Input inputMode="decimal" value={tryTakeHome} onChange={(e) => setTryTakeHome(e.target.value)} className="num mt-1" placeholder="e.g. 5200" />
              {calc && (
                <div className="mt-2 text-xs text-muted" data-private>
                  Gross ≈ {money(calc.gross, { decimals: 0 })} → CPF <b className="text-fg">{money(calc.total)}</b> ({money(calc.employee, { decimals: 0 })} you + {money(calc.employer, { decimals: 0 })}{" "}
                  employer)
                </div>
              )}
            </div>
          </div>
        </>
      )}
      <div className="flex justify-end">
        <Button
          variant="primary"
          loading={save.isPending}
          disabled={s.enabled && (!s.accountId || (s.mode === "fixed" && !parseMoneyInput(fixed)))}
          onClick={() => save.mutate({ ...s, fixedAmount: parseMoneyInput(fixed) ?? 0, otherDeductions: parseMoneyInput(deductions) ?? 0 })}
        >
          Save
        </Button>
      </div>
    </div>
  );
}
