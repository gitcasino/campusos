// Dashboard page — live, role-aware metrics from the real API (spec 5.1).
// Admins see institutional KPIs + recent circulars; faculty see their
// subject scope; students see their own fees and last published results.

import { useAuth } from '../hooks/useAuth';
import { useEndpoint } from '../hooks/useResource';
import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { AdminDashboard, FacultyDashboard, StudentDashboard } from '../api/types';
import { DashboardIcon } from '../components/DashboardIcon';
import type { DashboardIconName } from '../components/DashboardIcon';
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
    <div className="page-content" id="mainContent">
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
    </div>
  );
}

function MetricCard({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: number | undefined;
  icon: DashboardIconName;
  tone: 'primary' | 'secondary';
}) {
  return (
    <div className="surface-card stat-card">
      <div className="stat-card-inner">
        <div className="stat-info">
          <h3>{label}</h3>
          <div className="stat-value">{value === undefined ? '—' : value.toLocaleString()}</div>
        </div>
        <div className={`stat-icon ${tone}`}>
          <DashboardIcon name={icon} />
        </div>
      </div>
    </div>
  );
}

function DashboardCardHeader({
  title,
  subtitle,
  icon,
  tone = 'primary',
  action,
}: {
  title: string;
  subtitle: string;
  icon: DashboardIconName;
  tone?: 'primary' | 'secondary';
  action?: ReactNode;
}) {
  return (
    <div className="card-header">
      <div className="card-header-lead">
        <span className={`card-header-icon ${tone}`}>
          <DashboardIcon name={icon} />
        </span>
        <div>
          <h2 className="card-title">{title}</h2>
          <p className="card-subtitle">{subtitle}</p>
        </div>
      </div>
      {action ? <div className="card-header-action">{action}</div> : null}
    </div>
  );
}

function MarksVisual({ obtained, max }: { obtained: number | string; max: number | string }) {
  const score = Number(obtained);
  const total = Number(max);
  const percentage = total > 0 && Number.isFinite(score) ? Math.max(0, Math.min(100, (score / total) * 100)) : 0;

  return (
    <div className="score-cell">
      <span>{String(obtained)} / {String(max)}</span>
      <span className="score-bar" aria-hidden="true">
        <span className="score-bar-fill" style={{ width: `${percentage}%` }} />
      </span>
    </div>
  );
}

function AdminView({ data }: { data: AdminDashboard | undefined }) {
  return (
    <>
      <section className="stats-grid" aria-label="Campus statistics">
        <MetricCard label="Active Students" value={data?.metrics.activeStudents} icon="students" tone="primary" />
        <MetricCard label="Faculty Members" value={data?.metrics.activeFaculty} icon="faculty" tone="secondary" />
        <MetricCard label="Active Programs" value={data?.metrics.programs} icon="programs" tone="primary" />
        <MetricCard label="Active Subjects" value={data?.metrics.activeSubjects} icon="subjects" tone="secondary" />
      </section>

      <section className="stats-grid" aria-label="Academic and finance statistics">
        <MetricCard label="Outstanding Fee Records" value={data?.metrics.outstandingFees} icon="billed" tone="secondary" />
        <MetricCard label="Overdue Records" value={data?.metrics.overdueFees} icon="overdue" tone="primary" />
        <MetricCard label="Upcoming Published Exams" value={data?.metrics.upcomingExams} icon="exams" tone="secondary" />
        <MetricCard label="Open Assignments" value={data?.metrics.activeAssignments} icon="assignments" tone="primary" />
      </section>

      <section className="content-grid">
        <div className="surface-card activity-card">
          <DashboardCardHeader
            title="Latest Circulars"
            subtitle="Most recent published notices"
            icon="circulars"
            action={<Link className="card-link" to="/circulars">View all</Link>}
          />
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
          subtitle="Latest system activity"
          icon={<DashboardIcon name="audit" />}
          iconTone="secondary"
          action={<Link className="card-link" to="/audit">Audit trail</Link>}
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
        <MetricCard label="Assigned Subjects" value={data?.subjectCount ?? 0} icon="subjects" tone="primary" />
        <MetricCard label="Classes Today" value={classes.length} icon="classes" tone="secondary" />
        <MetricCard label="Pending Grading" value={data?.pendingGrading ?? 0} icon="grading" tone="primary" />
        <MetricCard label="Draft Results" value={data?.draftResults ?? 0} icon="draft" tone="secondary" />
      </section>

      <section className="content-grid">
        <TableCard<(typeof classes)[number]>
          title="Today's classes"
          subtitle="Your teaching schedule for today"
          icon={<DashboardIcon name="classes" />}
          iconTone="secondary"
          action={<Link className="card-link" to="/timetable">Timetable</Link>}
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
          subtitle="Deadlines across your assigned subjects"
          icon={<DashboardIcon name="assignments" />}
          action={<Link className="card-link" to="/assignments">Assignments</Link>}
          rows={upcoming}
          empty={data ? 'Nothing due soon for your subjects.' : 'Loading…'}
          columns={[
            { header: 'Title', render: (r) => r.title },
            { header: 'Subject', render: (r) => r.subjectCode ?? r.subjectId },
            { header: 'Due', render: (r) => new Date(r.dueDate).toLocaleDateString() },
            { header: 'State', render: (r) => <StatusBadge value={r.publicationState} /> },
          ]}
        />

        <div className="surface-card activity-card">
          <DashboardCardHeader
            title="Latest Circulars"
            subtitle="Most recent published notices"
            icon="circulars"
            action={<Link className="card-link" to="/circulars">View all</Link>}
          />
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

        <div className="surface-card manage-card" aria-label="Teaching actions">
          <DashboardCardHeader
            title="Manage your courses"
            subtitle="Publish notes, collect submissions and enter results for your assigned subjects"
            icon="course"
          />
          <div className="manage-card-body">
            {subjects.length > 0 ? (
              <div className="subject-chip-list">
                {subjects.map((subject) => (
                  <span className="subject-chip" key={subject.subjectId} title={subject.subjectName}>
                    <DashboardIcon name="subjects" />
                    {subject.subjectCode}
                  </span>
                ))}
              </div>
            ) : (
              <p className="card-note">No subjects are assigned to your account yet.</p>
            )}
            {data?.message ? <p className="card-note">{data.message}</p> : null}
            <div className="course-action-grid">
              <Link className="course-action" to="/notes">
                <span className="course-action-icon primary">
                  <DashboardIcon name="draft" />
                </span>
                <span>
                  <strong>Notes</strong>
                  <small>Publish study material</small>
                </span>
              </Link>
              <Link className="course-action" to="/assignments">
                <span className="course-action-icon secondary">
                  <DashboardIcon name="assignments" />
                </span>
                <span>
                  <strong>Assignments</strong>
                  <small>Create and collect work</small>
                </span>
              </Link>
              <Link className="course-action" to="/results">
                <span className="course-action-icon secondary">
                  <DashboardIcon name="grading" />
                </span>
                <span>
                  <strong>Results</strong>
                  <small>Enter and publish marks</small>
                </span>
              </Link>
              <Link className="course-action" to="/timetable">
                <span className="course-action-icon primary">
                  <DashboardIcon name="classes" />
                </span>
                <span>
                  <strong>Timetable</strong>
                  <small>Review your schedule</small>
                </span>
              </Link>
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
        <MetricCard label="Total Billed" value={Math.round(data?.totalDue ?? 0)} icon="billed" tone="primary" />
        <MetricCard label="Total Paid" value={Math.round(data?.totalPaid ?? 0)} icon="paid" tone="secondary" />
        <MetricCard label="Outstanding Now" value={Math.round(outstanding)} icon="outstanding" tone="primary" />
        <MetricCard label="Published Results" value={results.length} icon="results" tone="secondary" />
      </section>

      <section className="content-grid">
        <TableCard<(typeof fees)[number]>
          title="Fee ledger"
          subtitle="Charges, payments and receipt status"
          icon={<DashboardIcon name="billed" />}
          action={<Link className="card-link" to="/fees">View fees</Link>}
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
          subtitle="Published marks and grades"
          icon={<DashboardIcon name="results" />}
          iconTone="secondary"
          action={<Link className="card-link" to="/results">All results</Link>}
          rows={results}
          empty={data ? 'No published results yet.' : 'Loading…'}
          columns={[
            { header: 'Subject', render: (r) => r.subjectCode ?? r.subjectId },
            { header: 'Type', render: (r) => r.assessmentType },
            { header: 'Marks', render: (r) => <MarksVisual obtained={r.marksObtained} max={r.maxMarks} /> },
            { header: 'Grade', render: (r) => r.grade ?? '—' },
          ]}
        />
      </section>
    </>
  );
}
