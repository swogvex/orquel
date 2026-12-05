-- Project folders: the only places agents may work. `path` is the canonical (real) path; two projects
-- never overlap. Permission rules: one value per category and scope; the most specific scope wins
-- (project > provider > global), and the mode sets the defaults when no rule says otherwise.
CREATE TABLE projects (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  path       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE permission_rules (
  scope      TEXT NOT NULL CHECK (scope IN ('global', 'provider', 'project')),
  scope_id   TEXT NOT NULL, -- '' for global, a provider id, or a project id
  category   TEXT NOT NULL CHECK (category IN ('mode', 'read', 'write', 'delete', 'execute', 'network')),
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id, category)
) STRICT;
