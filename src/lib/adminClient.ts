import { getSupabaseClient } from '@lib/supabase';
import type { ParsedBulkMcqRow } from '@lib/bulkImportParser';

export type StaffRole = 'admin' | 'content_editor' | 'doubt_moderator';

export interface AdminDashboardSummary {
  published_mcqs: number;
  draft_mcqs: number;
  published_cqs: number;
  open_reports: number;
  total_profiles: number;
  total_doubts: number;
}

export interface DbSubjectOption {
  id: string;
  slug: string;
  level: string;
  title_bn: string;
  mode: string;
}

export interface DbChapterOption {
  id: string;
  subject_id: string;
  chapter_no: number;
  title_bn: string;
}

export interface PsychometricFlagRow {
  question_id: string;
  subject_slug: string;
  chapter_no: number;
  question_preview: string;
  attempt_count: number;
  correct_count: number;
  p_value: number;
}

export interface ErrorReportRow {
  id: string;
  question_type: 'mcq' | 'cq' | 'formula';
  question_id: string;
  reason: string;
  note: string | null;
  status: 'open' | 'resolved' | 'dismissed';
  created_at: string;
}

export interface FeatureFlagRow {
  key: string;
  value: Record<string, unknown>;
  description: string | null;
  updated_at: string;
}

export interface AuditLogRow {
  id: number;
  actor_id: string | null;
  table_name: string;
  action: 'INSERT' | 'UPDATE' | 'DELETE';
  record_id: string | null;
  created_at: string;
}

export async function fetchMyStaffRole(): Promise<{
  role: StaffRole | null;
  email: string | null;
  configured: boolean;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) return { role: null, email: null, configured: false };

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { role: null, email: null, configured: true };

  const { data, error } = await supabase.rpc('get_my_admin_role');
  if (error || !data) {
    return { role: null, email: user.email ?? null, configured: true };
  }

  return {
    role: data as StaffRole,
    email: user.email ?? null,
    configured: true,
  };
}

export async function fetchAdminSummary(): Promise<AdminDashboardSummary | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  const { data, error } = await supabase.rpc('admin_get_dashboard_summary');
  if (error || !data) return null;
  return data as AdminDashboardSummary;
}

export async function fetchDbSubjects(): Promise<DbSubjectOption[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data } = await supabase
    .from('subjects')
    .select('id, slug, level, title_bn, mode')
    .order('level', { ascending: true })
    .order('sort_order', { ascending: true });
  return (data ?? []) as DbSubjectOption[];
}

export async function fetchDbChapters(
  subjectId: string,
): Promise<DbChapterOption[]> {
  const supabase = getSupabaseClient();
  if (!supabase || !subjectId) return [];
  const { data } = await supabase
    .from('chapters')
    .select('id, subject_id, chapter_no, title_bn')
    .eq('subject_id', subjectId)
    .order('chapter_no', { ascending: true });
  return (data ?? []) as DbChapterOption[];
}

export async function commitBulkMcqsRpc(params: {
  subjectId: string;
  rows: readonly ParsedBulkMcqRow[];
  status: 'draft' | 'published';
}): Promise<{ inserted: number; merged: number; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { inserted: 0, merged: 0, error: 'Supabase কনফিগার করা নেই।' };
  }

  const payload = params.rows.map((r) => ({
    chapter_no: r.chapterNo,
    chapter_name: r.chapterName,
    stem: r.stem ?? null,
    question: r.question,
    options: r.options,
    correct_index: r.correctIndex,
    explanation: r.explanation ?? null,
    board_tags: r.boardTags,
    content_hash: r.contentHash,
  }));

  const { data, error } = await supabase.rpc('bulk_upsert_mcqs', {
    p_subject_id: params.subjectId,
    p_rows: payload,
    p_status: params.status,
  });

  if (error) return { inserted: 0, merged: 0, error: error.message };
  const out = data as { inserted?: number; merged_duplicates?: number } | null;
  return {
    inserted: out?.inserted ?? 0,
    merged: out?.merged_duplicates ?? 0,
    error: null,
  };
}

export async function saveSingleMcq(input: {
  subjectId: string;
  chapterId: string;
  stem?: string;
  question: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation?: string;
  boardTags: string[];
  contentHash: string;
  status: 'draft' | 'published';
}): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Supabase কনফিগার করা নেই।' };

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await supabase.from('mcq_questions').insert({
    subject_id: input.subjectId,
    chapter_id: input.chapterId,
    stem: input.stem || null,
    question: input.question,
    options: input.options,
    correct_index: input.correctIndex,
    explanation: input.explanation || null,
    board_tags: input.boardTags,
    board_freq: input.boardTags.length,
    content_hash: input.contentHash,
    status: input.status,
    created_by: user?.id ?? null,
  });

  return { error: error ? error.message : null };
}

export async function saveSingleCq(input: {
  subjectId: string;
  chapterId: string;
  cqFormat: 'cq3' | 'cq4';
  boardTag?: string;
  year?: number | null;
  stem: string;
  parts: Record<string, { q: string; ans: string; marks: number }>;
  contentHash: string;
  status: 'draft' | 'published';
}): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Supabase কনফিগার করা নেই।' };

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await supabase.from('cq_questions').insert({
    subject_id: input.subjectId,
    chapter_id: input.chapterId,
    cq_format: input.cqFormat,
    board_tag: input.boardTag || null,
    year: input.year ?? null,
    stem: input.stem,
    parts: input.parts,
    content_hash: input.contentHash,
    status: input.status,
    created_by: user?.id ?? null,
  });

  return { error: error ? error.message : null };
}

export async function fetchPsychometricFlags(
  minAttempts = 30,
): Promise<PsychometricFlagRow[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data } = await supabase.rpc('get_psychometric_flags', {
    p_min_attempts: minAttempts,
  });
  return (data ?? []) as PsychometricFlagRow[];
}

export async function fetchErrorReports(): Promise<ErrorReportRow[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data } = await supabase
    .from('error_reports')
    .select('id, question_type, question_id, reason, note, status, created_at')
    .order('created_at', { ascending: false })
    .limit(60);
  return (data ?? []) as ErrorReportRow[];
}

export async function updateErrorReportStatus(
  reportId: string,
  status: 'resolved' | 'dismissed',
): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Supabase কনফিগার করা নেই।' };

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await supabase
    .from('error_reports')
    .update({
      status,
      resolved_by: user?.id ?? null,
      resolved_at: new Date().toISOString(),
    })
    .eq('id', reportId);

  return { error: error ? error.message : null };
}

export async function fetchFeatureFlags(): Promise<FeatureFlagRow[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data } = await supabase
    .from('site_feature_flags')
    .select('key, value, description, updated_at')
    .order('key', { ascending: true });
  return (data ?? []) as FeatureFlagRow[];
}

export async function upsertFeatureFlag(
  key: string,
  value: Record<string, unknown>,
  description: string,
): Promise<{ error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { error: 'Supabase কনফিগার করা নেই।' };

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { error } = await supabase.from('site_feature_flags').upsert({
    key: key.trim().toLowerCase(),
    value,
    description: description.trim() || null,
    updated_by: user?.id ?? null,
    updated_at: new Date().toISOString(),
  });

  return { error: error ? error.message : null };
}

export async function fetchRecentAuditLogs(): Promise<AuditLogRow[]> {
  const supabase = getSupabaseClient();
  if (!supabase) return [];
  const { data } = await supabase
    .from('audit_logs')
    .select('id, actor_id, table_name, action, record_id, created_at')
    .order('created_at', { ascending: false })
    .limit(50);
  return (data ?? []) as AuditLogRow[];
}
