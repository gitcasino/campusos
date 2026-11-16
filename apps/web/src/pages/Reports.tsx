// Reports page — real admin analytics aggregations (replaces the template's
// sample-data Analytics page; spec.md sections 5.1 metrics + §20/§30 data).

import { useEndpoint } from '../hooks/useResource';
import type { ReportAggregates } from '../api/types';
import { ErrorBanner, LoadingBar, PageHeader, TableCard } from '../components/ui';

export function ReportsPage() {
  const { data, loading: reportsLoading, error: reportsError, refresh: reportsRefresh } = useEndpoint<ReportAggregates>('/api/v1/ops/dashboard/reports');

  const feeTotals = data?.feeTotals ?? [];
  const totals = feeTotals.reduce(
    (acc, row) => ({ count: acc.count + row.count, due: acc.due + row.totalDue, paid: acc.paid + row.totalPaid }),
    { count: 0, due: 0, paid: 0 }
  );

  return (
    <div className="page-content" id="mainContent">
      <PageHeader title="Reports" subtitle="Aggregated, live institutional data — students per program, fee ledger totals, published results." />

      <LoadingBar show={reportsLoading} />
      {reportsError ? <ErrorBanner message={reportsError} onDismiss={reportsRefresh} /> : null}

      <div className="stats-grid">
        <div className="surface-card stat-card">
          <div className="stat-card-inner">
            <div className="stat-info">
              <h3>Fee records tracked</h3>
              <div className="stat-value">{totals.count}</div>
            </div>
          </div>
        </div>
        <div className="surface-card stat-card">
          <div className="stat-card-inner">
            <div className="stat-info">
              <h3>Total billed</h3>
              <div className="stat-value">₹ {totals.due.toFixed(0)}</div>
            </div>
          </div>
        </div>
        <div className="surface-card stat-card">
          <div className="stat-card-inner">
            <div className="stat-info">
              <h3>Total collected</h3>
              <div className="stat-value">₹ {totals.paid.toFixed(0)}</div>
            </div>
          </div>
        </div>
      </div>

      <TableCard<ReportAggregates['studentsPerProgram'][number]>
        title="Active students per program"
        empty={reportsLoading ? 'Loading…' : 'No program data yet.'}
        rows={data?.studentsPerProgram ?? []}
        columns={[
          { header: 'Program', render: (r) => `${r.programCode} — ${r.programName}` },
          { header: 'Active students', render: (r) => String(r.count) },
        ]}
      />

      <TableCard<ReportAggregates['feeTotals'][number]>
        title="Fee ledger by status"
        empty={reportsLoading ? 'Loading…' : 'No fee data yet.'}
        rows={feeTotals}
        columns={[
          { header: 'Status', render: (r) => r.status.replace(/_/g, ' ') },
          { header: 'Records', render: (r) => String(r.count) },
          { header: 'Billed', render: (r) => `₹ ${r.totalDue.toFixed(2)}` },
          { header: 'Collected', render: (r) => `₹ ${r.totalPaid.toFixed(2)}` },
        ]}
      />

      <TableCard<ReportAggregates['publishedResults'][number]>
        title="Published results by subject"
        empty={reportsLoading ? 'Loading…' : 'No published results yet.'}
        rows={data?.publishedResults ?? []}
        columns={[
          { header: 'Subject', render: (r) => `${r.subjectCode} — ${r.subjectName}` },
          { header: 'Published entries', render: (r) => String(r.publishedCount) },
        ]}
      />
    </div>
  );
}
