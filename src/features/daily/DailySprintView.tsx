import { useEffect, useMemo, useState } from 'react';
import { useStore } from '@nanostores/react';
import { getOfflineDb, type DailySprintRecord } from '@db/database';
import { MathContent } from '@features/cq-reader/MathContent';
import { loadCatalogManifest, loadChapterChunk } from '@lib/contentLoader';
import { seededShuffle } from '@lib/fsrsEngine';
import {
  MAX_STREAK_FREEZES,
  playFeedbackTone,
  purchaseStreakFreeze,
  recordDailySprintCompletion,
  startSevenDayStreakWager,
  STREAK_FREEZE_COST_COINS,
  STREAK_WAGER_REWARD_COINS,
  STREAK_WAGER_STAKE_COINS,
} from '@lib/localProgress';
import { getBdDateString, toBanglaDigits } from '@lib/time';
import { $userStats, hydrateClientApp } from '@stores/appStore';
import type { McqItem } from '@/types/content';

interface DailyQuestionItem {
  subjectTitleBn: string;
  subjectSlug: string;
  chapterNo: number;
  mcq: McqItem;
}

const OPTION_LETTERS = ['ক', 'খ', 'গ', 'ঘ'] as const;
const SPRINT_SIZE = 10;

function getLast28BdDates(todayIso: string): Array<{ iso: string; dayNum: string; isToday: boolean }> {
  const anchorMs = Date.parse(`${todayIso}T12:00:00Z`);
  const list: Array<{ iso: string; dayNum: string; isToday: boolean }> = [];
  for (let offset = 27; offset >= 0; offset -= 1) {
    const d = new Date(anchorMs - offset * 86_400_000);
    const iso = d.toISOString().slice(0, 10);
    list.push({
      iso,
      dayNum: toBanglaDigits(d.getUTCDate()),
      isToday: offset === 0,
    });
  }
  return list;
}

export function DailySprintView() {
  const stats = useStore($userStats);
  const todayBd = useMemo(() => getBdDateString(), []);
  const heatmapDays = useMemo(() => getLast28BdDates(todayBd), [todayBd]);
  const activeDates = useMemo(
    () => new Set(stats.weeklyActivity),
    [stats.weeklyActivity],
  );

  const [loading, setLoading] = useState<boolean>(true);
  const [todayRecord, setTodayRecord] = useState<DailySprintRecord | null>(null);
  const [questions, setQuestions] = useState<DailyQuestionItem[]>([]);

  // Active 10-MCQ Sprint State
  const [started, setStarted] = useState<boolean>(false);
  const [idx, setIdx] = useState<number>(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [correctCount, setCorrectCount] = useState<number>(0);
  const [completionBanner, setCompletionBanner] = useState<string | null>(null);
  const [shopNotice, setShopNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    async function boot() {
      await hydrateClientApp();
      const db = getOfflineDb();
      if (db) {
        const doneToday = await db.dailySprints.get(todayBd);
        if (active && doneToday) {
          setTodayRecord(doneToday);
        }
      }

      const manifest = await loadCatalogManifest();
      if (!manifest || manifest.totalMcqs === 0) {
        if (active) setLoading(false);
        return;
      }

      // Deterministically pick up to 4 chapters for today's Bangladesh date so download stays tiny
      const chapterTargets = manifest.subjects.flatMap((s) =>
        s.chapters
          .filter((c) => c.mcqCount > 0)
          .map((c) => ({
            level: s.level,
            subjectSlug: s.slug,
            subjectTitleBn: s.titleBn,
            chapterNo: c.chapterNo,
            chunkPath: c.chunkPath,
            chunkHash: c.chunkHash,
          })),
      );

      const pickedChapters = seededShuffle(
        chapterTargets,
        `daily-chapters:${todayBd}`,
      ).slice(0, 4);

      const pool: DailyQuestionItem[] = [];
      const seenHash = new Set<string>();

      for (const target of pickedChapters) {
        try {
          const chunk = await loadChapterChunk({
            level: target.level,
            subjectSlug: target.subjectSlug,
            chapterNo: target.chapterNo,
            chunkPath: target.chunkPath,
            expectedHash: target.chunkHash,
          });
          for (const mcq of chunk.mcqs) {
            if (seenHash.has(mcq.contentHash)) continue;
            seenHash.add(mcq.contentHash);
            pool.push({
              subjectTitleBn: target.subjectTitleBn,
              subjectSlug: target.subjectSlug,
              chapterNo: target.chapterNo,
              mcq,
            });
          }
        } catch {
          // Skip unavailable offline chunk cleanly
        }
      }

      const dailyTen = seededShuffle(pool, `daily-mcqs:${todayBd}`).slice(
        0,
        SPRINT_SIZE,
      );

      if (active) {
        setQuestions(dailyTen);
        setLoading(false);
      }
    }

    void boot();
    return () => {
      active = false;
    };
  }, [todayBd]);

  const currentItem = questions[idx];

  const handlePickOption = (optIdx: number) => {
    if (!currentItem || picked !== null) return;
    setPicked(optIdx);

    const isRight = optIdx === currentItem.mcq.correctIndex;
    if (isRight) {
      setCorrectCount((c) => c + 1);
      playFeedbackTone('correct');
    } else {
      playFeedbackTone('wrong');
      const db = getOfflineDb();
      if (db) {
        void db.mistakeBank.get(currentItem.mcq.id).then((prev) =>
          db.mistakeBank.put({
            questionId: currentItem.mcq.id,
            subjectSlug: currentItem.subjectSlug,
            chapterNo: currentItem.chapterNo,
            wrongCount: (prev?.wrongCount ?? 0) + 1,
            lastWrongAt: Date.now(),
          }),
        );
      }
    }
  };

  const handleNext = async () => {
    if (idx + 1 < questions.length) {
      setIdx((n) => n + 1);
      setPicked(null);
      return;
    }

    const res = await recordDailySprintCompletion({
      bdDate: todayBd,
      totalQuestions: questions.length,
      correctCount,
    });

    setTodayRecord({
      bdDate: todayBd,
      totalQuestions: questions.length,
      correctCount,
      xpEarned: res.xpEarned,
      coinsEarned: res.coinsEarned,
      completedAt: Date.now(),
    });
    setStarted(false);
    setCompletionBanner(
      res.wagerJustWon
        ? `অভিনন্দন! আজকের স্প্রিন্ট + ৭-দিনের ওয়েজার জিতেছ (+${toBanglaDigits(
            STREAK_WAGER_REWARD_COINS,
          )} বোনাস কয়েন)!`
        : `আজকের দৈনিক স্প্রিন্ট সম্পন্ন! +${toBanglaDigits(
            res.xpEarned,
          )} XP এবং +${toBanglaDigits(res.coinsEarned)} কয়েন।`,
    );
  };

  const handleBuyFreeze = async () => {
    const res = await purchaseStreakFreeze();
    setShopNotice(res.messageBn);
  };

  const handleStartWager = async () => {
    const res = await startSevenDayStreakWager();
    setShopNotice(res.messageBn);
  };

  const freezes = stats.streakFreezes ?? 1;
  const wager = stats.activeWager;

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">UTC+6 বাংলাদেশ সময় • {todayBd}</span>
        <h1 className="hub-title">দৈনিক ১০-MCQ স্প্রিন্ট</h1>
        <p className="hub-desc">
          প্রতিদিন রাত ১২টায় (বাংলাদেশ সময়) সবার জন্য নতুন ১০টি প্রশ্নের স্প্রিন্ট। নিয়মিত অনুশীলনে স্ট্রিক ও কয়েন জিতে নাও।
        </p>

        <div className="metric-grid" style={{ marginTop: '14px' }}>
          <div className="ev-card metric-tile">
            <span className="metric-label">বর্তমান স্ট্রিক</span>
            <span className="metric-value">
              {toBanglaDigits(stats.streakDays)} দিন
            </span>
          </div>
          <div className="ev-card metric-tile">
            <span className="metric-label">সর্বোচ্চ স্ট্রিক</span>
            <span className="metric-value">
              {toBanglaDigits(stats.longestStreak ?? stats.streakDays)} দিন
            </span>
          </div>
          <div className="ev-card metric-tile">
            <span className="metric-label">জমা কয়েন</span>
            <span className="metric-value">{toBanglaDigits(stats.coins)}</span>
          </div>
          <div className="ev-card metric-tile">
            <span className="metric-label">ফ্রিজ শিল্ড</span>
            <span className="metric-value">
              {toBanglaDigits(freezes)}/{toBanglaDigits(MAX_STREAK_FREEZES)}
            </span>
          </div>
        </div>
      </section>

      {completionBanner && (
        <div
          className="ev-card"
          style={{
            padding: '12px 14px',
            borderColor: 'var(--success)',
            background: 'var(--success-soft)',
            color: 'var(--success)',
            fontWeight: 700,
          }}
        >
          {completionBanner}
        </div>
      )}

      {/* Daily Sprint Card or Active Runner */}
      {loading ? (
        <div className="ev-card empty-state-card">দৈনিক প্রশ্ন তৈরি হচ্ছে...</div>
      ) : started && currentItem ? (
        <article className="ev-card cq-card">
          <div className="cq-card-head">
            <span className="cq-num-pill">
              প্রশ্ন {toBanglaDigits(idx + 1)}/{toBanglaDigits(questions.length)}
            </span>
            <span className="cq-board-pill">{currentItem.subjectTitleBn}</span>
          </div>

          {currentItem.mcq.stem && (
            <div className="cq-stem-box">
              <MathContent text={currentItem.mcq.stem} />
            </div>
          )}

          <div style={{ fontWeight: 700, fontSize: '1rem', whiteSpace: 'pre-line' }}>
            <MathContent text={currentItem.mcq.question} />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {currentItem.mcq.options.map((opt, optIdx) => {
              const isRight = optIdx === currentItem.mcq.correctIndex;
              const isPicked = picked === optIdx;
              let cls = '';
              let badge = '';

              if (picked !== null) {
                if (isRight) {
                  cls = 'is-correct';
                  badge = '✓ সঠিক';
                } else if (isPicked) {
                  cls = 'is-wrong';
                  badge = '✕ ভুল';
                }
              }

              return (
                <button
                  key={optIdx}
                  type="button"
                  className={`mcq-option-btn ${cls}`}
                  disabled={picked !== null}
                  onClick={() => handlePickOption(optIdx)}
                >
                  <span style={{ display: 'flex', gap: '8px' }}>
                    <strong>{OPTION_LETTERS[optIdx]}.</strong>
                    <span>
                      <MathContent text={opt} />
                    </span>
                  </span>
                  {badge && (
                    <span
                      style={{
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        color: isRight ? 'var(--success)' : 'var(--danger)',
                      }}
                    >
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {picked !== null && (
            <>
              {currentItem.mcq.explanation && (
                <div
                  className="cq-part-answer"
                  style={{ borderRadius: '10px', borderTop: 'none' }}
                >
                  <strong>ব্যাখ্যা: </strong>
                  <MathContent text={currentItem.mcq.explanation} />
                </div>
              )}
              <button
                type="button"
                className="primary-btn"
                onClick={() => void handleNext()}
              >
                {idx + 1 < questions.length
                  ? 'পরবর্তী প্রশ্ন →'
                  : 'দৈনিক স্প্রিন্ট শেষ করো'}
              </button>
            </>
          )}
        </article>
      ) : todayRecord ? (
        <section className="ev-card cq-card">
          <div className="cq-card-head">
            <span className="cq-num-pill">✓ আজকের স্প্রিন্ট সম্পন্ন</span>
            <span className="cq-board-pill">
              স্কোর: {toBanglaDigits(todayRecord.correctCount)}/
              {toBanglaDigits(todayRecord.totalQuestions)}
            </span>
          </div>
          <p className="hub-desc">
            আজ তুমি +{toBanglaDigits(todayRecord.xpEarned)} XP ও +
            {toBanglaDigits(todayRecord.coinsEarned)} কয়েন অর্জন করেছ। আগামীকাল রাত ১২টায় নতুন স্প্রিন্ট আনলক হবে।
          </p>
          <div className="hub-actions-row">
            <a
              href={`/meme-studio?score=${todayRecord.correctCount}&total=${todayRecord.totalQuestions}&subject=${encodeURIComponent('দৈনিক স্প্রিন্ট')}`}
              className="primary-btn"
            >
              স্কোরকার্ড মিম বানাও
            </a>
            <a href="/review" className="secondary-btn">
              FSRS রিভিশন করো
            </a>
          </div>
        </section>
      ) : questions.length === 0 ? (
        <div className="ev-card empty-state-card">
          দৈনিক স্প্রিন্ট চালু করতে আগে অন্তত ১টি বিষয়ের প্রশ্নব্যাংক কম্পাইল করো (<code>pnpm migrate:legacy && pnpm compile:data</code>)।
        </div>
      ) : (
        <section className="ev-card cq-card">
          <h2 className="section-title">
            আজকের {toBanglaDigits(questions.length)}টি প্রশ্ন প্রস্তুত
          </h2>
          <p className="hub-desc">
            সম্পন্ন করলে পাবে +৩০ বোনাস XP, +১৫ বোনাস কয়েন এবং আজকের স্ট্রিক নিশ্চিত হবে।
          </p>
          <button
            type="button"
            className="primary-btn"
            onClick={() => {
              setIdx(0);
              setPicked(null);
              setCorrectCount(0);
              setStarted(true);
            }}
          >
            দৈনিক স্প্রিন্ট শুরু করো →
          </button>
        </section>
      )}

      {/* Streak Freeze Shield & 7-Day Coin Wager */}
      <section className="chapter-list" aria-label="স্ট্রিক সুরক্ষা ও চ্যালেঞ্জ">
        <article className="ev-card chapter-card">
          <strong style={{ fontSize: '0.96rem' }}>🛡️ স্ট্রিক ফ্রিজ শিল্ড</strong>
          <p className="hub-desc">
            লোডশেডিং বা অসুস্থতায় ১ দিন অনুশীলন মিস হলে ফ্রিজ শিল্ড স্বয়ংক্রিয়ভাবে তোমার স্ট্রিক বাঁচিয়ে রাখবে।
          </p>
          <button
            type="button"
            className="secondary-btn"
            onClick={() => void handleBuyFreeze()}
          >
            ১টি ফ্রিজ শিল্ড নাও ({toBanglaDigits(STREAK_FREEZE_COST_COINS)} কয়েন)
          </button>
        </article>

        <article className="ev-card chapter-card">
          <strong style={{ fontSize: '0.96rem' }}>🔥 ৭-দিনের স্ট্রিক ওয়েজার</strong>
          {wager?.status === 'active' ? (
            <>
              <p className="hub-desc">
                চলমান চ্যালেঞ্জ: {toBanglaDigits(wager.completedDays.length)}/
                {toBanglaDigits(wager.targetDays)} দিন সম্পন্ন। টানা ৭ দিনে জিতবে{' '}
                {toBanglaDigits(STREAK_WAGER_REWARD_COINS)} কয়েন!
              </p>
              <div className="cq-progress-track">
                <div
                  className="cq-progress-fill"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        (wager.completedDays.length / wager.targetDays) * 100,
                      ),
                    )}%`,
                  }}
                />
              </div>
            </>
          ) : (
            <>
              <p className="hub-desc">
                {toBanglaDigits(STREAK_WAGER_STAKE_COINS)} কয়েন বাজি ধরে টানা ৭ দিন অনুশীলন করলে দ্বিগুণ ({toBanglaDigits(STREAK_WAGER_REWARD_COINS)} কয়েন) জিতে নাও।
              </p>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => void handleStartWager()}
              >
                ৭-দিনের চ্যালেঞ্জ শুরু করো ({toBanglaDigits(STREAK_WAGER_STAKE_COINS)} কয়েন)
              </button>
            </>
          )}
        </article>
      </section>

      {shopNotice && (
        <div className="ev-card" style={{ padding: '10px 14px', fontSize: '0.86rem', fontWeight: 600 }}>
          {shopNotice}
        </div>
      )}

      {/* 28-Day Monthly Activity Heatmap */}
      <section className="ev-card cq-card" aria-label="গত ২৮ দিনের অনুশীলন হিটম্যাপ">
        <div className="section-header-row">
          <h2 className="section-title">গত ২৮ দিনের ধারাবাহিকতা</h2>
          <span className="section-meta">
            সক্রিয়: {toBanglaDigits(heatmapDays.filter((d) => activeDates.has(d.iso)).length)} দিন
          </span>
        </div>
        <div className="heatmap-grid">
          {heatmapDays.map((day) => {
            const isActive = activeDates.has(day.iso);
            return (
              <div
                key={day.iso}
                className={`heatmap-cell${isActive ? ' is-active' : ''}${
                  day.isToday ? ' is-today' : ''
                }`}
                title={`${day.iso}${isActive ? ' — অনুশীলন সম্পন্ন' : ''}`}
              >
                {day.dayNum}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
