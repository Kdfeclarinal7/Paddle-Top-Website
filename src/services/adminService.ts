import type { HeldCourt } from './bookingService';
// Owner Desk data access. Reads go through RLS (owner-only policies); every
// mutation is a SECURITY DEFINER RPC that re-checks owner membership and
// validates on the server. Nothing here is authoritative on its own.
import { useCallback, useEffect, useState } from 'react';
import { CourtId } from '../types';
import {
  AdminReservation, CourtStatusCardData, CourtClosure, AdminTransaction,
  AdminVenueSettings, HourlyScheduleBlock, ReservationStatus, AdminPaymentMethod, ClosureScope,
} from '../types/admin';
import { PaddleProduct, PaddleOrder, OrderStatus } from '../types/paddle';
import { supabase } from '../lib/supabase';
import { removePaddlePhoto, uploadPaddlePhoto, type PaddlePhoto } from './paddlePhotos';
import { mapPaddle, type PaddleRow } from './paddleService';
import { fetchVenueSettings } from './venueService';

const TZ = 'Asia/Manila';

function db() {
  if (!supabase) throw new Error('Supabase is not configured.');
  return supabase;
}
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

// ---------------------------------------------------------------- Manila time

export const manilaDate = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ });
export const manilaTime = (d: Date | string) =>
  new Date(d).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
// Asia/Manila has no daylight saving: a fixed +08:00 offset is exact.
export const manilaInstant = (date: string, time: string) => new Date(`${date}T${time}:00+08:00`).toISOString();
export const getTodayDateString = () => manilaDate(new Date());
export const getRelativeDateString = (days: number) => manilaDate(new Date(Date.now() + days * 86400000));
const minutesOfDay = (hhmm: string) => parseInt(hhmm.slice(0, 2), 10) * 60 + parseInt(hhmm.slice(3, 5), 10);

export function formatTimeDisplay(timeStr: string): string {
  const [hStr, mStr] = timeStr.split(':');
  const h = parseInt(hStr, 10);
  const displayH = h % 12 === 0 ? 12 : h % 12;
  return `${displayH}:${mStr} ${h % 24 >= 12 ? 'PM' : 'AM'}`;
}

export function formatCurrencyPHP(amount: number): string {
  return `₱${amount.toLocaleString('en-PH', { maximumFractionDigits: 2 })}`;
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash', gcash: 'GCash (manual)', card: 'Card (terminal)', bank_transfer: 'Bank transfer',
  other: 'Other', paymongo_gcash: 'PayMongo · GCash', paymongo_card: 'PayMongo · Card',
  paymongo_qrph: 'PayMongo · QR Ph', paymongo_paymaya: 'PayMongo · Maya',
};
export const paymentMethodLabel = (m: string | null) =>
  m ? (PAYMENT_METHOD_LABELS[m] ?? m.replace(/^paymongo_/, 'PayMongo · ')) : 'Unpaid';

// ---------------------------------------------------------------- async hook

// Minimal loader hook: { data, loading, error, reload }.
export function useAsync<T>(loader: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: string | null }>(
    { data: null, loading: true, error: null });
  const [tick, setTick] = useState(0);
  const load = useCallback(loader, deps);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    load().then(
      (data) => { if (live) setState({ data, loading: false, error: null }); },
      (e: unknown) => { if (live) setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) })); },
    );
    return () => { live = false; };
  }, [load, tick]);
  return { ...state, reload: useCallback(() => setTick((t) => t + 1), []) };
}

// ---------------------------------------------------------------- mapping

interface TxRow {
  id: string; reference_code: string | null; transaction_type: AdminTransaction['type'];
  amount_php: number | string; payment_method: string | null;
  payment_status: AdminTransaction['paymentStatus']; note: string | null; created_at: string;
  reservation_id: string | null; paddle_order_id: string | null;
}
interface ReservationRow {
  id: string; reference_code: string; booking_reference: string | null; court_id: CourtId; customer_name: string;
  customer_phone: string | null; customer_email: string | null; starts_at: string; ends_at: string;
  origin: 'online' | 'walk_in'; status: ReservationStatus; payment_status: AdminReservation['paymentStatus'];
  total_price_php: number | string; notes: string | null; created_at: string;
  courts: { name: string } | null; financial_transactions: TxRow[] | null;
  reservation_transfers: { from_name: string; to_name: string | null; status: string; accepted_at: string | null }[] | null;
}
const RES_SELECT = '*, courts(name), financial_transactions(*), reservation_transfers(from_name, to_name, status, accepted_at)';

function mapReservation(r: ReservationRow): AdminReservation {
  const startTime = manilaTime(r.starts_at);
  // Sessions never cross midnight, so a 00:00 end is the 24:00 close.
  const endTime = manilaTime(r.ends_at).replace(/^00:/, '24:');
  const txs = r.financial_transactions ?? [];
  const paid = txs.find((t) => t.payment_status === 'paid');
  const transfer = r.reservation_transfers?.find((t) => t.status === 'accepted');
  return {
    id: r.id,
    referenceCode: r.booking_reference ?? r.reference_code,
    courtId: r.court_id,
    courtName: r.courts?.name ?? r.court_id,
    date: manilaDate(r.starts_at),
    startTime,
    endTime,
    displayTimeWindow: `${formatTimeDisplay(startTime)} – ${formatTimeDisplay(endTime)}`,
    hours: Math.round((Date.parse(r.ends_at) - Date.parse(r.starts_at)) / 3600000),
    customerName: r.customer_name,
    customerEmail: r.customer_email ?? undefined,
    customerPhone: r.customer_phone ?? undefined,
    playerType: r.origin === 'walk_in' ? 'walk-in' : 'online',
    amountPaidPHP: Number(r.total_price_php),
    paymentMethod: paid?.payment_method ?? null,
    paymentStatus: r.payment_status,
    pendingTransactionIds: txs.filter((t) => t.payment_status === 'pending').map((t) => t.id),
    status: r.status,
    notes: r.notes ?? undefined,
    createdAt: r.created_at,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    transfer: transfer ? { fromName: transfer.from_name, toName: transfer.to_name ?? '', acceptedAt: transfer.accepted_at ?? '' } : undefined,
  };
}

interface ClosureRow {
  id: string; scope: ClosureScope; court_id: CourtId | null; reason: string; note: string | null;
  starts_at: string; ends_at: string; active: boolean; created_at: string;
}
function mapClosure(c: ClosureRow): CourtClosure {
  return {
    id: c.id, scope: c.scope, courtId: c.court_id ?? undefined,
    courtName: c.court_id ? `Court ${c.court_id.replace('court-', '')}` : 'All Courts (Facility)',
    reason: c.reason, customNote: c.note ?? undefined,
    startDate: manilaDate(c.starts_at), startTime: manilaTime(c.starts_at),
    endDate: manilaDate(c.ends_at), endTime: manilaTime(c.ends_at),
    active: c.active, createdAt: c.created_at, startsAt: c.starts_at, endsAt: c.ends_at,
  };
}

const TX_LABEL: Record<AdminTransaction['type'], string> = {
  court_booking: 'Online Court Booking', walk_in: 'Walk-In Court Session',
  court_extension: 'Session Extension', paddle_sale: 'Paddle Sale',
};

const ORDER_STATUS_TO_UI: Record<string, OrderStatus> = {
  pending: 'Pending', confirmed: 'Confirmed', ready_for_pickup: 'Ready for Pickup',
  completed: 'Completed', cancelled: 'Cancelled',
};
export const ORDER_STATUS_TO_DB: Record<OrderStatus, string> = {
  Pending: 'pending', Confirmed: 'confirmed', 'Ready for Pickup': 'ready_for_pickup',
  Completed: 'completed', Cancelled: 'cancelled',
};
const cap = (s: string) => (s.charAt(0).toUpperCase() + s.slice(1)) as PaddleOrder['paymentStatus'];

// ---------------------------------------------------------------- pure derivations

export const overlaps = (aStart: string, aEnd: string, bStart: string, bEnd: string) =>
  Date.parse(aStart) < Date.parse(bEnd) && Date.parse(aEnd) > Date.parse(bStart);

export function findReservationsOverlappingClosure(
  closure: Pick<CourtClosure, 'scope' | 'courtId' | 'startsAt' | 'endsAt'>, reservations: AdminReservation[],
): AdminReservation[] {
  return reservations.filter((r) =>
    (r.status === 'confirmed' || r.status === 'active')
    && (closure.scope === 'all_courts' || r.courtId === closure.courtId)
    && overlaps(r.startsAt, r.endsAt, closure.startsAt, closure.endsAt));
}

const COURT_IDS: CourtId[] = ['court-1', 'court-2', 'court-3', 'court-4'];

export function computeCourtsStatus(
  reservations: AdminReservation[], closures: CourtClosure[], now = new Date(),
): CourtStatusCardData[] {
  const nowMs = now.getTime();
  const todayDate = manilaDate(now);
  const live = reservations.filter((r) => r.status === 'confirmed' || r.status === 'active');
  return COURT_IDS.map((courtId) => {
    const courtName = `Court ${courtId.replace('court-', '')}`;
    const activeClosure = closures.find((c) => c.active
      && (c.scope === 'all_courts' || c.courtId === courtId)
      && Date.parse(c.startsAt) <= nowMs && Date.parse(c.endsAt) > nowMs);
    const current = live.find((r) => r.courtId === courtId
      && Date.parse(r.startsAt) <= nowMs && Date.parse(r.endsAt) > nowMs);
    const next = live
      .filter((r) => r.courtId === courtId && Date.parse(r.startsAt) > nowMs && r.date === todayDate)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0];
    const nextSession = next && {
      reservationId: next.id, referenceCode: next.referenceCode, customerName: next.customerName,
      startTime: next.startTime, endTime: next.endTime, displayTimeWindow: next.displayTimeWindow,
    };
    if (activeClosure) return { courtId, courtName, status: 'closed', statusLabel: 'CLOSED', activeClosure, nextSession };
    if (current) {
      const minutesRemaining = Math.max(0, Math.round((Date.parse(current.endsAt) - nowMs) / 60000));
      const endingSoon = minutesRemaining <= 15;
      return {
        courtId, courtName,
        status: endingSoon ? 'ending_soon' : 'active',
        statusLabel: endingSoon ? 'ENDING SOON' : 'ACTIVE',
        currentSession: {
          reservationId: current.id, referenceCode: current.referenceCode,
          customerName: current.customerName, customerPhone: current.customerPhone,
          type: current.playerType, startTime: current.startTime, endTime: current.endTime,
          displayTimeWindow: current.displayTimeWindow, durationHours: current.hours,
          minutesRemaining, paidAmountPHP: current.amountPaidPHP,
          paymentMethod: paymentMethodLabel(current.paymentMethod),
        },
        nextSession,
        gapMinutes: next ? Math.max(0, Math.round((Date.parse(next.startsAt) - Date.parse(current.endsAt)) / 60000)) : undefined,
      };
    }
    return {
      courtId, courtName, status: 'available', statusLabel: 'AVAILABLE', nextSession,
      gapMinutes: next ? Math.max(0, Math.round((Date.parse(next.startsAt) - nowMs) / 60000)) : undefined,
    };
  });
}

export function operatingHourList(settings: AdminVenueSettings | null): string[] {
  if (!settings?.operatingHoursStart || !settings.operatingHoursEnd) return [];
  const hours: string[] = [];
  for (let h = minutesOfDay(settings.operatingHoursStart) / 60; h < minutesOfDay(settings.operatingHoursEnd) / 60; h++) {
    hours.push(`${String(h).padStart(2, '0')}:00`);
  }
  return hours;
}

// Mirrors private.rate_for_hour: periods win; the flat rate applies only when there are none.
export function rateForHour(s: AdminVenueSettings, hhmm: string): number | null {
  if (!s.ratePeriods.length) return s.courtHourlyRatePHP;
  const m = minutesOfDay(hhmm);
  return s.ratePeriods.find((p) => minutesOfDay(p.startTime) <= m && m < minutesOfDay(p.endTime))?.ratePHP ?? null;
}

export const ratesCoverHours = (s: AdminVenueSettings | null) =>
  !!s && operatingHourList(s).length > 0 && operatingHourList(s).every((h) => rateForHour(s, h) != null);

// Preview only: the server prices walk-ins and extensions itself.
export function priceForHours(s: AdminVenueSettings, startTime: string, hours: number): number | null {
  let total = 0;
  for (let i = 0; i < hours; i++) {
    const rate = rateForHour(s, `${String(parseInt(startTime, 10) + i).padStart(2, '0')}:00`);
    if (rate == null) return null;
    total += rate;
  }
  return total;
}

export function computeHourlySchedule(
  date: string, settings: AdminVenueSettings | null, reservations: AdminReservation[], closures: CourtClosure[],
) {
  const hours = operatingHourList(settings);
  const live = reservations.filter((r) => r.status !== 'cancelled' && r.status !== 'no_show');
  const courts = COURT_IDS.map((courtId) => ({
    courtId,
    courtName: `Court ${courtId.replace('court-', '')}`,
    blocks: hours.map((time): HourlyScheduleBlock => {
      const endTime = `${String(parseInt(time, 10) + 1).padStart(2, '0')}:00`;
      const start = manilaInstant(date, time);
      const end = new Date(Date.parse(start) + 3600000).toISOString();
      const closure = closures.find((c) => c.active && (c.scope === 'all_courts' || c.courtId === courtId)
        && overlaps(c.startsAt, c.endsAt, start, end));
      const reservation = live.find((r) => r.courtId === courtId && overlaps(r.startsAt, r.endsAt, start, end));
      const base = { courtId, time, endTime, displayLabel: formatTimeDisplay(time) };
      if (reservation) return { ...base, status: reservation.playerType === 'walk-in' ? 'walk_in' : 'booked_online', reservation, closure };
      if (closure) return { ...base, status: 'closed', closure };
      return { ...base, status: 'available' };
    }),
  }));
  return { hours, courts };
}

// ---------------------------------------------------------------- service

// Expired unpaid pickup orders give their stock back (idempotent, server-side).
const releaseExpiredPaddleOrders = () => rpc<number>('release_expired_paddle_orders', {});

export const adminService = {
  // --- settings & courts ---
  async getSettings(): Promise<AdminVenueSettings> {
    const [s, periods] = await Promise.all([
      fetchVenueSettings(),
      db().from('venue_rate_periods').select('start_time, end_time, hourly_rate_php').order('start_time'),
    ]);
    if (periods.error) throw new Error(periods.error.message);
    return {
      courtHourlyRatePHP: s?.hourly_rate_php == null ? null : Number(s.hourly_rate_php),
      ratePeriods: (periods.data ?? []).map((p) => ({
        startTime: p.start_time.slice(0, 5), endTime: p.end_time.slice(0, 5), ratePHP: Number(p.hourly_rate_php),
      })),
      operatingHoursStart: s?.opening_time?.slice(0, 5) ?? null,
      operatingHoursEnd: s?.closing_time?.slice(0, 5) ?? null,
      minLeadMinutes: s?.min_booking_lead_minutes ?? null,
      maxBookingDaysAhead: s?.max_booking_days_ahead ?? null,
      holdDurationMinutes: s?.hold_duration_minutes ?? null,
      paddleOrderHoldHours: s?.paddle_order_hold_hours ?? null,
      pasaloCutoffMinutes: s?.pasalo_cutoff_minutes ?? 60,
      paymentMode: s?.payment_mode ?? 'paymongo',
      manualPaymentWindowMinutes: s?.manual_payment_window_minutes ?? 30,
      manualVerifyWindowMinutes: s?.manual_verify_window_minutes ?? 120,
      venueName: s?.venue_name ?? '',
      venueAddress: s?.venue_address ?? '',
      venuePhone: s?.venue_phone ?? '',
      venueEmail: s?.venue_email ?? '',
      policyText: s?.policy_text ?? '',
      autoMarkCompleted: s?.auto_mark_completed ?? false,
    };
  },

  async updateSettings(s: AdminVenueSettings): Promise<void> {
    await rpc('admin_update_venue_settings', {
      p_venue_name: s.venueName, p_hourly_rate_php: s.courtHourlyRatePHP,
      p_opening_time: s.operatingHoursStart, p_closing_time: s.operatingHoursEnd,
      p_max_booking_days_ahead: s.maxBookingDaysAhead, p_min_booking_lead_minutes: s.minLeadMinutes,
      p_hold_duration_minutes: s.holdDurationMinutes, p_venue_address: s.venueAddress,
      p_venue_phone: s.venuePhone, p_venue_email: s.venueEmail, p_policy_text: s.policyText,
      p_auto_mark_completed: s.autoMarkCompleted,
    });
    await rpc('admin_set_rate_periods', {
      p_periods: s.ratePeriods.map((p) => ({ start_time: p.startTime, end_time: p.endTime, hourly_rate_php: p.ratePHP })),
    });
    await rpc('admin_set_paddle_order_hold_hours', { p_hours: s.paddleOrderHoldHours });
    await rpc('admin_set_pasalo_cutoff_minutes', { p_minutes: s.pasaloCutoffMinutes });
    await rpc('admin_set_payment_settings', {
      p_mode: s.paymentMode, p_payment_window_minutes: s.manualPaymentWindowMinutes,
      p_verify_window_minutes: s.manualVerifyWindowMinutes,
    });
  },

  async getCourts(): Promise<{ id: CourtId; name: string; enabled: boolean }[]> {
    const { data, error } = await db().from('courts').select('id, name, enabled').order('display_order');
    if (error) throw new Error(error.message);
    return data as { id: CourtId; name: string; enabled: boolean }[];
  },

  setCourtEnabled: (courtId: CourtId, enabled: boolean) =>
    rpc<void>('admin_set_court_enabled', { p_court_id: courtId, p_enabled: enabled }),

  // --- reservations ---
  // Reservations whose start falls on [fromDate, toDate] (Manila dates, inclusive).
  async getReservations(fromDate: string, toDate: string = fromDate): Promise<AdminReservation[]> {
    const to = new Date(Date.parse(manilaInstant(toDate, '00:00')) + 86400000).toISOString();
    const { data, error } = await db().from('court_reservations').select(RES_SELECT)
      .gte('starts_at', manilaInstant(fromDate, '00:00')).lt('starts_at', to)
      .order('starts_at').limit(2000);
    if (error) throw new Error(error.message);
    return (data as unknown as ReservationRow[]).map(mapReservation);
  },

  async getReservation(id: string): Promise<AdminReservation> {
    const { data, error } = await db().from('court_reservations').select(RES_SELECT).eq('id', id).single();
    if (error) throw new Error(error.message);
    return mapReservation(data as unknown as ReservationRow);
  },

  async searchReservations(term: string): Promise<AdminReservation[]> {
    const q = term.trim().replace(/[%,()]/g, '');
    if (!q) return [];
    const { data, error } = await db().from('court_reservations').select(RES_SELECT)
      .or(`reference_code.ilike.%${q}%,customer_name.ilike.%${q}%,customer_email.ilike.%${q}%,customer_phone.ilike.%${q}%`)
      .order('starts_at', { ascending: false }).limit(100);
    if (error) throw new Error(error.message);
    return (data as unknown as ReservationRow[]).map(mapReservation);
  },

  updateReservationStatus: (id: string, status: ReservationStatus) =>
    rpc<unknown>('admin_update_reservation_status', { p_reservation_id: id, p_status: status }),

  markTransactionPaid: (transactionId: string, method: AdminPaymentMethod) =>
    rpc<void>('admin_mark_transaction_paid', { p_transaction_id: transactionId, p_payment_method: method }),

  walkInSlots: (courtId: CourtId, date: string) =>
    rpc<import('./walkInHours').WalkInSlot[]>('admin_walk_in_slots', { p_court_id: courtId, p_date: date }),

  addWalkIn: (p: {
    courtId: CourtId; date: string; startTime: string; hours: number; customerName: string;
    customerPhone?: string; paymentMethod: AdminPaymentMethod | null; notes?: string;
  }) => {
    const endHour = parseInt(p.startTime, 10) + p.hours;
    return rpc<{ reference_code: string }>('admin_create_walk_in', {
      p_court_id: p.courtId, p_date: p.date, p_start_time: p.startTime,
      p_end_time: `${String(endHour).padStart(2, '0')}:00`,
      p_customer_name: p.customerName, p_customer_phone: p.customerPhone || null,
      p_payment_method: p.paymentMethod, p_notes: p.notes || null,
    });
  },

  extendSession: (reservationId: string, hours: number, method: AdminPaymentMethod | null) =>
    rpc<unknown>('admin_extend_reservation', { p_reservation_id: reservationId, p_hours: hours, p_payment_method: method }),

  // --- closures ---
  async getClosures(): Promise<CourtClosure[]> {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const { data, error } = await db().from('court_closures').select('*')
      .or(`active.eq.true,ends_at.gte.${since}`).order('starts_at', { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    return (data as ClosureRow[]).map(mapClosure);
  },

  addClosure: (p: { scope: ClosureScope; courtId?: CourtId; startsAt: string; endsAt: string; reason: string; note?: string }) =>
    rpc<{ closure: ClosureRow; conflicts: { reference_code: string; customer_name: string }[] }>('admin_create_closure', {
      p_scope: p.scope, p_court_id: p.scope === 'single_court' ? p.courtId : null,
      p_starts_at: p.startsAt, p_ends_at: p.endsAt, p_reason: p.reason, p_note: p.note || null,
    }),

  reopenCourt: (closureId: string) => rpc<void>('admin_end_closure', { p_closure_id: closureId }),

  // --- transactions & reconciliation ---
  async getTransactions(fromDate: string, toDate: string = getTodayDateString()): Promise<AdminTransaction[]> {
    const to = new Date(Date.parse(manilaInstant(toDate, '00:00')) + 86400000).toISOString();
    const { data, error } = await db().from('financial_transactions')
      .select('*, court_reservations(reference_code, booking_reference, customer_name, customer_phone, starts_at, ends_at, courts(name)), paddle_orders(purchased_name, reference_code, customer_name, customer_phone, quantity, paddle_products(name))')
      .gte('created_at', manilaInstant(fromDate, '00:00')).lt('created_at', to)
      .order('created_at', { ascending: false }).limit(5000);
    if (error) throw new Error(error.message);
    type Row = TxRow & {
      court_reservations: { reference_code: string; booking_reference: string | null; customer_name: string; customer_phone: string | null; starts_at: string; ends_at: string; courts: { name: string } | null } | null;
      paddle_orders: { purchased_name: string | null; reference_code: string; customer_name: string; customer_phone: string | null; quantity: number; paddle_products: { name: string } | null } | null;
    };
    return (data as unknown as Row[]).map((t) => {
      const r = t.court_reservations;
      const o = t.paddle_orders;
      return {
        id: t.id,
        transactionCode: t.reference_code ?? t.id.slice(0, 8),
        type: t.transaction_type,
        typeLabel: TX_LABEL[t.transaction_type],
        description: r
          ? `${r.courts?.name ?? ''} · ${formatTimeDisplay(manilaTime(r.starts_at))} – ${formatTimeDisplay(manilaTime(r.ends_at))}${t.note ? ` · ${t.note}` : ''}`
          : o ? `${o.purchased_name ?? o.paddle_products?.name ?? 'Paddle'} × ${o.quantity}` : (t.note ?? ''),
        customerName: r?.customer_name ?? o?.customer_name ?? '—',
        customerPhone: r?.customer_phone ?? o?.customer_phone ?? undefined,
        amountPHP: Number(t.amount_php),
        paymentMethod: t.payment_method,
        paymentStatus: t.payment_status,
        timestamp: t.created_at,
        reservationId: t.reservation_id ?? undefined,
        relatedReference: r?.booking_reference ?? r?.reference_code ?? o?.reference_code,
      };
    });
  },

  async getReconciliationItems() {
    const { data, error } = await db().from('payment_checkouts')
      .select('id, amount_php, paid_amount_php, payment_method, provider_payment_id, reconciliation_reason, paid_at, booking_holds(court_id, starts_at, ends_at), customer_user_id')
      .eq('status', 'needs_reconciliation').is('resolved_at', null).order('paid_at', { ascending: false });
    if (error) throw new Error(error.message);
    return data as unknown as {
      id: string; amount_php: number; paid_amount_php: number | null; payment_method: string | null;
      provider_payment_id: string | null; reconciliation_reason: string; paid_at: string;
      booking_holds: { court_id: string; starts_at: string; ends_at: string } | null;
    }[];
  },

  resolveReconciliation: (checkoutId: string, note: string) =>
    rpc<void>('admin_resolve_reconciliation', { p_checkout_id: checkoutId, p_note: note }),

  // --- paddles ---
  async getPaddleInventory(): Promise<PaddleProduct[]> {
    await releaseExpiredPaddleOrders();
    const { data, error } = await db().from('paddle_products').select('*')
      .is('archived_at', null).order('featured', { ascending: false }).order('name');
    if (error) throw new Error(error.message);
    return (data as PaddleRow[]).map(mapPaddle);
  },

  async savePaddleProduct(p: PaddleProduct, previous: PaddleProduct | null, photo: PaddlePhoto | null) {
    const uploaded = photo ? await uploadPaddlePhoto(photo) : null;
    const photoId = uploaded ?? (previous && previous.imageUrl === p.imageUrl ? previous.photoId : null);
    let saved: PaddleRow;
    try {
      saved = await rpc<PaddleRow>(p.color ? 'admin_save_paddle_color' : 'admin_save_paddle_product', {
        p_id: previous?.id ?? null,
        p_data: {
          ...(p.color && {
            family_id: p.color.familyId, color_name: p.color.name, color_hex: p.color.hex,
            default_color: p.color.preferred, price_override: p.color.override, link_id: p.color.linkId,
            stock_delta: p.stockQuantity - (previous?.stockQuantity ?? 0),
          }),
          name: p.name, series: p.series, tagline: p.tagline, short_description: p.shortDescription,
          description: p.description, price_php: p.pricePHP, visible: p.visible, featured: p.featured,
          specifications: p.specifications, theme_color: p.themeColor, image_url: photoId ? null : p.imageUrl,
          photo_id: photoId ?? null, previous_photo_id: previous?.photoId ?? null,
        },
      });
    } catch (err) {
      if (uploaded) await removePaddlePhoto(uploaded);
      throw err;
    }
    if (previous?.photoId && previous.photoId !== saved.photo_id) await removePaddlePhoto(previous.photoId);
    return saved;
  },

  adjustPaddleStock: async (productId: string, delta: number) => {
    await releaseExpiredPaddleOrders();
    return rpc<number>('admin_adjust_paddle_stock', { p_id: productId, p_delta: delta });
  },

  setPaddleVisibility: (id: string, visible: boolean) =>
    rpc<void>('admin_set_paddle_visibility', { p_id: id, p_visible: visible }),

  async removePaddleProduct(p: PaddleProduct) {
    const result = await rpc<'deleted' | 'archived'>('admin_remove_paddle_product', { p_id: p.id });
    if (result === 'deleted' && p.photoId) await removePaddlePhoto(p.photoId);
    return result;
  },

  async getPaddleOrders(): Promise<PaddleOrder[]> {
    await releaseExpiredPaddleOrders();
    const { data, error } = await db().from('paddle_orders')
      .select('*, paddle_products(name, series), manual_payments(payment_code), financial_transactions(payment_method, payment_status)')
      .order('created_at', { ascending: false }).limit(500);
    if (error) throw new Error(error.message);
    type Row = {
      id: string; reference_code: string; product_id: string; quantity: number;
      unit_price_php: number | string; total_price_php: number | string; customer_name: string;
      customer_phone: string | null; customer_email: string | null; customer_note: string | null;
      order_status: string; payment_status: string; pickup_note: string | null; created_at: string;
      qr_request_id: string | null;
      manual_payments: { payment_code: string } | null;
      purchased_name: string | null;
      expires_at: string | null; cancelled_reason: PaddleOrder['cancelledReason'];
      paddle_products: { name: string; series: string | null } | null;
      financial_transactions: { payment_method: string | null; payment_status: string }[] | null;
    };
    return (data as unknown as Row[]).map((o) => ({
      id: o.id,
      isQr: !!o.qr_request_id,
      paymentCode: o.manual_payments?.payment_code,
      orderCode: o.reference_code,
      productId: o.product_id,
      productName: o.purchased_name ?? o.paddle_products?.name ?? 'Paddle',
      productSeries: o.paddle_products?.series ?? '',
      quantity: o.quantity,
      unitPricePHP: Number(o.unit_price_php),
      totalPricePHP: Number(o.total_price_php),
      customer: {
        fullName: o.customer_name, mobile: o.customer_phone ?? '', email: o.customer_email ?? '',
        notes: o.customer_note ?? undefined,
      },
      orderStatus: ORDER_STATUS_TO_UI[o.order_status],
      paymentStatus: cap(o.payment_status),
      paymentMethod: o.financial_transactions?.find((t) => t.payment_status === 'paid')?.payment_method ?? null,
      fulfillmentType: 'VENUE_PICKUP',
      pickupLocation: o.pickup_note ?? 'Venue pickup',
      createdAt: o.created_at,
      expiresAt: o.expires_at,
      cancelledReason: o.cancelled_reason,
    }));
  },

  updatePaddleOrderStatus: (orderId: string, status: OrderStatus) =>
    rpc<unknown>('admin_update_paddle_order_status', { p_order_id: orderId, p_status: ORDER_STATUS_TO_DB[status] }),

  recordPaddleOrderPayment: (orderId: string, method: AdminPaymentMethod) =>
    rpc<unknown>('admin_record_paddle_order_payment', { p_order_id: orderId, p_payment_method: method }),

  recordCounterSale: async (productId: string, quantity: number, customerName: string, method: AdminPaymentMethod) => {
    await releaseExpiredPaddleOrders();
    return rpc<unknown>('admin_record_counter_sale', {
      p_product_id: productId, p_quantity: quantity, p_customer_name: customerName || null, p_payment_method: method,
    });
  },

  // --- manual QR payments ---
  // Open work: proofs to check, partial payments, and money owed back.
  async getManualPayments(code = ''): Promise<AdminManualPayment[]> {
    let q = db().from('manual_payments').select(MP_SELECT).order('submitted_at', { ascending: true, nullsFirst: false });
    const term = code.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    q = term ? q.ilike('payment_code', `%${term}%`).limit(20)
      : q.or('status.in.(submitted,partially_paid),excess_status.eq.to_return');
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data as unknown as AdminManualPayment[];
  },

  async countPaymentsToVerify(): Promise<number> {
    const { count, error } = await db().from('manual_payments').select('id', { count: 'exact', head: true })
      .or('status.in.(submitted,partially_paid),excess_status.eq.to_return');
    if (error) throw new Error(error.message);
    return count ?? 0;
  },

  async proofUrl(path: string): Promise<string> {
    const { data, error } = await db().storage.from('payment-proofs').createSignedUrl(path, 300);
    if (error) throw new Error(error.message);
    return data.signedUrl;
  },

  // expectedTotal = the "received so far" on screen; the server refuses a stale or repeated click.
  confirmManualPayment: (id: string, receivedPhp: number, method: 'gcash' | 'bank_transfer', expectedTotal: number) =>
    rpc<unknown>('admin_confirm_manual_payment', {
      p_payment_id: id, p_received_amount: receivedPhp, p_method: method, p_expected_received_total: expectedTotal }),
  rejectManualPayment: (id: string, reason: string) =>
    rpc<unknown>('admin_reject_manual_payment', { p_payment_id: id, p_reason: reason }),
  markMoneyReturned: (id: string, note: string) =>
    rpc<unknown>('admin_resolve_manual_reconciliation', { p_payment_id: id, p_note: note }),

  async getQrAccounts(): Promise<AdminQrAccount[]> {
    const { data, error } = await db().from('payment_qr_accounts')
      .select('id, label, account_name, image_path, enabled, sort_order').order('sort_order').order('label');
    if (error) throw new Error(error.message);
    return data as AdminQrAccount[];
  },

  // Uploads a new image (a new path each time, so cached copies never go stale), then saves the account.
  async saveQrAccount(account: Omit<AdminQrAccount, 'id' | 'image_path'> & { id: string | null; image_path: string | null }, image: File | null) {
    let path = account.image_path;
    if (image) {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.type)) throw new Error('The QR image must be PNG, JPEG or WebP.');
      if (image.size > 2 * 1024 * 1024) throw new Error('The QR image must be 2 MB or smaller.');
      path = `${crypto.randomUUID()}.${image.type.split('/')[1]}`;
      const { error } = await db().storage.from('payment-qr').upload(path, image, { contentType: image.type });
      if (error) throw new Error(error.message);
    }
    if (!path) throw new Error('Upload the QR image first.');
    return rpc<unknown>('admin_save_qr_account', {
      p_id: account.id, p_label: account.label, p_account_name: account.account_name || null,
      p_image_path: path, p_enabled: account.enabled, p_sort_order: account.sort_order,
    });
  },
};

export interface AdminQrAccount {
  id: string; label: string; account_name: string | null; image_path: string; enabled: boolean; sort_order: number;
}

export interface AdminManualPayment {
  id: string; payment_code: string; status: string; amount_php: number; received_total_php: number;
  excess_php: number; excess_status: 'none' | 'to_return' | 'returned'; customer_name: string; customer_email: string | null;
  payer_reference: string | null; submitted_at: string | null; reconciliation_reason: string | null;
  review_note: string | null; created_at: string;
  payment_qr_accounts: { label: string } | null;
  paddle_orders: {
    purchased_name: string | null;
    reference_code: string; quantity: number; order_status: string; expires_at: string | null;
    paddle_products: { name: string } | null;
  } | null;
  booking_holds: { court_items: HeldCourt[] | null; starts_at: string; ends_at: string; courts: { name: string } | null } | null;
  manual_payment_receipts: { id: string; payer_reference: string; reported_amount_php: number; received_amount_php: number | null; proof_path: string; created_at: string }[];
}
const MP_SELECT = 'id, payment_code, status, amount_php, received_total_php, excess_php, excess_status, customer_name, customer_email, '
  + 'payer_reference, submitted_at, reconciliation_reason, review_note, created_at, payment_qr_accounts(label), '
  + 'paddle_orders(purchased_name,reference_code,quantity,order_status,expires_at,paddle_products(name)), '
  + 'booking_holds(court_items, starts_at, ends_at, courts(name)), manual_payment_receipts(id, payer_reference, reported_amount_php, received_amount_php, proof_path, created_at)';

// ---------------------------------------------------------------- analytics

export type AnalyticsRange = 'today' | '7days' | '30days';

// Revenue = paid ledger rows only (pending/failed/refunded excluded), bucketed by
// Manila date. shortcut: aggregates client-side over <=5000 ledger rows; move to a
// SQL view/RPC if the venue ever exceeds that in 30 days.
export async function getAnalytics(range: AnalyticsRange) {
  const days = range === 'today' ? 1 : range === '7days' ? 7 : 30;
  const fromDate = getRelativeDateString(-(days - 1));
  const today = getTodayDateString();
  const [transactions, reservations, settings] = await Promise.all([
    adminService.getTransactions(fromDate, today),
    adminService.getReservations(fromDate, today),
    adminService.getSettings(),
  ]);
  const paid = transactions.filter((t) => t.paymentStatus === 'paid');
  const sum = (list: AdminTransaction[]) => list.reduce((s, t) => s + t.amountPHP, 0);
  const courtTypes = ['court_booking', 'walk_in', 'court_extension'];

  const played = reservations.filter((r) => r.status !== 'cancelled' && r.status !== 'no_show');
  const hoursList = operatingHourList(settings);
  const capacityPerCourt = hoursList.length * days;
  const courtUtilization = COURT_IDS.map((courtId) => {
    const hoursPlayed = played.filter((r) => r.courtId === courtId).reduce((s, r) => s + r.hours, 0);
    return {
      courtId, courtName: `Court ${courtId.replace('court-', '')}`, hoursPlayed,
      totalCapacityHours: capacityPerCourt,
      percentage: capacityPerCourt ? Math.min(100, Math.round((hoursPlayed / capacityPerCourt) * 100)) : 0,
      revenuePHP: sum(paid.filter((t) => courtTypes.includes(t.type)
        && reservations.some((r) => r.id === t.reservationId && r.courtId === courtId))),
    };
  });

  const byMethod = new Map<string, number>();
  for (const t of paid) byMethod.set(paymentMethodLabel(t.paymentMethod), (byMethod.get(paymentMethodLabel(t.paymentMethod)) ?? 0) + t.amountPHP);

  const hourlyDistribution = hoursList.map((hour) => ({
    hour, label: formatTimeDisplay(hour),
    count: played.filter((r) => minutesOfDay(r.startTime) <= minutesOfDay(hour) && minutesOfDay(hour) < minutesOfDay(r.endTime)).length,
  }));

  const sold = new Map<string, number>();
  for (const t of paid.filter((x) => x.type === 'paddle_sale')) {
    const name = t.description.split(' × ')[0];
    sold.set(name, (sold.get(name) ?? 0) + 1);
  }
  const topPaddle = [...sold.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  return {
    range,
    totalRevenuePHP: sum(paid),
    courtRevenuePHP: sum(paid.filter((t) => courtTypes.includes(t.type))),
    paddleRevenuePHP: sum(paid.filter((t) => t.type === 'paddle_sale')),
    pendingPHP: sum(transactions.filter((t) => t.paymentStatus === 'pending')),
    transactionsCount: paid.length,
    reservationCount: played.length,
    onlineCount: played.filter((r) => r.playerType === 'online').length,
    walkInCount: played.filter((r) => r.playerType === 'walk-in').length,
    averageCourtUtilization: Math.round(courtUtilization.reduce((s, c) => s + c.percentage, 0) / COURT_IDS.length),
    courtUtilization,
    paymentMethodBreakdown: [...byMethod.entries()].map(([label, amount]) => ({ label, amount })),
    hourlyDistribution,
    completedSessionsCount: reservations.filter((r) => r.status === 'completed').length,
    topPaddleName: topPaddle,
  };
}
