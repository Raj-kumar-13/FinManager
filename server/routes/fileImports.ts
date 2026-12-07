import { Hono, type Context } from "hono";
import { z } from "zod";
import { HttpError } from "../services/inbox.js";
import { readTable } from "../services/fileImports/common.js";
import { commitMoneyManager, previewMoneyManager } from "../services/fileImports/moneyManager.js";
import { commitBroker, previewBroker } from "../services/fileImports/broker.js";
import { listBatches, undoBatch } from "../services/fileImports/batches.js";
import { pdfLines } from "../services/fileImports/pdf.js";
import { parseMoomooStatement, parseStatement } from "../services/fileImports/statements.js";
import { commitStatement, previewStatement } from "../services/fileImports/reconcile.js";

/** Money Manager, broker and bank/card statement imports (preview → commit → undo). Uploads live under /api/import/ for the larger body limit. */
export const fileImports = new Hono();

async function attachment(c: Context) {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!(file instanceof File)) throw new HttpError(400, "Attach a file");
  if (file.size > 15 * 1024 * 1024) throw new HttpError(413, "File too large (15 MB max)");
  return { form, file, isPdf: /\.pdf$/i.test(file.name) || file.type === "application/pdf" };
}

async function upload(c: Context) {
  const { form, file } = await attachment(c);
  const rows = readTable(await file.arrayBuffer(), file.name);
  if (!rows.length) throw new HttpError(422, "The file is empty");
  return { form, rows, filename: file.name };
}

/** Broker files: CSV / Excel exports, or a moomoo monthly statement PDF. */
async function brokerUpload(c: Context) {
  const { form, file, isPdf } = await attachment(c);
  const buf = await file.arrayBuffer();
  if (isPdf) {
    const parsed = parseMoomooStatement(await pdfLines(buf));
    if (!parsed) throw new HttpError(422, "This PDF isn't a moomoo monthly statement. For other brokers, export a CSV.");
    return { form, input: parsed, filename: file.name };
  }
  const rows = readTable(buf, file.name);
  if (!rows.length) throw new HttpError(422, "The file is empty");
  return { form, input: rows, filename: file.name };
}

/** Bank / card statement PDFs: null when it isn't a layout read exactly (the caller falls back to the AI reader). */
async function statementUpload(c: Context) {
  const { form, file, isPdf } = await attachment(c);
  if (!isPdf) throw new HttpError(400, "Statements are read from the bank's PDF");
  const lines = await pdfLines(await file.arrayBuffer());
  return { form, filename: file.name, stmt: parseStatement(lines), broker: !!parseMoomooStatement(lines) };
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
  const { form, input, filename } = await brokerUpload(c);
  const accountId = Number(form.accountId) || null;
  return c.json(previewBroker(input, filename, accountId));
});
fileImports.post("/import/broker/commit", async (c) => {
  const { form, input: rows, filename } = await brokerUpload(c);
  const accountId = Number(form.accountId);
  if (!accountId) throw new HttpError(400, "Choose which brokerage account this file is for");
  const { symbolMap, overrides } = jsonField(form.mapping, brokerMapping);
  return c.json(await commitBroker(rows, filename, { accountId, symbolMap, overrides, depositAccountId: Number(form.depositAccountId) || null }), 201);
});

const decisions = z.object({
  accountId: z.number().int().positive(),
  section: z.string().max(40),
  skip: z.array(z.string().max(64)).max(20_000).default([]),
  restore: z.array(z.string().max(64)).max(20_000).default([]),
  keep: z.array(z.string().max(64)).max(20_000).default([]),
  remove: z.array(z.number().int().positive()).max(20_000).default([]),
  setOpening: z.boolean().default(false),
  merchants: z.record(z.string().max(64), z.string().max(200)).default({}),
  choices: z
    .record(z.string().max(64), z.union([z.object({ categoryId: z.number().int().positive().nullable() }), z.object({ transfer: z.union([z.number().int().positive(), z.literal("outside")]) })]))
    .default({}),
});

fileImports.post("/import/statement/preview", async (c) => {
  const { form, filename, stmt, broker } = await statementUpload(c);
  if (!stmt) return c.json({ recognized: false, broker });
  return c.json(previewStatement(stmt, filename, { section: typeof form.section === "string" ? form.section : null, accountId: Number(form.accountId) || null }));
});
fileImports.post("/import/statement/commit", async (c) => {
  const { form, filename, stmt } = await statementUpload(c);
  if (!stmt) throw new HttpError(422, "This statement layout isn't supported");
  return c.json(commitStatement(stmt, filename, jsonField(form.decisions, decisions)), 201);
});

fileImports.get("/imports", (c) => c.json(listBatches()));
fileImports.delete("/imports/:id", (c) => c.json(undoBatch(c.req.param("id"))));
