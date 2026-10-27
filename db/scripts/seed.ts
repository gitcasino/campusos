// Deterministic development seed (spec.md §11.3/§19/§20: `pnpm db:seed`).
// Seeds a small, realistic, internally consistent CampusOS dataset for
// local development: student accounts and profiles, programs, subjects,
// offerings, timetable, exams, results, notes, assignments, submissions,
// fees and circulars — sized for the student UI, not for volume.
//
// Rules enforced by the spec:
//  - Development data only — never required for production and never
//    presented as real institutional data (campusdemo.edu domain).
//  - Passwords are deterministic hashes of ONE documented demo password so
//    every seeded account is actually log-in-able in dev (hash format
//    matches Better Auth's scrypt scheme: `hexSalt:scryptHex`).
//  - Deterministic + idempotent: row ids derive from stable keys, so a
//    re-run against a seeded database is a no-op.
//
// Reset (development only): `SEED_RESET=1 pnpm db:seed` clears the
// application data tables (never the schema or migrations) and re-inserts
// the dataset in one transaction. The destructive pass is opt-in only and
// seeding is refused outright when APP_ENV/NODE_ENV is production.

import 'dotenv/config';
import dotenv from 'dotenv';
import { createHash, scryptSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import * as schema from '../schema/index';

// Workspace packages run with db/ as cwd; fall back to the repo-root .env.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), override: false });

const DEMO_DOMAIN = 'campusdemo.edu';
const DEMO_PASSWORD = 'CampusDemo#2026';
const DEMO_SALT = '000102030405060708090a0b0c0d0e0f'; // fixed for determinism
const TERM = '2026-27 Odd Term';
const SEED_NAMESPACE = 'campusos:dev-seed:v1';

// Smallest safety guard: the destructive reset is opt-in only, and no seed
// run (reset or fresh insert) happens in a production-marked environment.
const RESET_REQUESTED = process.env.SEED_RESET === '1';
if (process.env.APP_ENV === 'production' || process.env.NODE_ENV === 'production') {
  console.error('db:seed — refused: development seeding is disabled when APP_ENV/NODE_ENV is production.');
  process.exit(1);
}

if (!process.env.DATABASE_URL) {
  console.error('db:seed requires DATABASE_URL (loaded from .env).');
  process.exit(1);
}

// All application data tables (schema only is preserved; migrations are
// never touched). TRUNCATE is used without CASCADE so an unexpected
// referencing table would raise an error instead of being wiped.
const APP_TABLES = [
  'user',
  'session',
  'account',
  'verification',
  'student',
  'faculty',
  'course',
  'subject',
  'subject_offering',
  'faculty_subject',
  'timetable_entry',
  'exam_entry',
  'result',
  'circular',
  'note',
  'assignment',
  'submission',
  'fee_record',
  'audit_event',
] as const;

// Mirrors @better-auth/utils/password.node (N=16384, r=16, p=1, dkLen=64).
function hashDemoPassword(password: string): string {
  const cfg = { N: 16384, r: 16, p: 1, maxmem: 128 * 16384 * 16 * 2 };
  const key = scryptSync(password.normalize('NFKC'), DEMO_SALT, 64, cfg).toString('hex');
  return `${DEMO_SALT}:${key}`;
}

// Deterministic UUID (SHA-1, namespaced) so every row keeps a stable id
// across re-runs: same logical dataset, no duplicates, no churn.
function detId(kind: string, key: string): string {
  const digest = createHash('sha1').update(`${SEED_NAMESPACE}:${kind}:${key}`).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// Keep in sync with apps/api/src/lib/grades.ts computeGrade — the db
// workspace cannot import api code, so the band table is mirrored here.
const GRADE_BANDS: Array<{ minPercent: number; grade: string }> = [
  { minPercent: 90, grade: 'A' },
  { minPercent: 80, grade: 'B' },
  { minPercent: 70, grade: 'C' },
  { minPercent: 60, grade: 'D' },
  { minPercent: 50, grade: 'E' },
  { minPercent: 0, grade: 'F' },
];

function computeGrade(marks: number, maxMarks: number): string | null {
  if (!Number.isFinite(marks) || !Number.isFinite(maxMarks) || maxMarks <= 0) return null;
  const percent = (marks / maxMarks) * 100;
  for (const band of GRADE_BANDS) {
    if (percent >= band.minPercent) return band.grade;
  }
  return null;
}

const demoEmail = (local: string) => `${local}@${DEMO_DOMAIN}`;
const uid = (key: string) => detId('user', key);
const profileStudentId = (key: string) => detId('student', key);
const profileFacultyId = (key: string) => detId('faculty', key);
const courseId = (key: string) => detId('course', key);
const subjectId = (key: string) => detId('subject', key);

// ---------------------------------------------------------------------------
// People (admin + faculty exist because infrastructure requires them:
// circular authorship, timetable faculty, note/assignment authorship)
// ---------------------------------------------------------------------------

const FACULTY_SEED = [
  { key: 'kulkarni', name: 'Rajat Kulkarni', email: demoEmail('rajat.kulkarni'), staffId: 'CA/STF/011', department: 'Computer Applications', phone: '+91 98201 45710' },
  { key: 'iyer', name: 'Meenakshi Iyer', email: demoEmail('meenakshi.iyer'), staffId: 'CA/STF/012', department: 'Computer Applications', phone: '+91 98334 21906' },
  { key: 'verma', name: 'Sunita Verma', email: demoEmail('sunita.verma'), staffId: 'CA/STF/013', department: 'Computer Applications', phone: '+91 97690 55184' },
  { key: 'nambiar', name: 'Arjun Nambiar', email: demoEmail('arjun.nambiar'), staffId: 'CA/STF/014', department: 'Computer Applications', phone: '+91 99872 30417' },
  { key: 'sheikh', name: 'Fatima Sheikh', email: demoEmail('fatima.sheikh'), staffId: 'CA/STF/015', department: 'Humanities and Social Sciences', phone: '+91 98923 76150' },
];

const split = (full: string) => {
  const [firstName, ...rest] = full.split(' ');
  return { firstName, lastName: rest.join(' ') };
};

type StudentSeed = {
  key: string;
  name: string;
  email: string;
  reg: string;
  semester: number;
  admissionYear: number;
  dob: string;
  phone: string;
  bio: string;
};

const STUDENT_SEED: StudentSeed[] = [
  { key: 'aarav', name: 'Aarav Sharma', email: demoEmail('aarav.sharma'), reg: 'BCA/2025/0101', semester: 3, admissionYear: 2025, dob: '2006-03-14', phone: '+91 98214 76503', bio: 'Third-semester BCA student; interested in backend development and cricket.' },
  { key: 'priya', name: 'Priya Nair', email: demoEmail('priya.nair'), reg: 'BCA/2025/0102', semester: 3, admissionYear: 2025, dob: '2005-11-02', phone: '+91 99305 41287', bio: 'Data analytics and interface design; member of the college coding club.' },
  { key: 'rohan', name: 'Rohan Gupta', email: demoEmail('rohan.gupta'), reg: 'BCA/2025/0103', semester: 3, admissionYear: 2025, dob: '2006-07-21', phone: '+91 97677 23815', bio: 'Aspiring software engineer; regularly participates in programming contests.' },
  { key: 'ananya', name: 'Ananya Deshpande', email: demoEmail('ananya.deshpande'), reg: 'BCA/2025/0104', semester: 3, admissionYear: 2025, dob: '2005-12-09', phone: '+91 88793 60244', bio: 'Volunteer with the environmental society; keen on databases and reporting.' },
  { key: 'karthik', name: 'Karthik Reddy', email: demoEmail('karthik.reddy'), reg: 'BCA/2025/0105', semester: 3, admissionYear: 2025, dob: '2006-01-27', phone: '+91 96199 44027', bio: 'Plays for the college football team; building a small inventory app.' },
  { key: 'sneha', name: 'Sneha Joshi', email: demoEmail('sneha.joshi'), reg: 'BCA/2025/0106', semester: 3, admissionYear: 2025, dob: '2005-09-30', phone: '+91 78940 61502', bio: 'Systems programming enthusiast and NSS volunteer.' },
  { key: 'imran', name: 'Imran Qureshi', email: demoEmail('imran.qureshi'), reg: 'BCA/2025/0107', semester: 3, admissionYear: 2025, dob: '2006-05-18', phone: '+91 90045 88271', bio: 'Writes Android utilities in the free time; third-semester BCA.' },
  { key: 'tanvi', name: 'Tanvi Bhosale', email: demoEmail('tanvi.bhosale'), reg: 'BCA/2025/0108', semester: 3, admissionYear: 2025, dob: '2006-08-05', phone: '+91 99302 76645', bio: 'Interested in software quality and testing; part of the literary committee.' },
  { key: 'aditya', name: 'Aditya Menon', email: demoEmail('aditya.menon'), reg: 'BCA/2025/0109', semester: 3, admissionYear: 2025, dob: '2007-01-08', phone: '+91 85916 33078', bio: 'Learning full-stack development; photography and photo walks on weekends.' },
  { key: 'ishita', name: 'Ishita Chakraborty', email: demoEmail('ishita.chakraborty'), reg: 'BCA/2026/0101', semester: 1, admissionYear: 2026, dob: '2007-04-19', phone: '+91 91678 20493', bio: 'First-semester BCA student; programming and classical dance.' },
  { key: 'vivaan', name: 'Vivaan Patil', email: demoEmail('vivaan.patil'), reg: 'BCA/2026/0102', semester: 1, admissionYear: 2026, dob: '2006-10-30', phone: '+91 98207 66410', bio: 'School coding champion; plays chess for the district team.' },
  { key: 'ritika', name: 'Ritika Agarwal', email: demoEmail('ritika.agarwal'), reg: 'BCA/2026/0103', semester: 1, admissionYear: 2026, dob: '2007-07-12', phone: '+91 77109 32864', bio: 'Graphic design hobbyist; first-semester BCA.' },
  { key: 'zaid', name: 'Mohammed Zaid', email: demoEmail('mohammed.zaid'), reg: 'BCA/2026/0104', semester: 1, admissionYear: 2026, dob: '2007-03-05', phone: '+91 99673 48152', bio: 'Cross-country runner; strongest interest is mathematics.' },
  { key: 'kavya', name: 'Kavya Srinivasan', email: demoEmail('kavya.srinivasan'), reg: 'BCA/2026/0105', semester: 1, admissionYear: 2026, dob: '2006-12-22', phone: '+91 90218 74536', bio: 'Aspiring UX designer; active quizzer on the inter-college circuit.' },
];

// ---------------------------------------------------------------------------
// Programs and subjects
// ---------------------------------------------------------------------------

const COURSE_SEED: Array<schema.NewCourse> = [
  {
    id: courseId('bca'),
    code: 'BCA',
    name: 'Bachelor of Computer Applications',
    description: 'Three-year undergraduate programme in computer applications covering programming, data structures, databases and software design.',
    durationSemesters: 6,
  },
  {
    id: courseId('bsc'),
    code: 'BSC',
    name: 'Bachelor of Science',
    description: 'Three-year undergraduate science programme with physics, mathematics and laboratory coursework.',
    durationSemesters: 6,
  },
  {
    id: courseId('bcom'),
    code: 'BCOM',
    name: 'Bachelor of Commerce',
    description: 'Three-year undergraduate commerce programme covering accounting, business law and taxation.',
    durationSemesters: 6,
  },
  {
    id: courseId('bba'),
    code: 'BBA',
    name: 'Bachelor of Business Administration',
    description: 'Three-year undergraduate management programme covering organisational behaviour, marketing and finance.',
    durationSemesters: 6,
  },
];

const SUBJECT_SEED: Array<schema.NewSubject> = [
  { id: subjectId('bca101'), code: 'BCA101', name: 'Programming Fundamentals in C', description: 'Problem solving with C: data types, control flow, functions and arrays.' },
  { id: subjectId('bca102'), code: 'BCA102', name: 'Digital Computer Fundamentals', description: 'Number systems, Boolean algebra, logic gates and basic computer organisation.' },
  { id: subjectId('bca103'), code: 'BCA103', name: 'Mathematics I', description: 'Counting, sets, relations and introductory linear algebra for computing.' },
  { id: subjectId('bca104'), code: 'BCA104', name: 'Business Communication', description: 'Reports, presentations and professional correspondence for workplace settings.' },
  { id: subjectId('bca105'), code: 'BCA105', name: 'Environmental Studies', description: 'Ecosystems, sustainability, pollution control and environmental legislation.' },
  { id: subjectId('bca301'), code: 'BCA301', name: 'Data Structures using C', description: 'Lists, stacks, queues, trees and hashing with complexity analysis.' },
  { id: subjectId('bca302'), code: 'BCA302', name: 'Object Oriented Programming with Java', description: 'Classes, inheritance, polymorphism, interfaces and exception handling in Java.' },
  { id: subjectId('bca303'), code: 'BCA303', name: 'Database Management Systems', description: 'ER modelling, relational algebra, SQL, normalisation and transactions.' },
  { id: subjectId('bca304'), code: 'BCA304', name: 'Discrete Mathematics', description: 'Propositional logic, combinatorics, graph theory and recurrence relations.' },
  { id: subjectId('bca305'), code: 'BCA305', name: 'Software Engineering', description: 'Requirements, estimation, testing and agile delivery practices.' },
];

const OFFERING_SEED: Array<schema.NewSubjectOffering> = [
  { id: detId('offering', 'bca101:1'), courseId: courseId('bca'), subjectId: subjectId('bca101'), semester: 1, isRequired: true, credits: 4 },
  { id: detId('offering', 'bca102:1'), courseId: courseId('bca'), subjectId: subjectId('bca102'), semester: 1, isRequired: true, credits: 4 },
  { id: detId('offering', 'bca103:1'), courseId: courseId('bca'), subjectId: subjectId('bca103'), semester: 1, isRequired: true, credits: 4 },
  { id: detId('offering', 'bca104:1'), courseId: courseId('bca'), subjectId: subjectId('bca104'), semester: 1, isRequired: true, credits: 3 },
  { id: detId('offering', 'bca105:1'), courseId: courseId('bca'), subjectId: subjectId('bca105'), semester: 1, isRequired: true, credits: 2 },
  { id: detId('offering', 'bca301:3'), courseId: courseId('bca'), subjectId: subjectId('bca301'), semester: 3, isRequired: true, credits: 4 },
  { id: detId('offering', 'bca302:3'), courseId: courseId('bca'), subjectId: subjectId('bca302'), semester: 3, isRequired: true, credits: 4 },
  { id: detId('offering', 'bca303:3'), courseId: courseId('bca'), subjectId: subjectId('bca303'), semester: 3, isRequired: true, credits: 4 },
  { id: detId('offering', 'bca304:3'), courseId: courseId('bca'), subjectId: subjectId('bca304'), semester: 3, isRequired: true, credits: 4 },
  { id: detId('offering', 'bca305:3'), courseId: courseId('bca'), subjectId: subjectId('bca305'), semester: 3, isRequired: true, credits: 3 },
];

const FACULTY_SUBJECT_SEED: Array<schema.NewFacultySubject> = [
  { id: detId('fs', 'kulkarni:bca101'), facultyId: profileFacultyId('kulkarni'), subjectId: subjectId('bca101') },
  { id: detId('fs', 'kulkarni:bca301'), facultyId: profileFacultyId('kulkarni'), subjectId: subjectId('bca301') },
  { id: detId('fs', 'iyer:bca103'), facultyId: profileFacultyId('iyer'), subjectId: subjectId('bca103') },
  { id: detId('fs', 'iyer:bca303'), facultyId: profileFacultyId('iyer'), subjectId: subjectId('bca303') },
  { id: detId('fs', 'iyer:bca304'), facultyId: profileFacultyId('iyer'), subjectId: subjectId('bca304') },
  { id: detId('fs', 'verma:bca302'), facultyId: profileFacultyId('verma'), subjectId: subjectId('bca302') },
  { id: detId('fs', 'verma:bca305'), facultyId: profileFacultyId('verma'), subjectId: subjectId('bca305') },
  { id: detId('fs', 'nambiar:bca102'), facultyId: profileFacultyId('nambiar'), subjectId: subjectId('bca102') },
  { id: detId('fs', 'sheikh:bca104'), facultyId: profileFacultyId('sheikh'), subjectId: subjectId('bca104') },
  { id: detId('fs', 'sheikh:bca105'), facultyId: profileFacultyId('sheikh'), subjectId: subjectId('bca105') },
];

// ---------------------------------------------------------------------------
// Timetable (weekly pattern, conflict-free per cohort/faculty/room)
// ---------------------------------------------------------------------------

const TIMETABLE_SEED: Array<schema.NewTimetableEntry> = [
  { id: detId('tt', 's3-1'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca301'), facultyId: profileFacultyId('kulkarni'), weekday: 'monday', startTime: '10:00:00', endTime: '11:00:00', room: 'D-204', academicTerm: TERM },
  { id: detId('tt', 's3-2'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca301'), facultyId: profileFacultyId('kulkarni'), weekday: 'tuesday', startTime: '11:00:00', endTime: '12:00:00', room: 'D-204', academicTerm: TERM },
  { id: detId('tt', 's3-3'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca302'), facultyId: profileFacultyId('verma'), weekday: 'tuesday', startTime: '09:00:00', endTime: '10:00:00', room: 'D-208', academicTerm: TERM },
  { id: detId('tt', 's3-4'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca302'), facultyId: profileFacultyId('verma'), weekday: 'thursday', startTime: '09:00:00', endTime: '10:00:00', room: 'D-208', academicTerm: TERM },
  { id: detId('tt', 's3-5'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca303'), facultyId: profileFacultyId('iyer'), weekday: 'wednesday', startTime: '10:00:00', endTime: '11:00:00', room: 'D-206', academicTerm: TERM },
  { id: detId('tt', 's3-6'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca303'), facultyId: profileFacultyId('iyer'), weekday: 'friday', startTime: '11:00:00', endTime: '12:00:00', room: 'D-206', academicTerm: TERM },
  { id: detId('tt', 's3-7'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca304'), facultyId: profileFacultyId('iyer'), weekday: 'monday', startTime: '13:30:00', endTime: '14:30:00', room: 'LH-1', academicTerm: TERM },
  { id: detId('tt', 's3-8'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca304'), facultyId: profileFacultyId('iyer'), weekday: 'thursday', startTime: '11:00:00', endTime: '12:00:00', room: 'LH-1', academicTerm: TERM },
  { id: detId('tt', 's3-9'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca305'), facultyId: profileFacultyId('verma'), weekday: 'wednesday', startTime: '14:00:00', endTime: '15:00:00', room: 'D-210', academicTerm: TERM },
  { id: detId('tt', 's3-10'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca305'), facultyId: profileFacultyId('verma'), weekday: 'saturday', startTime: '09:30:00', endTime: '10:30:00', room: 'D-210', academicTerm: TERM },
  { id: detId('tt', 's1-1'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca101'), facultyId: profileFacultyId('kulkarni'), weekday: 'monday', startTime: '09:00:00', endTime: '10:00:00', room: 'A-101', academicTerm: TERM },
  { id: detId('tt', 's1-2'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca101'), facultyId: profileFacultyId('kulkarni'), weekday: 'wednesday', startTime: '09:00:00', endTime: '10:00:00', room: 'A-101', academicTerm: TERM },
  { id: detId('tt', 's1-3'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca101'), facultyId: profileFacultyId('kulkarni'), weekday: 'friday', startTime: '14:00:00', endTime: '16:00:00', room: 'C-Lab 1', academicTerm: TERM },
  { id: detId('tt', 's1-4'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca102'), facultyId: profileFacultyId('nambiar'), weekday: 'tuesday', startTime: '10:00:00', endTime: '11:00:00', room: 'A-102', academicTerm: TERM },
  { id: detId('tt', 's1-5'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca103'), facultyId: profileFacultyId('iyer'), weekday: 'thursday', startTime: '10:00:00', endTime: '11:00:00', room: 'A-105', academicTerm: TERM },
  { id: detId('tt', 's1-6'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca104'), facultyId: profileFacultyId('sheikh'), weekday: 'tuesday', startTime: '12:00:00', endTime: '13:00:00', room: 'A-104', academicTerm: TERM },
  { id: detId('tt', 's1-7'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca105'), facultyId: profileFacultyId('sheikh'), weekday: 'friday', startTime: '11:00:00', endTime: '12:00:00', room: 'A-104', academicTerm: TERM },
];

// ---------------------------------------------------------------------------
// Exams (two past unit tests, mid-semester date sheet, two drafts)
// ---------------------------------------------------------------------------

const EXAM_SEED: Array<schema.NewExamEntry> = [
  { id: detId('exam', 'bca301:2026-09-18'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca301'), examDate: '2026-09-18', startTime: '10:00:00', endTime: '11:00:00', venue: 'Exam Hall A', academicTerm: TERM, publicationState: 'published' },
  { id: detId('exam', 'bca101:2026-09-19'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca101'), examDate: '2026-09-19', startTime: '10:00:00', endTime: '11:00:00', venue: 'Exam Hall C', academicTerm: TERM, publicationState: 'published' },
  { id: detId('exam', 'bca301:2026-11-09'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca301'), examDate: '2026-11-09', startTime: '09:30:00', endTime: '12:30:00', venue: 'Exam Hall A', academicTerm: TERM, publicationState: 'published' },
  { id: detId('exam', 'bca102:2026-11-10'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca102'), examDate: '2026-11-10', startTime: '14:00:00', endTime: '16:00:00', venue: 'Exam Hall C', academicTerm: TERM, publicationState: 'published' },
  { id: detId('exam', 'bca302:2026-11-11'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca302'), examDate: '2026-11-11', startTime: '09:30:00', endTime: '12:30:00', venue: 'Exam Hall A', academicTerm: TERM, publicationState: 'published' },
  { id: detId('exam', 'bca303:2026-11-13'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca303'), examDate: '2026-11-13', startTime: '09:30:00', endTime: '12:30:00', venue: 'Exam Hall B', academicTerm: TERM, publicationState: 'published' },
  { id: detId('exam', 'bca103:2026-11-14'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca103'), examDate: '2026-11-14', startTime: '09:30:00', endTime: '11:30:00', venue: 'Exam Hall C', academicTerm: TERM, publicationState: 'published' },
  { id: detId('exam', 'bca304:2026-11-16'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca304'), examDate: '2026-11-16', startTime: '14:00:00', endTime: '16:00:00', venue: 'Exam Hall B', academicTerm: TERM, publicationState: 'published' },
  { id: detId('exam', 'bca305:2026-12-18'), courseId: courseId('bca'), semester: 3, subjectId: subjectId('bca305'), examDate: '2026-12-18', startTime: '09:30:00', endTime: '12:30:00', venue: 'Main Auditorium', academicTerm: TERM, publicationState: 'draft' },
  { id: detId('exam', 'bca105:2026-12-19'), courseId: courseId('bca'), semester: 1, subjectId: subjectId('bca105'), examDate: '2026-12-19', startTime: '14:00:00', endTime: '16:00:00', venue: 'Exam Hall C', academicTerm: TERM, publicationState: 'draft' },
];

// ---------------------------------------------------------------------------
// Results (grades derived with the mirrored app band table; two drafts)
// ---------------------------------------------------------------------------

type ResultSeed = {
  key: string;
  studentKey: string;
  subject: string;
  type: 'exam' | 'quiz';
  marks: number;
  max: number;
  state: 'published' | 'draft';
  at: string;
};

const RESULT_SEED: ResultSeed[] = [
  { key: 'r-aarav-bca301', studentKey: 'aarav', subject: 'bca301', type: 'exam', marks: 23, max: 25, state: 'published', at: '2026-09-25T10:15:00+05:30' },
  { key: 'r-priya-bca301', studentKey: 'priya', subject: 'bca301', type: 'exam', marks: 21, max: 25, state: 'published', at: '2026-09-25T10:16:00+05:30' },
  { key: 'r-rohan-bca301', studentKey: 'rohan', subject: 'bca301', type: 'exam', marks: 19, max: 25, state: 'published', at: '2026-09-25T10:17:00+05:30' },
  { key: 'r-ananya-bca301', studentKey: 'ananya', subject: 'bca301', type: 'exam', marks: 17, max: 25, state: 'published', at: '2026-09-25T10:18:00+05:30' },
  { key: 'r-karthik-bca301', studentKey: 'karthik', subject: 'bca301', type: 'exam', marks: 13, max: 25, state: 'published', at: '2026-09-25T10:19:00+05:30' },
  { key: 'r-sneha-bca301', studentKey: 'sneha', subject: 'bca301', type: 'exam', marks: 24, max: 25, state: 'published', at: '2026-09-25T10:20:00+05:30' },
  { key: 'r-imran-bca301', studentKey: 'imran', subject: 'bca301', type: 'exam', marks: 20, max: 25, state: 'published', at: '2026-09-25T10:21:00+05:30' },
  { key: 'r-tanvi-bca301', studentKey: 'tanvi', subject: 'bca301', type: 'exam', marks: 18, max: 25, state: 'published', at: '2026-09-25T10:22:00+05:30' },
  { key: 'r-aditya-bca301', studentKey: 'aditya', subject: 'bca301', type: 'exam', marks: 16, max: 25, state: 'published', at: '2026-09-25T10:23:00+05:30' },
  { key: 'r-aarav-bca303', studentKey: 'aarav', subject: 'bca303', type: 'quiz', marks: 7, max: 10, state: 'published', at: '2026-10-16T16:00:00+05:30' },
  { key: 'r-rohan-bca303', studentKey: 'rohan', subject: 'bca303', type: 'quiz', marks: 9, max: 10, state: 'published', at: '2026-10-16T16:01:00+05:30' },
  { key: 'r-ananya-bca303', studentKey: 'ananya', subject: 'bca303', type: 'quiz', marks: 6, max: 10, state: 'published', at: '2026-10-16T16:02:00+05:30' },
  { key: 'r-sneha-bca303', studentKey: 'sneha', subject: 'bca303', type: 'quiz', marks: 8, max: 10, state: 'published', at: '2026-10-16T16:03:00+05:30' },
  { key: 'r-imran-bca303', studentKey: 'imran', subject: 'bca303', type: 'quiz', marks: 10, max: 10, state: 'published', at: '2026-10-16T16:04:00+05:30' },
  { key: 'r-tanvi-bca303', studentKey: 'tanvi', subject: 'bca303', type: 'quiz', marks: 5, max: 10, state: 'published', at: '2026-10-16T16:05:00+05:30' },
  { key: 'r-priya-bca302-draft', studentKey: 'priya', subject: 'bca302', type: 'quiz', marks: 8, max: 10, state: 'draft', at: '2026-10-26T11:00:00+05:30' },
  { key: 'r-aditya-bca302-draft', studentKey: 'aditya', subject: 'bca302', type: 'quiz', marks: 6, max: 10, state: 'draft', at: '2026-10-26T11:05:00+05:30' },
  { key: 'r-ishita-bca101', studentKey: 'ishita', subject: 'bca101', type: 'exam', marks: 20, max: 25, state: 'published', at: '2026-09-26T11:00:00+05:30' },
  { key: 'r-vivaan-bca101', studentKey: 'vivaan', subject: 'bca101', type: 'exam', marks: 22, max: 25, state: 'published', at: '2026-09-26T11:01:00+05:30' },
  { key: 'r-ritika-bca101', studentKey: 'ritika', subject: 'bca101', type: 'exam', marks: 15, max: 25, state: 'published', at: '2026-09-26T11:02:00+05:30' },
  { key: 'r-zaid-bca101', studentKey: 'zaid', subject: 'bca101', type: 'exam', marks: 18, max: 25, state: 'published', at: '2026-09-26T11:03:00+05:30' },
  { key: 'r-kavya-bca101', studentKey: 'kavya', subject: 'bca101', type: 'exam', marks: 24, max: 25, state: 'published', at: '2026-09-26T11:04:00+05:30' },
  { key: 'r-ishita-bca103', studentKey: 'ishita', subject: 'bca103', type: 'quiz', marks: 6, max: 10, state: 'published', at: '2026-10-20T15:30:00+05:30' },
  { key: 'r-vivaan-bca103', studentKey: 'vivaan', subject: 'bca103', type: 'quiz', marks: 8, max: 10, state: 'published', at: '2026-10-20T15:31:00+05:30' },
  { key: 'r-kavya-bca103', studentKey: 'kavya', subject: 'bca103', type: 'quiz', marks: 7, max: 10, state: 'published', at: '2026-10-20T15:32:00+05:30' },
];

// ---------------------------------------------------------------------------
// Circulars (four currently valid, one expired, one draft)
// ---------------------------------------------------------------------------

const CIRCULAR_SEED: Array<schema.NewCircular> = [
  {
    id: detId('circular', 'midsem-date-sheet'),
    title: 'Mid-Semester Examinations: Schedule and Hall Tickets',
    body: 'The mid-semester examinations for the 2026-27 odd term run between 9 and 16 November 2026. The subject-wise date sheet is published on the Exams page. Hall tickets are issued by the examination cell from 1 November — carry a college ID card to every session.',
    authorId: uid('admin'),
    state: 'published',
    publishedAt: new Date('2026-10-24T09:30:00+05:30'),
    createdAt: new Date('2026-10-24T09:25:00+05:30'),
    updatedAt: new Date('2026-10-24T09:30:00+05:30'),
  },
  {
    id: detId('circular', 'fee-instalment-due'),
    title: 'Odd-Term Fee Instalment Due 30 October 2026',
    body: 'The tuition instalment for the 2026-27 odd term is due by 30 October 2026. Pay online through the fee portal or at the accounts counter between 10 am and 4 pm on working days. Collect a receipt for every payment — entries appear on the Fees page once recorded.',
    authorId: uid('admin'),
    state: 'published',
    publishedAt: new Date('2026-10-12T11:00:00+05:30'),
    createdAt: new Date('2026-10-12T10:55:00+05:30'),
    updatedAt: new Date('2026-10-12T11:00:00+05:30'),
  },
  {
    id: detId('circular', 'sports-meet'),
    title: 'Inter-College Sports Meet — 14 November 2026',
    body: 'The annual inter-college sports meet is on Saturday, 14 November 2026 at the district stadium. Events include athletics, cricket, football and chess. Register with the physical education department by 8 November; teams will travel by college bus.',
    authorId: uid('admin'),
    state: 'published',
    publishedAt: new Date('2026-09-30T15:00:00+05:30'),
    expiresAt: new Date('2026-11-16T23:59:00+05:30'),
    createdAt: new Date('2026-09-30T14:50:00+05:30'),
    updatedAt: new Date('2026-09-30T15:00:00+05:30'),
  },
  {
    id: detId('circular', 'registration-verification'),
    title: 'Semester Registration and Attendance Verification',
    body: 'Registration for the 2026-27 odd term is complete. Verify your enrolment details on the profile page and report discrepancies to the registrar within a week. A minimum of 75% attendance is required to sit for the end-semester examinations.',
    authorId: uid('admin'),
    state: 'published',
    publishedAt: new Date('2026-09-08T10:00:00+05:30'),
    createdAt: new Date('2026-09-08T09:50:00+05:30'),
    updatedAt: new Date('2026-09-08T10:00:00+05:30'),
  },
  {
    id: detId('circular', 'freshers-welcome'),
    title: 'Freshers Welcome Programme — 2026 Batch',
    body: 'The freshers welcome for the 2026 batch was held on 12 September 2026 in the main auditorium. Photographs from the event are available with the student council on request.',
    authorId: uid('admin'),
    state: 'published',
    publishedAt: new Date('2026-09-01T12:00:00+05:30'),
    expiresAt: new Date('2026-09-21T00:00:00+05:30'),
    createdAt: new Date('2026-09-01T11:50:00+05:30'),
    updatedAt: new Date('2026-09-01T12:00:00+05:30'),
  },
  {
    id: detId('circular', 'cloud-workshop-draft'),
    title: 'Hands-on Workshop: Introduction to Cloud Deployment',
    body: 'Draft notice for a two-day workshop on deploying web applications to the cloud, planned for late November. Faculty and lab arrangements are being finalised before publication.',
    authorId: uid('admin'),
    state: 'draft',
    createdAt: new Date('2026-10-25T16:40:00+05:30'),
    updatedAt: new Date('2026-10-25T16:40:00+05:30'),
  },
];

// ---------------------------------------------------------------------------
// Notes (nine published across the two cohorts, one draft)
// ---------------------------------------------------------------------------

const NOTE_SEED: Array<schema.NewNote> = [
  {
    id: detId('note', 'arrays-pointers'),
    title: 'Unit 1 — Arrays and Pointer Arithmetic',
    content:
      'Recap of contiguous storage, index arithmetic and the relationship between arrays and pointers. Covers pass-by-reference with arrays, common boundary errors, and the three worked problems from Monday: reverse an array in place, rotate by k positions, and count element frequency.',
    subjectId: subjectId('bca301'),
    authorId: uid('faculty:kulkarni'),
    courseId: courseId('bca'),
    semester: 3,
    publicationState: 'published',
    createdAt: new Date('2026-08-25T10:00:00+05:30'),
    updatedAt: new Date('2026-09-02T16:20:00+05:30'),
  },
  {
    id: detId('note', 'linked-lists'),
    title: 'Linked Lists: Singly and Doubly Linked',
    content:
      'Implementation of push, pop, insert-after and delete-by-key on a singly linked list, followed by the extra prev pointer used in a doubly linked list. Includes the two exam-style questions on detecting a cycle with Floyd\u2019s algorithm.',
    subjectId: subjectId('bca301'),
    authorId: uid('faculty:kulkarni'),
    courseId: courseId('bca'),
    semester: 3,
    publicationState: 'published',
    createdAt: new Date('2026-09-01T11:30:00+05:30'),
    updatedAt: new Date('2026-09-16T09:45:00+05:30'),
  },
  {
    id: detId('note', 'java-classes'),
    title: 'Classes, Objects and the main Method',
    content:
      'Anatomy of a Java class: fields, constructors and methods, and the role of the implicit this reference. The worked example builds a Student class with a display() method and instantiates it from main.',
    subjectId: subjectId('bca302'),
    authorId: uid('faculty:verma'),
    courseId: courseId('bca'),
    semester: 3,
    publicationState: 'published',
    createdAt: new Date('2026-08-27T14:10:00+05:30'),
    updatedAt: new Date('2026-09-10T12:05:00+05:30'),
  },
  {
    id: detId('note', 'er-modelling'),
    title: 'ER Modelling — Entities, Attributes, Relationships',
    content:
      'Mapping the college admission scenario to entities (applicant, programme, seat), attributes and cardinality constraints. Notes on weak entities, plus the checklist used before converting an ER diagram into relations.',
    subjectId: subjectId('bca303'),
    authorId: uid('faculty:iyer'),
    courseId: courseId('bca'),
    semester: 3,
    publicationState: 'published',
    createdAt: new Date('2026-09-22T09:20:00+05:30'),
    updatedAt: new Date('2026-10-01T15:40:00+05:30'),
  },
  {
    id: detId('note', 'propositional-logic'),
    title: 'Propositional Logic and Truth Tables',
    content:
      'Truth tables for and/or/implies, tautologies and contradictions, and the equivalence laws (De Morgan, distributive). Includes the eight practice rows that were assigned in class.',
    subjectId: subjectId('bca304'),
    authorId: uid('faculty:iyer'),
    courseId: courseId('bca'),
    semester: 3,
    publicationState: 'published',
    createdAt: new Date('2026-09-28T13:00:00+05:30'),
    updatedAt: new Date('2026-10-07T11:15:00+05:30'),
  },
  {
    id: detId('note', 'waterfall-incremental'),
    title: 'Waterfall versus Incremental Delivery',
    content:
      'When a fixed-requirements lifecycle still fits, where incremental delivery reduces risk, and how iteration counts are estimated from user-story size. Summary of the case study discussed on Wednesday.',
    subjectId: subjectId('bca305'),
    authorId: uid('faculty:verma'),
    courseId: courseId('bca'),
    semester: 3,
    publicationState: 'published',
    createdAt: new Date('2026-10-14T10:30:00+05:30'),
    updatedAt: new Date('2026-10-21T17:05:00+05:30'),
  },
  {
    id: detId('note', 'normalisation-draft'),
    title: 'Normalisation: 1NF through BCNF',
    content:
      'Draft notes on functional dependencies, candidate keys, and the step-by-step decomposition of the enrolment table. Held back until the practice set is attached.',
    subjectId: subjectId('bca303'),
    authorId: uid('faculty:iyer'),
    courseId: courseId('bca'),
    semester: 3,
    publicationState: 'draft',
    createdAt: new Date('2026-10-25T16:45:00+05:30'),
    updatedAt: new Date('2026-10-25T16:45:00+05:30'),
  },
  {
    id: detId('note', 'c-fundamentals'),
    title: 'C Fundamentals — Variables, Operators, Control Flow',
    content:
      'Scope and storage of variables, arithmetic, relational and logical operators, and if, switch, for and while with worked tracing examples from the first lab session.',
    subjectId: subjectId('bca101'),
    authorId: uid('faculty:kulkarni'),
    courseId: courseId('bca'),
    semester: 1,
    publicationState: 'published',
    createdAt: new Date('2026-08-10T09:15:00+05:30'),
    updatedAt: new Date('2026-08-18T14:30:00+05:30'),
  },
  {
    id: detId('note', 'sets-relations-functions'),
    title: 'Sets, Relations and Functions',
    content:
      'Notation for sets, subset and power set, relation types (reflexive, symmetric, transitive), and testing functions for one-to-one and onto. Practice problems 1 to 6 were assigned in class.',
    subjectId: subjectId('bca103'),
    authorId: uid('faculty:iyer'),
    courseId: courseId('bca'),
    semester: 1,
    publicationState: 'published',
    createdAt: new Date('2026-09-15T11:40:00+05:30'),
    updatedAt: new Date('2026-09-24T10:10:00+05:30'),
  },
  {
    id: detId('note', 'number-systems'),
    title: 'Number Systems and Boolean Algebra',
    content:
      'Conversion between binary, octal, hexadecimal and decimal, two\u2019s-complement representation, and simplification with Boolean identities and K-maps up to three variables.',
    subjectId: subjectId('bca102'),
    authorId: uid('faculty:nambiar'),
    courseId: courseId('bca'),
    semester: 1,
    publicationState: 'published',
    createdAt: new Date('2026-08-20T13:25:00+05:30'),
    updatedAt: new Date('2026-09-05T16:00:00+05:30'),
  },
];

// ---------------------------------------------------------------------------
// Assignments (six published across the cohorts, one draft)
// ---------------------------------------------------------------------------

const ASSIGNMENT_SEED: Array<schema.NewAssignment> = [
  {
    id: detId('assignment', 'a301-labs'),
    title: 'Linked List Operations — Lab Assignment 1',
    description:
      'Implement a singly linked list in C with insert-at-head, insert-at-tail, delete-by-value and reverse. Submit the source code with a half-page write-up on the time complexity of each operation.',
    subjectId: subjectId('bca301'),
    authorId: uid('faculty:kulkarni'),
    courseId: courseId('bca'),
    semester: 3,
    issueDate: '2026-08-24',
    dueDate: '2026-09-11',
    maxMarks: '20',
    publicationState: 'published',
    createdAt: new Date('2026-08-24T09:00:00+05:30'),
  },
  {
    id: detId('assignment', 'a303-sql'),
    title: 'SQL Schema Design and Normalisation',
    description:
      'Design a schema for a small library (members, books, loans) in SQL, insert sample rows, and normalise the design to 3NF. Submit the .sql script plus a short justification of each decomposition step.',
    subjectId: subjectId('bca303'),
    authorId: uid('faculty:iyer'),
    courseId: courseId('bca'),
    semester: 3,
    issueDate: '2026-09-21',
    dueDate: '2026-10-09',
    maxMarks: '20',
    publicationState: 'published',
    createdAt: new Date('2026-09-21T09:00:00+05:30'),
  },
  {
    id: detId('assignment', 'a302-project'),
    title: 'Java Mini-Project: Library Console Application',
    description:
      'Build a console application in Java that maintains book records with add, search, issue and return operations using classes and collections. Submit the project code and a README describing the class design.',
    subjectId: subjectId('bca302'),
    authorId: uid('faculty:verma'),
    courseId: courseId('bca'),
    semester: 3,
    issueDate: '2026-10-13',
    dueDate: '2026-11-06',
    maxMarks: '30',
    publicationState: 'published',
    createdAt: new Date('2026-10-13T09:00:00+05:30'),
  },
  {
    id: detId('assignment', 'a304-graphs'),
    title: 'Discrete Mathematics Problem Set 2 — Graphs',
    description:
      'Solve the graph-theory problems in the problem set: traversal orders, shortest paths, planarity checks and one proof by induction. Show full working — answers without derivation are not accepted.',
    subjectId: subjectId('bca304'),
    authorId: uid('faculty:iyer'),
    courseId: courseId('bca'),
    semester: 3,
    issueDate: '2026-10-26',
    dueDate: '2026-11-13',
    maxMarks: '15',
    publicationState: 'published',
    createdAt: new Date('2026-10-26T09:30:00+05:30'),
  },
  {
    id: detId('assignment', 'a305-srs'),
    title: 'Software Requirements Specification — Template Exercise',
    description:
      'Draft assignment: fill in the SRS template for the case study handed out in class. This will be published once the rubric has been finalised.',
    subjectId: subjectId('bca305'),
    authorId: uid('faculty:verma'),
    courseId: courseId('bca'),
    semester: 3,
    issueDate: '2026-11-02',
    dueDate: '2026-11-27',
    maxMarks: '25',
    publicationState: 'draft',
    createdAt: new Date('2026-10-25T17:10:00+05:30'),
  },
  {
    id: detId('assignment', 'a101-loops'),
    title: 'C Programming Problem Set: Loops and Arrays',
    description:
      'Write programs for the twelve exercises on loops, nested loops and single-dimensional arrays. Submit one file with clearly labelled solutions for each exercise number.',
    subjectId: subjectId('bca101'),
    authorId: uid('faculty:kulkarni'),
    courseId: courseId('bca'),
    semester: 1,
    issueDate: '2026-09-07',
    dueDate: '2026-09-25',
    maxMarks: '20',
    publicationState: 'published',
    createdAt: new Date('2026-09-07T09:00:00+05:30'),
  },
  {
    id: detId('assignment', 'a102-conversions'),
    title: 'Number System Conversions — Practice Sheet',
    description:
      'Complete the conversion table (binary, octal, hexadecimal, decimal), solve the two\u2019s-complement additions and simplify the five Boolean expressions. Show each intermediate step.',
    subjectId: subjectId('bca102'),
    authorId: uid('faculty:nambiar'),
    courseId: courseId('bca'),
    semester: 1,
    issueDate: '2026-10-19',
    dueDate: '2026-11-06',
    maxMarks: '10',
    publicationState: 'published',
    createdAt: new Date('2026-10-19T09:00:00+05:30'),
  },
];

// ---------------------------------------------------------------------------
// Submissions (graded / returned / submitted / late; students without a
// row are simply not submitted — matches how the app behaves)
// ---------------------------------------------------------------------------

type SubmissionSeed = {
  assignment: string;
  student: string;
  content: string;
  submittedAt: string;
  status: 'submitted' | 'late' | 'graded' | 'returned';
  marks?: string;
  feedback?: string;
  gradedAt?: string;
};

const SUBMISSION_SEED: SubmissionSeed[] = [
  {
    assignment: 'a301-labs',
    student: 'aarav',
    content: 'Implements push, pop, insertAfter and deleteByKey; reverse uses an iterative three-pointer walk. The write-up covers O(n) traversal and O(1) insert-at-head.',
    submittedAt: '2026-09-09T16:20:00+05:30',
    status: 'graded',
    marks: '18',
    feedback: 'Clean implementation and correct complexity notes. Minor: handle the empty-list case in deleteByKey.',
    gradedAt: '2026-09-14T11:05:00+05:30',
  },
  {
    assignment: 'a301-labs',
    student: 'priya',
    content: 'All four operations work against the sample test cases. Reverse is implemented by relinking nodes rather than copying data.',
    submittedAt: '2026-09-10T21:05:00+05:30',
    status: 'graded',
    marks: '15',
    feedback: 'Operations are correct. The reverse function can be simplified — see the handout example.',
    gradedAt: '2026-09-14T11:40:00+05:30',
  },
  {
    assignment: 'a301-labs',
    student: 'rohan',
    content: 'Source file with header comments for each function, plus a driver that exercises duplicate keys and an empty list. Write-up discusses why delete-by-value is O(n).',
    submittedAt: '2026-09-11T09:15:00+05:30',
    status: 'graded',
    marks: '19',
    feedback: 'Excellent edge-case coverage, including duplicate keys.',
    gradedAt: '2026-09-14T12:10:00+05:30',
  },
  {
    assignment: 'a301-labs',
    student: 'ananya',
    content: 'Working code for insert-at-head, insert-at-tail and reverse. Delete-by-value handles the head case only.',
    submittedAt: '2026-09-08T18:44:00+05:30',
    status: 'graded',
    marks: '12',
    feedback: 'Works for the sample cases, but the write-up omits the complexity of delete-by-value. Revise and resubmit for full marks.',
    gradedAt: '2026-09-15T10:30:00+05:30',
  },
  {
    assignment: 'a301-labs',
    student: 'karthik',
    content: 'Complete implementation with a small menu-driven test harness. Output screenshots are pasted into the write-up.',
    submittedAt: '2026-09-10T12:00:00+05:30',
    status: 'graded',
    marks: '13',
    feedback: 'Correct output; comments and indentation need attention before this style of code is submitted again.',
    gradedAt: '2026-09-15T10:55:00+05:30',
  },
  {
    assignment: 'a301-labs',
    student: 'sneha',
    content: 'First three exercises are implemented; the remaining two are referenced from a separate notebook scan.',
    submittedAt: '2026-09-11T23:40:00+05:30',
    status: 'returned',
    marks: '8',
    feedback: 'Problems 4 and 5 are missing from the submission. Add them and resubmit by 18 September.',
    gradedAt: '2026-09-14T14:20:00+05:30',
  },
  {
    assignment: 'a301-labs',
    student: 'imran',
    content: 'All operations coded and tested with a few manual cases; the complexity write-up is appended at the end of the file.',
    submittedAt: '2026-09-11T20:10:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a301-labs',
    student: 'tanvi',
    content: 'Reverse and insert-after implemented with descriptive variable names; short write-up included for each function.',
    submittedAt: '2026-09-10T17:35:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a301-labs',
    student: 'aditya',
    content: 'Submitted the final code after fixing a segmentation fault in delete-by-value; write-up attached as a separate document.',
    submittedAt: '2026-09-14T08:50:00+05:30',
    status: 'late',
  },
  {
    assignment: 'a303-sql',
    student: 'aarav',
    content: 'Schema with members, books and loans tables, primary and foreign keys declared, plus ten sample inserts. Normalised to 3NF.',
    submittedAt: '2026-10-07T14:25:00+05:30',
    status: 'graded',
    marks: '16',
    feedback: 'Schema is in 3NF with sensible keys. The loans table needs an explicit return date column.',
    gradedAt: '2026-10-13T15:10:00+05:30',
  },
  {
    assignment: 'a303-sql',
    student: 'rohan',
    content: 'Full script with the ER sketch in comments, indexed queries for the two common lookups, and sample data covering the edge cases.',
    submittedAt: '2026-10-08T19:50:00+05:30',
    status: 'graded',
    marks: '19',
    feedback: 'Strong submission — indexes and sample data were beyond the brief.',
    gradedAt: '2026-10-13T15:35:00+05:30',
  },
  {
    assignment: 'a303-sql',
    student: 'ananya',
    content: 'Decomposition steps documented one by one from the unnormalised enrolment table up to 3NF, with the SQL script attached.',
    submittedAt: '2026-10-09T11:05:00+05:30',
    status: 'graded',
    marks: '14',
    feedback: 'Decomposition to 3NF is correct; justify the removal of the partial dependency in one line.',
    gradedAt: '2026-10-13T16:00:00+05:30',
  },
  {
    assignment: 'a303-sql',
    student: 'sneha',
    content: 'Library schema in SQL with a short write-up mapping each relation to its functional dependencies.',
    submittedAt: '2026-10-08T13:30:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a303-sql',
    student: 'tanvi',
    content: 'Script covering the schema, inserts and three sample queries; normalisation justification included as comments.',
    submittedAt: '2026-10-09T22:15:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a303-sql',
    student: 'karthik',
    content: 'Submitted over the weekend after extending the sample data; normalisation notes are in a companion text file.',
    submittedAt: '2026-10-12T10:40:00+05:30',
    status: 'late',
  },
  {
    assignment: 'a302-project',
    student: 'aarav',
    content: 'Console app with Book and Library classes; search by title or author, and issue/return update an in-memory loans list. The README includes the class diagram.',
    submittedAt: '2026-10-24T18:05:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a302-project',
    student: 'priya',
    content: 'Implemented with an ArrayList of Book objects and a menu loop; input validation covers issue and return against unknown IDs.',
    submittedAt: '2026-10-26T20:30:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a302-project',
    student: 'rohan',
    content: 'Two classes, Book and LibraryManager, with persistence to a text file between runs. Test log attached showing fifteen sample operations.',
    submittedAt: '2026-10-25T12:45:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a101-loops',
    student: 'ishita',
    content: 'All twelve programs compile and run; sample input and output are pasted below each listing in the submitted file.',
    submittedAt: '2026-09-23T17:10:00+05:30',
    status: 'graded',
    marks: '17',
    feedback: 'All twelve programs work. Two solutions use unnecessary nested loops — see the alternative in class.',
    gradedAt: '2026-09-29T11:20:00+05:30',
  },
  {
    assignment: 'a101-loops',
    student: 'vivaan',
    content: 'Programs for exercises 1 to 10 with a short note on loop selection; exercises 11 and 12 are stubbed with comments.',
    submittedAt: '2026-09-24T21:35:00+05:30',
    status: 'graded',
    marks: '14',
    feedback: 'Correct output for exercises 1 to 10; exercises 11 and 12 are incomplete.',
    gradedAt: '2026-09-29T11:45:00+05:30',
  },
  {
    assignment: 'a101-loops',
    student: 'ritika',
    content: 'Neat, commented solutions with sample input/output blocks for each exercise, including the pattern-printing problems.',
    submittedAt: '2026-09-22T16:00:00+05:30',
    status: 'graded',
    marks: '19',
    feedback: 'Well-commented solutions with sample input/output for each problem.',
    gradedAt: '2026-09-29T12:15:00+05:30',
  },
  {
    assignment: 'a101-loops',
    student: 'zaid',
    content: 'Single file with labelled sections for each exercise; array problems include the trace tables requested in class.',
    submittedAt: '2026-09-25T13:20:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a101-loops',
    student: 'kavya',
    content: 'Submitted after the deadline — all twelve exercises are included with a note explaining the delay.',
    submittedAt: '2026-09-28T09:05:00+05:30',
    status: 'late',
  },
  {
    assignment: 'a102-conversions',
    student: 'ishita',
    content: 'Conversion table completed with workings shown below each row; two\u2019s-complement additions verified by converting back to decimal.',
    submittedAt: '2026-10-25T19:40:00+05:30',
    status: 'submitted',
  },
  {
    assignment: 'a102-conversions',
    student: 'vivaan',
    content: 'All five Boolean expressions simplified using De Morgan\u2019s laws and distributivity, with each step labelled.',
    submittedAt: '2026-10-26T11:55:00+05:30',
    status: 'submitted',
  },
];

// ---------------------------------------------------------------------------
// Fee ledger (amounts, dates and statuses agree with the app's own
// derivation: outstanding <= 0 → paid; past due with outstanding → overdue)
// ---------------------------------------------------------------------------

type FeeSeed = {
  student: string;
  feeType: string;
  due: string;
  amountDue: string;
  amountPaid: string;
  status: 'unpaid' | 'partially_paid' | 'paid' | 'overdue';
  reference?: string;
};

const FEE_SEED: FeeSeed[] = [
  { student: 'aarav', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '38000', status: 'paid', reference: 'UPI-20260805-R7T2X9' },
  { student: 'priya', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '38000', status: 'paid', reference: 'NEFT-20260811-SBIN-4471209' },
  { student: 'rohan', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '15000', status: 'partially_paid', reference: 'UPI-20260902-P3L8W1' },
  { student: 'ananya', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '19000', status: 'partially_paid', reference: 'NEFT-20260912-HDFC-1180342' },
  { student: 'karthik', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '0', status: 'unpaid' },
  { student: 'sneha', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '38000', status: 'paid', reference: 'CHQ-20260820-100455' },
  { student: 'imran', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '0', status: 'unpaid' },
  { student: 'tanvi', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '12000', status: 'partially_paid', reference: 'UPI-20260918-K5C7M2' },
  { student: 'aditya', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '0', status: 'unpaid' },
  { student: 'aarav', feeType: 'exam', due: '2026-10-10', amountDue: '1200', amountPaid: '1200', status: 'paid', reference: 'UPI-20261002-B4N6D8' },
  { student: 'sneha', feeType: 'exam', due: '2026-10-10', amountDue: '1200', amountPaid: '1200', status: 'paid', reference: 'CHQ-20261003-100512' },
  { student: 'rohan', feeType: 'exam', due: '2026-10-10', amountDue: '1200', amountPaid: '0', status: 'overdue' },
  { student: 'imran', feeType: 'exam', due: '2026-10-10', amountDue: '1200', amountPaid: '0', status: 'overdue' },
  { student: 'priya', feeType: 'library', due: '2026-11-15', amountDue: '500', amountPaid: '500', status: 'paid', reference: 'UPI-20261020-V8Q2L5' },
  { student: 'ananya', feeType: 'library', due: '2026-11-15', amountDue: '500', amountPaid: '300', status: 'partially_paid', reference: 'UPI-20261024-M3X9R7' },
  { student: 'tanvi', feeType: 'library', due: '2026-11-15', amountDue: '500', amountPaid: '0', status: 'unpaid' },
  { student: 'ishita', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '38000', status: 'paid', reference: 'NEFT-20260814-ICIC-3305127' },
  { student: 'vivaan', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '38000', status: 'paid', reference: 'UPI-20260807-Z6H4S2' },
  { student: 'ritika', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '20000', status: 'partially_paid', reference: 'UPI-20260928-T9J5B3' },
  { student: 'zaid', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '0', status: 'unpaid' },
  { student: 'kavya', feeType: 'tuition', due: '2026-10-30', amountDue: '38000', amountPaid: '10000', status: 'partially_paid', reference: 'NEFT-20261019-AXIS-7719264' },
  { student: 'ishita', feeType: 'lab', due: '2026-10-15', amountDue: '1500', amountPaid: '1500', status: 'paid', reference: 'UPI-20261010-C2W8P4' },
  { student: 'zaid', feeType: 'lab', due: '2026-10-15', amountDue: '1500', amountPaid: '0', status: 'overdue' },
];

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool, { schema });

  // Idempotency: this dataset's own admin row marks a completed seed run.
  const marker = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.id, uid('admin')))
    .limit(1);
  if (marker.length > 0 && !RESET_REQUESTED) {
    console.log('db:seed — development dataset already present, nothing to do.');
    await pool.end();
    return;
  }

  if (!RESET_REQUESTED) {
    const probe = await pool.query<{ n: number }>('select count(*)::int as n from "user"');
    if (probe.rows[0].n > 0) {
      console.error('db:seed — existing application data detected that this seed did not create.');
      console.error('  For a development-only reset, re-run with: SEED_RESET=1 pnpm db:seed');
      await pool.end();
      process.exit(1);
    }
  }

  const pwd = hashDemoPassword(DEMO_PASSWORD);

  await db.transaction(async (tx) => {
    if (RESET_REQUESTED) {
      const truncateSql = `TRUNCATE TABLE ${APP_TABLES.map((t) => `"${t}"`).join(', ')}`;
      await tx.execute(sql.raw(truncateSql));
    }

    // Auth accounts ---------------------------------------------------------
    const userRows: Array<schema.NewUser & { id: string }> = [
      { id: uid('admin'), name: 'Ganesh Subramanian', email: demoEmail('admin'), role: 'admin', bio: 'Registrar\u2019s office — accounts and records administration.' },
      ...FACULTY_SEED.map((f) => ({
        id: uid(`faculty:${f.key}`),
        name: f.name,
        email: f.email,
        role: 'faculty' as const,
        phone: f.phone,
      })),
      ...STUDENT_SEED.map((s) => ({
        id: uid(`student:${s.key}`),
        name: s.name,
        email: s.email,
        role: 'student' as const,
        bio: s.bio,
      })),
    ];
    await tx.insert(schema.user).values(userRows);

    // Passwords on `account` — every demo account shares the documented
    // password. accountId must equal user.id (Better Auth's credential
    // lookup matches `account.accountId === userRecord.user.id`).
    await tx.insert(schema.account).values(
      userRows.map((u) => ({
        id: detId('account', u.id),
        accountId: u.id,
        providerId: 'credential',
        userId: u.id,
        password: pwd,
      }))
    );

    // Programs, subjects, offerings ------------------------------------------
    await tx.insert(schema.course).values(COURSE_SEED);
    await tx.insert(schema.subject).values(SUBJECT_SEED);
    await tx.insert(schema.subjectOffering).values(OFFERING_SEED);

    // Profiles ---------------------------------------------------------------
    await tx.insert(schema.faculty).values(
      FACULTY_SEED.map((f) => ({
        id: profileFacultyId(f.key),
        userId: uid(`faculty:${f.key}`),
        staffId: f.staffId,
        ...split(f.name),
        email: f.email,
        phone: f.phone,
        department: f.department,
      }))
    );
    await tx.insert(schema.student).values(
      STUDENT_SEED.map((s) => ({
        id: profileStudentId(s.key),
        userId: uid(`student:${s.key}`),
        registrationNumber: s.reg,
        ...split(s.name),
        dateOfBirth: new Date(s.dob),
        email: s.email,
        phone: s.phone,
        programId: courseId('bca'),
        currentSemester: s.semester,
        admissionYear: s.admissionYear,
        enrollmentStatus: 'active' as const,
      }))
    );

    await tx.insert(schema.facultySubject).values(FACULTY_SUBJECT_SEED);
    await tx.insert(schema.timetableEntry).values(TIMETABLE_SEED);
    await tx.insert(schema.examEntry).values(EXAM_SEED);

    // Results (grade derived exactly as the app derives it) -------------------
    await tx.insert(schema.result).values(
      RESULT_SEED.map((r) => {
        const at = new Date(r.at);
        return {
          id: detId('result', r.key),
          studentId: profileStudentId(r.studentKey),
          subjectId: subjectId(r.subject),
          academicTerm: TERM,
          assessmentType: r.type,
          marksObtained: String(r.marks),
          maxMarks: String(r.max),
          grade: computeGrade(r.marks, r.max),
          publicationState: r.state,
          publishedAt: r.state === 'published' ? at : null,
          createdAt: at,
        };
      })
    );

    await tx.insert(schema.circular).values(CIRCULAR_SEED);
    await tx.insert(schema.note).values(NOTE_SEED);
    await tx.insert(schema.assignment).values(ASSIGNMENT_SEED);

    await tx.insert(schema.submission).values(
      SUBMISSION_SEED.map((s) => ({
        id: detId('submission', `${s.assignment}:${s.student}`),
        assignmentId: detId('assignment', s.assignment),
        studentId: profileStudentId(s.student),
        content: s.content,
        submittedAt: new Date(s.submittedAt),
        status: s.status,
        marks: s.marks,
        feedback: s.feedback,
        gradedAt: s.gradedAt ? new Date(s.gradedAt) : null,
      }))
    );

    await tx.insert(schema.feeRecord).values(
      FEE_SEED.map((f) => ({
        id: detId('fee', `${f.student}:${f.feeType}`),
        studentId: profileStudentId(f.student),
        feeType: f.feeType,
        academicTerm: TERM,
        amountDue: f.amountDue,
        amountPaid: f.amountPaid,
        dueDate: f.due,
        status: f.status,
        paymentReference: f.reference ?? null,
      }))
    );

    await tx.insert(schema.auditEvent).values({
      id: detId('audit', 'seed'),
      actorUserId: uid('admin'),
      action: 'system.seed',
      resourceType: 'system',
      resourceId: 'campusos-dev-seed',
      metadata: { term: TERM, dataset: 'student-facing development seed' },
    });
  });

  // Row counts straight from the database (post-commit).
  const counts: Array<[string, number]> = [];
  for (const t of APP_TABLES) {
    const res = await pool.query<{ n: number }>(`select count(*)::int as n from "${t}"`);
    counts.push([t, res.rows[0].n]);
  }

  const count = (t: string) => counts.find(([name]) => name === t)?.[1] ?? 0;
  console.log(`db:seed — development dataset applied${RESET_REQUESTED ? ' (development reset: application data cleared first)' : ''}.`);
  console.log(`  term: ${TERM}`);
  console.log(`  users: ${count('user')} (1 admin, ${FACULTY_SEED.length} faculty, ${STUDENT_SEED.length} students)`);
  console.log(
    `  courses: ${count('course')}; subjects: ${count('subject')}; offerings: ${count('subject_offering')}; ` +
      `faculty_subject: ${count('faculty_subject')}; students: ${count('student')}; faculty: ${count('faculty')}`
  );
  console.log(
    `  timetable: ${count('timetable_entry')}; exams: ${count('exam_entry')}; results: ${count('result')}; ` +
      `notes: ${count('note')}; assignments: ${count('assignment')}; submissions: ${count('submission')}`
  );
  console.log(`  fees: ${count('fee_record')}; circulars: ${count('circular')}; audit events: ${count('audit_event')}; sessions: ${count('session')}`);
  console.log(`  Demo accounts on ${DEMO_DOMAIN} (development only) — documented password for ALL seeded accounts: ${DEMO_PASSWORD}`);
  console.log(`  student: ${demoEmail('aarav.sharma')} / faculty: ${demoEmail('rajat.kulkarni')} / admin: ${demoEmail('admin')}`);
  await pool.end();
}

main().catch((err) => {
  console.error('db:seed failed:', err);
  process.exit(1);
});
