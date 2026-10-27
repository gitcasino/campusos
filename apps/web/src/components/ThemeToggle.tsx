import { useEffect, useState } from 'react';

interface ThemeToggleProps {
  variant?: 'navbar' | 'float';
}

type Theme = 'light' | 'dark';

export const THEME_EVENT = 'campusos:theme-change';

// The document attribute is the single source of truth (no-flash init writes
// it before first paint); always read it live rather than caching in state.
export function getDocumentTheme(): Theme {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

export function setDocumentTheme(next: Theme) {
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme', next);
  // Broadcast so every mounted toggle (navbar, floating, Settings select)
  // re-renders from the same authoritative value.
  window.dispatchEvent(new CustomEvent<Theme>(THEME_EVENT, { detail: next }));
}

function useDocumentTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(getDocumentTheme);

  useEffect(() => {
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<Theme>).detail;
      setTheme(detail === 'light' ? 'light' : 'dark');
    };
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);

  function toggle() {
    const next = getDocumentTheme() === 'light' ? 'dark' : 'light';
    setDocumentTheme(next);
    setTheme(next);
  }

  return [theme, toggle];
}

function SunIcon() {
  return (
    <svg className="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" /><path d="M12 20v2" />
      <path d="M4.93 4.93l1.41 1.41" /><path d="M17.66 17.66l1.41 1.41" />
      <path d="M2 12h2" /><path d="M20 12h2" />
      <path d="M6.34 17.66l-1.41 1.41" /><path d="M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg className="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

/**
 * Template theme-toggle (templatemo-glass-admin-script.js initThemeToggle):
 * swaps the sun/moon icons and persists the choice in localStorage['theme'].
 * `variant="navbar"` renders the .nav-btn version used in the dashboard
 * navbar; `variant="float"` renders the floating .theme-toggle-float used on
 * the login/register pages.
 */
export function ThemeToggle({ variant = 'navbar' }: ThemeToggleProps) {
  const [theme, toggleTheme] = useDocumentTheme();
  const isLight = theme === 'light';

  return (
    <button
      className={variant === 'navbar' ? 'nav-btn' : 'theme-toggle-float'}
      onClick={toggleTheme}
      title="Toggle Light/Dark Mode"
      aria-label="Toggle Light/Dark Mode"
      aria-pressed={isLight}
    >
      <SunIcon />
      <MoonIcon />
    </button>
  );
}
