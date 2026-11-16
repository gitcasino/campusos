import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useEndpoint } from '../hooks/useResource';
import { del, patch } from '../api/client';
import { PageHeader } from '../components/ui';

/*
 * Settings page — single full-width Profile card (template settings.html
 * content area; the template's left nav card was dropped because Profile is
 * the only panel). Adapted for CampusOS:
 *  - profile header shows the user's initial on a solid brand tile;
 *  - profile fields seed from GET /api/v1/people/profile (account + student/
 *    faculty rows); absent values stay empty — no invented placeholders;
 *  - Save Changes persists name/phone/bio/DOB via PATCH /api/v1/people/profile;
 *  - change password posts to the real auth API (/api/v1/auth/change-password)
 *    and sits with Active Sessions under Security;
 *  - Active Sessions lists the signed-in user's own sessions
 *    (GET /api/v1/auth/my-sessions) with per-session revocation;
 *  - date of birth is calendar-only via a CampusOS-styled picker.
 */

interface OwnProfile {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'faculty' | 'student';
  bio: string | null;
  phone: string | null;
  image: string | null;
  createdAt: string;
  student: {
    id: string;
    registrationNumber: string;
    firstName: string;
    lastName: string;
    dateOfBirth: string | null;
    email: string;
    phone: string | null;
    programId: string | null;
    programName: string | null;
    currentSemester: number | null;
    admissionYear: number | null;
    enrollmentStatus: string;
  } | null;
  faculty: {
    id: string;
    staffId: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    department: string | null;
    employmentStatus: string;
  } | null;
}

interface StudentProfile {
  id: string;
  userId: string;
  registrationNumber: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string | null;
  email: string;
  phone: string | null;
  programId: string | null;
  currentSemester: number;
  admissionYear: number | null;
  enrollmentStatus: string;
  programName: string | null;
}

interface MySession {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
}

interface ProfileForm {
  firstName: string;
  lastName: string;
  phone: string;
  bio: string;
  dob: string;
}

function seedForm(profile: OwnProfile): ProfileForm {
  const [first, ...rest] = profile.name.trim().split(/\s+/);
  return {
    firstName: profile.student?.firstName ?? profile.faculty?.firstName ?? first ?? '',
    lastName: profile.student?.lastName ?? profile.faculty?.lastName ?? rest.join(' '),
    phone: profile.phone ?? '',
    bio: profile.bio ?? '',
    dob: profile.student?.dateOfBirth ? profile.student.dateOfBirth.slice(0, 10) : '',
  };
}

const EMPTY_FORM: ProfileForm = { firstName: '', lastName: '', phone: '', bio: '', dob: '' };

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/* ---- Date of birth picker ----
   Calendar-only: the value stays a YYYY-MM-DD string (what the profile API
   stores) but the UI never accepts manual typing. */

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function toIsoDate(year: number, monthIndex: number, day: number): string {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

function formatDob(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number);
  if (!year || !month || !day) return iso;
  return new Date(year, month - 1, day).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function viewFromValue(value: string): { year: number; month: number } {
  if (value) {
    const [year, month] = value.split('-').map(Number);
    if (year && month >= 1 && month <= 12) return { year, month: month - 1 };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() };
}

interface DateOfBirthFieldProps {
  initialDob: string;
  disabled?: boolean;
  onChange?: (iso: string) => void;
}

function DateOfBirthField({ initialDob, disabled = false, onChange }: DateOfBirthFieldProps) {
  const [value, setValue] = useState(initialDob);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => viewFromValue(initialDob));
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleMouseDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  function toggleOpen() {
    if (disabled) return;
    setView(viewFromValue(value));
    setOpen((prev) => !prev);
  }

  function shiftMonth(delta: number) {
    setView((prev) => {
      const next = new Date(prev.year, prev.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }

  const now = new Date();
  const todayIso = toIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
  const firstWeekday = new Date(view.year, view.month, 1).getDay();
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
  const monthLabel = new Date(view.year, view.month, 1).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="date-picker" ref={rootRef}>
      <button
        type="button"
        className="date-picker-trigger"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggleOpen}
      >
        <span className={value ? 'date-picker-value' : 'date-picker-value is-empty'}>
          {value ? formatDob(value) : disabled ? '' : 'Select date'}
        </span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      </button>

      {open ? (
        <div className="date-picker-pop" role="dialog" aria-label="Select date of birth">
          <div className="calendar-header">
            <span className="date-picker-month">{monthLabel}</span>
            <div className="calendar-nav">
              <button type="button" className="calendar-nav-btn" aria-label="Previous month" onClick={() => shiftMonth(-1)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
              <button type="button" className="calendar-nav-btn" aria-label="Next month" onClick={() => shiftMonth(1)}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <polyline points="9 6 15 12 9 18" />
                </svg>
              </button>
            </div>
          </div>
          <div className="calendar-grid">
            {WEEKDAY_LABELS.map((day) => (
              <span className="calendar-day-name" key={day}>{day}</span>
            ))}
            {Array.from({ length: firstWeekday }, (_, index) => (
              <span aria-hidden="true" key={`pad-${index}`} />
            ))}
            {Array.from({ length: daysInMonth }, (_, index) => {
              const day = index + 1;
              const iso = toIsoDate(view.year, view.month, day);
              const classes = ['calendar-day'];
              if (iso === value) classes.push('selected');
              if (iso === todayIso) classes.push('today');
              return (
                <button
                  type="button"
                  className={classes.join(' ')}
                  key={iso}
                  onClick={() => {
                    setValue(iso);
                    onChange?.(iso);
                    setOpen(false);
                  }}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function Settings() {
  const { user } = useAuth();
  const [passwordStatus, setPasswordStatus] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Own profile (account + student/faculty rows, bio/phone/DOB).
  const { data: profilePayload, refresh: refreshProfile } = useEndpoint<{ profile: OwnProfile }>(
    '/api/v1/people/profile'
  );
  const profile = profilePayload?.profile ?? null;

  // Live student profile extras (registration number, program, semester).
  const isStudent = user?.role === 'student';
  const { data: studentProfile } = useEndpoint<{ student: StudentProfile | null }>(
    '/api/v1/people/students/me',
    { enabled: isStudent }
  );
  const student = isStudent ? studentProfile?.student ?? null : null;

  // Own sessions (never exposes tokens — id/labels only).
  const { data: sessionsPayload, refresh: refreshSessions } = useEndpoint<{ sessions: MySession[] }>(
    '/api/v1/auth/my-sessions'
  );
  const sessions = sessionsPayload?.sessions ?? [];

  const [form, setForm] = useState<ProfileForm | null>(null);
  const [profileStatus, setProfileStatus] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const [sessionError, setSessionError] = useState('');
  const [seed, setSeed] = useState(0);

  const reseed = useCallback((next: OwnProfile | null) => {
    if (!next) return;
    setForm(seedForm(next));
    setSeed((count) => count + 1);
  }, []);

  // Displayed values are seeded straight from the fetched profile until the
  // user edits (the explicit form then takes over); save/cancel handlers
  // re-seed deliberately — no effect sets state for data arrival
  // (react-hooks/set-state-in-effect) and nothing is set during render
  // (react-hooks/set-state-in-render).
  const seededForm = profile ? seedForm(profile) : null;
  const currentForm = form ?? seededForm;

  // Seeded from the session user. Absent values stay empty — no invented
  // placeholder names/emails are shown.
  const fullName = profile?.name ?? user?.name ?? '';
  const email = profile?.email ?? user?.email ?? '';
  const role = user?.role ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : '';

  const avatarSource = student?.firstName || currentForm?.firstName || fullName || email;
  const avatarInitial = avatarSource.trim().charAt(0).toUpperCase();

  async function saveProfile() {
    const values = currentForm;
    if (!values) return;
    setProfileSaving(true);
    setProfileStatus('');
    try {
      const payload: Record<string, string> = {
        firstName: values.firstName,
        lastName: values.lastName,
        phone: values.phone,
        bio: values.bio,
      };
      // DOB only exists on student profiles — other roles never send it.
      if (isStudent) payload.dateOfBirth = values.dob;
      const saved = await patch<{ profile: OwnProfile }>('/api/v1/people/profile', payload);
      reseed(saved.profile);
      setProfileStatus('Profile saved.');
      refreshProfile();
    } catch (err) {
      setProfileStatus(err instanceof Error ? err.message : 'Profile save failed');
    } finally {
      setProfileSaving(false);
    }
  }

  function handleProfileSubmit(e: FormEvent) {
    e.preventDefault();
    void saveProfile();
  }

  function handleProfileCancel() {
    reseed(profile);
    setProfileStatus('');
  }

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    setPasswordStatus('');

    if (newPassword !== confirmPassword) {
      setPasswordStatus('New passwords do not match.');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordStatus('New password must be at least 8 characters.');
      return;
    }

    try {
      const response = await fetch('/api/v1/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error?.message ?? 'Current password is incorrect');
      }
      setPasswordStatus('Password changed successfully.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      refreshSessions();
    } catch (err) {
      setPasswordStatus(err instanceof Error ? err.message : 'Password change failed');
    }
  }

  function handlePasswordCancel() {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordStatus('');
  }

  async function handleRevoke(sessionId: string) {
    setSessionError('');
    try {
      await del(`/api/v1/auth/my-sessions/${sessionId}`);
      refreshSessions();
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : 'Session revocation failed');
    }
  }

  return (
    <div className="page-content" id="mainContent">
      <PageHeader
        title="Profile & Settings"
        subtitle="Manage your CampusOS identity, security and active sessions."
      />
      <div className="surface-card settings-card">
      <div className="settings-tab-content active">
        <div className="profile-header">
          <div className="profile-avatar-large" aria-hidden="true">{avatarInitial}</div>
          <div className="profile-info">
            <h2>{fullName}</h2>
            <p>
              {[email, role, student?.registrationNumber ?? profile?.student?.registrationNumber].filter(Boolean).join(' • ')}
            </p>
            {student ?? profile?.student ? (
              <p className="sample-note" style={{ margin: 0 }}>
                {(student?.programName ?? profile?.student?.programName ?? 'Program not assigned')} · Semester{' '}
                {student?.currentSemester ?? profile?.student?.currentSemester ?? '—'} ·{' '}
                {student?.enrollmentStatus ?? profile?.student?.enrollmentStatus}
              </p>
            ) : null}
          </div>
        </div>

        <div className="settings-section">
          <form onSubmit={handleProfileSubmit} noValidate>
            <h3 className="settings-section-title">Profile Information</h3>            <div className="form-grid">
              <div className="form-group-settings">
                <label>First Name</label>
                <input
                  type="text"
                  value={currentForm?.firstName ?? ''}
                  onChange={(e) => setForm({ ...(currentForm ?? EMPTY_FORM), firstName: e.target.value })}
                  disabled={!currentForm}
                />
              </div>
              <div className="form-group-settings">
                <label>Last Name</label>
                <input
                  type="text"
                  value={currentForm?.lastName ?? ''}
                  onChange={(e) => setForm({ ...(currentForm ?? EMPTY_FORM), lastName: e.target.value })}
                  disabled={!currentForm}
                />
              </div>
              <div className="form-group-settings">
                <label>Email Address</label>
                <input type="email" value={email} readOnly />
              </div>
              <div className="form-group-settings">
                <label>Phone Number</label>
                <input
                  type="tel"
                  value={currentForm?.phone ?? ''}
                  onChange={(e) => setForm({ ...(currentForm ?? EMPTY_FORM), phone: e.target.value })}
                  disabled={!currentForm}
                />
              </div>
              <div className="form-group-settings">
                <label>Registration Number</label>
                <input
                  type="text"
                  value={student?.registrationNumber ?? profile?.student?.registrationNumber ?? ''}
                  readOnly
                  placeholder={!student && !profile?.student ? '—' : ''}
                />
              </div>
              <div className="form-group-settings">
                <label>Date of Birth</label>
                {/* Remount on seed so the picker picks up the stored DOB
                    after loads/saves (no sync effect inside the picker). */}
                <DateOfBirthField
                  key={`${profile?.id ?? 'no-profile'}-${seed}`}
                  initialDob={currentForm?.dob ?? ''}
                  disabled={!currentForm || !isStudent}
                  onChange={(iso) => setForm({ ...(currentForm ?? EMPTY_FORM), dob: iso })}
                />
              </div>
              <div className="form-group-settings full-width">
                <label>Bio</label>
                <textarea
                  placeholder="Tell the campus about yourself"
                  value={currentForm?.bio ?? ''}
                  onChange={(e) => setForm({ ...(currentForm ?? EMPTY_FORM), bio: e.target.value })}
                  disabled={!currentForm}
                />
              </div>
            </div>
            {profileStatus ? (
              <p className="sample-note" role="status" style={{ color: profileStatus === 'Profile saved.' ? 'var(--success)' : 'var(--danger)' }}>
                {profileStatus}
              </p>
            ) : null}
          </form>
        </div>

          <div className="settings-section">
            <h3 className="settings-section-title">Preferences</h3>
            <div className="settings-row">
              <div className="settings-label">
                <span className="settings-label-title">Language</span>
                <span className="settings-label-desc">Select your preferred language</span>
              </div>
              <select className="settings-select">
                <option>English (US)</option>
                <option>English (UK)</option>
                <option>हिन्दी</option>
                <option>मराठी</option>
              </select>
            </div>
            <div className="settings-row">
              <div className="settings-label">
                <span className="settings-label-title">Timezone</span>
                <span className="settings-label-desc">Set your local timezone</span>
              </div>
              <select className="settings-select">
                <option>UTC +05:30 (IST)</option>
                <option>UTC +00:00 (London)</option>
                <option>UTC -05:00 (Eastern)</option>
                <option>UTC -08:00 (Pacific)</option>
              </select>
            </div>
          </div>

          <div className="settings-section">
            <h3 className="settings-section-title">Security</h3>
            <form onSubmit={handlePasswordSubmit} noValidate>
              <div className="form-grid">
                <div className="form-group-settings full-width">
                  <label>Current Password</label>
                  <input
                    type="password"
                    placeholder="Enter current password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    required
                  />
                </div>
                <div className="form-group-settings">
                  <label>New Password</label>
                  <input
                    type="password"
                    placeholder="Enter new password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                    minLength={8}
                  />
                </div>
                <div className="form-group-settings">
                  <label>Confirm New Password</label>
                  <input
                    type="password"
                    placeholder="Confirm new password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    minLength={8}
                  />
                </div>
              </div>
              {passwordStatus && <p className="sample-note" role="status" style={{ color: passwordStatus.includes('successfully') ? 'var(--success)' : 'var(--danger)' }}>{passwordStatus}</p>}
              <div className="btn-group">
                <button type="submit" className="btn btn-primary" style={{ width: 'auto' }}>Update Password</button>
                <button type="button" className="btn btn-secondary" style={{ width: 'auto' }} onClick={handlePasswordCancel}>Cancel</button>
              </div>
            </form>
          </div>

          <div className="settings-section">
            <h3 className="settings-section-title">Active Sessions</h3>
            {sessions.length === 0 ? (
              <p className="sample-note">No active sessions found.</p>
            ) : (
              <>
                {sessionError && (
                  <p className="sample-note" role="status" style={{ color: 'var(--danger)' }}>{sessionError}</p>
                )}
                {sessions.map((session) => (
                  <div className="settings-row" key={session.id}>
                    <div className="settings-label">
                      <span className="settings-label-title">
                        {session.userAgent || 'Unknown device'}
                        {session.current ? ' · this device' : ''}
                      </span>
                      <span className="settings-label-desc">
                        {[session.ipAddress, `active since ${formatWhen(session.createdAt)}`].filter(Boolean).join(' • ')}
                      </span>
                    </div>
                    {session.current ? (
                      <span className="status-badge completed">Active</span>
                    ) : (
                      <button
                        type="button"
                        className="card-btn"
                        style={{ padding: '6px 12px' }}
                        onClick={() => handleRevoke(session.id)}
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>

          <div className="btn-group">
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: 'auto' }}
              disabled={profileSaving || !currentForm}
              onClick={() => void saveProfile()}
            >
              Save Changes
            </button>
            <button type="button" className="btn btn-secondary" style={{ width: 'auto' }} onClick={handleProfileCancel}>
              Cancel
            </button>
          </div>
      </div>
      </div>
    </div>
  );
}
