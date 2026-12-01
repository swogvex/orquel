-- The address an account talks to when the provider has no single one: Qwen's region (keys only work
-- where they were created) and custom OpenAI-compatible endpoints. NULL for every other provider.
ALTER TABLE accounts ADD COLUMN base_url TEXT;
