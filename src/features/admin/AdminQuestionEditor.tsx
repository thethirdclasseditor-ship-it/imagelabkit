import { useEffect, useState } from 'react';
import { MathContent } from '@features/cq-reader/MathContent';
import {
  fetchDbChapters,
  saveSingleCq,
  saveSingleMcq,
  type DbChapterOption,
  type DbSubjectOption,
} from '@lib/adminClient';
import {
  cleanBanglaDisplayText,
  computeCqContentHash,
  computeMcqContentHash,
  lintCqRecord,
  lintMcqRecord,
} from '@lib/banglaNormalizer';
import { toBanglaDigits } from '@lib/time';

interface AdminQuestionEditorProps {
  subjects: readonly DbSubjectOption[];
  onSaved: () => void;
}

export function AdminQuestionEditor({
  subjects,
  onSaved,
}: AdminQuestionEditorProps) {
  const [kind, setKind] = useState<'mcq' | 'cq'>('mcq');
  const [subjectId, setSubjectId] = useState<string>(subjects[0]?.id ?? '');
  const [chapters, setChapters] = useState<DbChapterOption[]>([]);
  const [chapterId, setChapterId] = useState<string>('');
  const [status, setStatus] = useState<'published' | 'draft'>('published');

  // MCQ Fields
  const [mcqStem, setMcqStem] = useState<string>('');
  const [mcqQuestion, setMcqQuestion] = useState<string>('');
  const [optA, setOptA] = useState<string>('');
  const [optB, setOptB] = useState<string>('');
  const [optC, setOptC] = useState<string>('');
  const [optD, setOptD] = useState<string>('');
  const [correctIdx, setCorrectIdx] = useState<0 | 1 | 2 | 3>(0);
  const [explanation, setExplanation] = useState<string>('');
  const [boardTag, setBoardTag] = useState<string>('');

  // CQ Fields
  const [cqFormat, setCqFormat] = useState<'cq4' | 'cq3'>('cq4');
  const [cqYear, setCqYear] = useState<string>('2025');
  const [cqStem, setCqStem] = useState<string>('');
  const [qA, setQA] = useState<string>('');
  const [ansA, setAnsA] = useState<string>('');
  const [qB, setQB] = useState<string>('');
  const [ansB, setAnsB] = useState<string>('');
  const [qC, setQC] = useState<string>('');
  const [ansC, setAnsC] = useState<string>('');
  const [qD, setQD] = useState<string>('');
  const [ansD, setAnsD] = useState<string>('');

  const [saving, setSaving] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(
    null,
  );

  useEffect(() => {
    let active = true;
    async function loadChapters() {
      if (!subjectId) {
        setChapters([]);
        setChapterId('');
        return;
      }
      const list = await fetchDbChapters(subjectId);
      if (!active) return;
      setChapters(list);
      setChapterId(list[0]?.id ?? '');

      const subj = subjects.find((s) => s.id === subjectId);
      if (subj?.mode === 'mcq_cq3') setCqFormat('cq3');
      else setCqFormat('cq4');
    }
    void loadChapters();
    return () => {
      active = false;
    };
  }, [subjectId, subjects]);

  const handleSaveMcq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subjectId || !chapterId) {
      setFeedback({ ok: false, msg: 'বিষয় এবং অধ্যায় নির্বাচন করো।' });
      return;
    }

    const cleanedStem = mcqStem ? cleanBanglaDisplayText(mcqStem) : undefined;
    const cleanedQuestion = cleanBanglaDisplayText(mcqQuestion);
    const cleanedOpts: [string, string, string, string] = [
      cleanBanglaDisplayText(optA),
      cleanBanglaDisplayText(optB),
      cleanBanglaDisplayText(optC),
      cleanBanglaDisplayText(optD),
    ];
    const cleanedExp = explanation
      ? cleanBanglaDisplayText(explanation)
      : undefined;

    const issues = lintMcqRecord({
      stem: cleanedStem,
      question: cleanedQuestion,
      options: cleanedOpts,
      explanation: cleanedExp,
    }).filter((i) => i.severity === 'error');

    if (issues.length > 0) {
      setFeedback({
        ok: false,
        msg: `লিন্টার এরর: ${issues.map((i) => i.message).join(' • ')}`,
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    const contentHash = await computeMcqContentHash({
      stem: cleanedStem,
      question: cleanedQuestion,
      options: cleanedOpts,
    });

    const boardTags = boardTag
      .split(/[;,]/)
      .map((t) => cleanBanglaDisplayText(t))
      .filter(Boolean);

    const { error } = await saveSingleMcq({
      subjectId,
      chapterId,
      stem: cleanedStem,
      question: cleanedQuestion,
      options: cleanedOpts,
      correctIndex: correctIdx,
      explanation: cleanedExp,
      boardTags,
      contentHash,
      status,
    });

    setSaving(false);
    if (error) {
      setFeedback({ ok: false, msg: error });
      return;
    }

    setFeedback({ ok: true, msg: '✓ MCQ সফলভাবে ডেটাবেজে সেভ হয়েছে!' });
    setMcqStem('');
    setMcqQuestion('');
    setOptA('');
    setOptB('');
    setOptC('');
    setOptD('');
    setExplanation('');
    onSaved();
  };

  const handleSaveCq = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subjectId || !chapterId) {
      setFeedback({ ok: false, msg: 'বিষয় এবং অধ্যায় নির্বাচন করো।' });
      return;
    }

    const cleanedStem = cleanBanglaDisplayText(cqStem);
    const parts: {
      a: { q: string; ans: string; marks: number };
      b: { q: string; ans: string; marks: number };
      c: { q: string; ans: string; marks: number };
      d?: { q: string; ans: string; marks: number };
    } = {
      a: {
        q: cleanBanglaDisplayText(qA),
        ans: cleanBanglaDisplayText(ansA),
        marks: cqFormat === 'cq3' ? 2 : 1,
      },
      b: {
        q: cleanBanglaDisplayText(qB),
        ans: cleanBanglaDisplayText(ansB),
        marks: cqFormat === 'cq3' ? 4 : 2,
      },
      c: {
        q: cleanBanglaDisplayText(qC),
        ans: cleanBanglaDisplayText(ansC),
        marks: cqFormat === 'cq3' ? 4 : 3,
      },
      ...(cqFormat === 'cq4'
        ? {
            d: {
              q: cleanBanglaDisplayText(qD),
              ans: cleanBanglaDisplayText(ansD),
              marks: 4,
            },
          }
        : {}),
    };

    const issues = lintCqRecord({
      cqFormat,
      stem: cleanedStem,
      parts,
    }).filter((i) => i.severity === 'error');

    if (issues.length > 0) {
      setFeedback({
        ok: false,
        msg: `লিন্টার এরর: ${issues.map((i) => i.message).join(' • ')}`,
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    const contentHash = await computeCqContentHash({
      stem: cleanedStem,
      parts,
    });

    const parsedYear = Number(cqYear);
    const { error } = await saveSingleCq({
      subjectId,
      chapterId,
      cqFormat,
      boardTag: boardTag ? cleanBanglaDisplayText(boardTag) : undefined,
      year: parsedYear >= 2000 && parsedYear <= 2100 ? parsedYear : null,
      stem: cleanedStem,
      parts,
      contentHash,
      status,
    });

    setSaving(false);
    if (error) {
      setFeedback({ ok: false, msg: error });
      return;
    }

    setFeedback({ ok: true, msg: '✓ সৃজনশীল (CQ) সফলভাবে সেভ হয়েছে!' });
    setCqStem('');
    setQA('');
    setAnsA('');
    setQB('');
    setAnsB('');
    setQC('');
    setAnsC('');
    setQD('');
    setAnsD('');
    onSaved();
  };

  return (
    <div className="admin-split-grid">
      {/* Left: Authoring Form */}
      <section className="ev-card cq-card" aria-label="প্রশ্ন এডিটর">
        <div className="cq-card-head">
          <h2 className="section-title">স্প্লিট-স্ক্রিন প্রশ্ন এডিটর</h2>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button
              type="button"
              className={`cq-chip${kind === 'mcq' ? ' is-active' : ''}`}
              onClick={() => {
                setKind('mcq');
                setFeedback(null);
              }}
            >
              MCQ
            </button>
            <button
              type="button"
              className={`cq-chip${kind === 'cq' ? ' is-active' : ''}`}
              onClick={() => {
                setKind('cq');
                setFeedback(null);
              }}
            >
              CQ (সৃজনশীল)
            </button>
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '8px',
          }}
        >
          <div className="admin-field-group">
            <label htmlFor="ed-subj" className="admin-label">
              বিষয়
            </label>
            <select
              id="ed-subj"
              className="admin-select"
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
            >
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title_bn}
                </option>
              ))}
            </select>
          </div>

          <div className="admin-field-group">
            <label htmlFor="ed-chap" className="admin-label">
              অধ্যায়
            </label>
            <select
              id="ed-chap"
              className="admin-select"
              value={chapterId}
              onChange={(e) => setChapterId(e.target.value)}
            >
              {chapters.length === 0 && <option value="">অধ্যায় নেই</option>}
              {chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  অধ্যায় {toBanglaDigits(c.chapter_no)}: {c.title_bn}
                </option>
              ))}
            </select>
          </div>

          <div className="admin-field-group">
            <label htmlFor="ed-status" className="admin-label">
              স্ট্যাটাস
            </label>
            <select
              id="ed-status"
              className="admin-select"
              value={status}
              onChange={(e) =>
                setStatus(e.target.value as 'published' | 'draft')
              }
            >
              <option value="published">Published</option>
              <option value="draft">Draft</option>
            </select>
          </div>
        </div>

        {kind === 'mcq' ? (
          <form className="cq-shell" onSubmit={(e) => void handleSaveMcq(e)}>
            <div className="admin-field-group">
              <label htmlFor="mcq-stem" className="admin-label">
                উদ্দীপক (ঐচ্ছিক — LaTeX `$...$` ও ম্যাট্রিক্স সাপোর্ট)
              </label>
              <textarea
                id="mcq-stem"
                rows={2}
                className="admin-textarea"
                value={mcqStem}
                onChange={(e) => setMcqStem(e.target.value)}
              />
            </div>

            <div className="admin-field-group">
              <label htmlFor="mcq-q" className="admin-label">
                প্রশ্ন *
              </label>
              <textarea
                id="mcq-q"
                rows={2}
                required
                className="admin-textarea"
                value={mcqQuestion}
                onChange={(e) => setMcqQuestion(e.target.value)}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <input
                type="text"
                required
                className="admin-input"
                placeholder="ক (অপশন A)"
                value={optA}
                onChange={(e) => setOptA(e.target.value)}
              />
              <input
                type="text"
                required
                className="admin-input"
                placeholder="খ (অপশন B)"
                value={optB}
                onChange={(e) => setOptB(e.target.value)}
              />
              <input
                type="text"
                required
                className="admin-input"
                placeholder="গ (অপশন C)"
                value={optC}
                onChange={(e) => setOptC(e.target.value)}
              />
              <input
                type="text"
                required
                className="admin-input"
                placeholder="ঘ (অপশন D)"
                value={optD}
                onChange={(e) => setOptD(e.target.value)}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <div className="admin-field-group">
                <label htmlFor="mcq-ans" className="admin-label">
                  সঠিক উত্তর
                </label>
                <select
                  id="mcq-ans"
                  className="admin-select"
                  value={correctIdx}
                  onChange={(e) =>
                    setCorrectIdx(Number(e.target.value) as 0 | 1 | 2 | 3)
                  }
                >
                  <option value={0}>ক (A)</option>
                  <option value={1}>খ (B)</option>
                  <option value={2}>গ (C)</option>
                  <option value={3}>ঘ (D)</option>
                </select>
              </div>
              <div className="admin-field-group">
                <label htmlFor="mcq-board" className="admin-label">
                  বোর্ড ট্যাগ (কমা দিয়ে একাধিক)
                </label>
                <input
                  id="mcq-board"
                  type="text"
                  className="admin-input"
                  placeholder="ঢা. বো. ২৪, রা. বো. ২৩"
                  value={boardTag}
                  onChange={(e) => setBoardTag(e.target.value)}
                />
              </div>
            </div>

            <div className="admin-field-group">
              <label htmlFor="mcq-exp" className="admin-label">
                ব্যাখ্যা (LaTeX সাপোর্ট)
              </label>
              <textarea
                id="mcq-exp"
                rows={2}
                className="admin-textarea"
                value={explanation}
                onChange={(e) => setExplanation(e.target.value)}
              />
            </div>

            <button type="submit" className="primary-btn" disabled={saving}>
              {saving ? 'সেভ হচ্ছে...' : 'MCQ সেভ করো'}
            </button>
          </form>
        ) : (
          <form className="cq-shell" onSubmit={(e) => void handleSaveCq(e)}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px' }}>
              <select
                className="admin-select"
                value={cqFormat}
                onChange={(e) => setCqFormat(e.target.value as 'cq4' | 'cq3')}
                aria-label="CQ ফরম্যাট"
              >
                <option value="cq4">৪ অংশ (১+২+৩+৪)</option>
                <option value="cq3">৩ অংশ (২+৪+৪)</option>
              </select>
              <input
                type="text"
                className="admin-input"
                placeholder="ঢাকা বোর্ড ২০২৪"
                value={boardTag}
                onChange={(e) => setBoardTag(e.target.value)}
              />
              <input
                type="number"
                className="admin-input"
                placeholder="সাল"
                value={cqYear}
                onChange={(e) => setCqYear(e.target.value)}
              />
            </div>

            <textarea
              rows={3}
              required
              className="admin-textarea"
              placeholder="উদ্দীপক (ম্যাট্রিক্স: [[1,2],[3,4]] বা LaTeX $...$) *"
              value={cqStem}
              onChange={(e) => setCqStem(e.target.value)}
            />

            <input
              type="text"
              required
              className="admin-input"
              placeholder="ক. প্রশ্ন *"
              value={qA}
              onChange={(e) => setQA(e.target.value)}
            />
            <textarea
              rows={2}
              required
              className="admin-textarea"
              placeholder="ক. উত্তর *"
              value={ansA}
              onChange={(e) => setAnsA(e.target.value)}
            />

            <input
              type="text"
              required
              className="admin-input"
              placeholder="খ. প্রশ্ন *"
              value={qB}
              onChange={(e) => setQB(e.target.value)}
            />
            <textarea
              rows={2}
              required
              className="admin-textarea"
              placeholder="খ. উত্তর *"
              value={ansB}
              onChange={(e) => setAnsB(e.target.value)}
            />

            <input
              type="text"
              required
              className="admin-input"
              placeholder="গ. প্রশ্ন *"
              value={qC}
              onChange={(e) => setQC(e.target.value)}
            />
            <textarea
              rows={2}
              required
              className="admin-textarea"
              placeholder="গ. উত্তর *"
              value={ansC}
              onChange={(e) => setAnsC(e.target.value)}
            />

            {cqFormat === 'cq4' && (
              <>
                <input
                  type="text"
                  required
                  className="admin-input"
                  placeholder="ঘ. প্রশ্ন *"
                  value={qD}
                  onChange={(e) => setQD(e.target.value)}
                />
                <textarea
                  rows={2}
                  required
                  className="admin-textarea"
                  placeholder="ঘ. উত্তর *"
                  value={ansD}
                  onChange={(e) => setAnsD(e.target.value)}
                />
              </>
            )}

            <button type="submit" className="primary-btn" disabled={saving}>
              {saving ? 'সেভ হচ্ছে...' : 'সৃজনশীল (CQ) সেভ করো'}
            </button>
          </form>
        )}

        {feedback && (
          <p
            style={{
              margin: 0,
              fontWeight: 700,
              fontSize: '0.86rem',
              color: feedback.ok ? 'var(--success)' : 'var(--danger)',
            }}
          >
            {feedback.msg}
          </p>
        )}
      </section>

      {/* Right: Live Student KaTeX Preview */}
      <section className="ev-card cq-card" aria-label="লাইভ প্রিভিউ">
        <span className="hub-kicker">লাইভ স্টুডেন্ট প্রিভিউ (KaTeX + ম্যাট্রিক্স)</span>
        {kind === 'mcq' ? (
          <div className="cq-shell">
            {mcqStem && (
              <div className="cq-stem-box">
                <MathContent text={mcqStem} />
              </div>
            )}
            <div style={{ fontWeight: 700, whiteSpace: 'pre-line' }}>
              <MathContent text={mcqQuestion || 'প্রশ্ন লিখলে এখানে লাইভ প্রিভিউ দেখাবে...'} />
            </div>
            {[optA, optB, optC, optD].map((opt, idx) => (
              <div
                key={idx}
                className={`mcq-option-btn${idx === correctIdx ? ' is-correct' : ''}`}
                style={{ cursor: 'default' }}
              >
                <span>
                  <strong>{['ক', 'খ', 'গ', 'ঘ'][idx]}. </strong>
                  <MathContent text={opt || '...'} />
                </span>
                {idx === correctIdx && (
                  <span style={{ color: 'var(--success)', fontWeight: 700 }}>
                    ✓ সঠিক
                  </span>
                )}
              </div>
            ))}
            {explanation && (
              <div className="cq-part-answer" style={{ borderRadius: '10px', borderTop: 'none' }}>
                <strong>ব্যাখ্যা: </strong>
                <MathContent text={explanation} />
              </div>
            )}
          </div>
        ) : (
          <div className="cq-shell">
            <div className="cq-stem-box">
              <MathContent
                text={cqStem || 'উদ্দীপক লিখলে এখানে ম্যাট্রিক্স/সমীকরণসহ প্রিভিউ দেখাবে...'}
              />
            </div>
            {[
              { lbl: 'ক', q: qA, ans: ansA, m: cqFormat === 'cq3' ? 2 : 1 },
              { lbl: 'খ', q: qB, ans: ansB, m: cqFormat === 'cq3' ? 4 : 2 },
              { lbl: 'গ', q: qC, ans: ansC, m: cqFormat === 'cq3' ? 4 : 3 },
              ...(cqFormat === 'cq4' ? [{ lbl: 'ঘ', q: qD, ans: ansD, m: 4 }] : []),
            ].map((p) => (
              <div key={p.lbl} className="cq-part-item" style={{ padding: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                  <strong>
                    {p.lbl}. <MathContent text={p.q || '...'} />
                  </strong>
                  <span className="cq-marks-pill">{toBanglaDigits(p.m)}</span>
                </div>
                {p.ans && (
                  <div style={{ marginTop: '6px', fontSize: '0.88rem', color: 'var(--text-secondary)', whiteSpace: 'pre-line' }}>
                    <MathContent text={p.ans} />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
