import { defineConfig, devices } from '@playwright/test';

// Read-only smoke checks against the DEPLOYED site (no sign-in, no writes).
//   npx playwright test -c playwright.hosted.config.ts
// HOSTED_URL overrides the target, e.g. a Cloudflare preview deployment.
export default defineConfig({
  testDir: 'tests/hosted',
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: process.env.HOSTED_URL || 'https://paddle-top-website.pages.dev', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1366, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
