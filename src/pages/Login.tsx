import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Database, Eye, EyeOff, Lock, Sparkles } from "lucide-react";
import { api, post } from "@/lib/api";
import { Button, Spinner } from "@/components/ui";

export default function Login() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const loc = useLocation();
  const auth = useQuery({ queryKey: ["auth"], queryFn: () => api<{ setUp: boolean; authed: boolean }>("/auth/status") });
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<"auth" | "start">("auth");

  if (auth.isLoading) return <div className="grid h-full place-items-center"><Spinner className="size-6" /></div>;
  if (auth.data?.authed && step === "auth") return <Navigate to={(loc.state as { from?: string })?.from ?? "/"} replace />;
  const setup = !auth.data?.setUp;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (setup && pw !== pw2) return setError("Passwords don't match");
    setBusy(true);
    try {
      await post(setup ? "/auth/setup" : "/auth/login", { password: pw });
      if (setup) setStep("start");
      else {
        await qc.invalidateQueries();
        nav((loc.state as { from?: string })?.from ?? "/", { replace: true });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const finish = async (demo: boolean) => {
    setBusy(true);
    try {
      if (demo) await post("/setup/demo");
      await qc.invalidateQueries();
      nav(demo ? "/" : "/networth?new=1", { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="relative grid min-h-full place-items-center overflow-hidden px-4 py-10">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[480px] w-[780px] -translate-x-1/2 rounded-full bg-accent/20 blur-[120px]" />
      <div className="relative w-full max-w-sm animate-fade-up">
        <div className="mb-8 flex flex-col items-center text-center">
          <img src="/favicon.svg" alt="" className="mb-4 size-12" />
          <h1 className="text-xl font-semibold tracking-tight">{step === "start" ? "You're in. How do you want to start?" : setup ? "Welcome to FinManager" : "Welcome back"}</h1>
          <p className="mt-1 text-sm text-muted">
            {step === "start" ? "You can wipe demo data later from Settings." : setup ? "Create a password to protect your financial data." : "Sign in to your financial command center."}
          </p>
        </div>

        {step === "start" ? (
          <div className="space-y-3">
            <button type="button" onClick={() => finish(false)} disabled={busy} className="flex w-full items-start gap-3 rounded-2xl border border-border bg-surface p-4 text-left transition hover:border-accent/60">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent-fg">
                <Database className="size-4" />
              </span>
              <span>
                <span className="block text-sm font-semibold">Start fresh</span>
                <span className="text-xs text-muted">Add your accounts and opening balances. Categories & bank-alert rules are pre-loaded.</span>
              </span>
            </button>
            <button type="button" onClick={() => finish(true)} disabled={busy} className="flex w-full items-start gap-3 rounded-2xl border border-border bg-surface p-4 text-left transition hover:border-accent/60">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-pos/12 text-pos-fg">
                <Sparkles className="size-4" />
              </span>
              <span>
                <span className="block text-sm font-semibold">Explore with demo data</span>
                <span className="text-xs text-muted">A year of realistic transactions, a portfolio and a few emails to triage.</span>
              </span>
            </button>
            {busy && <Spinner className="mx-auto" />}
          </div>
        ) : (
          <form onSubmit={submit} className="rounded-2xl border border-border bg-surface p-5 shadow-card">
            <label className="mb-1.5 block text-xs font-medium text-muted" htmlFor="pw">
              {setup ? "New password" : "Password"}
            </label>
            <div className="relative mb-3">
              <Lock className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
              <input
                id="pw"
                type={show ? "text" : "password"}
                autoFocus
                autoComplete={setup ? "new-password" : "current-password"}
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                className="h-11 w-full rounded-lg border border-border bg-surface-2 pr-10 pl-9 text-sm focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none"
              />
              <button type="button" onClick={() => setShow((s) => !s)} className="absolute top-1/2 right-2 grid size-7 -translate-y-1/2 place-items-center text-subtle hover:text-fg" aria-label={show ? "Hide password" : "Show password"}>
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            {setup && (
              <>
                <label className="mb-1.5 block text-xs font-medium text-muted" htmlFor="pw2">
                  Confirm password
                </label>
                <input
                  id="pw2"
                  type={show ? "text" : "password"}
                  autoComplete="new-password"
                  value={pw2}
                  onChange={(e) => setPw2(e.target.value)}
                  className="mb-1 h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm focus:border-accent focus:ring-2 focus:ring-accent/25 focus:outline-none"
                />
                <p className="mb-3 text-[11px] text-subtle">At least 10 characters. A passphrase of 4+ random words works well.</p>
              </>
            )}
            {error && (
              <p role="alert" className="mb-3 rounded-lg bg-neg/10 px-3 py-2 text-xs text-neg-fg">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!pw || (setup && pw.length < 10)}>
              {setup ? "Create password" : "Sign in"}
              <ArrowRight className="size-4" />
            </Button>
          </form>
        )}
        <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-[11px] text-subtle">
          <Lock className="size-3" /> Self-hosted · your data stays on your server
        </p>
      </div>
    </div>
  );
}
