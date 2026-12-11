-- Skills (with every saved version), MCP servers, memory, and the `mcp` permission category.
-- A skill applies at one scope; `target` names what it applies to ('' for global): a provider id,
-- an account id, a model id, a project id or a conversation id. Its SKILL.md body is versioned here;
-- any other files it came with live in <data>/skills/<id>/.
CREATE TABLE skills (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  scope       TEXT NOT NULL CHECK (scope IN ('global', 'provider', 'account', 'model', 'project', 'conversation')),
  target      TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('instruction', 'tool', 'workflow')),
  enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  version     INTEGER NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('new', 'file', 'folder', 'zip', 'github')),
  origin      TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;
CREATE INDEX skills_by_scope ON skills(scope, target);

CREATE TABLE skill_versions (
  skill_id   TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (skill_id, version)
) STRICT;

-- stdio servers run `command` with `args` (JSON string[]); http servers are reached at `url`.
-- `secrets` lists the names (env variables or headers) whose values main keeps in the secrets file.
CREATE TABLE mcp_servers (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  transport  TEXT NOT NULL CHECK (transport IN ('stdio', 'http')),
  command    TEXT,
  args       TEXT NOT NULL DEFAULT '[]',
  url        TEXT,
  secrets    TEXT NOT NULL DEFAULT '[]',
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at INTEGER NOT NULL
) STRICT;

-- Memory: facts the user keeps, sent only in projects that turned it on, never to excluded providers.
CREATE TABLE memory_facts (
  id         TEXT PRIMARY KEY,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE memory_excluded (provider TEXT PRIMARY KEY) STRICT;
ALTER TABLE projects ADD COLUMN memory INTEGER NOT NULL DEFAULT 0;

-- What shaped an answer (skills applied and why, memory used, notes), JSON, shown with it.
ALTER TABLE messages ADD COLUMN context TEXT;

-- SQLite cannot change a CHECK, so both tables are rebuilt with the same rows plus `mcp`.
CREATE TABLE permission_rules_new (
  scope      TEXT NOT NULL CHECK (scope IN ('global', 'provider', 'project')),
  scope_id   TEXT NOT NULL,
  category   TEXT NOT NULL CHECK (category IN ('mode', 'read', 'write', 'delete', 'execute', 'network', 'browse', 'act', 'mcp')),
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
  category        TEXT NOT NULL CHECK (category IN ('read', 'write', 'delete', 'execute', 'network', 'browse', 'act', 'mcp')),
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
