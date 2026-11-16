import { useEffect, useState } from 'react';
import { Outlet, useLocation, Link } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Navbar } from './Navbar';
import type { ReactNode } from 'react';

interface RouteMeta {
  title: string;
  breadcrumb?: ReactNode;
  searchPlaceholder?: string;
}

/*
 * Per-route navbar declarations. Inner pages carry a breadcrumb exactly like
 * the template pages (users.html, analytics.html, settings.html).
 */
const ROUTE_META: Record<string, RouteMeta> = {
  '/': { title: 'Dashboard Overview', searchPlaceholder: 'Search anything...' },
  '/assistant': {
    title: 'Campus Assistant',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Assistant</span>
      </>
    ),
    searchPlaceholder: 'Ask something...',
  },
  '/reports': {
    title: 'Reports',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Reports</span>
      </>
    ),
    searchPlaceholder: 'Search reports...',
  },
  '/students': {
    title: 'Students',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Students</span>
      </>
    ),
  },
  '/faculty': {
    title: 'Faculty',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Faculty</span>
      </>
    ),
  },
  '/accounts': {
    title: 'Accounts',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Accounts</span>
      </>
    ),
  },
  '/programs': {
    title: 'Programs',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Programs</span>
      </>
    ),
  },
  '/subjects': {
    title: 'Subjects',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Subjects</span>
      </>
    ),
  },
  '/offerings': {
    title: 'Offerings',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Offerings</span>
      </>
    ),
  },
  '/assignments-faculty': {
    title: 'Faculty Subjects',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Faculty Subjects</span>
      </>
    ),
  },
  '/audit': {
    title: 'Audit Trail',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Audit</span>
      </>
    ),
  },
  '/timetable': {
    title: 'Timetable',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Timetable</span>
      </>
    ),
  },
  '/exams': {
    title: 'Exams',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Exams</span>
      </>
    ),
  },
  '/results': {
    title: 'Results',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Results</span>
      </>
    ),
  },
  '/notes': {
    title: 'Notes',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Notes</span>
      </>
    ),
  },
  '/assignments': {
    title: 'Assignments',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Assignments</span>
      </>
    ),
  },
  '/submissions': {
    title: 'Submissions',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Submissions</span>
      </>
    ),
  },
  '/circulars': {
    title: 'Circulars',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Circulars</span>
      </>
    ),
  },
  '/fees': {
    title: 'Fees',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Fees</span>
      </>
    ),
  },
  '/settings': {
    title: 'Settings',
    breadcrumb: (
      <>
        <Link to="/">Dashboard</Link>
        <span>/</span>
        <span>Settings</span>
      </>
    ),
    searchPlaceholder: 'Search settings...',
  },
};

const FALLBACK_META: RouteMeta = { title: 'Dashboard Overview' };

/**
 * Application shell: a fixed white sidebar, a sticky utility bar and a
 * white-dominant content canvas. The navbar context is declared per route.
 */
export function Layout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const location = useLocation();
  const meta = ROUTE_META[location.pathname] ?? FALLBACK_META;

  // Mirror of the template script's mobile-menu behavior: toggle from the
  // floating button, close when clicking outside the sidebar.
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      const sidebar = document.getElementById('sidebar');
      const toggle = document.querySelector('.mobile-menu-toggle');
      if (
        sidebar?.classList.contains('open') &&
        !sidebar.contains(e.target as Node) &&
        !(toggle && toggle.contains(e.target as Node))
      ) {
        setSidebarOpen(false);
      }
    }
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  // Drawer behavior only: lock the page behind it, close on Escape, and
  // release the lock if the viewport grows back to the desktop shell.
  useEffect(() => {
    document.body.classList.toggle('menu-open', sidebarOpen);
    const desktop = window.matchMedia('(min-width: 1081px)');
    function handleChange(event: MediaQueryListEvent) {
      if (event.matches) setSidebarOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setSidebarOpen(false);
    }
    desktop.addEventListener('change', handleChange);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.classList.remove('menu-open');
      desktop.removeEventListener('change', handleChange);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [sidebarOpen]);

  return (
    <>
      <div className="dashboard">
        <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

        <main className="main-content">
          <Navbar title={meta.title} breadcrumb={meta.breadcrumb} searchPlaceholder={meta.searchPlaceholder} />
          <Outlet />
          <footer className="site-footer">
            <p>Copyright © 2026 CampusOS · College Management System</p>
          </footer>
        </main>
      </div>

      {sidebarOpen ? (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Close navigation menu"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}

      {/* Mobile Menu Toggle */}
      <button
        type="button"
        className="mobile-menu-toggle"
        aria-label={sidebarOpen ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={sidebarOpen}
        aria-controls="sidebar"
        onClick={() => setSidebarOpen((open) => !open)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <line x1="3" y1="12" x2="21" y2="12" />
          <line x1="3" y1="6" x2="21" y2="6" />
          <line x1="3" y1="18" x2="21" y2="18" />
        </svg>
      </button>
    </>
  );
}
