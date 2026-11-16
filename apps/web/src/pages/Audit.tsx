// Audit page — admin-only operational trail (no ordinary user may view
// audit data, spec.md sections 14.1/5.13.2).

import { useResource } from '../hooks/useResource';
import type { AuditEvent } from '../api/types';
import { LoadingBar, PageHeader, Pagination, TableCard } from '../components/ui';

export function AuditPage() {
  const audit = useResource<AuditEvent>('/api/v1/ops/audit');

  return (
    <div className="page-content" id="mainContent">
      <PageHeader title="Audit" subtitle="Chronological record of who did what. Entry writes never block the action itself." />

      <LoadingBar show={audit.loading} />

      <TableCard<AuditEvent>
        title={`Audit trail (${audit.total})`}
        empty={audit.error ? 'Could not load the audit log.' : 'No audit events yet.'}
        rows={audit.data}
        columns={[
          { header: 'Time', render: (r) => new Date(r.createdAt).toLocaleString() },
          { header: 'Actor', render: (r) => r.actorName ?? r.actorUserId ?? 'system' },
          { header: 'Action', render: (r) => <span className="code-cell">{r.action}</span> },
          { header: 'Resource', render: (r) => (r.resourceId ? `${r.resourceType}:${r.resourceId.slice(0, 8)}…` : r.resourceType) },
          {
            header: 'Metadata',
            render: (r) => (
              <span className="cell-clip">
                {r.metadata ? JSON.stringify(r.metadata) : '—'}
              </span>
            ),
          },
        ]}
      />

      <Pagination page={audit.page} pageSize={audit.pageSize} total={audit.total} onPage={audit.setPage} onPageSize={audit.setPageSize} />
    </div>
  );
}
