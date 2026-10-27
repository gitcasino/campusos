import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { ThemeToggle } from '../components/ThemeToggle';

/*
 * Login page — faithful port of template/login.html. Real form behavior
 * posts to the CampusOS auth API through useAuth (Better Auth backend).
 * Social/OAuth logins are intentionally absent: CampusOS authentication is
 * email/password only per spec (§4).
 */

export function Login() {
  const navigate = useNavigate();
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setHint('');
    setLoading(true);

    try {
      await login(email, password);
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid email or password');
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      {/* Animated Background */}
      <div className="background" />
      <div className="orb orb-1" />
      <div className="orb orb-2" />
      <div className="orb orb-3" />

      <div className="login-page">
        {/* Theme Toggle */}
        <ThemeToggle variant="float" />

        <div className="login-container">
          <div className="login-card">
            <div className="login-header">
              <div className="login-logo">
                <img src="/campusos_favicon.png" alt="CampusOS logo" />
              </div>
              <h1 className="login-title">Welcome Back</h1>
              <p className="login-subtitle">Sign in to continue to CampusOS</p>
            </div>

            <form onSubmit={handleSubmit} noValidate>
              {error && (
                <div className="form-error" role="alert" aria-live="polite">
                  {error}
                </div>
              )}
              {hint && <div className="form-info">{hint}</div>}

              <div className="form-group">
                <label className="form-label" htmlFor="email">Email Address</label>
                <input
                  type="email"
                  id="email"
                  className="form-input"
                  placeholder="Enter your email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="password">Password</label>
                <input
                  type="password"
                  id="password"
                  className="form-input"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
              </div>

              <div className="form-row">
                <label className="checkbox-label">
                  <input type="checkbox" defaultChecked />
                  Remember me
                </label>
                {/* Spec §4: password resets are admin-mediated; no public flow. */}
                <button
                  type="button"
                  className="forgot-link"
                  onClick={() => setHint('Password resets are handled by administrators — contact your campus admin desk.')}
                >
                  Forgot Password?
                </button>
              </div>

              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? (
                  <>
                    <svg className="spinner" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
                      <path d="M12 2a10 10 0 0 1 10 10" strokeLinecap="round" />
                    </svg>
                    Signing in...
                  </>
                ) : (
                  <>
                    Sign In
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <line x1="5" y1="12" x2="19" y2="12" />
                      <polyline points="12 5 19 12 12 19" />
                    </svg>
                  </>
                )}
              </button>
            </form>

            <p className="login-footer">
              Don&apos;t have an account? <Link to="/register">Create Account</Link>
            </p>
          </div>
        </div>

        {/* Footer */}
        <footer className="site-footer">
          <p>Copyright © 2026 CampusOS · College Management System</p>
        </footer>
      </div>
    </>
  );
}
