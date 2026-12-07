-- The project folder a conversation's model may work in with file tools; NULL = chat only.
-- An answer's tool steps (JSON) show what its model did there.
-- Removing a project clears it here (core), so no foreign key is needed.
ALTER TABLE conversations ADD COLUMN project_id TEXT;
ALTER TABLE messages ADD COLUMN steps TEXT;
