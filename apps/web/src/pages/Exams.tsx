// Exams page — exam schedule with draft → publish → archive lifecycle
// (spec 5.6). Students only ever see published entries for their cohort.

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { patch, post } from '../api/client';
import type { Course, ExamEntry, Subject } from '../api/types';
import {
  ErrorBanner,
  LoadingBar,
  Modal,
  PageHeader,
  RecordForm,
  StatusBadge,
  TableCard,
  errorMessage,
  type FieldDef,
} from '../components/ui';

export function ExamsPage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; row: ExamEntry }>(null);
  const [busy, setBusy] = useState(false);

  const isAdmin = user?.role === 'admin';

  const courses = useResource<Course>('/api/v1/academic/courses', { enabled: isAdmin });
  const subjects = useResource<Subject>('/api/v1/academic/subjects', { filters: { isActive: 'true' }, enabled: isAdmin });
  const exams = useResource<ExamEntry>('/api/v1/schedule/exams');

  const courseOptions = courses.data.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }));
  const subjectOptions = subjects.data.filter((s) => s.isActive).map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }));

  const fields: FieldDef[] = [
    { name: 'courseId', label: 'Program / cohort', type: 'select', options: courseOptions, required: true },
    { name: 'semester', label: 'Semester', type: 'number', required: true },
    { name: 'subjectId', label: 'Subject', type: 'select', options: subjectOptions, required: true },
    { name: 'examDate', label: 'Exam date', type: 'date', required: true },
    { name: 'startTime', label: 'Start time', required: true, placeholder: '10:00' },
    { name: 'endTime', label: 'End time', required: true, placeholder: '13:00' },
    { name: 'venue', label: 'Venue', required: true, placeholder: 'e.g. Exam Hall A' },
    { name: 'academicTerm', label: 'Academic term', required: true, placeholder: '2025/2026 Odd' },
  ];

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        courseId: values.courseId,
        semester: Number(values.semester),
        subjectId: values.subjectId,
        examDate: values.examDate,
        startTime: values.startTime,
        endTime: values.endTime,
        venue: values.venue,
        academicTerm: values.academicTerm,
      };
      if (modal && modal.mode === 'edit') {
        await patch<{ exam: ExamEntry }>(`/api/v1/schedule/exams/${modal.row.id}`, payload);
      } else {
        await post<{ exam: ExamEntry }>('/api/v1/schedule/exams', payload);
      }
      setModal(null);
      exams.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePublish(row: ExamEntry, state: ExamEntry['publicationState']) {
    setError(null);
    try {
      await patch(`/api/v1/schedule/exams/${row.id}/publish`, { state });
      exams.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Exams"
        subtitle={isAdmin ? 'Draft exam entries first; publishing makes them visible to the affected cohort.' : 'Your published exam schedule.'}
        actions={
          isAdmin ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + Schedule Exam
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={exams.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <TableCard<ExamEntry>
        title={`Exams (${exams.total})`}
        empty={exams.error ? 'Could not load the exam schedule.' : user?.role === 'student' ? 'No published exams for your cohort yet.' : 'No exam entries yet.'}
        rows={exams.data}
        columns={[
          { header: 'Date', render: (r) => r.examDate },
          { header: 'Time', render: (r) => `${r.startTime} – ${r.endTime}` },
          { header: 'Subject', render: (r) => (r.subjectCode ? `${r.subjectCode} — ${r.subjectName ?? ''}` : r.subjectId) },
          { header: 'Venue', render: (r) => r.venue },
          { header: 'Cohort', render: (r) => (r.courseCode ? `${r.courseCode} · semester ${r.semester}` : '—') },
          ...(isAdmin ? [{ header: 'State', render: (r: ExamEntry) => <StatusBadge value={r.publicationState} /> }] : []),
          ...(isAdmin
            ? [
                {
                  header: 'Actions',
                  render: (r: ExamEntry) => (
                    <div className="row-actions">
                      <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', row: r })}>Edit</button>
                      {r.publicationState !== 'published' ? (
                        <button type="button" className="btn-ghost" onClick={() => handlePublish(r, 'published')}>Publish</button>
                      ) : (
                        <button type="button" className="btn-ghost danger" onClick={() => handlePublish(r, 'archived')}>Archive</button>
                      )}
                    </div>
                  ),
                },
              ]
            : []),
        ]}
      />

      <Modal open={modal !== null} title={modal?.mode === 'edit' ? 'Edit Exam' : 'Schedule Exam'} onClose={() => { setModal(null); setError(null); }}>
        <RecordForm
          key={modal && modal.mode === 'edit' ? modal.row.id : 'create'}
          fields={fields}
          initial={
            modal?.mode === 'edit'
              ? {
                  courseId: modal.row.courseId,
                  semester: String(modal.row.semester),
                  subjectId: modal.row.subjectId,
                  examDate: modal.row.examDate,
                  startTime: modal.row.startTime,
                  endTime: modal.row.endTime,
                  venue: modal.row.venue,
                  academicTerm: modal.row.academicTerm,
                }
              : undefined
          }
          busy={busy}
          error={error}
          onSubmit={handleSubmit}
          onCancel={() => setModal(null)}
          submitLabel={modal?.mode === 'edit' ? 'Save changes' : 'Create exam (draft)'}
        />
      </Modal>
    </main>
  );
}
