// Timetable page — weekly class schedule grid.
// Students/faculty get a scoped view; admins manage entries (spec 5.6).

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { del, errorMessage, patch, post } from '../api/client';
import type { Course, Subject, TimetableEntry } from '../api/types';
import {
  ErrorBanner,
  LoadingBar,
  Modal,
  PageHeader,
  RecordForm,
  TableCard,
  type FieldDef,
} from '../components/ui';
import type { FacultyMember } from './Offerings';

const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function TimetablePage() {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { mode: 'create' } | { mode: 'edit'; row: TimetableEntry }>(null);
  const [busy, setBusy] = useState(false);
  const termInputDefault = '2025/2026 Odd';

  const isAdmin = user?.role === 'admin';

  const courses = useResource<Course>('/api/v1/academic/courses', { enabled: isAdmin });
  const subjects = useResource<Subject>('/api/v1/academic/subjects', { filters: { isActive: 'true' }, enabled: isAdmin });
  const faculty = useResource<FacultyMember>('/api/v1/people/faculty', { enabled: isAdmin });

  // Role scoping is enforced by the API; the student's own cohort timetable
  // arrives pre-filtered without explicit course/semester params.
  const timetable = useResource<TimetableEntry>('/api/v1/schedule/timetable');

  const courseOptions = courses.data.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }));
  const subjectOptions = subjects.data.filter((s) => s.isActive).map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }));
  const facultyOptions = faculty.data.map((f) => ({ value: f.id, label: `${f.firstName} ${f.lastName} (${f.staffId})` }));

  const fields: FieldDef[] = [
    { name: 'courseId', label: 'Program / cohort', type: 'select', options: courseOptions, required: true },
    { name: 'semester', label: 'Semester', type: 'number', required: true },
    { name: 'subjectId', label: 'Subject', type: 'select', options: subjectOptions, required: true },
    { name: 'facultyId', label: 'Faculty', type: 'select', options: facultyOptions, required: true },
    { name: 'weekday', label: 'Weekday', type: 'select', options: weekdays.map((d) => ({ value: d, label: d })), required: true },
    { name: 'startTime', label: 'Start time (HH:MM)', required: true, placeholder: 'e.g. 09:00' },
    { name: 'endTime', label: 'End time (HH:MM)', required: true, placeholder: 'e.g. 10:30' },
    { name: 'room', label: 'Room', required: true, placeholder: 'e.g. LH-204' },
    { name: 'academicTerm', label: 'Academic term', required: true, placeholder: termInputDefault },
    { name: 'section', label: 'Section (optional)' },
  ];

  async function handleSubmit(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        courseId: values.courseId,
        semester: Number(values.semester),
        subjectId: values.subjectId,
        facultyId: values.facultyId,
        weekday: values.weekday,
        startTime: values.startTime,
        endTime: values.endTime,
        room: values.room,
        academicTerm: values.academicTerm,
        section: values.section || undefined,
      };
      if (modal && modal.mode === 'edit') {
        await patch<{ entry: TimetableEntry }>(`/api/v1/schedule/timetable/${modal.row.id}`, payload);
      } else {
        await post<{ entry: TimetableEntry }>('/api/v1/schedule/timetable', payload);
      }
      setModal(null);
      timetable.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(row: TimetableEntry) {
    setError(null);
    try {
      await del(`/api/v1/schedule/timetable/${row.id}`);
      timetable.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="page-content" id="mainContent">
      <PageHeader
        title="Timetable"
        subtitle={isAdmin ? 'Weekly class schedule. Overlapping cohort, faculty or room bookings are rejected by the scheduler.' : 'Your published weekly class schedule.'}
        actions={
          isAdmin ? (
            <button type="button" className="btn-primary" onClick={() => setModal({ mode: 'create' })}>
              + Add Slot
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={timetable.loading || (isAdmin && (courses.loading || subjects.loading || faculty.loading))} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      <TableCard<TimetableEntry>
        title={`Timetable (${timetable.total})`}
        empty={timetable.error ? 'Could not load the timetable.' : user?.role === 'student' ? 'No published classes for your cohort yet.' : 'No timetable entries for the current selection.'}
        rows={timetable.data}
        columns={[
          { header: 'Day', render: (r) => r.weekday },
          { header: 'Time', render: (r) => `${r.startTime} – ${r.endTime}` },
          { header: 'Subject', render: (r) => (r.subjectCode ? `${r.subjectCode} — ${r.subjectName ?? ''}` : r.subjectId) },
          { header: 'Faculty', render: (r) => r.facultyName ?? '—' },
          { header: 'Room', render: (r) => r.room ?? '—' },
          { header: 'Cohort', render: (r) => (r.courseCode ? `${r.courseCode} · semester ${r.semester}` : '—') },
          { header: 'Term', render: (r) => r.academicTerm },
          ...(isAdmin
            ? [
                {
                  header: 'Actions',
                  render: (r: TimetableEntry) => (
                    <div className="row-actions">
                      <button type="button" className="btn-ghost" onClick={() => setModal({ mode: 'edit', row: r })}>Edit</button>
                      <button type="button" className="btn-ghost danger" onClick={() => handleDelete(r)}>Remove</button>
                    </div>
                  ),
                },
              ]
            : []),
        ]}
      />

      <Modal open={modal !== null} title={modal?.mode === 'edit' ? 'Edit Timetable Slot' : 'Add Timetable Slot'} onClose={() => { setModal(null); setError(null); }}>
        <RecordForm
          key={modal && modal.mode === 'edit' ? modal.row.id : 'create'}
          fields={fields}
          initial={
            modal?.mode === 'edit'
              ? {
                  courseId: modal.row.courseId,
                  semester: String(modal.row.semester),
                  subjectId: modal.row.subjectId,
                  facultyId: modal.row.facultyId,
                  weekday: modal.row.weekday,
                  startTime: modal.row.startTime,
                  endTime: modal.row.endTime,
                  room: modal.row.room ?? '',
                  academicTerm: modal.row.academicTerm,
                  section: modal.row.section ?? '',
                }
              : { academicTerm: termInputDefault }
          }
          busy={busy}
          error={error}
          onSubmit={handleSubmit}
          onCancel={() => setModal(null)}
          submitLabel={modal?.mode === 'edit' ? 'Save changes' : 'Create slot'}
        />
      </Modal>
    </div>
  );
}
