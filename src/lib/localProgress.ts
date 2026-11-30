import { BRAND } from '@config/brand';
import {
  getOfflineDb,
  loadOrMigrateUserStats,
  type StreakWagerState,
  type UserStatsRecord,
} from '@db/database';
import { getBdDateString } from '@lib/time';
import { $userStats } from '@stores/appStore';

const LAST_STUDY_KEY = `${BRAND.storagePrefix}_last_study`;
const SOUND_PREF_KEY = `${BRAND.storagePrefix}_sound_enabled`;

export const STREAK_FREEZE_COST_COINS = 40;
export const MAX_STREAK_FREEZES = 5;
export const STREAK_WAGER_STAKE_COINS = 50;
export const STREAK_WAGER_REWARD_COINS = 100;
export const STREAK_WAGER_TARGET_DAYS = 7;

export interface LastStudyBookmark {
  href: string;
  titleBn: string;
  subtitleBn: string;
  updatedAt: number;
}

export function saveLastStudyBookmark(
  bookmark: Omit<LastStudyBookmark, 'updatedAt'>,
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: LastStudyBookmark = {
      ...bookmark,
      updatedAt: Date.now(),
    };
    window.localStorage.setItem(LAST_STUDY_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

export function readLastStudyBookmark(): LastStudyBookmark | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LAST_STUDY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastStudyBookmark>;
    if (
      typeof parsed.href === 'string' &&
      typeof parsed.titleBn === 'string' &&
      typeof parsed.subtitleBn === 'string'
    ) {
      return {
        href: parsed.href,
        titleBn: parsed.titleBn,
        subtitleBn: parsed.subtitleBn,
        updatedAt:
          typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function getSoundEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return window.localStorage.getItem(SOUND_PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSoundEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SOUND_PREF_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage restriction
  }
}

let audioCtx: AudioContext | null = null;

/**
 * Lightweight zero-asset Web Audio cue for right/wrong/combo feedback.
 */
export function playFeedbackTone(kind: 'correct' | 'wrong' | 'combo'): void {
  if (typeof window === 'undefined' || !getSoundEnabled()) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

  try {
    const Ctx = window.AudioContext;
    if (!Ctx) return;
    if (!audioCtx) {
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (kind === 'correct') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.09);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.start(now);
      osc.stop(now + 0.15);
    } else if (kind === 'combo') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(659.25, now);
      osc.frequency.setValueAtTime(880, now + 0.06);
      osc.frequency.setValueAtTime(1174.66, now + 0.12);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.start(now);
      osc.stop(now + 0.23);
    } else {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.linearRampToValueAtTime(175, now + 0.12);
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      osc.start(now);
      osc.stop(now + 0.15);
    }
  } catch {
    // Audio playback is strictly optional
  }
}

function shiftBdDate(isoDate: string, deltaDays: number): string {
  const ms = Date.parse(`${isoDate}T12:00:00Z`) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Evaluates UTC+6 streak rollover (including automatic Streak Freeze protection)
 * and updates any active 7-day Coin Wager.
 */
function applyActivityToStats(
  current: UserStatsRecord,
  xpDelta: number,
  coinsDelta: number,
  answeredDelta: number,
  correctDelta: number,
): { updated: UserStatsRecord; wagerJustWon: boolean } {
  const todayBd = getBdDateString();
  const yesterdayBd = shiftBdDate(todayBd, -1);
  const twoDaysAgoBd = shiftBdDate(todayBd, -2);

  let nextStreak = current.streakDays;
  let nextFreezes = current.streakFreezes ?? 1;
  let streakBroken = false;

  if (current.lastActiveBdDate === todayBd) {
    nextStreak = Math.max(1, current.streakDays);
  } else if (current.lastActiveBdDate === yesterdayBd) {
    nextStreak = current.streakDays + 1;
  } else if (current.lastActiveBdDate === twoDaysAgoBd && nextFreezes > 0) {
    nextFreezes -= 1;
    nextStreak = current.streakDays + 1;
  } else {
    if (current.lastActiveBdDate !== null) {
      streakBroken = true;
    }
    nextStreak = 1;
  }

  let nextCoins = current.coins + Math.max(0, Math.round(coinsDelta));
  let nextWager: StreakWagerState | null = current.activeWager ?? null;
  let wagerJustWon = false;

  if (nextWager && nextWager.status === 'active') {
    if (streakBroken && nextWager.completedDays.length > 0) {
      nextWager = { ...nextWager, status: 'lost' };
    } else {
      const updatedDays = Array.from(
        new Set([...nextWager.completedDays, todayBd]),
      ).sort();
      if (updatedDays.length >= nextWager.targetDays) {
        nextWager = {
          ...nextWager,
          completedDays: updatedDays,
          status: 'won',
        };
        nextCoins += STREAK_WAGER_REWARD_COINS;
        wagerJustWon = true;
      } else {
        nextWager = {
          ...nextWager,
          completedDays: updatedDays,
        };
      }
    }
  }

  const nextWeekly = Array.from(new Set([todayBd, ...current.weeklyActivity]))
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 60);

  const updated: UserStatsRecord = {
    ...current,
    xp: current.xp + Math.max(0, Math.round(xpDelta)),
    coins: nextCoins,
    streakDays: nextStreak,
    longestStreak: Math.max(current.longestStreak ?? 0, nextStreak),
    streakFreezes: nextFreezes,
    activeWager: nextWager,
    lastActiveBdDate: todayBd,
    weeklyActivity: nextWeekly,
    totalSolved: current.totalSolved + answeredDelta,
    totalCorrect: current.totalCorrect + correctDelta,
    updatedAt: Date.now(),
  };

  return { updated, wagerJustWon };
}

/**
 * Records a completed MCQ session offline-first in Dexie IndexedDB and updates the Nano Store.
 */
export async function recordLocalQuizSession(params: {
  subjectSlug: string;
  chapterNo: number;
  answeredCount: number;
  correctCount: number;
  xpEarned: number;
  coinsEarned: number;
  wrongQuestionIds: readonly string[];
}): Promise<void> {
  const db = getOfflineDb();
  if (!db) return;

  const current = await loadOrMigrateUserStats();
  const { updated } = applyActivityToStats(
    current,
    params.xpEarned,
    params.coinsEarned,
    params.answeredCount,
    params.correctCount,
  );

  await db.userStats.put(updated);
  $userStats.set(updated);

  // Track real per-chapter accuracy for Weakness Analytics (/analytics)
  if (params.answeredCount > 0) {
    const chapterKey = `${params.subjectSlug}:ch-${params.chapterNo}`;
    const prevMastery = await db.chapterMastery.get(chapterKey);
    await db.chapterMastery.put({
      chapterKey,
      subjectSlug: params.subjectSlug,
      chapterNo: params.chapterNo,
      totalAttempts: (prevMastery?.totalAttempts ?? 0) + params.answeredCount,
      totalCorrect: (prevMastery?.totalCorrect ?? 0) + params.correctCount,
      lastPracticedAt: Date.now(),
    });
  }

  // Auto-capture every wrong question into the offline Mistake Bank
  const now = Date.now();
  for (const qId of params.wrongQuestionIds) {
    const existing = await db.mistakeBank.get(qId);
    await db.mistakeBank.put({
      questionId: qId,
      subjectSlug: params.subjectSlug,
      chapterNo: params.chapterNo,
      wrongCount: (existing?.wrongCount ?? 0) + 1,
      lastWrongAt: now,
    });
  }
}

/**
 * Records a completed Daily 10-MCQ Sprint once per UTC+6 Bangladesh calendar day.
 */
export async function recordDailySprintCompletion(params: {
  bdDate: string;
  totalQuestions: number;
  correctCount: number;
}): Promise<{ xpEarned: number; coinsEarned: number; wagerJustWon: boolean }> {
  const db = getOfflineDb();
  const xpEarned = params.correctCount * 10 + 30;
  const coinsEarned = params.correctCount * 2 + 15;
  if (!db) return { xpEarned, coinsEarned, wagerJustWon: false };

  const existing = await db.dailySprints.get(params.bdDate);
  if (existing) {
    return {
      xpEarned: existing.xpEarned,
      coinsEarned: existing.coinsEarned,
      wagerJustWon: false,
    };
  }

  await db.dailySprints.put({
    bdDate: params.bdDate,
    totalQuestions: params.totalQuestions,
    correctCount: params.correctCount,
    xpEarned,
    coinsEarned,
    completedAt: Date.now(),
  });

  const current = await loadOrMigrateUserStats();
  const { updated, wagerJustWon } = applyActivityToStats(
    current,
    xpEarned,
    coinsEarned,
    params.totalQuestions,
    params.correctCount,
  );

  await db.userStats.put(updated);
  $userStats.set(updated);

  return { xpEarned, coinsEarned, wagerJustWon };
}

/**
 * Buys 1 Streak Freeze Shield using earned study Coins (never paywalled).
 */
export async function purchaseStreakFreeze(): Promise<{
  ok: boolean;
  messageBn: string;
}> {
  const db = getOfflineDb();
  if (!db) return { ok: false, messageBn: 'অফলাইন স্টোরেজ পাওয়া যায়নি।' };

  const current = await loadOrMigrateUserStats();
  const freezes = current.streakFreezes ?? 1;

  if (freezes >= MAX_STREAK_FREEZES) {
    return { ok: false, messageBn: 'সর্বোচ্চ ৫টি ফ্রিজ শিল্ড জমা আছে।' };
  }
  if (current.coins < STREAK_FREEZE_COST_COINS) {
    return {
      ok: false,
      messageBn: `কমপক্ষে ৪০ কয়েন প্রয়োজন (বর্তমান: ${current.coins})।`,
    };
  }

  const updated: UserStatsRecord = {
    ...current,
    coins: current.coins - STREAK_FREEZE_COST_COINS,
    streakFreezes: freezes + 1,
    updatedAt: Date.now(),
  };

  await db.userStats.put(updated);
  $userStats.set(updated);
  return { ok: true, messageBn: '✓ ১টি স্ট্রিক ফ্রিজ শিল্ড যুক্ত হয়েছে!' };
}

/**
 * Stakes 50 earned Coins on a 7-Day Streak Wager to win 100 Coins.
 */
export async function startSevenDayStreakWager(): Promise<{
  ok: boolean;
  messageBn: string;
}> {
  const db = getOfflineDb();
  if (!db) return { ok: false, messageBn: 'অফলাইন স্টোরেজ পাওয়া যায়নি।' };

  const current = await loadOrMigrateUserStats();
  if (current.activeWager?.status === 'active') {
    return { ok: false, messageBn: 'একটি ৭-দিনের চ্যালেঞ্জ ইতিমধ্যে চলছে।' };
  }
  if (current.coins < STREAK_WAGER_STAKE_COINS) {
    return {
      ok: false,
      messageBn: `চ্যালেঞ্জ শুরু করতে ৫০ কয়েন প্রয়োজন।`,
    };
  }

  const todayBd = getBdDateString();
  const alreadyActiveToday = current.weeklyActivity.includes(todayBd);

  const wager: StreakWagerState = {
    startBdDate: todayBd,
    targetDays: STREAK_WAGER_TARGET_DAYS,
    stakeCoins: STREAK_WAGER_STAKE_COINS,
    completedDays: alreadyActiveToday ? [todayBd] : [],
    status: 'active',
  };

  const updated: UserStatsRecord = {
    ...current,
    coins: current.coins - STREAK_WAGER_STAKE_COINS,
    activeWager: wager,
    updatedAt: Date.now(),
  };

  await db.userStats.put(updated);
  $userStats.set(updated);
  return {
    ok: true,
    messageBn: '✓ ৭-দিনের ওয়েজার চালু! টানা ৭ দিন অনুশীলনে ১০০ কয়েন পাবে।',
  };
}

/**
 * Queues a student question error report locally (works offline; synced in Sprint 6).
 */
export async function queueErrorReport(params: {
  questionType: 'mcq' | 'cq' | 'formula';
  questionId: string;
  subjectSlug: string;
  reason:
    | 'wrong_answer'
    | 'typo_or_bijoy'
    | 'missing_diagram'
    | 'duplicate'
    | 'other';
  note: string;
}): Promise<void> {
  const db = getOfflineDb();
  if (!db) return;

  await db.syncQueue.add({
    action: 'error_report',
    payload: {
      questionType: params.questionType,
      questionId: params.questionId,
      subjectSlug: params.subjectSlug,
      reason: params.reason,
      note: params.note.trim().slice(0, 500),
    },
    createdAt: Date.now(),
  });
}
