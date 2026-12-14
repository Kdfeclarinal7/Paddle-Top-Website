import React from 'react';
import type { CheckoutResult } from '../../services/bookingService';
import { CheckCircle, Calendar, Clock, ArrowRight, AlertTriangle } from 'lucide-react';

interface BookingConfirmationViewProps {
  result: CheckoutResult;
  customerEmail?: string;
  onBookAnother: () => void;
  onViewBookings: () => void;
}

const manila = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', ...opts }).format(new Date(iso));

// Renders only what the server confirmed after verifying payment with PayMongo.
export const BookingConfirmationView: React.FC<BookingConfirmationViewProps> = ({
  result, customerEmail, onBookAnother, onViewBookings,
}) => {
  const res = result.court_reservations;

  if (result.status !== 'paid' || !res) {
    return (
      <div role="status" className="max-w-2xl mx-auto bg-white dark:bg-[#0E172A] border border-amber-300/80 dark:border-amber-500/30 rounded-3xl p-6 sm:p-10 shadow-lg space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 mx-auto flex items-center justify-center">
          <AlertTriangle className="w-8 h-8" />
        </div>
        <h2 className="text-center text-2xl font-extrabold font-display text-neutral-900 dark:text-white">
          Payment received — booking needs venue review
        </h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-300 text-center">
          {result.reconciliation_reason === 'amount_mismatch'
            ? 'The amount paid did not match your booking total.'
            : 'Your payment arrived after the hold ended and the selected hours were no longer available.'}
          {' '}Your payment has been recorded and the venue will contact you
          {customerEmail ? ` at ${customerEmail}` : ''} to resolve it. Please do not pay again.
        </p>
        <div className="flex justify-center">
          <button type="button" onClick={onBookAnother}
            className="px-6 py-3 rounded-xl border border-neutral-200 dark:border-white/10 text-sm font-semibold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors cursor-pointer">
            Back to availability
          </button>
        </div>
      </div>
    );
  }

  const hours = Math.round((new Date(res.ends_at).getTime() - new Date(res.starts_at).getTime()) / 3600000);
  const time = (iso: string) => manila(iso, { hour: 'numeric', minute: '2-digit', hour12: true });

  return (
    <div className="max-w-2xl mx-auto bg-white dark:bg-[#0E172A] border border-neutral-200/90 dark:border-white/10 rounded-3xl p-6 sm:p-10 shadow-lg space-y-7">
      <div className="text-center space-y-2">
        <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 mx-auto flex items-center justify-center">
          <CheckCircle className="w-8 h-8" />
        </div>
        <span className="text-xs font-mono font-bold uppercase tracking-widest text-emerald-600 dark:text-emerald-400">
          Booking Confirmed
        </span>
        <h2 className="text-2xl sm:text-3xl font-extrabold font-display text-neutral-900 dark:text-white">
          You're Ready to Play!
        </h2>
        <p className="text-sm text-neutral-600 dark:text-neutral-300">
          Your payment was verified and your court is reserved.
        </p>
      </div>

      <div className="p-4 sm:p-5 rounded-2xl bg-neutral-50 dark:bg-white/[0.03] border border-neutral-200 dark:border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-center sm:text-left">
        <div>
          <span className="text-xs font-mono text-neutral-400 uppercase tracking-wider block">
            Booking Reference Code
          </span>
          <span data-testid="booking-reference" className="text-2xl sm:text-3xl font-extrabold font-mono text-[#2A4408] dark:text-[#A3E635] tracking-wide">
            {res.reference_code}
          </span>
        </div>
        <div className="flex items-center justify-center sm:justify-end gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-md bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-mono font-bold uppercase">
            Paid · ₱{Number(res.total_price_php).toLocaleString('en-PH')}
          </span>
          <span className="px-2.5 py-1 rounded-md bg-[#0A1120] text-white dark:bg-white dark:text-[#0A1120] font-mono font-bold uppercase">
            Confirmed
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
        <div className="p-4 rounded-xl border border-neutral-100 dark:border-white/5 bg-neutral-50/50 dark:bg-white/[0.01] space-y-1">
          <div className="flex items-center gap-2 text-neutral-400 text-xs font-mono">
            <Calendar className="w-3.5 h-3.5" />
            <span>Court & Date</span>
          </div>
          <p className="font-bold text-neutral-900 dark:text-white font-display text-base">{res.courts?.name}</p>
          <p className="text-xs text-neutral-500">
            {manila(res.starts_at, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
          </p>
        </div>
        <div className="p-4 rounded-xl border border-neutral-100 dark:border-white/5 bg-neutral-50/50 dark:bg-white/[0.01] space-y-1">
          <div className="flex items-center gap-2 text-neutral-400 text-xs font-mono">
            <Clock className="w-3.5 h-3.5" />
            <span>Reserved Session</span>
          </div>
          <p className="font-bold text-neutral-900 dark:text-white font-mono text-base">
            {time(res.starts_at)} – {time(res.ends_at)}
          </p>
          <p className="text-xs text-neutral-500">{hours} {hours === 1 ? 'hour' : 'hours'} continuous play</p>
        </div>
      </div>

      {customerEmail && (
        <p className="text-xs text-neutral-500 dark:text-neutral-400 p-4 rounded-xl bg-neutral-50 dark:bg-white/[0.02] border border-neutral-100 dark:border-white/5">
          Booked by {customerEmail}. Show your reference code at the front desk.
        </p>
      )}

      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
        <button type="button" onClick={onViewBookings}
          className="w-full sm:w-auto px-5 py-3 rounded-xl border border-neutral-200 dark:border-white/10 text-sm font-semibold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors cursor-pointer">
          View My Bookings
        </button>
        <button type="button" onClick={onBookAnother}
          className="w-full sm:w-auto px-6 py-3 rounded-xl bg-[#84CC16] hover:bg-[#A3E635] text-[#0A1120] font-bold text-sm transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer">
          <span>Book Another Session</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
