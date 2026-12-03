import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowLeftRight, Bell, ChartLine, ChevronLeft, ChevronRight, Ellipsis, Eye, EyeOff, Inbox, Landmark, LayoutDashboard, LogOut, Moon, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Sparkles, Sun } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useUI } from "@/lib/store";
import { useMeta } from "@/lib/queries";
import { monthLabel, relTime, shiftMonth, localToday, setBaseCurrency } from "@/lib/format";
import { post } from "@/lib/api";
import { Button, Kbd, Spinner, cx } from "./ui";
import { QuickAdd } from "./QuickAdd";
import { CommandPalette } from "./CommandPalette";
import { AiDrawer } from "./AiDrawer";

export const NAV = [
  { to: "/", label: "Command Center", short: "Home", icon: LayoutDashboard, month: true, hotkey: "d" },
  { to: "/cashflow", label: "Cash flow", short: "Cash flow", icon: ArrowLeftRight, month: true, hotkey: "c" },
  { to: "/portfolio", label: "Portfolio", short: "Invest", icon: ChartLine, month: false, hotkey: "p" },
  { to: "/networth", label: "Net Worth & Accounts", short: "Accounts", icon: Landmark, month: false, hotkey: "n" },
  { to: "/inbox", label: "Inbox & Imports", short: "Inbox", icon: Inbox, month: false, hotkey: "i" },
] as const;

export async function signOut(qc: ReturnType<typeof useQueryClient>) {
  await post("/auth/logout").catch(() => {});
  qc.clear();
  // Remove cached API responses from the service worker so nothing lingers on this device.
  if ("caches" in window) await caches.delete("api").catch(() => {});
  window.location.href = "/login";
}

function useShortcuts() {
  const ui = useUI();
  const nav = useNavigate();
  const gPressed = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ui.setPaletteOpen(!ui.paletteOpen);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (t.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      const k = e.key.toLowerCase();
      if (Date.now() - gPressed.current < 800) {
        const item = NAV.find((n) => n.hotkey === k) ?? (k === "s" ? { to: "/settings" } : null);
        gPressed.current = 0;
        if (item) {
          e.preventDefault();
          nav(item.to);
        }
        return;
      }
      if (k === "g") gPressed.current = Date.now();
      else if (k === "n" || k === "+") (e.preventDefault(), ui.openQuickAdd({ tab: "expense" }));
      else if (k === "h") ui.togglePrivacy();
      else if (k === "/" || k === "?") (e.preventDefault(), ui.setPaletteOpen(true));
      else if (k === "a" && e.shiftKey) ui.setAiOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ui, nav]);
}

function MonthPicker() {
  const { month, setMonth } = useUI();
  const current = localToday().slice(0, 7);
  return (
    <div className="flex items-center rounded-lg border border-border bg-surface-2">
      <button className="grid size-8 place-items-center text-muted hover:text-fg" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">
        <ChevronLeft className="size-4" />
      </button>
      <button
        className="min-w-[84px] px-1 text-center text-[13px] font-medium"
        onClick={() => setMonth(current)}
        title={month === current ? "Current month" : "Jump to current month"}
      >
        {monthLabel(month)}
        {month !== current && <span className="ml-1 inline-block size-1.5 rounded-full bg-warn align-middle" aria-label="Not the current month" />}
      </button>
      <button
        className="grid size-8 place-items-center text-muted hover:text-fg disabled:opacity-30"
        onClick={() => setMonth(shiftMonth(month, 1))}
        disabled={month >= current}
        aria-label="Next month"
      >
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
}

function SyncPill() {
  const meta = useMeta();
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true),
      off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => (window.removeEventListener("online", on), window.removeEventListener("offline", off));
  }, []);
  const ok = online && !meta.isError;
  const text = ok ? `Live · prices ${relTime(meta.data?.pricesUpdatedAt)}` : "Offline · showing cached data";
  return (
    <span title={text} className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-surface-2 px-2.5 text-xs text-muted sm:px-3">
      <span className="relative flex size-2">
        {ok && <span className="absolute inline-flex size-full animate-ping rounded-full bg-pos opacity-40" />}
        <span className={cx("relative inline-flex size-2 rounded-full", ok ? "bg-pos" : "bg-subtle")} />
      </span>
      <span className="hidden lg:inline">{text}</span>
    </span>
  );
}

function IconBtn({ label, onClick, children, kbd, badge }: { label: string; onClick: () => void; children: ReactNode; kbd?: string; badge?: number }) {
  return (
    <button onClick={onClick} aria-label={label} title={kbd ? `${label} (${kbd})` : label} className="relative grid size-9 place-items-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-fg">
      {children}
      {!!badge && <span className="num absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-warn px-1 text-[10px] font-semibold text-black">{badge > 99 ? "99+" : badge}</span>}
    </button>
  );
}

export function AppShell() {
  useShortcuts();
  const ui = useUI();
  const meta = useMeta();
  const loc = useLocation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("fm.sidebar") === "1");
  const page = NAV.find((n) => (n.to === "/" ? loc.pathname === "/" : loc.pathname.startsWith(n.to)));
  const pending = meta.data?.inboxPending ?? 0;

  useEffect(() => {
    if (meta.data?.baseCurrency) setBaseCurrency(meta.data.baseCurrency);
  }, [meta.data?.baseCurrency]);
  useEffect(() => localStorage.setItem("fm.sidebar", collapsed ? "1" : "0"), [collapsed]);
  // PWA shortcut: /?quickadd=1
  useEffect(() => {
    if (params.get("quickadd")) {
      ui.openQuickAdd({ tab: "expense" });
      params.delete("quickadd");
      setParams(params, { replace: true });
    }
  }, [params, setParams, ui]);
  useEffect(() => {
    const title = page?.label ?? (loc.pathname.startsWith("/settings") ? "Settings" : "FinManager");
    document.title = pending ? `(${pending}) ${title} · FinManager` : `${title} · FinManager`;
  }, [page, loc.pathname, pending]);

  return (
    <div className="flex h-full">
      {/* ── Desktop sidebar ── */}
      <aside className={cx("hidden shrink-0 flex-col border-r border-border bg-surface/60 transition-[width] duration-200 md:flex", collapsed ? "w-[72px]" : "w-60")}>
        <div className={cx("flex h-14 items-center gap-2.5 px-4", collapsed && "justify-center px-0")}>
          <img src="/favicon.svg" alt="" className="size-7" />
          {!collapsed && <span className="text-[15px] font-semibold tracking-tight">FinManager</span>}
        </div>
        <div className={cx("px-3 pt-2 pb-3", collapsed && "px-2")}>
          <Button variant="primary" className={cx("w-full", collapsed && "px-0")} onClick={() => ui.openQuickAdd({ tab: "expense" })} title="Quick add (N)">
            <Plus className="size-4" />
            {!collapsed && (
              <>
                <span className="flex-1 text-left">Quick add</span>
                <kbd className="rounded bg-white/15 px-1.5 font-mono text-[10px]">N</kbd>
              </>
            )}
          </Button>
        </div>
        <nav className="flex-1 space-y-0.5 px-3" aria-label="Main">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === "/"}
              title={collapsed ? n.label : undefined}
              className={({ isActive }) =>
                cx(
                  "group flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm font-medium transition-colors",
                  collapsed && "justify-center px-0",
                  isActive ? "bg-accent/12 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
                )
              }
            >
              {({ isActive }) => (
                <>
                  <n.icon className={cx("size-[18px] shrink-0", isActive && "text-accent-fg")} />
                  {!collapsed && <span className="flex-1 truncate">{n.label}</span>}
                  {n.to === "/inbox" && pending > 0 && (
                    <span className={cx("num rounded-full bg-warn/20 px-1.5 text-[11px] font-semibold text-warn-fg", collapsed && "absolute ml-6 -mt-5")}>{pending}</span>
                  )}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="space-y-0.5 border-t border-border p-3">
          <NavLink
            to="/settings"
            className={({ isActive }) =>
              cx("flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm font-medium", collapsed && "justify-center px-0", isActive ? "bg-accent/12 text-fg" : "text-muted hover:bg-surface-2 hover:text-fg")
            }
          >
            <Settings className="size-[18px]" />
            {!collapsed && "Settings"}
          </NavLink>
          <button onClick={() => setCollapsed((c) => !c)} className={cx("flex h-9 w-full items-center gap-3 rounded-lg px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg", collapsed && "justify-center px-0")}>
            {collapsed ? <PanelLeftOpen className="size-[18px]" /> : <PanelLeftClose className="size-[18px]" />}
            {!collapsed && "Collapse"}
          </button>
        </div>
      </aside>

      {/* ── Main column ── */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-bg/80 px-3 backdrop-blur-md sm:gap-3 md:px-6">
          <img src="/favicon.svg" alt="" className="size-7 md:hidden" />
          <h1 className={cx("truncate text-[15px] font-semibold tracking-tight", page?.month && "hidden sm:block")}>
            {page?.label ?? (loc.pathname.startsWith("/settings") ? "Settings" : "")}
          </h1>
          {page?.month && <MonthPicker />}
          <div className="ml-auto flex items-center gap-1 sm:gap-1.5">
            <SyncPill />
            <button
              onClick={() => ui.setPaletteOpen(true)}
              className="hidden h-8 items-center gap-2 rounded-lg border border-border bg-surface-2 pr-1.5 pl-2.5 text-xs text-subtle hover:text-fg lg:flex"
            >
              <Search className="size-3.5" />
              Search & commands
              <Kbd>⌘K</Kbd>
            </button>
            <span className="md:hidden">
              <IconBtn label="Inbox" onClick={() => nav("/inbox")} badge={pending}>
                <Bell className="size-[18px]" />
              </IconBtn>
            </span>
            <IconBtn label={ui.privacy ? "Show amounts" : "Hide amounts"} kbd="H" onClick={ui.togglePrivacy}>
              {ui.privacy ? <EyeOff className="size-[18px]" /> : <Eye className="size-[18px]" />}
            </IconBtn>
            <span className="hidden md:inline">
              <IconBtn label="Quick add" kbd="N" onClick={() => ui.openQuickAdd({ tab: "expense" })}>
                <Plus className="size-[18px]" />
              </IconBtn>
            </span>
            <IconBtn label="Ask your AI analyst" kbd="Shift+A" onClick={() => ui.setAiOpen(true)}>
              <Sparkles className="size-[18px] text-accent-fg" />
            </IconBtn>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button aria-label="More" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-surface-2 hover:text-fg">
                  <Ellipsis className="size-[18px]" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" sideOffset={6} className="z-50 min-w-48 rounded-xl border border-border bg-surface p-1 text-sm shadow-xl animate-fade-up">
                  <MenuItem onSelect={() => nav("/settings")} icon={<Settings className="size-4" />}>
                    Settings
                  </MenuItem>
                  <MenuItem
                    onSelect={() => ui.setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark")}
                    icon={document.documentElement.dataset.theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
                  >
                    {document.documentElement.dataset.theme === "dark" ? "Light mode" : "Dark mode"}
                  </MenuItem>
                  <MenuItem onSelect={() => ui.setPaletteOpen(true)} icon={<Search className="size-4" />}>
                    Commands <span className="ml-auto"><Kbd>⌘K</Kbd></span>
                  </MenuItem>
                  <DropdownMenu.Separator className="my-1 h-px bg-border" />
                  <MenuItem onSelect={() => signOut(qc)} icon={<LogOut className="size-4" />}>
                    Sign out
                  </MenuItem>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto pb-28 md:pb-10" id="main">
          <div className="mx-auto w-full max-w-[1440px] px-3 pt-4 sm:px-4 md:px-6 md:pt-6">
            <Suspense fallback={<div className="grid h-64 place-items-center"><Spinner className="size-6" /></div>}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>

      {/* ── Mobile bottom nav: 4 tabs + centre add button ── */}
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/90 backdrop-blur-lg pb-safe md:hidden" aria-label="Main">
        <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center">
          {[NAV[0], NAV[1]].map((n) => (
            <MobileTab key={n.to} {...n} />
          ))}
          <div className="grid place-items-center">
            <button
              onClick={() => ui.openQuickAdd({ tab: "expense" })}
              aria-label="Quick add"
              className="-mt-6 grid size-14 place-items-center rounded-2xl bg-accent text-white shadow-lg shadow-accent/30 ring-4 ring-bg transition active:scale-95"
            >
              <Plus className="size-6" strokeWidth={2.5} />
            </button>
          </div>
          {[NAV[2], NAV[3]].map((n) => (
            <MobileTab key={n.to} {...n} />
          ))}
        </div>
      </nav>

      <QuickAdd />
      <CommandPalette />
      <AiDrawer />
    </div>
  );
}

function MobileTab({ to, short, icon: Icon }: { to: string; short: string; icon: typeof LayoutDashboard }) {
  return (
    <NavLink to={to} end={to === "/"} className={({ isActive }) => cx("flex flex-col items-center gap-1 text-[11px] font-medium", isActive ? "text-fg" : "text-subtle")}>
      {({ isActive }) => (
        <>
          <span className={cx("grid h-7 w-12 place-items-center rounded-full transition-colors", isActive && "bg-accent/15")}>
            <Icon className={cx("size-5", isActive && "text-accent-fg")} />
          </span>
          {short}
        </>
      )}
    </NavLink>
  );
}

function MenuItem({ children, onSelect, icon }: { children: ReactNode; onSelect: () => void; icon: ReactNode }) {
  return (
    <DropdownMenu.Item onSelect={onSelect} className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-fg outline-none data-[highlighted]:bg-surface-2">
      <span className="text-muted">{icon}</span>
      {children}
    </DropdownMenu.Item>
  );
}
