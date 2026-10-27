// Fees page — the fee ledger. Admins create records and post payments;
// students see their own ledger only; faculty have no access (5.13).

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { del, patch, post } from '../api/client';
import type { FeeRecord, Student } from '../api/types';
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

export function FeesPage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'pay'; row: FeeRecord } | { mode: 'edit'; row: FeeRecord }>(null);
  const [busy, setBusy] = useState(false);

  const isAdmin = user?.role === 'admin';
  const isStudent = user?.role === 'student';

  const students = useResource<Student>('/api/v1/people/students', { enabled: isAdmin });
  const fees = useResource<FeeRecord>(isStudent ? '/api/v1/ops/fees' : '/api/v1/ops/fees', { enabled: !isAdmin ? true : true });

  const studentOptions = (isAdmin ? students.data : []).filter((s) => s.enrollmentStatus === 'active').map((s) => ({
    value: s.id,
    label: `${s.registrationNumber} — ${s.firstName} ${s.lastName}`,
  }));

  const createFields: FieldDef[] = [
    { name: 'studentId', label: 'Student', type: 'select', options: studentOptions, required: true },
    { name: 'feeType', label: 'Fee type', required: true, placeholder: 'e.g. tuition / hostel / lab' },
    { name: 'academicTerm', label: 'Academic term', required: true, placeholder: '2025/2026 Odd' },
    { name: 'amountDue', label: 'Amount due', type: 'number', required: true },
    { name: 'dueDate', label: 'Due date', type: 'date', required: true },
  ];

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      await post<{ fee: FeeRecord }>('/api/v1/ops/fees', {
        studentId: values.studentId,
        feeType: values.feeType,
        academicTerm: values.academicTerm,
        amountDue: Number(values.amountDue),
        dueDate: values.dueDate,
      });
      setModal(null);
      fees.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdate(values: Record<string, string>, target: FeeRecord, mode: 'pay' | 'edit') {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'pay') {
        await patch<{ fee: FeeRecord }>(`/api/v1/ops/fees/${target.id}`, {
          addPayment: Number(values.amount),
          paymentReference: values.reference || undefined,
        });
      } else {
        await patch<{ fee: FeeRecord }>(`/api/v1/ops/fees/${target.id}`, {
          paymentReference: values.reference || undefined,
          dueDate: values.dueDate || undefined,
        });
      }
      setModal(null);
      fees.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(row: FeeRecord) {
    setError(null);
    try {
      await del(`/api/v1/ops/fees/${row.id}`);
      fees.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Fees"
        subtitle={
          isAdmin
            ? 'The institution fee ledger. Payments are recorded as positive additions; statuses derive from balance and due date.'
            : 'Your fee obligations, payments and receipts status.'
        }
        actions={
          isAdmin ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + New Fee Record
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={fees.loading || (isAdmin && students.loading)} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <TableCard<FeeRecord>
        title={`Fee records (${fees.total})`}
        empty={fees.error ? 'Could not load fee records.' : 'No fee records yet.'}
        rows={fees.data}
        columns={[
          ...(isStudent
            ? []
            : [{ header: 'Student', render: (r: FeeRecord) => (r.studentName ? `${r.studentName} (${r.registrationNumber ?? ''})` : r.studentId) }]),
          { header: 'Fee type', render: (r) => r.feeType },
          { header: 'Term', render: (r) => r.academicTerm },
          { header: 'Due', render: (r) => `₹ ${formatMoney(r.amountDue)}` },
          { header: 'Paid', render: (r) => `₹ ${formatMoney(r.amountPaid)}` },
          { header: 'Due date', render: (r) => r.dueDate },
          { header: 'Status', render: (r) => <StatusBadge value={r.status} /> },
          ...(isAdmin
            ? [
                {
                  header: 'Actions',
                  render: (r: FeeRecord) => (
                    <div className="row-actions">
                      <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'pay', row: r })}>Record payment</button>
                      <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', row: r })}>Edit</button>
                      <button type="button" className="btn-ghost danger" onClick={() => handleDelete(r)}>Delete</button>
                    </div>
                  ),
                },
              ]
            : []),
        ]}
      />

      <Pagination page={fees.page} pageSize={fees.pageSize} total={fees.total} onPage={fees.setPage} onPageSize={fees.setPageSize} />

      <Modal open={modal !== null && modal.mode === 'create'} title="New Fee Record" onClose={() => { setModal(null); setError(null); }}>
        <RecordForm fields={createFields} busy={busy} error={error} onSubmit={handleSubmit} onCancel={() => setModal(null)} submitLabel="Create record" />
      </Modal>

      <Modal open={modal !== null && modal.mode === 'pay'} title="Record Payment" onClose={() => setModal(null)}>
        {modal && modal.mode === 'pay' ? (
          <RecordForm
            fields={[
              { name: 'amount', label: 'Payment amount', type: 'number', required: true },
              { name: 'reference', label: 'Payment reference', placeholder: 'e.g. UTJ-92834' },
            ]}
            busy={busy}
            error={error}
            onSubmit={(values) => handleUpdate(values, modal.row, 'pay')}
            onCancel={() => setModal(null)}
            submitLabel="Post payment"
          />
        ) : null}
      </Modal>

      <Modal open={modal !== null && modal.mode === 'edit'} title="Edit Fee Record" onClose={() => setModal(null)}>
        {modal && modal.mode === 'edit' ? (
          <RecordForm
            fields={[
              { name: 'reference', label: 'Payment reference' },
              { name: 'dueDate', label: 'Due date', type: 'date' },
            ]}
            initial={{
              reference: modal.row.paymentReference ?? '',
              dueDate: modal.row.dueDate,
            }}
            busy={busy}
            error={error}
            onSubmit={(values) => handleUpdate(values, modal.row, 'edit')}
            onCancel={() => setModal(null)}
            submitLabel="Save changes"
          />
        ) : null}
      </Modal>
    </main>
  );
}

function formatMoney(value: string | number): string {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : String(value);
}
