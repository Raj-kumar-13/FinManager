import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { config } from "../config.js";
import { db, getSetting, setSetting } from "../db.js";
import { ingestEmail } from "./inbox.js";
import { stripHtml } from "./parser.js";

export const imapEnabled = () => !!(config.imap.host && config.imap.user && config.imap.password);

export interface ImapStatus {
  configured: boolean;
  lastCheck: string | null;
  lastError: string | null;
  lastFetched: number;
}
export const imapStatus = (): ImapStatus => ({
  configured: imapEnabled(),
  lastCheck: getSetting<string | null>("imapLastCheck", null),
  lastError: getSetting<string | null>("imapLastError", null),
  lastFetched: getSetting("imapLastFetched", 0),
});

let polling = false;

/**
 * Polls the mailbox for messages from configured bank senders since the last
 * seen UID. Messages are never modified or deleted on the server.
 */
export async function pollImap(): Promise<ImapStatus> {
  if (!imapEnabled() || polling) return imapStatus();
  polling = true;
  const client = new ImapFlow({
    host: config.imap.host,
    port: config.imap.port,
    secure: config.imap.port === 993,
    auth: { user: config.imap.user, pass: config.imap.password },
    logger: false,
  });
  // imapflow emits 'error' on socket failures; without a listener Node would crash the server.
  client.on("error", (e: Error) => console.warn("[imap] connection error:", e.message));
  let fetched = 0;
  try {
    const senders = (db.prepare("SELECT DISTINCT sender FROM parse_rules WHERE enabled = 1 AND sender != ''").all() as { sender: string }[]).map((r) => r.sender);
    if (!senders.length) throw new Error("Add at least one parsing rule with a sender address");
    await client.connect();
    const lock = await client.getMailboxLock(config.imap.mailbox);
    try {
      // If the mailbox was rebuilt (UIDVALIDITY changed), old UIDs are meaningless — start over.
      const mb = client.mailbox;
      const validity = mb && typeof mb === "object" ? String(mb.uidValidity) : "";
      if (validity && getSetting<string>("imapUidValidity", "") !== validity) {
        setSetting("imapUidValidity", validity);
        setSetting("imapLastUid", 0);
      }
      const lastUid = getSetting<number>("imapLastUid", 0);
      // First run: only look back 14 days so we don't import years of history.
      const since = new Date(Date.now() - 14 * 86_400_000);
      const uids = new Set<number>();
      for (const sender of senders) {
        const found = await client.search(lastUid ? { from: sender, uid: `${lastUid + 1}:*` } : { from: sender, since }, { uid: true });
        for (const u of found || []) if (u > lastUid) uids.add(u);
      }
      for (const uid of [...uids].sort((a, b) => a - b)) {
        try {
          const msg = await client.fetchOne(String(uid), { source: true, uid: true, size: true }, { uid: true });
          // Bank alerts are small; skip anything huge rather than parsing it.
          if (msg && msg.source && msg.source.length < 512 * 1024) {
            const mail = await simpleParser(msg.source);
            const text = mail.text?.trim() || (mail.html ? stripHtml(mail.html) : "");
            await ingestEmail({
              messageId: mail.messageId ?? `imap-${validity}-${uid}`,
              // Match rules against the address only — display names are attacker-controlled.
              from: mail.from?.value?.[0]?.address ?? mail.from?.text ?? "",
              subject: mail.subject ?? "",
              text,
              date: mail.date?.toISOString(),
            });
            fetched++;
          }
        } catch (e) {
          console.warn(`[imap] skipping uid ${uid}:`, (e as Error).message);
        }
        // Save progress per message so one bad email can't block every later poll.
        setSetting("imapLastUid", uid);
      }
    } finally {
      lock.release();
    }
    await client.logout();
    setSetting("imapLastError", null);
  } catch (e) {
    setSetting("imapLastError", (e as Error).message);
    console.warn("[imap]", (e as Error).message);
    client.close();
  } finally {
    polling = false;
    setSetting("imapLastCheck", new Date().toISOString());
    setSetting("imapLastFetched", fetched);
  }
  return imapStatus();
}
