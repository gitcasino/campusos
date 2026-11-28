import { lazy } from 'react';
import type { ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { Layout } from './components/Layout';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';

const AssistantPage = lazy(() => import('./pages/Assistant').then(({ AssistantPage }) => ({ default: AssistantPage })));
const ReportsPage = lazy(() => import('./pages/Reports').then(({ ReportsPage }) => ({ default: ReportsPage })));
const StudentsPage = lazy(() => import('./pages/Students').then(({ StudentsPage }) => ({ default: StudentsPage })));
const FacultyPage = lazy(() => import('./pages/Faculty').then(({ FacultyPage }) => ({ default: FacultyPage })));
const CatalogPage = lazy(() => import('./pages/Catalog').then(({ CatalogPage }) => ({ default: CatalogPage })));
const OfferingsPage = lazy(() => import('./pages/Offerings').then(({ OfferingsPage }) => ({ default: OfferingsPage })));
const TimetablePage = lazy(() => import('./pages/Timetable').then(({ TimetablePage }) => ({ default: TimetablePage })));
const ExamsPage = lazy(() => import('./pages/Exams').then(({ ExamsPage }) => ({ default: ExamsPage })));
const ResultsPage = lazy(() => import('./pages/Results').then(({ ResultsPage }) => ({ default: ResultsPage })));
const NotesPage = lazy(() => import('./pages/Notes').then(({ NotesPage }) => ({ default: NotesPage })));
const AssignmentsPage = lazy(() => import('./pages/Assignments').then(({ AssignmentsPage }) => ({ default: AssignmentsPage })));
const SubmissionsPage = lazy(() => import('./pages/Submissions').then(({ SubmissionsPage }) => ({ default: SubmissionsPage })));
const CircularsPage = lazy(() => import('./pages/Circulars').then(({ CircularsPage }) => ({ default: CircularsPage })));
const FeesPage = lazy(() => import('./pages/Fees').then(({ FeesPage }) => ({ default: FeesPage })));
const AuditPage = lazy(() => import('./pages/Audit').then(({ AuditPage }) => ({ default: AuditPage })));
const Settings = lazy(() => import('./pages/Settings').then(({ Settings }) => ({ default: Settings })));

/*
 * UI-level route guards for usability (spec.md 10.4 + section 4.2/4.3).
 * Server-side authorization remains authoritative — this only keeps the
 * browser UX sane: a URL opened by the wrong role lands on the dashboard
 * instead of a shell full of 403/empty errors.
 */
type Role = 'admin' | 'faculty' | 'student';

const ROUTE_ROLES: Record<string, Role[]> = {
  '/reports': ['admin'],
  '/students': ['admin', 'faculty'],
  '/faculty': ['admin', 'faculty'],
  '/programs': ['admin'],
  '/subjects': ['admin'],
  '/offerings': ['admin'],
  '/assignments-faculty': ['admin'],
  '/fees': ['admin', 'student'],
  '/audit': ['admin'],
};

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <span role="status" aria-live="polite" className="sr-only">Checking your session…</span>;
  }
  return user ? <>{children}</> : <Navigate to="/login" replace />;
}

function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <span role="status" aria-live="polite" className="sr-only">Checking your access…</span>;
  }
  if (!user || !roles.includes(user.role)) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            path="/"
            element={
              <RequireAuth>
                <Layout />
              </RequireAuth>
            }
          >
            <Route index element={<Dashboard />} />
            <Route path="assistant" element={<AssistantPage />} />
            <Route
              path="reports"
              element={
                <RequireRole roles={ROUTE_ROLES['/reports']}>
                  <ReportsPage />
                </RequireRole>
              }
            />
            <Route
              path="students"
              element={
                <RequireRole roles={ROUTE_ROLES['/students']}>
                  <StudentsPage managed />
                </RequireRole>
              }
            />
            <Route
              path="faculty"
              element={
                <RequireRole roles={ROUTE_ROLES['/faculty']}>
                  <FacultyPage />
                </RequireRole>
              }
            />
            <Route
              path="programs"
              element={
                <RequireRole roles={ROUTE_ROLES['/programs']}>
                  <CatalogPage tab="programs" />
                </RequireRole>
              }
            />
            <Route
              path="subjects"
              element={
                <RequireRole roles={ROUTE_ROLES['/subjects']}>
                  <CatalogPage tab="subjects" />
                </RequireRole>
              }
            />
            <Route
              path="offerings"
              element={
                <RequireRole roles={ROUTE_ROLES['/offerings']}>
                  <OfferingsPage tab="offerings" />
                </RequireRole>
              }
            />
            <Route
              path="assignments-faculty"
              element={
                <RequireRole roles={ROUTE_ROLES['/assignments-faculty']}>
                  <OfferingsPage tab="assignments" />
                </RequireRole>
              }
            />
            <Route path="timetable" element={<TimetablePage />} />
            <Route path="exams" element={<ExamsPage />} />
            <Route path="results" element={<ResultsPage />} />
            <Route path="notes" element={<NotesPage />} />
            <Route path="assignments" element={<AssignmentsPage />} />
            <Route path="submissions" element={<SubmissionsPage />} />
            <Route path="circulars" element={<CircularsPage />} />
            <Route
              path="fees"
              element={
                <RequireRole roles={ROUTE_ROLES['/fees']}>
                  <FeesPage />
                </RequireRole>
              }
            />
            <Route
              path="audit"
              element={
                <RequireRole roles={ROUTE_ROLES['/audit']}>
                  <AuditPage />
                </RequireRole>
              }
            />
            <Route path="settings" element={<Settings />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
