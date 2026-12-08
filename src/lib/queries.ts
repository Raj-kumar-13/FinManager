import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "./api";
import type { CardSummary, Placement, AnalyticsCategory, AnalyticsMonth, PerfDay, Account, Category, Dashboard, InboxItem, Meta, NetWorthPoint, Portfolio, Rule, Settings, Trade, Transaction } from "./api";

export const useMeta = () => useQuery({ queryKey: ["meta"], queryFn: () => api<Meta>("/meta"), refetchInterval: 60_000 });
export const useDashboard = (month: string) =>
  useQuery({ queryKey: ["dashboard", month], queryFn: () => api<Dashboard>(`/dashboard?month=${month}`), placeholderData: keepPreviousData });
export const useAccounts = () => useQuery({ queryKey: ["accounts"], queryFn: () => api<Account[]>("/accounts") });
export const useCategories = () => useQuery({ queryKey: ["categories"], queryFn: () => api<Category[]>("/categories"), staleTime: 60_000 });
export const usePortfolio = () => useQuery({ queryKey: ["portfolio"], queryFn: () => api<Portfolio>("/portfolio") });
export const useTrades = (symbol?: string) => useQuery({ queryKey: ["trades", symbol], queryFn: () => api<Trade[]>(`/trades${symbol ? `?symbol=${encodeURIComponent(symbol)}` : ""}`) });
export const useNetWorth = () => useQuery({ queryKey: ["networth"], queryFn: () => api<{ daily: NetWorthPoint[]; monthly: NetWorthPoint[] }>("/networth/history") });
export const useInbox = (status = "pending") => useQuery({ queryKey: ["inbox", status], queryFn: () => api<InboxItem[]>(`/inbox?status=${status}`) });
export const useRules = () => useQuery({ queryKey: ["rules"], queryFn: () => api<Rule[]>("/rules") });
export const useSettings = () => useQuery({ queryKey: ["settings"], queryFn: () => api<Settings>("/settings") });

export function useTransactions(params: Record<string, string | number | undefined | null>, enabled = true) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "") as [string, string][]).toString();
  return useQuery({ queryKey: ["transactions", qs], queryFn: () => api<Transaction[]>(`/transactions?${qs}`), placeholderData: keepPreviousData, enabled });
}

/**
 * Wraps a write: shows errors as toasts and refreshes everything afterwards.
 * Single-user app with small data — invalidating all queries is simpler and always correct.
 */
export function useAction<TArgs, TResult = unknown>(fn: (args: TArgs) => Promise<TResult>, opts: { success?: string | ((r: TResult, a: TArgs) => string | undefined) } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, a) => {
      qc.invalidateQueries();
      const msg = typeof opts.success === "function" ? opts.success(r, a) : opts.success;
      if (msg) toast.success(msg);
    },
    onError: (e) => toast.error((e as Error).message),
  });
}

/**
 * Monthly income/spending by category — everyday cash flow, or one account's when `accountId` is given.
 * `day` counts only days 1–day of each month (for "same point last month" comparisons).
 */
export const useAnalytics = (accountId?: number, day?: number, enabled = true) =>
  useQuery({
    queryKey: ["analytics", accountId ?? "all", day ?? "full"],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (accountId) qs.set("accountId", String(accountId));
      if (day) qs.set("day", String(day));
      const s = qs.toString();
      return api<{ months: AnalyticsMonth[]; categories: AnalyticsCategory[]; balances?: { month: string; balance: number }[]; firstMonth?: string | null }>(`/analytics/monthly${s ? `?${s}` : ""}`);
    },
    placeholderData: keepPreviousData,
    enabled,
  });
export const useCards = () => useQuery({ queryKey: ["cards"], queryFn: () => api<CardSummary[]>("/cards") });
export const usePlacements = () => useQuery({ queryKey: ["placements"], queryFn: () => api<Placement[]>("/placements") });
export const usePerformance = () => useQuery({ queryKey: ["performance"], queryFn: () => api<{ days: PerfDay[]; rebuiltAt: string | null }>("/portfolio/performance") });
