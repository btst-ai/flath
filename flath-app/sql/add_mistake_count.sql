-- Add total forgotten-attempt count for Mistake review weighting.
-- Run in Supabase SQL Editor. Idempotent.

ALTER TABLE public.user_word_settings
  ADD COLUMN IF NOT EXISTS mistake_count INT NOT NULL DEFAULT 0;

UPDATE public.user_word_settings uws
SET mistake_count = counts.mistake_count
FROM (
  SELECT user_id, word_id, COUNT(*)::INT AS mistake_count
  FROM public.attempts_history
  WHERE outcome = 'forgot'
  GROUP BY user_id, word_id
) counts
WHERE uws.user_id = counts.user_id
  AND uws.word_id = counts.word_id;
