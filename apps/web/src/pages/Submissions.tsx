// Submissions page — faculty grading queue per assignment; students see
// their own submission statuses and feedback (spec 5.12).

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { patch } from '../api/client';
import type { Assignment, Submission } from '../api/types';
import {
  ErrorBanner,
  LoadingBar,
  Modal,
  PageHeader,
  Pagination,
  StatusBadge,
  TableCard,
  errorMessage,
} from '../components/ui';

export function SubmissionsPage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [gradeTarget, setGradeTarget] = useState<Submission | null>(null);
  const [marks, setMarks] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);

  const isStudent = user?.role === 'student';
  const assignments = useResource<Assignment>(
    '/api/v1/learning/assignments',
    { enabled: !isStudent }
  );

  const [assignmentFilter, setAssignmentFilter] = useState<string | undefined>(undefined);
  const submissions = useResource<Submission>(
    '/api/v1/learning/submissions',
    { enabled: true, filters: isStudent ? {} : { assignmentId: assignmentFilter } }
  );

  async function handleGrade(returned: boolean) {
    if (!gradeTarget) return;
    setBusy(true);
    setError(null);
    try {
      await patch(`/api/v1/learning/submissions/${gradeTarget.id}/grade`, {
        marks: Number(marks),
        feedback: feedback || undefined,
        return: returned,
      });
      setGradeTarget(null);
      setMarks('');
      setFeedback('');
      submissions.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Submissions"
        subtitle={
          isStudent
            ? 'Your submitted work, grades and faculty feedback.'
            : 'Grading queue. Select an assignment to review its submissions; grading is audited.'
        }
      />

      <LoadingBar show={submissions.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {!isStudent ? (
        <div className="filters-row">
          <select
            className="filter-select"
            value={assignmentFilter ?? ''}
            onChange={(e) => setAssignmentFilter(e.target.value || undefined)}
            aria-label="Filter by assignment"
          >
            <option value="">Select an assignment…</option>
            {assignments.data.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title} (due {a.dueDate})
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <TableCard<Submission>
        title={`Submissions (${submissions.total})`}
        empty={
          submissions.error
            ? 'Could not load submissions.'
            : !isStudent && !assignmentFilter
              ? 'Choose an assignment above to view its submissions.'
              : 'No submissions yet.'
        }
        rows={submissions.data}
        columns={[
          ...(isStudent
            ? []
            : [
                { header: 'Student', render: (r: Submission) => (r.studentName ? `${r.studentName} (${r.registrationNumber ?? ''})` : r.studentId) },
              ]),
          { header: 'Status', render: (r) => <StatusBadge value={r.status} /> },
          { header: 'Submitted', render: (r) => (r.submittedAt ? new Date(r.submittedAt).toLocaleString() : '—') },
          { header: 'Marks', render: (r) => (r.marks != null ? String(r.marks) : '—') },
          { header: 'Feedback', render: (r) => <span className="cell-clip">{r.feedback ?? '—'}</span> },
          // Grading is a faculty/admin action; students never see the
          // control (and the API would reject them anyway).
          ...(!isStudent
            ? [
                {
                  header: 'Actions',
                  render: (r: Submission) =>
                    r.status === 'submitted' || r.status === 'late' ? (
                      <button type="button" className="btn-primary" onClick={() => { setGradeTarget(r); setMarks(''); setFeedback(''); }}>
                        Grade
                      </button>
                    ) : null,
                },
              ]
            : []),
        ]}
      />

      <Pagination page={submissions.page} pageSize={submissions.pageSize} total={submissions.total} onPage={submissions.setPage} onPageSize={submissions.setPageSize} />

      <Modal open={gradeTarget !== null} title="Grade Submission" onClose={() => setGradeTarget(null)}>
        {gradeTarget ? (
          <div className="grade-modal">
            <div className="grade-content">
              <h3>Submission content</h3>
              <div className="note-content">{gradeTarget.content}</div>
            </div>
            <div className="form-group">
              <label htmlFor="grade-marks">Marks</label>
              <input id="grade-marks" type="number" value={marks} onChange={(e) => setMarks(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="grade-feedback">Feedback (optional)</label>
              <textarea id="grade-feedback" rows={3} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
            </div>
            {error ? <span className="form-error">{error}</span> : null}
            <div className="form-actions">
              <button type="button" className="btn-ghost" onClick={() => setGradeTarget(null)} disabled={busy}>Cancel</button>
              <button type="button" className="btn-ghost" onClick={() => handleGrade(true)} disabled={busy || marks === ''}>
                Grade &amp; Return
              </button>
              <button type="button" className="btn-primary" onClick={() => handleGrade(false)} disabled={busy || marks === ''}>
                {busy ? 'Saving…' : 'Save Grade'}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>
    </main>
  );
}
