-- Each chat that writes in a git project gets its own worktree; the user reviews and applies its
-- changes (owner OK, 2026-12-08). On by default, with a switch per project.
ALTER TABLE projects ADD COLUMN isolate INTEGER NOT NULL DEFAULT 1;

CREATE TABLE worktrees (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  repo            TEXT NOT NULL, -- the repository's top folder (the project or one of its parents)
  prefix          TEXT NOT NULL, -- the project inside the repository, '' or 'a/b/'
  path            TEXT NOT NULL, -- the worktree's real path, under the data folder
  gitfile         TEXT NOT NULL, -- its .git file as git wrote it: any change is refused
  branch          TEXT NOT NULL,
  base            TEXT NOT NULL, -- commit holding the project as it was, uncommitted changes too
  created_at      INTEGER NOT NULL,
  UNIQUE (conversation_id, project_id)
) STRICT;

-- Originals kept for undo of a change made inside a worktree (null: in the project folder).
ALTER TABLE snapshots ADD COLUMN worktree_id TEXT;
