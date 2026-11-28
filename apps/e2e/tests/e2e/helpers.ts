import { randomBytes } from 'node:crypto';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { resetAndSeed, type E2eFixture } from '../../src/fixtures';
import { readRuntime, type E2eIdentity, type E2eRuntime } from '../../src/runtime';

export const runtime: E2eRuntime = readRuntime();

export function seedFixture(): Promise<E2eFixture> {
  return resetAndSeed(runtime.databaseUrl, runtime);
}

export function tableRow(page: Page, text: string) {
  return page.getByRole('row').filter({ hasText: text });
}

export async function loginAs(page: Page, identity: E2eIdentity) {
  await page.goto('/login');
  await page.locator('#email').fill(identity.email);
  await page.locator('#password').fill(identity.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: `Welcome back, ${identity.name}` })).toBeVisible();
}

export async function logout(page: Page) {
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
}

export async function openNav(page: Page, label: string) {
  await page.locator('#sidebar').getByRole('link', { name: label, exact: true }).click();
}

export async function createSignedInContext(
  browser: Browser,
  identity: E2eIdentity,
): Promise<{ context: BrowserContext; page: Page }> {
  const octet = (randomBytes(2).readUInt16BE(0) % 254) + 1;
  const context = await browser.newContext({
    baseURL: runtime.webUrl,
    extraHTTPHeaders: {
      'cf-connecting-ip': `127.0.0.${octet}.${octet}`,
    },
  });
  const page = await context.newPage();
  await loginAs(page, identity);
  return { context, page };
}
