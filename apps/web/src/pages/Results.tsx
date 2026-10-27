// Results page — faculty/admin manage draft results then publish; students
// see only their own published results (spec 5.8 + 14.1).

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { del, patch, post } from '../api/client';
import type { Result, Subject } from '../api/types';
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

const assessmentTypes = ['exam', 'assignment', 'quiz', 'project', 'presentation'];

export function ResultsPage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; row: Result }>(null);
  const [busy, setBusy] = useState(false);
  const termInputDefault = '2025/2026 Odd';

  const isManager = user?.role === 'admin' || user?.role === 'faculty';

  const subjects = useResource<Subject>('/api/v1/academic/subjects', { filters: { isActive: 'true' }, enabled: isManager });
  const results = useResource<Result>('/api/v1/learning/results');

  const subjectOptions = (isManager ? (subjects.data as Subject[]).filter((s) => s.isActive) : []).map((s) => ({
    value: s.id,
    label: `${s.code} — ${s.name}`,
  }));

  const createFields: FieldDef[] = [
    { name: 'studentId', label: 'Student profile ID (uuid)', required: true, placeholder: 'CampusOS student profile id' },
    { name: 'subjectId', label: 'Subject', type: 'select', options: subjectOptions, required: true },
    { name: 'academicTerm', label: 'Academic term', required: true, placeholder: termInputDefault },
    { name: 'assessmentType', label: 'Assessment type', type: 'select', options: assessmentTypes.map((t) => ({ value: t, label: t })), required: true },
    { name: 'marksObtained', label: 'Marks obtained', type: 'number', required: true },
    { name: 'maxMarks', label: 'Maximum marks', type: 'number', required: true },
    { name: 'grade', label: 'Grade (optional)', placeholder: 'e.g. A' },
  ];

  const editFields: FieldDef[] = [
    { name: 'academicTerm', label: 'Academic term', required: true },
    { name: 'marksObtained', label: 'Marks obtained', type: 'number', required: true },
    { name: 'maxMarks', label: 'Maximum marks', type: 'number', required: true },
    { name: 'grade', label: 'Grade (optional)' },
  ];

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      if (modal && modal.mode === 'edit') {
        await patch<{ result: Result }>(`/api/v1/learning/results/${modal.row.id}`, {
          academicTerm: values.academicTerm,
          marksObtained: Number(values.marksObtained),
          maxMarks: Number(values.maxMarks),
          grade: values.grade || undefined,
        });
      } else {
        await post<{ result: Result }>('/api/v1/learning/results', {
          studentId: values.studentId,
          subjectId: values.subjectId,
          academicTerm: values.academicTerm,
          assessmentType: values.assessmentType,
          marksObtained: Number(values.marksObtained),
          maxMarks: Number(values.maxMarks),
          grade: values.grade || undefined,
        });
      }
      setModal(null);
      results.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePublish(row: Result) {
    setError(null);
    try {
      await patch(`/api/v1/learning/results/${row.id}`, { publicationState: 'published' });
      results.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleDelete(row: Result) {
    setError(null);
    try {
      await del(`/api/v1/learning/results/${row.id}`);
      results.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Results"
        subtitle={
          isManager
            ? 'Entries start as drafts. Publishing makes them visible to the student — an audited action.'
            : 'Your published assessment results.'
        }
        actions={
          isManager ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + Add Result
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={results.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <TableCard<Result>
        title={`Results (${results.total})`}
        empty={results.error ? 'Could not load results.' : user?.role === 'student' ? 'No published results yet.' : 'No results recorded yet.'}
        rows={results.data}
        columns={[
          ...(isManager
            ? [{ header: 'Student', render: (r: Result) => (r.studentName ? `${r.studentName} (${r.registrationNumber ?? ''})` : r.studentId) }]
            : []),
          { header: 'Subject', render: (r) => (r.subjectCode ? `${r.subjectCode} — ${r.subjectName ?? ''}` : r.subjectId) },
          { header: 'Term', render: (r) => r.academicTerm },
          { header: 'Type', render: (r) => r.assessmentType },
          { header: 'Marks', render: (r) => `${String(r.marksObtained)} / ${String(r.maxMarks)}` },
          { header: 'Grade', render: (r) => r.grade ?? '—' },
          ...(isManager ? [{ header: 'State', render: (r: Result) => <StatusBadge value={r.publicationState} /> }] : []),
          ...(isManager
            ? [
                {
                  header: 'Actions',
                  render: (r: Result) => (
                    <div className="row-actions">
                      <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', row: r })}>Edit</button>
                      {r.publicationState !== 'published' ? (
                        <button type="button" className="btn-ghost" onClick={() => handlePublish(r)}>Publish</button>
                      ) : null}
                      {user?.role === 'admin' ? (
                        <button type="button" className="btn-ghost danger" onClick={() => handleDelete(r)}>Delete</button>
                      ) : null}
                    </div>
                  ),
                },
              ]
            : []),
        ]}
      />

      <Pagination page={results.page} pageSize={results.pageSize} total={results.total} onPage={results.setPage} onPageSize={results.setPageSize} />

      <Modal open={modal !== null} title={modal?.mode === 'edit' ? 'Edit Result' : 'Add Result'} onClose={() => { setModal(null); setError(null); }}>
        <RecordForm
          key={modal && modal.mode === 'edit' ? modal.row.id : 'create'}
          fields={modal?.mode === 'edit' ? editFields : createFields}
          initial={
            modal?.mode === 'edit'
              ? {
                  academicTerm: modal.row.academicTerm,
                  marksObtained: String(modal.row.marksObtained),
                  maxMarks: String(modal.row.maxMarks),
                  grade: modal.row.grade ?? '',
                }
              : { academicTerm: termInputDefault }
          }
          busy={busy}
          error={error}
          onSubmit={handleSubmit}
          onCancel={() => setModal(null)}
          submitLabel={modal?.mode === 'edit' ? 'Save changes' : 'Create draft result'}
        />
      </Modal>
    </main>
  );
}
