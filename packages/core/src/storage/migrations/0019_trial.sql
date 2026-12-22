-- The free trial that starts at launch: when it began and the latest moment seen (so moving the
-- clock back gains nothing). Main keeps a second copy outside this file. At most one row.
CREATE TABLE trial (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  started INTEGER NOT NULL,
  seen    INTEGER NOT NULL CHECK (seen >= started)
) STRICT;
