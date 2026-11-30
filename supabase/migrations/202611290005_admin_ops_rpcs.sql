-- ============================================================================
-- Sprint 6 Migration 0005: Hardened RBAC Admin Studio RPCs
-- Zero client-side PINs | Duplicate-merging Bulk Upsert | Operations Overview
-- ============================================================================

-- 1. Safely returns the caller's highest assigned staff role (or NULL for students)
CREATE OR REPLACE FUNCTION public.get_my_admin_role()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role public.app_role;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT ur.role INTO v_role
  FROM public.user_roles ur
  WHERE ur.user_id = v_uid
  ORDER BY CASE ur.role
    WHEN 'admin' THEN 1
    WHEN 'content_editor' THEN 2
    WHEN 'doubt_moderator' THEN 3
  END
  LIMIT 1;

  RETURN v_role::text;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_admin_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_admin_role() TO authenticated;

-- 2. Staff Dashboard Metrics Summary (Strictly guarded by RBAC)
CREATE OR REPLACE FUNCTION public.admin_get_dashboard_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.authorize(ARRAY['admin', 'content_editor', 'doubt_moderator']::public.app_role[]) THEN
    RAISE EXCEPTION 'Staff role required' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'published_mcqs', (SELECT count(*)::integer FROM public.mcq_questions WHERE status = 'published'),
    'draft_mcqs', (SELECT count(*)::integer FROM public.mcq_questions WHERE status IN ('draft', 'in_review')),
    'published_cqs', (SELECT count(*)::integer FROM public.cq_questions WHERE status = 'published'),
    'open_reports', (SELECT count(*)::integer FROM public.error_reports WHERE status = 'open'),
    'total_profiles', (SELECT count(*)::integer FROM public.profiles),
    'total_doubts', (SELECT count(*)::integer FROM public.doubts WHERE NOT is_hidden)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_dashboard_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_summary() TO authenticated;

-- 3. Transactional Bulk MCQ Upsert with Auto-Chapter Creation & Board-Tag Merge
CREATE OR REPLACE FUNCTION public.bulk_upsert_mcqs(
  p_subject_id uuid,
  p_rows jsonb,
  p_status public.content_status DEFAULT 'published'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_elem jsonb;
  v_ch_no integer;
  v_ch_name text;
  v_ch_id uuid;
  v_hash text;
  v_tags text[];
  v_inserted integer := 0;
  v_merged integer := 0;
  v_existing_id uuid;
BEGIN
  IF NOT public.authorize(ARRAY['admin', 'content_editor']::public.app_role[]) THEN
    RAISE EXCEPTION 'Admin or Content Editor role required' USING ERRCODE = '42501';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'p_rows must be a JSON array';
  END IF;

  IF jsonb_array_length(p_rows) > 1000 THEN
    RAISE EXCEPTION 'Maximum 1000 MCQs per bulk batch';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.subjects WHERE id = p_subject_id) THEN
    RAISE EXCEPTION 'Target subject does not exist';
  END IF;

  FOR v_elem IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    v_ch_no := GREATEST(1, COALESCE((v_elem ->> 'chapter_no')::integer, 1));
    v_ch_name := COALESCE(NULLIF(trim(v_elem ->> 'chapter_name'), ''), 'অধ্যায় ' || v_ch_no::text);
    v_hash := v_elem ->> 'content_hash';

    IF v_hash IS NULL OR char_length(v_hash) <> 64 THEN
      CONTINUE;
    END IF;

    -- Ensure chapter exists cleanly
    INSERT INTO public.chapters (subject_id, chapter_no, slug, title_bn)
    VALUES (p_subject_id, v_ch_no, 'chapter-' || v_ch_no::text, v_ch_name)
    ON CONFLICT (subject_id, chapter_no) DO UPDATE
      SET updated_at = now()
    RETURNING id INTO v_ch_id;

    SELECT COALESCE(ARRAY(
      SELECT DISTINCT trim(x)
      FROM jsonb_array_elements_text(COALESCE(v_elem -> 'board_tags', '[]'::jsonb)) AS x
      WHERE trim(x) <> ''
    ), '{}'::text[]) INTO v_tags;

    SELECT id INTO v_existing_id
    FROM public.mcq_questions
    WHERE subject_id = p_subject_id AND content_hash = v_hash
    LIMIT 1;

    IF v_existing_id IS NOT NULL THEN
      -- Duplicate hash found: merge board tags & keep richer explanation instead of duplicating
      UPDATE public.mcq_questions q
      SET
        board_tags = ARRAY(
          SELECT DISTINCT t FROM unnest(q.board_tags || v_tags) AS t WHERE t <> ''
        ),
        board_freq = GREATEST(
          q.board_freq + 1,
          cardinality(ARRAY(SELECT DISTINCT t FROM unnest(q.board_tags || v_tags) AS t WHERE t <> ''))
        ),
        explanation = CASE
          WHEN char_length(COALESCE(v_elem ->> 'explanation', '')) > char_length(COALESCE(q.explanation, ''))
            THEN NULLIF(trim(v_elem ->> 'explanation'), '')
          ELSE q.explanation
        END,
        updated_at = now()
      WHERE q.id = v_existing_id;
      v_merged := v_merged + 1;
    ELSE
      INSERT INTO public.mcq_questions (
        subject_id, chapter_id, stem, question, options,
        correct_index, explanation, board_tags, board_freq,
        content_hash, status, created_by
      )
      VALUES (
        p_subject_id,
        v_ch_id,
        NULLIF(trim(v_elem ->> 'stem'), ''),
        trim(v_elem ->> 'question'),
        v_elem -> 'options',
        (v_elem ->> 'correct_index')::smallint,
        NULLIF(trim(v_elem ->> 'explanation'), ''),
        v_tags,
        cardinality(v_tags),
        v_hash,
        p_status,
        v_uid
      );
      v_inserted := v_inserted + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'inserted', v_inserted,
    'merged_duplicates', v_merged
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_upsert_mcqs(uuid, jsonb, public.content_status) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_upsert_mcqs(uuid, jsonb, public.content_status) TO authenticated;
