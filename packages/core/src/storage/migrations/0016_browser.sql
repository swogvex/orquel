-- Browser agents: a conversation may let its model use web pages; permission rules and approvals
-- know the browser categories (browse: open and read pages; act: click and type), and an approval
-- may belong to no project (a browser action in a chat without one). SQLite cannot change a CHECK,
-- so both tables are rebuilt with the same rows.
ALTER TABLE conversations ADD COLUMN browser INTEGER NOT NULL DEFAULT 0;

CREATE TABLE permission_rules_new (
  scope      TEXT NOT NULL CHECK (scope IN ('global', 'provider', 'project')),
  scope_id   TEXT NOT NULL,
  category   TEXT NOT NULL CHECK (category IN ('mode', 'read', 'write', 'delete', 'execute', 'network', 'browse', 'act')),
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id, category)
) STRICT;
INSERT INTO permission_rules_new SELECT scope, scope_id, category, value, updated_at FROM permission_rules;
DROP TABLE permission_rules;
ALTER TABLE permission_rules_new RENAME TO permission_rules;

CREATE TABLE approvals_new (
  id              TEXT PRIMARY KEY,
  created_at      INTEGER NOT NULL,
  provider        TEXT NOT NULL,
  model           TEXT NOT NULL,
  project_id      TEXT,
  conversation_id TEXT,
  task_id         TEXT,
  run_id          TEXT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('read', 'write', 'delete', 'execute', 'network', 'browse', 'act')),
  action          TEXT NOT NULL,
  resource        TEXT NOT NULL,
  preview         TEXT,
  rule            TEXT NOT NULL,
  untrusted       INTEGER NOT NULL DEFAULT 0,
  state           TEXT NOT NULL CHECK (state IN ('pending', 'allowed', 'denied', 'expired')),
  decided_at      INTEGER,
  always_entry    TEXT
) STRICT;
INSERT INTO approvals_new
  SELECT id, created_at, provider, model, project_id, conversation_id, task_id, run_id, category,
         action, resource, preview, rule, untrusted, state, decided_at, always_entry
  FROM approvals;
DROP TABLE approvals;
ALTER TABLE approvals_new RENAME TO approvals;
CREATE INDEX approvals_by_state ON approvals(state, created_at);
