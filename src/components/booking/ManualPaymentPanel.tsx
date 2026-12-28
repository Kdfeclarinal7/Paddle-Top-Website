import { serverNow } from '../../lib/supabase';
import { CourtBreakdown } from './CourtBreakdown';
import React, { useState } from 'react';
import { CircleCheckBig, QrCode, TriangleAlert, Upload } from 'lucide-react';
import {
  beginManualPayment, PROOF_TYPES, qrImageUrl, submitManualPayment,
  type LiveBookingHold, type MyManualPayment, type PaymentOptions,
} from '../../services/bookingService';
import type { VenueSettings } from '../../services/venueService';

interface Props {
  hold: LiveBookingHold | null;
  payment: MyManualPayment | null;
  options: PaymentOptions | null;
  venue: VenueSettings | null;
  userId: string;
  onChange: (payment: MyManualPayment) => void;
  onViewBookings: () => void;
  onDone: () => void;
}

const peso = (v: number) => '₱' + Number(v).toLocaleString('en-PH', { minimumFractionDigits: 2 });
const manila = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', ...opts }).format(new Date(iso));
const input = 'w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-neutral-50 dark:bg-[#070D18] text-sm';
const primary = 'inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-bold rounded-xl bg-[#84CC16] hover:bg-[#A3E635] text-[#0A1120] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer';

// Venue contact from venue_settings only; renders nothing when unset.
const Contact: React.FC<{ venue: VenueSettings | null; children: React.ReactNode }> = ({ venue, children }) => {
  const ways = [venue?.venue_email, venue?.venue_phone].filter(Boolean);
  return (
    <p className="text-xs text-neutral-500 dark:text-neutral-400">
      {children}{ways.length > 0 && <> Contact the venue: {ways.join(' · ')}.</>}
    </p>
  );
};

export const ManualPaymentPanel: React.FC<Props> = ({
  hold, payment, options, venue, userId, onChange, onViewBookings, onDone,
}) => {
  const [accountId, setAccountId] = useState(payment?.qr_account?.id ?? options?.qr_accounts[0]?.id ?? '');
  const [agreed, setAgreed] = useState(false);
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<MyManualPayment>) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await action());
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const shell = (children: React.ReactNode) => (
    <section aria-label="QR payment"
      className="bg-white dark:bg-[#0E172A] border border-neutral-200 dark:border-white/10 rounded-2xl p-6 sm:p-8 shadow-sm space-y-5">
      {children}
      {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
    </section>
  );

  // ---- 1. choose an account and accept the policy
  if (!payment) {
    if (!hold || !options) return null;
    return shell(<>
      <h2 className="font-display font-bold text-xl flex items-center gap-2"><QrCode className="w-5 h-5" /> Pay by QR</h2>
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold mb-1">Pay with</legend>
        {options.qr_accounts.map((a) => (
          <label key={a.id} className="flex items-center gap-2 text-sm cursor-pointer">
            <input type="radio" name="qr-account" value={a.id} checked={accountId === a.id} onChange={() => setAccountId(a.id)} />
            {a.label}{a.account_name && <span className="text-neutral-500">· {a.account_name}</span>}
          </label>
        ))}
      </fieldset>
      <label className="flex items-start gap-2 text-sm cursor-pointer">
        <input type="checkbox" className="mt-1" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span>
          I have read and agree to the <a href="/policies" target="_blank" rel="noreferrer" className="underline font-semibold">booking policy</a> (no refunds).
        </span>
      </label>
      <button type="button" className={primary} disabled={busy || !agreed || !accountId}
        onClick={() => void run(() => beginManualPayment(hold.id, accountId))}>
        Show QR code
      </button>
    </>);
  }

  const due = Math.max(0, payment.amount_php - payment.received_total_php);
  const paddle = payment.paddle_order;
  const expired = paddle && (paddle.expired || (paddle.expires_at && Date.parse(paddle.expires_at) <= serverNow()));
  const when = paddle ? `${paddle.product_name} × ${paddle.quantity} · Pickup ${paddle.reference_code}` : payment.hold?.court_items ? <CourtBreakdown items={payment.hold.court_items} /> : payment.hold
    ? `${payment.hold.court_name} · ${manila(payment.hold.starts_at, { weekday: 'short', month: 'short', day: 'numeric' })}, ${manila(payment.hold.starts_at, { hour: 'numeric', minute: '2-digit' })} – ${manila(payment.hold.ends_at, { hour: 'numeric', minute: '2-digit' })}`
    : '';

  // ---- final states
  if (paddle && payment.status === 'confirmed') return shell(<>
    <h2 className="font-display font-bold text-xl text-emerald-700 dark:text-emerald-400">Paddle payment confirmed</h2>
    <p className="text-sm font-semibold">{when}</p>
    <p className="text-sm">{paddle.order_status === 'completed' ? 'Picked up.' : paddle.order_status === 'ready_for_pickup'
      ? 'Ready for pickup. Show your pickup reference at the counter.'
      : 'Paid. Wait for the venue to mark your order ready for pickup.'}</p>
    {payment.excess_status === 'to_return' && <Contact venue={venue}>The venue will return {peso(payment.excess_php)} to you.</Contact>}
    <button type="button" className={primary} onClick={onDone}>Done</button>
  </>);

  if (payment.status === 'confirmed') return shell(<>
    <h2 className="font-display font-bold text-xl flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
      <CircleCheckBig className="w-5 h-5" /> Booking confirmed
    </h2>
    <p className="text-sm">{when} Reference <strong className="font-mono">{payment.reservation_reference}</strong>.</p>
    {payment.excess_status === 'to_return' && (
      <Contact venue={venue}>You paid {peso(payment.excess_php)} more than the price. The venue will send it back to you.</Contact>
    )}
    <div className="flex flex-wrap gap-3">
      <button type="button" className={primary} onClick={onViewBookings}>View my bookings</button>
      <button type="button" className="text-sm font-semibold underline cursor-pointer" onClick={onDone}>Book another court</button>
    </div>
  </>);

  if (payment.status === 'rejected' || payment.status === 'needs_reconciliation') return shell(<>
    <h2 className="font-display font-bold text-xl flex items-center gap-2 text-rose-700 dark:text-rose-400">
      <TriangleAlert className="w-5 h-5" /> {payment.status === 'rejected' ? 'Payment not accepted' : paddle ? 'Paddle reservation expired' : 'These hours are no longer available'}
    </h2>
    <p className="text-sm">{when}</p>
    {payment.status === 'rejected'
      ? <p className="text-sm">Reason: {payment.rejection_reason}</p>
      : paddle ? <p className="text-sm">The stock was released. Please contact the venue about your transfer.</p>
      : <p className="text-sm">One or more selected hours became unavailable. No courts were booked.</p>}
    {payment.excess_status === 'to_return' && (
      <Contact venue={venue}>The venue will return the {peso(payment.excess_php)} it received.</Contact>
    )}
    <button type="button" className={primary} onClick={onDone}>{paddle ? 'Done' : 'Choose other hours'}</button>
  </>);

  // ---- pay, then send proof
  const account = payment.qr_account;
  const waiting = payment.status === 'submitted';
  const showQr = !paddle || (!waiting && !expired);
  return shell(<>
    <div className="flex flex-col sm:flex-row gap-6">
      {showQr && account && (
        <div className="sm:shrink-0 text-center space-y-2">
          <img src={qrImageUrl(account.image_path)} alt={`${account.label} QR code`}
            className="w-56 max-w-full h-56 object-contain rounded-xl border border-neutral-200 dark:border-white/10 bg-white mx-auto" />
          <div className="text-sm font-semibold">{account.label}</div>
          {account.account_name && <div className="text-xs text-neutral-500">{account.account_name}</div>}
        </div>
      )}
      <div className="space-y-3 text-sm">
        <p className="font-semibold">{when}</p>
        {paddle?.expires_at && !expired && (
          <p className="text-amber-700 dark:text-amber-300">
            {waiting ? 'Stock held for review until' : 'Submit proof by'} {manila(paddle.expires_at, {
              month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
            })} (Manila)
          </p>
        )}
        {expired && <p role="status" className="text-amber-700 dark:text-amber-300">
          This order expired. Do not send money. If you already paid, {waiting ? 'your proof is under review.' : 'send your proof for review.'}
        </p>}
        {showQr && (<>
          <div>
            <span className="block text-xs text-neutral-500">{payment.received_total_php > 0 ? 'Still to pay' : 'Amount to pay'}</span>
            <strong className="text-2xl font-mono">{peso(due)}</strong>
          </div>
          <div>
            <span className="block text-xs text-neutral-500">Put this code in the payment message</span>
            <strong className="text-xl font-mono tracking-wider" data-testid="payment-code">{payment.payment_code}</strong>
          </div>
          <ol className="list-decimal pl-5 space-y-1 text-neutral-600 dark:text-neutral-300">
            <li>Scan the QR code with your GCash or banking app and pay exactly {peso(due)}.</li>
            <li>Take a screenshot of the receipt.</li>
            <li>Send the reference number and screenshot below. The venue checks every payment before confirming.</li>
          </ol>
        </>)}
        {!paddle && payment.status === 'expired' && (
          <p className="text-amber-700 dark:text-amber-300">
            Your hold time ended. If you already paid, still send your proof: the booking is confirmed if the hours are free,
            otherwise the venue returns your money.
          </p>
        )}
        {!expired && payment.status === 'partially_paid' && (
          <p className="text-amber-700 dark:text-amber-300">
            The venue received {peso(payment.received_total_php)} of {peso(payment.amount_php)}. Please send the remaining {peso(due)} and its reference.
          </p>
        )}
        {paddle && !showQr && <p className="text-xs font-mono">Payment code · {payment.payment_code}</p>}
        {waiting && (
          <p role="status" className="text-emerald-700 dark:text-emerald-400">
            Proof received. The venue is checking your payment. This page updates by itself.
          </p>
        )}
      </div>
    </div>

    {payment.receipts.length > 0 && (
      <ul className="text-xs text-neutral-500 space-y-0.5">
        {payment.receipts.map((r) => (
          <li key={r.payer_reference}>Sent: ref {r.payer_reference} · {peso(r.reported_amount_php)}</li>
        ))}
      </ul>
    )}

    {(!paddle || !waiting) && <form className="grid sm:grid-cols-3 gap-3 items-end"
      onSubmit={(e) => {
        e.preventDefault();
        if (!proof) { setError('Add a screenshot of your payment.'); return; }
        void run(() => submitManualPayment(payment, userId, reference, Number(amount), proof)).then((ok) => {
          if (ok) { setReference(''); setAmount(''); setProof(null); }
        });
      }}>
      <label className="min-w-0 text-xs font-semibold space-y-1">
        <span>Reference number</span>
        <input className={input} required minLength={4} maxLength={64} value={reference}
          onChange={(e) => setReference(e.target.value)} autoComplete="off" />
      </label>
      <label className="min-w-0 text-xs font-semibold space-y-1">
        <span>Amount you sent (₱)</span>
        <input className={input} required type="number" min={1} step="0.01" value={amount}
          onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label className="min-w-0 text-xs font-semibold space-y-1">
        <span>Screenshot (PNG, JPEG or WebP, max 5 MB)</span>
        <input className={`${input} py-2`} required type="file" accept={PROOF_TYPES.join(',')}
          onChange={(e) => setProof(e.target.files?.[0] ?? null)} />
      </label>
      <button type="submit" className={`${primary} sm:col-span-3`} disabled={busy}>
        <Upload className="w-4 h-4" /> {busy ? 'Sending…' : waiting ? 'Send another payment' : 'Send payment proof'}
      </button>
    </form>}
    <Contact venue={venue}>Paid too much or by mistake? Overpayments are always returned, never kept as credit.</Contact>
  </>);
};
