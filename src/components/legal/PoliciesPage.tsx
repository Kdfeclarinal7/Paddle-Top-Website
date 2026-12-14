import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { useVenueSettings } from '../../services/venueService';

// Booking policy text is owner-entered (Owner Desk → Settings). The privacy
// notice below is a DRAFT template and must be reviewed by the owner before launch.
export const PoliciesPage: React.FC<{ onNavigateHome: () => void }> = ({ onNavigateHome }) => {
  const venue = useVenueSettings();
  const contact = venue?.venue_email ?? venue?.venue_phone;

  return (
    <main className="flex-1 min-h-screen pt-24 sm:pt-28 pb-24">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 space-y-10">
        <button type="button" onClick={onNavigateHome}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-white/10 text-xs font-semibold text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors cursor-pointer">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Home
        </button>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight font-display text-neutral-900 dark:text-white">Policies & Privacy</h1>

        <section className="space-y-3">
          <h2 className="font-display font-bold text-xl">Booking & cancellation policy</h2>
          {venue?.policy_text ? (
            <p className="text-sm leading-relaxed whitespace-pre-line text-neutral-700 dark:text-neutral-300">{venue.policy_text}</p>
          ) : (
            <p className="text-sm text-neutral-500 dark:text-neutral-400">The venue has not published its booking policy yet.</p>
          )}
          <p className="text-sm text-neutral-700 dark:text-neutral-300">
            Online court bookings are confirmed only after payment is verified by our payment provider.
            Bookings cannot be changed or refunded online; please contact the venue.
          </p>
        </section>

        <section className="space-y-3">
          <div className="inline-block px-2 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-mono font-bold uppercase">
            Draft — pending owner approval
          </div>
          <h2 className="font-display font-bold text-xl">Privacy notice</h2>
          <div className="text-sm leading-relaxed text-neutral-700 dark:text-neutral-300 space-y-3">
            <p>
              We collect only what we need to run your bookings and orders: your Google account name and
              email (when you sign in), the court times you book, and the mobile number you give for paddle pickup.
              Walk-in customers may give a name and phone number at the desk.
            </p>
            <p>
              Payments are processed by PayMongo on its own secure checkout page. We never see or store your
              card number, CVV or e-wallet credentials; we keep only the payment reference, amount and method.
            </p>
            <p>
              Your information is used to manage reservations, pickups and payments, and is not sold or shared
              for marketing. Data is stored with our hosting providers (Supabase, Cloudflare).
            </p>
            <p>
              To request access to or deletion of your information, contact the venue
              {contact ? <> at <strong>{contact}</strong></> : null}.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
};
