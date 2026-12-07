import { HttpError } from "../inbox.js";

/** One visual line of a PDF page: text items with their x position, left to right. */
export interface PdfLine {
  page: number;
  y: number;
  items: { x: number; s: string }[];
}

export const lineText = (l: PdfLine) => l.items.map((i) => i.s).join(" ");

/**
 * Text of a PDF as positioned lines (pages in order, top to bottom). Statement tables are read by column
 * position, which plain text extraction loses. Items within 2pt vertically share a line.
 */
export async function pdfLines(buf: ArrayBuffer | Uint8Array): Promise<PdfLine[]> {
  const { getDocumentProxy } = await import("unpdf");
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf));
  } catch (e) {
    if ((e as Error).name === "PasswordException") throw new HttpError(422, "This PDF is password-protected. Open it and save a copy without the password, then try again.");
    throw new HttpError(422, "Couldn't open this PDF. Download the statement again and retry.");
  }
  const out: PdfLine[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    const items = tc.items
      .filter((it): it is Extract<typeof it, { str: string }> => "str" in it && !!it.str.trim())
      .map((it) => ({ x: Math.round(it.transform[4]), y: Math.round(it.transform[5]), s: it.str.replace(/\s+/g, " ").trim() }))
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: PdfLine[] = [];
    for (const it of items) {
      const last = lines[lines.length - 1];
      if (last && last.y - it.y <= 2) last.items.push({ x: it.x, s: it.s });
      else lines.push({ page: p, y: it.y, items: [{ x: it.x, s: it.s }] });
    }
    for (const l of lines) l.items.sort((a, b) => a.x - b.x);
    out.push(...lines);
  }
  if (!out.length) throw new HttpError(422, "This PDF has no text layer (scanned image?). Download the e-statement from your bank instead.");
  return out;
}
