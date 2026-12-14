import { Hono } from "hono";
import { z } from "zod";
import { cardSummaries } from "../services/cards.js";
import { createPlacement, deletePlacement, listPlacements, maturePlacement, updatePlacement } from "../services/placements.js";
import { historyChanged, scheduleRebuild } from "../services/history.js";
import { db } from "../db.js";
import { takeSnapshot } from "../services/snapshots.js";
import { bookCpf, cpfOverview, saveCpfSettings } from "../services/cpf.js";
import { body, idParam, zCents, zDate } from "./util.js";

/** Credit-card billing cycles and T-bills / fixed deposits. */
export const cardsDeposits = new Hono();

cardsDeposits.get("/cards", (c) => c.json(cardSummaries()));

const placementSchema = z.object({
  accountId: z.number().int().positive(),
  kind: z.enum(["tbill", "fd", "ssb", "bond", "other"]),
  label: z.string().trim().max(60).default(""),
  startDate: zDate,
  maturityDate: zDate,
  principal: zCents.positive(),
  maturityValue: zCents.positive(),
  rate: z.number().min(0).max(1).nullish(),
  fromAccountId: z.number().int().positive().nullish(),
  payoutAccountId: z.number().int().positive().nullish(),
  trackingOnly: z.boolean().optional().default(false),
});

cardsDeposits.get("/placements", (c) => c.json(listPlacements()));

cardsDeposits.post("/placements", async (c) => {
  const p = await body(c, placementSchema);
  const id = createPlacement(p);
  takeSnapshot();
  scheduleRebuild(p.startDate);
  return c.json({ id }, 201);
});

cardsDeposits.put("/placements/:id", async (c) => {
  const p = await body(c, placementSchema);
  const id = idParam(c);
  const old = db.prepare("SELECT start_date FROM placements WHERE id = ?").get(id) as { start_date: string } | undefined;
  updatePlacement(id, p);
  takeSnapshot();
  historyChanged(old?.start_date, p.startDate); // from the earlier start: moving it later removes past bookings
  return c.json({ ok: true });
});

cardsDeposits.post("/placements/:id/mature", async (c) => {
  const o = await body(c, z.object({ date: zDate.optional(), amount: zCents.positive().optional() }));
  const id = idParam(c);
  const p = db.prepare("SELECT maturity_date FROM placements WHERE id = ?").get(id) as { maturity_date: string } | undefined;
  maturePlacement(id, o);
  takeSnapshot();
  historyChanged(o.date, p?.maturity_date); // an overdue maturity is booked on its (past) maturity date
  return c.json({ ok: true });
});

cardsDeposits.delete("/placements/:id", (c) => {
  const start = deletePlacement(idParam(c));
  takeSnapshot();
  if (start) scheduleRebuild(start);
  return c.json({ ok: true });
});

// ── CPF auto-contributions ────────────────────────────────────────────────
cardsDeposits.get("/cpf", (c) => c.json(cpfOverview()));

cardsDeposits.put("/cpf", async (c) => {
  const s = await body(
    c,
    z.object({
      enabled: z.boolean(),
      accountId: z.number().int().positive().nullable(),
      mode: z.enum(["salary", "fixed"]),
      fixedAmount: zCents.min(0).default(0),
      day: z.number().int().min(1).max(28),
      since: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      asIncome: z.boolean().default(false),
      otherDeductions: zCents.min(0).max(1000_00).default(0),
    }),
  );
  saveCpfSettings(s);
  const booked = bookCpf();
  if (booked) scheduleRebuild(`${s.since}-01`);
  return c.json({ ...cpfOverview(), booked });
});
