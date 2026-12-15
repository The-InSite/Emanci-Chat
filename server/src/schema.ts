// Room storage schema (one Durable Object = one room). Shared by the room and by tests that run it on a real SQLite.
export const ROOM_SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, client_id TEXT NOT NULL,
      author_id TEXT NOT NULL, author_login TEXT NOT NULL, author_avatar TEXT NOT NULL,
      body TEXT NOT NULL, ctx TEXT NOT NULL DEFAULT '[]', mentions TEXT NOT NULL DEFAULT '[]',
      reply_to INTEGER, ts INTEGER NOT NULL, edited_at INTEGER, deleted INTEGER NOT NULL DEFAULT 0,
      UNIQUE (author_id, client_id))`,
  `CREATE INDEX IF NOT EXISTS messages_ts ON messages(ts)`,
  `CREATE TABLE IF NOT EXISTS members (
      user_id TEXT PRIMARY KEY, login TEXT NOT NULL, avatar TEXT NOT NULL,
      last_seen INTEGER NOT NULL DEFAULT 0, last_read_seq INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS used_tickets (jti TEXT PRIMARY KEY, exp INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS leaves (user_id TEXT PRIMARY KEY, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY, uploader TEXT NOT NULL, mime TEXT NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL,
      size INTEGER NOT NULL, data BLOB NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS images_ts ON images(ts)`,
  `CREATE TABLE IF NOT EXISTS prs (number INTEGER PRIMARY KEY, author TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ci_state (id TEXT PRIMARY KEY, state TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS mod_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor_id TEXT NOT NULL, actor_login TEXT NOT NULL, action TEXT NOT NULL, target_seq INTEGER, target_id TEXT, target_login TEXT)`,
  // kind "mute": cannot post until `until` (0 = until a moderator unmutes). kind "ban": removed from the room until restored.
  `CREATE TABLE IF NOT EXISTS blocks (user_id TEXT PRIMARY KEY, login TEXT NOT NULL, kind TEXT NOT NULL, until INTEGER NOT NULL DEFAULT 0, by_login TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, seq INTEGER NOT NULL, reporter_id TEXT NOT NULL, reporter_login TEXT NOT NULL,
      target_id TEXT NOT NULL, target_login TEXT NOT NULL, reason TEXT NOT NULL, excerpt TEXT NOT NULL, resolved_by TEXT, resolved_at INTEGER, UNIQUE (seq, reporter_id))`,
  `CREATE TABLE IF NOT EXISTS reactions (seq INTEGER NOT NULL, user_id TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY (seq, user_id, emoji))`,
];
