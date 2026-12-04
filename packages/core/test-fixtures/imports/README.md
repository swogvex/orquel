# Import fixtures

- `chatgpt-conversations.json` — two real conversations in the official ChatGPT export format
  (`node-js-network-libraries` and `csv-data-analysis-insights`) from
  [sanand0/openai-conversations](https://github.com/sanand0/openai-conversations/tree/main/samples),
  MIT licence, © 2023 Anand S. Joined into one array as in `conversations.json`.
- `claude-conversations.json` — written for these tests from the documented claude.ai export
  format (conversation keys `uuid, name, summary, created_at, updated_at, account, chat_messages`;
  message keys `uuid, text, content[], sender, created_at, updated_at, attachments, files,
  parent_message_uuid`, root parent `00000000-0000-4000-8000-000000000000`). No public real export
  was found; it covers an edited message (two branches), thinking and tool blocks, a message with
  only `text`, an empty conversation and non-ASCII text. Check it against a real export when one is
  available.

The tests zip these the way each service ships them (ChatGPT: `conversations.json` at the root of
one zip; claude.ai: `conversations.json` inside `conversations-000.zip`, one of several parts).
