-- Conversations are stored from now on: the model each one last talked to (picked again when it is
-- opened) and what an answer needs to be shown again after a restart.
ALTER TABLE conversations ADD COLUMN account_id TEXT;
ALTER TABLE conversations ADD COLUMN model TEXT;
ALTER TABLE conversations ADD COLUMN model_name TEXT;
ALTER TABLE conversations ADD COLUMN effort TEXT;

ALTER TABLE messages ADD COLUMN model_name TEXT;
ALTER TABLE messages ADD COLUMN provider TEXT;
ALTER TABLE messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN state TEXT NOT NULL DEFAULT 'done'
  CHECK (state IN ('streaming', 'done', 'cancelled', 'max_tokens', 'error'));
-- ProviderErrorInfo as JSON when state = 'error'.
ALTER TABLE messages ADD COLUMN error TEXT;

CREATE INDEX conversations_by_update ON conversations(updated_at);
