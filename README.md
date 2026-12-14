# FinManager

A self-hosted, privacy-first **personal finance command center**. Track
spending, credit cards, investments, T-bills, CPF and net worth, all in one
place on your own server. Single user, single container, SQLite. Runs 24/7 on a
home server and installs as an app on your phone.

Built for Singapore defaults (SGD, DBS/UOB/OCBC alerts, CPF, SGS T-bills) but
works with any base currency.

![Command Center](docs/screenshots/dashboard.png)

> Design rationale, screen specs and UX decisions: **[docs/DESIGN.md](docs/DESIGN.md)**

---

## Contents

- [Features](#features)
- [Quick start (Docker)](#quick-start-docker--recommended-for-247) · [Connecting Ollama](#connecting-ollama)
- [Everyday use](#everyday-use)
  - [Coming from Money Manager](#coming-from-money-manager)
  - [Credit cards & billing cycles](#credit-cards--billing-cycles)
  - [T-bills & fixed deposits](#t-bills--fixed-deposits)
  - [Cash flow vs savings](#cash-flow-vs-savings)
  - [CPF contributions](#cpf-contributions)
  - [Investments & broker imports](#investments--broker-imports)
  - [Bank alert emails](#bank-alert-emails)
- [Running without Docker](#running-without-docker) · [Development](#development)
- [Security](#exposing-it-safely) · [Backups](#backups) · [Configuration](#configuration) · [Limitations](#notes--limitations)

---

## Features

| | |
|---|---|
| **Command Center** | Net worth, liquid cash, invested, savings rate; net-worth trajectory; month-to-date cash flow (income, spent, **invested**, **savings**); allocation; action inbox; a **Coming up** strip for card bills due and T-bills / deposits maturing. |
| **Cash flow** | Everyday income and spending only — investing is kept separate. Searchable **ledger** (default) with categories and **subcategories**; a "where it went" spending pie that filters the ledger and drills into subcategories; tap any account or card to see just its transactions (cards by **billing cycle**); a **calendar** of spend per day (pick a day there, or use the **+** next to a date in the ledger, to add a transaction on that date); **Monthly** and **Yearly** views with income-vs-spending bars, spending stacked by category, per-period pie breakdowns vs your average, and period tables. No budgets to maintain. |
| **Portfolio** | Invested capital = what you **deposited into each investment app**. Value, profit and return per app and overall; profit split into unrealised, realised, dividends, T-bill/deposit interest and FX/fees. A **performance calendar** (daily / monthly / yearly P&L, time-weighted). Multi-broker, multi-currency holdings with live prices + FX (Yahoo Finance, no API key). |
| **T-bills & deposits** | SGS T-bills (face value + cut-off yield → cost) and fixed deposits. Interest accrues daily into net worth, matures automatically, and rollovers reuse the payout. |
| **Net Worth & Accounts** | Accounts by type, one-click reconciliation, daily snapshots, month-end table. **Credit cards** each have their own billing cycle with statement balance, amount due, due date, cycle spend and a one-tap *Pay*, plus **cashback tracking** (monthly / per cycle / quarterly with spend tiers like UOB One). |
| **CPF** | Contributions credited automatically on the 18th for last month's salary, worked out from your take-home pay (or a fixed amount). |
| **Imports** | **Money Manager** Excel export, **IBKR / Moomoo** statements (trades with fees, dividends, deposits), **UOB card & account PDF statements** reconciled line by line against your ledger, other bank CSV / PDF statements, and bank alert **emails** (IMAP or webhook). Every file import has a preview where you can **edit or remove any row**, mapping, de-duplication and one-click undo. |
| **Everywhere** | Quick add (`N`), command palette (`⌘K`), privacy blur (`H`), dark/light themes, installable PWA with offline read-only cache, optional **local AI analyst** (Ollama, nothing leaves your server). |

<p>
  <img src="docs/screenshots/cashflow-monthly.png" width="49%" alt="Monthly cash flow" />
  <img src="docs/screenshots/portfolio.png" width="49%" alt="Portfolio" />
</p>
<p>
  <img src="docs/screenshots/networth.png" width="72%" alt="Net worth and credit cards" />
  <img src="docs/screenshots/mobile.png" width="24%" alt="Mobile" />
</p>

*(Screenshots use the built-in demo data.)*

---

## Quick start (Docker — recommended for 24/7)

```bash
git clone https://github.com/Raj-kumar-13/FinManager.git finmanager && cd finmanager
cp .env.example .env            # set BASE_CURRENCY etc.
docker compose up -d --build    # → http://<server-ip>:8080
```

Open the URL, create a password, then pick **Start fresh** or **Explore with
demo data** (you can erase the demo later in *Settings → Data*). The database
lives in `./data/finmanager.db`. There are no automatic schema upgrades yet: if a new
version changes the database layout, the app refuses to start on an older database —
move `data/finmanager.db` aside (keep it as a backup) and start fresh.

On your phone, open the URL and use **Add to Home Screen** to install it as an app.

Optional extras:

```bash
# Local AI (analyst drawer, odd-format emails, PDF statements) uses an Ollama you
# already run — see "Connecting Ollama" below. Then:
docker compose up -d

# Automatic HTTPS with Caddy (set DOMAIN=… and COOKIE_SECURE=true in .env)
docker compose --profile https up -d
```

To update: `git pull && docker compose up -d --build`.

### Connecting Ollama

FinManager doesn't bundle Ollama; point it at yours in `.env` and set
`OLLAMA_MODEL` to the exact name from `ollama list` (e.g. `qwen3.5:4b`).

| Your setup | In `.env` |
|---|---|
| Ollama **container on the same machine** (recommended) | `COMPOSE_FILE=docker-compose.yml:docker-compose.ollama-network.yml`<br>`OLLAMA_DOCKER_NETWORK=<its network>`<br>`OLLAMA_URL=http://<its container name>:11434` |
| Ollama on the same machine with port 11434 published | `OLLAMA_URL=http://host.docker.internal:11434` |
| Ollama on **another machine** | `OLLAMA_URL=http://<its LAN IP>:11434` (Ollama must listen on `0.0.0.0`: `OLLAMA_HOST=0.0.0.0`) |

Find the container's network with
`docker inspect <ollama-container> --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'`.
Optional: `OLLAMA_NUM_CTX=8192` for a bigger context window.

After `docker compose up -d`, check **Settings → Local AI → Test connection**, or
`docker logs finmanager | grep ollama`. The message says exactly what's wrong:
connection refused (wrong address / port not published / Ollama only listening
on localhost), host not found, timeout (firewall), or connected but the model
name doesn't match one on the server.

---

## Everyday use

### Coming from Money Manager

You can switch over completely, or keep logging in Money Manager on your phone
and import into FinManager every month or so.

1. In Money Manager: **Settings → Backup → Export data to Excel**, and send the
   file to your computer.
2. In FinManager: **Inbox & Imports → Import files → Money Manager**, then drop the file.
3. Check the preview, which shows the date range, counts and duplicates. Then
   map each Money Manager account to a FinManager account (or *Create new*) and
   each category (or *Create*). Your choices are suggested from names.
   Money Manager subcategories become FinManager **subcategories** under the
   category you pick (or choose "Just the category").
4. **Review the rows.** Every row is listed with search and filters. Untick a row
   to leave it out (it stays left out on future imports of the same file), or
   edit its description or note. Edited rows are still recognised as duplicates later.
5. **Import.** Transfers between accounts are paired. Rows you already imported are
   skipped, so overlapping exports are safe. **Recent imports → Undo** reverses a whole import.

Afterwards, use **Reconcile** on each account once (Net Worth page) so the
balances match your bank.

### Credit cards & billing cycles

Add each card as a **Credit card** account and set the day a **new cycle starts**
(e.g. 7 → the cycle runs 7 Nov – 6 Dec), the **payment due day** and (optionally)
the **limit**. Each card then shows:

- **Statement balance**, what's **still due** after payments, and *Due in N days* / *Paid* / *Overdue*.
- **This cycle so far**, plus when the current statement closes.
- Spend per statement for the last 6 statements, and how much of your limit you're using.
- **Pay** opens a transfer from your bank, pre-filled with the amount due.

Purchases count as spending on the day you make them. Paying the bill is a
transfer, so it never counts twice. Bills due soon appear on the Command Center.
Tap a card to see its transactions **cycle by cycle** (spent, payments, purchases).

#### Cashback

On a card, **Set up cashback tracking** and pick how cashback is paid:

- **Month / statement cycle** (e.g. MariBank): a base rate, plus bonus
  categories that earn more.
- **Quarter** (e.g. UOB One): **spend tiers** — "spend at least $600 every month
  → x%, up to $y a quarter" — with a minimum number of purchases a month. The
  highest tier you hit in *every* month of the quarter applies; miss a month and
  that tier doesn't count. Choose which months the quarters start in.
- **Bonus categories**: pick categories or subcategories (e.g. Food → GrabFood),
  an extra rate and a cap, added on top of the base or instead of it.

The card shows cashback so far, the tier you're on and each month's progress.
Those figures are **estimates**. To record what the bank actually pays, add the
credit as **income on the card** in a category with "cashback" in its name (e.g.
*Base Cashback* and *Additional Cashback*). A period's actual cashback is what you
book in the period after it (UOB pays a quarter's cashback during the next one),
shown next to the estimate. Cashback credited after a statement closes also
lowers that statement's amount due.
When you add an expense, FinManager tells you if that card and category earn a
bonus (and how much bonus is left), or which other card would. Templates fill
in the structure only — enter the rates and caps from your card's current terms.

### T-bills & fixed deposits

**Portfolio → T-bills & deposits → Add**:

- **T-bill**: enter the **face value** and **cut-off yield** and the cost is
  worked out for you (`face ÷ (1 + yield × days/365)`). The 6-month / 1-year tenor buttons set the maturity date.
- **Fixed deposit**: enter the **amount placed** and **rate**; the maturity value is computed.
- Any figure can be overridden with what your bank actually charged.

Each one lives in a *T-bills & deposits* account (e.g. "SGS T-bills"). Interest
accrues daily into your net worth. On the maturity date the interest is booked
as income and the payout stays in the account. A new T-bill is paid from that
cash first, so **rolling over doesn't count as new money**, and only top-ups do.
Early redemption is supported.

**New money comes from**: pick the bank account you paid from, so it's recorded
as a transfer (not spending), or leave it as *Not tracked here* for T-bills bought
with CPF/SRS or that you just want to keep track of — your bank balances aren't touched.

Already logged a T-bill purchase as an expense (e.g. from Money Manager)? Open the
transaction and use **"This wasn't spending — it was money moved to another
account"** to turn it into a transfer into your T-bills account. The T-bill then
uses that cash first.

### CPF contributions

**Settings → CPF contributions → Credit CPF automatically.** Just record your
take-home salary under the **Salary** category as usual. On the **18th** of the
next month (configurable), FinManager credits your CPF account with that
month's contribution:

- **From take-home salary** (default): 37% of gross wages (20% employee + 17%
  employer, age 55 and below), capped at the monthly Ordinary Wage ceiling
  ($8,000 from 2026). Gross is worked back from your take-home, adding back any
  other monthly payslip deductions you enter (CDAC / SINDA / MBMF / ECF), and
  rounded as CPF does (total to the dollar, your share rounded down).
- **Fixed amount**: use this if you're over 55 or it doesn't match your CPF statement.

Bonuses (additional wages) aren't included. Contributions only grow net worth
unless you tick *count as income*.

### Cash flow vs savings

- **Spending** is everyday expenses. Card purchases count when you make them;
  paying the card bill is a transfer, so it isn't counted again.
- **Investing isn't spending.** Transfers into broker and T-bill accounts, and
  expenses in a category marked *This is investing* (Settings → Categories), are
  left out of spending and shown as **Invested** — part of what you saved.
  Use the **Investing** filter in the ledger to see them.
- **Saved** = income − spending; the Command Center splits it into *Invested* and
  *Savings* (what stayed as cash).
- Viewing **one account** (tap it on Net Worth) shows everything that moved its
  balance — money in, money out, transfers included — and each transfer shows
  where it came from or went to.

### Investments & broker imports

- **Deposits** into a broker (Quick add → Transfer, or *Deposit* on the Portfolio
  page) are your invested capital. Profit = value − deposits.
- **Trades**: log buys/sells/dividends with Quick add → Trade. No need to type fees.
  To fix a trade (e.g. a wrong price from an import), open the holding on the
  Portfolio page and use the pencil next to the trade.
- **Currencies**: prices and average cost are shown in the stock's own currency
  (e.g. US$). Values are converted to your base currency (S$) at today's rates;
  cost basis, realised gains and dividends at the rate of the day they happened,
  so profit includes currency gains and losses.
- **Fees** come from importing your broker statement (**Inbox & Imports → Import
  files → Broker**). It fills in fees on trades you typed by hand. Alternatively,
  **Reconcile** the app's cash balance and the difference is booked as fees.
  - **IBKR**: *Performance & Reports → Statements → Activity statement → CSV*
    (or a Flex Query CSV). Trades, fees, dividends, withholding tax, deposits and interest.
  - **Moomoo**: the **monthly statement PDF** brings in deposits, withdrawals and
    dividends, checks the cash totals, and compares the statement's holdings with
    your trades. Pick the bank the deposits came from and they pair with the bank
    rows already in your ledger. Trades aren't read from the PDF: export order
    history (CSV) from the desktop app for those. CSV formats vary between
    versions; the preview shows exactly what was detected.
- Prices and FX refresh automatically. The performance and net-worth history is
  rebuilt from market data whenever you add or change anything dated in the past
  (trades, transactions, reconciliations, deposits/T-bills), so charts and the
  yearly views pick up backdated entries.

### Bank & card statements (PDF)

**Inbox & Imports → Import files → Bank statement**, drop the PDF:

- **UOB credit card** and **UOB account** (e.g. One Account) e-statements are read
  exactly. The rows are checked against the totals printed on the statement, so
  you'll see a warning if the layout ever changes.
- Each statement row is compared with the account's ledger:
  - **Missing**: added. Each row has one picker for its **category**, or to make it a
    **transfer** with another account (or one FinManager doesn't track). Card and
    bill payments come pre-set as transfers, paired with the matching row on your
    other account; if that account has no such row yet, it's created there. Only
    a clean name is saved, not the bank's reference codes.
    On UOB card statements, the daily **BUS/MRT** fares are added as one
    *Bus/MRT* transaction per statement (their total, on the last trip day).
  - **Different**: same transaction with another date or amount (an email alert
    in another currency, a typo). Corrected to the statement's values.
  - **Not on the statement**: ledger rows in that period the bank doesn't have,
    such as a duplicate. Listed only; they're deleted only if you tick them.
    Card charges from the last few days usually post on the next statement.
- The preview shows the statement balance against FinManager's, before and after
  your changes. For an account with no earlier history, it offers to take the
  starting balance from the statement's previous balance / balance brought forward. Re-importing the same statement is safe, and undo (Recent imports)
  restores everything it added, corrected or deleted.
- Other banks' PDFs fall back to the local AI reader and land in the review queue.

### Bank alert emails

- **IMAP polling**: set `IMAP_*` in `.env` (for Gmail, use an app password and
  ideally a dedicated label). Only senders in your parsing rules are read, and
  nothing is changed on the mail server.
- **Webhook**: set `INGEST_TOKEN` and `POST /api/ingest/email` with
  `Authorization: Bearer <token>` and `{"from","subject","text"}` (n8n, Google
  Apps Script, mail filters, …).

Starter rules for **DBS/POSB, UOB and OCBC** card alerts are pre-loaded. Paste a
real alert into *Inbox → Rules & sources → Test with a real email* to check
them. Parsed transactions go to a review queue, or are auto-approved when
confidence is high.

---

## Running without Docker

```bash
npm ci
npm run build
cp .env.example .env
npm start                       # → http://localhost:8080
```

A hardened systemd unit is in `deploy/finmanager.service`.

## Development

```bash
npm install
npm run dev        # API on :8080 (tsx watch) + Vite on :5173 with proxy
npm run seed       # load demo data into an empty DB
npm test           # vitest: parsing, ledger, cards, T-bills, CPF, importers
npx tsc -b         # typecheck client + server
```

Layout: `server/` (Hono API, SQLite schema in `db.ts`, services in
`server/services/`), `src/` (React app: `pages/`, `components/`, `lib/`).

## Exposing it safely

This app holds your financial data. In order of preference:

1. **Don't expose it publicly.** Use [Tailscale](https://tailscale.com) or
   WireGuard and open it over your private network (the PWA works fine).
2. **Cloudflare Tunnel**, or the bundled **Caddy** profile for HTTPS, with
   `COOKIE_SECURE=true`.

Built-in protections:
- scrypt-hashed password, and HTTP-only `SameSite=Lax` session cookies.
- Login throttling, a same-origin check on writes, request size limits, and a strict CSP.
- Sign-out clears the device's offline cache.

## Backups

- *Settings → Data → Download full backup* (consistent SQLite snapshot).
- `deploy/backup.sh` for nightly cron backups with retention.
- *Erase all data* always writes a `pre-reset-*.db` backup first.
- `./data/` is git-ignored, so your data never ends up in the repository.

## Configuration

See [`.env.example`](.env.example). Key settings:
- `BASE_CURRENCY`: all totals are converted into it.
- `PRICE_REFRESH_MINUTES`
- `OLLAMA_URL` / `OLLAMA_MODEL`, `IMAP_*`, `INGEST_TOKEN`
- `COOKIE_SECURE`, and `TRUST_PROXY` (only behind a reverse proxy).

## Notes & limitations

- Amounts are stored as integer minor units; 0- or 3-decimal currencies (JPY, KWD) aren't specially handled yet.
- Foreign-currency amounts (cash flow, imports, inbox approvals, transfers) are
  converted at the rate of their day (daily rates are kept from price refreshes and
  history rebuilds; before any are kept, today's rate).
- Prices come from Yahoo Finance's public chart endpoint. If it changes or rate-limits, set manual prices or swap the provider in `server/services/prices.ts`.
- CPF maths covers ordinary wages for ages 55 and below; use a fixed amount otherwise.
- Money Manager and Moomoo export formats aren't documented publicly. If an import misreads a file, please open an issue with an anonymised sample.

## Tech

React 19 · Vite 8 · Tailwind CSS 4 · TanStack Query · Recharts · Radix UI ·
cmdk · Hono · better-sqlite3 · Zod · SheetJS · imapflow · unpdf · vite-plugin-pwa.
