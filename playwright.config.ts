import { execSync } from 'node:child_process';
import { defineConfig, devices } from '@playwright/test';

// Browser tests run ONLY against the local Supabase stack (`npx supabase start`)
// plus `npx supabase functions serve --env-file tests/e2e/functions.test.env`.
const env = Object.fromEntries(
  execSync(`${process.env.SUPABASE_CLI || 'npx supabase'} status -o env`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split(/\r?\n/).filter((l) => l.includes('='))
    .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }),
);
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(env.API_URL ?? '')) {
  throw new Error('Refusing to run browser tests: local Supabase stack is not running.');
}

// PW_PORT moves the app server off a busy :3000 (then serve functions with a matching SITE_URL).
const port = process.env.PW_PORT || '3000';

export default defineConfig({
  testDir: 'tests/e2e/ui',
  workers: 1, // tests share one local database
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${port}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop-light', use: { viewport: { width: 1366, height: 900 } } },
    { name: 'mobile-dark', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command: `npx vite --port=${port} --strictPort`,
      url: `http://localhost:${port}`,
      reuseExistingServer: true,
      env: { VITE_SUPABASE_URL: env.API_URL, VITE_SUPABASE_PUBLISHABLE_KEY: env.PUBLISHABLE_KEY || env.ANON_KEY },
    },
    { command: 'node tests/e2e/mock-paymongo.mjs', url: 'http://127.0.0.1:4010/test/sessions', reuseExistingServer: true },
  ],
});
