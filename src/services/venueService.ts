import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { formatMinutesToTime, parseTimeToMinutes } from './bookingService';

// Public venue_settings row. Unconfigured values are NULL: never invent them.
export interface VenueSettings {
  venue_name: string | null;
  hourly_rate_php: number | string | null;
  opening_time: string | null;
  closing_time: string | null;
  max_booking_days_ahead: number | null;
  min_booking_lead_minutes: number | null;
  hold_duration_minutes: number | null;
  paddle_order_hold_hours: number | null;
  pasalo_cutoff_minutes: number;
  payment_mode: 'manual_qr' | 'paymongo' | 'off';
  manual_payment_window_minutes: number;
  manual_verify_window_minutes: number;
  venue_address: string | null;
  venue_phone: string | null;
  venue_email: string | null;
  policy_text: string | null;
  auto_mark_completed: boolean;
  updated_at: string;
}

export async function fetchVenueSettings(): Promise<VenueSettings | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from('venue_settings').select('*').eq('id', 1).maybeSingle();
  if (error) throw new Error(error.message);
  return data as VenueSettings | null;
}

let cached: Promise<VenueSettings | null> | null = null;

// Shared read-only hook for public pages (one request per page load).
export function useVenueSettings(): VenueSettings | null {
  const [settings, setSettings] = useState<VenueSettings | null>(null);
  useEffect(() => {
    cached ??= fetchVenueSettings().catch(() => null);
    let live = true;
    void cached.then((s) => { if (live) setSettings(s); });
    return () => { live = false; };
  }, []);
  return settings;
}

export function formatOperatingHours(s: VenueSettings | null): string | null {
  if (!s?.opening_time || !s.closing_time) return null;
  return `${formatMinutesToTime(parseTimeToMinutes(s.opening_time))} – ${formatMinutesToTime(parseTimeToMinutes(s.closing_time))} daily`;
}
