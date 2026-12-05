-- Tasks that build on each other: a coordinator plan (or a recipe) is a set of tasks where a task waits
-- for the ones it depends on and gets their results; a task that writes files names them, and two
-- tasks never hold the same path at once. Recipes keep a plan's steps to run again.
ALTER TABLE tasks ADD COLUMN depends_on TEXT NOT NULL DEFAULT '[]'; -- JSON task ids
ALTER TABLE tasks ADD COLUMN resources TEXT NOT NULL DEFAULT '[]'; -- JSON paths, held while it runs
ALTER TABLE tasks ADD COLUMN plan_id TEXT; -- the tasks of one approved plan share it
-- The coordinator's last task of a plan: its prompt is the user's request; the engine adds how to combine.
ALTER TABLE tasks ADD COLUMN final INTEGER NOT NULL DEFAULT 0 CHECK (final IN (0, 1));

CREATE TABLE recipes (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  steps      TEXT NOT NULL, -- JSON PlanStep[]
  created_at INTEGER NOT NULL
) STRICT;
