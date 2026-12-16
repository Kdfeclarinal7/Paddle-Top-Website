import React, { useEffect, useState } from 'react';
import { ArrowLeft, Repeat } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { acceptTransfer, previewTransfer, type TransferPreview } from '../../services/bookingService';

const manila = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', ...opts }).format(new Date(iso));
const card = 'p-6 rounded-2xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-[#0E172A] space-y-4';
const primary = 'px-5 py-2.5 rounded-xl bg-[#84CC16] hover:bg-[#A3E635] text-[#0A1120] font-bold text-sm cursor-pointer disabled:opacity-50';

// /pasalo?code=XXXX-XXXX-XXXX-XXXX: the recipient signs in and takes over a booking.
export const PasaloPage: React.FC<{ onNavigateHome: () => void; onNavigateBookings: () => void }> = ({
  onNavigateHome, onNavigateBookings,
}) => {
  const { user, loading, signInWithGoogle } = useAuth();
  const [code, setCode] = useState(() => new URLSearchParams(window.location.search).get('code') ?? '');
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState<string | null>(null);

  const lookUp = async (value: string) => {
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      setPreview(await previewTransfer(value));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not find that transfer code.');
    } finally {
      setBusy(false);
    }
  };

  // Look the code up once signed in (the code survives the Google redirect in the URL).
  useEffect(() => {
    if (user && code) void lookUp(code);
  }, [user?.id]);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      setAccepted((await acceptTransfer(code)).reference_code);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not accept the transfer.');
    } finally {
      setBusy(false);
    }
  };

  const blocked = preview && (preview.status !== 'open' || preview.is_mine || preview.problem);

  return (
    <main className="flex-1 min-h-screen pt-24 sm:pt-28 pb-24">
      <div className="max-w-xl mx-auto px-4 sm:px-6 space-y-8">
        <button type="button" onClick={onNavigateHome}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-white/10 text-xs font-semibold text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white cursor-pointer">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Home
        </button>
        <div className="space-y-2">
          <div className="text-xs font-mono font-bold tracking-widest text-[#4D7C0F] dark:text-[#A3E635] uppercase">Pasalo</div>
          <h1 className="text-3xl font-extrabold tracking-tight font-display flex items-center gap-2">
            <Repeat className="w-7 h-7" /> Take over a booking
          </h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-300">
            A player who can't make it can hand their paid booking to you. Settle any payment between
            yourselves; the venue doesn't refund or move money for a pasalo.
          </p>
        </div>

        {loading ? (
          <p className="text-sm text-neutral-500">Loading…</p>
        ) : !user ? (
          <div className={card}>
            <p className="text-sm text-neutral-600 dark:text-neutral-300">Sign in to see and accept the booking.</p>
            <button type="button" onClick={() => void signInWithGoogle()} className={primary}>Continue with Google</button>
          </div>
        ) : accepted ? (
          <div className={card} role="status">
            <p className="font-display font-bold text-lg">The booking is yours.</p>
            <p className="text-sm text-neutral-600 dark:text-neutral-300">Reference {accepted}. Show it at the front desk.</p>
            <button type="button" onClick={onNavigateBookings} className={primary}>Go to My Bookings</button>
          </div>
        ) : (
          <div className={card}>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void lookUp(code); }}>
              <label htmlFor="pasalo-code" className="sr-only">Transfer code</label>
              <input id="pasalo-code" value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX"
                autoComplete="off"
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-neutral-50 dark:bg-[#070D18] font-mono uppercase" />
              <button type="submit" disabled={busy || !code.trim()} className={primary}>Look up</button>
            </form>

            {preview && (
              <div className="space-y-3">
                <div className="p-4 rounded-xl bg-neutral-50 dark:bg-white/[0.03] border border-neutral-200 dark:border-white/5">
                  <div className="font-display font-bold">
                    {preview.court_name} · {manila(preview.starts_at, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
                  </div>
                  <div className="text-sm font-mono">
                    {manila(preview.starts_at, { hour: 'numeric', minute: '2-digit' })} – {manila(preview.ends_at, { hour: 'numeric', minute: '2-digit' })}
                  </div>
                  <div className="text-xs text-neutral-500 mt-1">From {preview.from_first_name}</div>
                </div>
                {blocked ? (
                  <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
                    {preview.is_mine ? 'This is your own transfer code. Send it to the player taking over.'
                      : preview.status === 'expired' ? 'This transfer code has expired.'
                      : preview.status !== 'open' ? 'This transfer code has already been used or cancelled.'
                      : preview.problem}
                  </p>
                ) : (
                  <button type="button" onClick={() => void accept()} disabled={busy} className={primary}>
                    Accept booking
                  </button>
                )}
              </div>
            )}
            {error && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>}
          </div>
        )}
      </div>
    </main>
  );
};
