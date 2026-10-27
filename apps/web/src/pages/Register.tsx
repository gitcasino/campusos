import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { ThemeToggle } from '../components/ThemeToggle';

/*
 * Register page — faithful port of template/register.html. Submissions hit
 * the CampusOS auth API; the server always assigns the STUDENT role
 * (self-registration never grants admin/faculty).
 */

export function Register() {
  const navigate = useNavigate();
  const { register } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setLoading(true);
    try {
      await register(name, email, password);
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Email already registered or registration failed');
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
              <h1 className="login-title">Create Account</h1>
              <p className="login-subtitle">Start your journey with CampusOS</p>
            </div>

            <form onSubmit={handleSubmit} noValidate>
              {error && (
                <div className="form-error" role="alert" aria-live="polite">
                  {error}
                </div>
              )}

              <div className="form-group">
                <label className="form-label" htmlFor="fullname">Full Name</label>
                <input
                  type="text"
                  id="fullname"
                  className="form-input"
                  placeholder="Enter your full name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  autoComplete="name"
                />
              </div>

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
                  placeholder="Create a password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                  autoComplete="new-password"
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="confirm-password">Confirm Password</label>
                <input
                  type="password"
                  id="confirm-password"
                  className="form-input"
                  placeholder="Confirm your password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                />
              </div>

              <div className="form-row" style={{ marginBottom: '24px' }}>
                <label className="checkbox-label">
                  <input type="checkbox" required />
                  I agree to the <a href="#" style={{ color: 'var(--emerald-light)' }}>Terms &amp; Conditions</a>
                </label>
              </div>

              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? (
                  <>
                    <svg className="spinner" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
                      <path d="M12 2a10 10 0 0 1 10 10" strokeLinecap="round" />
                    </svg>
                    Creating account...
                  </>
                ) : (
                  <>
                    Create Account
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <line x1="5" y1="12" x2="19" y2="12" />
                      <polyline points="12 5 19 12 12 19" />
                    </svg>
                  </>
                )}
              </button>
            </form>

            <p className="login-footer">
              Already have an account? <Link to="/login">Sign In</Link>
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
