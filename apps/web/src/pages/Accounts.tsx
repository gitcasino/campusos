// Accounts page — admin-only account directory: role assignment, direct
// account creation (staff provisioning), password reset, disable/enable and
// deletion. Every action here is an authorized, audited server action.

import { useState } from 'react';
import { useResource } from '../hooks/useResource';
import { useAuth } from '../hooks/useAuth';
import { del, patch, post } from '../api/client';
import type { AdminUser } from '../api/types';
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
} from '../components/ui';

export function AccountsPage() {
  const { user } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null);
  const [actionStatus, setActionStatus] = useState('');

  const accounts = useResource<AdminUser>('/api/v1/people/admin/users');

  async function runAction(action: () => Promise<unknown>, successMessage?: string) {
    setError(null);
    setBusy(true);
    try {
      await action();
      if (successMessage) setActionStatus(successMessage);
      accounts.refresh();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleRoleChange(account: AdminUser, role: AdminUser['role']) {
    setError(null);
    if (account.role === role) return;
    try {
      await patch(`/api/v1/people/admin/users/${account.id}/role`, { role });
      accounts.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleCreate(values: Record<string, string>) {
    const payload: Record<string, string> = {
      name: values.name.trim(),
      email: values.email.trim(),
      password: values.password,
      role: values.role,
    };
    // Optional profile hints only when provided (empty strings would fail
    // the API's min-length validation).
    if (values.staffId?.trim()) payload.staffId = values.staffId.trim();
    if (values.department?.trim()) payload.department = values.department.trim();

    const ok = await runAction(
      () => post('/api/v1/people/admin/users', payload),
      `Account created for ${payload.email}.`
    );
    if (ok) setCreateOpen(false);
  }

  async function handleResetPassword(values: Record<string, string>) {
    if (!resetTarget) return;
    const ok = await runAction(
      () =>
        post('/api/v1/auth/reset-password', {
          userId: resetTarget.id,
          newPassword: values.newPassword,
        }),
      `Password reset for ${resetTarget.email}; their sessions were revoked.`
    );
    if (ok) setResetTarget(null);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const ok = await runAction(() => del(`/api/v1/people/admin/users/${target.id}`), `Account ${target.email} deleted.`);
    if (ok) setDeleteTarget(null);
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title="Accounts"
        subtitle="User accounts and their roles. Every change here is an authorized, audited server action."
        actions={
          <button type="button" className="btn-primary" onClick={() => { setError(null); setCreateOpen(true); }}>
            Create Account
          </button>
        }
      />

      <LoadingBar show={accounts.loading || busy} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
      {actionStatus ? (
        <p className="sample-note" role="status" style={{ color: 'var(--success)' }} onClick={() => setActionStatus('')}>
          {actionStatus}
        </p>
      ) : null}

      <div className="filters-row">
        <SearchInput value={searchInput} onChange={(value) => { setSearchInput(value); accounts.setSearch(value); }} placeholder="Search accounts…" />
      </div>

      <TableCard<AdminUser>
        title={`Accounts (${accounts.total})`}
        empty={accounts.error ? 'Could not load accounts.' : 'No accounts match.'}
        rows={accounts.data}
        columns={[
          { header: 'Name', render: (r) => r.name },
          { header: 'Email', render: (r) => r.email },
          {
            header: 'Role',
            render: (r) =>
              r.id === user?.id ? (
                <StatusBadge value={r.role} />
              ) : (
                <select
                  className="filter-select"
                  value={r.role}
                  onChange={(e) => handleRoleChange(r, e.target.value as AdminUser['role'])}
                  aria-label={`Role for ${r.name}`}
                >
                  <option value="student">student</option>
                  <option value="faculty">faculty</option>
                  <option value="admin">admin</option>
                </select>
              ),
          },
          {
            header: 'Status',
            render: (r) => <StatusBadge value={r.disabledAt ? 'disabled' : 'active'} />,
          },
          { header: 'Joined', render: (r) => new Date(r.createdAt).toLocaleDateString() },
          {
            header: 'Actions',
            render: (r) => {
              if (r.id === user?.id) {
                return <span className="badge badge-muted">you</span>;
              }
              return (
                <div className="btn-group" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  {r.disabledAt ? (
                    <button
                      type="button"
                      className="card-btn"
                      style={{ padding: '6px 12px' }}
                      onClick={() => runAction(() => post(`/api/v1/people/admin/users/${r.id}/enable`, {}), `Account ${r.email} enabled.`)}
                    >
                      Enable
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="card-btn"
                      style={{ padding: '6px 12px' }}
                      onClick={() => runAction(() => post(`/api/v1/people/admin/users/${r.id}/disable`, {}), `Account ${r.email} disabled.`)}
                    >
                      Disable
                    </button>
                  )}
                  <button
                    type="button"
                    className="card-btn"
                    style={{ padding: '6px 12px' }}
                    onClick={() => { setError(null); setResetTarget(r); }}
                  >
                    Reset Password
                  </button>
                  <button
                    type="button"
                    className="card-btn"
                    style={{ padding: '6px 12px' }}
                    onClick={() => { setError(null); setDeleteTarget(r); }}
                  >
                    Delete
                  </button>
                </div>
              );
            },
          },
        ]}
      />

      <Pagination page={accounts.page} pageSize={accounts.pageSize} total={accounts.total} onPage={accounts.setPage} onPageSize={accounts.setPageSize} />

      <Modal open={createOpen} title="Create Account" onClose={() => { setCreateOpen(false); setError(null); }}>
        <RecordForm
          fields={[
            { name: 'name', label: 'Full Name', required: true, placeholder: 'e.g. Ananya Rao' },
            { name: 'email', label: 'Email', type: 'email', required: true, placeholder: 'name@campusdemo.edu' },
            { name: 'password', label: 'Password', type: 'password', required: true, placeholder: 'At least 8 characters' },
            {
              name: 'role',
              label: 'Role',
              type: 'select',
              required: true,
              options: [
                { value: 'student', label: 'student' },
                { value: 'faculty', label: 'faculty' },
                { value: 'admin', label: 'admin' },
              ],
            },
            { name: 'staffId', label: 'Staff ID (faculty only, auto if blank)', placeholder: 'STF-…' },
            { name: 'department', label: 'Department (faculty only)', placeholder: 'e.g. Computer Science' },
          ]}
          error={error}
          busy={busy}
          submitLabel="Create Account"
          onSubmit={(values) => void handleCreate(values)}
          onCancel={() => { setCreateOpen(false); setError(null); }}
        />
      </Modal>

      <Modal
        open={resetTarget !== null}
        title={resetTarget ? `Reset Password — ${resetTarget.name}` : 'Reset Password'}
        onClose={() => { setResetTarget(null); setError(null); }}
      >
        <p className="sample-note">
          The new password takes effect immediately and every existing session for this account is revoked.
        </p>
        <RecordForm
          fields={[
            { name: 'newPassword', label: 'New Password', type: 'password', required: true, placeholder: 'At least 8 characters' },
          ]}
          error={error}
          busy={busy}
          submitLabel="Reset Password"
          onSubmit={(values) => void handleResetPassword(values)}
          onCancel={() => { setResetTarget(null); setError(null); }}
        />
      </Modal>

      <Modal
        open={deleteTarget !== null}
        title={deleteTarget ? `Delete Account — ${deleteTarget.name}` : 'Delete Account'}
        onClose={() => { setDeleteTarget(null); setError(null); }}
      >
        <p className="sample-note">
          Permanently deletes <strong>{deleteTarget?.email}</strong>. Accounts with dependent academic records cannot be
          deleted — disable them instead. This action is audited and cannot be undone.
        </p>
        {error ? <span className="form-error">{error}</span> : null}
        <div className="form-actions">
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => { setDeleteTarget(null); setError(null); }}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void handleDelete()}>
            {busy ? 'Deleting…' : 'Delete Account'}
          </button>
        </div>
      </Modal>
    </main>
  );
}
