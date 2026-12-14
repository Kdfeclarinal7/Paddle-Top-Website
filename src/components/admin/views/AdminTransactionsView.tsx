import React, { useState, useMemo } from 'react';
import { ReceiptText, Search } from 'lucide-react';
import { AdminPaymentMethod, AdminTransaction } from '../../../types/admin';
import { adminService, formatCurrencyPHP, getRelativeDateString, getTodayDateString, paymentMethodLabel, PAYMENT_METHOD_LABELS, useAsync } from '../../../services/adminService';
import { AdminLoading, AdminNotice } from '../AdminStates';

const DESK_METHODS: AdminPaymentMethod[] = ['cash', 'gcash', 'card', 'bank_transfer', 'other'];
const RECON_LABEL: Record<string, string> = {
  amount_mismatch: 'Paid amount differs from the booking total',
  slot_unavailable: 'Payment arrived after the hold expired and the slot was taken',
  booking_time_passed: 'Payment arrived after the booking time had passed',
  court_closed: 'Court was closed or disabled for that time when the payment arrived',
};

interface AdminTransactionsViewProps {
  onRefreshAll: () => void;
}

export const AdminTransactionsView: React.FC<AdminTransactionsViewProps> = ({ onRefreshAll }) => {
  const [fromDate, setFromDate] = useState(() => getRelativeDateString(-30));
  const [toDate, setToDate] = useState(getTodayDateString);
  const { data, loading, error, reload } = useAsync(() => adminService.getTransactions(fromDate, toDate), [fromDate, toDate]);
  const recon = useAsync(() => adminService.getReconciliationItems(), []);
  const transactions = data ?? [];
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [payMethod, setPayMethod] = useState<AdminPaymentMethod>('cash');
  const [resolveNotes, setResolveNotes] = useState<Record<string, string>>({});

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      reload();
      recon.reload();
      onRefreshAll();
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedTxn, setSelectedTxn] = useState<AdminTransaction | null>(null);

  // Filtered
  const filtered = useMemo(() => {
    return transactions.filter((t) => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchCode = t.transactionCode.toLowerCase().includes(q);
        const matchName = t.customerName.toLowerCase().includes(q);
        const matchDesc = t.description.toLowerCase().includes(q);
        if (!matchCode && !matchName && !matchDesc) return false;
      }

      if (typeFilter !== 'all' && t.type !== typeFilter) return false;
      if (statusFilter !== 'all' && t.paymentStatus !== statusFilter) return false;

      return true;
    });
  }, [transactions, searchQuery, typeFilter, statusFilter]);

  // Aggregate sums
  const totalAmount = filtered
    .filter(t => t.paymentStatus === 'paid')
    .reduce((sum, t) => sum + t.amountPHP, 0);

  const onlineAmount = filtered
    .filter(t => t.paymentStatus === 'paid' && t.paymentMethod?.startsWith('paymongo'))
    .reduce((sum, t) => sum + t.amountPHP, 0);

  const pendingAmount = filtered
    .filter(t => t.paymentStatus === 'pending')
    .reduce((sum, t) => sum + t.amountPHP, 0);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="p-5 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm">
        <div className="flex items-center gap-2">
          <ReceiptText size={20} strokeWidth={1.75} className="text-[#84CC16]" />
          <h2 className="text-xl font-bold text-neutral-900 dark:text-white">
            Financial Ledger & Transactions
          </h2>
        </div>
        <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 mt-1">
          Court bookings, walk-ins, extensions, and paddle sales recorded by the system (Asia/Manila dates)
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-neutral-600 dark:text-neutral-400">
          <label htmlFor="tx-from">From</label>
          <input id="tx-from" type="date" value={fromDate} max={toDate} onChange={(e) => e.target.value && setFromDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-neutral-900 dark:text-white" />
          <label htmlFor="tx-to">to</label>
          <input id="tx-to" type="date" value={toDate} min={fromDate} onChange={(e) => e.target.value && setToDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-neutral-900 dark:text-white" />
        </div>
      </div>

      {error && <AdminNotice tone="error" onRetry={reload}>{error}</AdminNotice>}
      {actionError && <AdminNotice tone="error">{actionError}</AdminNotice>}
      {recon.error && <AdminNotice tone="error" onRetry={recon.reload}>{recon.error}</AdminNotice>}

      {/* Payments needing owner review */}
      {(recon.data?.length ?? 0) > 0 && (
        <div className="p-5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700/50 space-y-3">
          <h3 className="text-sm font-bold text-amber-900 dark:text-amber-200">
            Online payments needing review ({recon.data!.length})
          </h3>
          <p className="text-xs text-amber-800 dark:text-amber-300">
            These customers paid through PayMongo but no booking could be confirmed automatically. Contact the customer,
            then arrange a manual booking or a refund from the PayMongo dashboard, and record what you did below.
          </p>
          {recon.data!.map((c) => (
            <div key={c.id} className="p-3 rounded-xl bg-white dark:bg-[#0A1220] border border-amber-200 dark:border-amber-800/40 text-xs space-y-2">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-semibold text-neutral-900 dark:text-white">{RECON_LABEL[c.reconciliation_reason] ?? c.reconciliation_reason}</span>
                <span className="font-mono font-bold">{formatCurrencyPHP(Number(c.paid_amount_php ?? c.amount_php))}</span>
              </div>
              <div className="text-neutral-500 dark:text-neutral-400">
                {c.booking_holds ? `${c.booking_holds.court_id} · ${new Date(c.booking_holds.starts_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}` : ''}
                {c.provider_payment_id ? ` · PayMongo ${c.provider_payment_id}` : ''} · {paymentMethodLabel(c.payment_method)}
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  aria-label="Resolution note"
                  placeholder="What was done (e.g. refunded in PayMongo, rebooked as PT-…)"
                  value={resolveNotes[c.id] ?? ''}
                  onChange={(e) => setResolveNotes({ ...resolveNotes, [c.id]: e.target.value })}
                  className="flex-1 px-2.5 py-1.5 rounded-lg border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-neutral-900 dark:text-white"
                />
                <button
                  type="button"
                  disabled={busy || !(resolveNotes[c.id] ?? '').trim()}
                  onClick={() => run(() => adminService.resolveReconciliation(c.id, resolveNotes[c.id].trim()))}
                  className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white font-bold"
                >
                  Mark Resolved
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
            Paid Total
          </span>
          <div className="text-2xl font-mono font-extrabold text-[#65A30D] dark:text-[#A3E635]">
            {formatCurrencyPHP(totalAmount)}
          </div>
          <span className="text-xs text-neutral-500 font-medium">
            {filtered.length} transaction{filtered.length === 1 ? '' : 's'} shown
          </span>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
            Paid Online (PayMongo)
          </span>
          <div className="text-2xl font-mono font-extrabold text-blue-600 dark:text-blue-400">
            {formatCurrencyPHP(onlineAmount)}
          </div>
          <span className="text-xs text-neutral-500 font-medium">
            Card, GCash and QR Ph via checkout
          </span>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-1">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400">
            Pending Collection
          </span>
          <div className="text-2xl font-mono font-extrabold text-amber-600 dark:text-amber-400">
            {formatCurrencyPHP(pendingAmount)}
          </div>
          <span className="text-xs text-neutral-500 font-medium">
            Not included in paid total
          </span>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="p-4 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 space-y-3">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search size={14} strokeWidth={1.75} className="absolute left-3 top-2.5 text-neutral-400" />
            <input
              type="text"
              placeholder="Search by code, customer, or item..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-neutral-200 dark:border-white/10 bg-neutral-50 dark:bg-white/[0.02] text-xs text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#84CC16]"
            />
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-[#0A1220] text-xs font-medium text-neutral-700 dark:text-neutral-300"
            >
              <option value="all">All Types</option>
              <option value="court_booking">Online Court Booking</option>
              <option value="walk_in">Walk-In Court Session</option>
              <option value="court_extension">Session Extension</option>
              <option value="paddle_sale">Paddle Order</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-[#0A1220] text-xs font-medium text-neutral-700 dark:text-neutral-300"
            >
              <option value="all">All Status</option>
              <option value="paid">Paid</option>
              <option value="pending">Pending</option>
              <option value="failed">Voided</option>
              <option value="refunded">Refunded</option>
            </select>
          </div>
        </div>
      </div>

      {/* Transactions Table */}
      <div className="bg-white dark:bg-[#0A1220] rounded-2xl border border-neutral-200 dark:border-white/5 overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-neutral-200 dark:border-white/5 bg-neutral-50 dark:bg-white/[0.02] text-neutral-500 dark:text-neutral-400 font-semibold uppercase tracking-wider">
                <th className="py-3.5 px-4">Txn Code</th>
                <th className="py-3.5 px-4">Date & Time</th>
                <th className="py-3.5 px-4">Type</th>
                <th className="py-3.5 px-4">Description</th>
                <th className="py-3.5 px-4">Customer</th>
                <th className="py-3.5 px-4">Method</th>
                <th className="py-3.5 px-4 font-mono">Amount</th>
                <th className="py-3.5 px-4 text-right">Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100 dark:divide-white/5">
              {loading && !data && (
                <tr><td colSpan={8}><AdminLoading label="Loading transactions…" /></td></tr>
              )}
              {data && filtered.length === 0 && (
                <tr><td colSpan={8} className="py-10 text-center text-neutral-500 dark:text-neutral-400">No transactions in this range.</td></tr>
              )}
              {filtered.map((t) => (
                <tr key={t.id} className="hover:bg-neutral-50/70 dark:hover:bg-white/[0.02] transition-colors">
                  <td className="py-3.5 px-4 font-mono font-bold text-neutral-900 dark:text-white">
                    {t.transactionCode}
                  </td>
                  <td className="py-3.5 px-4 text-neutral-500 dark:text-neutral-400 font-mono text-[11px]">
                    {new Date(t.timestamp).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td className="py-3.5 px-4">
                    <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-neutral-100 dark:bg-white/5 text-neutral-700 dark:text-neutral-300">
                      {t.typeLabel}
                    </span>
                  </td>
                  <td className="py-3.5 px-4 font-medium text-neutral-800 dark:text-neutral-200">
                    {t.description}
                  </td>
                  <td className="py-3.5 px-4">
                    <div className="font-semibold text-neutral-900 dark:text-white">
                      {t.customerName}
                    </div>
                  </td>
                  <td className="py-3.5 px-4 font-mono text-[11px] text-neutral-500">
                    {t.paymentStatus === 'paid' ? paymentMethodLabel(t.paymentMethod) : (
                      <span className="text-amber-600 dark:text-amber-400 font-semibold">{t.paymentStatus === 'failed' ? 'voided' : t.paymentStatus}</span>
                    )}
                  </td>
                  <td className="py-3.5 px-4 font-mono font-bold text-[#65A30D] dark:text-[#A3E635]">
                    {formatCurrencyPHP(t.amountPHP)}
                  </td>
                  <td className="py-3.5 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => setSelectedTxn(t)}
                      className="px-2.5 py-1 rounded-lg border border-neutral-200 dark:border-white/10 hover:border-neutral-400 text-xs font-semibold text-neutral-700 dark:text-neutral-300"
                    >
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Receipt Modal */}
      {selectedTxn && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
          <div className="relative w-full max-w-sm bg-white dark:bg-[#0B1528] rounded-2xl border border-neutral-200 dark:border-white/10 shadow-2xl p-6 space-y-4">
            <div className="text-center pb-3 border-b border-neutral-200 dark:border-white/5">
              <span className="text-xs font-mono font-bold tracking-widest text-[#84CC16] uppercase">
                TRANSACTION RECORD
              </span>
              <h3 className="text-lg font-mono font-extrabold text-neutral-900 dark:text-white mt-1">
                {selectedTxn.transactionCode}
              </h3>
              <p className="text-xs text-neutral-400 font-mono">
                {new Date(selectedTxn.timestamp).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}
              </p>
              <p className="text-[10px] text-neutral-400 mt-1">Internal record — not an official receipt</p>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-neutral-400">Customer:</span>
                <span className="font-semibold text-neutral-900 dark:text-white">{selectedTxn.customerName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-400">Item / Service:</span>
                <span className="font-semibold text-neutral-900 dark:text-white text-right max-w-[200px] truncate">{selectedTxn.description}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-400">Payment Channel:</span>
                <span className="font-mono text-neutral-900 dark:text-white">{paymentMethodLabel(selectedTxn.paymentMethod)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-neutral-400">Payment Status:</span>
                <span className="font-bold text-emerald-600 dark:text-emerald-400 uppercase">{selectedTxn.paymentStatus}</span>
              </div>
              {selectedTxn.paymentStatus === 'pending' && (
                <div className="flex items-center gap-2 pt-2">
                  <select
                    aria-label="Payment method received"
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as AdminPaymentMethod)}
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-neutral-900 dark:text-white"
                  >
                    {DESK_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
                  </select>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => { if (await run(() => adminService.markTransactionPaid(selectedTxn.id, payMethod))) setSelectedTxn(null); }}
                    className="px-3 py-1.5 rounded-lg bg-[#84CC16] hover:bg-[#65A30D] disabled:opacity-50 text-neutral-950 font-bold"
                  >
                    Mark Paid
                  </button>
                </div>
              )}
              {selectedTxn.relatedReference && (
                <div className="flex justify-between">
                  <span className="text-neutral-400">Ref Code:</span>
                  <span className="font-mono text-neutral-900 dark:text-white">{selectedTxn.relatedReference}</span>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-neutral-200 dark:border-white/5 flex items-center justify-between">
              <span className="text-sm font-bold text-neutral-900 dark:text-white">Total Amount</span>
              <span className="text-xl font-mono font-extrabold text-[#65A30D] dark:text-[#A3E635]">
                {formatCurrencyPHP(selectedTxn.amountPHP)}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setSelectedTxn(null)}
              className="w-full py-2.5 rounded-xl bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 font-bold text-xs"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
