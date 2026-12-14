// Shared browser-test helpers. Sessions come from local email/password test users
// (see ../local-stack.mjs); the app itself only offers Google sign-in.
import { test as base, expect } from '@playwright/test';
import { newCustomer, owner, setupVenue } from '../local-stack.mjs';

export { expect };

export const test = base.extend({
  // Light theme on desktop, dark on mobile, and fail on any console error.
  page: async ({ page }, use, testInfo) => {
    const theme = testInfo.project.name.includes('dark') ? 'dark' : 'light';
    await page.addInitScript((t) => localStorage.setItem('paddle_top_theme_v2', t), theme);
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'browser console errors').toEqual([]);
  },
});

test.beforeAll(async () => { await setupVenue(); });

export async function signInAs(page, who) {
  const user = who === 'owner' ? await owner() : await newCustomer('ui');
  await page.addInitScript(([key, session]) => localStorage.setItem(key, JSON.stringify(session)),
    [user.storageKey, user.session]);
  return user;
}

export const isMobile = (testInfo) => testInfo.project.name.startsWith('mobile');
