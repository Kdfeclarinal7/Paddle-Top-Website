import { PaddleQrPayment } from '../paddles/PaddleQrPayment';
import { CourtBreakdown } from '../booking/CourtBreakdown';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, CalendarDays, Package, Repeat } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  cancelTransfer, createTransfer, fetchMyManualPayments, fetchMyReservations, fetchMyTransfers,
  type MyManualPayment, type MyReservation, type MyTransfer,
} from '../../services/bookingService';
import { fetchMyPaddleOrders, type MyPaddleOrder } from '../../services/paddleService';

const manila = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', ...opts }).format(new Date(iso));
const peso = (v: number | string) => '₱' + Number(v).toLocaleString('en-PH');

const STATUS_LABEL: Record<string, string> = {
  confirmed: 'Confirmed', active: 'In progress', completed: 'Completed',
  no_show: 'No-show', cancelled: 'Cancelled', pending: 'Pending',
  ready_for_pickup: 'Ready for pickup', expired: 'Expired',
};

const Badge: React.FC<{ value: string }> = ({ value }) => (
  <span className={`px-2 py-0.5 rounded-md text-[11px] font-mono font-bold uppercase ${
    ['confirmed', 'active', 'ready_for_pickup', 'paid'].includes(value)
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
      : ['cancelled', 'no_show', 'failed', 'expired'].includes(value)
        ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
        : 'bg-neutral-100 dark:bg-white/10 text-neutral-600 dark:text-neutral-300'}`}>
    {STATUS_LABEL[value] ?? value}
  </span>
);

const ReservationRow: React.FC<{ r: MyReservation; children?: React.ReactNode }> = ({ r, children }) => (
  <li className="p-4 rounded-xl border border-neutral-200/80 dark:border-white/10 bg-white dark:bg-[#0E172A] flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3">
    <div>
      <div className="font-display font-bold text-neutral-900 dark:text-white">
        {r.courts?.name ?? 'Court'} · {manila(r.starts_at, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
      </div>
      <div className="text-sm font-mono text-neutral-600 dark:text-neutral-300">
        {manila(r.starts_at, { hour: 'numeric', minute: '2-digit' })} – {manila(r.ends_at, { hour: 'numeric', minute: '2-digit' })}
        <span className="mx-2 text-neutral-300 dark:text-neutral-600">|</span>
        <span className="text-neutral-500">{r.booking_reference ? 'Group ref' : 'Ref'} {r.booking_reference ?? r.reference_code}</span>
      </div>
    </div>
    <div className="flex items-center gap-2">
      <span className="text-sm font-semibold font-mono">{peso(r.total_price_php)}</span>
      <Badge value={r.status} />
    </div>
    {children && <div className="w-full">{children}</div>}
  </li>
);

const when = (iso: string) => manila(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const linkBtn = 'text-xs font-semibold text-[#3F6212] dark:text-[#A3E635] hover:underline cursor-pointer disabled:opacity-50';

// Pasalo controls for one paid upcoming booking. The code is shown once: only its hash is stored.
const PasaloControls: React.FC<{
  r: MyReservation; open?: MyTransfer; fresh?: string; busy: boolean;
  onCreate: () => void; onCancel: (id: string) => void;
}> = ({ r, open, fresh, busy, onCreate, onCancel }) => {
  const [copied, setCopied] = useState(false);
  const link = fresh ? `${window.location.origin}/pasalo?code=${fresh}` : '';
  if (fresh && open) return (
    <div className="p-3 rounded-lg bg-[#84CC16]/10 border border-[#84CC16]/30 space-y-2 text-sm">
      <p>Send this link or code to the player taking over. It works once, until {when(open.expires_at)}, and is shown only now.</p>
      <div className="font-mono font-bold text-lg tracking-wider" aria-label="Transfer code">{fresh}</div>
      <div className="flex flex-wrap gap-4">
        <button type="button" className={linkBtn}
          onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true))}>
          {copied ? 'Link copied' : 'Copy transfer link'}
        </button>
        <button type="button" className={linkBtn} disabled={busy} onClick={() => onCancel(open.id)}>Cancel transfer</button>
      </div>
    </div>
  );
  if (open) return (
    <div className="text-xs text-neutral-600 dark:text-neutral-300 flex flex-wrap items-center gap-3">
      <span>A transfer code is open until {when(open.expires_at)}. Lost it? Cancel it and make a new one.</span>
      <button type="button" className={linkBtn} disabled={busy} onClick={() => onCancel(open.id)}>Cancel transfer</button>
    </div>
  );
  return r.status === 'confirmed' && r.payment_status === 'paid' ? (
    <button type="button" className={`${linkBtn} inline-flex items-center gap-1.5`} disabled={busy} onClick={onCreate}>
      <Repeat className="w-3.5 h-3.5" /> Pasalo / Transfer booking
    </button>
  ) : null;
};

export const MyBookingsPage: React.FC<{ onNavigateHome: () => void; onNavigateBooking: () => void }> = ({
  onNavigateHome, onNavigateBooking,
}) => {
  const { user, loading, signInWithGoogle } = useAuth();
  const [reservations, setReservations] = useState<MyReservation[] | null>(null);
  const [openOrder, setOpenOrder] = useState<string | null>(null);
  const [orders, setOrders] = useState<MyPaddleOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<MyTransfer[]>([]);
  const [payments, setPayments] = useState<MyManualPayment[]>([]);
  const [fresh, setFresh] = useState<{ reservationId: string; code: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setOpenOrder(null);
    setError(null);
    Promise.all([fetchMyReservations(user.id), fetchMyPaddleOrders(user.id), fetchMyTransfers(),
      fetchMyManualPayments().catch(() => [] as MyManualPayment[])])
      .then(([r, o, t, m]) => { setReservations(r); setOrders(o); setTransfers(t); setPayments(m); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load your bookings.'));
  }, [user?.id]);

  const transferAction = async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      setTransfers(await fetchMyTransfers());
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Could not update the transfer.');
    } finally {
      setBusy(false);
    }
  };
  const handedOver = transfers.filter((t) => t.status === 'accepted');
  const openPayments = payments.filter((m) => ['submitted', 'partially_paid', 'rejected', 'needs_reconciliation'].includes(m.status)
    || m.excess_status === 'to_return');
  const PAYMENT_LABEL: Record<string, string> = {
    submitted: 'Being checked by the venue', partially_paid: 'Partly paid: send the rest from the booking page',
    rejected: 'Not accepted', needs_reconciliation: 'Hours were taken: money will be returned', confirmed: 'Confirmed',
  };

  const now = Date.now();
  const upcoming = (reservations ?? [])
    .filter((r) => new Date(r.ends_at).getTime() > now && ['confirmed', 'active'].includes(r.status))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const previous = (reservations ?? []).filter((r) => !upcoming.includes(r));

  return (
    <main className="flex-1 min-h-screen pt-24 sm:pt-28 pb-24">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 space-y-8">
        <button type="button" onClick={onNavigateHome}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-white/10 text-xs font-semibold text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors cursor-pointer">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Home
        </button>
        <div className="space-y-2">
          <div className="text-xs font-mono font-bold tracking-widest text-[#4D7C0F] dark:text-[#A3E635] uppercase">My Account</div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight font-display text-neutral-900 dark:text-white">My Bookings</h1>
        </div>

        {loading ? (
          <p className="text-sm text-neutral-500">Loading…</p>
        ) : !user ? (
          <div className="p-6 rounded-2xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-[#0E172A] space-y-4">
            <p className="text-sm text-neutral-600 dark:text-neutral-300">Sign in to see your reservations and paddle orders.</p>
            <button type="button" onClick={() => void signInWithGoogle()}
              className="px-5 py-2.5 rounded-xl bg-[#84CC16] hover:bg-[#A3E635] text-[#0A1120] font-bold text-sm cursor-pointer">
              Continue with Google
            </button>
          </div>
        ) : error ? (
          <p role="alert" className="rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/20 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">{error}</p>
        ) : reservations === null ? (
          <p className="text-sm text-neutral-500" role="status">Loading your bookings…</p>
        ) : (
          <>
            <section className="space-y-3" aria-labelledby="upcoming-h">
              <h2 id="upcoming-h" className="flex items-center gap-2 font-display font-bold text-lg"><CalendarDays className="w-4 h-4" /> Upcoming</h2>
              {upcoming.length ? (
                <ul className="space-y-3">{upcoming.map((r) => (
                  <ReservationRow key={r.id} r={r}>
                    <PasaloControls r={r} busy={busy}
                      open={transfers.find((t) => t.reservation_id === r.id && t.status === 'open')}
                      fresh={fresh?.reservationId === r.id ? fresh.code : undefined}
                      onCreate={() => void transferAction(async () => {
                        const t = await createTransfer(r.id);
                        setFresh({ reservationId: r.id, code: t.code });
                      })}
                      onCancel={(id) => void transferAction(async () => { await cancelTransfer(id); setFresh(null); })} />
                  </ReservationRow>
                ))}</ul>
              ) : (
                <div className="p-5 rounded-xl border border-dashed border-neutral-300 dark:border-white/15 text-sm text-neutral-500 dark:text-neutral-400 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <span>You have no upcoming court reservations.</span>
                  <button type="button" onClick={onNavigateBooking} className="font-semibold text-[#3F6212] dark:text-[#A3E635] hover:underline cursor-pointer text-left">Reserve a court →</button>
                </div>
              )}
            </section>

            {openPayments.length > 0 && (
              <section className="space-y-3" aria-labelledby="payments-h">
                <h2 id="payments-h" className="font-display font-bold text-lg">QR payments</h2>
                <ul className="space-y-3">
                  {openPayments.map((m) => (
                    <li key={m.id} className="p-4 rounded-xl border border-neutral-200/80 dark:border-white/10 bg-white dark:bg-[#0E172A] text-sm space-y-1">
                      <div className="font-display font-bold">
                        {m.hold?.court_items ? <CourtBreakdown items={m.hold.court_items} /> :
                          <>{m.hold?.court_name} · {m.hold && manila(m.hold.starts_at, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</>}
                        <span className="ml-2 font-mono text-xs text-neutral-500">{m.payment_code}</span>
                      </div>
                      <div>{PAYMENT_LABEL[m.status] ?? m.status}{m.rejection_reason && `: ${m.rejection_reason}`}</div>
                      {m.excess_status === 'to_return' && (
                        <div className="text-amber-700 dark:text-amber-400">The venue owes you {peso(m.excess_php)} and will send it back.</div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {actionError && (
              <p role="alert" className="rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/20 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">{actionError}</p>
            )}

            {handedOver.length > 0 && (
              <section className="space-y-3" aria-labelledby="handed-h">
                <h2 id="handed-h" className="flex items-center gap-2 font-display font-bold text-lg"><Repeat className="w-4 h-4" /> Transferred to others</h2>
                <ul className="space-y-3">
                  {handedOver.map((t) => (
                    <li key={t.id} className="p-4 rounded-xl border border-neutral-200/80 dark:border-white/10 bg-white dark:bg-[#0E172A] text-sm">
                      <div className="font-display font-bold">
                        {t.court_name} · {manila(t.starts_at, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                      </div>
                      <div className="text-neutral-600 dark:text-neutral-300">
                        Transferred to {t.to_first_name} on {manila(t.accepted_at ?? t.created_at, { month: 'short', day: 'numeric', year: 'numeric' })} · Ref {t.reference_code}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {previous.length > 0 && (
              <section className="space-y-3" aria-labelledby="previous-h">
                <h2 id="previous-h" className="font-display font-bold text-lg">Previous</h2>
                <ul className="space-y-3">{previous.map((r) => <ReservationRow key={r.id} r={r} />)}</ul>
              </section>
            )}

            <section className="space-y-3" aria-labelledby="orders-h">
              <h2 id="orders-h" className="flex items-center gap-2 font-display font-bold text-lg"><Package className="w-4 h-4" /> Paddle orders</h2>
              {orders?.length ? (
                <ul className="space-y-3">
                  {orders.map((o) => (
                    <li key={o.id} className="p-4 rounded-xl border border-neutral-200/80 dark:border-white/10 bg-white dark:bg-[#0E172A] space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <div className="font-display font-bold">{o.purchased_name ?? o.paddle_products?.name ?? 'Paddle'} × {o.quantity}</div>
                          <div className="text-sm font-mono text-neutral-500">
                            Ref {o.reference_code} · Venue pickup · {o.qr_request_id
                              ? (o.payment_status === 'paid' ? 'Paid by QR' : 'QR payment')
                              : o.payment_status === 'paid' ? 'Paid at counter' : 'Pay at Pickup'}
                          </div>
                          {o.expires_at && o.payment_status === 'pending' && ['pending', 'confirmed', 'ready_for_pickup'].includes(o.order_status) && (
                            <div className="text-sm text-amber-700 dark:text-amber-400">
                              {o.qr_request_id ? 'QR deadline' : 'Pick up and pay by'} {manila(o.expires_at, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold font-mono">{peso(o.total_price_php)}</span>
                          <Badge value={o.cancelled_reason === 'expired' ? 'expired' : o.order_status} />
                        </div>
                      </div>
                      {o.qr_request_id && (
                        <button type="button" className="text-sm font-bold underline cursor-pointer" aria-expanded={openOrder === o.id}
                          onClick={() => setOpenOrder(openOrder === o.id ? null : o.id)}>
                          {openOrder === o.id ? 'Hide QR payment' : 'View QR payment'}
                        </button>
                      )}
                      {openOrder === o.id && (
                        <PaddleQrPayment orderId={o.id} userId={user.id} onDone={() => setOpenOrder(null)}
                          onUpdate={(order) => setOrders((prev) => prev?.map((row) => row.id === order.id
                            ? { ...row, payment_status: order.payment_status, order_status: order.order_status,
                              expires_at: order.expires_at, cancelled_reason: order.expired ? 'expired' : row.cancelled_reason }
                            : row) ?? null)} />
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-neutral-500 dark:text-neutral-400">No paddle orders yet.</p>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
};
