import { useEffect, useState } from 'react';
import {
  postDoubtAnswer,
  toggleDoubtVoteRpc,
  verifyDoubtAnswerRpc,
  type DoubtAnswerRecord,
  type DoubtRecord,
} from '@lib/doubtsClient';
import { getSupabaseClient } from '@lib/supabase';
import { toBanglaDigits } from '@lib/time';
import { SafeProseContent } from './SafeProseContent';

interface DoubtThreadViewProps {
  initialDoubt: DoubtRecord;
  initialAnswers: DoubtAnswerRecord[];
}

export function DoubtThreadView({
  initialDoubt,
  initialAnswers,
}: DoubtThreadViewProps) {
  const [doubt, setDoubt] = useState<DoubtRecord>(initialDoubt);
  const [answers, setAnswers] = useState<DoubtAnswerRecord[]>(initialAnswers);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [votedIds, setVotedIds] = useState<Record<string, boolean>>({});

  const [answerBody, setAnswerBody] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const supabase = getSupabaseClient();
    if (!supabase) return;

    void supabase.auth.getUser().then(({ data }) => {
      if (active) setCurrentUserId(data.user?.id ?? null);
    });

    return () => {
      active = false;
    };
  }, []);

  const handleVoteDoubt = async () => {
    setActionError(null);
    const res = await toggleDoubtVoteRpc('doubt', doubt.id);
    if (res.error) {
      setActionError('আপভোট দিতে লগইন করতে হবে।');
      return;
    }
    setDoubt((prev) => ({ ...prev, upvote_count: res.upvoteCount }));
    setVotedIds((prev) => ({ ...prev, [doubt.id]: res.voted }));
  };

  const handleVoteAnswer = async (answerId: string) => {
    setActionError(null);
    const res = await toggleDoubtVoteRpc('answer', answerId);
    if (res.error) {
      setActionError('আপভোট দিতে লগইন করতে হবে।');
      return;
    }
    setAnswers((prev) =>
      prev.map((a) =>
        a.id === answerId ? { ...a, upvote_count: res.upvoteCount } : a,
      ),
    );
    setVotedIds((prev) => ({ ...prev, [answerId]: res.voted }));
  };

  const handleMarkVerified = async (answerId: string) => {
    setActionError(null);
    const { error } = await verifyDoubtAnswerRpc(doubt.id, answerId);
    if (error) {
      setActionError(error);
      return;
    }
    setDoubt((prev) => ({ ...prev, resolved_answer_id: answerId }));
    setAnswers((prev) =>
      prev
        .map((a) => ({ ...a, is_verified: a.id === answerId }))
        .sort((a, b) => Number(b.is_verified) - Number(a.is_verified)),
    );
  };

  const handleSubmitAnswer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (answerBody.trim().length < 5) {
      setActionError('উত্তর কমপক্ষে ৫ অক্ষরের লিখো।');
      return;
    }

    setSubmitting(true);
    setActionError(null);
    const { created, error } = await postDoubtAnswer(doubt.id, answerBody);
    setSubmitting(false);

    if (error || !created) {
      setActionError(error ?? 'উত্তর জমা দেওয়া যায়নি।');
      return;
    }

    setAnswers((prev) => [...prev, created]);
    setDoubt((prev) => ({ ...prev, answer_count: prev.answer_count + 1 }));
    setAnswerBody('');
  };

  const canVerify = currentUserId !== null && currentUserId === doubt.author_id;

  return (
    <div className="cq-shell">
      {/* Main Question Card */}
      <article className="ev-card cq-card">
        <header className="cq-card-head">
          <div className="cq-card-id-group">
            <span className="cq-num-pill">{doubt.subject_title_bn}</span>
            {doubt.chapter_no && (
              <span className="cq-board-pill">
                অধ্যায় {toBanglaDigits(doubt.chapter_no)}
              </span>
            )}
            {doubt.ref_question_type && doubt.ref_question_id && (
              <span className="cq-board-pill">
                রেফ: {doubt.ref_question_type.toUpperCase()} #{doubt.ref_question_id}
              </span>
            )}
            {doubt.resolved_answer_id && (
              <span className="verified-badge">✓ Verified Solution</span>
            )}
          </div>
          <span className="section-meta">{doubt.created_at.slice(0, 10)}</span>
        </header>

        <h1 className="hub-title" style={{ marginBottom: '2px' }}>
          {doubt.title}
        </h1>

        <SafeProseContent text={doubt.body} />

        <footer className="cq-card-head" style={{ paddingTop: '8px', borderTop: '1px solid var(--border-subtle)' }}>
          <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            পোস্ট করেছেন: <strong>{doubt.author_name}</strong>
          </span>

          <button
            type="button"
            className={`vote-btn${votedIds[doubt.id] ? ' is-voted' : ''}`}
            onClick={() => void handleVoteDoubt()}
          >
            ▲ উপকারী ({toBanglaDigits(doubt.upvote_count)})
          </button>
        </footer>
      </article>

      {actionError && (
        <div
          className="ev-card"
          style={{
            padding: '10px 14px',
            color: 'var(--danger)',
            fontSize: '0.86rem',
            fontWeight: 600,
          }}
        >
          {actionError}
        </div>
      )}

      {/* Answers Section */}
      <section className="cq-shell" aria-label="সমাধানসমূহ">
        <h2 className="section-title">
          মোট সমাধান ({toBanglaDigits(answers.length)})
        </h2>

        {answers.length === 0 ? (
          <div className="ev-card empty-state-card">
            এখনো কেউ উত্তর দেয়নি। সঠিক ব্যাখ্যা জানা থাকলে নিচে লিখে সাহায্য করো!
          </div>
        ) : (
          answers.map((ans) => (
            <article
              key={ans.id}
              id={`answer-${ans.id}`}
              className={`ev-card answer-card${ans.is_verified ? ' is-verified' : ''}`}
            >
              <header className="cq-card-head">
                <div className="cq-card-id-group">
                  <strong style={{ fontSize: '0.88rem' }}>{ans.author_name}</strong>
                  {ans.is_verified && (
                    <span className="verified-badge">✓ Verified Solution</span>
                  )}
                </div>
                <span className="section-meta">{ans.created_at.slice(0, 10)}</span>
              </header>

              <SafeProseContent text={ans.body} />

              <footer className="cq-card-head">
                <button
                  type="button"
                  className={`vote-btn${votedIds[ans.id] ? ' is-voted' : ''}`}
                  onClick={() => void handleVoteAnswer(ans.id)}
                >
                  ▲ সহায়ক ({toBanglaDigits(ans.upvote_count)})
                </button>

                {canVerify && !ans.is_verified && (
                  <button
                    type="button"
                    className="cq-rate-btn is-mastered"
                    onClick={() => void handleMarkVerified(ans.id)}
                  >
                    ✓ সঠিক সমাধান হিসেবে চিহ্নিত করো
                  </button>
                )}
              </footer>
            </article>
          ))
        )}
      </section>

      {/* Post an Answer Form */}
      <form
        className="ev-card cq-card"
        onSubmit={(e) => void handleSubmitAnswer(e)}
      >
        <h2 className="section-title">তোমার সমাধান লেখো</h2>
        <textarea
          rows={4}
          required
          minLength={5}
          maxLength={3000}
          className="search-input"
          style={{ height: 'auto', padding: '10px 12px' }}
          value={answerBody}
          onChange={(e) => setAnswerBody(e.target.value)}
          placeholder="ধাপে ধাপে পরিষ্কার ব্যাখ্যা লেখো (গণিতের জন্য $...$ বা $$...$$ ব্যবহার করো)..."
          aria-label="তোমার সমাধান লেখো"
        />

        {!currentUserId && (
          <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            উত্তর পোস্ট করতে আগে সাইন-ইন করতে হবে।
          </p>
        )}

        <button
          type="submit"
          className="primary-btn"
          disabled={submitting || !currentUserId}
        >
          {submitting ? 'জমা হচ্ছে...' : 'উত্তর প্রকাশ করো'}
        </button>
      </form>
    </div>
  );
}
