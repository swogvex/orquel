-- Unsent text, kept per conversation (or per new conversation, by the id it will get), so a draft
-- survives a restart. In the encrypted database like the messages themselves.
CREATE TABLE drafts (
  key        TEXT PRIMARY KEY,
  text       TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
