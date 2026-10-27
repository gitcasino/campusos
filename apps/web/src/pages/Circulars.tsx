// Circulars page — institution-wide notices. Students/faculty see valid
// published circulars; admins run the draft → publish → archive flow (5.9).

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { del, patch, post } from '../api/client';
import type { Circular } from '../api/types';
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

export function CircularsPage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; row: Circular } | { mode: 'view'; row: Circular }>(null);
  const [busy, setBusy] = useState(false);

  const isAdmin = user?.role === 'admin';

  const circulars = useResource<Circular>('/api/v1/ops/circulars');

  const fields: FieldDef[] = [
    { name: 'title', label: 'Title', required: true },
    { name: 'body', label: 'Body', type: 'textarea', required: true },
    {
      name: 'state',
      label: 'State',
      type: 'select',
      options: [
        { value: 'draft', label: 'draft' },
        { value: 'published', label: 'published' },
        { value: 'archived', label: 'archived' },
      ],
    },
    { name: 'expiresAt', label: 'Expires at (optional)', type: 'date' },
  ];

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        title: values.title,
        body: values.body,
        state: values.state || undefined,
        expiresAt: values.expiresAt || undefined,
      };
      if (modal && modal.mode === 'edit') {
        await patch<{ circular: Circular }>(`/api/v1/ops/circulars/${modal.row.id}`, payload);
      } else {
        await post<{ circular: Circular }>('/api/v1/ops/circulars', payload);
      }
      setModal(null);
      circulars.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function setState(row: Circular, state: Circular['state']) {
    setError(null);
    try {
      await patch(`/api/v1/ops/circulars/${row.id}`, { state, body: row.body });
      circulars.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleDelete(row: Circular) {
    setError(null);
    try {
      await del(`/api/v1/ops/circulars/${row.id}`);
      circulars.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Circulars"
        subtitle={isAdmin ? 'Notices run draft → publish → archive; expired ones stop appearing automatically.' : 'Current notices from the administration.'}
        actions={
          isAdmin ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + New Circular
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={circulars.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <TableCard<Circular>
        title={`Circulars (${circulars.total})`}
        empty={circulars.error ? 'Could not load circulars.' : 'No circulars yet.'}
        rows={circulars.data}
        columns={[
          { header: 'Title', render: (r) => <span className="cell-clip">{r.title}</span> },
          ...(isAdmin ? [{ header: 'State', render: (r: Circular) => <StatusBadge value={r.state} /> }] : []),
          { header: 'Published', render: (r) => (r.publishedAt ? new Date(r.publishedAt).toLocaleDateString() : '—') },
          { header: 'Expires', render: (r) => (r.expiresAt ? new Date(r.expiresAt).toLocaleDateString() : 'never') },
          {
            header: 'Actions',
            render: (r: Circular) => (
              <div className="row-actions">
                <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'view', row: r })}>Read</button>
                {isAdmin ? (
                  <>
                    <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', row: r })}>Edit</button>
                    {r.state !== 'published' ? (
                      <button type="button" className="btn-ghost" onClick={() => setState(r, 'published')}>Publish</button>
                    ) : (
                      <button type="button" className="btn-ghost danger" onClick={() => setState(r, 'archived')}>Archive</button>
                    )}
                    <button type="button" className="btn-ghost danger" onClick={() => handleDelete(r)}>Delete</button>
                  </>
                ) : null}
              </div>
            ),
          },
        ]}
      />

      <Pagination page={circulars.page} pageSize={circulars.pageSize} total={circulars.total} onPage={circulars.setPage} onPageSize={circulars.setPageSize} />

      <Modal open={modal !== null && modal.mode === 'view'} title={modal && modal.mode === 'view' ? modal.row.title : 'Circular'} onClose={() => setModal(null)}>
        {modal && modal.mode === 'view' ? (
          <div className="note-view">
            <p className="note-meta">
              by {modal.row.authorName ?? '—'} · {modal.row.publishedAt ? new Date(modal.row.publishedAt).toLocaleString() : 'unpublished'}
            </p>
            <div className="note-content">{modal.row.body}</div>
            <div className="form-actions">
              <button type="button" className="btn-ghost" onClick={() => setModal(null)}>Close</button>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal open={modal !== null && modal.mode !== 'view'} title={modal?.mode === 'edit' ? 'Edit Circular' : 'New Circular'} onClose={() => { setModal(null); setError(null); }}>
        {modal && modal.mode !== 'view' ? (
          <RecordForm
            key={modal.mode === 'edit' ? modal.row.id : 'create'}
            fields={fields}
            initial={
              modal.mode === 'edit'
                ? {
                    title: modal.row.title,
                    body: modal.row.body,
                    state: modal.row.state,
                    expiresAt: modal.row.expiresAt ? String(modal.row.expiresAt).slice(0, 10) : '',
                  }
                : { state: 'draft' }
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
