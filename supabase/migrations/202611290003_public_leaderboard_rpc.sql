-- ============================================================================
-- Sprint 4 Migration 0003: Privacy-Safe Public Leaderboard RPC
-- Keeps public.profiles RLS strict (no PII/minor flags exposed) while
-- returning anonymized/safe display rankings for /leaderboard.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_weekly_leaderboard(
  p_exam_level text DEFAULT NULL,
  p_limit integer DEFAULT 30
)
RETURNS TABLE (
  rank_position integer,
  display_name text,
  username text,
  exam_level public.exam_level,
  xp integer,
  streak_days integer,
  is_me boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_safe_limit integer := LEAST(50, GREATEST(1, COALESCE(p_limit, 30)));
BEGIN
  RETURN QUERY
  SELECT
    ROW_NUMBER() OVER (ORDER BY p.xp DESC, p.streak_days DESC, p.created_at ASC)::integer AS rank_position,
    p.display_name,
    p.username,
    p.exam_level,
    p.xp,
    p.streak_days,
    (v_uid IS NOT NULL AND p.id = v_uid) AS is_me
  FROM public.profiles p
  WHERE p.xp > 0
    AND (
      p_exam_level IS NULL
      OR p_exam_level = 'all'
      OR p.exam_level::text = p_exam_level
    )
  ORDER BY p.xp DESC, p.streak_days DESC, p.created_at ASC
  LIMIT v_safe_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.get_weekly_leaderboard(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_weekly_leaderboard(text, integer) TO anon, authenticated;
