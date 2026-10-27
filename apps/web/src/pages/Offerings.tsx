// Offerings page — subject offerings per program/semester + faculty-subject
// assignments (who teaches what). Admin manages both; faculty sees own list.

import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import { useResource } from '../hooks/useResource';
import { del, post } from '../api/client';
import type { Course, FacultySubject, Subject, SubjectOffering } from '../api/types';
import { ErrorBanner, LoadingBar, Modal, PageHeader, RecordForm, TableCard, errorMessage, type FieldDef } from '../components/ui';
type OfferingsTab = 'offerings' | 'assignments';

export function OfferingsPage({ tab }: { tab: OfferingsTab }) {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  const isAdmin = user?.role === 'admin';

  const courses = useResource<Course>('/api/v1/academic/courses');
  const subjects = useResource<Subject>('/api/v1/academic/subjects');
  const faculty = useResource<FacultyMember>('/api/v1/people/faculty');

  const isOfferings = tab === 'offerings';
  const list = useResource<SubjectOffering | FacultySubject>(
    isOfferings ? '/api/v1/academic/subject-offerings' : '/api/v1/academic/faculty-subjects'
  );

  const courseOptions = courses.data.map((c) => ({ value: c.id, label: `${c.code} — ${c.name}` }));
  const subjectOptions = subjects.data.filter((s) => s.isActive).map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }));
  const facultyOptions = faculty.data.map((f) => ({ value: f.id, label: `${f.firstName} ${f.lastName} (${f.staffId})` }));

  const offeringFields: FieldDef[] = [
    { name: 'courseId', label: 'Program', type: 'select', options: courseOptions, required: true },
    { name: 'subjectId', label: 'Subject', type: 'select', options: subjectOptions, required: true },
    { name: 'semester', label: 'Semester (1-20)', type: 'number', required: true },
  ];

  const assignmentFields: FieldDef[] = [
    { name: 'facultyId', label: 'Faculty', type: 'select', options: facultyOptions, required: true },
    { name: 'subjectId', label: 'Subject', type: 'select', options: subjectOptions, required: true },
  ];

  async function create(values: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      if (isOfferings) {
        await post('/api/v1/academic/subject-offerings', {
          courseId: values.courseId,
          subjectId: values.subjectId,
          semester: Number(values.semester),
        });
      } else {
        await post('/api/v1/academic/faculty-subjects', {
          facultyId: values.facultyId,
          subjectId: values.subjectId,
        });
      }
      setCreateOpen(false);
      list.refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(row: (SubjectOffering | FacultySubject) & { id: string }) {
    setError(null);
    try {
      await del(isOfferings ? `/api/v1/academic/subject-offerings/${row.id}` : `/api/v1/academic/faculty-subjects/${row.id}`);
      list.refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="main-content" id="mainContent">
      <PageHeader
        title={isOfferings ? 'Subject Offerings' : 'Faculty–Subject Assignments'}
        subtitle={isOfferings ? 'Which subject runs for which program and semester. The basis of timetables, results and notes scope.' : 'Which faculty member teaches which subject. Gates faculty-only features.'}
        actions={
          isAdmin ? (
            <button type="button" className="btn-primary" onClick={() => setCreateOpen(true)}>
              {isOfferings ? '+ Add Offering' : '+ Assign Faculty'}
            </button>
          ) : undefined
        }
      />

      <LoadingBar show={list.loading || courses.loading || subjects.loading} />
      {error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}

      {isOfferings ? (
        <TableCard<SubjectOffering>
          title={`Offerings (${list.total})`}
          empty={list.error ? 'Could not load offerings.' : 'No offerings yet.'}
          rows={list.data as SubjectOffering[]}
          columns={[
            { header: 'Program', render: (r) => r.courseCode ?? r.courseId },
            { header: 'Subject', render: (r) => (r.subjectCode ? `${r.subjectCode} — ${r.subjectName ?? ''}` : r.subjectId) },
            { header: 'Semester', render: (r) => String(r.semester) },
            ...(isAdmin
              ? [
                  {
                    header: 'Actions',
                    render: (r: SubjectOffering) => (
                      <div className="row-actions">
                        <button type="button" className="btn-ghost danger" onClick={() => handleDelete(r)}>Remove</button>
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
        />
      ) : (
        <TableCard<FacultySubject>
          title={`Assignments (${list.total})`}
          empty={list.error ? 'Could not load assignments.' : 'No faculty–subject assignments yet.'}
          rows={list.data as FacultySubject[]}
          columns={[
            { header: 'Faculty', render: (r) => r.facultyName ?? r.facultyId },
            { header: 'Subject', render: (r) => (r.subjectCode ? `${r.subjectCode} — ${r.subjectName ?? ''}` : r.subjectId) },
            ...(isAdmin
              ? [
                  {
                    header: 'Actions',
                    render: (r: FacultySubject) => (
                      <div className="row-actions">
                        <button type="button" className="btn-ghost danger" onClick={() => handleDelete(r)}>Remove</button>
                      </div>
                    ),
                  },
                ]
              : []),
          ]}
        />
      )}

      <Modal open={createOpen} title={isOfferings ? 'Add Subject Offering' : 'Assign Faculty to Subject'} onClose={() => setCreateOpen(false)}>
        <RecordForm
          fields={isOfferings ? offeringFields : assignmentFields}
          busy={busy}
          error={error}
          onSubmit={create}
          onCancel={() => setCreateOpen(false)}
          submitLabel={isOfferings ? 'Create offering' : 'Create assignment'}
        />
      </Modal>
    </main>
  );
}

export interface FacultyMember {
  id: string;
  staffId: string;
  firstName: string;
  lastName: string;
}
