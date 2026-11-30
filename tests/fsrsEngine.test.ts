import { describe, expect, it } from 'vitest';
import { Rating } from 'ts-fsrs';
import type { FsrsCardRecord } from '@db/database';
import {
  applyFsrsReview,
  previewFsrsGrades,
  seededShuffle,
} from '@lib/fsrsEngine';

const sampleCard: FsrsCardRecord = {
  cardId: 'formula:higher-math-1st-paper:f1',
  subjectSlug: 'higher-math-1st-paper',
  dueAt: Date.parse('2026-11-29T06:00:00Z'),
  stability: 0,
  difficulty: 0,
  reps: 0,
  lapses: 0,
  state: 0,
  frontText: 'সরলরেখার ঢাল নির্ণয়ের সূত্র',
  backText: '$$m = \\frac{y_2 - y_1}{x_2 - x_1}$$',
};

describe('FSRS Spaced Repetition Engine', () => {
  it('returns 4 Bangla rating options with valid future intervals', () => {
    const now = new Date('2026-11-29T06:00:00Z');
    const previews = previewFsrsGrades(sampleCard, now);

    expect(previews).toHaveLength(4);
    expect(previews.map((p) => p.key)).toEqual(['again', 'hard', 'good', 'easy']);
    for (const p of previews) {
      expect(p.intervalLabelBn.length).toBeGreaterThan(0);
    }
  });

  it('schedules Easy farther into the future than Again and increments reps', () => {
    const now = new Date('2026-11-29T06:00:00Z');
    const afterAgain = applyFsrsReview(sampleCard, Rating.Again, now);
    const afterEasy = applyFsrsReview(sampleCard, Rating.Easy, now);

    expect(afterAgain.reps).toBe(1);
    expect(afterEasy.reps).toBe(1);
    expect(afterEasy.dueAt).toBeGreaterThan(afterAgain.dueAt);
    expect(afterEasy.stability).toBeGreaterThan(afterAgain.stability);
  });
});

describe('UTC+6 Daily Challenge Seeded Shuffle', () => {
  it('produces identical question order for the same Bangladesh date and differs across dates', () => {
    const items = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10'];

    const runA = seededShuffle(items, 'daily-mcqs:2026-11-29');
    const runB = seededShuffle(items, 'daily-mcqs:2026-11-29');
    const nextDay = seededShuffle(items, 'daily-mcqs:2026-11-30');

    expect(runA).toEqual(runB);
    expect(runA).not.toEqual(nextDay);
    expect(runA).toHaveLength(items.length);
  });
});
