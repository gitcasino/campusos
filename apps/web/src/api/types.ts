// Domain types mirrored from the API (spec.md section 8).

export interface Student {
  id: string;
  userId: string;
  registrationNumber: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string | null;
  email: string;
  phone: string | null;
  programId: string | null;
  currentSemester: number | null;
  admissionYear: number | null;
  enrollmentStatus: 'active' | 'suspended' | 'graduated' | 'withdrawn' | 'archived';
  programName?: string | null;
}

export interface Faculty {
  id: string;
  userId: string;
  staffId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  department: string | null;
  employmentStatus: 'active' | 'on_leave' | 'terminated' | 'retired';
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'faculty' | 'student';
  disabledAt: string | null;
  createdAt: string;
}

export interface Course {
  id: string;
  code: string;
  name: string;
  description: string | null;
  durationSemesters: number;
  isActive: boolean;
}

export interface Subject {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isActive: boolean;
}

export interface SubjectOffering {
  id: string;
  courseId: string;
  subjectId: string;
  semester: number;
  isRequired: boolean;
  credits: number | null;
  courseCode?: string;
  subjectCode?: string;
  subjectName?: string;
}

export interface FacultySubject {
  id: string;
  facultyId: string;
  subjectId: string;
  facultyName?: string;
  subjectCode?: string;
  subjectName?: string;
}

export interface TimetableEntry {
  id: string;
  courseId: string;
  semester: number;
  subjectId: string;
  facultyId: string;
  weekday: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';
  startTime: string;
  endTime: string;
  room: string | null;
  academicTerm: string;
  section: string | null;
  courseCode?: string;
  courseName?: string;
  subjectCode?: string;
  subjectName?: string;
  facultyName?: string;
}

export interface ExamEntry {
  id: string;
  courseId: string;
  semester: number;
  subjectId: string;
  examDate: string;
  startTime: string;
  endTime: string;
  venue: string;
  academicTerm: string;
  publicationState: 'draft' | 'published' | 'archived';
  courseCode?: string;
  subjectCode?: string;
  subjectName?: string;
}

export interface Result {
  id: string;
  studentId: string;
  subjectId: string;
  academicTerm: string;
  assessmentType: 'exam' | 'assignment' | 'quiz' | 'project' | 'presentation';
  marksObtained: string | number;
  maxMarks: string | number;
  grade: string | null;
  publicationState: 'draft' | 'published' | 'archived';
  publishedAt: string | null;
  subjectCode?: string;
  subjectName?: string;
  studentName?: string;
  registrationNumber?: string;
}

export interface Note {
  id: string;
  authorId: string;
  title: string;
  content: string;
  subjectId: string;
  courseId: string;
  semester: number;
  publicationState: 'draft' | 'published' | 'archived';
  subjectCode?: string;
  subjectName?: string;
  courseCode?: string;
  authorName?: string;
}

export interface Assignment {
  id: string;
  authorId: string;
  title: string;
  description: string;
  subjectId: string;
  courseId: string;
  semester: number;
  issueDate: string;
  dueDate: string;
  maxMarks: string | number;
  publicationState: 'draft' | 'published' | 'archived';
  subjectCode?: string;
  subjectName?: string;
  authorName?: string;
  submissionCount?: number;
}

export interface Submission {
  id: string;
  assignmentId: string;
  studentId: string;
  content: string | null;
  submittedAt: string | null;
  status: 'not_submitted' | 'submitted' | 'late' | 'graded' | 'returned';
  marks: string | null;
  feedback: string | null;
  gradedAt: string | null;
  studentName?: string;
  registrationNumber?: string;
}

export interface Circular {
  id: string;
  authorId: string;
  title: string;
  body: string;
  state: 'draft' | 'published' | 'archived';
  publishedAt: string | null;
  expiresAt: string | null;
  authorName?: string;
}

export interface FeeRecord {
  id: string;
  studentId: string;
  feeType: string;
  academicTerm: string;
  amountDue: string;
  amountPaid: string;
  dueDate: string;
  status: 'unpaid' | 'partially_paid' | 'paid' | 'overdue';
  paymentReference: string | null;
  studentName?: string;
  registrationNumber?: string;
}

export interface AuditEvent {
  id: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  requestId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  actorName?: string | null;
}

export interface DashboardMetrics {
  activeStudents: number;
  activeFaculty: number;
  programs: number;
  activeSubjects: number;
  outstandingFees: number;
  overdueFees: number;
  outstandingFeeAmount: number;
  upcomingExams: number;
  activeAssignments: number;
  totalUsers: number;
}

export interface AdminDashboard {
  role: 'admin';
  metrics: DashboardMetrics;
  recentCirculars: Circular[];
  recentAudit: AuditEvent[];
}

export interface FacultyDashboard {
  role: 'faculty';
  subjectCount: number;
  subjectIds: string[];
  subjects: Array<{ subjectId: string; subjectCode: string; subjectName: string }>;
  todayClasses: Array<{
    id: string;
    startTime: string;
    endTime: string;
    room: string | null;
    weekday: string;
    semester: number | null;
    courseCode: string | null;
    subjectCode: string;
    subjectName: string;
  }>;
  pendingGrading: number;
  draftResults: number;
  upcomingAssignments: Assignment[];
  recentCirculars: Circular[];
  message?: string;
}

export interface StudentDashboard {
  role: 'student';
  fees: FeeRecord[];
  totalDue: number;
  totalPaid: number;
  recentResults: Result[];
}

export interface ReportAggregates {
  studentsPerProgram: Array<{ courseId: string; programName: string; programCode: string; count: number }>;
  feeTotals: Array<{ status: string; count: number; totalDue: number; totalPaid: number }>;
  publishedResults: Array<{ subjectCode: string; subjectName: string; publishedCount: number }>;
}

/** Navbar global-search hit (role-scoped server-side via /api/v1/ops/search). */
export interface SearchRow {
  type: 'student' | 'faculty' | 'program' | 'subject' | 'assignment' | 'note' | 'circular';
  label: string;
  detail: string;
  to: string;
}
