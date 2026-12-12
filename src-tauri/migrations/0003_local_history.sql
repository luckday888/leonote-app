-- 0003_local_history：本地历史版本表
-- 历史版本只落本地 SQLite，离线可读写；一经发布只增不改。

CREATE TABLE IF NOT EXISTS note_histories (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  note_pid      TEXT NOT NULL,
  version       INTEGER NOT NULL,
  title         TEXT NOT NULL DEFAULT '',
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  content       TEXT,
  rendered_html TEXT,
  UNIQUE(note_pid, version)
);

CREATE INDEX IF NOT EXISTS idx_note_histories_note
  ON note_histories(note_pid, version DESC);
