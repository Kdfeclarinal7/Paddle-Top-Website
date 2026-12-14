// Test fixtures for the LOCAL Supabase stack only (refuses any non-local URL).
// Test identities use local email/password auth purely as a fixture; the app
// itself only offers Google sign-in.
import { execSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

let stack;
export async function localStack() {
  if (stack) return stack;
  const env = Object.fromEntries(
    execSync(`${process.env.SUPABASE_CLI || 'npx supabase'} status -o env`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/).filter((l) => l.includes('='))
      .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }),
  );
  const url = env.API_URL;
  if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) throw new Error('Refusing non-local Supabase URL');
  const publicKey = env.PUBLISHABLE_KEY || env.ANON_KEY;
  const admin = createClient(url, env.SERVICE_ROLE_KEY || env.SECRET_KEY, { auth: { persistSession: false } });
  stack = { url, publicKey, admin };
  return stack;
}

export async function signIn(email, fullName) {
  const { url, publicKey, admin } = await localStack();
  const password = 'local-test-only-Password1';
  const created = await admin.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { full_name: fullName },
  });
  if (created.error && !/already/i.test(created.error.message)) throw created.error;
  const client = createClient(url, publicKey, { auth: { persistSession: false } });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return { client, token: data.session.access_token, session: data.session, user: data.user,
    storageKey: client.auth.storageKey };
}

export const newCustomer = (prefix) =>
  signIn(`${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`, `Test ${prefix}`);

export async function owner() {
  const { admin } = await localStack();
  const o = await signIn('owner@paddletop.test', 'Test Owner');
  const { error } = await admin.from('owner_admin_users').upsert({ user_id: o.user.id });
  if (error) throw error;
  return o;
}

// Explicit TEST venue values (never production values).
export async function setupVenue() {
  const o = await owner();
  const { error } = await o.client.rpc('admin_update_venue_settings', {
    p_venue_name: 'PADDLE TOP (local test)', p_hourly_rate_php: 500,
    p_opening_time: '08:00', p_closing_time: '22:00', p_max_booking_days_ahead: 365,
    p_min_booking_lead_minutes: 0, p_hold_duration_minutes: 10,
    p_venue_address: null, p_venue_phone: null, p_venue_email: null,
    p_policy_text: null, p_auto_mark_completed: false,
  });
  if (error) throw error;
  const hold = await o.client.rpc('admin_set_paddle_order_hold_hours', { p_hours: 24 });
  if (hold.error) throw hold.error;
  return o;
}
