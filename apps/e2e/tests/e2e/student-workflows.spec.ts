import { expect, test } from '@playwright/test';
import { loginAs, openNav, runtime, seedFixture, tableRow } from './helpers';
import type { E2eFixture } from '../../src/fixtures';

let fixture: E2eFixture;

test.beforeEach(async () => {
  fixture = await seedFixture();
});

test('student workflows render live records and accept an assignment submission', async ({ page }) => {
  await loginAs(page, runtime.identities.student);

  await openNav(page, 'Timetable');
  await expect(tableRow(page, fixture.timetableRoom)).toBeVisible();

  await openNav(page, 'Exams');
  await expect(tableRow(page, fixture.examVenue)).toBeVisible();

  await openNav(page, 'Results');
  await expect(tableRow(page, fixture.resultMarks)).toBeVisible();

  await openNav(page, 'Circulars');
  const circularRow = tableRow(page, fixture.circularTitle);
  await expect(circularRow).toBeVisible();
  await circularRow.getByRole('button', { name: 'Read' }).click();
  await expect(page.getByRole('dialog').getByText('Read the E2E orientation notice before classes begin.')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

  await openNav(page, 'Notes');
  await expect(tableRow(page, fixture.noteTitle)).toBeVisible();

  await openNav(page, 'Fees');
  await expect(tableRow(page, fixture.feeType)).toBeVisible();

  await openNav(page, 'Assignments');
  const assignmentRow = tableRow(page, fixture.assignmentTitle);
  await expect(assignmentRow).toBeVisible();
  await assignmentRow.getByRole('button', { name: 'Submit work' }).click();

  const submissionContent = 'Browser student submission content';
  const submitDialog = page.getByRole('dialog');
  await submitDialog.locator('#submission-content').fill(submissionContent);
  await submitDialog.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(submitDialog).toHaveCount(0);

  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/learning/submissions');
      if (!response.ok()) return null;
      const payload = (await response.json()) as { data: Array<{ content: string | null }> };
      return payload.data[0]?.content ?? null;
    })
    .toBe(submissionContent);

  await openNav(page, 'Submissions');
  await expect(page.locator('tbody').getByRole('row').filter({ hasText: 'submitted' })).toBeVisible();
});
