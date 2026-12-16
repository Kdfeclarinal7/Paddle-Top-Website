import React, { useEffect, useState } from 'react';
import { Settings2, CircleCheckBig, X, Plus, Trash2 } from 'lucide-react';
import { AdminVenueSettings, RatePeriod } from '../../../types/admin';
import { CourtId } from '../../../types';
import { adminService, formatTimeDisplay, ratesCoverHours, useAsync } from '../../../services/adminService';
import { AdminLoading, AdminNotice } from '../AdminStates';
import { QrAccountsEditor } from '../QrAccountsEditor';

interface AdminSettingsViewProps {
  onRefreshAll: () => void;
}

const inputClass =
  'w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-neutral-50 dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white';
const labelClass = 'block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5';
const hours = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${String(from + i).padStart(2, '0')}:00`);
const num = (v: string) => (v.trim() === '' ? null : Number(v));
const endHours = [...hours(1, 23), '24:00'];
const hourLabel = (h: string) => (h === '24:00' ? 'Midnight (end of day)' : formatTimeDisplay(h));

export const AdminSettingsView: React.FC<AdminSettingsViewProps> = ({ onRefreshAll }) => {
  const loaded = useAsync(() => adminService.getSettings(), []);
  const courts = useAsync(() => adminService.getCourts(), []);
  const [settings, setSettings] = useState<AdminVenueSettings | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (loaded.data) setSettings(loaded.data);
  }, [loaded.data]);

  const toast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3000);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setSaveError(null);
    try {
      await adminService.updateSettings(settings);
      toast('Venue settings saved.');
      loaded.reload();
      onRefreshAll();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleCourtToggle = async (courtId: CourtId, enabled: boolean) => {
    setSaveError(null);
    try {
      await adminService.setCourtEnabled(courtId, enabled);
      toast(enabled ? 'Court enabled for booking.' : 'Court disabled. Existing bookings are kept.');
      courts.reload();
      onRefreshAll();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not update the court.');
    }
  };

  if (loaded.error) return <AdminNotice tone="error" onRetry={loaded.reload}>{loaded.error}</AdminNotice>;
  if (!settings) return <AdminLoading label="Loading settings…" />;

  const set = (patch: Partial<AdminVenueSettings>) => setSettings({ ...settings, ...patch });
  const setPeriod = (i: number, patch: Partial<RatePeriod>) =>
    set({ ratePeriods: settings.ratePeriods.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const missing = [
    !settings.operatingHoursStart && 'operating hours',
    settings.operatingHoursStart && !ratesCoverHours(settings) && 'a court rate for every open hour',
    settings.maxBookingDaysAhead == null && 'booking window',
    settings.minLeadMinutes == null && 'lead time',
    settings.holdDurationMinutes == null && 'hold duration',
  ].filter(Boolean);

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Header */}
      <div className="p-5 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm">
        <div className="flex items-center gap-2">
          <Settings2 size={20} strokeWidth={1.75} className="text-[#84CC16]" />
          <h2 className="text-xl font-bold text-neutral-900 dark:text-white">
            Club Operations & Venue Settings
          </h2>
        </div>
        <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 mt-1">
          Pricing, operating schedule, booking rules, and the contact details shown on the public site.
        </p>
      </div>

      {missing.length > 0 && (
        <AdminNotice tone="warning">
          Online booking stays closed until these are set: {missing.join(', ')}.
        </AdminNotice>
      )}
      {settings.paddleOrderHoldHours == null && (
        <AdminNotice tone="info">
          Online paddle reservations stay closed until you set the paddle pickup window.
        </AdminNotice>
      )}
      {saveError && <AdminNotice tone="error">{saveError}</AdminNotice>}

      {toastMsg && (
        <div role="status" className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/40 text-emerald-800 dark:text-emerald-300 text-xs font-semibold flex items-center justify-between shadow-sm">
          <span className="flex items-center gap-1.5">
            <CircleCheckBig size={16} strokeWidth={1.75} className="text-emerald-600 dark:text-emerald-400" />
            <span>{toastMsg}</span>
          </span>
          <button type="button" aria-label="Dismiss" onClick={() => setToastMsg(null)} className="text-emerald-500 hover:text-emerald-700">
            <X size={14} strokeWidth={2} />
          </button>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        {/* Section 1: Pricing & Holds */}
        <div className="p-6 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 dark:text-white">
            Court Rates & Online Holds
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="set-rate" className={labelClass}>Default Hourly Rate (PHP)</label>
              <div className="relative">
                <span className="absolute left-3.5 top-2.5 text-sm font-mono text-neutral-400">₱</span>
                <input
                  id="set-rate"
                  type="number"
                  min={0}
                  step="0.01"
                  placeholder="Not set"
                  value={settings.courtHourlyRatePHP ?? ''}
                  onChange={(e) => set({ courtHourlyRatePHP: num(e.target.value) })}
                  className={`${inputClass} pl-8 font-mono font-bold`}
                />
              </div>
              <p className="text-[11px] text-neutral-400 mt-1">
                Used only when no time-of-day rates are set below. Existing bookings keep their price.
              </p>
            </div>
            <div>
              <label htmlFor="set-hold" className={labelClass}>Checkout Hold Duration</label>
              <div className="flex items-center gap-2">
                <input
                  id="set-hold"
                  type="number"
                  min={1}
                  max={120}
                  placeholder="Not set"
                  value={settings.holdDurationMinutes ?? ''}
                  onChange={(e) => set({ holdDurationMinutes: num(e.target.value) })}
                  className={`${inputClass} font-mono font-bold`}
                />
                <span className="text-xs text-neutral-500 shrink-0">minutes</span>
              </div>
              <p className="text-[11px] text-neutral-400 mt-1">
                How long a slot is reserved while the customer pays online.
              </p>
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className={labelClass}>Rates by Time of Day</legend>
            <p className="text-[11px] text-neutral-400">
              Each hour is charged by the rate for the time it starts (a 3–5 PM booking at ₱200 until 4 PM and ₱300 after is ₱500).
              Together the rates must cover every open hour, or online booking stays closed.
            </p>
            {settings.ratePeriods.map((p, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 items-center">
                <select aria-label={`Rate ${i + 1} from`} value={p.startTime} onChange={(e) => setPeriod(i, { startTime: e.target.value })} className={inputClass}>
                  {hours(0, 23).map((h) => <option key={h} value={h}>{formatTimeDisplay(h)}</option>)}
                </select>
                <select aria-label={`Rate ${i + 1} until`} value={p.endTime} onChange={(e) => setPeriod(i, { endTime: e.target.value })} className={inputClass}>
                  {endHours.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </select>
                <input aria-label={`Rate ${i + 1} per hour (PHP)`} type="number" min={0} step="0.01" placeholder="₱ / hour"
                  value={p.ratePHP ?? ''} onChange={(e) => setPeriod(i, { ratePHP: num(e.target.value) })}
                  className={`${inputClass} font-mono font-bold`} />
                <button type="button" aria-label={`Remove rate ${i + 1}`} onClick={() => set({ ratePeriods: settings.ratePeriods.filter((_, j) => j !== i) })}
                  className="p-2 rounded-lg text-neutral-400 hover:text-red-500">
                  <Trash2 size={16} />
                </button>
              </div>
            ))}
            <button type="button"
              onClick={() => set({ ratePeriods: [...settings.ratePeriods, {
                startTime: settings.ratePeriods.at(-1)?.endTime.replace('24:00', '23:00') ?? settings.operatingHoursStart ?? '08:00',
                endTime: settings.operatingHoursEnd ?? '24:00', ratePHP: null }] })}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#3F6212] dark:text-[#A3E635]">
              <Plus size={14} /> Add a rate period
            </button>
          </fieldset>
        </div>

        {/* Section 2: Operating Schedule */}
        <div className="p-6 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 dark:text-white">
            Daily Operating Hours & Booking Rules
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="set-open" className={labelClass}>Opening Time</label>
              <select
                id="set-open"
                value={settings.operatingHoursStart ?? ''}
                onChange={(e) => set({ operatingHoursStart: e.target.value || null })}
                className={inputClass}
              >
                <option value="">Not set</option>
                {hours(0, 22).map((h) => <option key={h} value={h}>{formatTimeDisplay(h)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="set-close" className={labelClass}>Closing Time</label>
              <select
                id="set-close"
                value={settings.operatingHoursEnd ?? ''}
                onChange={(e) => set({ operatingHoursEnd: e.target.value || null })}
                className={inputClass}
              >
                <option value="">Not set</option>
                {hours(1, 23).map((h) => <option key={h} value={h}>{formatTimeDisplay(h)}</option>)}
                <option value="24:00">Midnight (end of day)</option>
              </select>
              <p className="text-[11px] text-neutral-400 mt-1">The last booking ends at closing time. Midnight means the 11 PM hour is the last one; hours can't run past midnight.</p>
            </div>
            <div>
              <label htmlFor="set-window" className={labelClass}>Advance Booking Window</label>
              <div className="flex items-center gap-2">
                <input
                  id="set-window"
                  type="number"
                  min={1}
                  max={365}
                  placeholder="Not set"
                  value={settings.maxBookingDaysAhead ?? ''}
                  onChange={(e) => set({ maxBookingDaysAhead: num(e.target.value) })}
                  className={`${inputClass} font-mono font-bold`}
                />
                <span className="text-xs text-neutral-500 shrink-0">days</span>
              </div>
            </div>
            <div>
              <label htmlFor="set-lead" className={labelClass}>Minimum Lead Time</label>
              <div className="flex items-center gap-2">
                <input
                  id="set-lead"
                  type="number"
                  min={0}
                  max={10080}
                  placeholder="Not set"
                  value={settings.minLeadMinutes ?? ''}
                  onChange={(e) => set({ minLeadMinutes: num(e.target.value) })}
                  className={`${inputClass} font-mono font-bold`}
                />
                <span className="text-xs text-neutral-500 shrink-0">minutes</span>
              </div>
              <p className="text-[11px] text-neutral-400 mt-1">How far ahead of start time online bookings close.</p>
            </div>
            <div>
              <label htmlFor="set-paddle-hold" className={labelClass}>Paddle Pickup Window</label>
              <div className="flex items-center gap-2">
                <input
                  id="set-paddle-hold"
                  type="number"
                  min={1}
                  max={336}
                  placeholder="Not set"
                  value={settings.paddleOrderHoldHours ?? ''}
                  onChange={(e) => set({ paddleOrderHoldHours: num(e.target.value) })}
                  className={`${inputClass} font-mono font-bold`}
                />
                <span className="text-xs text-neutral-500 shrink-0">hours</span>
              </div>
              <p className="text-[11px] text-neutral-400 mt-1">Unpaid online paddle orders not picked up in time are cancelled and their stock returns to the shop.</p>
            </div>
            <div>
              <label htmlFor="set-pasalo" className={labelClass}>Pasalo Cutoff</label>
              <div className="flex items-center gap-2">
                <input
                  id="set-pasalo"
                  type="number"
                  min={0}
                  max={1440}
                  required
                  value={settings.pasaloCutoffMinutes}
                  onChange={(e) => set({ pasaloCutoffMinutes: Number(e.target.value) })}
                  className={`${inputClass} font-mono font-bold`}
                />
                <span className="text-xs text-neutral-500 shrink-0">minutes</span>
              </div>
              <p className="text-[11px] text-neutral-400 mt-1">Players can hand a paid booking to someone else (pasalo) until this long before it starts.</p>
            </div>
          </div>
        </div>

        {/* Section 3: Venue Information & Policy */}
        <div className="p-6 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 dark:text-white">
            Public Venue Details
          </h3>
          <p className="text-xs text-neutral-500 dark:text-neutral-400 -mt-2">
            Shown on the website only when filled in. Leave blank anything not yet confirmed.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="set-name" className={labelClass}>Venue Name</label>
              <input id="set-name" type="text" maxLength={120} value={settings.venueName}
                onChange={(e) => set({ venueName: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label htmlFor="set-phone" className={labelClass}>Contact Phone</label>
              <input id="set-phone" type="tel" maxLength={40} value={settings.venuePhone}
                onChange={(e) => set({ venuePhone: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label htmlFor="set-email" className={labelClass}>Contact Email</label>
              <input id="set-email" type="email" maxLength={254} value={settings.venueEmail}
                onChange={(e) => set({ venueEmail: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label htmlFor="set-address" className={labelClass}>Address</label>
              <input id="set-address" type="text" maxLength={300} value={settings.venueAddress}
                onChange={(e) => set({ venueAddress: e.target.value })} className={inputClass} />
            </div>
          </div>
          <div>
            <label htmlFor="set-policy" className={labelClass}>Booking, Rain & Refund Policy</label>
            <textarea id="set-policy" rows={5} maxLength={5000} value={settings.policyText}
              onChange={(e) => set({ policyText: e.target.value })} className={inputClass} />
            <p className="text-[11px] text-neutral-400 mt-1">
              Published on the Policies page; customers must accept it before paying by QR. Say plainly that cancellations,
              no-shows and late arrivals are not refunded, that pasalo (handing the booking to another player) is allowed
              until the cutoff, what happens if the venue has to cancel (rebook, or refund if rebooking isn't possible),
              that payments which don't produce a booking are returned, and whether rescheduling is allowed.
              Have it reviewed before going live.
            </p>
          </div>
        </div>

        {/* Section 4: Online payment */}
        <div className="p-6 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 dark:text-white">Online Payment</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="set-pay-mode" className={labelClass}>Customers pay by</label>
              <select id="set-pay-mode" value={settings.paymentMode} className={inputClass}
                onChange={(e) => set({ paymentMode: e.target.value as AdminVenueSettings['paymentMode'] })}>
                <option value="manual_qr">QR code (you verify each payment)</option>
                <option value="paymongo">PayMongo checkout</option>
                <option value="off">Off (no online payment)</option>
              </select>
            </div>
            <div>
              <label htmlFor="set-pay-window" className={labelClass}>Time to pay</label>
              <div className="flex items-center gap-2">
                <input id="set-pay-window" type="number" min={5} max={120} required value={settings.manualPaymentWindowMinutes}
                  onChange={(e) => set({ manualPaymentWindowMinutes: Number(e.target.value) })} className={`${inputClass} font-mono font-bold`} />
                <span className="text-xs text-neutral-500 shrink-0">minutes</span>
              </div>
              <p className="text-[11px] text-neutral-400 mt-1">QR mode: how long the hours stay held after the QR code is shown.</p>
            </div>
            <div>
              <label htmlFor="set-verify-window" className={labelClass}>Time to verify</label>
              <div className="flex items-center gap-2">
                <input id="set-verify-window" type="number" min={10} max={1440} required value={settings.manualVerifyWindowMinutes}
                  onChange={(e) => set({ manualVerifyWindowMinutes: Number(e.target.value) })} className={`${inputClass} font-mono font-bold`} />
                <span className="text-xs text-neutral-500 shrink-0">minutes</span>
              </div>
              <p className="text-[11px] text-neutral-400 mt-1">How long the hours stay held after the customer sends proof (never past the start time).</p>
            </div>
          </div>
          <p className="text-[11px] text-neutral-400">
            QR mode needs at least one QR account below and a booking policy above. Payments you have not verified never become bookings.
          </p>
        </div>

        <div className="flex justify-end pt-2">
          <button
            type="submit"
            disabled={saving}
            className="px-6 py-2.5 rounded-xl bg-[#84CC16] hover:bg-[#65A30D] disabled:opacity-60 text-neutral-950 font-bold text-sm shadow-md transition-all active:scale-[0.98]"
          >
            {saving ? 'Saving…' : 'Save Venue Configuration'}
          </button>
        </div>
      </form>

      {/* QR accounts: saved one by one, separately from the form above */}
      <div className="p-6 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-4">
        <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 dark:text-white">QR Payment Accounts</h3>
        <p className="text-xs text-neutral-500 dark:text-neutral-400 -mt-2">
          Upload the QR code from your GCash or bank app. Replace it any time; customers always see the latest image.
        </p>
        <QrAccountsEditor />
      </div>

      {/* Courts */}
      <div className="p-6 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm space-y-4">
        <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 dark:text-white">Courts</h3>
        <p className="text-xs text-neutral-500 dark:text-neutral-400 -mt-2">
          A disabled court is hidden from online booking and walk-ins. Use Closures for temporary downtime.
        </p>
        {courts.error && <AdminNotice tone="error" onRetry={courts.reload}>{courts.error}</AdminNotice>}
        <ul className="divide-y divide-neutral-100 dark:divide-white/5">
          {(courts.data ?? []).map((c) => (
            <li key={c.id} className="py-2.5 flex items-center justify-between text-sm">
              <span className="font-semibold text-neutral-900 dark:text-white">{c.name}</span>
              <label className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={c.enabled}
                  onChange={(e) => handleCourtToggle(c.id, e.target.checked)}
                  className="rounded text-[#84CC16] focus:ring-[#84CC16]"
                />
                {c.enabled ? 'Enabled' : 'Disabled'}
              </label>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
