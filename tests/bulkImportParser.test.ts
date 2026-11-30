import { describe, expect, it } from 'vitest';
import { parseCsvTextForDryRun } from '@lib/bulkImportParser';

describe('Admin Dry-Run Bulk Importer (4-Stage Validation)', () => {
  it('auto-merges shuffled-option exact duplicates and rejects Bijoy/invalid rows', async () => {
    const csv = [
      'chapter_no,chapter_name,board_tag,stem,question,opt_a,opt_b,opt_c,opt_d,correct_ans,explanation',
      '1,অর্থায়নের সূচনা,ঢা. বো. ২৩,,অর্থায়নের মূল লক্ষ্য কোনটি?,মুনাফা সর্বাধিকরণ,সম্পদ সর্বাধিকরণ,বিক্রয় বৃদ্ধি,ব্যয় হ্রাস,B,শেয়ারহোল্ডারদের সম্পদ সর্বাধিকরণই মূল লক্ষ্য।',
      '1,অর্থায়নের সূচনা,রা. বো. ২৪,,অর্থায়নের মূল লক্ষ্য কোনটি?,ব্যয় হ্রাস,মুনাফা সর্বাধিকরণ,সম্পদ সর্বাধিকরণ,বিক্রয় বৃদ্ধি,C,সংক্ষিপ্ত ব্যাখ্যা',
      '1,অর্থায়নের সূচনা,কু. বো. ২৩,,মুদ্রাস্ফীতি & অর্থনীতি কী?,ক,খ,গ,ঘ,A,ভুল বিজয় চিহ্ন',
      '1,অর্থায়নের সূচনা,সি. বো. ২৩,,অসম্পূর্ণ প্রশ্ন?,শুধু ক,,,ঘ,Z,',
    ].join('\n');

    const report = await parseCsvTextForDryRun(csv);

    expect(report.cleanReady).toHaveLength(1);
    expect(report.exactDuplicatesInFile).toBe(1);
    expect(report.rejected).toHaveLength(2);

    const merged = report.cleanReady[0]!;
    expect(merged.boardTags).toEqual(['ঢা. বো. ২৩', 'রা. বো. ২৪']);
    // Preserves the longer explanation when merging duplicates
    expect(merged.explanation).toContain('শেয়ারহোল্ডারদের');
  });
});
