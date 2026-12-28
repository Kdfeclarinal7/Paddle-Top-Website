import React, { useEffect, useState } from 'react';
import { ManualPaymentPanel } from '../booking/ManualPaymentPanel';
import { myPaddlePayment, type MyManualPayment } from '../../services/bookingService';
import { useVenueSettings } from '../../services/venueService';

interface Props {
  orderId: string;
  userId: string;
  initial?: MyManualPayment;
  onDone: () => void;
  onUpdate?: (order: NonNullable<MyManualPayment['paddle_order']>) => void;
}

export const PaddleQrPayment: React.FC<Props> = ({ orderId, userId, initial, onDone, onUpdate }) => {
  const venue = useVenueSettings();
  const [payment, setPayment] = useState(initial);
  const [error, setError] = useState(false);
  const update = React.useRef(onUpdate);
  update.current = onUpdate;

  useEffect(() => {
    if (payment?.paddle_order) update.current?.(payment.paddle_order);
    if (payment && ['confirmed', 'rejected', 'needs_reconciliation'].includes(payment.status)) return;
    let current = true;
    let timer: number;
    const refresh = async () => {
      try {
        const latest = await myPaddlePayment(orderId);
        if (!current) return;
        if (!latest?.paddle_order) throw new Error('Order unavailable');
        setError(false);
        setPayment(latest);
      } catch {
        if (!current) return;
        setError(true);
        timer = window.setTimeout(refresh, 15000);
      }
    };
    if (payment) timer = window.setTimeout(refresh, 15000);
    else void refresh();
    return () => { current = false; window.clearTimeout(timer); };
  }, [orderId, payment]);

  return (
    <div className="space-y-3 text-neutral-900 dark:text-white">
      {initial && <p className="text-sm">Reopen this payment in <a className="underline font-semibold" href="/account">My Bookings → Paddle orders</a>.</p>}
      {error && <p role="alert">Could not refresh the payment. Wait for the connection to recover before paying.</p>}
      {!payment && !error && <p role="status">Loading QR payment…</p>}
      {payment && <ManualPaymentPanel hold={null} payment={payment} options={null} venue={venue} userId={userId}
        onChange={(next) => { setError(false); setPayment(next); }}
        onViewBookings={() => window.location.assign('/account')} onDone={onDone} />}
    </div>
  );
};
