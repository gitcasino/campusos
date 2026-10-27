// Assignments page — faculty author assignments with publish lifecycle and
// due-date awareness; students view published ones and submit inline (5.12).

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { del, patch, post } from '../api/client';
import type { Assignment, Course, Subject } from '../api/types';
import {
  ErrorBanner,
  LoadingBar,
  Modal,
  PageHeader,
  Pagination,
  RecordForm,
  StatusBadge,
  TableCard,
  errorMessage,
  type FieldDef,
} from '../components/ui';

export function AssignmentsPage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; row: Assignment }>(null);
  const [busy, setBusy] = useState(false);
  const [submitTarget, setSubmitTarget] = useState<Assignment | null>(null);
  const [submitContent, setSubmitContent] = useState('');
  const [submitBusy, setSubmitBusy] = useState(false);

  const isManager = user?.role === 'admin' || user?.role === 'faculty';
  const isStudent = user?.role === 'student';

  const courses = useResource<Course>('/api/v1/academic/courses', { enabled: isManager });
  const subjects = useResource<Subject>('/api/v1/academic/subjects', { filters: { isActive: 'true' }, enabled: isManager });
  const assignments = useResource<Assignment>('/api/v1/learning/assignments');

  const courseOptions = (isManager ? courses.data : []).map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }));
  const subjectOptions = (isManager ? subjects.data : []).filter((s) => s.isActive).map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }));

  const fields: FieldDef[] = [
    { name: 'title', label: 'Title', required: true },
    { name: 'description', label: 'Description', type: 'textarea', required: true },
    { name: 'subjectId', label: 'Subject', type: 'select', options: subjectOptions, required: true },
    { name: 'courseId', label: 'Program', type: 'select', options: courseOptions, required: true },
    { name: 'semester', label: 'Semester', type: 'number', required: true },
    { name: 'issueDate', label: 'Issue date', type: 'date', required: true },
    { name: 'dueDate', label: 'Due date', type: 'date', required: true },
    { name: 'maxMarks', label: 'Maximum marks', type: 'number', required: true },
  ];

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        title: values.title,
        description: values.description,
        subjectId: values.subjectId,
        courseId: values.courseId,
        semester: Number(values.semester),
        issueDate: values.issueDate,
        dueDate: values.dueDate,
        maxMarks: Number(values.maxMarks),
      };
      if (modal && modal.mode === 'edit') {
        await patch<{ assignment: Assignment }>(`/api/v1/learning/assignments/${modal.row.id}`, payload);
      } else {
        await post<{ assignment: Assignment }>('/api/v1/learning/assignments', payload);
      }
      setModal(null);
      assignments.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePublish(row: Assignment, state: 'published' | 'archived') {
    setError(null);
    try {
      await patch(`/api/v1/learning/assignments/${row.id}`, {
        title: row.title,
        description: row.description,
        subjectId: row.subjectId,
        courseId: row.courseId,
        semester: row.semester,
        issueDate: row.issueDate,
        dueDate: row.dueDate,
        maxMarks: Number(row.maxMarks),
        publicationState: state,
      });
      assignments.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleDelete(row: Assignment) {
    setError(null);
    try {
      await del(`/api/v1/learning/assignments/${row.id}`);
      assignments.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleSubmitWork() {
    if (!submitTarget) return;
    setSubmitBusy(true);
    setError(null);
    try {
      await post('/api/v1/learning/submissions', { assignmentId: submitTarget.id, content: submitContent });
      setSubmitTarget(null);
      setSubmitContent('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitBusy(false);
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Assignments"
        subtitle={isManager ? 'Assignments are cohort-scoped; publishing makes them due-visible to students.' : 'Published assignments for your cohort. Submissions open until the due date.'}
        actions={
          isManager ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + New Assignment
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={assignments.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <TableCard<Assignment>
        title={`Assignments (${assignments.total})`}
        empty={assignments.error ? 'Could not load assignments.' : 'No assignments yet.'}
        rows={assignments.data}
        columns={[
          { header: 'Title', render: (r) => <span className="cell-clip">{r.title}</span> },
          { header: 'Subject', render: (r) => (r.subjectCode ? `${r.subjectCode} — ${r.subjectName ?? ''}` : r.subjectId) },
          { header: 'Due', render: (r) => r.dueDate },
          { header: 'Max marks', render: (r) => String(r.maxMarks) },
          { header: 'Submissions', render: (r) => (isManager ? String(r.submissionCount ?? '—') : '—') },
          ...(isManager ? [{ header: 'State', render: (r: Assignment) => <StatusBadge value={r.publicationState} /> }] : []),
          {
            header: 'Actions',
            render: (r: Assignment) => (
              <div className="row-actions">
                {isManager ? (
                  <>
                    <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', row: r })}>Edit</button>
                    {r.publicationState !== 'published' ? (
                      <button type="button" className="btn-ghost" onClick={() => handlePublish(r, 'published')}>Publish</button>
                    ) : (
                      <button type="button" className="btn-ghost danger" onClick={() => handlePublish(r, 'archived')}>Archive</button>
                    )}
                    <button type="button" className="btn-ghost danger" onClick={() => handleDelete(r)}>Delete</button>
                  </>
                ) : isStudent && r.publicationState === 'published' ? (
                  <button type="button" className="btn-primary" onClick={() => { setSubmitTarget(r); setSubmitContent(''); }}>
                    Submit work
                  </button>
                ) : null}
              </div>
            ),
          },
        ]}
      />

      <Pagination page={assignments.page} pageSize={assignments.pageSize} total={assignments.total} onPage={assignments.setPage} onPageSize={assignments.setPageSize} />

      <Modal open={modal !== null} title={modal?.mode === 'edit' ? 'Edit Assignment' : 'New Assignment'} onClose={() => { setModal(null); setError(null); }}>
        <RecordForm
          key={modal && modal.mode === 'edit' ? modal.row.id : 'create'}
          fields={fields}
          initial={
            modal?.mode === 'edit'
              ? {
                  title: modal.row.title,
                  description: modal.row.description,
                  subjectId: modal.row.subjectId,
                  courseId: modal.row.courseId,
                  semester: String(modal.row.semester),
                  issueDate: modal.row.issueDate,
                  dueDate: modal.row.dueDate,
                  maxMarks: String(modal.row.maxMarks),
                }
              : undefined
          }
          busy={busy}
          error={error}
          onSubmit={handleSubmit}
          onCancel={() => setModal(null)}
          submitLabel={modal?.mode === 'edit' ? 'Save changes' : 'Create draft assignment'}
        />
      </Modal>

      <Modal open={submitTarget !== null} title={`Submit — ${submitTarget?.title ?? ''}`} onClose={() => setSubmitTarget(null)}>
        <div className="submit-work">
          <p className="page-subtitle">{submitTarget?.description}</p>
          <div className="form-group">
            <label htmlFor="submission-content">Your submission</label>
            <textarea
              id="submission-content"
              className="submission-textarea"
              rows={6}
              value={submitContent}
              onChange={(e) => setSubmitContent(e.target.value)}
              placeholder="Paste or write your submission content…"
            />
          </div>
          {error ? <span className="form-error">{error}</span> : null}
          <div className="form-actions">
            <button type="button" className="btn-ghost" onClick={() => setSubmitTarget(null)} disabled={submitBusy}>Cancel</button>
            <button type="button" className="btn-primary" onClick={handleSubmitWork} disabled={submitBusy || submitContent.trim().length === 0}>
              {submitBusy ? 'Submitting…' : 'Submit'}
            </button>
          </div>
        </div>
      </Modal>
    </main>
  );
}
