import React, { useEffect, useState } from 'react';
import { UserPlus, TriangleAlert, X } from 'lucide-react';
import { CourtId } from '../../../types';
import { AdminPaymentMethod } from '../../../types/admin';
import { adminService, formatCurrencyPHP, formatTimeDisplay, getTodayDateString, PAYMENT_METHOD_LABELS } from '../../../services/adminService';
import { unavailableReason, walkInDurations, type WalkInSlot } from '../../../services/walkInHours';

interface WalkInModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  initialCourtId?: CourtId;
}

export const WalkInModal: React.FC<WalkInModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  initialCourtId = 'court-1'
}) => {
  const [courtId, setCourtId] = useState<CourtId>(initialCourtId);
  const [hours, setHours] = useState<number>(1);
  const [customerName, setCustomerName] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<AdminPaymentMethod | null>('cash');
  const [notes, setNotes] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [date, setDate] = useState(getTodayDateString);
  const [startTime, setStartTime] = useState('');
  const [slots, setSlots] = useState<WalkInSlot[]>([]);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    setSlots([]);
    setLoading(true);
    setRevision(n => n + 1);
  };
  const resetSchedule = () => {
    setErrorMsg(null);
    setStartTime('');
    setHours(1);
    refresh();
  };

  useEffect(() => {
    if (!isOpen || !date) return;
    let stale = false;
    adminService.walkInSlots(courtId, date).then(rows => {
      if (stale) return;
      setSlots(rows);
      setStartTime(previous => previous || rows.find(row => !unavailableReason(row))?.time || '');
    }).catch(err => {
      if (!stale) setErrorMsg(err instanceof Error ? err.message : 'Unable to check availability.');
    }).finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [courtId, date, revision, isOpen]);

  if (!isOpen) return null;
  const durations = walkInDurations(slots, startTime);
  const totalAmount = durations.find(d => d.hours === hours)?.total ?? null;
  const next = slots[slots.findIndex(s => s.time === startTime) + durations.length];
  const hasOpen = slots.some(s => !unavailableReason(s));
  const endLabel = (time: string) => time === '24:00' ? 'Midnight' : formatTimeDisplay(time);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!customerName.trim()) {
      setErrorMsg('Please enter player or team leader name.');
      return;
    }
    if (saving || loading) return;
    if (!startTime || totalAmount == null) {
      setErrorMsg('Select an available time range.');
      return;
    }

    setSaving(true);
    try {
      await adminService.addWalkIn({
        courtId,
        date,
        hours,
        startTime,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        paymentMethod,
        notes: notes.trim()
      });
      onSuccess();
      onClose();
    } catch (err) {
      refresh();
      setErrorMsg(err instanceof Error ? err.message : 'Failed to register walk-in.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 bg-black/70 backdrop-blur-sm overflow-y-auto">
      <div className="relative self-center-safe w-full max-w-lg bg-white dark:bg-[#0B1528] rounded-2xl border border-neutral-200 dark:border-white/10 shadow-2xl overflow-hidden my-8">
        {/* Header */}
        <div className="px-6 py-5 border-b border-neutral-200 dark:border-white/10 flex items-center justify-between bg-neutral-50/50 dark:bg-white/[0.02]">
          <div>
            <div className="flex items-center gap-2">
              <UserPlus size={18} strokeWidth={1.75} className="text-[#84CC16]" />
              <h3 className="text-lg font-bold text-neutral-900 dark:text-white">
                Register Court Walk-In
              </h3>
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              Instant player check-in & counter payment collection
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-600 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 text-xs flex items-start gap-2.5">
              <TriangleAlert size={16} strokeWidth={1.75} className="text-red-500 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Court Selection */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-2">
              Select Court
            </label>
            <div className="grid grid-cols-4 gap-2">
              {(['court-1', 'court-2', 'court-3', 'court-4'] as CourtId[]).map((cId, idx) => {
                const isSelected = courtId === cId;
                return (
                  <button
                    type="button"
                    key={cId}
                    disabled={saving}
                    onClick={() => { setCourtId(cId); resetSchedule(); }}
                    className={`py-2.5 px-3 rounded-xl border text-sm font-semibold transition-all ${
                      isSelected
                        ? 'bg-[#84CC16]/10 border-[#84CC16] text-[#65A30D] dark:text-[#A3E635] shadow-sm'
                        : 'border-neutral-200 dark:border-white/10 text-neutral-700 dark:text-neutral-300 hover:border-neutral-300 dark:hover:border-white/20'
                    }`}
                  >
                    Court {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Date, Time & Duration */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="walkin-date" className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-2">
                Date
              </label>
              <input
                id="walkin-date"
                type="date"
                value={date}
                min={getTodayDateString()}
                required disabled={saving}
                onChange={(e) => { setDate(e.target.value); resetSchedule(); }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#84CC16]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-2">
                Start Time
              </label>
              <select
                aria-label="Start time"
                value={startTime}
                disabled={saving || loading || !hasOpen}
                onChange={(e) => { setStartTime(e.target.value); setHours(1); setErrorMsg(null); }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#84CC16]"
              >
                {!startTime && <option value="">{!date ? 'Choose date' : loading ? 'Checking…' : 'No openings'}</option>}
                {slots.map(slot => (
                  <option key={slot.time} value={slot.time} disabled={!!unavailableReason(slot)}>
                    {formatTimeDisplay(slot.time)}{unavailableReason(slot) && ' · ' + unavailableReason(slot)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="walkin-duration" className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-2">
                Duration
              </label>
              <select id="walkin-duration" value={totalAmount == null ? '' : hours}
                disabled={saving || loading || !durations.length}
                onChange={e => { setHours(Number(e.target.value)); setErrorMsg(null); }}
                className="w-full rounded-xl border border-neutral-300 bg-white px-2 py-2.5 text-sm text-neutral-900 dark:border-white/10 dark:bg-[#070D18] dark:text-white">
                {totalAmount == null && <option value="">Select duration</option>}
                {durations.map(d => (
                  <option key={d.hours} value={d.hours}>{d.hours} hr{d.hours !== 1 ? 's' : ''} · {endLabel(d.end)}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2 flex items-center justify-between gap-3 text-xs text-neutral-600 dark:text-neutral-300">
              <span role="status">
                {!date ? 'Choose a date.' : loading ? 'Checking court availability…'
                  : !hasOpen ? 'No available hours for this court and date.'
                  : !durations.length ? 'That start time is unavailable. Choose another.'
                  : totalAmount == null ? 'Availability changed. Choose a new duration.'
                  : next ? `${unavailableReason(next)} at ${endLabel(next.time)} · Up to ${durations.length} hr${durations.length === 1 ? '' : 's'}`
                  : `Open until closing at ${endLabel(durations[durations.length - 1].end)}`}
              </span>
              <button type="button" disabled={saving || loading || !date} className="shrink-0 font-semibold underline disabled:opacity-50"
                onClick={() => { setErrorMsg(null); refresh(); }}>Refresh</button>
            </div>
          </div>

          {/* Player Name & Contact */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                Primary Player Name *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Marco Valenzuela"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#84CC16]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                Contact Number (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. 0917-123-4567"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white placeholder:text-neutral-400 focus:outline-none focus:ring-2 focus:ring-[#84CC16]"
              />
            </div>
          </div>

          {/* Payment Method */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                Payment Received
              </label>
              <span className="text-[10px] text-neutral-400">Desk record only</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[
                ...(['cash', 'gcash', 'card', 'bank_transfer', 'other'] as AdminPaymentMethod[]).map((id) => ({ id, label: PAYMENT_METHOD_LABELS[id] })),
                { id: null, label: 'Not yet paid' }
              ].map((p) => {
                const isSelected = paymentMethod === p.id;
                return (
                  <button
                    type="button"
                    key={p.id ?? 'unpaid'}
                    aria-pressed={isSelected}
                    onClick={() => setPaymentMethod(p.id)}
                    className={`py-2 px-2 rounded-xl border text-xs font-medium text-center transition-all ${
                      isSelected
                        ? 'border-[#84CC16] bg-[#84CC16]/10 text-neutral-900 dark:text-white font-semibold'
                        : 'border-neutral-200 dark:border-white/10 text-neutral-600 dark:text-neutral-400 hover:border-neutral-300 dark:hover:border-white/20'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Total & Summary Box */}
          <div className="p-4 rounded-xl bg-neutral-100 dark:bg-white/[0.03] border border-neutral-200 dark:border-white/5 flex items-center justify-between">
            <div>
              <span className="text-xs text-neutral-500 dark:text-neutral-400 block">{paymentMethod ? 'Total Collected' : 'Total Due'}</span>
              <span className="text-xs font-mono text-neutral-600 dark:text-neutral-300">
                {totalAmount == null ? 'Choose available hours' : `${hours} hour${hours > 1 ? 's' : ''} · ${formatTimeDisplay(startTime)} – ${endLabel(durations[hours - 1].end)}`}
              </span>
            </div>
            <div className="text-right">
              <span className="text-xl font-mono font-extrabold text-[#65A30D] dark:text-[#A3E635]">
                {totalAmount == null ? '—' : formatCurrencyPHP(totalAmount)}
              </span>
            </div>
          </div>

          {/* Actions */}
          <div className="pt-2 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl text-sm font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || loading || totalAmount == null}
              className="disabled:opacity-60 px-6 py-2.5 rounded-xl bg-[#84CC16] hover:bg-[#65A30D] text-neutral-950 font-bold text-sm shadow-md transition-all active:scale-[0.98]"
            >
              {saving ? 'Saving…' : 'Confirm Walk-In'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
