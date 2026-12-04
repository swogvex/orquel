-- Tasks run in the background, one model call per step, through a queue per provider. Every step is
-- written before and after it runs, so a crash leaves a record of what was in flight.
CREATE TABLE tasks (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  prompt        TEXT NOT NULL,
  account_id    TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  effort        TEXT,
  state         TEXT NOT NULL CHECK (state IN ('queued', 'running', 'waiting_approval', 'paused',
                  'interrupted', 'resumable', 'failed', 'done', 'cancelled')),
  error         TEXT, -- JSON ProviderErrorInfo of the last failure
  result        TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  attempts      INTEGER NOT NULL DEFAULT 0,
  retry_at      INTEGER, -- not before this time (rate limit back-off)
  created_at    INTEGER NOT NULL,
  started_at    INTEGER,
  finished_at   INTEGER
) STRICT;
CREATE INDEX tasks_by_state ON tasks(state, created_at);

CREATE TABLE task_steps (
  id           TEXT PRIMARY KEY,
  task_id      TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,
  kind         TEXT NOT NULL, -- 'model' for now; tool steps arrive with permissions
  side_effects INTEGER NOT NULL CHECK (side_effects IN (0, 1)),
  inputs_hash  TEXT NOT NULL,
  state        TEXT NOT NULL CHECK (state IN ('running', 'done', 'failed', 'cancelled', 'interrupted')),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  UNIQUE (task_id, seq)
) STRICT;
