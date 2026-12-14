CREATE TABLE users (
  user_id TEXT PRIMARY KEY, login TEXT NOT NULL, avatar TEXT NOT NULL, created_at INTEGER NOT NULL
);
-- one row per refresh token; rotated on every use. `used` rows are kept to detect replay.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, family_id TEXT NOT NULL, user_id TEXT NOT NULL,
  refresh_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sessions_family ON sessions(family_id);
CREATE TABLE github_tokens (
  user_id TEXT PRIMARY KEY, access_enc TEXT NOT NULL, refresh_enc TEXT, expires_at INTEGER
);
