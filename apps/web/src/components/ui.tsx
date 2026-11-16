// Shared CRUD/list-building blocks used by the domain pages.
// Built from the shared CampusOS surface-card, table, form and button classes.

import type { ReactNode } from 'react';
import { ApiError } from '../api/client';

// ---------------------------------------------------------------------
// Page header
// ---------------------------------------------------------------------

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div className="page-header-text">
        <h1 className="page-title">{title}</h1>
        {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------
// Table card
// ---------------------------------------------------------------------

export interface Column<T> {
  header: string;
  render: (row: T) => ReactNode;
}

export function TableCard<T>({
  title,
  subtitle,
  icon,
  iconTone = 'primary',
  action,
  columns,
  rows,
  empty,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  iconTone?: 'primary' | 'secondary';
  action?: ReactNode;
  columns: Array<Column<T>>;
  rows: T[];
  empty?: string;
}) {
  return (
    <div className="surface-card table-card">
      <div className="card-header">
        <div className="card-header-lead">
          {icon ? <span className={`card-header-icon ${iconTone}`}>{icon}</span> : null}
          <div>
            <h2 className="card-title">{title}</h2>
            {subtitle ? <p className="card-subtitle">{subtitle}</p> : null}
          </div>
        </div>
        {action ? <div className="card-header-action">{action}</div> : null}
      </div>
      <div className="table-wrapper">
        <table>
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.header}>{col.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="table-empty">
                  {empty ?? 'No records'}
                </td>
              </tr>
            ) : (
              rows.map((row, index) => (
                <tr key={index}>
                  {columns.map((col) => (
                    <td key={col.header}>{col.render(row)}</td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// Status / state badges
// ---------------------------------------------------------------------

const badgeToneMap: Record<string, string> = {
  active: 'success',
  published: 'success',
  paid: 'success',
  returned: 'success',
  submitted: 'info',
  partially_paid: 'info',
  draft: 'info',
  on_leave: 'info',
  late: 'warning',
  unpaid: 'warning',
  suspended: 'warning',
  not_submitted: 'warning',
  overdue: 'danger',
  withdrawn: 'danger',
  terminated: 'danger',
  disabled: 'danger',
  archived: 'muted',
  graduated: 'muted',
  retired: 'muted',
};

export function StatusBadge({ value }: { value: string }) {
  const tone = badgeToneMap[value] ?? 'muted';
  return <span className={`badge badge-${tone}`}>{value.replace(/_/g, ' ')}</span>;
}

// ---------------------------------------------------------------------
// Pagination
// ---------------------------------------------------------------------

export function Pagination({ page, pageSize, total, onPage, onPageSize }: { page: number; pageSize: number; total: number; onPage: (page: number) => void; onPageSize?: (size: number) => void }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) return null;

  return (
    <div className="pagination" role="navigation" aria-label="Table pagination">
      {onPageSize ? (
        <label className="pagination-size">
          <span className="pagination-status">Rows</span>
          <select
            className="filter-select"
            aria-label="Rows per page"
            value={pageSize}
            onChange={(event) => onPageSize(Number(event.target.value))}
          >
            {[10, 20, 50, 100].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <button type="button" className="pagination-btn" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <polyline points="15 18 9 12 15 6" />
        </svg>
      </button>
      <span className="pagination-status">
        Page {page} of {totalPages}
      </span>
      <button type="button" className="pagination-btn" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <polyline points="9 6 15 12 9 18" />
        </svg>
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------
// Search input
// ---------------------------------------------------------------------

export function SearchInput({ value, onChange, placeholder = 'Search…' }: { value: string; onChange: (value: string) => void; placeholder?: string }) {
  return (
    <div className="search-box">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="11" cy="11" r="8" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" />
      </svg>
      <input
        type="search"
        className="search-input"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------
// Loading / error / empty states
// ---------------------------------------------------------------------

export function LoadingBar({ show }: { show: boolean }) {
  if (!show) return null;
  return <div className="loading-bar" aria-hidden="true" />;
}

export function ErrorBanner({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  return (
    <div className="error-banner" role="alert">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="8" x2="12" y2="12" />
        <line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
      <span>{message}</span>
      {onDismiss ? (
        <button type="button" className="banner-dismiss" onClick={onDismiss} aria-label="Dismiss error">
          ✕
        </button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------

export function Modal({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="surface-card modal-card" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">{title}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close dialog">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// Record form (field descriptors → template form classes)
// ---------------------------------------------------------------------

export interface FieldDef {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'date' | 'email' | 'select' | 'textarea' | 'password';
  options?: Array<{ value: string; label: string }>;
  required?: boolean;
  placeholder?: string;
}

export function RecordForm({ fields, initial, error, busy, submitLabel = 'Save', onSubmit, onCancel }: {
  fields: FieldDef[];
  initial?: Record<string, string>;
  error: string | null;
  busy: boolean;
  submitLabel?: string;
  onSubmit: (values: Record<string, string>) => void;
  onCancel: () => void;
}) {
  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      values[key] = typeof value === 'string' ? value : '';
    }
    onSubmit(values);
  }

  return (
    <form className="settings-form" onSubmit={handleSubmit}>
      {fields.map((field) => {
        const id = `field-${field.name}`;
        return (
          <div className="form-group" key={field.name}>
            <label htmlFor={id}>{field.label}</label>
            {field.type === 'select' ? (
              <select id={id} name={field.name} required={field.required} defaultValue={initial?.[field.name] ?? ''}>
                <option value="">— select —</option>
                {(field.options ?? []).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            ) : field.type === 'textarea' ? (
              <textarea id={id} name={field.name} placeholder={field.placeholder} required={field.required} rows={3} defaultValue={initial?.[field.name] ?? ''} />
            ) : (
              <input
                id={id}
                name={field.name}
                type={field.type ?? 'text'}
                placeholder={field.placeholder}
                required={field.required}
                step={field.type === 'number' ? 'any' : undefined}
                defaultValue={initial?.[field.name] ?? ''}
              />
            )}
          </div>
        );
      })}
      {error ? <span className="form-error">{error}</span> : null}
      <div className="form-actions">
        <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------
// Error helpers
// ---------------------------------------------------------------------

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return err.message;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return 'Something went wrong';
}
