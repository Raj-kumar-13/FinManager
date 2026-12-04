import { Hono } from "hono";
import { z } from "zod";
import { allCashback, cashbackFor, rewardRulesSchema, saveRewards } from "../services/cashback.js";
import { body, idParam } from "./util.js";

/** Credit-card cashback / rewards tracking. */
export const cashback = new Hono();

/** Every active card's cashback summary (current period, last 4 periods, year to date). */
cashback.get("/cashback", (c) => c.json(allCashback()));

cashback.get("/cards/:id/cashback", (c) => c.json(cashbackFor(idParam(c))));

/** Save a card's cashback rules; `{ rules: null }` removes them. */
cashback.put("/cards/:id/rewards", async (c) => {
  const { rules } = await body(c, z.object({ rules: rewardRulesSchema.nullable() }));
  const id = idParam(c);
  saveRewards(id, rules);
  return c.json(cashbackFor(id));
});
