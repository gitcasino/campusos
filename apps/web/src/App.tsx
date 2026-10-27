import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { Layout } from './components/Layout';
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { Dashboard } from './pages/Dashboard';
import { AssistantPage } from './pages/Assistant';
import { ReportsPage } from './pages/Reports';
import { StudentsPage } from './pages/Students';
import { FacultyPage } from './pages/Faculty';
import { AccountsPage } from './pages/Accounts';
import { CatalogPage } from './pages/Catalog';
import { OfferingsPage } from './pages/Offerings';
import { TimetablePage } from './pages/Timetable';
import { ExamsPage } from './pages/Exams';
import { ResultsPage } from './pages/Results';
import { NotesPage } from './pages/Notes';
import { AssignmentsPage } from './pages/Assignments';
import { SubmissionsPage } from './pages/Submissions';
import { CircularsPage } from './pages/Circulars';
import { FeesPage } from './pages/Fees';
import { AuditPage } from './pages/Audit';
import { Settings } from './pages/Settings';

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
  '/accounts': ['admin'],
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
    return null;
  }
  return user ? <>{children}</> : <Navigate to="/login" replace />;
}

function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return null;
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
          <Route path="/register" element={<Register />} />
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
              path="accounts"
              element={
                <RequireRole roles={ROUTE_ROLES['/accounts']}>
                  <AccountsPage />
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
