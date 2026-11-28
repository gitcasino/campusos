// Sidebar — application shell with role-filtered navigation
// (spec.md sections 3/12: UI adapts to role; the API remains authoritative).

import { NavLink, Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import type { JSX, ReactNode } from 'react';
import brand520Webp from '../assets/campusos_brand_520.webp';
import brand1040Webp from '../assets/campusos_brand_1040.webp';
import brand520Png from '../assets/campusos_brand_520.png';
import brand1040Png from '../assets/campusos_brand_1040.png';

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

/* ---- Icons (stroke icons) ---- */
const icon = (path: ReactNode) =>
  function Icon() {
    return (
      <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        {path}
      </svg>
    );
  };

const DashboardIcon = icon(
  <>
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" />
    <rect x="14" y="14" width="7" height="7" rx="1" />
  </>
);
const AssistantIcon = icon(
  <>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    <line x1="9" y1="9" x2="15" y2="9" />
    <line x1="9" y1="12.5" x2="12" y2="12.5" />
  </>
);
const ReportsIcon = icon(
  <>
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
  </>
);
const StudentsIcon = icon(
  <>
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </>
);
const FacultyIcon = icon(
  <>
    <rect x="2" y="7" width="20" height="14" rx="2" />
    <path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2" />
    <path d="M12 12v4" />
    <path d="M10 14h4" />
  </>
);
const CatalogIcon = icon(
  <>
    <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
    <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
  </>
);
const TimetableIcon = icon(
  <>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </>
);
const ExamIcon = icon(
  <>
    <path d="M9 11l3 3L22 4" />
    <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
  </>
);
const ResultsIcon = icon(
  <>
    <path d="M12 2L2 7l10 5 10-5-10-5z" />
    <path d="M2 17l10 5 10-5" />
    <path d="M2 12l10 5 10-5" />
  </>
);
const NotesIcon = icon(
  <>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="16" y1="13" x2="8" y2="13" />
    <line x1="16" y1="17" x2="8" y2="17" />
  </>
);
const AssignmentsIcon = icon(
  <>
    <path d="M20 6L9 17l-5-5" />
  </>
);
const SubmissionsIcon = icon(
  <>
    <path d="M21 8v13H3V8" />
    <path d="M1 3h22v5H1z" />
    <path d="M10 12h4" />
  </>
);
const CircularsIcon = icon(
  <>
    <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
    <path d="M13.73 21a2 2 0 0 1-3.46 0" />
  </>
);
const FeesIcon = icon(
  <>
    <path d="M6 3h12" />
    <path d="M6 8h12" />
    <path d="m6 13 8.5 8" />
    <path d="M6 13h3" />
    <path d="M9 13c6.667 0 6.667-10 0-10" />
  </>
);
const AuditIcon = icon(
  <>
    <path d="M12 8v4l3 3" />
    <circle cx="12" cy="12" r="10" />
  </>
);
const LogoutIcon = icon(
  <>
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </>
);

interface NavEntry {
  to: string;
  label: string;
  Icon: () => JSX.Element;
  roles: Array<'admin' | 'faculty' | 'student'>;
  badge?: string;
}

interface NavSection {
  title: string;
  entries: NavEntry[];
}

const NAV_SECTIONS: NavSection[] = [
  {
    title: 'Main Menu',
    entries: [
      { to: '/', label: 'Dashboard', Icon: DashboardIcon, roles: ['admin', 'faculty', 'student'] },
      { to: '/assistant', label: 'Assistant', Icon: AssistantIcon, roles: ['admin', 'faculty', 'student'], badge: 'AI' },
      { to: '/reports', label: 'Reports', Icon: ReportsIcon, roles: ['admin'] },
    ],
  },
  {
    title: 'People',
    entries: [
      { to: '/students', label: 'Students', Icon: StudentsIcon, roles: ['admin', 'faculty'] },
      { to: '/faculty', label: 'Faculty', Icon: FacultyIcon, roles: ['admin', 'faculty'] },
    ],
  },
  {
    title: 'Academics',
    entries: [
      { to: '/programs', label: 'Programs', Icon: CatalogIcon, roles: ['admin'] },
      { to: '/subjects', label: 'Subjects', Icon: CatalogIcon, roles: ['admin'] },
      { to: '/offerings', label: 'Offerings', Icon: CatalogIcon, roles: ['admin'] },
      { to: '/assignments-faculty', label: 'Faculty Subjects', Icon: FacultyIcon, roles: ['admin'] },
      { to: '/timetable', label: 'Timetable', Icon: TimetableIcon, roles: ['admin', 'faculty', 'student'] },
      { to: '/exams', label: 'Exams', Icon: ExamIcon, roles: ['admin', 'faculty', 'student'] },
    ],
  },
  {
    title: 'Learning',
    entries: [
      { to: '/results', label: 'Results', Icon: ResultsIcon, roles: ['admin', 'faculty', 'student'] },
      { to: '/notes', label: 'Notes', Icon: NotesIcon, roles: ['admin', 'faculty', 'student'] },
      { to: '/assignments', label: 'Assignments', Icon: AssignmentsIcon, roles: ['admin', 'faculty', 'student'] },
      { to: '/submissions', label: 'Submissions', Icon: SubmissionsIcon, roles: ['admin', 'faculty', 'student'] },
    ],
  },
  {
    title: 'Operations',
    entries: [
      { to: '/circulars', label: 'Circulars', Icon: CircularsIcon, roles: ['admin', 'faculty', 'student'] },
      { to: '/fees', label: 'Fees', Icon: FeesIcon, roles: ['admin', 'student'] },
      { to: '/audit', label: 'Audit', Icon: AuditIcon, roles: ['admin'] },
    ],
  },
];

export function Sidebar({ isOpen, onClose }: SidebarProps) {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const role = user?.role ?? 'student';

  const displayName = user?.name ?? '';
  const displayRole = `${role.charAt(0).toUpperCase()}${role.slice(1)}`;
  const initials = displayName
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const visibleSections = NAV_SECTIONS.map((section) => ({
    ...section,
    entries: section.entries.filter((entry) => entry.roles.includes(role)),
  })).filter((section) => section.entries.length > 0);
  const isDenseNav = visibleSections.reduce((count, section) => count + section.entries.length, 0) > 14;

  async function handleLogout() {
    onClose();
    try {
      await logout();
    } finally {
      navigate('/login');
    }
  }

  return (
    <aside className={`sidebar${isOpen ? ' open' : ''}${isDenseNav ? ' sidebar--dense' : ''}`} id="sidebar" aria-label="Main navigation">
      <div className="sidebar-header">
        <Link to="/" className="sidebar-brand" onClick={onClose} aria-label="CampusOS dashboard">
          <picture>
            <source type="image/webp" srcSet={`${brand520Webp} 520w, ${brand1040Webp} 1040w`} sizes="260px" />
            <img
              src={brand520Png}
              srcSet={`${brand520Png} 520w, ${brand1040Png} 1040w`}
              sizes="260px"
              width={520}
              height={173}
              alt="CampusOS"
            />
          </picture>
        </Link>
        <button type="button" className="sidebar-close" onClick={onClose} aria-label="Close navigation menu">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      <ul className="nav-menu">
        {visibleSections.map((section) => {
          return (
            <li className="nav-section" key={section.title}>
              <span className="nav-section-title">{section.title}</span>
              <ul>
                {section.entries.map((entry) => (
                  <li className="nav-item" key={entry.to}>
                    <NavLink
                      to={entry.to}
                      end={entry.to === '/'}
                      className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
                      onClick={onClose}
                    >
                      <entry.Icon />
                      {entry.label}
                      {entry.badge ? <span className="nav-badge">{entry.badge}</span> : null}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>

      <div className="sidebar-footer">
        <div className="sidebar-profile">
          <Link to="/settings" className="user-profile" onClick={onClose}>
            <div className="user-avatar">{initials}</div>
            <div className="user-info">
              <div className="user-name">{displayName}</div>
              <div className="user-role">{displayRole}</div>
            </div>
          </Link>
          <button
            type="button"
            className="sidebar-logout"
            onClick={handleLogout}
            title="Log out"
            aria-label="Log out"
          >
            <LogoutIcon />
          </button>
        </div>
      </div>
    </aside>
  );
}
