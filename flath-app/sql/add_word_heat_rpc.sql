-- Atomically adjust a user's current heat value from a Practice card action.
-- Run once in Supabase SQL Editor. CREATE OR REPLACE makes this idempotent.
--
-- Existing interest_score values are preserved as the starting values; there
-- is deliberately no history-based backfill or averaging.
--
-- SECURITY INVOKER keeps the user_word_settings RLS policies in force. The
-- function also binds the update to auth.uid() rather than accepting a user ID.

CREATE OR REPLACE FUNCTION public.adjust_word_heat(
  p_word_id UUID,
  p_interaction TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_delta   INT;
  v_updated_word_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'adjust_word_heat: not authenticated';
  END IF;

  v_delta := CASE p_interaction
    WHEN 'fav' THEN 30
    WHEN 'up' THEN 5
    WHEN 'down' THEN -5
    WHEN 'archive' THEN -30
    ELSE NULL
  END;

  IF v_delta IS NULL THEN
    RAISE EXCEPTION 'adjust_word_heat: invalid interaction';
  END IF;

  UPDATE public.user_word_settings
  SET interest_score = interest_score + v_delta,
      is_fav = is_fav OR p_interaction = 'fav',
      is_archived = is_archived OR p_interaction = 'archive'
  WHERE user_id = v_user_id
    AND word_id = p_word_id
  RETURNING word_id INTO v_updated_word_id;

  IF v_updated_word_id IS NULL THEN
    RAISE EXCEPTION 'adjust_word_heat: word settings not found';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_word_heat(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.adjust_word_heat(UUID, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.adjust_word_heat(UUID, TEXT) TO authenticated;
