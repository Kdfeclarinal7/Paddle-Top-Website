import { serverNow } from '../../../lib/supabase';
import { CourtBreakdown } from '../../booking/CourtBreakdown';
import React, { useEffect, useState } from 'react';
import { QrCode, Search } from 'lucide-react';
import {
  adminService, formatCurrencyPHP, formatTimeDisplay, manilaDate, manilaTime, useAsync, type AdminManualPayment,
} from '../../../services/adminService';
import { AdminEmpty, AdminLoading, AdminNotice } from '../AdminStates';

const input = 'px-3 py-2 rounded-lg border border-neutral-300 dark:border-white/10 bg-neutral-50 dark:bg-[#070D18] text-sm';
const btn = 'px-3.5 py-2 rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer';
const when = (iso: string) => `${manilaDate(iso)} ${formatTimeDisplay(manilaTime(iso))}`;
const STATUS: Record<string, string> = {
  awaiting_payment: 'Not paid yet', submitted: 'Proof sent', partially_paid: 'Partly paid',
  confirmed: 'Confirmed', rejected: 'Rejected', needs_reconciliation: 'Return payment',
};

const PaymentCard: React.FC<{ p: AdminManualPayment; onDone: () => void }> = ({ p, onDone }) => {
  // The owner types what actually arrived: never pre-filled.
  const [received, setReceived] = useState('');
  const [method, setMethod] = useState<'gcash' | 'bank_transfer'>(
    p.payment_qr_accounts?.label.toLowerCase().includes('gcash') ? 'gcash' : 'bank_transfer');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reviewable = ['awaiting_payment', 'submitted', 'partially_paid'].includes(p.status);
  const waitingTopUp = p.status === 'partially_paid' && p.manual_payment_receipts.every((r) => r.received_amount_php != null);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };
  const openProof = (path: string) => void adminService.proofUrl(path)
    .then((url) => window.open(url, '_blank', 'noopener'))
    .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not open the screenshot.'));

  const hold = p.booking_holds;
  const order = p.paddle_orders;
  const expired = order?.order_status === 'cancelled' || (order?.expires_at && Date.parse(order.expires_at) <= serverNow());
  return (
    <li className="p-5 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-mono font-bold text-lg">{p.payment_code}</div>
          <div className="text-sm font-semibold">{p.customer_name}{p.customer_email && <span className="font-normal text-neutral-500"> · {p.customer_email}</span>}</div>
          {order && (
            <div className="mt-2 text-sm">
              <strong>Paddle pickup · {order.reference_code}</strong>
              <div>{order.purchased_name ?? order.paddle_products?.name ?? 'Paddle'} × {order.quantity}</div>
              {expired && reviewable
                ? <p className="font-semibold text-amber-600">Stock released. Any money you confirm must be returned.</p>
                : order.expires_at && reviewable && <p>Stock held until {when(order.expires_at)}</p>}
            </div>
          )}
          {hold?.court_items ? <CourtBreakdown items={hold.court_items} /> : hold && (
            <div className="text-xs text-neutral-500">
              {hold.courts?.name} · {manilaDate(hold.starts_at)} {formatTimeDisplay(manilaTime(hold.starts_at))} – {formatTimeDisplay(manilaTime(hold.ends_at).replace(/^00:/, '24:'))}
            </div>
          )}
        </div>
        <div className="text-right">
          <div className="text-xs font-bold uppercase text-amber-700 dark:text-amber-400">{STATUS[p.status] ?? p.status}</div>
          <div className="font-mono font-bold">{formatCurrencyPHP(p.amount_php)}</div>
          <div className="text-xs text-neutral-500">via {p.payment_qr_accounts?.label ?? '—'}</div>
          {p.received_total_php > 0 && <div className="text-xs">Received so far {formatCurrencyPHP(p.received_total_php)}</div>}
        </div>
      </div>

      {p.manual_payment_receipts.length > 0 && (
        <ul className="text-xs space-y-1">
          {p.manual_payment_receipts.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3">
              <span className="font-mono font-semibold">Ref {r.payer_reference}</span>
              <span>says {formatCurrencyPHP(r.reported_amount_php)}</span>
              {r.received_amount_php != null && <span className="text-emerald-700 dark:text-emerald-400">
                {/* 0 = its money was counted together with a newer receipt of the same review */}
                {r.received_amount_php > 0 ? `you received ${formatCurrencyPHP(r.received_amount_php)}` : 'reviewed'}
              </span>}
              <span className="text-neutral-500">{when(r.created_at)}</span>
              <button type="button" className="underline font-semibold" onClick={() => openProof(r.proof_path)}>View screenshot</button>
            </li>
          ))}
        </ul>
      )}

      {reviewable && (
        <div className="grid sm:grid-cols-2 gap-3 pt-2 border-t border-neutral-100 dark:border-white/5">
          <form className="space-y-2" onSubmit={(e) => {
            e.preventDefault();
            void run(async () => { await adminService.confirmManualPayment(p.id, Number(received), method, p.received_total_php); setReceived(''); });
          }}>
            {!expired && waitingTopUp && <p className="text-xs text-neutral-500">Waiting for the customer's top-up. Enter money here only if more arrived since your last review.</p>}
            <label className="block text-xs font-semibold">{p.received_total_php > 0 ? 'New money that arrived since your last review (₱)' : 'Amount that arrived in your account (₱)'}
              <input className={`${input} w-full mt-1 font-mono`} type="number" min={0.01} step="0.01" required
                value={received} onChange={(e) => setReceived(e.target.value)} placeholder="Check your GCash / bank app" />
            </label>
            <select className={`${input} w-full`} value={method} onChange={(e) => setMethod(e.target.value as 'gcash' | 'bank_transfer')}
              aria-label="Received through">
              <option value="gcash">GCash</option>
              <option value="bank_transfer">Bank transfer</option>
            </select>
            {order && p.status === 'awaiting_payment' && <p className="text-xs">Waiting for the customer’s reference and receipt.</p>}
            <button type="submit" disabled={busy || !received || (!!order && p.status === 'awaiting_payment')} className={`${btn} bg-[#84CC16] text-[#0A1120] w-full`}>Confirm received</button>
          </form>
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void run(() => adminService.rejectManualPayment(p.id, reason)); }}>
            <label className="block text-xs font-semibold">Reject: reason shown to the customer
              <textarea className={`${input} w-full mt-1`} rows={3} required minLength={3} maxLength={500}
                value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. No payment with this reference arrived" />
            </label>
            <button type="submit" disabled={busy || reason.trim().length < 3} className={`${btn} border border-rose-300 text-rose-700 dark:text-rose-300 w-full`}>
              {order ? 'Reject paddle payment' : 'Reject and free the hours'}
            </button>
          </form>
        </div>
      )}

      {p.excess_status === 'to_return' && (
        <form className="flex flex-wrap items-end gap-2 pt-2 border-t border-neutral-100 dark:border-white/5"
          onSubmit={(e) => { e.preventDefault(); void run(() => adminService.markMoneyReturned(p.id, note)); }}>
          <label className="flex-1 min-w-[12rem] text-xs font-semibold">
            Return {formatCurrencyPHP(p.excess_php)} to the customer, then note how
            <input className={`${input} w-full mt-1`} required minLength={3} maxLength={500}
              value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Sent back by GCash, ref 1234" />
          </label>
          <button type="submit" disabled={busy || note.trim().length < 3} className={`${btn} bg-neutral-900 text-white dark:bg-white dark:text-neutral-900`}>
            Mark returned
          </button>
        </form>
      )}
      {error && <AdminNotice tone="error">{error}</AdminNotice>}
    </li>
  );
};

export const AdminPaymentsView: React.FC<{ onRefreshAll: () => void }> = ({ onRefreshAll }) => {
  const [code, setCode] = useState('');
  const [search, setSearch] = useState('');
  const list = useAsync(() => adminService.getManualPayments(search), [search]);

  // New proofs arrive while the desk is open.
  useEffect(() => {
    const timer = window.setInterval(() => list.reload(), 25000);
    return () => window.clearInterval(timer);
  }, [list.reload]);

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="p-5 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-3">
        <h2 className="text-xl font-bold flex items-center gap-2"><QrCode size={20} className="text-[#84CC16]" /> QR payments to verify</h2>
        <p className="text-xs text-neutral-500 dark:text-neutral-400">
          Open your GCash or bank app, find the payment by its reference and the PT- code in the message, and type the amount that actually arrived.
          For active orders and bookings, a short payment requests a top-up. Return any excess to the customer.
        </p>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(code); }}>
          <input className={`${input} flex-1 font-mono uppercase`} value={code} onChange={(e) => setCode(e.target.value)}
            placeholder="Find by payment code, e.g. PT-7K3Q" aria-label="Find by payment code" />
          <button type="submit" className={`${btn} bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 inline-flex items-center gap-1.5`}>
            <Search size={14} /> Find
          </button>
          {search && <button type="button" className={btn} onClick={() => { setCode(''); setSearch(''); }}>Clear</button>}
        </form>
      </div>

      {list.error ? <AdminNotice tone="error" onRetry={list.reload}>{list.error}</AdminNotice>
        : !list.data ? <AdminLoading label="Loading payments…" />
        : list.data.length === 0 ? <AdminEmpty title={search ? 'No payment with that code.' : 'Nothing to verify right now.'} />
        : (
          <ul className="space-y-4">
            {list.data.map((p) => <PaymentCard key={p.id} p={p} onDone={() => { list.reload(); onRefreshAll(); }} />)}
          </ul>
        )}
    </div>
  );
};
