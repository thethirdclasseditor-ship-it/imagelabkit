import { useState } from 'react';
import {
  commitBulkMcqsRpc,
  type DbSubjectOption,
} from '@lib/adminClient';
import {
  parseUploadFileForDryRun,
  type DryRunImportReport,
} from '@lib/bulkImportParser';
import { toBanglaDigits } from '@lib/time';

interface AdminBulkImporterProps {
  subjects: readonly DbSubjectOption[];
  onCommitted: () => void;
}

export function AdminBulkImporter({
  subjects,
  onCommitted,
}: AdminBulkImporterProps) {
  const [subjectId, setSubjectId] = useState<string>(subjects[0]?.id ?? '');
  const [publishStatus, setPublishStatus] = useState<'draft' | 'published'>(
    'published',
  );
  const [parsing, setParsing] = useState<boolean>(false);
  const [committing, setCommitting] = useState<boolean>(false);
  const [sheetUsed, setSheetUsed] = useState<string>('');
  const [report, setReport] = useState<DryRunImportReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [commitResult, setCommitResult] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setParsing(true);
    setErrorMsg(null);
    setCommitResult(null);
    setReport(null);

    try {
      const { report: dryRun, sheetUsed: sheetName } =
        await parseUploadFileForDryRun(file);
      setReport(dryRun);
      setSheetUsed(sheetName);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'ফাইলটি পার্স করা যায়নি।',
      );
    } finally {
      setParsing(false);
    }
  };

  const handleCommitBatch = async () => {
    if (!report || report.cleanReady.length === 0 || !subjectId) return;
    setCommitting(true);
    setErrorMsg(null);
    setCommitResult(null);

    const res = await commitBulkMcqsRpc({
      subjectId,
      rows: report.cleanReady,
      status: publishStatus,
    });

    setCommitting(false);
    if (res.error) {
      setErrorMsg(res.error);
      return;
    }

    setCommitResult(
      `✓ সফল! নতুন যুক্ত হয়েছে: ${toBanglaDigits(
        res.inserted,
      )}টি MCQ • ডুপ্লিকেট মার্জ হয়েছে: ${toBanglaDigits(res.merged)}টি।`,
    );
    setReport(null);
    onCommitted();
  };

  return (
    <section className="ev-card cq-card" aria-label="Dry-Run বাল্ক ইম্পোর্টার">
      <div>
        <h2 className="section-title">Dry-Run Excel / CSV বাল্ক ইম্পোর্টার</h2>
        <p className="hub-desc">
          স্ট্যান্ডার্ড কলাম (<code>chapter_no, chapter_name, board_tag, stem, question, opt_a..d, correct_ans, explanation</code>) সহ <code>.xlsx</code> বা <code>.csv</code> আপলোড করো। ডেটাবেজে সেভ হওয়ার আগেই ৪-ধাপের বাংলা ডুপ্লিকেট ও বিজয় লিন্টার প্রিভিউ দেখাবে।
        </p>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: '10px',
        }}
      >
        <div className="admin-field-group">
          <label htmlFor="bulk-subject" className="admin-label">
            ১. টার্গেট বিষয়
          </label>
          <select
            id="bulk-subject"
            className="admin-select"
            value={subjectId}
            onChange={(e) => setSubjectId(e.target.value)}
          >
            {subjects.length === 0 && (
              <option value="">আগে subjects টেবিলে বিষয় যুক্ত করো</option>
            )}
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                [{s.level.toUpperCase()}] {s.title_bn}
              </option>
            ))}
          </select>
        </div>

        <div className="admin-field-group">
          <label htmlFor="bulk-status" className="admin-label">
            ২. পাবলিকেশন স্ট্যাটাস
          </label>
          <select
            id="bulk-status"
            className="admin-select"
            value={publishStatus}
            onChange={(e) =>
              setPublishStatus(e.target.value as 'draft' | 'published')
            }
          >
            <option value="published">Published (সরাসরি লাইভ)</option>
            <option value="draft">Draft (রিভিউয়ের জন্য)</option>
          </select>
        </div>

        <div className="admin-field-group">
          <label htmlFor="bulk-file" className="admin-label">
            ৩. Excel (.xlsx) / CSV ফাইল
          </label>
          <input
            id="bulk-file"
            type="file"
            accept=".xlsx,.csv,.tsv"
            className="admin-input"
            onChange={(e) => void handleFileChange(e)}
            disabled={parsing || committing}
          />
        </div>
      </div>

      {parsing && (
        <div className="empty-state-card">
          ৪-ধাপের বাংলা ইউনিকোড, SHA-256 ও বিজয় যাচাই চলছে...
        </div>
      )}

      {errorMsg && (
        <div
          className="ev-card"
          style={{
            padding: '10px 12px',
            borderColor: 'var(--danger)',
            color: 'var(--danger)',
            fontWeight: 600,
            fontSize: '0.86rem',
          }}
        >
          {errorMsg}
        </div>
      )}

      {commitResult && (
        <div
          className="ev-card"
          style={{
            padding: '10px 12px',
            borderColor: 'var(--success)',
            background: 'var(--success-soft)',
            color: 'var(--success)',
            fontWeight: 700,
            fontSize: '0.88rem',
          }}
        >
          {commitResult}
        </div>
      )}

      {report && (
        <div className="cq-shell">
          <div className="metric-grid">
            <div className="ev-card metric-tile">
              <span className="metric-label">আপলোডের জন্য প্রস্তুত ({sheetUsed})</span>
              <span className="metric-value" style={{ color: 'var(--success)' }}>
                {toBanglaDigits(report.cleanReady.length)}
              </span>
            </div>
            <div className="ev-card metric-tile">
              <span className="metric-label">ফাইলে অটো-মার্জ ডুপ্লিকেট</span>
              <span className="metric-value" style={{ color: 'var(--accent-primary)' }}>
                {toBanglaDigits(report.exactDuplicatesInFile)}
              </span>
            </div>
            <div className="ev-card metric-tile">
              <span className="metric-label">ফাজি নিয়ার-ডুপ্লিকেট সতর্কতা</span>
              <span className="metric-value" style={{ color: 'var(--warning)' }}>
                {toBanglaDigits(report.fuzzyWarnings.length)}
              </span>
            </div>
            <div className="ev-card metric-tile">
              <span className="metric-label">ব্লকড এরর (বিজয়/স্কিমা)</span>
              <span className="metric-value" style={{ color: 'var(--danger)' }}>
                {toBanglaDigits(report.rejected.length)}
              </span>
            </div>
          </div>

          {report.rejected.length > 0 && (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>রো নং</th>
                    <th>প্রশ্ন প্রিভিউ</th>
                    <th>বাতিলের কারণ</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rejected.slice(0, 25).map((item) => (
                    <tr key={item.rowNumber}>
                      <td>#{toBanglaDigits(item.rowNumber)}</td>
                      <td>{item.questionPreview}</td>
                      <td style={{ color: 'var(--danger)' }}>
                        {item.reasons.join(' • ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {report.fuzzyWarnings.length > 0 && (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>মিল (%)</th>
                    <th>প্রথম প্রশ্ন</th>
                    <th>দ্বিতীয় প্রশ্ন</th>
                  </tr>
                </thead>
                <tbody>
                  {report.fuzzyWarnings.slice(0, 15).map((w, idx) => (
                    <tr key={idx}>
                      <td>
                        <span className="status-pill is-warn">
                          {toBanglaDigits(Math.round(w.similarity * 100))}%
                        </span>
                      </td>
                      <td>
                        #{toBanglaDigits(w.rowA)}: {w.questionA}
                      </td>
                      <td>
                        #{toBanglaDigits(w.rowB)}: {w.questionB}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="hub-actions-row" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="primary-btn"
              disabled={
                committing || report.cleanReady.length === 0 || !subjectId
              }
              onClick={() => void handleCommitBatch()}
            >
              {committing
                ? 'ডেটাবেজে আপলোড হচ্ছে...'
                : `নির্ভুল ${toBanglaDigits(report.cleanReady.length)}টি MCQ ডেটাবেজে সেভ করো`}
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => setReport(null)}
            >
              বাতিল করো
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
