import type { CourtId } from '../types';
import type { BookingDraft, CourtSchedule, SlotAvailability, SlotStatus } from '../types/booking';
import { supabase } from '../lib/supabase';

// Convert minutes from midnight to readable 12-hour format
export function formatMinutesToTime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  const ampm = hours % 24 >= 12 ? 'PM' : 'AM'; // 24:00 = midnight close
  const displayHours = hours % 12 === 0 ? 12 : hours % 12;
  const displayMins = mins === 0 ? '00' : mins < 10 ? `0${mins}` : mins;
  return `${displayHours}:${displayMins} ${ampm}`;
}

export function parseTimeToMinutes(timeStr: string): number {
  const [hStr, mStr] = timeStr.split(':');
  return parseInt(hStr, 10) * 60 + parseInt(mStr || '0', 10);
}

// Compute contiguous start/end time window from an array of hourly times
export function computeConsecutiveWindow(times: string[]): {
  startTime: string;
  endTime: string;
  displayTimeWindow: string;
  totalHours: number;
} {
  if (times.length === 0) {
    return {
      startTime: '',
      endTime: '',
      displayTimeWindow: '',
      totalHours: 0,
    };
  }

  // Sort times chronologically
  const sorted = [...times].sort((a, b) => parseTimeToMinutes(a) - parseTimeToMinutes(b));
  const firstSlotMinutes = parseTimeToMinutes(sorted[0]);
  const lastSlotMinutes = parseTimeToMinutes(sorted[sorted.length - 1]);
  const endMinutes = lastSlotMinutes + 60;

  const endH = Math.floor(endMinutes / 60);
  const endM = endMinutes % 60;
  const endTimeStr = `${endH < 10 ? '0' : ''}${endH}:${endM < 10 ? '0' : ''}${endM}`;

  const startDisplay = formatMinutesToTime(firstSlotMinutes);
  const endDisplay = formatMinutesToTime(endMinutes);

  return {
    startTime: sorted[0],
    endTime: endTimeStr,
    displayTimeWindow: `${startDisplay} – ${endDisplay}`,
    totalHours: sorted.length,
  };
}

// Selection logic implementing consecutive hourly rules
export interface ToggleResult {
  nextTimes: string[];
  notice?: string;
}

export function handleHourlySlotToggle(
  currentTimes: string[],
  clickedTime: string,
  availableTimesOnCourt: string[]
): ToggleResult {
  const isAvailable = availableTimesOnCourt.includes(clickedTime);
  if (!isAvailable) {
    return { nextTimes: currentTimes };
  }

  // 1. FIRST CLICK: No current selection
  if (currentTimes.length === 0) {
    return { nextTimes: [clickedTime] };
  }

  // Sort current selection
  const sorted = [...currentTimes].sort((a, b) => parseTimeToMinutes(a) - parseTimeToMinutes(b));
  const earliestMins = parseTimeToMinutes(sorted[0]);
  const latestMins = parseTimeToMinutes(sorted[sorted.length - 1]);
  const clickedMins = parseTimeToMinutes(clickedTime);

  // 2. CLICKED ON AN ALREADY SELECTED SLOT
  if (sorted.includes(clickedTime)) {
    // If only 1 slot was selected, clicking it again deselects it
    if (sorted.length === 1) {
      return { nextTimes: [] };
    }

    // If clicked earliest endpoint: shrink from the start
    if (clickedMins === earliestMins) {
      return { nextTimes: sorted.slice(1) };
    }

    // If clicked latest endpoint: shrink from the end
    if (clickedMins === latestMins) {
      return { nextTimes: sorted.slice(0, -1) };
    }

    // Clicked an INTERIOR slot: removing it would create a gap!
    // Disallow gap and provide lightweight non-blocking explanation
    return {
      nextTimes: sorted,
      notice: 'Booking hours must stay consecutive. To shorten your booking, remove an hour from the start or end.',
    };
  }

  // 3. CLICKED AN UNSELECTED ADJACENT HOUR
  // Check if clicked hour is immediately adjacent to the current range
  const isAdjacentBefore = clickedMins === earliestMins - 60;
  const isAdjacentAfter = clickedMins === latestMins + 60;

  if (isAdjacentBefore || isAdjacentAfter) {
    const updated = [...sorted, clickedTime].sort((a, b) => parseTimeToMinutes(a) - parseTimeToMinutes(b));
    return { nextTimes: updated };
  }

  // 4. CLICKED A NON-ADJACENT AVAILABLE HOUR
  // Begins a new single selection rather than producing disconnected hours
  return { nextTimes: [clickedTime] };
}


type ServerSlot = { closure_reason?: string | null; time: string; status: SlotStatus; price_php: number | string };
type ServerCourt = { court_id: CourtId; court_name: string; slots: ServerSlot[] };
interface AvailabilityResponse {
  configured: boolean;
  message: string | null;
  hold_duration_minutes: number | null;
  courts: ServerCourt[];
}

export interface AvailabilityResult {
  configured: boolean;
  message: string | null;
  holdDurationMinutes: number | null;
  schedules: CourtSchedule[];
}

export interface HeldCourt {
  court_id: CourtId;
  court_name: string;
  starts_at: string;
  ends_at: string;
  total_price_php: number;
}

export interface LiveBookingHold {
  court_items?: HeldCourt[] | null;
  id: string;
  court_id: CourtId;
  court_name: string;
  starts_at: string;
  ends_at: string;
  hourly_rate_php: number;
  total_price_php: number;
  created_at: string;
  expires_at: string;
  status: 'active';
}

// No mock availability fallback. The database alone defines times and prices.
export async function fetchCourtAvailability(date: string): Promise<AvailabilityResult> {
  if (!supabase) {
    return {
      configured: false, message: 'Online booking is not configured yet.',
      holdDurationMinutes: null, schedules: [],
    };
  }
  const { data, error } = await supabase.rpc('get_court_availability', { p_date: date });
  if (error) throw new Error(error.message);
  const response = data as AvailabilityResponse;
  if (!response?.configured) {
    return {
      configured: false, message: response?.message ?? 'Online booking is not configured yet.',
      holdDurationMinutes: null, schedules: [],
    };
  }

  const schedules: CourtSchedule[] = (response.courts ?? []).map((court) => ({
    courtId: court.court_id,
    courtName: court.court_name,
    slots: court.slots.map((slot): SlotAvailability => {
      const minutes = parseTimeToMinutes(slot.time);
      const endMinutes = minutes + 60;
      const endHour = Math.floor(endMinutes / 60);
      const endTime = String(endHour).padStart(2, '0') + ':00';
      const displayTime = formatMinutesToTime(minutes);
      const displayEndTime = formatMinutesToTime(endMinutes);
      const pricePhp = Number(slot.price_php);
      if (!Number.isFinite(pricePhp) || pricePhp < 0) throw new Error('Invalid court rate from venue settings.');
      return {
        time: slot.time,
        displayTime,
        endTime,
        displayEndTime,
        displayHourRange: displayTime + ' – ' + displayEndTime,
        status: ['available','booked','held','past','closed'].includes(slot.status) ? slot.status : 'booked',
        closureReason: slot.status === 'closed' ? slot.closure_reason?.trim() || 'Temporary closure' : undefined,
        period: minutes < 720 ? 'morning' : minutes < 1020 ? 'afternoon' : 'evening',
        minutesFromMidnight: minutes,
        pricePhp,
      };
    }),
  }));

  return {
    configured: true,
    message: null,
    holdDurationMinutes: response.hold_duration_minutes,
    schedules,
  };
}

// Estimate shown before the hold; the server prices the hold itself.
// Breakdown groups hours by rate, e.g. "2 × ₱200 + 1 × ₱300".
export function summarizePrice(prices: number[]): { total: number; breakdown: string } {
  const counts = new Map<number, number>();
  for (const p of prices) counts.set(p, (counts.get(p) ?? 0) + 1);
  return {
    total: prices.reduce((a, b) => a + b, 0),
    breakdown: [...counts].map(([rate, n]) => `${n} × ₱${rate.toLocaleString()}`).join(' + '),
  };
}

export async function createBookingHold(date: string, lines: Pick<BookingDraft, 'courtId' | 'startTime' | 'endTime'>[]): Promise<LiveBookingHold> {
  if (!supabase) throw new Error('Online booking is not configured yet.');
  const { data, error } = await supabase.rpc('create_booking_group', {
    p_date: date,
    p_items: lines.map(line => ({
      court_id: line.courtId, start_time: line.startTime, end_time: line.endTime,
    })),
  });
  if (error) throw new Error(error.message);
  if (!data || data.status !== 'active') throw new Error('Hold was not created.');
  return {
    ...data,
    hourly_rate_php: Number(data.hourly_rate_php),
    total_price_php: Number(data.total_price_php),
  } as LiveBookingHold;
}

export async function getActiveBookingHold(
  holdId?: string,
): Promise<LiveBookingHold | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.rpc('get_active_booking_hold', {
    p_hold_id: holdId ?? null,
  });
  if (error) throw new Error(error.message);
  if (!data) return null;
  return {
    ...data,
    hourly_rate_php: Number(data.hourly_rate_php),
    total_price_php: Number(data.total_price_php),
  } as LiveBookingHold;
}

export async function releaseBookingHold(holdId: string): Promise<'released' | 'expired' | 'not_found'> {
  if (!supabase) throw new Error('Online booking is not configured yet.');
  const { data, error } = await supabase.rpc('release_booking_hold', { p_hold_id: holdId });
  if (error) throw new Error(error.message);
  return data?.status as 'released' | 'expired' | 'not_found';
}

// ---------------------------------------------------------------- payments

export interface CheckoutResult {
  id: string;
  status: 'open' | 'paid' | 'expired' | 'needs_reconciliation';
  reconciliation_reason: string | null;
  checkout_url: string | null;
  reservation_id: string | null;
  amount_php: number | string;
  court_reservations: {
    reference_code: string; starts_at: string; ends_at: string;
    total_price_php: number | string; courts: { name: string } | null;
  } | null;
}

async function callPayments(body: Record<string, string>): Promise<CheckoutResult> {
  if (!supabase) throw new Error('Online payment is not configured yet.');
  const { data, error } = await supabase.functions.invoke('payments', { body });
  if (error) {
    // FunctionsHttpError carries the function's JSON { error } in its response.
    const detail = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new Error(detail?.error ?? 'Payment service is unavailable. Please try again.');
  }
  return data as CheckoutResult;
}

export const startCheckout = (holdId: string) => callPayments({ action: 'start', hold_id: holdId });
export const getCheckoutStatus = (checkoutId: string) => callPayments({ action: 'status', checkout_id: checkoutId });
export const cancelCheckout = (checkoutId: string) => callPayments({ action: 'cancel', checkout_id: checkoutId });

export async function getHoldCheckout(holdId: string): Promise<{ id: string; status: string; checkout_url: string | null } | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from('payment_checkouts')
    .select('id, status, checkout_url').eq('hold_id', holdId).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

// ---------------------------------------------------------------- customer history

export interface MyReservation {
  booking_reference: string | null;
  id: string;
  reference_code: string;
  starts_at: string;
  ends_at: string;
  status: 'confirmed' | 'active' | 'completed' | 'no_show' | 'cancelled';
  payment_status: 'pending' | 'paid' | 'failed' | 'refunded';
  total_price_php: number | string;
  courts: { name: string } | null;
}

// Filter explicitly: owners can read every row through RLS.
export async function fetchMyReservations(userId: string): Promise<MyReservation[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.from('court_reservations')
    .select('id, reference_code, booking_reference, starts_at, ends_at, status, payment_status, total_price_php, courts(name)')
    .eq('customer_user_id', userId)
    .order('starts_at', { ascending: false }).limit(100);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as MyReservation[];
}

// ---------------------------------------------------------------- pasalo (booking transfer)

export interface MyTransfer {
  id: string;
  reservation_id: string;
  status: 'open' | 'accepted' | 'cancelled' | 'expired';
  to_first_name: string | null;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  reference_code: string;
  starts_at: string;
  ends_at: string;
  court_name: string;
}

export interface TransferPreview {
  status: MyTransfer['status'];
  from_first_name: string;
  is_mine: boolean;
  court_name: string;
  starts_at: string;
  ends_at: string;
  expires_at: string;
  problem: string | null;
}

async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!supabase) throw new Error('Online booking is not configured yet.');
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const createTransfer = (reservationId: string) =>
  call<{ id: string; code: string; expires_at: string }>('create_reservation_transfer', { p_reservation_id: reservationId });
export const cancelTransfer = (transferId: string) => call<void>('cancel_reservation_transfer', { p_transfer_id: transferId });
export const fetchMyTransfers = () => call<MyTransfer[]>('list_my_reservation_transfers');
export const previewTransfer = (code: string) => call<TransferPreview>('get_reservation_transfer', { p_code: code });
export const acceptTransfer = (code: string) =>
  call<{ reservation_id: string; reference_code: string }>('accept_reservation_transfer', { p_code: code });

// ---------------------------------------------------------------- manual QR payments

export type PaymentMode = 'manual_qr' | 'paymongo' | 'off';

export interface QrAccount {
  id: string;
  label: string;
  account_name: string | null;
  image_path: string;
}

export interface PaymentOptions {
  payment_mode: PaymentMode;
  manual_payment_window_minutes: number;
  manual_verify_window_minutes: number;
  qr_accounts: QrAccount[];
}

export interface MyManualPayment {
  id: string;
  hold_id: string | null;
  paddle_order?: {
    id: string; reference_code: string; product_name: string; quantity: number;
    expires_at: string | null; expired: boolean; order_status: string; payment_status: string;
  } | null;
  amount_php: number;
  payment_code: string;
  status: 'awaiting_payment' | 'expired' | 'submitted' | 'partially_paid' | 'confirmed' | 'rejected' | 'needs_reconciliation';
  qr_account: QrAccount | null;
  received_total_php: number;
  excess_php: number;
  excess_status: 'none' | 'to_return' | 'returned';
  rejection_reason: string | null;
  reconciliation_reason: string | null;
  submitted_at: string | null;
  created_at: string;
  reservation_reference: string | null;
  receipts: { payer_reference: string; reported_amount_php: number; created_at: string }[];
  hold: HeldCourt & { court_items?: HeldCourt[] | null } | null;
}

export const fetchPaymentOptions = () => call<PaymentOptions>('get_payment_options');
export const myPaddlePayment = (orderId: string) =>
  call<MyManualPayment | null>('my_paddle_payment', { p_order_id: orderId });
export const fetchMyManualPayments = () => call<MyManualPayment[]>('list_my_manual_payments');
export const beginManualPayment = (holdId: string, qrAccountId: string) =>
  call<MyManualPayment>('begin_manual_payment', { p_hold_id: holdId, p_qr_account_id: qrAccountId, p_policy_accepted: true });
export const cancelManualPayment = (paymentId: string) => call<void>('cancel_manual_payment', { p_payment_id: paymentId });
export const qrImageUrl = (path: string) =>
  supabase ? supabase.storage.from('payment-qr').getPublicUrl(path).data.publicUrl : '';

export const PROOF_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

// Uploads the screenshot into the customer's own folder, then records the receipt.
export async function submitManualPayment(
  payment: MyManualPayment, userId: string, reference: string, amountPhp: number, proof: File,
): Promise<MyManualPayment> {
  if (!supabase) throw new Error('Online booking is not configured yet.');
  if (!PROOF_TYPES.includes(proof.type)) throw new Error('The screenshot must be a PNG, JPEG or WebP image.');
  if (proof.size > 5 * 1024 * 1024) throw new Error('The screenshot must be 5 MB or smaller.');
  const path = `${userId}/${payment.id}-${Date.now()}.${proof.type.split('/')[1]}`;
  const { error } = await supabase.storage.from('payment-proofs').upload(path, proof, { contentType: proof.type });
  if (error) throw new Error(error.message);
  return call<MyManualPayment>('submit_manual_payment', {
    p_payment_id: payment.id, p_payer_reference: reference, p_reported_amount: amountPhp, p_proof_path: path,
  });
}
