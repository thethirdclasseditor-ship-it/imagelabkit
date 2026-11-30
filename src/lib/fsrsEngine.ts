import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card,
  type Grade,
} from 'ts-fsrs';
import type { FsrsCardRecord } from '@db/database';
import { toBanglaDigits } from '@lib/time';

export type ReviewGradeKey = 'again' | 'hard' | 'good' | 'easy';

export interface GradeOptionMeta {
  key: ReviewGradeKey;
  grade: Grade;
  labelBn: string;
  intervalLabelBn: string;
  tone: 'danger' | 'warning' | 'success' | 'accent';
}

const FSRS_SCHEDULER = fsrs(
  generatorParameters({
    request_retention: 0.9,
    maximum_interval: 365,
    enable_fuzz: false,
  }),
);

const STATE_FROM_NUM: Record<0 | 1 | 2 | 3, State> = {
  0: State.New,
  1: State.Learning,
  2: State.Review,
  3: State.Relearning,
};

function stateToNum(state: State): 0 | 1 | 2 | 3 {
  if (state === State.Learning) return 1;
  if (state === State.Review) return 2;
  if (state === State.Relearning) return 3;
  return 0;
}

/**
 * Hydrates a Dexie FsrsCardRecord into a full ts-fsrs Card safely across library versions.
 */
export function recordToFsrsCard(record: FsrsCardRecord): Card {
  const base = createEmptyCard(new Date(record.dueAt));
  return {
    ...base,
    due: new Date(record.dueAt),
    stability: record.stability,
    difficulty: record.difficulty,
    elapsed_days: record.elapsedDays ?? base.elapsed_days,
    scheduled_days: record.scheduledDays ?? base.scheduled_days,
    learning_steps: record.learningSteps ?? base.learning_steps,
    reps: record.reps,
    lapses: record.lapses,
    state: STATE_FROM_NUM[record.state] ?? State.New,
    last_review: record.lastReviewAt ? new Date(record.lastReviewAt) : undefined,
  };
}

/**
 * Formats the time span between `now` and `nextDue` into natural Bangla study intervals.
 */
export function formatIntervalBn(nowMs: number, nextDueMs: number): string {
  const diffMs = Math.max(60_000, nextDueMs - nowMs);
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 60) {
    return `${toBanglaDigits(minutes)} মিনিট`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${toBanglaDigits(hours)} ঘণ্টা`;
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return `${toBanglaDigits(days)} দিন`;
  }
  const months = Math.round(days / 30);
  return `${toBanglaDigits(months)} মাস`;
}

/**
 * Previews all 4 recall buttons (`ভুলে গেছি / কঠিন / ভালো / সহজ`) with live FSRS next intervals.
 */
export function previewFsrsGrades(
  record: FsrsCardRecord,
  now: Date = new Date(),
): GradeOptionMeta[] {
  const card = recordToFsrsCard(record);
  const outcomes = FSRS_SCHEDULER.repeat(card, now);
  const nowMs = now.getTime();

  return [
    {
      key: 'again',
      grade: Rating.Again,
      labelBn: 'ভুলে গেছি',
      intervalLabelBn: formatIntervalBn(
        nowMs,
        outcomes[Rating.Again].card.due.getTime(),
      ),
      tone: 'danger',
    },
    {
      key: 'hard',
      grade: Rating.Hard,
      labelBn: 'কঠিন',
      intervalLabelBn: formatIntervalBn(
        nowMs,
        outcomes[Rating.Hard].card.due.getTime(),
      ),
      tone: 'warning',
    },
    {
      key: 'good',
      grade: Rating.Good,
      labelBn: 'ভালো',
      intervalLabelBn: formatIntervalBn(
        nowMs,
        outcomes[Rating.Good].card.due.getTime(),
      ),
      tone: 'success',
    },
    {
      key: 'easy',
      grade: Rating.Easy,
      labelBn: 'সহজ',
      intervalLabelBn: formatIntervalBn(
        nowMs,
        outcomes[Rating.Easy].card.due.getTime(),
      ),
      tone: 'accent',
    },
  ];
}

/**
 * Applies a student's FSRS rating and returns the updated Dexie FsrsCardRecord.
 */
export function applyFsrsReview(
  record: FsrsCardRecord,
  grade: Grade,
  now: Date = new Date(),
): FsrsCardRecord {
  const card = recordToFsrsCard(record);
  const outcomes = FSRS_SCHEDULER.repeat(card, now);
  const next = outcomes[grade].card;

  return {
    ...record,
    dueAt: next.due.getTime(),
    stability: next.stability,
    difficulty: next.difficulty,
    elapsedDays: next.elapsed_days,
    scheduledDays: next.scheduled_days,
    learningSteps: next.learning_steps,
    reps: next.reps,
    lapses: next.lapses,
    state: stateToNum(next.state),
    lastReviewAt: now.getTime(),
  };
}

/**
 * Deterministic string-to-32-bit seed hash (FNV-1a) for UTC+6 Daily Challenges.
 */
function hashSeedString(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic Fisher-Yates shuffle seeded by a Bangladesh calendar date (e.g., "2026-11-29").
 * Every student across Bangladesh gets the exact same Daily 10-MCQ Sprint on the same date.
 */
export function seededShuffle<T>(items: readonly T[], seedKey: string): T[] {
  const arr = [...items];
  let state = hashSeedString(seedKey) || 1;

  const nextRand = (): number => {
    // Mulberry32 deterministic PRNG
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j]!;
    arr[j] = tmp!;
  }

  return arr;
}
