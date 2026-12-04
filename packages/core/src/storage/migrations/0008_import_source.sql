-- Imported conversations remember where they came from (chatgpt / claude and the id there), so
-- importing the same export again adds only what is new.
ALTER TABLE conversations ADD COLUMN source TEXT;
ALTER TABLE conversations ADD COLUMN source_id TEXT;
CREATE UNIQUE INDEX conversations_by_source ON conversations(source, source_id)
  WHERE source IS NOT NULL;
