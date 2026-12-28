import { CourtId } from './index';
import { PaddleProduct, PaddleOrder } from './paddle';

export type AdminViewTab =
  | 'today'
  | 'reservations'
  | 'payments'
  | 'walkins'
  | 'closures'
  | 'paddles'
  | 'transactions'
  | 'analytics'
  | 'settings';

export type CourtRealtimeStatus = 'available' | 'active' | 'ending_soon' | 'upcoming' | 'closed';

export interface CourtSessionInfo {
  reservationId: string;
  referenceCode: string;
  customerName: string;
  customerPhone?: string;
  type: 'online' | 'walk-in';
  startTime: string; // "14:00"
  endTime: string; // "16:00"
  displayTimeWindow: string; // "2:00 PM – 4:00 PM"
  durationHours: number;
  minutesRemaining: number;
  paidAmountPHP: number;
  paymentMethod: string;
}

export interface CourtStatusCardData {
  courtId: CourtId;
  courtName: string;
  status: CourtRealtimeStatus;
  statusLabel: string;
  currentSession?: CourtSessionInfo;
  nextSession?: {
    reservationId: string;
    referenceCode: string;
    customerName: string;
    startTime: string;
    endTime: string;
    displayTimeWindow: string;
  };
  gapMinutes?: number;
  activeClosure?: CourtClosure;
}

export type ReservationStatus = 'confirmed' | 'active' | 'completed' | 'no_show' | 'cancelled';
// Manually recorded desk payment methods (matches private.valid_manual_method).
export type AdminPaymentMethod = 'cash' | 'gcash' | 'card' | 'bank_transfer' | 'other';

export interface AdminReservation {
  id: string;
  referenceCode: string; // "PT-XXXXX"
  courtId: CourtId;
  courtName: string;
  date: string; // "YYYY-MM-DD"
  startTime: string; // "14:00"
  endTime: string; // "16:00"
  displayTimeWindow: string;
  hours: number;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  playerType: 'online' | 'walk-in';
  amountPaidPHP: number; // total price of the reservation (see paymentStatus)
  paymentMethod: string | null;
  paymentStatus: 'paid' | 'pending' | 'refunded' | 'failed';
  pendingTransactionIds: string[];
  status: ReservationStatus;
  notes?: string;
  createdAt: string;
  startsAt: string;
  endsAt: string;
  transfer?: { fromName: string; toName: string; acceptedAt: string }; // accepted pasalo
}

export type ClosureScope = 'single_court' | 'all_courts';
export type ClosureReason = string;
export const CLOSURE_REASONS = ['Maintenance', 'Rain / Weather', 'Private Event', 'Staff / Cleaning', 'Other'];

export interface CourtClosure {
  id: string;
  scope: ClosureScope;
  courtId?: CourtId;
  courtName: string; // "Court 2" or "All Courts (Facility)"
  reason: ClosureReason;
  customNote?: string;
  startDate: string; // "YYYY-MM-DD"
  startTime: string; // "06:00"
  endDate: string; // "YYYY-MM-DD"
  endTime: string; // "23:00"
  active: boolean;
  createdAt: string;
  startsAt: string;
  endsAt: string;
}

export type TransactionType = 'court_booking' | 'walk_in' | 'court_extension' | 'paddle_sale';

export interface AdminTransaction {
  id: string;
  transactionCode: string; // "TXN-PT-XXXX"
  type: TransactionType;
  typeLabel: string;
  description: string;
  customerName: string;
  customerPhone?: string;
  amountPHP: number;
  paymentMethod: string | null;
  paymentStatus: 'paid' | 'pending' | 'refunded' | 'failed';
  timestamp: string; // ISO date string
  reservationId?: string;
  relatedReference?: string; // Court booking reference or Paddle Order code
}

// Hourly court rate for hours that START in [startTime, endTime). endTime may be "24:00".
export interface RatePeriod {
  startTime: string;
  endTime: string;
  ratePHP: number | null;
}

// Owner-editable venue settings. NULL means "not configured yet".
export interface AdminVenueSettings {
  courtHourlyRatePHP: number | null; // flat fallback, used only while ratePeriods is empty
  ratePeriods: RatePeriod[];
  operatingHoursStart: string | null; // "06:00"
  operatingHoursEnd: string | null; // "23:00"
  minLeadMinutes: number | null;
  maxBookingDaysAhead: number | null;
  holdDurationMinutes: number | null;
  paddleOrderHoldHours: number | null;
  pasaloCutoffMinutes: number;
  paymentMode: 'manual_qr' | 'paymongo' | 'off';
  manualPaymentWindowMinutes: number;
  manualVerifyWindowMinutes: number;
  venueName: string;
  venueAddress: string;
  venuePhone: string;
  venueEmail: string;
  policyText: string;
  autoMarkCompleted: boolean;
}

export interface HourlyScheduleBlock {
  courtId: CourtId;
  time: string; // "06:00"
  endTime: string; // "07:00"
  displayLabel: string; // "6:00 AM"
  status: 'available' | 'booked_online' | 'walk_in' | 'active' | 'closed';
  reservation?: AdminReservation;
  closure?: CourtClosure;
}
