import { db } from "../db.js";
import { accountValues, today } from "./ledger.js";

/** Upsert today's per-account value + portfolio snapshot. Safe to run as often as you like. */
export function takeSnapshot(date = today()) {
  const accts = accountValues({ includeArchived: true });
  const upsert = db.prepare(
    "INSERT INTO snapshots(date, account_id, value) VALUES (?, ?, ?) ON CONFLICT(date, account_id) DO UPDATE SET value = excluded.value",
  );
  let value = 0,
    cost = 0;
  db.transaction(() => {
    for (const a of accts) {
      if (a.archived) {
        db.prepare("DELETE FROM snapshots WHERE date = ? AND account_id = ?").run(date, a.id);
        continue;
      }
      upsert.run(date, a.id, a.valueBase);
      // Portfolio = investment accounts' total value (cash + holdings) vs net deposits into them.
      if (a.isInvestment) {
        value += a.valueBase;
        cost += a.netDeposits;
      }
    }
    const hadPortfolio = value || cost || db.prepare("SELECT 1 FROM portfolio_snapshots LIMIT 1").get();
    if (hadPortfolio)
      db.prepare(
        "INSERT INTO portfolio_snapshots(date, value, cost) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET value = excluded.value, cost = excluded.cost",
      ).run(date, value, cost);
  })();
}
