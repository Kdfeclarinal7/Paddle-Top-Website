import type { CourtSelections } from '../types/booking';

export interface PendingBookingSelection {
  date: string;
  selections: CourtSelections;
}

const KEY = 'paddle-top-pending-selection-v2';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function savePendingBooking(selection: PendingBookingSelection): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...selection, savedAt: Date.now() }));
  } catch {
    // Private browsing/sessionStorage disabled: the auth flow still works.
  }
}

export function readPendingBooking(): PendingBookingSelection | null {
  try {
    const saved = sessionStorage.getItem(KEY);
    if (!saved) return null;
    const value = JSON.parse(saved);
    if (!value || typeof value.savedAt !== 'number'
      || value.savedAt > Date.now()
      || Date.now() - value.savedAt > MAX_AGE_MS
      || typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)
      || !value.selections || typeof value.selections !== 'object'
      || !Object.keys(value.selections).length
      || !Object.entries(value.selections).every(([court, times]) =>
        /^court-[1-4]$/.test(court) && Array.isArray(times) && times.length > 0 && times.length <= 24
        && times.every(time => typeof time === 'string' && /^([01]\d|2[0-3]):00$/.test(time)))) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    return { date: value.date, selections: value.selections };
  } catch {
    return null;
  }
}

export function clearPendingBooking(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* optional */ }
}
