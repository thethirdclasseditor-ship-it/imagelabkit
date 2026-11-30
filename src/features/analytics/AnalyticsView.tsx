import { useEffect, useMemo, useState } from 'react';
import { useStore } from '@nanostores/react';
import {
  getOfflineDb,
  type ChapterMasteryRecord,
} from '@db/database';
import { loadCatalogManifest } from '@lib/contentLoader';
import { toBanglaDigits } from '@lib/time';
import { $userStats, hydrateClientApp } from '@stores/appStore';
import type { CatalogManifest } from '@/types/content';

interface ChapterInsightRow {
  key: string;
  level: string;
  subjectSlug: string;
  subjectTitleBn: string;
  chapterNo: number;
  chapterSlug: string;
  chapterTitleBn: string;
  accuracyPct: number;
  totalAttempts: number;
  mistakeCount: number;
  hasMcqRoute: boolean;
}

export function AnalyticsView() {
  const stats = useStore($userStats);
  const [loading, setLoading] = useState<boolean>(true);
  const [masteryRows, setMasteryRows] = useState<ChapterMasteryRecord[]>([]);
  const [mistakeCountsByChapter, setMistakeCountsByChapter] = useState<
    Record<string, number>
  >({});
  const [dueFsrsCount, setDueFsrsCount] = useState<number>(0);
  const [cqMasteredCount, setCqMasteredCount] = useState<number>(0);
  const [manifest, setManifest] = useState<CatalogManifest | null>(null);

  useEffect(() => {
    let active = true;

    async function loadAnalytics() {
      await hydrateClientApp();
      const db = getOfflineDb();
      const catalog = await loadCatalogManifest();

      if (!db) {
        if (active) {
          setManifest(catalog);
          setLoading(false);
        }
        return;
      }

      const [masteries, mistakes, fsrsCards, cqProg] = await Promise.all([
        db.chapterMastery.toArray(),
        db.mistakeBank.toArray(),
        db.fsrsCards.toArray(),
        db.cqProgress.toArray(),
      ]);

      const now = Date.now();
      const mMap: Record<string, number> = {};
      for (const m of mistakes) {
        const k = `${m.subjectSlug}:ch-${m.chapterNo}`;
        mMap[k] = (mMap[k] ?? 0) + m.wrongCount;
      }

      if (active) {
        setManifest(catalog);
        setMasteryRows(masteries);
        setMistakeCountsByChapter(mMap);
        setDueFsrsCount(fsrsCards.filter((c) => c.dueAt <= now).length);
        setCqMasteredCount(
          cqProg.filter((c) => c.status === 'mastered').length,
        );
        setLoading(false);
      }
    }

    void loadAnalytics();
    return () => {
      active = false;
    };
  }, []);

  const overallAccuracy =
    stats.totalSolved > 0
      ? Math.round((stats.totalCorrect / stats.totalSolved) * 100)
      : 0;

  const insights = useMemo<ChapterInsightRow[]>(() => {
    const subjBySlug = new Map(
      (manifest?.subjects ?? []).map((s) => [s.slug, s]),
    );

    const byKey = new Map<string, ChapterInsightRow>();

    for (const row of masteryRows) {
      const subj = subjBySlug.get(row.subjectSlug);
      const ch = subj?.chapters.find((c) => c.chapterNo === row.chapterNo);
      const acc =
        row.totalAttempts > 0
          ? Math.round((row.totalCorrect / row.totalAttempts) * 100)
          : 0;

      byKey.set(row.chapterKey, {
        key: row.chapterKey,
        level: subj?.level ?? 'hsc',
        subjectSlug: row.subjectSlug,
        subjectTitleBn: subj?.titleBn ?? row.subjectSlug,
        chapterNo: row.chapterNo,
        chapterSlug: ch?.slug ?? `chapter-${row.chapterNo}`,
        chapterTitleBn: ch?.titleBn ?? `অধ্যায় ${toBanglaDigits(row.chapterNo)}`,
        accuracyPct: acc,
        totalAttempts: row.totalAttempts,
        mistakeCount: mistakeCountsByChapter[row.chapterKey] ?? 0,
        hasMcqRoute: Boolean(ch && ch.mcqCount > 0),
      });
    }

    // Also include chapters that have mistakes in mistakeBank even if mastery wasn't recorded yet
    for (const [key, wrongCount] of Object.entries(mistakeCountsByChapter)) {
      if (byKey.has(key)) continue;
      const [slugPart, chPart] = key.split(':ch-');
      const subjectSlug = slugPart ?? '';
      const chapterNo = Number(chPart) || 1;
      const subj = subjBySlug.get(subjectSlug);
      const ch = subj?.chapters.find((c) => c.chapterNo === chapterNo);

      byKey.set(key, {
        key,
        level: subj?.level ?? 'hsc',
        subjectSlug,
        subjectTitleBn: subj?.titleBn ?? subjectSlug,
        chapterNo,
        chapterSlug: ch?.slug ?? `chapter-${chapterNo}`,
        chapterTitleBn: ch?.titleBn ?? `অধ্যায় ${toBanglaDigits(chapterNo)}`,
        accuracyPct: 0,
        totalAttempts: wrongCount,
        mistakeCount: wrongCount,
        hasMcqRoute: Boolean(ch && ch.mcqCount > 0),
      });
    }

    // Weakest chapters first (lowest accuracy, then highest mistakes)
    return Array.from(byKey.values()).sort(
      (a, b) => a.accuracyPct - b.accuracyPct || b.mistakeCount - a.mistakeCount,
    );
  }, [manifest, masteryRows, mistakeCountsByChapter]);

  const weakestChapter = insights[0];

  const nextBestAction = useMemo(() => {
    if (dueFsrsCount > 0) {
      return {
        titleBn: `${toBanglaDigits(dueFsrsCount)}টি FSRS রিভিশন কার্ড বাকি আছে`,
        descBn: 'ভুলে যাওয়ার আগেই আজকের কার্ডগুলো ঝালাই করে স্মৃতি পাকা করো।',
        ctaBn: 'এখনই রিভিশন শুরু করো →',
        href: '/review',
      };
    }
    if (weakestChapter && weakestChapter.accuracyPct < 75 && weakestChapter.hasMcqRoute) {
      return {
        titleBn: `দুর্বল অধ্যায়: ${weakestChapter.subjectTitleBn} (অধ্যায় ${toBanglaDigits(weakestChapter.chapterNo)})`,
        descBn: `বর্তমান সঠিকতা ${toBanglaDigits(weakestChapter.accuracyPct)}%। ১০ মিনিট অনুশীলনেই দুর্বলতা কাটানো সম্ভব।`,
        ctaBn: 'দুর্বলতা কাটাও →',
        href: `/${weakestChapter.level}/${weakestChapter.subjectSlug}/${weakestChapter.chapterSlug}/mcq`,
      };
    }
    return {
      titleBn: 'আজকের দৈনিক ১০-MCQ স্প্রিন্ট সম্পন্ন করো',
      descBn: 'নিয়মিত দৈনিক স্প্রিন্ট ও কাস্টম মক টেস্ট দিয়ে বোর্ড পরীক্ষার গতি বাড়াও।',
      ctaBn: 'দৈনিক স্প্রিন্টে যাও →',
      href: '/daily',
    };
  }, [dueFsrsCount, weakestChapter]);

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">পার্সোনাল রিপোর্ট কার্ড</span>
        <h1 className="hub-title">দুর্বলতা অ্যানালিটিক্স ও প্রস্তুতি</h1>
        <p className="hub-desc">
          তোমার বাস্তব অনুশীলনের ডেটা বিশ্লেষণ করে কোন অধ্যায়ে বেশি মনোযোগ দরকার তা এখানে দেখানো হচ্ছে।
        </p>

        <div className="metric-grid" style={{ marginTop: '14px' }}>
          <div className="ev-card metric-tile">
            <span className="metric-label">সামগ্রিক সঠিকতা</span>
            <span className="metric-value">
              {toBanglaDigits(overallAccuracy)}%
            </span>
          </div>
          <div className="ev-card metric-tile">
            <span className="metric-label">মোট সমাধান</span>
            <span className="metric-value">
              {toBanglaDigits(stats.totalSolved)} MCQ
            </span>
          </div>
          <div className="ev-card metric-tile">
            <span className="metric-label">আয়ত্ত করা CQ</span>
            <span className="metric-value">
              {toBanglaDigits(cqMasteredCount)}টি
            </span>
          </div>
          <div className="ev-card metric-tile">
            <span className="metric-label">বাকি FSRS কার্ড</span>
            <span className="metric-value">
              {toBanglaDigits(dueFsrsCount)}টি
            </span>
          </div>
        </div>
      </section>

      {/* Next Best Action Card */}
      <section
        className="ev-card cq-card"
        style={{ borderLeftColor: 'var(--accent-primary)' }}
        aria-label="এরপর কী পড়বে"
      >
        <span className="hub-kicker">এরপর কী পড়বে?</span>
        <h2 className="section-title">{nextBestAction.titleBn}</h2>
        <p className="hub-desc">{nextBestAction.descBn}</p>
        <div className="hub-actions-row" style={{ marginTop: '4px' }}>
          <a href={nextBestAction.href} className="primary-btn">
            {nextBestAction.ctaBn}
          </a>
          <a href="/planner" className="secondary-btn">
            স্টাডি প্ল্যানার দেখো
          </a>
        </div>
      </section>

      {/* Weakness Priority Breakdown */}
      <section className="ev-card cq-card" aria-label="অধ্যায়ভিত্তিক দুর্বলতা তালিকা">
        <div className="section-header-row">
          <h2 className="section-title">অধ্যায়ভিত্তিক দক্ষতা (দুর্বল থেকে সবল)</h2>
          <span className="section-meta">
            {toBanglaDigits(insights.length)} অধ্যায়
          </span>
        </div>

        {loading ? (
          <div className="empty-state-card">অ্যানালিটিক্স হিসাব হচ্ছে...</div>
        ) : insights.length === 0 ? (
          <div className="empty-state-card">
            এখনো কোনো অধ্যায়ের কুইজ ডেটা জমা হয়নি। যেকোনো বিষয়ের MCQ অনুশীলন শুরু করলেই এখানে তোমার দুর্বল অধ্যায়ের রিপোর্ট তৈরি হবে।
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {insights.map((row) => {
              const barColor =
                row.accuracyPct < 50
                  ? 'var(--danger)'
                  : row.accuracyPct < 80
                    ? 'var(--warning)'
                    : 'var(--success)';

              return (
                <div
                  key={row.key}
                  className="ev-card"
                  style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '8px' }}
                >
                  <div className="cq-card-head">
                    <div>
                      <strong style={{ display: 'block', fontSize: '0.92rem' }}>
                        {row.subjectTitleBn} — অধ্যায় {toBanglaDigits(row.chapterNo)}
                      </strong>
                      <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        {row.chapterTitleBn} • {toBanglaDigits(row.totalAttempts)} উত্তর
                        {row.mistakeCount > 0
                          ? ` • ${toBanglaDigits(row.mistakeCount)} ভুল`
                          : ''}
                      </span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <strong style={{ color: barColor, fontSize: '0.92rem' }}>
                        {toBanglaDigits(row.accuracyPct)}%
                      </strong>
                      {row.hasMcqRoute && (
                        <a
                          href={`/${row.level}/${row.subjectSlug}/${row.chapterSlug}/mcq`}
                          className="cq-rate-btn"
                        >
                          অনুশীলন →
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="weakness-bar-track">
                    <div
                      className="weakness-bar-fill"
                      style={{
                        width: `${Math.max(6, row.accuracyPct)}%`,
                        backgroundColor: barColor,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
