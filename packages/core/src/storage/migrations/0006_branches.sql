-- Branches: each message points at the one it follows, and a conversation remembers which branch is
-- on screen (its newest message there). Editing a past message adds a sibling instead of replacing.
ALTER TABLE messages ADD COLUMN parent_id TEXT;
ALTER TABLE conversations ADD COLUMN head_id TEXT;

-- Existing conversations become one straight line.
UPDATE messages SET parent_id = x.prev
FROM (
  SELECT id, LAG(id) OVER (PARTITION BY conversation_id ORDER BY created_at, rowid) AS prev
  FROM messages
) AS x
WHERE x.id = messages.id;

UPDATE conversations SET head_id = (
  SELECT m.id FROM messages m WHERE m.conversation_id = conversations.id
  ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1
);

CREATE INDEX messages_by_parent ON messages(parent_id);
