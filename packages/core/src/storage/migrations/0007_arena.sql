-- Personal arena: every answer kept in compare, with the models it was compared against.
-- chosen and candidates are JSON ({provider, model, name} and an array of them).
CREATE TABLE arena_choices (
  id         TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  blind      INTEGER NOT NULL CHECK (blind IN (0, 1)),
  chosen     TEXT NOT NULL,
  candidates TEXT NOT NULL
) STRICT;
