import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { get, isAbortError } from '../api/client';
import type { SearchRow } from '../api/types';

interface NavbarProps {
  title: string;
  breadcrumb?: ReactNode;
  searchPlaceholder?: string;
}

/**
 * Top utility bar: workspace context/breadcrumb, global search, and the
 * circulars notification shortcut.
 *
 * The search box is wired to GET /api/v1/ops/search (role-scoped results,
 * debounced) with a keyboard-navigable result popover.
 */
export function Navbar({ title, breadcrumb, searchPlaceholder = 'Search anything...' }: NavbarProps) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchRow[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  // Debounced fetch; stale responses are dropped via the cancelled flag.
  // Query-length transitions and keyboard-highlight resets happen in the
  // input handler / async callbacks so this effect never sets state
  // synchronously (react-hooks/set-state-in-effect).
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      get<{ results: SearchRow[] }>(`/api/v1/ops/search?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
        .then((response) => {
          if (cancelled) return;
          setResults(response.results);
          setActiveIndex(-1);
        })
        .catch((err: unknown) => {
          if (cancelled || isAbortError(err)) return;
          setResults([]);
          setActiveIndex(-1);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query]);

  // Close the popover when clicking outside the search box.
  useEffect(() => {
    function handleMouseDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, []);

  function goTo(result: SearchRow) {
    setOpen(false);
    setQuery('');
    setResults([]);
    setActiveIndex(-1);
    setSearching(false);
    navigate(result.to);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!open || results.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (index <= 0 ? results.length - 1 : index - 1));
    } else if (event.key === 'Enter') {
      const target = results[activeIndex >= 0 ? activeIndex : 0];
      if (target) {
        event.preventDefault();
        goTo(target);
      }
    }
  }

  const trimmed = query.trim();
  const popoverOpen = open && trimmed.length >= 2;

  return (
    <nav className="navbar">
      <div className="navbar-context">
        <span className="navbar-eyebrow">CampusOS Workspace</span>
        {breadcrumb ? <div className="page-breadcrumb">{breadcrumb}</div> : <span className="navbar-section">{title}</span>}
      </div>

      <div className="navbar-right">
        <div className="search-box" ref={containerRef}>
          <svg className="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="text"
            className="search-input"
            placeholder={searchPlaceholder}
            aria-label="Search"
            value={query}
            onChange={(event) => {
              const value = event.target.value;
              setQuery(value);
              if (value.trim().length >= 2) {
                setSearching(true);
              } else {
                setResults([]);
                setActiveIndex(-1);
                setSearching(false);
              }
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={handleKeyDown}
          />
          {popoverOpen ? (
            <ul className="search-popover" role="listbox" aria-label="Search results">
              {searching && results.length === 0 ? (
                <li className="search-popover-empty">Searching…</li>
              ) : results.length === 0 ? (
                <li className="search-popover-empty">No matches for “{trimmed}”</li>
              ) : (
                results.map((result, index) => (
                  <li
                    className={`search-popover-item${index === activeIndex ? ' is-active' : ''}`}
                    key={`${result.type}-${result.to}-${index}`}
                    role="option"
                    aria-selected={index === activeIndex}
                    onMouseDown={(event) => {
                      // mousedown beats the outside-click handler; the
                      // row still needs to navigate.
                      event.preventDefault();
                      goTo(result);
                    }}
                  >
                    <span className="search-popover-type">{result.type}</span>
                    <span className="search-popover-label">{result.label}</span>
                    <span className="search-popover-detail">{result.detail}</span>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </div>

        <div className="navbar-actions">
          <Link className="navbar-action" to="/circulars" aria-label="View circulars" title="Circulars">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
          </Link>
        </div>
      </div>
    </nav>
  );
}
