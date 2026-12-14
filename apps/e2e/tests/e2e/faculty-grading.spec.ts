import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { createSignedInContext, openNav, runtime, seedFixture, tableRow } from './helpers';
import type { E2eFixture } from '../../src/fixtures';

let fixture: E2eFixture;

test.beforeEach(async () => {
  fixture = await seedFixture();
});

test('faculty publishes an assignment, student submits, and faculty grades it', async ({ browser }) => {
  const title = `E2E Browser Assignment ${randomBytes(4).toString('hex')}`;
  const faculty = await createSignedInContext(browser, runtime.identities.faculty);
  const student = await createSignedInContext(browser, runtime.identities.student);

  try {
    await openNav(faculty.page, 'Assignments');
    await faculty.page.getByRole('button', { name: '+ New Assignment' }).click();

    const createDialog = faculty.page.getByRole('dialog');
    await createDialog.getByLabel('Title').fill(title);
    await createDialog.getByLabel('Description').fill('Created during the E2E browser workflow.');
    await createDialog.getByLabel('Subject').selectOption(fixture.subjectId);
    await createDialog.getByLabel('Program').selectOption(fixture.courseId);
    await createDialog.getByLabel('Semester').fill(String(fixture.semester));
    await createDialog.getByLabel('Issue date').fill('2029-12-01');
    await createDialog.getByLabel('Due date').fill('2030-01-20');
    await createDialog.getByLabel('Maximum marks').fill('50');
    await createDialog.getByRole('button', { name: 'Create draft assignment' }).click();

    const facultyAssignmentRow = tableRow(faculty.page, title);
    await expect(facultyAssignmentRow).toBeVisible();
    await facultyAssignmentRow.getByRole('button', { name: 'Publish' }).click();
    await expect(tableRow(faculty.page, title).getByText('published')).toBeVisible();

    await openNav(student.page, 'Assignments');
    const studentAssignmentRow = tableRow(student.page, title);
    await expect(studentAssignmentRow).toBeVisible();
    await studentAssignmentRow.getByRole('button', { name: 'Submit work' }).click();

    const submissionContent = 'Browser-created submission content';
    const submitDialog = student.page.getByRole('dialog');
    await submitDialog.locator('#submission-content').fill(submissionContent);
    await submitDialog.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(submitDialog).toHaveCount(0);

    await openNav(faculty.page, 'Submissions');
    const assignmentFilter = faculty.page.getByLabel('Filter by assignment');
    await expect(assignmentFilter.locator('option', { hasText: title })).toHaveCount(1);
    await assignmentFilter.selectOption({ label: `${title} (due 2030-01-20)` });

    const submissionRow = tableRow(faculty.page, runtime.identities.student.name);
    await expect(submissionRow).toBeVisible();
    await submissionRow.getByRole('button', { name: 'Grade' }).click();

    const gradeDialog = faculty.page.getByRole('dialog');
    await expect(gradeDialog.getByText(submissionContent)).toBeVisible();
    await gradeDialog.locator('#grade-marks').fill('42');
    await gradeDialog.locator('#grade-feedback').fill('Clear browser E2E feedback');
    await gradeDialog.getByRole('button', { name: 'Grade & Return' }).click();

    await expect(gradeDialog).toHaveCount(0);
    await expect(tableRow(faculty.page, runtime.identities.student.name).getByText('returned')).toBeVisible();

    await openNav(student.page, 'Submissions');
    const gradedRow = tableRow(student.page, 'Clear browser E2E feedback');
    await expect(gradedRow).toBeVisible();
    await expect(gradedRow.getByRole('cell', { name: '42.00', exact: true })).toBeVisible();
    await expect(gradedRow.getByText('returned')).toBeVisible();
  } finally {
    await faculty.context.close();
    await student.context.close();
  }
});
