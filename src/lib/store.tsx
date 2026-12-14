import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { localToday } from "./format";

type Theme = "dark" | "light" | "system";

export interface QuickAddPreset {
  tab?: "expense" | "income" | "transfer" | "trade";
  symbol?: string;
  accountId?: number;
  toAccountId?: number;
  /** Prefilled amount in cents (e.g. a credit-card statement balance). */
  amount?: number;
  note?: string;
  tradeType?: "buy" | "sell" | "dividend";
  /** Prefilled date (e.g. a day clicked in Cash flow). */
  date?: string;
}

interface UI {
  theme: Theme;
  setTheme: (t: Theme) => void;
  privacy: boolean;
  togglePrivacy: () => void;
  month: string;
  setMonth: (m: string) => void;
  quickAdd: QuickAddPreset | null;
  openQuickAdd: (p?: QuickAddPreset) => void;
  closeQuickAdd: () => void;
  aiOpen: boolean;
  setAiOpen: (v: boolean) => void;
  paletteOpen: boolean;
  setPaletteOpen: (v: boolean) => void;
}

const Ctx = createContext<UI | null>(null);

function applyTheme(t: Theme) {
  const resolved = t === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : t;
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolved === "light" ? "#F5F7FB" : "#0B0F17");
}

export function UIProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => (localStorage.getItem("fm.theme") as Theme) || "dark");
  const [privacy, setPrivacy] = useState(() => localStorage.getItem("fm.privacy") === "1");
  const [month, setMonth] = useState(() => sessionStorage.getItem("fm.month") || localToday().slice(0, 7));
  const [quickAdd, setQuickAdd] = useState<QuickAddPreset | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: light)");
    const on = () => applyTheme("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [theme]);
  useEffect(() => {
    document.documentElement.classList.toggle("privacy", privacy);
    localStorage.setItem("fm.privacy", privacy ? "1" : "0");
  }, [privacy]);
  useEffect(() => sessionStorage.setItem("fm.month", month), [month]);

  const setTheme = useCallback((t: Theme) => {
    localStorage.setItem("fm.theme", t);
    setThemeState(t);
  }, []);
  const togglePrivacy = useCallback(() => setPrivacy((p) => !p), []);
  const openQuickAdd = useCallback((p: QuickAddPreset = {}) => setQuickAdd(p), []);
  const closeQuickAdd = useCallback(() => setQuickAdd(null), []);

  const value = useMemo(
    () => ({ theme, setTheme, privacy, togglePrivacy, month, setMonth, quickAdd, openQuickAdd, closeQuickAdd, aiOpen, setAiOpen, paletteOpen, setPaletteOpen }),
    [theme, setTheme, privacy, togglePrivacy, month, quickAdd, openQuickAdd, closeQuickAdd, aiOpen, paletteOpen],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUI() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useUI outside UIProvider");
  return v;
}
