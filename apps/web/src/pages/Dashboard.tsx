// Dashboard page — live, role-aware metrics from the real API (spec 5.1).
// Admins see institutional KPIs + recent circulars; faculty see their
// subject scope; students see their own fees and last published results.

import { useAuth } from '../hooks/useAuth';
import { useEndpoint } from '../hooks/useResource';
import { Link } from 'react-router-dom';
import type { AdminDashboard, FacultyDashboard, StudentDashboard } from '../api/types';
import { LoadingBar, StatusBadge, TableCard } from '../components/ui';

export function Dashboard() {
  const { user } = useAuth();
  const { data, loading: dashboardLoading, error: dashboardError } = useEndpoint<AdminDashboard | FacultyDashboard | StudentDashboard>('/api/v1/ops/dashboard');

  const subtitleForRole = (): string => {
    switch (user?.role) {
      case 'admin':
        return 'Institutional overview — every figure on this page is queried live from CampusOS data.';
      case 'faculty':
        return 'Your teaching scope — totals come from your assigned subjects.';
      default:
        return 'Your campus at a glance — fees, results and assignments for your own records.';
    }
  };

  return (
    <>
      <LoadingBar show={dashboardLoading} />

      <div className="page-header">
        <div className="page-header-text">
          <h1 className="page-title">
            Welcome back{user?.name ? `, ${user.name}` : ''}
          </h1>
          <p className="page-subtitle">{subtitleForRole()}</p>
        </div>
        <div className="page-actions">
          <Link to="/assistant" className="card-btn">
            Ask the Campus Assistant
          </Link>
        </div>
      </div>

      {dashboardError ? <p className="form-error">{dashboardError}</p> : null}

      {user?.role === 'admin' ? (
        <AdminView data={data as AdminDashboard | undefined} />
      ) : user?.role === 'faculty' ? (
        <FacultyView data={data as FacultyDashboard | undefined} />
      ) : (
        <StudentView data={data as StudentDashboard | undefined} />
      )}
    </>
  );
}
function MetricCard({ label, value, iconClass }: { label: string; value: number | undefined; iconClass: 'cyan' | 'magenta' | 'purple' | 'success' }) {
  return (
    <div className="glass-card glass-card-3d stat-card">
      <div className="stat-card-inner">
        <div className="stat-info">
          <h3>{label}</h3>
          <div className="stat-value">{value === undefined ? '—' : value.toLocaleString()}</div>
        </div>
        <div className={`stat-icon ${iconClass}`}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
          </svg>
        </div>
      </div>
    </div>
  );
}

function AdminView({ data }: { data: AdminDashboard | undefined }) {
  return (
    <>
      <section className="stats-grid" aria-label="Campus statistics">
        <MetricCard label="Active Students" value={data?.metrics.activeStudents} iconClass="cyan" />
        <MetricCard label="Faculty Members" value={data?.metrics.activeFaculty} iconClass="magenta" />
        <MetricCard label="Active Programs" value={data?.metrics.programs} iconClass="purple" />
        <MetricCard label="Active Subjects" value={data?.metrics.activeSubjects} iconClass="success" />
      </section>

      <section className="stats-grid" aria-label="Academic and finance statistics">
        <MetricCard label="Outstanding Fee Records" value={data?.metrics.outstandingFees} iconClass="magenta" />
        <MetricCard label="Overdue Records" value={data?.metrics.overdueFees} iconClass="purple" />
        <MetricCard label="Upcoming Published Exams" value={data?.metrics.upcomingExams} iconClass="cyan" />
        <MetricCard label="Open Assignments" value={data?.metrics.activeAssignments} iconClass="success" />
      </section>

      <section className="content-grid">
        <div className="glass-card activity-card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Latest Circulars</h2>
              <p className="card-subtitle">Most recent published notices</p>
            </div>
          </div>
          <div className="activity-list">
            {(data?.recentCirculars ?? []).map((c) => (
              <div className="activity-item" key={c.id}>
                <div className="activity-content">
                  <p className="activity-text"><strong>{c.title}</strong></p>
                  <span className="activity-time">
                    {c.publishedAt ? new Date(c.publishedAt).toLocaleString() : 'unpublished'}
                  </span>
                </div>
              </div>
            ))}
            {data && data.recentCirculars.length === 0 ? (
              <p className="page-subtitle">No published circulars yet. Publish one from the Circulars page.</p>
            ) : null}
          </div>
        </div>

        <TableCard<AdminDashboard['recentAudit'][number]>
          title="Recent audit trail"
          rows={data?.recentAudit ?? []}
          columns={[
            { header: 'Time', render: (r) => new Date(r.createdAt).toLocaleString() },
            { header: 'Actor', render: (r) => r.actorName ?? r.actorUserId ?? 'system' },
            { header: 'Action', render: (r) => r.action },
          ]}
        />
      </section>
    </>
  );
}

function FacultyView({ data }: { data: FacultyDashboard | undefined }) {
  const classes = data?.todayClasses ?? [];
  const upcoming = data?.upcomingAssignments ?? [];
  const circulars = data?.recentCirculars ?? [];
  const subjects = data?.subjects ?? [];

  return (
    <>
      <section className="stats-grid" aria-label="Teaching scope statistics">
        <MetricCard label="Assigned Subjects" value={data?.subjectCount ?? 0} iconClass="cyan" />
        <MetricCard label="Classes Today" value={classes.length} iconClass="purple" />
        <MetricCard label="Pending Grading" value={data?.pendingGrading ?? 0} iconClass="magenta" />
        <MetricCard label="Draft Results" value={data?.draftResults ?? 0} iconClass="success" />
      </section>

      <section className="content-grid">
        <TableCard<(typeof classes)[number]>
          title="Today's classes"
          rows={classes}
          empty={data ? 'No classes scheduled today.' : 'Loading…'}
          columns={[
            { header: 'Time', render: (r) => `${r.startTime.slice(0, 5)} – ${r.endTime.slice(0, 5)}` },
            { header: 'Subject', render: (r) => `${r.subjectCode} · ${r.subjectName}` },
            { header: 'Course', render: (r) => r.courseCode ?? '—' },
            { header: 'Room', render: (r) => r.room ?? '—' },
          ]}
        />

        <TableCard<(typeof upcoming)[number]>
          title="Upcoming assignments"
          rows={upcoming}
          empty={data ? 'Nothing due soon for your subjects.' : 'Loading…'}
          columns={[
            { header: 'Title', render: (r) => r.title },
            { header: 'Subject', render: (r) => r.subjectCode ?? r.subjectId },
            { header: 'Due', render: (r) => new Date(r.dueDate).toLocaleDateString() },
            { header: 'State', render: (r) => <StatusBadge value={r.publicationState} /> },
          ]}
        />

        <div className="glass-card activity-card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Latest Circulars</h2>
              <p className="card-subtitle">Most recent published notices</p>
            </div>
          </div>
          <div className="activity-list">
            {circulars.map((c) => (
              <div className="activity-item" key={c.id}>
                <div className="activity-content">
                  <p className="activity-text"><strong>{c.title}</strong></p>
                  <span className="activity-time">
                    {c.publishedAt ? new Date(c.publishedAt).toLocaleString() : 'unpublished'}
                  </span>
                </div>
              </div>
            ))}
            {data && circulars.length === 0 ? (
              <p className="page-subtitle">No published circulars yet.</p>
            ) : null}
          </div>
        </div>
      </section>

      <section className="stats-grid" aria-label="Teaching actions">
        <div className="glass-card stat-card">
          <div className="stat-card-inner">
            <div className="stat-info">
              <h3>Manage your courses</h3>
              <p className="page-subtitle">
                You can publish notes, collect submissions and enter results only for your assigned subjects
                {subjects.length > 0 ? `: ${subjects.map((s) => s.subjectCode).join(', ')}` : ''}.
                {data?.message ? ` ${data.message}` : ''}
              </p>
              <div className="row-actions" style={{ marginTop: 'var(--space-3)' }}>
                <Link className="card-btn" to="/notes">Notes</Link>
                <Link className="card-btn" to="/assignments">Assignments</Link>
                <Link className="card-btn" to="/results">Results</Link>
                <Link className="card-btn" to="/timetable">Timetable</Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

function StudentView({ data }: { data: StudentDashboard | undefined }) {
  const fees = data?.fees ?? [];
  const results = data?.recentResults ?? [];
  const outstanding = fees.reduce(
    (sum, f) => sum + Math.max(0, Number(f.amountDue) - Number(f.amountPaid)),
    0
  );

  return (
    <>
      <section className="stats-grid" aria-label="Student statistics">
        <MetricCard label="Total Billed" value={Math.round(data?.totalDue ?? 0)} iconClass="purple" />
        <MetricCard label="Total Paid" value={Math.round(data?.totalPaid ?? 0)} iconClass="success" />
        <MetricCard label="Outstanding Now" value={Math.round(outstanding)} iconClass="magenta" />
        <MetricCard label="Published Results" value={results.length} iconClass="cyan" />
      </section>

      <section className="content-grid">
        <TableCard<(typeof fees)[number]>
          title="Fee ledger"
          rows={fees}
          empty={data ? 'No fee records yet.' : 'Loading…'}
          columns={[
            { header: 'Fee type', render: (f) => f.feeType },
            { header: 'Term', render: (f) => f.academicTerm },
            { header: 'Due', render: (f) => `₹ ${Number(f.amountDue).toFixed(0)}` },
            { header: 'Status', render: (f) => <StatusBadge value={f.status} /> },
          ]}
        />

        <TableCard<(typeof results)[number]>
          title="Recent published results"
          rows={results}
          empty={data ? 'No published results yet.' : 'Loading…'}
          columns={[
            { header: 'Subject', render: (r) => r.subjectCode ?? r.subjectId },
            { header: 'Type', render: (r) => r.assessmentType },
            { header: 'Marks', render: (r) => `${String(r.marksObtained)} / ${String(r.maxMarks)}` },
            { header: 'Grade', render: (r) => r.grade ?? '—' },
          ]}
        />
      </section>
    </>
  );
}
