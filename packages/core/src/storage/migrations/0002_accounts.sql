-- Provider accounts and their cached model lists. No secrets here: keys live in main's secret store
-- under "account:<id>".

CREATE TABLE accounts (
  id         TEXT PRIMARY KEY,
  provider   TEXT NOT NULL,
  alias      TEXT NOT NULL,
  preferred  INTEGER NOT NULL DEFAULT 0 CHECK (preferred IN (0, 1)),
  key_hint   TEXT,
  created_at INTEGER NOT NULL,
  limits     TEXT -- JSON ApiLimits as the provider's headers last stated them
) STRICT;
CREATE INDEX accounts_by_provider ON accounts(provider, created_at);

CREATE TABLE models_cache (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  fetched_at INTEGER NOT NULL,
  models     TEXT NOT NULL -- JSON ModelInfo[]
) STRICT;
