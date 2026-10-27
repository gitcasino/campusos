// Centralized grade calculation (spec.md §5.8 / §7.8): letter grades are
// derived in exactly one place so result entry and any future caller never
// disagree. Scale matches the seeded records (92%→A, 84%→B, 72%→C).

const BANDS: Array<{ minPercent: number; grade: string }> = [
  { minPercent: 90, grade: 'A' },
  { minPercent: 80, grade: 'B' },
  { minPercent: 70, grade: 'C' },
  { minPercent: 60, grade: 'D' },
  { minPercent: 50, grade: 'E' },
  { minPercent: 0, grade: 'F' },
];

/** Letter grade for a marks/maxMarks pair (percentage bands, floor bound). */
export function computeGrade(marks: number, maxMarks: number): string | null {
  if (!Number.isFinite(marks) || !Number.isFinite(maxMarks) || maxMarks <= 0) return null;
  const percent = (marks / maxMarks) * 100;
  for (const band of BANDS) {
    if (percent >= band.minPercent) return band.grade;
  }
  return null;
}
