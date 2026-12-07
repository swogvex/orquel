-- Agent actions that wait for the user's yes, the originals of files an agent changed (for undo),
-- and the activity log's columns for agent actions (who, where, what, which rule, what happened).
CREATE TABLE approvals (
  id              TEXT PRIMARY KEY,
  created_at      INTEGER NOT NULL,
  provider        TEXT NOT NULL,
  model           TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  conversation_id TEXT,
  task_id         TEXT,
  run_id          TEXT NOT NULL, -- the answer or task step that asked; its changes undo together
  category        TEXT NOT NULL CHECK (category IN ('read', 'write', 'delete', 'execute', 'network')),
  action          TEXT NOT NULL,
  resource        TEXT NOT NULL, -- path inside the project, never absolute
  preview         TEXT,          -- what would change (capped), shown as text only
  rule            TEXT NOT NULL, -- why it asks: mode, global, provider, project, askAll, untrusted
  untrusted       INTEGER NOT NULL DEFAULT 0,
  state           TEXT NOT NULL CHECK (state IN ('pending', 'allowed', 'denied', 'expired')),
  decided_at      INTEGER
) STRICT;
CREATE INDEX approvals_by_state ON approvals(state, created_at);

CREATE TABLE snapshots (
  run_id     TEXT NOT NULL,
  project_id TEXT NOT NULL,
  path       TEXT NOT NULL COLLATE NOCASE, -- inside the project
  existed    INTEGER NOT NULL,             -- 0: the agent created it, undo removes it
  stored     TEXT,                         -- copy of the original under the data folder
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, project_id, path)
) STRICT;

ALTER TABLE activity_log ADD COLUMN model TEXT;
ALTER TABLE activity_log ADD COLUMN project_id TEXT;
ALTER TABLE activity_log ADD COLUMN conversation_id TEXT;
ALTER TABLE activity_log ADD COLUMN task_id TEXT;
ALTER TABLE activity_log ADD COLUMN resource TEXT;
ALTER TABLE activity_log ADD COLUMN rule TEXT;
ALTER TABLE activity_log ADD COLUMN decision TEXT CHECK (decision IN ('free', 'allowed', 'denied', 'blocked'));
ALTER TABLE activity_log ADD COLUMN result TEXT CHECK (result IN ('ok', 'failed'));
