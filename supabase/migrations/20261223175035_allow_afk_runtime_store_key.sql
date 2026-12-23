-- Allow the AFK plugin to persist its state in the shared runtime store.
-- Preserve every existing key while adding the missing 'afk' key.

ALTER TABLE public.spider_runtime_store
  DROP CONSTRAINT IF EXISTS spider_runtime_store_key_check;

ALTER TABLE public.spider_runtime_store
  ADD CONSTRAINT spider_runtime_store_key_check
  CHECK (
    store_key = ANY (
      ARRAY[
        'manage',
        'greetings',
        'antigstatus',
        'alive',
        'intro-profiles',
        'mention',
        'variables',
        'afk'
      ]::text[]
    )
  );
