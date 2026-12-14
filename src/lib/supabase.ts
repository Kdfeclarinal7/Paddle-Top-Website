import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

// Device clocks can be minutes off; track the server's clock from each response's
// Date header (CORS-exposed by Supabase) so hold countdowns match server expiry.
let clockOffsetMs = 0;
export const serverNow = () => Date.now() + clockOffsetMs;
const trackingFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  const date = Date.parse(res.headers.get('Date') ?? '');
  if (!Number.isNaN(date)) clockOffsetMs = date - Date.now();
  return res;
};

// Public frontend credentials only. Absence of configuration never grants access.
export const supabase = url && key
  ? createClient(url, key, {
      global: { fetch: trackingFetch },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

export const authConfigured = Boolean(supabase);

export function authRedirectUrl(): string {
  // Reuse the current route so /booking or /admin resumes after Google OAuth.
  return window.location.origin + window.location.pathname + window.location.search;
}
