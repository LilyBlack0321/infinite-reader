-- Standalone reading journal / notebook entries (Markdown essays per book).
-- Kept strictly separate from legacy `notes` so standalone notes never affect inline-note pagination.
CREATE TABLE reading_journals (
  id              TEXT PRIMARY KEY,
  book_id         TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title           TEXT NOT NULL DEFAULT '',
  content_md      TEXT,
  content_r2_key  TEXT,
  tags_json       TEXT NOT NULL DEFAULT '[]',
  word_count      INTEGER NOT NULL DEFAULT 0,
  agent_thread_id TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_reading_journals_book ON reading_journals(book_id, user_id, updated_at DESC);
