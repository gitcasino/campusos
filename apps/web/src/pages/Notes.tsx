// Notes page — faculty-authored study material with draft → publish
// lifecycle (spec 5.10). Students see only published notes for their scope.

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { del, patch, post } from '../api/client';
import type { Course, Note, Subject } from '../api/types';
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

export function NotesPage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; row: Note } | { mode: 'view'; row: Note }>(null);
  const [busy, setBusy] = useState(false);

  const isManager = user?.role === 'admin' || user?.role === 'faculty';

  const courses = useResource<Course>('/api/v1/academic/courses', { enabled: isManager });
  const subjects = useResource<Subject>('/api/v1/academic/subjects', { filters: { isActive: 'true' }, enabled: isManager });
  const notes = useResource<Note>('/api/v1/learning/notes');

  const courseOptions = (isManager ? courses.data : []).map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }));
  const subjectOptions = (isManager ? subjects.data : []).filter((s) => s.isActive).map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }));

  const baseFields: FieldDef[] = [
    { name: 'title', label: 'Title', required: true },
    { name: 'subjectId', label: 'Subject', type: 'select', options: subjectOptions, required: true },
    { name: 'courseId', label: 'Program', type: 'select', options: courseOptions, required: true },
    { name: 'semester', label: 'Semester', type: 'number', required: true },
    { name: 'content', label: 'Content', type: 'textarea', required: true },
  ];

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        title: values.title,
        subjectId: values.subjectId,
        courseId: values.courseId,
        semester: Number(values.semester),
        content: values.content,
      };
      if (modal && modal.mode === 'edit') {
        await patch<{ note: Note }>(`/api/v1/learning/notes/${modal.row.id}`, payload);
      } else {
        await post<{ note: Note }>('/api/v1/learning/notes', payload);
      }
      setModal(null);
      notes.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePublish(row: Note, state: 'published' | 'archived') {
    setError(null);
    try {
      await patch(`/api/v1/learning/notes/${row.id}`, { content: row.content, publicationState: state });
      notes.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleDelete(row: Note) {
    setError(null);
    try {
      await del(`/api/v1/learning/notes/${row.id}`);
      notes.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Notes"
        subtitle={isManager ? 'Study material starts as a draft; publishing shares it with the cohort.' : 'Published study material for your cohort.'}
        actions={
          isManager ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + Add Note
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={notes.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <TableCard<Note>
        title={`Notes (${notes.total})`}
        empty={notes.error ? 'Could not load notes.' : 'No notes yet.'}
        rows={notes.data}
        columns={[
          { header: 'Title', render: (r) => <span className="cell-clip">{r.title}</span> },
          { header: 'Subject', render: (r) => (r.subjectCode ? `${r.subjectCode} — ${r.subjectName ?? ''}` : r.subjectId) },
          { header: 'Author', render: (r) => r.authorName ?? '—' },
          ...(isManager ? [{ header: 'State', render: (r: Note) => <StatusBadge value={r.publicationState} /> }] : []),
          {
            header: 'Actions',
            render: (r: Note) => (
              <div className="row-actions">
                <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'view', row: r })}>Read</button>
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
                ) : null}
              </div>
            ),
          },
        ]}
      />

      <Pagination page={notes.page} pageSize={notes.pageSize} total={notes.total} onPage={notes.setPage} onPageSize={notes.setPageSize} />

      <Modal
        open={modal !== null && modal.mode === 'view'}
        title={modal && modal.mode === 'view' ? modal.row.title : 'Note'}
        onClose={() => setModal(null)}
      >
        {modal && modal.mode === 'view' ? (
          <div className="note-view">
            <p className="note-meta">
              {modal.row.subjectCode ?? ''} · by {modal.row.authorName ?? '—'} · {modal.row.publicationState}
            </p>
            <div className="note-content">{modal.row.content}</div>
            <div className="form-actions">
              <button type="button" className="btn-ghost" onClick={() => setModal(null)}>Close</button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal open={modal !== null && modal.mode !== 'view'} title={modal?.mode === 'edit' ? 'Edit Note' : 'Add Note'} onClose={() => { setModal(null); setError(null); }}>
        {modal && modal.mode !== 'view' ? (
          <RecordForm
            key={modal.mode === 'edit' ? modal.row.id : 'create'}
            fields={baseFields}
            initial={
              modal.mode === 'edit'
                ? {
                    title: modal.row.title,
                    subjectId: modal.row.subjectId,
                    courseId: modal.row.courseId,
                    semester: String(modal.row.semester),
                    content: modal.row.content,
                  }
                : undefined
            }
            busy={busy}
            error={error}
            onSubmit={handleSubmit}
            onCancel={() => setModal(null)}
          />
        ) : null}
      </Modal>
    </main>
  );
}
