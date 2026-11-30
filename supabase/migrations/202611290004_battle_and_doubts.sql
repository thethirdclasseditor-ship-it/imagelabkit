-- ============================================================================
-- Sprint 5 Migration 0004: Anti-Cheat 1v1 Quiz Battle ("Nudge-and-Refetch")
-- & Google-Indexable Doubt Forum (QAPage Ready)
-- Zero answer-key exposure on wire | 5 rewarded battles/day UTC+6 cap
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Anti-Cheat 1v1 Quiz Battle Tables (Direct Client Access Blocked via RLS)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.battle_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code text NOT NULL UNIQUE CHECK (room_code ~ '^[A-Z2-9]{6}$'),
  host_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  subject_slug text NOT NULL,
  subject_title_bn text NOT NULL,
  question_count smallint NOT NULL DEFAULT 10 CHECK (question_count BETWEEN 5 AND 15),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'active', 'finished', 'cancelled')),
  -- Authoritative server-only snapshot (contains correct_index; NEVER granted directly to clients)
  questions_snapshot jsonb NOT NULL,
  winner_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_battle_rooms_code ON public.battle_rooms (room_code);
CREATE INDEX IF NOT EXISTS idx_battle_rooms_status_created ON public.battle_rooms (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.battle_participants (
  room_id uuid NOT NULL REFERENCES public.battle_rooms (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  display_name text NOT NULL,
  score integer NOT NULL DEFAULT 0 CHECK (score >= 0),
  correct_count smallint NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
  answered_count smallint NOT NULL DEFAULT 0 CHECK (answered_count >= 0),
  xp_awarded integer NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
  coins_awarded integer NOT NULL DEFAULT 0 CHECK (coins_awarded >= 0),
  is_forfeited boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.battle_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.battle_rooms (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  question_index smallint NOT NULL CHECK (question_index >= 0),
  selected_index smallint NOT NULL CHECK (selected_index BETWEEN 0 AND 3),
  is_correct boolean NOT NULL,
  points_earned smallint NOT NULL DEFAULT 0 CHECK (points_earned >= 0),
  time_ms integer NOT NULL DEFAULT 0 CHECK (time_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, user_id, question_index)
);

ALTER TABLE public.battle_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.battle_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.battle_answers ENABLE ROW LEVEL SECURITY;

-- Zero direct table access: all reads & mutations go exclusively through SECURITY DEFINER RPCs
REVOKE ALL ON public.battle_rooms, public.battle_participants, public.battle_answers FROM anon, authenticated;

-- Helper: generates unambiguous 6-char room code (no 0/O/1/I)
CREATE OR REPLACE FUNCTION public.generate_battle_code()
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code text;
  v_i integer;
BEGIN
  LOOP
    v_code := '';
    FOR v_i IN 1..6 LOOP
      v_code := v_code || substr(v_chars, 1 + floor(random() * length(v_chars))::integer, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.battle_rooms WHERE room_code = v_code);
  END LOOP;
  RETURN v_code;
END;
$$;

-- Helper: awards Battle XP/Coins respecting the 5 rewarded battles/day (UTC+6) cap
CREATE OR REPLACE FUNCTION public.finalize_battle_rewards(p_room_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_room public.battle_rooms%ROWTYPE;
  v_today date := public.bd_today();
  v_today_text text := to_char(public.bd_today(), 'YYYY-MM-DD');
  v_winner uuid;
  v_top_score integer;
  v_tie_count integer;
  v_part RECORD;
  v_profile public.profiles%ROWTYPE;
  v_daily_count smallint;
  v_xp integer;
  v_coins integer;
  v_new_weekly text[];
BEGIN
  SELECT * INTO v_room FROM public.battle_rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status = 'finished' THEN
    RETURN;
  END IF;

  SELECT max(score) INTO v_top_score
  FROM public.battle_participants
  WHERE room_id = p_room_id AND NOT is_forfeited;

  SELECT count(*) INTO v_tie_count
  FROM public.battle_participants
  WHERE room_id = p_room_id AND NOT is_forfeited AND score = v_top_score;

  IF v_tie_count = 1 THEN
    SELECT user_id INTO v_winner
    FROM public.battle_participants
    WHERE room_id = p_room_id AND NOT is_forfeited AND score = v_top_score
    LIMIT 1;
  ELSE
    v_winner := NULL; -- Draw
  END IF;

  UPDATE public.battle_rooms
  SET
    status = 'finished',
    winner_id = v_winner,
    finished_at = now(),
    version = version + 1
  WHERE id = p_room_id;

  PERFORM set_config('app.bypass_profile_guard', 'on', true);

  FOR v_part IN
    SELECT * FROM public.battle_participants WHERE room_id = p_room_id
  LOOP
    SELECT * INTO v_profile FROM public.profiles WHERE id = v_part.user_id FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_daily_count := CASE
      WHEN v_profile.last_battle_bd_date = v_today THEN v_profile.daily_battles_rewarded
      ELSE 0
    END;

    -- Anti-XP-farming cap: maximum 5 rewarded battles per Bangladesh day
    IF v_daily_count < 5 AND NOT v_part.is_forfeited THEN
      IF v_winner = v_part.user_id THEN
        v_xp := 50 + (v_part.correct_count * 5);
        v_coins := 20;
      ELSIF v_winner IS NULL THEN
        v_xp := 35 + (v_part.correct_count * 4);
        v_coins := 12;
      ELSE
        v_xp := 20 + (v_part.correct_count * 3);
        v_coins := 6;
      END IF;

      SELECT ARRAY(
        SELECT DISTINCT d
        FROM unnest(array_append(v_profile.weekly_activity, v_today_text)) AS d
        ORDER BY d DESC
        LIMIT 14
      ) INTO v_new_weekly;

      UPDATE public.profiles
      SET
        xp = xp + v_xp,
        coins = coins + v_coins,
        daily_battles_rewarded = v_daily_count + 1,
        last_battle_bd_date = v_today,
        last_active_bd_date = v_today,
        weekly_activity = v_new_weekly
      WHERE id = v_part.user_id;

      UPDATE public.battle_participants
      SET xp_awarded = v_xp, coins_awarded = v_coins
      WHERE room_id = p_room_id AND user_id = v_part.user_id;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_battle_rewards(uuid) FROM PUBLIC, anon, authenticated;

-- RPC 1: Create Battle Room (Snapshots published MCQs server-side)
CREATE OR REPLACE FUNCTION public.create_battle_room(
  p_subject_slug text,
  p_question_count smallint DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count smallint := LEAST(15, GREATEST(5, COALESCE(p_question_count, 10)));
  v_subject public.subjects%ROWTYPE;
  v_snapshot jsonb;
  v_code text;
  v_room_id uuid;
  v_display_name text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to host a friend battle' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_subject
  FROM public.subjects
  WHERE slug = p_subject_slug AND is_active = true
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Subject not found or inactive';
  END IF;

  SELECT jsonb_agg(q_obj) INTO v_snapshot
  FROM (
    SELECT jsonb_build_object(
      'id', q.id,
      'stem', q.stem,
      'question', q.question,
      'options', q.options,
      'correct_index', q.correct_index,
      'explanation', q.explanation
    ) AS q_obj
    FROM public.mcq_questions q
    WHERE q.subject_id = v_subject.id
      AND q.status = 'published'
    ORDER BY random()
    LIMIT v_count
  ) sub;

  IF v_snapshot IS NULL OR jsonb_array_length(v_snapshot) < 5 THEN
    RAISE EXCEPTION 'Not enough published MCQs in this subject for a cloud battle yet';
  END IF;

  SELECT COALESCE(display_name, 'শিক্ষার্থী') INTO v_display_name
  FROM public.profiles
  WHERE id = v_uid;

  v_code := public.generate_battle_code();

  INSERT INTO public.battle_rooms (
    room_code, host_id, subject_slug, subject_title_bn,
    question_count, status, questions_snapshot
  )
  VALUES (
    v_code, v_uid, v_subject.slug, v_subject.title_bn,
    jsonb_array_length(v_snapshot)::smallint, 'waiting', v_snapshot
  )
  RETURNING id INTO v_room_id;

  INSERT INTO public.battle_participants (room_id, user_id, display_name)
  VALUES (v_room_id, v_uid, COALESCE(v_display_name, 'শিক্ষার্থী'));

  RETURN jsonb_build_object(
    'room_id', v_room_id,
    'room_code', v_code,
    'version', 1
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_battle_room(text, smallint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_battle_room(text, smallint) TO authenticated;

-- RPC 2: Join Battle Room by 6-char Code
CREATE OR REPLACE FUNCTION public.join_battle_room(p_room_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_code text := upper(trim(p_room_code));
  v_room public.battle_rooms%ROWTYPE;
  v_part_count integer;
  v_display_name text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to join a battle' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_room
  FROM public.battle_rooms
  WHERE room_code = v_code
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'রুম কোড পাওয়া যায়নি';
  END IF;

  -- Already a participant: allow clean reconnect
  IF EXISTS (
    SELECT 1 FROM public.battle_participants
    WHERE room_id = v_room.id AND user_id = v_uid
  ) THEN
    RETURN jsonb_build_object(
      'room_id', v_room.id,
      'room_code', v_room.room_code,
      'status', v_room.status,
      'version', v_room.version
    );
  END IF;

  IF v_room.status <> 'waiting' THEN
    RAISE EXCEPTION 'এই ব্যাটল রুমটি ইতিমধ্যে শুরু বা শেষ হয়ে গেছে';
  END IF;

  SELECT count(*) INTO v_part_count
  FROM public.battle_participants
  WHERE room_id = v_room.id;

  IF v_part_count >= 2 THEN
    RAISE EXCEPTION 'এই রুমে ইতিমধ্যে ২ জন খেলোয়াড় যুক্ত আছে';
  END IF;

  SELECT COALESCE(display_name, 'শিক্ষার্থী') INTO v_display_name
  FROM public.profiles
  WHERE id = v_uid;

  INSERT INTO public.battle_participants (room_id, user_id, display_name)
  VALUES (v_room.id, v_uid, COALESCE(v_display_name, 'শিক্ষার্থী'));

  UPDATE public.battle_rooms
  SET
    status = 'active',
    started_at = now(),
    version = version + 1
  WHERE id = v_room.id
  RETURNING * INTO v_room;

  RETURN jsonb_build_object(
    'room_id', v_room.id,
    'room_code', v_room.room_code,
    'status', v_room.status,
    'version', v_room.version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.join_battle_room(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_battle_room(text) TO authenticated;

-- RPC 3: Fetch Sanitized Battle State (Strips correct_index for unanswered questions!)
CREATE OR REPLACE FUNCTION public.get_battle_state(p_room_code text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_code text := upper(trim(p_room_code));
  v_room public.battle_rooms%ROWTYPE;
  v_participants jsonb;
  v_my_answers jsonb;
  v_questions jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_room
  FROM public.battle_rooms
  WHERE room_code = v_code;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'রুম পাওয়া যায়নি';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.battle_participants
    WHERE room_id = v_room.id AND user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'তুমি এই রুমের সদস্য নও' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_agg(
    jsonb_build_object(
      'user_id', bp.user_id,
      'display_name', bp.display_name,
      'score', bp.score,
      'correct_count', bp.correct_count,
      'answered_count', bp.answered_count,
      'xp_awarded', bp.xp_awarded,
      'coins_awarded', bp.coins_awarded,
      'is_forfeited', bp.is_forfeited,
      'is_me', (bp.user_id = v_uid)
    ) ORDER BY bp.joined_at ASC
  ) INTO v_participants
  FROM public.battle_participants bp
  WHERE bp.room_id = v_room.id;

  SELECT COALESCE(
    jsonb_object_agg(
      ba.question_index::text,
      jsonb_build_object(
        'selected_index', ba.selected_index,
        'is_correct', ba.is_correct,
        'points_earned', ba.points_earned
      )
    ),
    '{}'::jsonb
  ) INTO v_my_answers
  FROM public.battle_answers ba
  WHERE ba.room_id = v_room.id AND ba.user_id = v_uid;

  -- CRITICAL ANTI-CHEAT: reveal correct_index & explanation ONLY if caller answered it or match is finished
  SELECT jsonb_agg(
    CASE
      WHEN v_room.status = 'finished' OR (v_my_answers ? (ord - 1)::text) THEN
        jsonb_build_object(
          'index', (ord - 1),
          'id', elem ->> 'id',
          'stem', elem ->> 'stem',
          'question', elem ->> 'question',
          'options', elem -> 'options',
          'correct_index', (elem ->> 'correct_index')::smallint,
          'explanation', elem ->> 'explanation'
        )
      ELSE
        jsonb_build_object(
          'index', (ord - 1),
          'id', elem ->> 'id',
          'stem', elem ->> 'stem',
          'question', elem ->> 'question',
          'options', elem -> 'options'
        )
    END
    ORDER BY ord ASC
  ) INTO v_questions
  FROM jsonb_array_elements(v_room.questions_snapshot) WITH ORDINALITY AS t(elem, ord);

  RETURN jsonb_build_object(
    'room_id', v_room.id,
    'room_code', v_room.room_code,
    'subject_slug', v_room.subject_slug,
    'subject_title_bn', v_room.subject_title_bn,
    'question_count', v_room.question_count,
    'status', v_room.status,
    'winner_id', v_room.winner_id,
    'version', v_room.version,
    'started_at', v_room.started_at,
    'finished_at', v_room.finished_at,
    'participants', COALESCE(v_participants, '[]'::jsonb),
    'my_answers', v_my_answers,
    'questions', COALESCE(v_questions, '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_battle_state(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_battle_state(text) TO authenticated;

-- RPC 4: Submit Single Battle Answer (Server-Graded + Speed Bonus)
CREATE OR REPLACE FUNCTION public.submit_battle_answer(
  p_room_code text,
  p_question_index smallint,
  p_selected_index smallint,
  p_time_ms integer DEFAULT 10000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_code text := upper(trim(p_room_code));
  v_room public.battle_rooms%ROWTYPE;
  v_q jsonb;
  v_correct_idx smallint;
  v_is_correct boolean;
  v_safe_ms integer := LEAST(30000, GREATEST(500, COALESCE(p_time_ms, 10000)));
  v_points smallint := 0;
  v_all_done boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_selected_index < 0 OR p_selected_index > 3 THEN
    RAISE EXCEPTION 'Invalid option index';
  END IF;

  SELECT * INTO v_room
  FROM public.battle_rooms
  WHERE room_code = v_code
  FOR UPDATE;

  IF NOT FOUND OR v_room.status <> 'active' THEN
    RAISE EXCEPTION 'ব্যাটলটি বর্তমানে চালু নেই';
  END IF;

  IF p_question_index < 0 OR p_question_index >= v_room.question_count THEN
    RAISE EXCEPTION 'Invalid question index';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.battle_participants
    WHERE room_id = v_room.id AND user_id = v_uid AND NOT is_forfeited
  ) THEN
    RAISE EXCEPTION 'Not an active participant' USING ERRCODE = '42501';
  END IF;

  -- Idempotent guard if double-clicked
  IF EXISTS (
    SELECT 1 FROM public.battle_answers
    WHERE room_id = v_room.id AND user_id = v_uid AND question_index = p_question_index
  ) THEN
    RETURN jsonb_build_object('duplicate', true, 'version', v_room.version);
  END IF;

  v_q := v_room.questions_snapshot -> p_question_index;
  v_correct_idx := (v_q ->> 'correct_index')::smallint;
  v_is_correct := (p_selected_index = v_correct_idx);

  IF v_is_correct THEN
    -- 100 base points + up to 50 speed bonus (faster answer within 20s window)
    v_points := 100 + GREATEST(0, LEAST(50, FLOOR(((20000 - v_safe_ms)::numeric / 20000.0) * 50)::smallint));
  END IF;

  INSERT INTO public.battle_answers (
    room_id, user_id, question_index, selected_index, is_correct, points_earned, time_ms
  )
  VALUES (
    v_room.id, v_uid, p_question_index, p_selected_index, v_is_correct, v_points, v_safe_ms
  );

  UPDATE public.battle_participants
  SET
    score = score + v_points,
    correct_count = correct_count + CASE WHEN v_is_correct THEN 1 ELSE 0 END,
    answered_count = answered_count + 1
  WHERE room_id = v_room.id AND user_id = v_uid;

  UPDATE public.battle_rooms
  SET version = version + 1
  WHERE id = v_room.id
  RETURNING * INTO v_room;

  -- Check if all non-forfeited participants finished all questions
  SELECT NOT EXISTS (
    SELECT 1 FROM public.battle_participants
    WHERE room_id = v_room.id
      AND NOT is_forfeited
      AND answered_count < v_room.question_count
  ) INTO v_all_done;

  IF v_all_done THEN
    PERFORM public.finalize_battle_rewards(v_room.id);
    SELECT version INTO v_room.version FROM public.battle_rooms WHERE id = v_room.id;
  END IF;

  RETURN jsonb_build_object(
    'duplicate', false,
    'is_correct', v_is_correct,
    'correct_index', v_correct_idx,
    'explanation', v_q ->> 'explanation',
    'points_earned', v_points,
    'match_finished', v_all_done,
    'version', v_room.version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_battle_answer(text, smallint, smallint, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_battle_answer(text, smallint, smallint, integer) TO authenticated;

-- RPC 5: Cleanly Exit / Forfeit Battle Room
CREATE OR REPLACE FUNCTION public.forfeit_battle_room(p_room_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_code text := upper(trim(p_room_code));
  v_room public.battle_rooms%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_room
  FROM public.battle_rooms
  WHERE room_code = v_code
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false);
  END IF;

  IF v_room.status = 'waiting' AND v_room.host_id = v_uid THEN
    UPDATE public.battle_rooms
    SET status = 'cancelled', finished_at = now(), version = version + 1
    WHERE id = v_room.id
    RETURNING version INTO v_room.version;
    RETURN jsonb_build_object('ok', true, 'version', v_room.version);
  END IF;

  IF v_room.status = 'active' THEN
    UPDATE public.battle_participants
    SET is_forfeited = true
    WHERE room_id = v_room.id AND user_id = v_uid;

    PERFORM public.finalize_battle_rewards(v_room.id);
    SELECT version INTO v_room.version FROM public.battle_rooms WHERE id = v_room.id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'version', v_room.version);
END;
$$;

REVOKE ALL ON FUNCTION public.forfeit_battle_room(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.forfeit_battle_room(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Google-Indexable Doubt Forum (QAPage Schema Ready)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.doubts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  author_name text NOT NULL DEFAULT 'শিক্ষার্থী',
  exam_level public.exam_level NOT NULL DEFAULT 'hsc',
  subject_slug text NOT NULL,
  subject_title_bn text NOT NULL,
  chapter_no integer CHECK (chapter_no IS NULL OR chapter_no > 0),
  ref_question_type text CHECK (ref_question_type IS NULL OR ref_question_type IN ('mcq', 'cq')),
  ref_question_id text,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 8 AND 160),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 10 AND 3000),
  upvote_count integer NOT NULL DEFAULT 0 CHECK (upvote_count >= 0),
  answer_count integer NOT NULL DEFAULT 0 CHECK (answer_count >= 0),
  resolved_answer_id uuid,
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_doubts_subject_created ON public.doubts (subject_slug, created_at DESC) WHERE NOT is_hidden;
CREATE INDEX IF NOT EXISTS idx_doubts_created ON public.doubts (created_at DESC) WHERE NOT is_hidden;

CREATE TABLE IF NOT EXISTS public.doubt_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doubt_id uuid NOT NULL REFERENCES public.doubts (id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  author_name text NOT NULL DEFAULT 'শিক্ষার্থী',
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 5 AND 3000),
  upvote_count integer NOT NULL DEFAULT 0 CHECK (upvote_count >= 0),
  is_verified boolean NOT NULL DEFAULT false,
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_doubt_answers_doubt ON public.doubt_answers (doubt_id, is_verified DESC, upvote_count DESC, created_at ASC);

CREATE TABLE IF NOT EXISTS public.doubt_votes (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('doubt', 'answer')),
  target_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_type, target_id)
);

-- Keep doubts.answer_count accurate automatically
CREATE OR REPLACE FUNCTION public.sync_doubt_answer_count()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_doubt_id uuid := COALESCE(NEW.doubt_id, OLD.doubt_id);
BEGIN
  UPDATE public.doubts d
  SET
    answer_count = (
      SELECT count(*)::integer
      FROM public.doubt_answers a
      WHERE a.doubt_id = v_doubt_id AND NOT a.is_hidden
    ),
    updated_at = now()
  WHERE d.id = v_doubt_id;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_doubt_answer_count ON public.doubt_answers;
CREATE TRIGGER trg_sync_doubt_answer_count
  AFTER INSERT OR UPDATE OF is_hidden OR DELETE ON public.doubt_answers
  FOR EACH ROW EXECUTE FUNCTION public.sync_doubt_answer_count();

ALTER TABLE public.doubts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doubt_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doubt_votes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.doubts, public.doubt_answers, public.doubt_votes FROM anon, authenticated;

-- Public read of visible doubts & answers (required for Google QAPage SSR indexing)
GRANT SELECT ON public.doubts, public.doubt_answers TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.doubts, public.doubt_answers TO authenticated;
GRANT SELECT ON public.doubt_votes TO authenticated;

DROP POLICY IF EXISTS "doubts_read_visible" ON public.doubts;
CREATE POLICY "doubts_read_visible" ON public.doubts
  FOR SELECT TO anon, authenticated
  USING (NOT is_hidden OR author_id = auth.uid() OR public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]));

DROP POLICY IF EXISTS "doubts_insert_own" ON public.doubts;
CREATE POLICY "doubts_insert_own" ON public.doubts
  FOR INSERT TO authenticated
  WITH CHECK (author_id = auth.uid() AND is_hidden = false AND upvote_count = 0 AND answer_count = 0 AND resolved_answer_id IS NULL);

DROP POLICY IF EXISTS "doubts_update_own_or_mod" ON public.doubts;
CREATE POLICY "doubts_update_own_or_mod" ON public.doubts
  FOR UPDATE TO authenticated
  USING (author_id = auth.uid() OR public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]))
  WITH CHECK (author_id = auth.uid() OR public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]));

DROP POLICY IF EXISTS "doubts_delete_own_or_mod" ON public.doubts;
CREATE POLICY "doubts_delete_own_or_mod" ON public.doubts
  FOR DELETE TO authenticated
  USING (author_id = auth.uid() OR public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]));

DROP POLICY IF EXISTS "doubt_answers_read_visible" ON public.doubt_answers;
CREATE POLICY "doubt_answers_read_visible" ON public.doubt_answers
  FOR SELECT TO anon, authenticated
  USING (NOT is_hidden OR author_id = auth.uid() OR public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]));

DROP POLICY IF EXISTS "doubt_answers_insert_own" ON public.doubt_answers;
CREATE POLICY "doubt_answers_insert_own" ON public.doubt_answers
  FOR INSERT TO authenticated
  WITH CHECK (author_id = auth.uid() AND is_verified = false AND is_hidden = false AND upvote_count = 0);

DROP POLICY IF EXISTS "doubt_answers_update_own_or_mod" ON public.doubt_answers;
CREATE POLICY "doubt_answers_update_own_or_mod" ON public.doubt_answers
  FOR UPDATE TO authenticated
  USING (author_id = auth.uid() OR public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]))
  WITH CHECK (author_id = auth.uid() OR public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]));

DROP POLICY IF EXISTS "doubt_answers_delete_own_or_mod" ON public.doubt_answers;
CREATE POLICY "doubt_answers_delete_own_or_mod" ON public.doubt_answers
  FOR DELETE TO authenticated
  USING (author_id = auth.uid() OR public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]));

DROP POLICY IF EXISTS "doubt_votes_read_own" ON public.doubt_votes;
CREATE POLICY "doubt_votes_read_own" ON public.doubt_votes
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- RPC: Toggle Upvote on a Doubt or Answer
CREATE OR REPLACE FUNCTION public.toggle_doubt_vote(
  p_target_type text,
  p_target_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_voted boolean;
  v_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_target_type NOT IN ('doubt', 'answer') THEN
    RAISE EXCEPTION 'Invalid vote target type';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.doubt_votes
    WHERE user_id = v_uid AND target_type = p_target_type AND target_id = p_target_id
  ) THEN
    DELETE FROM public.doubt_votes
    WHERE user_id = v_uid AND target_type = p_target_type AND target_id = p_target_id;
    v_voted := false;
  ELSE
    INSERT INTO public.doubt_votes (user_id, target_type, target_id)
    VALUES (v_uid, p_target_type, p_target_id);
    v_voted := true;
  END IF;

  SELECT count(*)::integer INTO v_count
  FROM public.doubt_votes
  WHERE target_type = p_target_type AND target_id = p_target_id;

  IF p_target_type = 'doubt' THEN
    UPDATE public.doubts SET upvote_count = v_count WHERE id = p_target_id;
  ELSE
    UPDATE public.doubt_answers SET upvote_count = v_count WHERE id = p_target_id;
  END IF;

  RETURN jsonb_build_object('voted', v_voted, 'upvote_count', v_count);
END;
$$;

REVOKE ALL ON FUNCTION public.toggle_doubt_vote(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.toggle_doubt_vote(text, uuid) TO authenticated;

-- RPC: Mark Verified Solution (Allowed for Doubt Author OR Admin/Doubt Moderator)
CREATE OR REPLACE FUNCTION public.mark_verified_doubt_answer(
  p_doubt_id uuid,
  p_answer_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_author_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT author_id INTO v_author_id FROM public.doubts WHERE id = p_doubt_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Doubt not found';
  END IF;

  IF v_author_id <> v_uid AND NOT public.authorize(ARRAY['admin', 'doubt_moderator']::public.app_role[]) THEN
    RAISE EXCEPTION 'Only the question author or moderator can verify a solution' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.doubt_answers WHERE id = p_answer_id AND doubt_id = p_doubt_id
  ) THEN
    RAISE EXCEPTION 'Answer does not belong to this doubt';
  END IF;

  UPDATE public.doubt_answers
  SET is_verified = (id = p_answer_id)
  WHERE doubt_id = p_doubt_id;

  UPDATE public.doubts
  SET resolved_answer_id = p_answer_id, updated_at = now()
  WHERE id = p_doubt_id;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_verified_doubt_answer(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_verified_doubt_answer(uuid, uuid) TO authenticated;
