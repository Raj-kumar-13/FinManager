import { StrictMode, lazy, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
import { api, ApiError } from "./lib/api";
import { UIProvider } from "./lib/store";
import { AppShell } from "./components/AppShell";
import { Spinner } from "./components/ui";
import Login from "./pages/Login";

// Route-level code splitting keeps first paint fast on phones (charts load with the page that needs them).
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Cashflow = lazy(() => import("./pages/Cashflow"));
const Portfolio = lazy(() => import("./pages/Portfolio"));
const NetWorth = lazy(() => import("./pages/NetWorth"));
const InboxPage = lazy(() => import("./pages/Inbox"));
const SettingsPage = lazy(() => import("./pages/Settings"));

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
    },
  },
});

function useAuthStatus() {
  return useQuery({ queryKey: ["auth"], queryFn: () => api<{ setUp: boolean; authed: boolean }>("/auth/status"), staleTime: Infinity });
}

function Protected() {
  const auth = useAuthStatus();
  const loc = useLocation();
  const client = useQueryClient();
  useEffect(() => {
    const onUnauth = () => client.invalidateQueries({ queryKey: ["auth"] });
    const onRefresh = () => client.invalidateQueries();
    window.addEventListener("fm:unauthorized", onUnauth);
    window.addEventListener("fm:refresh", onRefresh);
    return () => {
      window.removeEventListener("fm:unauthorized", onUnauth);
      window.removeEventListener("fm:refresh", onRefresh);
    };
  }, [client]);
  if (auth.isLoading) return <FullPageSpinner />;
  // Offline with no cached auth status: let the shell render cached data.
  if (auth.data && !auth.data.authed) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return <AppShell />;
}

function FullPageSpinner() {
  return (
    <div className="grid h-full place-items-center">
      <Spinner className="size-6" />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <UIProvider>
        <TooltipProvider delayDuration={300}>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route element={<Protected />}>
                <Route index element={<Dashboard />} />
                <Route path="cashflow" element={<Cashflow />} />
                <Route path="portfolio" element={<Portfolio />} />
                <Route path="networth" element={<NetWorth />} />
                <Route path="inbox" element={<InboxPage />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Route>
            </Routes>
          </BrowserRouter>
          <Toaster
            position="bottom-center"
            offset={88}
            mobileOffset={88}
            toastOptions={{ classNames: { toast: "!bg-surface !border-border-strong !text-fg !rounded-xl !shadow-2xl", description: "!text-muted", actionButton: "!bg-accent !text-white" } }}
          />
        </TooltipProvider>
      </UIProvider>
    </QueryClientProvider>
  </StrictMode>,
);
