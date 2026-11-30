import { useEffect, useMemo, useState } from 'react';
import { BRAND } from '@config/brand';
import { STARTER_SUBJECTS } from '@/data/catalogMeta';
import {
  getOfflineDb,
  type StudyPlanRecord,
  type StudyPlanTask,
} from '@db/database';
import { loadCatalogManifest } from '@lib/contentLoader';
import { getBdDateString, getDaysUntilExam, toBanglaDigits } from '@lib/time';
import type { CatalogManifest } from '@/types/content';
import type { ExamLevel } from '@stores/appStore';

// Bangladesh academic week: Saturday (0) to Friday (6)
const BD_WEEK_DAYS = [
  'শনিবার',
  'রবিবার',
  'সোমবার',
  'মঙ্গলবার',
  'বুধবার',
  'বৃহস্পতিবার',
  'শুক্রবার',
] as const;

const LEVEL_OPTIONS: readonly { id: ExamLevel; labelBn: string }[] = [
  { id: 'hsc', labelBn: 'HSC' },
  { id: 'ssc', labelBn: 'SSC' },
  { id: 'admission', labelBn: 'ভর্তি পরীক্ষা' },
  { id: 'bcs', labelBn: 'BCS ও জব' },
];

function getTodayBdWeekIndex(): number {
  const todayIso = getBdDateString();
  const utcDay = new Date(`${todayIso}T12:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
  return (utcDay + 1) % 7; // Map Sat->0, Sun->1, ..., Fri->6
}

export function StudyPlannerView() {
  const [loading, setLoading] = useState<boolean>(true);
  const [manifest, setManifest] = useState<CatalogManifest | null>(null);
  const [plan, setPlan] = useState<StudyPlanRecord | null>(null);

  // Builder Form State
  const [examLevel, setExamLevel] = useState<ExamLevel>('hsc');
  const [examLabel, setExamLabel] = useState<string>(
    BRAND.featuredExamCountdown.labelBn,
  );
  const [examDate, setExamDate] = useState<string>(
    BRAND.featuredExamCountdown.isoDate,
  );
  const [dailyHours, setDailyHours] = useState<number>(3);
  const [selectedSlugs, setSelectedSlugs] = useState<string[]>([]);
  const [rebalanceNotice, setRebalanceNotice] = useState<string | null>(null);

  const todayWeekIdx = useMemo(() => getTodayBdWeekIndex(), []);

  useEffect(() => {
    let active = true;

    async function boot() {
      const [catalog, db] = await Promise.all([
        loadCatalogManifest(),
        Promise.resolve(getOfflineDb()),
      ]);

      const savedPlan = db ? await db.studyPlans.get('active_plan') : undefined;
      if (!active) return;

      setManifest(catalog);
      if (savedPlan) {
        setPlan(savedPlan);
        setExamLevel(savedPlan.examLevel);
        setExamLabel(savedPlan.targetExamLabelBn);
        setExamDate(savedPlan.targetExamIsoDate);
        setDailyHours(savedPlan.dailyHours);
        setSelectedSlugs(savedPlan.selectedSubjectSlugs);
      }
      setLoading(false);
    }

    void boot();
    return () => {
      active = false;
    };
  }, []);

  const levelSubjects = useMemo(() => {
    const bySlug = new Map<
      string,
      {
        slug: string;
        titleBn: string;
        mode: string;
        chapters: Array<{ chapterNo: number; titleBn: string }>;
      }
    >();

    for (const s of STARTER_SUBJECTS) {
      if (s.level !== examLevel) continue;
      bySlug.set(s.slug, {
        slug: s.slug,
        titleBn: s.titleBn,
        mode: s.mode,
        chapters: [],
      });
    }

    for (const s of manifest?.subjects ?? []) {
      if (s.level !== examLevel) continue;
      bySlug.set(s.slug, {
        slug: s.slug,
        titleBn: s.titleBn,
        mode: s.mode,
        chapters: s.chapters.map((c) => ({
          chapterNo: c.chapterNo,
          titleBn: c.titleBn,
        })),
      });
    }

    return Array.from(bySlug.values());
  }, [manifest, examLevel]);

  // Pre-select first 3 subjects when user has none chosen for the level
  useEffect(() => {
    if (levelSubjects.length === 0) return;
    const valid = selectedSlugs.filter((slug) =>
      levelSubjects.some((s) => s.slug === slug),
    );
    if (valid.length === 0) {
      setSelectedSlugs(levelSubjects.slice(0, 3).map((s) => s.slug));
    }
  }, [levelSubjects, selectedSlugs]);

  const toggleSubject = (slug: string) => {
    setSelectedSlugs((prev) =>
      prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug],
    );
  };

  const handleGeneratePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = levelSubjects.filter((s) => selectedSlugs.includes(s.slug));
    if (chosen.length === 0) return;

    const tasksPerDay = Math.max(1, Math.min(4, Math.round(dailyHours)));
    const minutesPerTask = Math.max(
      25,
      Math.round((dailyHours * 60) / tasksPerDay),
    );

    const tasks: StudyPlanTask[] = [];
    let pointer = 0;

    for (let dayIdx = 0; dayIdx < 7; dayIdx += 1) {
      // Reserve Friday's last slot for FSRS & Mistake Bank Revision
      for (let slot = 0; slot < tasksPerDay; slot += 1) {
        const isFridayRevision = dayIdx === 6 && slot === tasksPerDay - 1;
        const subj = chosen[pointer % chosen.length]!;
        pointer += 1;

        if (isFridayRevision) {
          tasks.push({
            id: `plan-${dayIdx}-${slot}-${Date.now()}`,
            dayIndex: dayIdx,
            subjectSlug: subj.slug,
            subjectTitleBn: 'সাপ্তাহিক রিভিশন',
            chapterNo: 0,
            chapterTitleBn: 'ভুল ব্যাংক ও FSRS কার্ড ঝালাই',
            taskType: 'revision',
            estimatedMinutes: minutesPerTask,
            completed: false,
          });
          continue;
        }

        const ch =
          subj.chapters.length > 0
            ? subj.chapters[(dayIdx + slot) % subj.chapters.length]
            : undefined;

        const useCq =
          subj.mode !== 'mcq_only' && (dayIdx + slot) % 3 === 2;

        tasks.push({
          id: `plan-${dayIdx}-${slot}-${Date.now()}`,
          dayIndex: dayIdx,
          subjectSlug: subj.slug,
          subjectTitleBn: subj.titleBn,
          chapterNo: ch?.chapterNo ?? 1,
          chapterTitleBn: ch
            ? `অধ্যায় ${toBanglaDigits(ch.chapterNo)}: ${ch.titleBn}`
            : 'বিষয়ভিত্তিক অনুশীলন ও নোট রিভিশন',
          taskType: useCq ? 'cq' : 'mcq',
          estimatedMinutes: minutesPerTask,
          completed: false,
        });
      }
    }

    const nextPlan: StudyPlanRecord = {
      id: 'active_plan',
      examLevel,
      targetExamLabelBn: examLabel.trim() || BRAND.featuredExamCountdown.labelBn,
      targetExamIsoDate: examDate,
      dailyHours,
      selectedSubjectSlugs: chosen.map((c) => c.slug),
      tasks,
      updatedAt: Date.now(),
    };

    const db = getOfflineDb();
    if (db) {
      await db.studyPlans.put(nextPlan);
    }
    setPlan(nextPlan);
    setRebalanceNotice('✓ তোমার সাপ্তাহিক স্টাডি রুটিন তৈরি হয়েছে!');
  };

  const handleToggleTask = async (taskId: string) => {
    if (!plan) return;
    const nextPlan: StudyPlanRecord = {
      ...plan,
      tasks: plan.tasks.map((t) =>
        t.id === taskId ? { ...t, completed: !t.completed } : t,
      ),
      updatedAt: Date.now(),
    };
    setPlan(nextPlan);
    const db = getOfflineDb();
    if (db) await db.studyPlans.put(nextPlan);
  };

  /**
   * Adaptive Rebalancer: shifts missed tasks from earlier days cleanly into today..Friday.
   */
  const handleRebalance = async () => {
    if (!plan) return;
    const overdue = plan.tasks.filter(
      (t) => !t.completed && t.dayIndex < todayWeekIdx,
    );
    if (overdue.length === 0) {
      setRebalanceNotice('তুমি একদম সময়মতো এগোচ্ছ! কোনো পিছিয়ে পড়া টাস্ক নেই।');
      return;
    }

    const remainingDaysCount = Math.max(1, 7 - todayWeekIdx);
    let offset = 0;
    const overdueIds = new Set(overdue.map((t) => t.id));

    const updatedTasks = plan.tasks.map((t) => {
      if (!overdueIds.has(t.id)) return t;
      const newDay = todayWeekIdx + (offset % remainingDaysCount);
      offset += 1;
      return { ...t, dayIndex: newDay };
    });

    const nextPlan: StudyPlanRecord = {
      ...plan,
      tasks: updatedTasks,
      updatedAt: Date.now(),
    };

    setPlan(nextPlan);
    const db = getOfflineDb();
    if (db) await db.studyPlans.put(nextPlan);
    setRebalanceNotice(
      `✓ ${toBanglaDigits(overdue.length)}টি বকেয়া টাস্ক আজ থেকে শুক্রবারের মধ্যে রিব্যালেন্স করা হয়েছে!`,
    );
  };

  const daysLeft = useMemo(() => getDaysUntilExam(examDate), [examDate]);
  const completedCount = plan
    ? plan.tasks.filter((t) => t.completed).length
    : 0;
  const totalTasks = plan?.tasks.length ?? 0;
  const overdueCount = plan
    ? plan.tasks.filter((t) => !t.completed && t.dayIndex < todayWeekIdx).length
    : 0;

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">অ্যাডাপ্টিভ স্টাডি প্ল্যানার</span>
        <h1 className="hub-title">সাপ্তাহিক রুটিন ও কাউন্টডাউন</h1>
        <p className="hub-desc">
          পরীক্ষার তারিখ ও দৈনিক পড়ার সময় অনুযায়ী বাস্তবসম্মত রুটিন বানাও। কোনো দিন মিস হলে ১ ট্যাপেই রুটিন রিব্যালেন্স করে নাও।
        </p>

        <div className="hub-actions-row">
          <span className="subject-pill is-live">
            {examLabel}: বাকি {toBanglaDigits(daysLeft)} দিন
          </span>
          {totalTasks > 0 && (
            <span className="subject-pill">
              সম্পন্ন: {toBanglaDigits(completedCount)}/{toBanglaDigits(totalTasks)}
            </span>
          )}
        </div>
      </section>

      {/* Routine Generator Form */}
      <form className="ev-card cq-card" onSubmit={(e) => void handleGeneratePlan(e)}>
        <h2 className="section-title">রুটিন সেটআপ</h2>

        <div className="segmented-scroll">
          {LEVEL_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`chip-btn${examLevel === opt.id ? ' is-active' : ''}`}
              onClick={() => setExamLevel(opt.id)}
            >
              {opt.labelBn}
            </button>
          ))}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: '10px',
          }}
        >
          <div>
            <label
              htmlFor="planner-label"
              style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              লক্ষ্য পরীক্ষা
            </label>
            <input
              id="planner-label"
              type="text"
              className="search-input"
              style={{ paddingLeft: '12px' }}
              value={examLabel}
              onChange={(e) => setExamLabel(e.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor="planner-date"
              style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              পরীক্ষার তারিখ
            </label>
            <input
              id="planner-date"
              type="date"
              className="search-input"
              style={{ paddingLeft: '12px' }}
              value={examDate}
              onChange={(e) => setExamDate(e.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor="planner-hours"
              style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              দৈনিক পড়ার সময় (ঘণ্টা)
            </label>
            <input
              id="planner-hours"
              type="number"
              min={1}
              max={12}
              className="search-input"
              style={{ paddingLeft: '12px' }}
              value={dailyHours}
              onChange={(e) =>
                setDailyHours(Math.max(1, Math.min(12, Number(e.target.value) || 3)))
              }
            />
          </div>
        </div>

        <div>
          <strong style={{ display: 'block', marginBottom: '8px', fontSize: '0.86rem' }}>
            রুটিনে থাকবে যেসব বিষয় ({toBanglaDigits(selectedSlugs.length)}টি)
          </strong>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {levelSubjects.map((s) => {
              const active = selectedSlugs.includes(s.slug);
              return (
                <button
                  key={s.slug}
                  type="button"
                  className={`cq-chip${active ? ' is-active' : ''}`}
                  onClick={() => toggleSubject(s.slug)}
                  aria-pressed={active}
                >
                  {s.titleBn}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="submit"
          className="primary-btn"
          disabled={selectedSlugs.length === 0}
        >
          {plan ? 'নতুন করে সাপ্তাহিক রুটিন বানাও' : 'সাপ্তাহিক রুটিন তৈরি করো'}
        </button>
      </form>

      {rebalanceNotice && (
        <div
          className="ev-card"
          style={{
            padding: '10px 14px',
            borderColor: 'var(--success)',
            background: 'var(--success-soft)',
            color: 'var(--success)',
            fontWeight: 700,
            fontSize: '0.86rem',
          }}
        >
          {rebalanceNotice}
        </div>
      )}

      {/* Weekly Schedule Grid */}
      {loading ? (
        <div className="ev-card empty-state-card">রুটিন লোড হচ্ছে...</div>
      ) : plan ? (
        <section className="cq-shell" aria-label="সাপ্তাহিক টাস্ক তালিকা">
          <div className="section-header-row" style={{ flexWrap: 'wrap' }}>
            <h2 className="section-title">চলতি সপ্তাহের রুটিন (শনি – শুক্র)</h2>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => void handleRebalance()}
            >
              পিছিয়ে পড়েছ? রুটিন রিব্যালেন্স করো
              {overdueCount > 0 ? ` (${toBanglaDigits(overdueCount)})` : ''}
            </button>
          </div>

          <div className="chapter-list">
            {BD_WEEK_DAYS.map((dayName, dayIdx) => {
              const dayTasks = plan.tasks.filter((t) => t.dayIndex === dayIdx);
              const isToday = dayIdx === todayWeekIdx;

              return (
                <article
                  key={dayName}
                  className="ev-card chapter-card"
                  style={
                    isToday
                      ? { borderColor: 'var(--accent-primary)', borderWidth: '1.5px' }
                      : undefined
                  }
                >
                  <div className="cq-card-head">
                    <strong style={{ fontSize: '0.94rem' }}>
                      {dayName} {isToday ? '• আজ' : ''}
                    </strong>
                    <span className="section-meta">
                      {toBanglaDigits(dayTasks.length)} টাস্ক
                    </span>
                  </div>

                  {dayTasks.length === 0 ? (
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                      বিশ্রাম বা হালকা রিভিশন
                    </span>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                      {dayTasks.map((task) => (
                        <button
                          key={task.id}
                          type="button"
                          className={`planner-task-row${task.completed ? ' is-done' : ''}`}
                          style={{ textAlign: 'left', width: '100%' }}
                          onClick={() => void handleToggleTask(task.id)}
                          aria-pressed={task.completed}
                        >
                          <div>
                            <strong
                              style={{
                                display: 'block',
                                fontSize: '0.86rem',
                                textDecoration: task.completed
                                  ? 'line-through'
                                  : 'none',
                              }}
                            >
                              {task.completed ? '✓ ' : '○ '}
                              {task.subjectTitleBn}
                            </strong>
                            <span
                              style={{
                                fontSize: '0.76rem',
                                color: 'var(--text-muted)',
                              }}
                            >
                              {task.chapterTitleBn}
                            </span>
                          </div>
                          <span className="cq-marks-pill">
                            {task.taskType === 'cq'
                              ? 'CQ'
                              : task.taskType === 'revision'
                                ? 'রিভিশন'
                                : 'MCQ'}{' '}
                            • {toBanglaDigits(task.estimatedMinutes)} মি.
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
