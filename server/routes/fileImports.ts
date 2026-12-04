import { Hono, type Context } from "hono";
import { z } from "zod";
import { HttpError } from "../services/inbox.js";
import { readTable } from "../services/fileImports/common.js";
import { commitMoneyManager, previewMoneyManager } from "../services/fileImports/moneyManager.js";
import { commitBroker, previewBroker } from "../services/fileImports/broker.js";
import { listBatches, undoBatch } from "../services/fileImports/batches.js";

/** Money Manager & broker statement imports (preview → commit → undo). Uploads live under /api/import/ for the larger body limit. */
export const fileImports = new Hono();

async function upload(c: Context) {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!(file instanceof File)) throw new HttpError(400, "Attach a file");
  if (file.size > 15 * 1024 * 1024) throw new HttpError(413, "File too large (15 MB max)");
  const rows = readTable(await file.arrayBuffer(), file.name);
  if (!rows.length) throw new HttpError(422, "The file is empty");
  return { form, rows, filename: file.name };
}

function jsonField<T extends z.ZodType>(raw: unknown, schema: T): z.infer<T> {
  let v: unknown;
  try {
    v = JSON.parse(typeof raw === "string" ? raw : "{}");
  } catch {
    throw new HttpError(400, "Invalid mapping");
  }
  const r = schema.safeParse(v);
  if (!r.success) throw new HttpError(400, r.error.issues[0]?.message ?? "Invalid mapping");
  return r.data;
}

const accountTarget = z.union([
  z.number().int().positive(),
  z.object({ create: z.object({ name: z.string().max(80), type: z.string().max(20), currency: z.string().regex(/^[A-Z]{3}$/) }) }),
  z.null(),
]);
/** Per-row review choices, keyed by preview row id. */
const overrides = z
  .record(
    z.string().max(64),
    z.object({ skip: z.boolean().optional(), merchant: z.string().max(200).optional(), note: z.string().max(1000).optional() }),
  )
  .refine((o) => Object.keys(o).length <= 50_000, "Too many row changes")
  .default({});
const mmMapping = z.object({
  accountMap: z.record(z.string(), accountTarget),
  categoryMap: z.record(z.string(), z.union([z.number().int().positive(), z.literal("create"), z.null()])),
  subcategoryMap: z.record(z.string(), z.union([z.number().int().positive(), z.literal("create"), z.literal("parent")])).default({}),
  overrides,
});
const brokerMapping = z.object({ symbolMap: z.record(z.string(), z.string().max(24)).default({}), overrides });

fileImports.post("/import/moneymanager/preview", async (c) => {
  const { rows, filename } = await upload(c);
  return c.json(previewMoneyManager(rows, filename));
});
fileImports.post("/import/moneymanager/commit", async (c) => {
  const { form, rows, filename } = await upload(c);
  return c.json(commitMoneyManager(rows, filename, jsonField(form.mapping, mmMapping)), 201);
});

fileImports.post("/import/broker/preview", async (c) => {
  const { form, rows, filename } = await upload(c);
  const accountId = Number(form.accountId) || null;
  return c.json(previewBroker(rows, filename, accountId));
});
fileImports.post("/import/broker/commit", async (c) => {
  const { form, rows, filename } = await upload(c);
  const accountId = Number(form.accountId);
  if (!accountId) throw new HttpError(400, "Choose which brokerage account this file is for");
  const { symbolMap, overrides } = jsonField(form.mapping, brokerMapping);
  return c.json(await commitBroker(rows, filename, { accountId, symbolMap, overrides, depositAccountId: Number(form.depositAccountId) || null }), 201);
});

fileImports.get("/imports", (c) => c.json(listBatches()));
fileImports.delete("/imports/:id", (c) => c.json(undoBatch(c.req.param("id"))));
