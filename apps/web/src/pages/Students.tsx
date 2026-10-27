// Students page — admin/faculty roster with filters, archive flow (spec 5.2).

import { useMemo, useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { del, patch, post } from '../api/client';
import type { Course, Student } from '../api/types';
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
export interface StudentsProps {
  /** Admins manage; faculty is read-only. */
  managed: boolean;
}

const EMPTY = {};

export function StudentsPage({ managed }: StudentsProps) {
  const { user } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [programId, setProgramId] = useState<string | undefined>();
  const [status, setStatus] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; row: Student }>(null);
  const [busy, setBusy] = useState(false);

  const isAdmin = managed && user?.role === 'admin';

  const courses = useResource<Course>('/api/v1/academic/courses', { enabled: true, filters: EMPTY });

  const filters = useMemo(
    () => ({
      programId,
      enrollmentStatus: status,
    }),
    [programId, status]
  );

  const students = useResource<Student>(
    '/api/v1/people/students',
    { filters: filters as Record<string, string | number | undefined> }
  );

  const courseOptions = useMemo(
    () => courses.data.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` })),
    [courses.data]
  );

  const fieldDefs: FieldDef[] = [
    { name: 'userId', label: 'Account user ID (uuid)', required: true, placeholder: 'Linked user account id' },
    { name: 'registrationNumber', label: 'Registration number', required: true },
    { name: 'firstName', label: 'First name', required: true },
    { name: 'lastName', label: 'Last name', required: true },
    { name: 'email', label: 'Email', required: true },
    { name: 'dateOfBirth', label: 'Date of birth', type: 'date' },
    { name: 'phone', label: 'Phone' },
    { name: 'programId', label: 'Program', type: 'select', options: courseOptions },
    { name: 'currentSemester', label: 'Current semester', type: 'number' },
    { name: 'admissionYear', label: 'Admission year', type: 'number' },
    {
      name: 'enrollmentStatus',
      label: 'Enrollment status',
      type: 'select',
      options: ['active', 'suspended', 'graduated', 'withdrawn', 'archived'].map((s) => ({ value: s, label: s.replace(/_/g, ' ') })),
    },
  ];

  async function handleSubmit(values: Record<string, string>) {    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        userId: values.userId,
        registrationNumber: values.registrationNumber,
        firstName: values.firstName,
        lastName: values.lastName,
        email: values.email,
        phone: values.phone || undefined,
        programId: values.programId || undefined,
        currentSemester: values.currentSemester ? Number(values.currentSemester) : undefined,
        admissionYear: values.admissionYear ? Number(values.admissionYear) : undefined,
        enrollmentStatus: values.enrollmentStatus || undefined,
        dateOfBirth: values.dateOfBirth || undefined,
      };
      if (modal && modal.mode === 'edit') {
        delete payload.userId;
        delete (payload as { registrationNumber?: string }).registrationNumber;
        await patch<{ student: Student }>(`/api/v1/people/students/${modal.row.id}`, payload);
      } else {
        await post<{ student: Student }>('/api/v1/people/students', payload);
      }
      setModal(null);
      students.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleArchive(row: Student) {
    setError(null);
    try {
      await del(`/api/v1/people/students/${row.id}`);
      students.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Students"
        subtitle={isAdmin ? 'Create, edit and archive student records. Archival keeps academic history intact.' : 'Student roster view.'}
        actions={
          isAdmin ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + Add Student
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={students.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <div className="filters-row">
        <SearchInput value={searchInput} onChange={(value) => { setSearchInput(value); students.setSearch(value); }} placeholder="Search name, registration number…" />
        <select className="filter-select" value={programId ?? ''} onChange={(e) => setProgramId(e.target.value || undefined)} aria-label="Filter by program">
          <option value="">All programs</option>
          {courseOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
        <select className="filter-select" value={status ?? ''} onChange={(e) => setStatus(e.target.value || undefined)} aria-label="Filter by enrollment status">
          <option value="">All statuses</option>
          {['active', 'suspended', 'graduated', 'withdrawn', 'archived'].map((s) => (
            <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
          ))}
        </select>
      </div>

      <TableCard<Student>
        title={`Students (${students.total})`}
        empty={students.error ? 'Could not load students.' : 'No students match the current filters.'}
        rows={students.data}
        columns={[
          { header: 'Registration №', render: (r) => r.registrationNumber },
          { header: 'Name', render: (r) => `${r.firstName} ${r.lastName}` },
          { header: 'Email', render: (r) => r.email },
          { header: 'Program', render: (r) => r.programName ?? '—' },
          { header: 'Semester', render: (r) => (r.currentSemester != null ? String(r.currentSemester) : '—') },
          { header: 'Status', render: (r) => <StatusBadge value={r.enrollmentStatus} /> },
          ...(isAdmin
            ? [
                {
                  header: 'Actions',
                  render: (r: Student) => (
                    <div className="row-actions">
                      <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', row: r })}>Edit</button>
                      {r.enrollmentStatus !== 'archived' ? (
                        <button type="button" className="btn-ghost danger" onClick={() => handleArchive(r)}>Archive</button>
                      ) : null}
                    </div>
                  ),
                },
              ]
            : []),
        ]}
      />

      <Pagination page={students.page} pageSize={students.pageSize} total={students.total} onPage={students.setPage} onPageSize={students.setPageSize} />

      <Modal open={modal !== null} title={modal?.mode === 'edit' ? 'Edit Student' : 'Add Student'} onClose={() => { setModal(null); setError(null); }}>
        <RecordForm
          key={modal && modal.mode === 'edit' ? modal.row.id : 'create'}
          fields={fieldDefs}
          initial={
            modal?.mode === 'edit'
              ? {
                  userId: modal.row.userId,
                  registrationNumber: modal.row.registrationNumber,
                  firstName: modal.row.firstName,
                  lastName: modal.row.lastName,
                  email: modal.row.email,
                  dateOfBirth: modal.row.dateOfBirth ? String(modal.row.dateOfBirth).slice(0, 10) : '',
                  phone: modal.row.phone ?? '',
                  programId: modal.row.programId ?? '',
                  currentSemester: modal.row.currentSemester != null ? String(modal.row.currentSemester) : '',
                  admissionYear: modal.row.admissionYear != null ? String(modal.row.admissionYear) : '',
                  enrollmentStatus: modal.row.enrollmentStatus,
                }
              : undefined
          }
          busy={busy}
          error={error}
          onSubmit={handleSubmit}
          onCancel={() => setModal(null)}
          submitLabel={modal?.mode === 'edit' ? 'Save changes' : 'Create student'}
        />
      </Modal>
    </main>
  );
}
