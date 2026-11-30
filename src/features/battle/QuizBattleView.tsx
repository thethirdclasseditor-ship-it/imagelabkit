import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MathContent } from '@features/cq-reader/MathContent';
import {
  calculateBattlePoints,
  createCloudBattleRoom,
  fetchCloudBattleState,
  forfeitCloudBattleRoom,
  joinCloudBattleRoom,
  sanitizeRoomCode,
  submitCloudBattleAnswer,
  subscribeBattleChannel,
  type BattleChannelHandle,
  type BattleRoomState,
} from '@lib/battleClient';
import { loadCatalogManifest, loadChapterChunk } from '@lib/contentLoader';
import { playFeedbackTone, recordLocalQuizSession } from '@lib/localProgress';
import { getSupabaseClient } from '@lib/supabase';
import { toBanglaDigits } from '@lib/time';
import type {
  CatalogManifest,
  McqItem,
  SubjectManifestEntry,
} from '@/types/content';

interface QuizBattleViewProps {
  initialRoomCode?: string;
}

type BattleTab = 'ai' | 'friend';
type BotDifficulty = 'easy' | 'medium' | 'pro';

const OPTION_LETTERS = ['ক', 'খ', 'গ', 'ঘ'] as const;
const FRIENDLY_EMOJIS = ['🔥', '👏', '⚡', '😎'] as const;
const QUESTION_SECONDS = 20;
const MATCH_QUESTION_COUNT = 10;

const BOT_PROFILES: Record<
  BotDifficulty,
  { nameBn: string; accuracy: number; minMs: number; maxMs: number }
> = {
  easy: { nameBn: 'নবীন বট (সহজ)', accuracy: 0.55, minMs: 6500, maxMs: 14500 },
  medium: { nameBn: 'বোর্ড বট (মাঝারি)', accuracy: 0.74, minMs: 4200, maxMs: 11000 },
  pro: { nameBn: 'বুয়েট বট (কঠিন)', accuracy: 0.88, minMs: 2600, maxMs: 7500 },
};

function shufflePool<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j]!;
    arr[j] = tmp!;
  }
  return arr;
}

export function QuizBattleView({ initialRoomCode = '' }: QuizBattleViewProps) {
  const cleanInitial = sanitizeRoomCode(initialRoomCode);

  const [tab, setTab] = useState<BattleTab>(cleanInitial ? 'friend' : 'ai');
  const [manifest, setManifest] = useState<CatalogManifest | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string>('');
  const [botDifficulty, setBotDifficulty] = useState<BotDifficulty>('medium');

  // AI Offline Match State
  const [aiLoading, setAiLoading] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiQuestions, setAiQuestions] = useState<McqItem[]>([]);
  const [aiSubject, setAiSubject] = useState<SubjectManifestEntry | null>(null);
  const [aiActive, setAiActive] = useState<boolean>(false);
  const [aiFinished, setAiFinished] = useState<boolean>(false);
  const [aiIndex, setAiIndex] = useState<number>(0);
  const [aiPicked, setAiPicked] = useState<number | null>(null);
  const [aiSecondsLeft, setAiSecondsLeft] = useState<number>(QUESTION_SECONDS);
  const [myScore, setMyScore] = useState<number>(0);
  const [myCorrect, setMyCorrect] = useState<number>(0);
  const [botScore, setBotScore] = useState<number>(0);
  const [botCorrect, setBotCorrect] = useState<number>(0);
  const [botAnsweredCurrent, setBotAnsweredCurrent] = useState<boolean>(false);

  // Refs to prevent stale closures & double-skip timer bugs
  const aiQuestionStartRef = useRef<number>(Date.now());
  const aiWrongIdsRef = useRef<string[]>([]);
  const aiAdvanceTimerRef = useRef<number | null>(null);
  const aiTickIntervalRef = useRef<number | null>(null);
  const botTimeoutRef = useRef<number | null>(null);
  const aiSavedRef = useRef<boolean>(false);

  // Cloud Friend Room State (Nudge-and-Refetch)
  const [joinCodeInput, setJoinCodeInput] = useState<string>(cleanInitial);
  const [friendBusy, setFriendBusy] = useState<boolean>(false);
  const [friendError, setFriendError] = useState<string | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [cloudRoom, setCloudRoom] = useState<BattleRoomState | null>(null);
  const [cloudQIdx, setCloudQIdx] = useState<number>(0);
  const [cloudSecondsLeft, setCloudSecondsLeft] = useState<number>(QUESTION_SECONDS);
  const [cloudSubmitting, setCloudSubmitting] = useState<boolean>(false);
  const [incomingEmoji, setIncomingEmoji] = useState<string | null>(null);
  const [isSignedIn, setIsSignedIn] = useState<boolean>(false);

  const channelRef = useRef<BattleChannelHandle | null>(null);
  const cloudVersionRef = useRef<number>(0);
  const cloudQuestionStartRef = useRef<number>(Date.now());
  const lastEmojiAtRef = useRef<number>(0);

  const clearAiTimers = useCallback(() => {
    if (aiTickIntervalRef.current !== null) {
      window.clearInterval(aiTickIntervalRef.current);
      aiTickIntervalRef.current = null;
    }
    if (aiAdvanceTimerRef.current !== null) {
      window.clearTimeout(aiAdvanceTimerRef.current);
      aiAdvanceTimerRef.current = null;
    }
    if (botTimeoutRef.current !== null) {
      window.clearTimeout(botTimeoutRef.current);
      botTimeoutRef.current = null;
    }
  }, []);

  // Hydrate catalog manifest & check Supabase auth session
  useEffect(() => {
    let active = true;
    async function boot() {
      const data = await loadCatalogManifest();
      if (active) {
        setManifest(data);
        const firstLive = data?.subjects.find((s) => s.mcqCount >= 5);
        if (firstLive) setSelectedSlug(firstLive.slug);
      }

      const supabase = getSupabaseClient();
      if (supabase) {
        const { data: sessionData } = await supabase.auth.getSession();
        if (active) setIsSignedIn(Boolean(sessionData.session));
      }
    }
    void boot();

    return () => {
      active = false;
      clearAiTimers();
      channelRef.current?.unsubscribe();
      channelRef.current = null;
    };
  }, [clearAiTimers]);

  const playableSubjects = useMemo(() => {
    if (!manifest) return [];
    return manifest.subjects.filter((s) => s.mcqCount >= 5);
  }, [manifest]);

  // ========================================================================
  // 1. Offline AI Practice Bot Engine (Zero Stale Closures + Clean Cleanup)
  // ========================================================================

  const finishAiMatch = useCallback(
    (finalCorrect: number, totalQ: number, subj: SubjectManifestEntry | null) => {
      clearAiTimers();
      setAiActive(false);
      setAiFinished(true);
      if (aiSavedRef.current || !subj) return;
      aiSavedRef.current = true;

      void recordLocalQuizSession({
        subjectSlug: subj.slug,
        chapterNo: 1,
        answeredCount: totalQ,
        correctCount: finalCorrect,
        xpEarned: finalCorrect * 8 + 20,
        coinsEarned: finalCorrect * 2,
        wrongQuestionIds: aiWrongIdsRef.current,
      });
    },
    [clearAiTimers],
  );

  const startAiMatch = async () => {
    const subj = playableSubjects.find((s) => s.slug === selectedSlug);
    if (!subj) return;

    clearAiTimers();
    setAiLoading(true);
    setAiError(null);

    try {
      const chaptersWithMcq = subj.chapters.filter((c) => c.mcqCount > 0);
      const chunks = await Promise.all(
        chaptersWithMcq.slice(0, 4).map((ch) =>
          loadChapterChunk({
            level: subj.level,
            subjectSlug: subj.slug,
            chapterNo: ch.chapterNo,
            chunkPath: ch.chunkPath,
            expectedHash: ch.chunkHash,
          }),
        ),
      );

      const unique = new Map<string, McqItem>();
      for (const chunk of chunks) {
        for (const q of chunk.mcqs) unique.set(q.contentHash, q);
      }

      const pool = shufflePool(Array.from(unique.values())).slice(
        0,
        MATCH_QUESTION_COUNT,
      );

      if (pool.length < 5) {
        setAiError('এই বিষয়ে কমপক্ষে ৫টি MCQ প্রয়োজন।');
        return;
      }

      setAiSubject(subj);
      setAiQuestions(pool);
      setAiIndex(0);
      setAiPicked(null);
      setAiSecondsLeft(QUESTION_SECONDS);
      setMyScore(0);
      setMyCorrect(0);
      setBotScore(0);
      setBotCorrect(0);
      setBotAnsweredCurrent(false);
      setAiFinished(false);
      setAiActive(true);
      aiWrongIdsRef.current = [];
      aiSavedRef.current = false;
      aiQuestionStartRef.current = Date.now();
    } catch {
      setAiError('প্রশ্ন লোড করতে সমস্যা হয়েছে।');
    } finally {
      setAiLoading(false);
    }
  };

  // Per-question AI match timer & simulated Bot turn
  useEffect(() => {
    if (!aiActive || aiFinished || aiQuestions.length === 0) return;

    clearAiTimers();
    aiQuestionStartRef.current = Date.now();
    setAiSecondsLeft(QUESTION_SECONDS);
    setBotAnsweredCurrent(false);

    const profile = BOT_PROFILES[botDifficulty];
    const botDelayMs =
      profile.minMs + Math.random() * (profile.maxMs - profile.minMs);

    botTimeoutRef.current = window.setTimeout(() => {
      const botRight = Math.random() < profile.accuracy;
      const pts = calculateBattlePoints(botRight, botDelayMs);
      setBotAnsweredCurrent(true);
      if (botRight) {
        setBotScore((s) => s + pts);
        setBotCorrect((c) => c + 1);
      }
    }, botDelayMs);

    aiTickIntervalRef.current = window.setInterval(() => {
      setAiSecondsLeft((prev) => {
        if (prev <= 1) {
          if (aiTickIntervalRef.current !== null) {
            window.clearInterval(aiTickIntervalRef.current);
            aiTickIntervalRef.current = null;
          }
          // Time expired -> mark unanswered (-1) and advance smoothly
          setAiPicked((curr) => (curr === null ? -1 : curr));
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearAiTimers();
  }, [aiActive, aiFinished, aiIndex, aiQuestions.length, botDifficulty, clearAiTimers]);

  // Auto-advance 1.4s after user picks or time runs out (single clean timer, zero double-skip)
  useEffect(() => {
    if (!aiActive || aiFinished || aiPicked === null) return;

    if (aiTickIntervalRef.current !== null) {
      window.clearInterval(aiTickIntervalRef.current);
      aiTickIntervalRef.current = null;
    }

    aiAdvanceTimerRef.current = window.setTimeout(() => {
      const nextIdx = aiIndex + 1;
      if (nextIdx < aiQuestions.length) {
        setAiIndex(nextIdx);
        setAiPicked(null);
      } else {
        finishAiMatch(myCorrect, aiQuestions.length, aiSubject);
      }
    }, 1400);

    return () => {
      if (aiAdvanceTimerRef.current !== null) {
        window.clearTimeout(aiAdvanceTimerRef.current);
        aiAdvanceTimerRef.current = null;
      }
    };
  }, [aiActive, aiFinished, aiPicked, aiIndex, aiQuestions.length, myCorrect, aiSubject, finishAiMatch]);

  const handleAiPick = (optIdx: number) => {
    if (aiPicked !== null || !aiActive) return;
    const currentQ = aiQuestions[aiIndex];
    if (!currentQ) return;

    const elapsedMs = Date.now() - aiQuestionStartRef.current;
    const isRight = optIdx === currentQ.correctIndex;
    setAiPicked(optIdx);

    if (isRight) {
      const pts = calculateBattlePoints(true, elapsedMs);
      setMyScore((s) => s + pts);
      setMyCorrect((c) => c + 1);
      playFeedbackTone('correct');
    } else {
      aiWrongIdsRef.current.push(currentQ.id);
      playFeedbackTone('wrong');
    }
  };

  const handleExitAiMatch = () => {
    clearAiTimers();
    setAiActive(false);
    setAiFinished(false);
    setAiPicked(null);
  };

  // ========================================================================
  // 2. Cloud Friend Room (Anti-Cheat Nudge-and-Refetch)
  // ========================================================================

  const refreshCloudState = useCallback(async (roomCode: string) => {
    const { state, error } = await fetchCloudBattleState(roomCode);
    if (error || !state) return;

    cloudVersionRef.current = state.version;
    setCloudRoom(state);

    // Jump to first unanswered question smoothly on initial join/reconnect
    const firstUnanswered = state.questions.findIndex(
      (q) => !(String(q.index) in state.my_answers),
    );
    if (firstUnanswered >= 0) {
      setCloudQIdx((curr) =>
        String(curr) in state.my_answers ? firstUnanswered : curr,
      );
    }
  }, []);

  const attachChannel = useCallback(
    (roomCode: string) => {
      channelRef.current?.unsubscribe();
      channelRef.current = subscribeBattleChannel(roomCode, {
        onVersionNudge: (incomingVersion) => {
          if (incomingVersion > cloudVersionRef.current) {
            void refreshCloudState(roomCode);
          }
        },
        onEmoji: (emoji, senderName) => {
          setIncomingEmoji(`${senderName}: ${emoji}`);
          window.setTimeout(() => setIncomingEmoji(null), 2400);
        },
      });
    },
    [refreshCloudState],
  );

  // Auto-join if user arrived via deep link `/battle/ROOMCD` while signed in
  useEffect(() => {
    if (!cleanInitial || !isSignedIn || cloudRoom) return;
    let active = true;

    async function autoJoin() {
      setFriendBusy(true);
      const res = await joinCloudBattleRoom(cleanInitial);
      if (!active) return;
      if (res.error) {
        setFriendError(res.error);
        setFriendBusy(false);
        return;
      }
      await refreshCloudState(cleanInitial);
      attachChannel(cleanInitial);
      channelRef.current?.sendNudge(res.version);
      setFriendBusy(false);
    }

    void autoJoin();
    return () => {
      active = false;
    };
  }, [cleanInitial, isSignedIn, cloudRoom, refreshCloudState, attachChannel]);

  // Cloud active question timer
  useEffect(() => {
    if (!cloudRoom || cloudRoom.status !== 'active') return;
    if (String(cloudQIdx) in cloudRoom.my_answers) return;

    cloudQuestionStartRef.current = Date.now();
    setCloudSecondsLeft(QUESTION_SECONDS);

    const timer = window.setInterval(() => {
      setCloudSecondsLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [cloudRoom, cloudQIdx]);

  // Refetch on tab refocus to recover cleanly from backgrounded mobile Safari
  useEffect(() => {
    if (!cloudRoom) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshCloudState(cloudRoom.room_code);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [cloudRoom, refreshCloudState]);

  const handleHostFriendRoom = async () => {
    if (!selectedSlug) return;
    setFriendBusy(true);
    setFriendError(null);

    const { roomCode, error } = await createCloudBattleRoom(
      selectedSlug,
      MATCH_QUESTION_COUNT,
    );

    if (error || !roomCode) {
      setFriendError(error ?? 'রুম তৈরি করা যায়নি।');
      setFriendBusy(false);
      return;
    }

    await refreshCloudState(roomCode);
    attachChannel(roomCode);
    setFriendBusy(false);
  };

  const handleJoinFriendRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = sanitizeRoomCode(joinCodeInput);
    if (code.length !== 6) {
      setFriendError('সঠিক ৬ অক্ষরের রুম কোড লিখো।');
      return;
    }
    setFriendBusy(true);
    setFriendError(null);

    const res = await joinCloudBattleRoom(code);
    if (res.error) {
      setFriendError(res.error);
      setFriendBusy(false);
      return;
    }

    await refreshCloudState(code);
    attachChannel(code);
    channelRef.current?.sendNudge(res.version);
    setFriendBusy(false);
  };

  const handleCloudPick = async (optIdx: 0 | 1 | 2 | 3) => {
    if (!cloudRoom || cloudRoom.status !== 'active' || cloudSubmitting) return;
    if (String(cloudQIdx) in cloudRoom.my_answers) return;

    setCloudSubmitting(true);
    const elapsedMs = Date.now() - cloudQuestionStartRef.current;

    const { data, error } = await submitCloudBattleAnswer({
      roomCode: cloudRoom.room_code,
      questionIndex: cloudQIdx,
      selectedIndex: optIdx,
      timeMs: elapsedMs,
    });

    setCloudSubmitting(false);
    if (error || !data) {
      setFriendError(error ?? 'উত্তর জমা দেওয়া যায়নি।');
      return;
    }

    playFeedbackTone(data.is_correct ? 'correct' : 'wrong');
    channelRef.current?.sendNudge(data.version);
    await refreshCloudState(cloudRoom.room_code);

    window.setTimeout(() => {
      setCloudQIdx((idx) =>
        idx + 1 < cloudRoom.question_count ? idx + 1 : idx,
      );
    }, 1200);
  };

  const handleCopyInvite = async (kind: 'code' | 'link') => {
    if (!cloudRoom) return;
    const text =
      kind === 'code'
        ? cloudRoom.room_code
        : `${window.location.origin}/battle/${cloudRoom.room_code}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopyNotice(
        kind === 'code'
          ? '✓ রুম কোড কপি হয়েছে!'
          : '✓ ডিরেক্ট ব্যাটল লিংক কপি হয়েছে!',
      );
      window.setTimeout(() => setCopyNotice(null), 2200);
    } catch {
      setCopyNotice(text);
    }
  };

  const handleSendEmoji = (emoji: string) => {
    const now = Date.now();
    if (now - lastEmojiAtRef.current < 2500) return; // Rate-limit spam
    lastEmojiAtRef.current = now;
    const me = cloudRoom?.participants.find((p) => p.is_me);
    channelRef.current?.sendEmoji(emoji, me?.display_name ?? 'প্রতিপক্ষ');
  };

  const handleLeaveCloudRoom = async () => {
    if (cloudRoom) {
      const { version } = await forfeitCloudBattleRoom(cloudRoom.room_code);
      if (version > 0) channelRef.current?.sendNudge(version);
    }
    channelRef.current?.unsubscribe();
    channelRef.current = null;
    setCloudRoom(null);
    setCloudQIdx(0);
  };

  // ========================================================================
  // Render Active AI Practice Battle
  // ========================================================================
  if (aiActive && aiQuestions[aiIndex]) {
    const q = aiQuestions[aiIndex]!;
    const bot = BOT_PROFILES[botDifficulty];
    const timerPct = Math.round((aiSecondsLeft / QUESTION_SECONDS) * 100);

    return (
      <div className="cq-shell">
        <section className="battle-vs-board" aria-label="স্কোরবোর্ড">
          <div className="battle-player-box">
            <span className="battle-player-name">তুমি</span>
            <span className="battle-player-score">{toBanglaDigits(myScore)}</span>
            <span className="battle-player-meta">
              সঠিক: {toBanglaDigits(myCorrect)}
            </span>
          </div>

          <div className="battle-vs-center">
            <span className="battle-vs-pill">VS</span>
            <span className="battle-round-label">
              {toBanglaDigits(aiIndex + 1)}/{toBanglaDigits(aiQuestions.length)}
            </span>
          </div>

          <div className="battle-player-box is-right">
            <span className="battle-player-name">{bot.nameBn}</span>
            <span className="battle-player-score">{toBanglaDigits(botScore)}</span>
            <span className="battle-player-meta">
              {botAnsweredCurrent ? 'উত্তর দিয়েছে ✓' : 'ভাবছে...'}
            </span>
          </div>
        </section>

        <div className="battle-timer-wrap">
          <div className="battle-timer-track">
            <div
              className={`battle-timer-fill${aiSecondsLeft <= 5 ? ' is-urgent' : ''}`}
              style={{ width: `${timerPct}%` }}
            />
          </div>
          <span className="section-meta" style={{ minWidth: '34px', textAlign: 'right' }}>
            {toBanglaDigits(aiSecondsLeft)} সে.
          </span>
          <button
            type="button"
            className="cq-rate-btn"
            onClick={handleExitAiMatch}
          >
            প্রস্থান
          </button>
        </div>

        <article className="ev-card cq-card">
          {q.stem && (
            <div className="cq-stem-box">
              <MathContent text={q.stem} />
            </div>
          )}
          <div style={{ fontWeight: 700, fontSize: '1.02rem', whiteSpace: 'pre-line' }}>
            <MathContent text={q.question} />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {q.options.map((opt, optIdx) => {
              const isRight = optIdx === q.correctIndex;
              const isPicked = aiPicked === optIdx;
              let cls = '';
              let badge = '';

              if (aiPicked !== null) {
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
                  disabled={aiPicked !== null}
                  onClick={() => handleAiPick(optIdx)}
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
        </article>
      </div>
    );
  }

  // Render AI Match Result
  if (aiFinished) {
    const won = myScore > botScore;
    const draw = myScore === botScore;
    const memeParams = new URLSearchParams({
      score: String(myCorrect),
      total: String(aiQuestions.length),
      subject: `${aiSubject?.titleBn ?? '1v1 ব্যাটল'} (${
        won ? 'জয়' : draw ? 'ড্র' : 'ব্যাটল'
      })`,
    }).toString();

    return (
      <section className="ev-card cq-card">
        <span className="hub-kicker">1v1 AI ব্যাটল ফলাফল</span>
        <h1 className="hub-title">
          {won
            ? 'অভিনন্দন! তুমি জিতেছ 🏆'
            : draw
              ? 'ম্যাচ ড্র হয়েছে 🤝'
              : 'বট এবার এগিয়ে গেছে — রিম্যাচে হারিয়ে দাও!'}
        </h1>

        <div className="battle-vs-board">
          <div className="battle-player-box">
            <span className="battle-player-name">তুমি</span>
            <span className="battle-player-score">{toBanglaDigits(myScore)}</span>
            <span className="battle-player-meta">
              সঠিক: {toBanglaDigits(myCorrect)}/{toBanglaDigits(aiQuestions.length)}
            </span>
          </div>
          <div className="battle-vs-center">
            <span className="battle-vs-pill">FINAL</span>
          </div>
          <div className="battle-player-box is-right">
            <span className="battle-player-name">
              {BOT_PROFILES[botDifficulty].nameBn}
            </span>
            <span className="battle-player-score">{toBanglaDigits(botScore)}</span>
            <span className="battle-player-meta">
              সঠিক: {toBanglaDigits(botCorrect)}/{toBanglaDigits(aiQuestions.length)}
            </span>
          </div>
        </div>

        <div className="hub-actions-row">
          <button
            type="button"
            className="primary-btn"
            onClick={() => void startAiMatch()}
          >
            রিম্যাচ খেলো
          </button>
          <a href={`/meme-studio?${memeParams}`} className="secondary-btn">
            ভিক্টরি মিম বানাও
          </a>
          <button
            type="button"
            className="secondary-btn"
            onClick={handleExitAiMatch}
          >
            লবিতে ফেরো
          </button>
        </div>
      </section>
    );
  }

  // ========================================================================
  // Render Active / Waiting / Finished Cloud Friend Room
  // ========================================================================
  if (cloudRoom) {
    const me = cloudRoom.participants.find((p) => p.is_me);
    const opponent = cloudRoom.participants.find((p) => !p.is_me);

    if (cloudRoom.status === 'waiting') {
      return (
        <section className="ev-card cq-card">
          <div className="cq-card-head">
            <span className="cq-num-pill">{cloudRoom.subject_title_bn}</span>
            <button
              type="button"
              className="cq-rate-btn"
              onClick={() => void handleLeaveCloudRoom()}
            >
              বাতিল করো
            </button>
          </div>

          <div className="room-code-box">
            <span style={{ fontSize: '0.84rem', fontWeight: 700 }}>
              বন্ধুকে এই রুম কোড বা লিংক পাঠাও
            </span>
            <span className="room-code-text">{cloudRoom.room_code}</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'center' }}>
              <button
                type="button"
                className="primary-btn"
                onClick={() => void handleCopyInvite('link')}
              >
                ডিরেক্ট লিংক কপি করো
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => void handleCopyInvite('code')}
              >
                কোড কপি করো
              </button>
            </div>
            {copyNotice && (
              <span style={{ fontSize: '0.82rem', color: 'var(--success)', fontWeight: 700 }}>
                {copyNotice}
              </span>
            )}
          </div>

          <p className="hub-desc" style={{ textAlign: 'center' }}>
            প্রতিপক্ষ যোগ দেওয়া মাত্রই সার্ভার-ভেরিফায়েড ১০ প্রশ্নের ব্যাটল শুরু হয়ে যাবে...
          </p>
        </section>
      );
    }

    if (cloudRoom.status === 'finished' || cloudRoom.status === 'cancelled') {
      const iWon = me && cloudRoom.winner_id === me.user_id;
      const isDraw = cloudRoom.winner_id === null && cloudRoom.status === 'finished';
      const memeParams = new URLSearchParams({
        score: String(me?.correct_count ?? 0),
        total: String(cloudRoom.question_count),
        subject: `${cloudRoom.subject_title_bn} 1v1`,
      }).toString();

      return (
        <section className="ev-card cq-card">
          <span className="hub-kicker">সার্ভার-ভেরিফায়েড 1v1 ফলাফল</span>
          <h1 className="hub-title">
            {cloudRoom.status === 'cancelled'
              ? 'রুম বাতিল করা হয়েছে'
              : iWon
                ? 'তুমি জিতেছ! 🏆'
                : isDraw
                  ? 'দুর্দান্ত লড়াই — ড্র হয়েছে 🤝'
                  : 'প্রতিপক্ষ এগিয়ে গেছে — রিম্যাচে ফিরে এসো!'}
          </h1>

          <div className="battle-vs-board">
            <div className="battle-player-box">
              <span className="battle-player-name">{me?.display_name ?? 'তুমি'}</span>
              <span className="battle-player-score">
                {toBanglaDigits(me?.score ?? 0)}
              </span>
              <span className="battle-player-meta">
                +{toBanglaDigits(me?.xp_awarded ?? 0)} XP • +
                {toBanglaDigits(me?.coins_awarded ?? 0)} কয়েন
              </span>
            </div>
            <div className="battle-vs-center">
              <span className="battle-vs-pill">FINAL</span>
            </div>
            <div className="battle-player-box is-right">
              <span className="battle-player-name">
                {opponent?.display_name ?? 'প্রতিপক্ষ'}
              </span>
              <span className="battle-player-score">
                {toBanglaDigits(opponent?.score ?? 0)}
              </span>
              <span className="battle-player-meta">
                সঠিক: {toBanglaDigits(opponent?.correct_count ?? 0)}/
                {toBanglaDigits(cloudRoom.question_count)}
              </span>
            </div>
          </div>

          <div className="hub-actions-row">
            <a href={`/meme-studio?${memeParams}`} className="primary-btn">
              ভিক্টরি মিম কার্ড বানাও
            </a>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => {
                setCloudRoom(null);
                setCloudQIdx(0);
              }}
            >
              নতুন ব্যাটল
            </button>
          </div>
        </section>
      );
    }

    // Active Cloud Match Question Screen
    const activeQ = cloudRoom.questions[cloudQIdx];
    const myAnswer = cloudRoom.my_answers[String(cloudQIdx)];
    const iFinishedAll =
      (me?.answered_count ?? 0) >= cloudRoom.question_count;
    const timerPct = Math.round((cloudSecondsLeft / QUESTION_SECONDS) * 100);

    return (
      <div className="cq-shell">
        <section className="battle-vs-board" aria-label="লাইভ VS স্কোরবোর্ড">
          <div className="battle-player-box">
            <span className="battle-player-name">{me?.display_name ?? 'তুমি'}</span>
            <span className="battle-player-score">
              {toBanglaDigits(me?.score ?? 0)}
            </span>
            <span className="battle-player-meta">
              উত্তর: {toBanglaDigits(me?.answered_count ?? 0)}/
              {toBanglaDigits(cloudRoom.question_count)}
            </span>
          </div>

          <div className="battle-vs-center">
            <span className="battle-vs-pill">VS</span>
            <span className="battle-round-label">{cloudRoom.room_code}</span>
          </div>

          <div className="battle-player-box is-right">
            <span className="battle-player-name">
              {opponent?.display_name ?? 'প্রতিপক্ষ'}
            </span>
            <span className="battle-player-score">
              {toBanglaDigits(opponent?.score ?? 0)}
            </span>
            <span className="battle-player-meta">
              উত্তর: {toBanglaDigits(opponent?.answered_count ?? 0)}/
              {toBanglaDigits(cloudRoom.question_count)}
            </span>
          </div>
        </section>

        <div className="reaction-bar">
          <div className="reaction-pills">
            {FRIENDLY_EMOJIS.map((em) => (
              <button
                key={em}
                type="button"
                className="reaction-btn"
                onClick={() => handleSendEmoji(em)}
                aria-label={`ইমোজি পাঠাও ${em}`}
              >
                {em}
              </button>
            ))}
          </div>
          {incomingEmoji && (
            <span className="reaction-toast">{incomingEmoji}</span>
          )}
          <button
            type="button"
            className="cq-rate-btn"
            onClick={() => void handleLeaveCloudRoom()}
          >
            প্রস্থান
          </button>
        </div>

        {iFinishedAll ? (
          <div className="ev-card empty-state-card">
            তুমি সব প্রশ্নের উত্তর দিয়েছ! প্রতিপক্ষ শেষ করা মাত্রই চূড়ান্ত ফলাফল দেখাবে...
          </div>
        ) : activeQ ? (
          <>
            <div className="battle-timer-wrap">
              <div className="battle-timer-track">
                <div
                  className={`battle-timer-fill${
                    cloudSecondsLeft <= 5 ? ' is-urgent' : ''
                  }`}
                  style={{ width: `${timerPct}%` }}
                />
              </div>
              <span className="section-meta">
                {toBanglaDigits(cloudSecondsLeft)} সে.
              </span>
            </div>

            <article className="ev-card cq-card">
              {activeQ.stem && (
                <div className="cq-stem-box">
                  <MathContent text={activeQ.stem} />
                </div>
              )}
              <div style={{ fontWeight: 700, fontSize: '1.02rem', whiteSpace: 'pre-line' }}>
                <MathContent text={activeQ.question} />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {activeQ.options.map((opt, idx) => {
                  const optIdx = idx as 0 | 1 | 2 | 3;
                  const isPicked = myAnswer?.selected_index === optIdx;
                  const isRight =
                    myAnswer !== undefined && activeQ.correct_index === optIdx;
                  let cls = '';
                  if (myAnswer) {
                    if (isRight) cls = 'is-correct';
                    else if (isPicked) cls = 'is-wrong';
                  }

                  return (
                    <button
                      key={optIdx}
                      type="button"
                      className={`mcq-option-btn ${cls}`}
                      disabled={Boolean(myAnswer) || cloudSubmitting}
                      onClick={() => void handleCloudPick(optIdx)}
                    >
                      <span style={{ display: 'flex', gap: '8px' }}>
                        <strong>{OPTION_LETTERS[optIdx]}.</strong>
                        <span>
                          <MathContent text={opt} />
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </article>
          </>
        ) : null}
      </div>
    );
  }

  // ========================================================================
  // Default Battle Lobby
  // ========================================================================
  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">অ্যান্টি-চিট 1v1 এরিনা</span>
        <h1 className="hub-title">1v1 কুইজ ব্যাটল</h1>
        <p className="hub-desc">
          অফলাইনে AI বটের সাথে স্পিড প্র্যাকটিস করো অথবা ডিরেক্ট রুম লিংক শেয়ার করে বন্ধুর সাথে সার্ভার-ভেরিফায়েড লাইভ ব্যাটল খেলো (দৈনিক সর্বোচ্চ ৫টি রিওয়ার্ডেড ব্যাটল)।
        </p>

        <div className="hub-actions-row">
          <button
            type="button"
            className={`chip-btn${tab === 'ai' ? ' is-active' : ''}`}
            onClick={() => setTab('ai')}
          >
            AI বট প্র্যাকটিস (অফলাইন)
          </button>
          <button
            type="button"
            className={`chip-btn${tab === 'friend' ? ' is-active' : ''}`}
            onClick={() => setTab('friend')}
          >
            বন্ধুর সাথে লাইভ রুম
          </button>
        </div>
      </section>

      {tab === 'ai' ? (
        <section className="ev-card cq-card">
          <h2 className="section-title">AI প্র্যাকটিস ম্যাচ সেটআপ</h2>

          {playableSubjects.length === 0 ? (
            <p className="hub-desc">
              কমপক্ষে ৫টি MCQ কম্পাইল করা বিষয় পাওয়া যায়নি। আগে <code>pnpm migrate:legacy && pnpm compile:data</code> রান করো।
            </p>
          ) : (
            <>
              <div>
                <label
                  htmlFor="battle-subject"
                  style={{ display: 'block', marginBottom: '6px', fontSize: '0.88rem', fontWeight: 700 }}
                >
                  ১. বিষয় বেছে নাও
                </label>
                <select
                  id="battle-subject"
                  className="search-input"
                  style={{ paddingLeft: '12px' }}
                  value={selectedSlug}
                  onChange={(e) => setSelectedSlug(e.target.value)}
                >
                  {playableSubjects.map((s) => (
                    <option key={s.slug} value={s.slug}>
                      {s.titleBn} ({toBanglaDigits(s.mcqCount)} MCQ)
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <strong style={{ display: 'block', marginBottom: '8px', fontSize: '0.88rem' }}>
                  ২. বটের দক্ষতা
                </strong>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {(Object.keys(BOT_PROFILES) as BotDifficulty[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      className={`cq-chip${botDifficulty === key ? ' is-active' : ''}`}
                      onClick={() => setBotDifficulty(key)}
                    >
                      {BOT_PROFILES[key].nameBn}
                    </button>
                  ))}
                </div>
              </div>

              {aiError && (
                <p style={{ margin: 0, color: 'var(--danger)', fontSize: '0.86rem' }}>
                  {aiError}
                </p>
              )}

              <button
                type="button"
                className="primary-btn"
                disabled={aiLoading}
                onClick={() => void startAiMatch()}
              >
                {aiLoading ? 'প্রশ্ন প্রস্তুত হচ্ছে...' : 'AI ব্যাটল শুরু করো ⚔️'}
              </button>
            </>
          )}
        </section>
      ) : (
        <div className="chapter-list">
          {/* Host Friend Room */}
          <section className="ev-card chapter-card">
            <strong style={{ fontSize: '0.96rem' }}>নতুন ফ্রেন্ড রুম তৈরি করো</strong>
            <p className="hub-desc">
              সার্ভার-সাইড স্ন্যাপশট ও Nudge-and-Refetch সিকিউরিটিতে বন্ধুর সাথে সমান প্রশ্নে লড়াই করো।
            </p>

            {playableSubjects.length > 0 && (
              <select
                className="search-input"
                style={{ paddingLeft: '12px' }}
                value={selectedSlug}
                onChange={(e) => setSelectedSlug(e.target.value)}
                aria-label="ব্যাটল বিষয়"
              >
                {playableSubjects.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.titleBn}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              className="primary-btn"
              disabled={friendBusy || !isSignedIn || !selectedSlug}
              onClick={() => void handleHostFriendRoom()}
            >
              {friendBusy ? 'রুম তৈরি হচ্ছে...' : 'রুম তৈরি করো'}
            </button>
            {!isSignedIn && (
              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                লাইভ ফ্রেন্ড রুমে খেলতে আগে লগইন করতে হবে (AI বট লগইন ছাড়াই খেলা যাবে)।
              </span>
            )}
          </section>

          {/* Join Friend Room */}
          <form
            className="ev-card chapter-card"
            onSubmit={(e) => void handleJoinFriendRoom(e)}
          >
            <strong style={{ fontSize: '0.96rem' }}>রুম কোড দিয়ে যোগ দাও</strong>
            <p className="hub-desc">
              বন্ধুর পাঠানো ৬ অক্ষরের কোড নিচে লিখে সরাসরি ম্যাচে ঢুকে পড়ো।
            </p>
            <input
              type="text"
              className="search-input"
              style={{ paddingLeft: '12px', textTransform: 'uppercase', letterSpacing: '0.14em' }}
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(sanitizeRoomCode(e.target.value))}
              placeholder="যেমন: X9K2PM"
              maxLength={6}
              aria-label="৬ অক্ষরের রুম কোড"
            />
            <button
              type="submit"
              className="secondary-btn"
              disabled={friendBusy || !isSignedIn || joinCodeInput.length !== 6}
            >
              রুমে যোগ দাও →
            </button>
          </form>

          {friendError && (
            <div
              className="ev-card"
              style={{
                gridColumn: '1 / -1',
                padding: '10px 14px',
                color: 'var(--danger)',
                fontWeight: 600,
                fontSize: '0.86rem',
              }}
            >
              {friendError}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
