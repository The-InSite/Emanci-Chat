-- Shared fixed-window counters for unauthenticated endpoints (see globalLimit in src/index.ts).
CREATE TABLE IF NOT EXISTS rate_limits (
  k   TEXT PRIMARY KEY,
  win INTEGER NOT NULL,
  n   INTEGER NOT NULL
);
