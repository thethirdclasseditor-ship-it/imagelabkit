import { useEffect, useMemo, useState } from 'react';
import { STARTER_SUBJECTS } from '@/data/catalogMeta';
import {
  createDoubtPost,
  listDoubts,
  type DoubtRecord,
} from '@lib/doubtsClient';
import { getSupabaseClient } from '@lib/supabase';
import { toBanglaDigits } from '@lib/time';
import type { ExamLevel } from '@stores/appStore';

interface DoubtForumListProps {
  initialDoubts?: DoubtRecord[];
}

const LEVEL_FILTERS: readonly { id: ExamLevel | 'all'; labelBn: string }[] = [
  { id: 'all', labelBn: 'সকল স্তর' },
  { id: 'hsc', labelBn: 'HSC' },
  { id: 'ssc', labelBn: 'SSC' },
  { id: 'admission', labelBn: 'ভর্তি পরীক্ষা' },
  { id: 'bcs', labelBn: 'BCS ও জব' },
];

function formatRelativeDateBn(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const diffMin = Math.max(1, Math.floor((Date.now() - ms) / 60_000));
  if (diffMin < 60) return `${toBanglaDigits(diffMin)} মিনিট আগে`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${toBanglaDigits(diffHr)} ঘণ্টা আগে`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${toBanglaDigits(diffDay)} দিন আগে`;
  return iso.slice(0, 10);
}

export function DoubtForumList({ initialDoubts = [] }: DoubtForumListProps) {
  const [doubts, setDoubts] = useState<DoubtRecord[]>(initialDoubts);
  const [loading, setLoading] = useState<boolean>(initialDoubts.length === 0);
  const [configured, setConfigured] = useState<boolean>(true);
  const [isSignedIn, setIsSignedIn] = useState<boolean>(false);

  // Filters
  const [levelFilter, setLevelFilter] = useState<ExamLevel | 'all'>('all');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Composer State
  const [showComposer, setShowComposer] = useState<boolean>(false);
  const [postLevel, setPostLevel] = useState<ExamLevel>('hsc');
  const [postSubjectSlug, setPostSubjectSlug] = useState<string>(
    STARTER_SUBJECTS[0]?.slug ?? 'bangla-1st-paper',
  );
  const [postChapterNo, setPostChapterNo] = useState<string>('');
  const [postRefType, setPostRefType] = useState<'none' | 'mcq' | 'cq'>('none');
  const [postRefId, setPostRefId] = useState<string>('');
  const [postTitle, setPostTitle] = useState<string>('');
  const [postBody, setPostBody] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const supabase = getSupabaseClient();
    if (supabase) {
      void supabase.auth.getSession().then(({ data }) => {
        if (active) setIsSignedIn(Boolean(data.session));
      });
    }
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      const res = await listDoubts({
        examLevel: levelFilter,
        subjectSlug: subjectFilter,
        limit: 40,
      });
      if (!active) return;
      setConfigured(res.configured);
      setDoubts(res.items);
      setLoading(false);
    }
    void load();
    return () => {
      active = false;
    };
  }, [levelFilter, subjectFilter]);

  const subjectsForFilter = useMemo(() => {
    if (levelFilter === 'all') return STARTER_SUBJECTS;
    return STARTER_SUBJECTS.filter((s) => s.level === levelFilter);
  }, [levelFilter]);

  const subjectsForComposer = useMemo(
    () => STARTER_SUBJECTS.filter((s) => s.level === postLevel),
    [postLevel],
  );

  // Sync subject dropdown whenever composer level changes
  useEffect(() => {
    const exists = subjectsForComposer.some((s) => s.slug === postSubjectSlug);
    if (!exists && subjectsForComposer[0]) {
      setPostSubjectSlug(subjectsForComposer[0].slug);
    }
  }, [subjectsForComposer, postSubjectSlug]);

  const visibleDoubts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return doubts;
    return doubts.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.body.toLowerCase().includes(q) ||
        d.subject_title_bn.toLowerCase().includes(q),
    );
  }, [doubts, searchQuery]);

  const handleSubmitDoubt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (postTitle.trim().length < 8) {
      setFormError('শিরোনাম কমপক্ষে ৮ অক্ষরের হতে হবে।');
      return;
    }
    if (postBody.trim().length < 10) {
      setFormError('সমস্যার বিবরণ কমপক্ষে ১০ অক্ষরের লিখো।');
      return;
    }

    const subj = subjectsForComposer.find((s) => s.slug === postSubjectSlug);
    if (!subj) return;

    setSubmitting(true);
    setFormError(null);

    const parsedCh = postChapterNo ? Number(postChapterNo) : null;
    const { created, error } = await createDoubtPost({
      examLevel: postLevel,
      subjectSlug: subj.slug,
      subjectTitleBn: subj.titleBn,
      chapterNo: parsedCh && parsedCh > 0 ? parsedCh : null,
      refQuestionType: postRefType === 'none' ? null : postRefType,
      refQuestionId: postRefType === 'none' ? null : postRefId,
      title: postTitle,
      body: postBody,
    });

    setSubmitting(false);
    if (error || !created) {
      setFormError(error ?? 'প্রশ্ন পোস্ট করা যায়নি।');
      return;
    }

    setDoubts((prev) => [created, ...prev]);
    setPostTitle('');
    setPostBody('');
    setPostChapterNo('');
    setPostRefId('');
    setPostRefType('none');
    setShowComposer(false);
  };

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <span className="hub-kicker">একাডেমিক কমিউনিটি Q&amp;A</span>
        <h1 className="hub-title">ডাউট সল্ভ ফোরাম</h1>
        <p className="hub-desc">
          যেকোনো কঠিন MCQ, সৃজনশীল বা গাণিতিক সমস্যা (LaTeX সাপোর্টসহ) এখানে জিজ্ঞেস করো এবং যাচাইকৃত সমাধান পাও।
        </p>

        <div className="hub-actions-row">
          <button
            type="button"
            className="primary-btn"
            onClick={() => setShowComposer((v) => !v)}
          >
            {showComposer ? 'ফর্ম বন্ধ করো' : '+ নতুন ডাউট পোস্ট করো'}
          </button>
          <span className="subject-pill">
            মোট প্রশ্ন: {toBanglaDigits(visibleDoubts.length)}
          </span>
        </div>
      </section>

      {/* Ask a Doubt Composer */}
      {showComposer && (
        <form
          className="ev-card cq-card"
          onSubmit={(e) => void handleSubmitDoubt(e)}
        >
          <h2 className="section-title">নতুন একাডেমিক প্রশ্ন লেখো</h2>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: '10px',
            }}
          >
            <div>
              <label
                htmlFor="doubt-level"
                style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
              >
                পরীক্ষার স্তর
              </label>
              <select
                id="doubt-level"
                className="search-input"
                style={{ paddingLeft: '12px' }}
                value={postLevel}
                onChange={(e) => setPostLevel(e.target.value as ExamLevel)}
              >
                <option value="hsc">HSC</option>
                <option value="ssc">SSC</option>
                <option value="admission">ভর্তি পরীক্ষা</option>
                <option value="bcs">BCS ও জব</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="doubt-subject"
                style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
              >
                বিষয়
              </label>
              <select
                id="doubt-subject"
                className="search-input"
                style={{ paddingLeft: '12px' }}
                value={postSubjectSlug}
                onChange={(e) => setPostSubjectSlug(e.target.value)}
              >
                {subjectsForComposer.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.titleBn}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="doubt-chapter"
                style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
              >
                অধ্যায় নং (ঐচ্ছিক)
              </label>
              <input
                id="doubt-chapter"
                type="number"
                min={1}
                max={30}
                className="search-input"
                style={{ paddingLeft: '12px' }}
                value={postChapterNo}
                onChange={(e) => setPostChapterNo(e.target.value)}
                placeholder="যেমন: 3"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="doubt-title"
              style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              প্রশ্নের শিরোনাম
            </label>
            <input
              id="doubt-title"
              type="text"
              required
              minLength={8}
              maxLength={160}
              className="search-input"
              style={{ paddingLeft: '12px' }}
              value={postTitle}
              onChange={(e) => setPostTitle(e.target.value)}
              placeholder="যেমন: ম্যাট্রিক্সের বিপরীত ম্যাট্রিক্স নির্ণয়ের সময় সহগুণক চিহ্ন কীভাবে বসে?"
            />
          </div>

          <div>
            <label
              htmlFor="doubt-body"
              style={{ display: 'block', marginBottom: '4px', fontSize: '0.84rem', fontWeight: 700 }}
            >
              বিস্তারিত বিবরণ (ম্যাথের জন্য $x^2 + y^2 = r^2$ ও **বোল্ড** ব্যবহার করা যাবে)
            </label>
            <textarea
              id="doubt-body"
              rows={4}
              required
              minLength={10}
              maxLength={3000}
              className="search-input"
              style={{ height: 'auto', padding: '10px 12px' }}
              value={postBody}
              onChange={(e) => setPostBody(e.target.value)}
              placeholder="তোমার সমস্যার কোন ধাপে আটকে গেছ তা পরিষ্কারভাবে লেখো..."
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: '10px',
            }}
          >
            <div>
              <label
                htmlFor="doubt-ref-type"
                style={{ display: 'block', marginBottom: '4px', fontSize: '0.82rem', fontWeight: 700 }}
              >
                নির্দিষ্ট প্রশ্ন রেফারেন্স (ঐচ্ছিক)
              </label>
              <select
                id="doubt-ref-type"
                className="search-input"
                style={{ paddingLeft: '12px' }}
                value={postRefType}
                onChange={(e) =>
                  setPostRefType(e.target.value as 'none' | 'mcq' | 'cq')
                }
              >
                <option value="none">কোনোটিই না</option>
                <option value="mcq">MCQ আইডি যুক্ত করো</option>
                <option value="cq">CQ আইডি যুক্ত করো</option>
              </select>
            </div>

            {postRefType !== 'none' && (
              <div>
                <label
                  htmlFor="doubt-ref-id"
                  style={{ display: 'block', marginBottom: '4px', fontSize: '0.82rem', fontWeight: 700 }}
                >
                  প্রশ্ন আইডি
                </label>
                <input
                  id="doubt-ref-id"
                  type="text"
                  className="search-input"
                  style={{ paddingLeft: '12px' }}
                  value={postRefId}
                  onChange={(e) => setPostRefId(e.target.value)}
                  placeholder="যেমন: FBI-0117"
                  maxLength={60}
                />
              </div>
            )}
          </div>

          {formError && (
            <p style={{ margin: 0, color: 'var(--danger)', fontSize: '0.86rem', fontWeight: 600 }}>
              {formError}
            </p>
          )}

          {!isSignedIn && (
            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.82rem' }}>
              নোট: প্রশ্ন পোস্ট করতে সাইন-ইন করা থাকতে হবে।
            </p>
          )}

          <button
            type="submit"
            className="primary-btn"
            disabled={submitting || !isSignedIn}
          >
            {submitting ? 'পোস্ট হচ্ছে...' : 'প্রশ্ন প্রকাশ করো'}
          </button>
        </form>
      )}

      {/* Filters Toolbar */}
      <section className="catalog-toolbar" aria-label="ডাউট ফিল্টার">
        <div className="segmented-scroll" role="tablist">
          {LEVEL_FILTERS.map((lvl) => (
            <button
              key={lvl.id}
              type="button"
              role="tab"
              aria-selected={levelFilter === lvl.id}
              className={`chip-btn${levelFilter === lvl.id ? ' is-active' : ''}`}
              onClick={() => {
                setLevelFilter(lvl.id);
                setSubjectFilter('all');
              }}
            >
              {lvl.labelBn}
            </button>
          ))}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: '8px',
          }}
        >
          <select
            className="search-input"
            style={{ paddingLeft: '12px' }}
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            aria-label="বিষয় ফিল্টার"
          >
            <option value="all">সকল বিষয়</option>
            {subjectsForFilter.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.titleBn}
              </option>
            ))}
          </select>

          <input
            type="search"
            className="search-input"
            style={{ paddingLeft: '12px' }}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="প্রশ্ন বা টপিক দিয়ে খুঁজো..."
            aria-label="ডাউট খুঁজো"
          />
        </div>
      </section>

      {/* Doubts Feed */}
      {loading ? (
        <div className="ev-card empty-state-card">ডাউট ফোরাম লোড হচ্ছে...</div>
      ) : !configured ? (
        <div className="ev-card empty-state-card">
          লাইভ ডাউট ফোরাম সক্রিয় করতে <code>.env</code>-এ Supabase URL/Key ও <code>202611290004_battle_and_doubts.sql</code> মাইগ্রেশন যুক্ত করো।
        </div>
      ) : visibleDoubts.length === 0 ? (
        <div className="ev-card empty-state-card">
          এখনো কোনো প্রশ্ন পোস্ট করা হয়নি। প্রথম একাডেমিক প্রশ্নটি তুমিই জিজ্ঞেস করো!
        </div>
      ) : (
        <div className="cq-shell">
          {visibleDoubts.map((doubt) => (
            <article key={doubt.id} className="ev-card ev-card-interactive doubt-card">
              <div className="cq-card-head">
                <div className="cq-card-id-group">
                  <span className="cq-num-pill">{doubt.subject_title_bn}</span>
                  {doubt.chapter_no && (
                    <span className="cq-board-pill">
                      অধ্যায় {toBanglaDigits(doubt.chapter_no)}
                    </span>
                  )}
                  {doubt.resolved_answer_id && (
                    <span className="verified-badge">✓ সমাধানকৃত</span>
                  )}
                </div>
                <span className="section-meta">
                  {formatRelativeDateBn(doubt.created_at)}
                </span>
              </div>

              <a href={`/doubts/${doubt.id}`} className="doubt-title-link">
                {doubt.title}
              </a>

              <p
                style={{
                  margin: 0,
                  fontSize: '0.86rem',
                  color: 'var(--text-secondary)',
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {doubt.body}
              </p>

              <div className="cq-card-head" style={{ marginTop: '2px' }}>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  জিজ্ঞাসাকারী: <strong>{doubt.author_name}</strong>
                </span>
                <div style={{ display: 'flex', gap: '10px', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                  <span>▲ {toBanglaDigits(doubt.upvote_count)}</span>
                  <span>💬 {toBanglaDigits(doubt.answer_count)} উত্তর</span>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
