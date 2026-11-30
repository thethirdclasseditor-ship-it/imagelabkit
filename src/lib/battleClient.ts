import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient } from '@lib/supabase';

export interface BattleParticipantState {
  user_id: string;
  display_name: string;
  score: number;
  correct_count: number;
  answered_count: number;
  xp_awarded: number;
  coins_awarded: number;
  is_forfeited: boolean;
  is_me: boolean;
}

export interface BattleQuestionView {
  index: number;
  id: string;
  stem?: string | null;
  question: string;
  options: [string, string, string, string];
  /** Populated by Postgres ONLY after caller answers this question or match ends */
  correct_index?: number;
  explanation?: string | null;
}

export interface BattleAnswerRecord {
  selected_index: number;
  is_correct: boolean;
  points_earned: number;
}

export interface BattleRoomState {
  room_id: string;
  room_code: string;
  subject_slug: string;
  subject_title_bn: string;
  question_count: number;
  status: 'waiting' | 'active' | 'finished' | 'cancelled';
  winner_id: string | null;
  version: number;
  started_at: string | null;
  finished_at: string | null;
  participants: BattleParticipantState[];
  my_answers: Record<string, BattleAnswerRecord>;
  questions: BattleQuestionView[];
}

export interface SubmitBattleAnswerResult {
  duplicate: boolean;
  is_correct?: boolean;
  correct_index?: number;
  explanation?: string | null;
  points_earned?: number;
  match_finished?: boolean;
  version: number;
}

export function sanitizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z2-9]/g, '')
    .slice(0, 6);
}

export async function createCloudBattleRoom(
  subjectSlug: string,
  questionCount = 10,
): Promise<{ roomCode: string | null; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      roomCode: null,
      error: 'ফ্রেন্ড ব্যাটলের জন্য Supabase কনফিগারেশন প্রয়োজন।',
    };
  }

  const { data, error } = await supabase.rpc('create_battle_room', {
    p_subject_slug: subjectSlug,
    p_question_count: questionCount,
  });

  if (error) return { roomCode: null, error: error.message };
  const payload = data as { room_code?: string } | null;
  return { roomCode: payload?.room_code ?? null, error: null };
}

export async function joinCloudBattleRoom(
  roomCode: string,
): Promise<{ status: string | null; version: number; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      status: null,
      version: 0,
      error: 'ফ্রেন্ড ব্যাটলের জন্য Supabase কনফিগারেশন প্রয়োজন।',
    };
  }

  const { data, error } = await supabase.rpc('join_battle_room', {
    p_room_code: sanitizeRoomCode(roomCode),
  });

  if (error) return { status: null, version: 0, error: error.message };
  const payload = data as { status?: string; version?: number } | null;
  return {
    status: payload?.status ?? null,
    version: payload?.version ?? 1,
    error: null,
  };
}

export async function fetchCloudBattleState(
  roomCode: string,
): Promise<{ state: BattleRoomState | null; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { state: null, error: 'Supabase কনফিগার করা নেই।' };
  }

  const { data, error } = await supabase.rpc('get_battle_state', {
    p_room_code: sanitizeRoomCode(roomCode),
  });

  if (error) return { state: null, error: error.message };
  return { state: data as BattleRoomState, error: null };
}

export async function submitCloudBattleAnswer(params: {
  roomCode: string;
  questionIndex: number;
  selectedIndex: 0 | 1 | 2 | 3;
  timeMs: number;
}): Promise<{ data: SubmitBattleAnswerResult | null; error: string | null }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { data: null, error: 'Supabase কনফিগার করা নেই।' };

  const { data, error } = await supabase.rpc('submit_battle_answer', {
    p_room_code: sanitizeRoomCode(params.roomCode),
    p_question_index: params.questionIndex,
    p_selected_index: params.selectedIndex,
    p_time_ms: Math.round(params.timeMs),
  });

  if (error) return { data: null, error: error.message };
  return { data: data as SubmitBattleAnswerResult, error: null };
}

export async function forfeitCloudBattleRoom(
  roomCode: string,
): Promise<{ version: number }> {
  const supabase = getSupabaseClient();
  if (!supabase) return { version: 0 };

  const { data } = await supabase.rpc('forfeit_battle_room', {
    p_room_code: sanitizeRoomCode(roomCode),
  });
  const payload = data as { version?: number } | null;
  return { version: payload?.version ?? 0 };
}

export interface BattleChannelHandle {
  sendNudge: (version: number) => void;
  sendEmoji: (emoji: string, senderName: string) => void;
  unsubscribe: () => void;
}

/**
 * Nudge-and-Refetch Realtime Channel:
 * Broadcasts ONLY `{ version }` nudges and friendly emojis — NEVER answers or scores.
 */
export function subscribeBattleChannel(
  roomCode: string,
  callbacks: {
    onVersionNudge: (version: number) => void;
    onEmoji: (emoji: string, senderName: string) => void;
  },
): BattleChannelHandle | null {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const cleanCode = sanitizeRoomCode(roomCode);
  const channel: RealtimeChannel = supabase.channel(`battle:${cleanCode}`, {
    config: { broadcast: { self: false } },
  });

  channel
    .on('broadcast', { event: 'nudge' }, ({ payload }) => {
      const version =
        typeof (payload as { version?: unknown })?.version === 'number'
          ? (payload as { version: number }).version
          : 0;
      callbacks.onVersionNudge(version);
    })
    .on('broadcast', { event: 'emoji' }, ({ payload }) => {
      const p = payload as { emoji?: unknown; senderName?: unknown } | null;
      if (typeof p?.emoji === 'string' && typeof p?.senderName === 'string') {
        callbacks.onEmoji(p.emoji, p.senderName);
      }
    })
    .subscribe();

  return {
    sendNudge(version: number) {
      void channel.send({
        type: 'broadcast',
        event: 'nudge',
        payload: { version },
      });
    },
    sendEmoji(emoji: string, senderName: string) {
      void channel.send({
        type: 'broadcast',
        event: 'emoji',
        payload: { emoji, senderName },
      });
    },
    unsubscribe() {
      void supabase.removeChannel(channel);
    },
  };
}

/**
 * Pure deterministic scoring helper (used identically by offline AI Practice Bot & unit tests).
 */
export function calculateBattlePoints(
  isCorrect: boolean,
  timeMs: number,
  maxWindowMs = 20_000,
): number {
  if (!isCorrect) return 0;
  const clamped = Math.max(500, Math.min(maxWindowMs, timeMs));
  const speedBonus = Math.floor(((maxWindowMs - clamped) / maxWindowMs) * 50);
  return 100 + Math.max(0, Math.min(50, speedBonus));
}
