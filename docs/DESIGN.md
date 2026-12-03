# FinManager — Design Blueprint (v2)

This is the refined version of the original concept. It keeps the soul of the
idea — one dark, calm "command center" for cash flow, investments and net
worth, fed automatically by bank emails — and tightens it around three
principles:

1. **Five-second answers.** Each screen answers one question without scrolling
   on a laptop: *How am I doing? Can I spend? How are my investments? What do I
   own/owe? What needs my attention?*
2. **Zero-friction capture.** Logging money must be faster than ignoring it:
   3-second quick add, email auto-ingest, one-tap approvals, learned categories.
3. **Trust through verification, not confirmation dialogs.** Show the source
   next to the parsed result, offer *Undo* instead of "Are you sure?", and never
   let unreviewed data touch the ledger.

---

## 1. What changed from the original concept (and why)

| Original idea | Refinement | Why |
| --- | --- | --- |
| `/automations` page mixing parser config, triage and imports | **`/inbox`** with three tabs: *Review queue* · *Import statements* · *Rules & sources* | Triage is a daily habit; configuration is a once-a-month task. The daily job gets the default tab and a badge in the nav. |
| Action Inbox only on the dashboard | Inbox badge in **sidebar + mobile top bar + browser tab title** (`(3) Command Center`) | Pending items are visible from every screen without spending a bottom-nav slot. |
| Confirm before destructive actions | **Undo toasts** for approve, dismiss, delete, quick add | Faster, and mistakes are reversible. Only truly destructive operations (erase all data) need a typed confirmation. |
| Separate edit page / modal per transaction | **Inline category pill** (popover with search) + row click → edit sheet | The most common edit (category) is one click. |
| Static auto-categorisation | **Merchant learning**: every approval / manual categorisation teaches a `merchant → category` rule; normalised (`GRABFOOD*SG 1234` → `grabfood`) | The inbox gets more accurate the more you use it. |
| Auto-approve if confidence > 95% | Auto-approve only when confidence ≥ threshold **and** the category is known **and** it is not a suspected duplicate; LLM-extracted results are capped below the threshold | Prevents a hallucinated amount or a double-count from silently entering the books. |
| Raw email beside extracted fields | Raw email with the **extracted amount & merchant highlighted** inside it | Verification in ~2 seconds is a matter of eye-matching two highlights. |
| Monthly snapshots on the 1st | **Daily snapshots** (cheap upserts) + month-end table | Enables the 1M range and per-account sparklines; month-end rows are derived. |
| "Month-over-month delta" on KPIs | Balance KPIs compare with **30 days ago**; cash-flow compares **month-to-date vs the same point last month** | Comparing Dec 1–3 against all of November would always show "−90%". |
| Category budgets & safe-to-spend | **No budgets** — spending pies per month/year, compared with your own average | Shows where money actually goes without the upkeep of maintaining caps. |
| Invested capital = cost basis | Invested capital = **net deposits into each investment app**; profit = value − deposits | Matches how you think about it ("I put in $X, it's worth $Y") and captures cash, FX and fees too. |
| Dark-mode-only | Dark-first, plus **light** and **system** themes | Readability outdoors on the phone. |
| Color = meaning | Color **plus** sign, arrow icon and label (`▲ +2.4%`, `−$42.10`) | Colour-blind safe; never colour alone. |
| Privacy toggle | Persisted per device, blurs **chart axes & tooltips** too, hover to peek; `H` shortcut | Safe to open in public. |
| — | **Command palette** (⌘K), keyboard triage (J/K/A/D), `N` quick add, `G`+letter navigation | Power-user speed on desktop. |
| — | **First-run onboarding**: set password → *Start fresh* or *Explore with demo data* | Nobody faces an empty dashboard. |
| — | **Password-protected, self-hosted**, local AI only, backups built in | It's your financial life on a 24/7 server. |

---

## 2. Visual system

### Tokens (semantic, theme-aware)

| Role | Dark | Light | Used for |
| --- | --- | --- | --- |
| `bg` | `#0B0F17` | `#F5F7FB` | App background |
| `surface` | `#131A26` | `#FFFFFF` | Cards |
| `surface-2/3` | `#182132` / `#1E293B` | `#F8FAFC` / `#EEF2F7` | Inputs, hover, tracks |
| `border` | `#1E293B` | `#E5E9F0` | 1px card borders |
| `pos` (emerald) | `#10B981` | `#059669` | Income, gains |
| `neg` (rose) | `#F43F5E` | `#E11D48` | Spending, losses |
| `warn` (amber) | `#F59E0B` | `#D97706` | Needs review, warnings |
| `accent` (indigo) | `#6366F1` | `#4F46E5` | Net worth, investments, primary actions |

Chart series use a separate **validated categorical palette** (`--s1…--s8`)
that passes CVD-separation (ΔE ≥ 10 on the dark card surface) and 3:1 contrast,
so status colours are never reused as "series 4". Colour follows the entity
(Cash is always aqua, Equities always blue), never its rank.

### Type

* **Inter** (variable) for UI. **JetBrains Mono** with `tabular-nums
  slashed-zero` for every monetary figure — columns align, `0` and `O` never
  confuse. Fonts are self-hosted (no Google Fonts call).
* Every amount goes through one `<Money>` component → guaranteed formatting,
  true minus sign (`−`), privacy blur and tabular digits.

### Shape & motion

* 16px card radius, 8px controls, 1px borders, soft shadows.
* 150–250 ms ease-out transitions; skeleton shimmer while loading; all motion
  disabled under `prefers-reduced-motion`.

---

## 3. Layout shell

**Desktop:** collapsible sidebar (240px ↔ 72px icon rail) + 56px top bar.

```
┌────────────┬─────────────────────────────────────────────────────────────┐
│ ◆ FinMgr   │ Command Center  ‹ Dec 2026 ›   ● Live · prices 12m  ⌘K 👁 + ✦ ⋯ │
│ [+ Quick N]├─────────────────────────────────────────────────────────────┤
│ ▣ Command  │                                                             │
│ ⇄ Cash flow│                       page content                          │
│ ↗ Portfolio│                                                             │
│ 🏛 Net worth│                                                             │
│ 📥 Inbox  3 │                                                             │
│ ⚙ Settings │                                                             │
└────────────┴─────────────────────────────────────────────────────────────┘
```

**Mobile PWA (Pixel 8 Pro):** top bar (logo, month picker, inbox bell with
badge, privacy eye, AI sparkle, ⋯ menu) + bottom nav:

```
  Home   Cash flow   ( + )   Invest   Accounts
```

The centre **+** opens Quick Add as a bottom sheet; all modals become bottom
sheets on phones. Safe-area insets respected.

**Top bar utilities (always visible):** month selector (only on month-scoped
pages; dot = not current month, click label to jump back), sync pill (green
pulse = live, grey = offline/cached), privacy eye, quick add, AI analyst,
command palette.

---

## 4. Screens

### A. Command Center `/` — *"How am I doing right now?"*

1. **KPI strip** — Net worth (with 30-day sparkline), Liquid cash, Invested,
   Savings rate. Each card links to its detail page and shows a delta badge.
2. **Net worth trajectory** — single-series area, 1M / 6M / 1Y / ALL, crosshair
   tooltip, subtitle states the change over the selected range.
3. **Cash flow** — Income / Spent / Surplus-or-Shortfall bars (shortfall is
   hatched, not just red) with deltas vs the same point last month, plus the
   top-5 spending categories against their caps.
4. **Asset allocation** — donut + legend with % and value (legend is the
   identity channel; hover highlights).
5. **Action inbox** — up to 4 pending items with inline category select,
   Approve / Edit / Dismiss; "All caught up" empty state.

### B. Cash flow `/cashflow` — *"Where is my money going?"*

No category budgets: the page answers *where the money went*, not *how far
under a cap you are*. A segmented control picks the view (kept in `?view=`):

* **Calendar** — Money-Manager-style month grid; each day shows spending (tinted
  by size) and income; tap a day to list and edit its transactions.
* **Transactions (default)** — stats *Income · Spending · Saved/Overspent ·
  Average spend per day* for the selected month; a **"Where it went" donut**
  (toggle Spending / Income) with a ranked category list showing share and
  change vs the 6-month usual — click a category to filter the ledger; the
  ledger grouped by day with search across all months, chips *All · Expenses ·
  Income · Transfers · Uncategorized · From email*, inline category pills and
  an edit sheet with delete-with-undo. Transfers are muted and never counted.
* **Monthly** — per year: income-vs-spending bars and spending stacked by
  category (click a month to select it); the selected month's pie breakdown vs
  the 12-month average; a table of months (income, spending, net, saved %,
  biggest category).
* **Yearly** — the same, one bar/row per year.
* Category colours follow the entity: the top 7 categories of all time keep
  fixed palette slots everywhere; the rest fold into "Other".

### C. Portfolio `/portfolio` — *"How are my investments doing?"*

* Header: **Total value** (with today's change) · **Invested capital = net
  deposits** into investment apps · **Total profit** ($ and % of deposits) ·
  Uninvested cash · Live FX with **Refresh**.
* **Performance calendar** — Daily (month grid, Mon–Sun, cells tinted by P&L
  size), Monthly (12 cells per year) and Yearly views; click to drill down.
  Daily P&L = Δvalue − Δdeposits, so deposits never look like gains; period
  returns chain daily returns (time-weighted). History is rebuilt from market
  closes (*Rebuild history*), and automatically after backdated trades.
* **By investment app** — deposited · holdings · cash · value · profit (+%) with
  a value-vs-deposits bar and a *Deposit* shortcut (transfer from a bank or
  from "Outside FinManager").
* **Where the profit came from** — unrealised, realised, dividends and FX /
  interest / fees as diverging bars, overall or per app.
* **Allocation donut by asset class** (incl. cash) — click to filter holdings.
* **Value vs net deposits** — one axis; the gap is total profit.
* **Holdings table** — Holding · Broker · Shares · Avg cost · Price (+day %) ·
  Value · Unrealised · Total return (incl. realised & dividends) · Weight ·
  *Trade*; views by ticker / account / asset class; row → detail sheet.

### D. Net Worth & Accounts `/networth` — *"What do I own and owe?"*

* Net worth / total assets / owed on cards & loans.
* **Stacked area by asset type** (cash, investments incl. T-bills, retirement,
  other) with a net-worth line on the same axis.
* **Account cards** grouped Cash & bank / Investments / T-bills & deposits /
  Retirement / Property / **Credit cards** / Loans, each with balance, 90-day
  sparkline and **Reconcile** (type the real balance → preview → book the
  difference as an adjustment).
* **Credit cards** replace the generic "Liabilities" group. Each card has its
  own billing cycle (statement day, due day, optional limit). The tile shows the
  last statement balance and what's still due (minus payments since), a status
  badge (*Due in N days* / *Paid* / *Overdue*), spend in the open cycle and when
  it closes, spend per statement for the last 6 statements, utilisation, top
  categories this cycle and a **Pay** button (prefilled transfer from the bank).
  Purchases count as spending when made; paying the bill is a transfer.
* **Month-end snapshot table** with month-over-month change.

### C2. T-bills & deposits (Portfolio page)

* A `fixed_income` account (e.g. "SGS T-bills", "Fixed deposits") holds
  **placements**: T-bill or fixed deposit only.
* Entry mirrors how they're quoted: T-bills by **face value + cut-off yield**
  (cost = face ÷ (1 + y·d/365)); deposits by **principal + rate**; tenor chips;
  any figure can be overridden. Switching between T-bill and FD recomputes the
  dependent amount from that kind's primary input.
* No "paid from / pay out to" fields: the account is the pot. A purchase uses
  idle cash already in the account first (e.g. the previous T-bill's payout), and only the
  shortfall is booked as new money in (a deposit). Interest **accrues daily**
  into net worth; at maturity the interest is booked as income and the payout
  stays in the account, ready to roll. So rollovers never inflate deposits or
  profit. Early redemption books the amount actually received.
* Shown as its own row in *By investment app*, as "T-bill & deposit interest" in
  the profit breakdown, as a ladder with progress bars and yields, and on the
  dashboard's *Coming up* strip 45 days ahead.

### C3. CPF contributions (Settings)

* Employers pay CPF for month M's wages during M+1. When enabled, a daily job
  credits the CPF account on the chosen day (default 18th) of M+1, once per
  salary month (idempotent).
* Amount = fixed, or derived from the take-home salary recorded under *Salary* for
  M: gross = take-home ÷ 0.8 below the ceiling, else take-home + 20%·ceiling;
  contribution = 37% × min(gross, OW ceiling) (age ≤ 55; ceiling by year,
  $8,000 from 2026). Months without salary get nothing; bonuses are excluded.
* Booked as an adjustment (net worth only) by default, optionally as income.
  A built-in calculator previews the result for any take-home amount.

### E. Inbox & Imports `/inbox` — *"What needs my attention?"*

* **Review queue** — one card per item: source header (sender, subject, parser,
  confidence), duplicate warning banner, raw text with highlights on the left,
  editable fields on the right (merchant, ± amount, date, account, category).
  Keyboard: `J/K` move, `A` approve, `D` dismiss. Bulk "Approve N
  high-confidence". History tabs for approved/dismissed with undo.
* **Import statements** — account picker + dropzone for CSV (auto-detects
  columns incl. debit/credit layouts and preamble rows) and PDF (local LLM);
  dedupes against the ledger; results summary → "Review now".
* **Rules & sources** — IMAP poller status + *Check now*, push-webhook
  instructions, parsing-rules table (enable switch, hit counts, last match),
  rule editor with **live preview against a pasted sample**, and a dry-run
  tester for the full pipeline (rules → LLM → heuristic).

### F. Settings `/settings`

Appearance & privacy · Categories · Automation (auto-approve +
threshold) · Local AI status · Data (download `.db` backup, CSV export, load
demo, erase-all with typed confirmation + automatic pre-erase backup) ·
Security (change password → signs out other devices).

---

## 5. Navigation map

| Route | View | Primary job | Shortcut |
| --- | --- | --- | --- |
| `/` | Command Center | Net worth, cash flow, pending approvals | `G D` |
| `/cashflow` | Cash flow | Ledger, monthly/yearly breakdowns | `G C` |
| `/portfolio` | Investments | Holdings, live prices, P&L, allocation | `G P` |
| `/networth` | Net Worth & Accounts | Balance sheet, reconciliation, history | `G N` |
| `/inbox` | Inbox & Imports | Triage, statement imports, parser rules | `G I` |
| `/settings` | Settings | Categories, automation, AI, backups, security | `G S` |

Global: `N` quick add · `H` hide amounts · `⌘K` / `/` command palette ·
`Shift+A` AI analyst.

---

## 6. Data flow

```
Bank alert email ──IMAP poll / webhook──▶ Parser ─┬─ regex rule (fast, ~0.98)
                                                  ├─ local LLM (odd formats, ≤0.90)
                                                  └─ heuristic (≤0.60)
                                                        │
CSV / PDF statement ──▶ column detect / LLM ──▶ dedupe ─┤
                                                        ▼
                                  Inbox (pending) ──approve──▶ Ledger ──▶ Cash-flow analytics
                                        ▲   auto-approve if ≥95% + known category + not dup
                         merchant→category learning ◀── every approval / recategorisation

Trades ──▶ weighted-avg cost basis ──▶ Holdings × live prices × FX ──▶ Portfolio
Accounts + Holdings ──daily snapshot──▶ Net worth history
```

## 7. Accessibility checklist

* All interactive elements reachable by keyboard; Radix dialogs trap focus and
  restore it; visible 2px focus rings.
* Direction never conveyed by colour alone (sign, arrow, label, hatching).
* Charts have legends with values (the table-equivalent) and tooltips; series
  palette validated for colour-vision deficiency.
* Respects `prefers-reduced-motion` and `prefers-color-scheme` (System theme).
* Touch targets ≥ 36px; bottom-sheet modals on phones; inputs use
  `inputmode="decimal"` for numeric keypads.
