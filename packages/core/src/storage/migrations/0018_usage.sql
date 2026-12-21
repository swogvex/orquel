-- Usage and spend. One row per request a provider answered, with the tokens it reported and what
-- that cost at list prices when the answer arrived (USD; NULL = nobody states the price). Kept with
-- its account: disconnecting the account deletes its rows.
CREATE TABLE usage (
  id         INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  model      TEXT NOT NULL,
  input      INTEGER NOT NULL CHECK (input >= 0),
  output     INTEGER NOT NULL CHECK (output >= 0),
  cost       REAL CHECK (cost IS NULL OR cost >= 0),
  at         INTEGER NOT NULL
) STRICT;
CREATE INDEX usage_by_account ON usage(account_id, at);
CREATE INDEX usage_by_time ON usage(at);

-- Monthly spend cap per account (USD; NULL = none) and the share of it that warns first.
ALTER TABLE accounts ADD COLUMN cap REAL CHECK (cap IS NULL OR cap > 0);
ALTER TABLE accounts ADD COLUMN cap_warn INTEGER NOT NULL DEFAULT 80 CHECK (cap_warn BETWEEN 1 AND 100);

-- What happens when an account reaches its cap: pause its work and say so (default), the same and
-- name another account of the provider that still has room, or only warn. One row.
CREATE TABLE usage_settings (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  cap_policy TEXT NOT NULL CHECK (cap_policy IN ('pause', 'suggest', 'warn'))
) STRICT;
INSERT INTO usage_settings (id, cap_policy) VALUES (1, 'pause');
