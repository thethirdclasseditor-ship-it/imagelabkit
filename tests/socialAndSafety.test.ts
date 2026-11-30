import { describe, expect, it } from 'vitest';
import { calculateBattlePoints, sanitizeRoomCode } from '@lib/battleClient';
import {
  buildQaPageSchema,
  parseSafeProseBlocks,
  tokenizeInlineMarkdown,
} from '@lib/safeMarkdown';

describe('1v1 Quiz Battle Helpers', () => {
  it('sanitizes room codes to 6 uppercase unambiguous chars', () => {
    expect(sanitizeRoomCode(' x9k-2pm!! ')).toBe('X9K2PM');
    expect(sanitizeRoomCode('01IOab23')).toBe('AB23');
    expect(sanitizeRoomCode('abcdefgh')).toBe('ABCDEF');
  });

  it('awards 0 on wrong answers and speed bonus up to 150 on fast correct answers', () => {
    expect(calculateBattlePoints(false, 1200)).toBe(0);
    expect(calculateBattlePoints(true, 1000)).toBeGreaterThanOrEqual(145);
    expect(calculateBattlePoints(true, 20000)).toBe(100);
    expect(calculateBattlePoints(true, 50)).toBeLessThanOrEqual(150);
  });
});

describe('XSS-Safe Markdown Prose Parser', () => {
  it('parses bold, italic, code, and bullet lists cleanly without executing raw HTML', () => {
    const input = [
      'দেখো **সঠিক সূত্র** এবং *ব্যাখ্যা* সাথে `a^2 + b^2`।',
      '',
      '- প্রথম ধাপ: <script>alert(1)</script>',
      '- দ্বিতীয় ধাপ: <img src=x onerror=alert(2)>',
    ].join('\n');

    const blocks = parseSafeProseBlocks(input);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.kind).toBe('paragraph');
    expect(blocks[1]?.kind).toBe('list');

    const inline = tokenizeInlineMarkdown('**হ্যালো** `code` *world*');
    expect(inline.map((t) => t.kind)).toEqual([
      'strong',
      'text',
      'code',
      'text',
      'em',
    ]);
  });
});

describe('Google 2026 QAPage JSON-LD Schema Builder', () => {
  it('sets acceptedAnswer for verified solution and puts remaining in suggestedAnswer', () => {
    const schema = buildQaPageSchema({
      id: 'd1',
      url: 'https://nirbhul-app.workers.dev/doubts/d1',
      title: 'সরলরেখার ঢাল নির্ণয়ের নিয়ম কী?',
      body: 'দুটি বিন্দু $(1,2)$ ও $(3,6)$ দিয়ে যাওয়া রেখার ঢাল কত?',
      authorName: 'রাফি',
      upvoteCount: 4,
      createdAt: '2026-11-29T08:00:00Z',
      answers: [
        {
          id: 'a1',
          body: 'ঢাল $m = (6-2)/(3-1) = 2$।',
          authorName: 'তানভীর',
          upvoteCount: 7,
          isVerified: true,
          createdAt: '2026-11-29T08:15:00Z',
        },
        {
          id: 'a2',
          body: 'কোটিদ্বয়ের অন্তর ভাগ ভুজদ্বয়ের অন্তর।',
          authorName: 'নুসরাত',
          upvoteCount: 2,
          isVerified: false,
          createdAt: '2026-11-29T08:20:00Z',
        },
      ],
    });

    const entity = schema.mainEntity as Record<string, unknown>;
    expect(schema['@type']).toBe('QAPage');
    expect(entity['@type']).toBe('Question');
    expect(entity.answerCount).toBe(2);
    expect((entity.acceptedAnswer as Record<string, unknown>).upvoteCount).toBe(7);
    expect(Array.isArray(entity.suggestedAnswer)).toBe(true);
    expect((entity.suggestedAnswer as unknown[]).length).toBe(1);
  });
});
