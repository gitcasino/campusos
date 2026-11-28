import { expect, test } from '@playwright/test';
import { loginAs, logout, runtime, seedFixture } from './helpers';

test.beforeEach(async () => {
  await seedFixture();
});

test('student signs in, rejects admin access, and logout invalidates the session', async ({ page }) => {
  const identity = runtime.identities.student;
  await loginAs(page, identity);

  await expect(page.locator('#sidebar').getByRole('link', { name: 'Reports' })).toHaveCount(0);
  await page.goto('/reports');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: `Welcome back, ${identity.name}` })).toBeVisible();

  const audit = await page.request.get('/api/v1/ops/audit');
  expect(audit.status()).toBe(403);

  await logout(page);
  const session = await page.request.get('/api/v1/auth/me');
  expect(session.status()).toBe(401);

  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
});

test('faculty signs in and cannot enter admin-only areas', async ({ page }) => {
  const identity = runtime.identities.faculty;
  await loginAs(page, identity);

  await expect(page.locator('#sidebar').getByRole('link', { name: 'Reports' })).toHaveCount(0);
  await page.goto('/reports');
  await expect(page).toHaveURL(/\/$/);

  const audit = await page.request.get('/api/v1/ops/audit');
  expect(audit.status()).toBe(403);
  const fees = await page.request.get('/api/v1/ops/fees');
  expect(fees.status()).toBe(403);
});
