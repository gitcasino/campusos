// CatalogPage — programs (courses) and subjects share one catalog layout.
// Both are admin-managed with archival (isActive=false) instead of deletion.

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { patch, post } from '../api/client';
import type { Course, Subject } from '../api/types';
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

type CatalogTab = 'programs' | 'subjects';

export function CatalogPage({ tab }: { tab: CatalogTab }) {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; id: string }>(null);
  const [busy, setBusy] = useState(false);

  const isAdmin = user?.role === 'admin';
  const isPrograms = tab === 'programs';
  const list = useResource<Course | Subject>(isPrograms ? '/api/v1/academic/courses' : '/api/v1/academic/subjects');

  const title = isPrograms ? 'Academic Programs' : 'Subjects';
  const endpoint = isPrograms ? '/api/v1/academic/courses' : '/api/v1/academic/subjects';

  const programFields: FieldDef[] = [
    { name: 'code', label: 'Program code', required: true, placeholder: 'e.g. BTECH-CSE' },
    { name: 'name', label: 'Program name', required: true, placeholder: 'e.g. B.Tech Computer Science' },
    { name: 'description', label: 'Description', type: 'textarea' },
    { name: 'durationSemesters', label: 'Duration (semesters)', type: 'number', required: true },
  ];

  const subjectFields: FieldDef[] = [
    { name: 'code', label: 'Subject code', required: true, placeholder: 'e.g. CS301' },
    { name: 'name', label: 'Subject name', required: true, placeholder: 'e.g. Operating Systems' },
    { name: 'description', label: 'Description', type: 'textarea' },
  ];

  function initialFor(row: Course | Subject): Record<string, string> {
    return {
      code: row.code,
      name: row.name,
      description: row.description ?? '',
      ...(isPrograms ? { durationSemesters: String((row as Course).durationSemesters) } : {}),
    };
  }

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        code: values.code,
        name: values.name,
        description: values.description || undefined,
      };
      if (isPrograms) payload.durationSemesters = Number(values.durationSemesters);

      const editing = modal && modal.mode === 'edit';
      if (editing) {
        await patch<{ course?: Course; subject?: Subject }>(`${endpoint}/${(modal as { id: string }).id}`, payload);
      } else {
        await post<{ course?: Course; subject?: Subject }>(endpoint, payload);
      }
      setModal(null);
      list.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleArchive(row: Course | Subject) {
    setError(null);
    try {
      await patch(`${endpoint}/${row.id}`, { isActive: false });
      list.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const columns = [
    { header: isPrograms ? 'Code' : 'Code', render: (r: Course | Subject) => r.code },
    { header: 'Name', render: (r: Course | Subject) => r.name },
    { header: 'Description', render: (r: Course | Subject) => <span className="cell-clip">{r.description ?? '—'}</span> },
    ...(isPrograms
      ? [{ header: 'Duration', render: (r: Course | Subject) => `${(r as Course).durationSemesters} semesters` }]
      : []),
    { header: 'Status', render: (r: Course | Subject) => <StatusBadge value={r.isActive ? 'active' : 'archived'} /> },
    ...(isAdmin
      ? [
          {
            header: 'Actions',
            render: (r: Course | Subject) => (
              <div className="row-actions">
                <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', id: r.id })}>Edit</button>
                {r.isActive ? (
                  <button type="button" className="btn-ghost danger" onClick={() => handleArchive(r)}>Archive</button>
                ) : null}
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title={title}
        subtitle={isAdmin ? 'Programs and subjects are archived rather than deleted so historical references stay valid.' : 'Catalog view.'}
        actions={
          isAdmin ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              {isPrograms ? '+ Add Program' : '+ Add Subject'}
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={list.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <TableCard<Course | Subject>
        title={`${title} (${list.total})`}
        empty={list.error ? 'Could not load the catalog.' : 'No entries yet.'}
        rows={list.data}
        columns={columns}
      />

      <Pagination page={list.page} pageSize={list.pageSize} total={list.total} onPage={list.setPage} onPageSize={list.setPageSize} />

      <Modal open={modal !== null} title={editingTitle(isPrograms, modal)} onClose={() => { setModal(null); setError(null); }}>
        <RecordForm
          key={modal && modal.mode === 'edit' ? modal.id : 'create'}
          fields={isPrograms ? programFields : subjectFields}
          initial={modal && modal.mode === 'edit' ? initialFor(list.data.find((r) => r.id === modal.id)!) : undefined}
          busy={busy}
          error={error}
          onSubmit={handleSubmit}
          onCancel={() => setModal(null)}
          submitLabel={modal?.mode === 'edit' ? 'Save changes' : 'Create'}
        />
      </Modal>
    </main>
  );
}

function editingTitle(isPrograms: boolean, modal: null | { mode: 'create' } | { mode: 'edit'; id: string }): string {
  if (!modal) return '';
  return modal.mode === 'edit' ? `Edit ${isPrograms ? 'Program' : 'Subject'}` : `Add ${isPrograms ? 'Program' : 'Subject'}`;
}
