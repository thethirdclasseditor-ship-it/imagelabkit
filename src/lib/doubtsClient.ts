import { createClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '@lib/supabase';
import type { ExamLevel } from '@stores/appStore';

export interface DoubtRecord {
  id: string;
  author_id: string;
  author_name: string;
  exam_level: ExamLevel;
  subject_slug: string;
  subject_title_bn: string;
  chapter_no: number | null;
  ref_question_type: 'mcq' | 'cq' | null;
  ref_question_id: string | null;
  title: string;
  body: string;
  upvote_count: number;
  answer_count: number;
  resolved_answer_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DoubtAnswerRecord {
  id: string;
  doubt_id: string;
  author_id: string;
  author_name: string;
  body: string;
  upvote_count: number;
  is_verified: boolean;
  created_at: string;
  updated_at: string;
}

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getReadClient() {
  const existing = getSupabaseClient();
  if (existing) return existing;

  const url = import.meta.env.PUBLIC_SUPABASE_URL;
  const anonKey = import.meta.env.PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function listDoubts(params?: {
  subjectSlug?: string;
  examLevel?: ExamLevel | 'all';
  limit?: number;
}): Promise<{ items: DoubtRecord[]; error: string | null; configured: boolean }> {
  const supabase = getReadClient();
  if (!supabase) {
    return { items: [], error: null, configured: false };
  }

  let query = supabase
    .from('doubts')
    .select(
      'id, author_id, author_name, exam_level, subject_slug, subject_title_bn, chapter_no, ref_question_type, ref_question_id, title, body, upvote_count, answer_count, resolved_answer_id, created_at, updated_at',
    )
    .eq('is_hidden', false)
    .order('created_at', { ascending: false })
    .limit(params?.limit ?? 30);

  if (params?.examLevel && params.examLevel !== 'all') {
    query = query.eq('exam_level', params.examLevel);
  }
  if (params?.subjectSlug && params.subjectSlug !== 'all') {
    query = query.eq('subject_slug', params.subjectSlug);
  }

  const { data, error } = await query;
  if (error) {
    return { items: [], error: error.message, configured: true };
  }
  return {
    items: (data ?? []) as DoubtRecord[],
    error: null,
    configured: true,
  };
}

export async function fetchDoubtWithAnswers(doubtId: string): Promise<{
  doubt: DoubtRecord | null;
  answers: DoubtAnswerRecord[];
  error: string | null;
  configured: boolean;
}> {
  if (!UUID_REGEX.test(doubtId)) {
    return { doubt: null, answers: [], error: null, configured: true };
  }

  const supabase = getReadClient();
  if (!supabase) {
    return { doubt: null, answers: [], error: null, configured: false };
  }

  const [doubtRes, answersRes] = await Promise.all([
    supabase
      .from('doubts')
      .select(
        'id, author_id, author_name, exam_level, subject_slug, subject_title_bn, chapter_no, ref_question_type, ref_question_id, title, body, upvote_count, answer_count, resolved_answer_id, created_at, updated_at',
      )
      .eq('id', doubtId)
      .eq('is_hidden', false)
      .maybeSingle(),
    supabase
      .from('doubt_answers')
      .select(
        'id, doubt_id, author_id, author_name, body, upvote_count, is_verified, created_at, updated_at',
      )
      .eq('doubt_id', doubtId)
      .eq('is_hidden', false)
      .order('is_verified', { ascending: false })
      .order('upvote_count', { ascending: false })
      .order('created_at', { ascending: true }),
  ]);

  if (doubtRes.error) {
    return {
      doubt: null,
      answers: [],
      error: doubtRes.error.message,
      configured: true,
    };
  }

  return {
    doubt: (doubtRes.data as DoubtRecord | null) ?? null,
    answers: (answersRes.data ?? []) as DoubtAnswerRecord[],
    error: answersRes.error ? answersRes.error.message : null,
    configured: true,
  };
}

export async function createDoubtPost(input: {
  examLevel: ExamLevel;
  subjectSlug: string;
  subjectTitleBn: string;
  chapterNo?: number | null;
  refQuestionType?: 'mcq' | 'cq' | null;
  refQuestionId?: string | null;
  title: string;
  body: string;
}): Promise<{ created: DoubtRecord | null; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { created: null, error: 'ডাউট পোস্ট করতে Supabase কনফিগারেশন প্রয়োজন।' };
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { created: null, error: 'প্রশ্ন পোস্ট করতে আগে লগইন করো।' };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('display_name')
    .eq('id', user.id)
    .maybeSingle();

  const authorName =
    (profile as { display_name?: string } | null)?.display_name || 'শিক্ষার্থী';

  const { data, error } = await supabase
    .from('doubts')
    .insert({
      author_id: user.id,
      author_name: authorName,
      exam_level: input.examLevel,
      subject_slug: input.subjectSlug,
      subject_title_bn: input.subjectTitleBn,
      chapter_no: input.chapterNo ?? null,
      ref_question_type: input.refQuestionType ?? null,
      ref_question_id: input.refQuestionId?.trim() || null,
      title: input.title.trim(),
      body: input.body.trim(),
    })
    .select(
      'id, author_id, author_name, exam_level, subject_slug, subject_title_bn, chapter_no, ref_question_type, ref_question_id, title, body, upvote_count, answer_count, resolved_answer_id, created_at, updated_at',
    )
    .single();

  if (error) return { created: null, error: error.message };
  return { created: data as DoubtRecord, error: null };
}

export async function postDoubtAnswer(
  doubtId: string,
  body: string,
): Promise<{ created: DoubtAnswerRecord | null; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { created: null, error: 'Supabase কনফিগার করা নেই।' };
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { created: null, error: 'উত্তর লিখতে আগে লগইন করো।' };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('display_name')
    .eq('id', user.id)
    .maybeSingle();

  const authorName =
    (profile as { display_name?: string } | null)?.display_name || 'শিক্ষার্থী';

  const { data, error } = await supabase
    .from('doubt_answers')
    .insert({
      doubt_id: doubtId,
      author_id: user.id,
      author_name: authorName,
      body: body.trim(),
    })
    .select(
      'id, doubt_id, author_id, author_name, body, upvote_count, is_verified, created_at, updated_at',
    )
    .single();

  if (error) return { created: null, error: error.message };
  return { created: data as DoubtAnswerRecord, error: null };
}

export async function toggleDoubtVoteRpc(
  targetType: 'doubt' | 'answer',
  targetId: string,
): Promise<{ voted: boolean; upvoteCount: number; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { voted: false, upvoteCount: 0, error: 'Supabase কনফিগার করা নেই।' };
  }

  const { data, error } = await supabase.rpc('toggle_doubt_vote', {
    p_target_type: targetType,
    p_target_id: targetId,
  });

  if (error) {
    return { voted: false, upvoteCount: 0, error: error.message };
  }

  const payload = data as { voted?: boolean; upvote_count?: number } | null;
  return {
    voted: Boolean(payload?.voted),
    upvoteCount: payload?.upvote_count ?? 0,
    error: null,
  };
}

export async function verifyDoubtAnswerRpc(
  doubtId: string,
  answerId: string,
): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Supabase কনফিগার করা নেই।' };

  const { error } = await supabase.rpc('mark_verified_doubt_answer', {
    p_doubt_id: doubtId,
    p_answer_id: answerId,
  });

  return { error: error ? error.message : null };
}
