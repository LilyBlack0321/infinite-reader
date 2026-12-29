-- Desk canvas cards backed by Excalidraw scene JSON.
-- Kept separate from legacy `notes` so cards never perturb inline-note pagination signatures.
CREATE TABLE canvas_items (
  id              TEXT PRIMARY KEY,
  book_id         TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  annotation_id   TEXT,
  anchor_json     TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  card_kind       TEXT NOT NULL DEFAULT 'table', -- table | timeline | diagram | freeform
  spec_json       TEXT,
  scene_json      TEXT,
  scene_r2_key    TEXT,
  citations_json  TEXT NOT NULL DEFAULT '[]',
  agent_thread_id TEXT,
  side            TEXT NOT NULL DEFAULT 'right', -- left | right | free
  offset_x        REAL NOT NULL DEFAULT 0,
  offset_y        REAL NOT NULL DEFAULT 0,
  width           REAL NOT NULL DEFAULT 7.6,
  rotation        REAL NOT NULL DEFAULT -0.022,
  z               INTEGER NOT NULL DEFAULT 0,
  pinned          INTEGER NOT NULL DEFAULT 0,
  collapsed       INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'ready', -- running | ready | failed
  error           TEXT,
  user_edited     INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_canvas_items_book ON canvas_items(book_id, user_id);
