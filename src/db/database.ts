import Dexie, { type EntityTable } from 'dexie';
import { BRAND } from '@config/brand';

export interface StreakWagerState {
  startBdDate: string;
  targetDays: number;
  stakeCoins: number;
  completedDays: string[]; // Unique UTC+6 YYYY-MM-DD dates completed during wager
  status: 'active' | 'won' | 'lost';
}

export interface UserStatsRecord {
  id: 'local_user';
  xp: number;
  coins: number;
  streakDays: number;
  longestStreak?: number;
  streakFreezes?: number;
  activeWager?: StreakWagerState | null;
  lastActiveBdDate: string | null;
  weeklyActivity: string[]; // Rolling unique UTC+6 YYYY-MM-DD dates (up to 60 days for heatmap)
  totalSolved: number;
  totalCorrect: number;
  migratedFromLegacy: boolean;
  updatedAt: number;
}

export interface ChapterCacheRecord {
  chapterKey: string; // e.g., "hsc/finance-1st-paper/ch-1"
  versionHash: string;
  payloadJson: string;
  savedAt: number;
}

export interface MistakeBankRecord {
  questionId: string;
  subjectSlug: string;
  chapterNo: number;
  wrongCount: number;
  lastWrongAt: number;
}

export interface FsrsCardRecord {
  cardId: string;
  subjectSlug: string;
  dueAt: number;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: 0 | 1 | 2 | 3; // New | Learning | Review | Relearning
  // Extended v2 FSRS fields (optional for seamless v1 backwards compatibility)
  elapsedDays?: number;
  scheduledDays?: number;
  learningSteps?: number;
  lastReviewAt?: number;
  frontText?: string;
  backText?: string;
  noteText?: string;
  chapterNo?: number;
  sourceType?: 'formula' | 'mcq' | 'custom';
}

export interface CqProgressRecord {
  cqId: string;
  subjectSlug: string;
  status: 'mastered' | 'revision';
  updatedAt: number;
}

export interface DailySprintRecord {
  bdDate: string; // YYYY-MM-DD in Asia/Dhaka
  totalQuestions: number;
  correctCount: number;
  xpEarned: number;
  coinsEarned: number;
  completedAt: number;
}

export interface ChapterMasteryRecord {
  chapterKey: string; // e.g., "finance-1st-paper:ch-1"
  subjectSlug: string;
  chapterNo: number;
  totalAttempts: number;
  totalCorrect: number;
  lastPracticedAt: number;
}

export interface StudyPlanTask {
  id: string;
  dayIndex: number; // 0 (Sat) to 6 (Fri)
  subjectSlug: string;
  subjectTitleBn: string;
  chapterNo: number;
  chapterTitleBn: string;
  taskType: 'mcq' | 'cq' | 'revision';
  estimatedMinutes: number;
  completed: boolean;
}

export interface StudyPlanRecord {
  id: 'active_plan';
  examLevel: 'hsc' | 'ssc' | 'admission' | 'bcs';
  targetExamLabelBn: string;
  targetExamIsoDate: string;
  dailyHours: number;
  selectedSubjectSlugs: string[];
  tasks: StudyPlanTask[];
  updatedAt: number;
}

export interface SyncQueueRecord {
  id?: number;
  action: 'quiz_attempt' | 'cq_progress' | 'error_report';
  payload: Record<string, unknown>;
  createdAt: number;
}

export const DEFAULT_USER_STATS: UserStatsRecord = {
  id: 'local_user',
  xp: 0,
  coins: 0,
  streakDays: 0,
  longestStreak: 0,
  streakFreezes: 1,
  activeWager: null,
  lastActiveBdDate: null,
  weeklyActivity: [],
  totalSolved: 0,
  totalCorrect: 0,
  migratedFromLegacy: false,
  updatedAt: 0,
};

class NirbhulOfflineDB extends Dexie {
  userStats!: EntityTable<UserStatsRecord, 'id'>;
  chapterCache!: EntityTable<ChapterCacheRecord, 'chapterKey'>;
  mistakeBank!: EntityTable<MistakeBankRecord, 'questionId'>;
  fsrsCards!: EntityTable<FsrsCardRecord, 'cardId'>;
  cqProgress!: EntityTable<CqProgressRecord, 'cqId'>;
  dailySprints!: EntityTable<DailySprintRecord, 'bdDate'>;
  chapterMastery!: EntityTable<ChapterMasteryRecord, 'chapterKey'>;
  studyPlans!: EntityTable<StudyPlanRecord, 'id'>;
  syncQueue!: EntityTable<SyncQueueRecord, 'id'>;

  constructor() {
    super(BRAND.indexedDbName);

    this.version(1).stores({
      userStats: 'id',
      chapterCache: 'chapterKey, savedAt',
      mistakeBank: 'questionId, subjectSlug, lastWrongAt',
      fsrsCards: 'cardId, subjectSlug, dueAt, state',
      cqProgress: 'cqId, subjectSlug, status',
      syncQueue: '++id, action, createdAt',
    });

    this.version(2).stores({
      userStats: 'id',
      chapterCache: 'chapterKey, savedAt',
      mistakeBank: 'questionId, subjectSlug, lastWrongAt',
      fsrsCards: 'cardId, subjectSlug, dueAt, state',
      cqProgress: 'cqId, subjectSlug, status',
      dailySprints: 'bdDate, completedAt',
      chapterMastery: 'chapterKey, subjectSlug, lastPracticedAt',
      studyPlans: 'id',
      syncQueue: '++id, action, createdAt',
    });
  }
}

let dbInstance: NirbhulOfflineDB | null = null;

/**
 * SSR-safe lazy IndexedDB accessor. Returns null during Astro server build/SSR.
 */
export function getOfflineDb(): NirbhulOfflineDB | null {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return null;
  }
  if (!dbInstance) {
    dbInstance = new NirbhulOfflineDB();
  }
  return dbInstance;
}

interface LegacyExamVerseShape {
  state?: {
    xp?: unknown;
    streak?: unknown;
    streakDays?: unknown;
    weeklyActivity?: unknown;
    totalAnswered?: unknown;
    totalCorrect?: unknown;
  };
  xp?: unknown;
  streak?: unknown;
  weeklyActivity?: unknown;
}

function asSafeInt(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0
    ? Math.floor(val)
    : 0;
}

/**
 * One-time idempotent migration from legacy localStorage (`examverse-v15-storage`)
 * into Dexie IndexedDB so returning students never lose their progress.
 */
export async function loadOrMigrateUserStats(): Promise<UserStatsRecord> {
  const db = getOfflineDb();
  if (!db) return DEFAULT_USER_STATS;

  const existing = await db.userStats.get('local_user');
  if (existing) {
    return {
      ...DEFAULT_USER_STATS,
      ...existing,
      streakFreezes: existing.streakFreezes ?? 1,
      longestStreak: Math.max(
        existing.longestStreak ?? 0,
        existing.streakDays,
      ),
    };
  }

  let initial: UserStatsRecord = {
    ...DEFAULT_USER_STATS,
    updatedAt: Date.now(),
  };

  try {
    const rawLegacy = window.localStorage.getItem(BRAND.legacyExamVerseKey);
    if (rawLegacy) {
      const parsed = JSON.parse(rawLegacy) as LegacyExamVerseShape;
      const src = parsed.state ?? parsed;
      const xp = asSafeInt(src.xp);
      const streakDays = asSafeInt(
        'streakDays' in src ? src.streakDays : src.streak,
      );
      const weeklyActivity = Array.isArray(src.weeklyActivity)
        ? src.weeklyActivity.filter(
            (item): item is string =>
              typeof item === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item),
          )
        : [];

      initial = {
        ...initial,
        xp,
        streakDays,
        longestStreak: streakDays,
        weeklyActivity,
        totalSolved: asSafeInt(
          'totalAnswered' in src ? src.totalAnswered : 0,
        ),
        totalCorrect: asSafeInt(
          'totalCorrect' in src ? src.totalCorrect : 0,
        ),
        migratedFromLegacy: true,
      };
    }
  } catch {
    // Corrupted legacy JSON should never block app boot
  }

  await db.userStats.put(initial);
  return initial;
}
