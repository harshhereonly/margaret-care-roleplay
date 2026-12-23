CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  started TEXT NOT NULL,
  save INTEGER NOT NULL,
  mode TEXT NOT NULL,
  state TEXT NOT NULL,
  log TEXT NOT NULL,
  feedback TEXT,
  paused TEXT,
  resumed INTEGER NOT NULL DEFAULT 0,
  busy_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX conversations_started ON conversations (started);
-- Recordings of the few lines that never change, so they play at once and cost nothing.
CREATE TABLE audio (key TEXT PRIMARY KEY, data BLOB NOT NULL);
