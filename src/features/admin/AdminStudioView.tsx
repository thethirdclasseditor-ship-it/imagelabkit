import { useCallback, useEffect, useState } from 'react';
import {
  fetchAdminSummary,
  fetchDbSubjects,
  fetchErrorReports,
  fetchFeatureFlags,
  fetchMyStaffRole,
  fetchPsychometricFlags,
  fetchRecentAuditLogs,
  updateErrorReportStatus,
  upsertFeatureFlag,
  type AdminDashboardSummary,
  type AuditLogRow,
  type DbSubjectOption,
  type ErrorReportRow,
  type FeatureFlagRow,
  type PsychometricFlagRow,
  type StaffRole,
} from '@lib/adminClient';
import { toBanglaDigits } from '@lib/time';
import { AdminBulkImporter } from './AdminBulkImporter';
import { AdminQuestionEditor } from './AdminQuestionEditor';

type AdminTab =
  | 'overview'
  | 'importer'
  | 'editor'
  | 'reports'
  | 'flags'
  | 'audit';

export function AdminStudioView() {
  const [checkingAuth, setCheckingAuth] = useState<boolean>(true);
  const [configured, setConfigured] = useState<boolean>(true);
  const [staffRole, setStaffRole] = useState<StaffRole | null>(null);
  const [staffEmail, setStaffEmail] = useState<string | null>(null);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [summary, setSummary] = useState<AdminDashboardSummary | null>(null);
  const [subjects, setSubjects] = useState<DbSubjectOption[]>([]);
  const [psychoFlags, setPsychoFlags] = useState<PsychometricFlagRow[]>([]);
  const [reports, setReports] = useState<ErrorReportRow[]>([]);
  const [featureFlags, setFeatureFlags] = useState<FeatureFlagRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

  // Feature Flag Editor State
  const [flagKey, setFlagKey] = useState<string>('featured_exam_countdown');
  const [flagDesc, setFlagDesc] = useState<string>('Homepage exam countdown capsule');
  const [flagJson, setFlagJson] = useState<string>(
    '{"labelBn": "HSC 2027 বোর্ড পরীক্ষা", "isoDate": "2027-06-26"}',
  );
  const [flagNotice, setFlagNotice] = useState<string | null>(null);

  const loadOperationalData = useCallback(async (role: StaffRole) => {
    const [sum, subjs, reps, flags] = await Promise.all([
      fetchAdminSummary(),
      fetchDbSubjects(),
      fetchErrorReports(),
      fetchFeatureFlags(),
    ]);
    setSummary(sum);
    setSubjects(subjs);
    setReports(reps);
    setFeatureFlags(flags);

    if (role === 'admin' || role === 'content_editor') {
      const psycho = await fetchPsychometricFlags(30);
      setPsychoFlags(psycho);
    }
    if (role === 'admin') {
      const logs = await fetchRecentAuditLogs();
      setAuditLogs(logs);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function boot() {
      setCheckingAuth(true);
      const auth = await fetchMyStaffRole();
      if (!active) return;
      setConfigured(auth.configured);
      setStaffRole(auth.role);
      setStaffEmail(auth.email);
      if (auth.role) {
        await loadOperationalData(auth.role);
      }
      if (active) setCheckingAuth(false);
    }
    void boot();
    return () => {
      active = false;
    };
  }, [loadOperationalData]);

  const handleResolveReport = async (
    id: string,
    nextStatus: 'resolved' | 'dismissed',
  ) => {
    const { error } = await updateErrorReportStatus(id, nextStatus);
    if (!error) {
      setReports((prev) =>
        prev.map((r) => (r.id === id ? { ...r, status: nextStatus } : r)),
      );
    }
  };

  const handleSaveFeatureFlag = async (e: React.FormEvent) => {
    e.preventDefault();
    setFlagNotice(null);
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(flagJson) as Record<string, unknown>;
    } catch {
      setFlagNotice('ভ্যালিড JSON ফরম্যাট দাও।');
      return;
    }

    const { error } = await upsertFeatureFlag(flagKey, parsed, flagDesc);
    if (error) {
      setFlagNotice(`ত্রুটি: ${error}`);
      return;
    }
    setFlagNotice('✓ ফিচার ফ্ল্যাগ আপডেট হয়েছে!');
    const updated = await fetchFeatureFlags();
    setFeatureFlags(updated);
  };

  if (checkingAuth) {
    return (
      <div className="ev-card empty-state-card">
        RBAC অ্যাডমিন অনুমতি যাচাই হচ্ছে...
      </div>
    );
  }

  if (!configured) {
    return (
      <section className="ev-card not-found-wrap">
        <h1 className="hub-title">Supabase কনফিগার করা হয়নি</h1>
        <p className="hub-desc" style={{ marginBottom: '16px' }}>
          RBAC অ্যাডমিন স্টুডিও চালু করতে <code>.env</code>-এ <code>PUBLIC_SUPABASE_URL</code> ও <code>PUBLIC_SUPABASE_ANON_KEY</code> সেট করে Supabase মাইগ্রেশন রান করো।
        </p>
        <a href="/" className="primary-btn">
          হোমপেজে ফেরো
        </a>
      </section>
    );
  }

  // Zero Client PINs: unauthorized visitors see a strict RBAC denial
  if (!staffRole) {
    return (
      <section className="ev-card not-found-wrap">
        <span className="status-pill is-err" style={{ marginBottom: '10px' }}>
          RBAC ACCESS DENIED (403)
        </span>
        <h1 className="hub-title">অ্যাডমিন অনুমতি প্রয়োজন</h1>
        <p className="hub-desc" style={{ marginBottom: '18px' }}>
          {staffEmail
            ? `তুমি "${staffEmail}" হিসেবে লগইন আছ, কিন্তু তোমার অ্যাকাউন্টে admin/editor রোল যুক্ত নেই।`
            : 'অ্যাডমিন স্টুডিওতে প্রবেশ করতে আগে তোমার অনুমোদিত স্টাফ অ্যাকাউন্ট দিয়ে সাইন-ইন করো।'}
        </p>
        <div className="hub-actions-row" style={{ justifyContent: 'center' }}>
          <a href="/settings" className="primary-btn">
            অ্যাকাউন্ট / লগইন পেজ
          </a>
          <a href="/" className="secondary-btn">
            হোমপেজ
          </a>
        </div>
      </section>
    );
  }

  const canEditContent = staffRole === 'admin' || staffRole === 'content_editor';
  const isAdmin = staffRole === 'admin';

  return (
    <div className="cq-shell">
      <section className="hub-hero">
        <div className="cq-card-head">
          <div>
            <span className="hub-kicker">
              HARDENED RBAC STUDIO • ROLE: {staffRole.toUpperCase()}
            </span>
            <h1 className="hub-title">কন্টেন্ট ও অপারেশনস স্টুডিও</h1>
          </div>
          <span className="status-pill is-ok">{staffEmail ?? 'Verified Staff'}</span>
        </div>

        {summary && (
          <div className="metric-grid" style={{ marginTop: '14px' }}>
            <div className="ev-card metric-tile">
              <span className="metric-label">Published MCQ</span>
              <span className="metric-value">
                {toBanglaDigits(summary.published_mcqs)}
              </span>
            </div>
            <div className="ev-card metric-tile">
              <span className="metric-label">Draft / Review MCQ</span>
              <span className="metric-value">
                {toBanglaDigits(summary.draft_mcqs)}
              </span>
            </div>
            <div className="ev-card metric-tile">
              <span className="metric-label">Published CQ</span>
              <span className="metric-value">
                {toBanglaDigits(summary.published_cqs)}
              </span>
            </div>
            <div className="ev-card metric-tile">
              <span className="metric-label">Open Error Reports</span>
              <span
                className="metric-value"
                style={{
                  color:
                    summary.open_reports > 0
                      ? 'var(--danger)'
                      : 'var(--success)',
                }}
              >
                {toBanglaDigits(summary.open_reports)}
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Admin Navigation Tabs */}
      <div className="segmented-scroll" role="tablist" aria-label="অ্যাডমিন সেকশন">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'overview'}
          className={`chip-btn${tab === 'overview' ? ' is-active' : ''}`}
          onClick={() => setTab('overview')}
        >
          সাইকোমেট্রিক্স ও স্বাস্থ্য
        </button>
        {canEditContent && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'importer'}
            className={`chip-btn${tab === 'importer' ? ' is-active' : ''}`}
            onClick={() => setTab('importer')}
          >
            বাল্ক ইম্পোর্টার
          </button>
        )}
        {canEditContent && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'editor'}
            className={`chip-btn${tab === 'editor' ? ' is-active' : ''}`}
            onClick={() => setTab('editor')}
          >
            MCQ / CQ এডিটর
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'reports'}
          className={`chip-btn${tab === 'reports' ? ' is-active' : ''}`}
          onClick={() => setTab('reports')}
        >
          ভুল রিপোর্ট ({toBanglaDigits(reports.filter((r) => r.status === 'open').length)})
        </button>
        {isAdmin && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'flags'}
            className={`chip-btn${tab === 'flags' ? ' is-active' : ''}`}
            onClick={() => setTab('flags')}
          >
            ফিচার ফ্ল্যাগস
          </button>
        )}
        {isAdmin && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'audit'}
            className={`chip-btn${tab === 'audit' ? ' is-active' : ''}`}
            onClick={() => setTab('audit')}
          >
            অডিট লগস
          </button>
        )}
      </div>

      {/* Tab 1: Psychometric Question-Health Diagnostics */}
      {tab === 'overview' && (
        <section className="ev-card cq-card">
          <div className="section-header-row">
            <h2 className="section-title">
              সাইকোমেট্রিক অ্যানালাইসিস (সম্ভাব্য ভুল উত্তর কী ফ্ল্যাগ: p &lt; 0.15)
            </h2>
            <span className="section-meta">ন্যূনতম ৩০ উত্তর</span>
          </div>
          <p className="hub-desc">
            যেসব MCQ-তে কমপক্ষে ৩০ জন শিক্ষার্থী চেষ্টা করেও ১৫%-এর কম সঠিক উত্তর দিয়েছে, সেগুলো এখানে অটো-ফ্ল্যাগ হয়—যাতে ভুল উত্তর কী দ্রুত সংশোধন করা যায়।
          </p>

          {psychoFlags.length === 0 ? (
            <div className="empty-state-card">
              বর্তমানে কোনো সন্দেহজনক উত্তর কী ফ্ল্যাগ হয়নি ✓
            </div>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>বিষয় / অধ্যায়</th>
                    <th>প্রশ্ন প্রিভিউ</th>
                    <th>সঠিক / মোট</th>
                    <th>p-value</th>
                  </tr>
                </thead>
                <tbody>
                  {psychoFlags.map((row) => (
                    <tr key={row.question_id}>
                      <td>
                        {row.subject_slug} • চ্যা.{toBanglaDigits(row.chapter_no)}
                      </td>
                      <td>{row.question_preview}</td>
                      <td>
                        {toBanglaDigits(row.correct_count)}/
                        {toBanglaDigits(row.attempt_count)}
                      </td>
                      <td>
                        <span className="status-pill is-err">
                          {row.p_value}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Tab 2: Bulk Importer */}
      {tab === 'importer' && canEditContent && (
        <AdminBulkImporter
          subjects={subjects}
          onCommitted={() => void loadOperationalData(staffRole)}
        />
      )}

      {/* Tab 3: Split-Screen Editor */}
      {tab === 'editor' && canEditContent && (
        <AdminQuestionEditor
          subjects={subjects}
          onSaved={() => void loadOperationalData(staffRole)}
        />
      )}

      {/* Tab 4: Student Error Report Triage Queue */}
      {tab === 'reports' && (
        <section className="ev-card cq-card">
          <h2 className="section-title">শিক্ষার্থীদের ভুল রিপোর্ট কিউ</h2>
          {reports.length === 0 ? (
            <div className="empty-state-card">কোনো ভুল রিপোর্ট জমা পড়েনি।</div>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>ধরন ও আইডি</th>
                    <th>কারণ ও নোট</th>
                    <th>স্ট্যাটাস</th>
                    <th>অ্যাকশন</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.map((rep) => (
                    <tr key={rep.id}>
                      <td>
                        <strong>{rep.question_type.toUpperCase()}</strong>
                        <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                          {rep.question_id.slice(0, 8)}...
                        </div>
                      </td>
                      <td>
                        <div>
                          <strong>{rep.reason}</strong>
                        </div>
                        {rep.note && (
                          <div style={{ color: 'var(--text-secondary)' }}>
                            {rep.note}
                          </div>
                        )}
                      </td>
                      <td>
                        <span
                          className={`status-pill ${
                            rep.status === 'open'
                              ? 'is-warn'
                              : rep.status === 'resolved'
                                ? 'is-ok'
                                : 'is-info'
                          }`}
                        >
                          {rep.status}
                        </span>
                      </td>
                      <td>
                        {rep.status === 'open' && (
                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="cq-rate-btn is-mastered"
                              onClick={() =>
                                void handleResolveReport(rep.id, 'resolved')
                              }
                            >
                              সমাধান ✓
                            </button>
                            <button
                              type="button"
                              className="cq-rate-btn"
                              onClick={() =>
                                void handleResolveReport(rep.id, 'dismissed')
                              }
                            >
                              বাতিল
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Tab 5: Live Site Feature Flags */}
      {tab === 'flags' && isAdmin && (
        <section className="ev-card cq-card">
          <h2 className="section-title">ডায়নামিক সাইট ফিচার ফ্ল্যাগস</h2>
          <form
            className="cq-shell"
            onSubmit={(e) => void handleSaveFeatureFlag(e)}
          >
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <input
                type="text"
                required
                className="admin-input"
                placeholder="flag_key"
                value={flagKey}
                onChange={(e) => setFlagKey(e.target.value)}
              />
              <input
                type="text"
                className="admin-input"
                placeholder="সংক্ষিপ্ত বিবরণ"
                value={flagDesc}
                onChange={(e) => setFlagDesc(e.target.value)}
              />
            </div>
            <textarea
              rows={3}
              required
              className="admin-textarea"
              value={flagJson}
              onChange={(e) => setFlagJson(e.target.value)}
              style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
            />
            <button type="submit" className="primary-btn">
              ফিচার ফ্ল্যাগ সেভ করো
            </button>
            {flagNotice && (
              <p style={{ margin: 0, fontWeight: 700, fontSize: '0.86rem' }}>
                {flagNotice}
              </p>
            )}
          </form>

          {featureFlags.length > 0 && (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>JSON Value</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {featureFlags.map((f) => (
                    <tr key={f.key}>
                      <td>
                        <code>{f.key}</code>
                      </td>
                      <td>
                        <code>{JSON.stringify(f.value)}</code>
                      </td>
                      <td>{f.updated_at.slice(0, 10)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Tab 6: Immutable Postgres Audit Logs */}
      {tab === 'audit' && isAdmin && (
        <section className="ev-card cq-card">
          <h2 className="section-title">অটোমেটিক কন্টেন্ট ও রোল অডিট লগস</h2>
          {auditLogs.length === 0 ? (
            <div className="empty-state-card">এখনো কোনো অডিট এন্ট্রি নেই।</div>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>সময়</th>
                    <th>টেবিল</th>
                    <th>অ্যাকশন</th>
                    <th>রেকর্ড আইডি</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td>{log.created_at.replace('T', ' ').slice(0, 16)}</td>
                      <td>
                        <code>{log.table_name}</code>
                      </td>
                      <td>
                        <span
                          className={`status-pill ${
                            log.action === 'DELETE'
                              ? 'is-err'
                              : log.action === 'UPDATE'
                                ? 'is-warn'
                                : 'is-ok'
                          }`}
                        >
                          {log.action}
                        </span>
                      </td>
                      <td>
                        <code>{log.record_id?.slice(0, 12) ?? '—'}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
