import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getOfflineDb,
  type FsrsCardRecord,
  type MistakeBankRecord,
} from '@db/database';
import { MathContent } from '@features/cq-reader/MathContent';
import { loadCatalogManifest, loadChapterChunk } from '@lib/contentLoader';
import {
  applyFsrsReview,
  previewFsrsGrades,
} from '@lib/fsrsEngine';
import { playFeedbackTone } from '@lib/localProgress';
import { toBanglaDigits } from '@lib/time';
import type { McqItem } from '@/types/content';

type ReviewTab = 'fsrs' | 'mistakes' | 'add';

interface ResolvedMistake {
  record: MistakeBankRecord;
  subjectTitleBn: string;
  mcq: McqItem | null;
}

const OPTION_LETTERS = ['ক', 'খ', 'গ', 'ঘ'] as const;

export function ReviewHub() {
  const [tab, setTab] = useState<ReviewTab>('fsrs');
  const [loading, setLoading] = useState<boolean>(true);
  const [cards, setCards] = useState<FsrsCardRecord[]>([]);
  const [mistakes, setMistakes] = useState<ResolvedMistake[]>([]);

  // Active FSRS Session State
  const [revealed, setRevealed] = useState<boolean>(false);
  const [reviewedToday, setReviewedToday] = useState<number>(0);

  // Custom Flashcard Form State
  const [customFront, setCustomFront] = useState<string>('');
  const [customBack, setCustomBack] = useState<string>('');
  const [customNote, setCustomNote] = useState<string>('');
  const [customSavedMsg, setCustomSavedMsg] = useState<string | null>(null);

  const hydrateAll = useCallback(async () => {
    const db = getOfflineDb();
    if (!db) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const [rawCards, rawMistakes, manifest] = await Promise.all([
        db.fsrsCards.toArray(),
        db.mistakeBank.orderBy('lastWrongAt').reverse().toArray(),
        loadCatalogManifest(),
      ]);

      // Build quick lookup map for chunk hydration (needed to resolve Mistake Bank & Formula cards)
      const subjectBySlug = new Map(
        (manifest?.subjects ?? []).map((s) => [s.slug, s]),
      );

      // 1. Hydrate any FSRS formula cards missing frontText/backText
      const hydratedCards: FsrsCardRecord[] = [];
      for (const card of rawCards) {
        if (card.frontText && card.backText) {
          hydratedCards.push(card);
          continue;
        }

        let resolvedCard = card;
        if (card.cardId.startsWith('formula:')) {
          const parts = card.cardId.split(':');
          const formulaId = parts[2];
          const subj = subjectBySlug.get(card.subjectSlug);
          if (subj && formulaId) {
            for (const ch of subj.chapters) {
              if (ch.formulaCount === 0) continue;
              try {
                const chunk = await loadChapterChunk({
                  level: subj.level,
                  subjectSlug: subj.slug,
                  chapterNo: ch.chapterNo,
                  chunkPath: ch.chunkPath,
                  expectedHash: ch.chunkHash,
                });
                const found = chunk.formulas.find((f) => f.id === formulaId);
                if (found) {
                  resolvedCard = {
                    ...card,
                    frontText: `${subj.titleBn} — ${found.titleBn}`,
                    backText: found.latex.includes('$')
                      ? found.latex
                      : `$$${found.latex}$$`,
                    noteText: found.explanationBn,
                    chapterNo: ch.chapterNo,
                    sourceType: 'formula',
                  };
                  await db.fsrsCards.put(resolvedCard);
                  break;
                }
              } catch {
                // Skip offline uncached chapters cleanly
              }
            }
          }
        }

        hydratedCards.push(resolvedCard);
      }

      // 2. Resolve Mistake Bank entries against offline/edge chapter chunks
      const neededChapters = new Map<
        string,
        { level: string; subjectSlug: string; chapterNo: number; chunkPath: string; chunkHash: string }
      >();

      for (const m of rawMistakes) {
        const subj = subjectBySlug.get(m.subjectSlug);
        const ch = subj?.chapters.find((c) => c.chapterNo === m.chapterNo);
        if (subj && ch) {
          neededChapters.set(`${m.subjectSlug}:${m.chapterNo}`, {
            level: subj.level,
            subjectSlug: subj.slug,
            chapterNo: ch.chapterNo,
            chunkPath: ch.chunkPath,
            chunkHash: ch.chunkHash,
          });
        }
      }

      const mcqById = new Map<string, McqItem>();
      await Promise.all(
        Array.from(neededChapters.values()).map(async (target) => {
          try {
            const chunk = await loadChapterChunk({
              level: target.level,
              subjectSlug: target.subjectSlug,
              chapterNo: target.chapterNo,
              chunkPath: target.chunkPath,
              expectedHash: target.chunkHash,
            });
            for (const q of chunk.mcqs) {
              mcqById.set(q.id, q);
            }
          } catch {
            // Keep graceful fallback if offline
          }
        }),
      );

      const resolvedMistakes: ResolvedMistake[] = rawMistakes.map((record) => ({
        record,
        subjectTitleBn:
          subjectBySlug.get(record.subjectSlug)?.titleBn ?? record.subjectSlug,
        mcq: mcqById.get(record.questionId) ?? null,
      }));

      setCards(hydratedCards);
      setMistakes(resolvedMistakes);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrateAll();
  }, [hydrateAll]);

  const dueCards = useMemo(() => {
    const now = Date.now();
    return cards
      .filter((c) => c.dueAt <= now)
      .sort((a, b) => a.dueAt - b.dueAt);
  }, [cards]);

  const activeCard = dueCards[0] ?? null;

  const gradeOptions = useMemo(() => {
    if (!activeCard) return [];
    return previewFsrsGrades(activeCard);
  }, [activeCard]);

  const handleGradeCard = async (grade: (typeof gradeOptions)[number]['grade']) => {
    if (!activeCard) return;
    const db = getOfflineDb();
    const updated = applyFsrsReview(activeCard, grade);

    playFeedbackTone(grade === 1 ? 'wrong' : 'correct');

    if (db) {
      await db.fsrsCards.put(updated);
    }

    setCards((prev) =>
      prev.map((c) => (c.cardId === updated.cardId ? updated : c)),
    );
    setRevealed(false);
    setReviewedToday((n) => n + 1);
  };

  const handlePromoteMistakeToFsrs = async (entry: ResolvedMistake) => {
    const db = getOfflineDb();
    if (!db || !entry.mcq) return;

    const cardId = `mcq:${entry.record.subjectSlug}:${entry.mcq.id}`;
    const newCard: FsrsCardRecord = {
      cardId,
      subjectSlug: entry.record.subjectSlug,
      dueAt: Date.now(),
      stability: 0,
      difficulty: 0,
      reps: 0,
      lapses: 0,
      state: 0,
      frontText: entry.mcq.stem
        ? `${entry.mcq.stem}\n\n${entry.mcq.question}`
        : entry.mcq.question,
      backText: `সঠিক উত্তর (${OPTION_LETTERS[entry.mcq.correctIndex]}): ${
        entry.mcq.options[entry.mcq.correctIndex] ?? ''
      }`,
      noteText: entry.mcq.explanation,
      chapterNo: entry.record.chapterNo,
      sourceType: 'mcq',
    };

    await db.fsrsCards.put(newCard);
    setCards((prev) => {
      const exists = prev.some((c) => c.cardId === cardId);
      return exists
        ? prev.map((c) => (c.cardId === cardId ? newCard : c))
        : [...prev, newCard];
    });
  };

  const handleClearMistake = async (questionId: string) => {
    const db = getOfflineDb();
    if (db) {
      await db.mistakeBank.delete(questionId);
    }
    setMistakes((prev) =>
      prev.filter((m) => m.record.questionId !== questionId),
    );
  };

  const handleCreateCustomCard = async (e: React.FormEvent) => {
    e.preventDefault();
    const front = customFront.trim();
    const back = customBack.trim();
    if (!front || !back) return;

    const db = getOfflineDb();
    const card: FsrsCardRecord = {
      cardId: `custom:${Date.now()}`,
      subjectSlug: 'custom',
      dueAt: Date.now(),
      stability: 0,
      difficulty: 0,
      reps: 0,
      lapses: 0,
      state: 0,
      frontText: front,
      backText: back,
      noteText: customNote.trim() || undefined,
      sourceType: 'custom',
    };

    if (db) {
      await db.fsrsCards.put(card);
    }
    setCards((prev) => [...prev, card]);
    setCustomFront('');
    setCustomBack('');
    setCustomNote('');
    setCustomSavedMsg('✓ নতুন FSRS ফ্ল্যাশকার্ড যুক্ত হয়েছে!');
  };

  const fsrsIdSet = useMemo(() => new Set(cards.map((c) => c.cardId)), [cards]);

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">FSRS স্পেসড রিপিটিশন ও ভুল ব্যাংক</span>
        <h1 className="hub-title">স্মার্ট রিভিশন হাব</h1>
        <p className="hub-desc">
          কুইজে ভুল করা প্রশ্ন ও সংরক্ষিত সূত্রগুলো ভুলে যাওয়ার ঠিক আগেই স্বয়ংক্রিয়ভাবে রিভিশনে চলে আসবে।
        </p>

        <div className="hub-actions-row">
          <span className="subject-pill is-live">
            আজকের বাকি: {toBanglaDigits(dueCards.length)} কার্ড
          </span>
          <span className="subject-pill">
            ভুল ব্যাংক: {toBanglaDigits(mistakes.length)} প্রশ্ন
          </span>
          {reviewedToday > 0 && (
            <span className="subject-pill">
              আজ সম্পন্ন: {toBanglaDigits(reviewedToday)}
            </span>
          )}
        </div>
      </section>

      {/* Section Tabs */}
      <div className="segmented-scroll" role="tablist" aria-label="রিভিশন ট্যাব">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'fsrs'}
          className={`chip-btn${tab === 'fsrs' ? ' is-active' : ''}`}
          onClick={() => setTab('fsrs')}
        >
          আজকের রিভিশন ({toBanglaDigits(dueCards.length)})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'mistakes'}
          className={`chip-btn${tab === 'mistakes' ? ' is-active' : ''}`}
          onClick={() => setTab('mistakes')}
        >
          ভুল ব্যাংক ({toBanglaDigits(mistakes.length)})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'add'}
          className={`chip-btn${tab === 'add' ? ' is-active' : ''}`}
          onClick={() => {
            setTab('add');
            setCustomSavedMsg(null);
          }}
        >
          + নতুন কার্ড বানাও
        </button>
      </div>

      {loading ? (
        <div className="ev-card empty-state-card">রিভিশন ডেটা লোড হচ্ছে...</div>
      ) : tab === 'fsrs' ? (
        activeCard ? (
          <article className="ev-card fsrs-card-stage">
            <div className="cq-card-head">
              <span className="cq-num-pill">
                {activeCard.sourceType === 'formula'
                  ? 'সূত্র কার্ড'
                  : activeCard.sourceType === 'mcq'
                    ? 'ভুল MCQ কার্ড'
                    : 'কাস্টম কার্ড'}
              </span>
              <span className="cq-board-pill">
                রিভিউ হয়েছে: {toBanglaDigits(activeCard.reps)} বার
              </span>
            </div>

            <div className="fsrs-card-front">
              <MathContent
                text={activeCard.frontText ?? 'কার্ডের প্রশ্ন (অফলাইনে ক্যাশ হয়নি)'}
              />
            </div>

            {!revealed ? (
              <button
                type="button"
                className="primary-btn"
                onClick={() => setRevealed(true)}
              >
                উত্তর দেখো
              </button>
            ) : (
              <>
                <div className="fsrs-card-back">
                  <MathContent text={activeCard.backText ?? 'উত্তর পাওয়া যায়নি'} />
                  {activeCard.noteText && (
                    <div
                      style={{
                        marginTop: '8px',
                        fontSize: '0.84rem',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <strong>ব্যাখ্যা: </strong>
                      <MathContent text={activeCard.noteText} />
                    </div>
                  )}
                </div>

                <div className="fsrs-grade-grid" role="group" aria-label="স্মৃতি মূল্যায়ন">
                  {gradeOptions.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      className={`fsrs-grade-btn tone-${opt.tone}`}
                      onClick={() => void handleGradeCard(opt.grade)}
                    >
                      <span>{opt.labelBn}</span>
                      <span className="fsrs-grade-interval">
                        {opt.intervalLabelBn}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </article>
        ) : (
          <section className="ev-card empty-state-card">
            <h2 style={{ margin: '0 0 6px', fontSize: '1.08rem' }}>
              {cards.length === 0
                ? 'এখনো কোনো FSRS কার্ড যুক্ত করা হয়নি'
                : 'দারুণ! আজকের সব রিভিশন শেষ ✓'}
            </h2>
            <p style={{ margin: '0 0 14px', fontSize: '0.88rem' }}>
              {cards.length === 0
                ? 'ভুল ব্যাংক বা সূত্রব্যাংক থেকে যেকোনো প্রশ্ন/সূত্র ১ ট্যাপে FSRS কার্ডে যোগ করো।'
                : `মোট ${toBanglaDigits(cards.length)}টি কার্ড স্মার্ট শিডিউলে সংরক্ষিত আছে।`}
            </p>
            <div className="hub-actions-row" style={{ justifyContent: 'center' }}>
              {mistakes.length > 0 && (
                <button
                  type="button"
                  className="primary-btn"
                  onClick={() => setTab('mistakes')}
                >
                  ভুল ব্যাংক দেখো ({toBanglaDigits(mistakes.length)})
                </button>
              )}
              <a href="/daily" className="secondary-btn">
                দৈনিক কুইজ খেলো
              </a>
            </div>
          </section>
        )
      ) : tab === 'mistakes' ? (
        mistakes.length === 0 ? (
          <div className="ev-card empty-state-card">
            তোমার ভুল ব্যাংক এখন একদম খালি! কোনো MCQ-তে ভুল করলে তা স্বয়ংক্রিয়ভাবে এখানে জমা হবে।
          </div>
        ) : (
          <div className="cq-shell">
            {mistakes.map((entry) => {
              const cardId = `mcq:${entry.record.subjectSlug}:${entry.record.questionId}`;
              const inFsrs = fsrsIdSet.has(cardId);

              return (
                <article key={entry.record.questionId} className="ev-card cq-card">
                  <div className="cq-card-head">
                    <div className="cq-card-id-group">
                      <span className="cq-num-pill">
                        {entry.subjectTitleBn} • অধ্যায়{' '}
                        {toBanglaDigits(entry.record.chapterNo)}
                      </span>
                      <span
                        className="cq-board-pill"
                        style={{
                          background: 'var(--danger-soft)',
                          color: 'var(--danger)',
                        }}
                      >
                        ✕ {toBanglaDigits(entry.record.wrongCount)} বার ভুল
                      </span>
                    </div>

                    <div className="cq-rating-actions">
                      {entry.mcq && (
                        <button
                          type="button"
                          className={`cq-rate-btn${inFsrs ? ' is-mastered' : ''}`}
                          onClick={() => void handlePromoteMistakeToFsrs(entry)}
                        >
                          {inFsrs ? '✓ FSRS-এ আছে' : '+ FSRS কার্ড'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="cq-rate-btn"
                        onClick={() =>
                          void handleClearMistake(entry.record.questionId)
                        }
                      >
                        পেরেছি ✓
                      </button>
                    </div>
                  </div>

                  {entry.mcq ? (
                    <>
                      {entry.mcq.stem && (
                        <div className="cq-stem-box">
                          <MathContent text={entry.mcq.stem} />
                        </div>
                      )}
                      <div style={{ fontWeight: 700, whiteSpace: 'pre-line' }}>
                        <MathContent text={entry.mcq.question} />
                      </div>
                      <div
                        style={{
                          fontSize: '0.88rem',
                          color: 'var(--success)',
                          fontWeight: 700,
                        }}
                      >
                        ✓ সঠিক উত্তর ({OPTION_LETTERS[entry.mcq.correctIndex]}):{' '}
                        <MathContent
                          text={entry.mcq.options[entry.mcq.correctIndex] ?? ''}
                        />
                      </div>
                      {entry.mcq.explanation && (
                        <div
                          className="cq-part-answer"
                          style={{ borderRadius: '10px', borderTop: 'none' }}
                        >
                          <strong>ব্যাখ্যা: </strong>
                          <MathContent text={entry.mcq.explanation} />
                        </div>
                      )}
                    </>
                  ) : (
                    <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                      প্রশ্ন আইডি: {entry.record.questionId} (বিস্তারিত দেখতে অনলাইনে সংযুক্ত হও)
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )
      ) : (
        <form className="ev-card cq-card" onSubmit={(e) => void handleCreateCustomCard(e)}>
          <h2 className="section-title">নিজের ফ্ল্যাশকার্ড তৈরি করো</h2>
          <div>
            <label
              htmlFor="fsrs-front"
              style={{ display: 'block', marginBottom: '6px', fontWeight: 700, fontSize: '0.88rem' }}
            >
              প্রশ্ন / সূত্রের নাম
            </label>
            <textarea
              id="fsrs-front"
              rows={2}
              required
              className="search-input"
              style={{ height: 'auto', padding: '10px 12px' }}
              value={customFront}
              onChange={(e) => setCustomFront(e.target.value)}
              placeholder="যেমন: কারবারি অর্থায়নের চূড়ান্ত লক্ষ্য কী?"
            />
          </div>

          <div>
            <label
              htmlFor="fsrs-back"
              style={{ display: 'block', marginBottom: '6px', fontWeight: 700, fontSize: '0.88rem' }}
            >
              সঠিক উত্তর (LaTeX সাপোর্ট: $a^2 + b^2$)
            </label>
            <textarea
              id="fsrs-back"
              rows={2}
              required
              className="search-input"
              style={{ height: 'auto', padding: '10px 12px' }}
              value={customBack}
              onChange={(e) => setCustomBack(e.target.value)}
              placeholder="যেমন: শেয়ারহোল্ডারদের সম্পদ সর্বাধিকরণ"
            />
          </div>

          <div>
            <label
              htmlFor="fsrs-note"
              style={{ display: 'block', marginBottom: '6px', fontWeight: 700, fontSize: '0.88rem' }}
            >
              সংক্ষিপ্ত ব্যাখ্যা (ঐচ্ছিক)
            </label>
            <input
              id="fsrs-note"
              type="text"
              className="search-input"
              style={{ paddingLeft: '12px' }}
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              placeholder="মনে রাখার কৌশল বা উদাহরণ..."
            />
          </div>

          {customSavedMsg && (
            <p style={{ margin: 0, color: 'var(--success)', fontWeight: 700, fontSize: '0.88rem' }}>
              {customSavedMsg}
            </p>
          )}

          <button type="submit" className="primary-btn">
            FSRS ডেকে সেভ করো
          </button>
        </form>
      )}
    </div>
  );
}
