// Faculty page — admin-managed directory of teaching staff (spec 5.3).

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { patch, post } from '../api/client';
import type { Faculty } from '../api/types';
import {
  ErrorBanner,
  LoadingBar,
  Modal,
  PageHeader,
  Pagination,
  RecordForm,
  SearchInput,
  StatusBadge,
  TableCard,
  errorMessage,
  type FieldDef,
} from '../components/ui';

const employmentStatuses = ['active', 'on_leave', 'terminated', 'retired'];

export function FacultyPage() {
  const { user } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; row: Faculty }>(null);
  const [busy, setBusy] = useState(false);

  const isAdmin = user?.role === 'admin';

  const filters = { employmentStatus: undefined };
  const faculty = useResource<Faculty>('/api/v1/people/faculty', { filters });

  const userAccountFor = (row: Faculty) => row.staffId; // staffId doubles as display key

  const fieldDefs: FieldDef[] = [
    { name: 'userId', label: 'Account user ID (uuid)', required: true, placeholder: 'Linked user account id' },
    { name: 'staffId', label: 'Staff ID', required: true },
    { name: 'firstName', label: 'First name', required: true },
    { name: 'lastName', label: 'Last name', required: true },
    { name: 'email', label: 'Email', required: true },
    { name: 'phone', label: 'Phone' },
    { name: 'department', label: 'Department' },
    { name: 'employmentStatus', label: 'Employment status', type: 'select', options: employmentStatuses.map((s) => ({ value: s, label: s.replace(/_/g, ' ') })) },
  ];

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        userId: values.userId,
        staffId: values.staffId,
        firstName: values.firstName,
        lastName: values.lastName,
        email: values.email,
        phone: values.phone || undefined,
        department: values.department || undefined,
        employmentStatus: values.employmentStatus || undefined,
      };
      if (modal && modal.mode === 'edit') {
        delete payload.userId;
        delete payload.staffId;
        await patch<{ faculty: Faculty }>(`/api/v1/people/faculty/${modal.row.id}`, payload);
      } else {
        await post<{ faculty: Faculty }>('/api/v1/people/faculty', payload);
      }
      setModal(null);
      faculty.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Faculty"
        subtitle={isAdmin ? 'Create and maintain faculty profiles. Each profile must be linked to a user account.' : 'Teaching staff directory.'}
        actions={
          isAdmin ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + Add Faculty
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={faculty.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="filters-row">
        <SearchInput value={searchInput} onChange={(value) => { setSearchInput(value); faculty.setSearch(value); }} placeholder="Search faculty by name or staff ID…" />
      </div>

      <TableCard<Faculty>
        title={`Faculty (${faculty.total})`}
        empty={faculty.error ? 'Could not load faculty.' : 'No faculty records yet.'}
        rows={faculty.data}
        columns={[
          { header: 'Staff ID', render: userAccountFor },
          { header: 'Name', render: (r) => `${r.firstName} ${r.lastName}` },
          { header: 'Email', render: (r) => r.email },
          { header: 'Department', render: (r) => r.department ?? '—' },
          { header: 'Status', render: (r) => <StatusBadge value={r.employmentStatus} /> },
          ...(isAdmin
            ? [
                {
                  header: 'Actions',
                  render: (r: Faculty) => (
                    <div className="row-actions">
                      <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', row: r })}>Edit</button>
                    </div>
                  ),
                },
              ]
            : []),
        ]}
      />

      <Pagination page={faculty.page} pageSize={faculty.pageSize} total={faculty.total} onPage={faculty.setPage} onPageSize={faculty.setPageSize} />

      <Modal open={modal !== null} title={modal?.mode === 'edit' ? 'Edit Faculty' : 'Add Faculty'} onClose={() => { setModal(null); setError(null); }}>
        <RecordForm
          key={modal && modal.mode === 'edit' ? modal.row.id : 'create'}
          fields={fieldDefs}
          initial={
            modal?.mode === 'edit'
              ? {
                  userId: modal.row.userId,
                  staffId: modal.row.staffId,
                  firstName: modal.row.firstName,
                  lastName: modal.row.lastName,
                  email: modal.row.email,
                  phone: modal.row.phone ?? '',
                  department: modal.row.department ?? '',
                  employmentStatus: modal.row.employmentStatus,
                }
              : undefined
          }
          busy={busy}
          error={error}
          onSubmit={handleSubmit}
          onCancel={() => setModal(null)}
          submitLabel={modal?.mode === 'edit' ? 'Save changes' : 'Create faculty profile'}
        />
      </Modal>
    </main>
  );
}


