// Retention and deletion rules, written against a minimal SQL interface so they run in tests on a real SQLite.
import { LIMITS } from "./protocol";

export interface Sql { exec(query: string, ...bindings: any[]): { toArray(): any[] } }
const DAY = 86_400_000;

/** Daily housekeeping: drop old messages/images/PR notes, orphaned reactions, and anything beyond the per-room message cap. */
export function pruneRoom(sql: Sql, now: number): void {
  sql.exec(`DELETE FROM messages WHERE ts < ?`, now - LIMITS.retentionDays * DAY);
  sql.exec(`DELETE FROM images WHERE ts < ?`, now - LIMITS.retentionDays * DAY);
  sql.exec(`DELETE FROM reactions WHERE seq NOT IN (SELECT seq FROM messages)`);
  sql.exec(`DELETE FROM blocks WHERE kind = 'mute' AND until > 0 AND until < ?`, now);      // a mute that ran out; bans stay until restored
  sql.exec(`DELETE FROM reports WHERE ts < ?`, now - LIMITS.retentionDays * DAY);            // reports go with the messages they are about
  sql.exec(`DELETE FROM mod_log WHERE ts < ?`, now - 90 * DAY);                  // the moderation log is kept a little longer than messages
  sql.exec(`DELETE FROM prs WHERE ts < ?`, now - 60 * DAY);
  sql.exec(`DELETE FROM ci_state WHERE ts < ?`, now - 60 * DAY);
  sql.exec(`DELETE FROM messages WHERE seq <= (SELECT seq FROM messages ORDER BY seq DESC LIMIT 1 OFFSET ?)`, LIMITS.retentionMessages);
  sql.exec(`DELETE FROM reactions WHERE seq NOT IN (SELECT seq FROM messages)`);   // the cap above can orphan more reactions
}

/** Deleting a message also deletes the pictures it carried, but only ones its author uploaded. */
export function deleteMessageImages(sql: Sql, seq: number, authorId: string): void {
  const row = sql.exec(`SELECT ctx FROM messages WHERE seq = ?`, seq).toArray()[0] as { ctx?: string } | undefined;
  let ctx: any[] = []; try { ctx = JSON.parse(row?.ctx ?? "[]"); } catch { /* unreadable context: nothing to remove */ }
  if (!Array.isArray(ctx)) return;
  for (const a of ctx) if (a?.kind === "image" && typeof a.id === "string" && /^[0-9a-f]{32}$/.test(a.id)) sql.exec(`DELETE FROM images WHERE id = ? AND uploader = ?`, a.id, authorId);
}
