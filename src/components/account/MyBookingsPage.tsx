import React, { useEffect, useState } from 'react';
import { ArrowLeft, CalendarDays, Package } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { fetchMyReservations, type MyReservation } from '../../services/bookingService';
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

const ReservationRow: React.FC<{ r: MyReservation }> = ({ r }) => (
  <li className="p-4 rounded-xl border border-neutral-200/80 dark:border-white/10 bg-white dark:bg-[#0E172A] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
    <div>
      <div className="font-display font-bold text-neutral-900 dark:text-white">
        {r.courts?.name ?? 'Court'} · {manila(r.starts_at, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
      </div>
      <div className="text-sm font-mono text-neutral-600 dark:text-neutral-300">
        {manila(r.starts_at, { hour: 'numeric', minute: '2-digit' })} – {manila(r.ends_at, { hour: 'numeric', minute: '2-digit' })}
        <span className="mx-2 text-neutral-300 dark:text-neutral-600">|</span>
        <span className="text-neutral-500">Ref {r.reference_code}</span>
      </div>
    </div>
    <div className="flex items-center gap-2">
      <span className="text-sm font-semibold font-mono">{peso(r.total_price_php)}</span>
      <Badge value={r.status} />
    </div>
  </li>
);

export const MyBookingsPage: React.FC<{ onNavigateHome: () => void; onNavigateBooking: () => void }> = ({
  onNavigateHome, onNavigateBooking,
}) => {
  const { user, loading, signInWithGoogle } = useAuth();
  const [reservations, setReservations] = useState<MyReservation[] | null>(null);
  const [orders, setOrders] = useState<MyPaddleOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setError(null);
    Promise.all([fetchMyReservations(user.id), fetchMyPaddleOrders(user.id)])
      .then(([r, o]) => { setReservations(r); setOrders(o); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load your bookings.'));
  }, [user?.id]);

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
                <ul className="space-y-3">{upcoming.map((r) => <ReservationRow key={r.id} r={r} />)}</ul>
              ) : (
                <div className="p-5 rounded-xl border border-dashed border-neutral-300 dark:border-white/15 text-sm text-neutral-500 dark:text-neutral-400 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <span>You have no upcoming court reservations.</span>
                  <button type="button" onClick={onNavigateBooking} className="font-semibold text-[#3F6212] dark:text-[#A3E635] hover:underline cursor-pointer text-left">Reserve a court →</button>
                </div>
              )}
            </section>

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
                    <li key={o.id} className="p-4 rounded-xl border border-neutral-200/80 dark:border-white/10 bg-white dark:bg-[#0E172A] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="font-display font-bold">{o.paddle_products?.name ?? 'Paddle'} × {o.quantity}</div>
                        <div className="text-sm font-mono text-neutral-500">Ref {o.reference_code} · Venue pickup · pay at counter</div>
                        {o.expires_at && o.payment_status === 'pending' && ['pending', 'confirmed', 'ready_for_pickup'].includes(o.order_status) && (
                          <div className="text-sm text-amber-700 dark:text-amber-400">
                            Pick up and pay by {manila(o.expires_at, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold font-mono">{peso(o.total_price_php)}</span>
                        <Badge value={o.cancelled_reason === 'expired' ? 'expired' : o.order_status} />
                      </div>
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
