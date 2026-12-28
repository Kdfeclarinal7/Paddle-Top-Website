import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import type { CourtId } from '../../types';
import type { BookingDraft, BookingSummary, CourtSelections, CourtSchedule } from '../../types/booking';
import {
  fetchCourtAvailability,
  summarizePrice,
  computeConsecutiveWindow,
  handleHourlySlotToggle,
  parseTimeToMinutes,
  createBookingHold,
  getActiveBookingHold,
  releaseBookingHold,
  startCheckout,
  getCheckoutStatus,
  cancelCheckout,
  getHoldCheckout,
  fetchPaymentOptions,
  fetchMyManualPayments,
  cancelManualPayment,
  type LiveBookingHold,
  type CheckoutResult,
  type MyManualPayment,
  type PaymentOptions,
} from '../../services/bookingService';
import { useVenueSettings } from '../../services/venueService';
import { ManualPaymentPanel } from './ManualPaymentPanel';
import { BookingConfirmationView } from './BookingConfirmationView';
import { getTodayString, getBookingCalendar } from '../../utils/dateUtils';
import { DateSelector } from './DateSelector';
import { DesktopScheduleGrid } from './DesktopScheduleGrid';
import { MobileBookingFlow } from './MobileBookingFlow';
import { BookingSummaryCard } from './BookingSummaryCard';
import { AuthGateModal } from './AuthGateModal';
import { ActiveHoldView } from './ActiveHoldView';
import { useAuth } from '../../context/AuthContext';
import {
  clearPendingBooking, readPendingBooking, savePendingBooking, type PendingBookingSelection,
} from '../../utils/pendingBooking';
import { BookingLoadingSkeleton } from './BookingLoadingSkeleton';
import { BookingErrorState, BookingEmptyState } from './BookingErrorState';
import { ArrowLeft } from 'lucide-react';

interface BookingPageProps {
  initialCourtId?: CourtId;
  onNavigateHome: () => void;
  onNavigateBookings: () => void;
}

export const BookingPage: React.FC<BookingPageProps> = ({
  initialCourtId = 'court-1',
  onNavigateHome,
  onNavigateBookings,
}) => {
  const { user, loading: authLoading } = useAuth();
  const venue = useVenueSettings();
  const [paymentOptions, setPaymentOptions] = useState<PaymentOptions | null>(null);
  const [manualPayment, setManualPayment] = useState<MyManualPayment | null>(null);
  const [showQr, setShowQr] = useState(false);
  const qrMode = paymentOptions?.payment_mode === 'manual_qr';
  const persistedSelection = useMemo(readPendingBooking, []);
  const initialCourtApplied = useRef(false);

  const today = getTodayString();
  const [requestedDate, setRequestedDate] = useState(persistedSelection?.date ?? today);
  const { date: selectedDate, dates, nextDate } = getBookingCalendar(
    today, requestedDate, venue?.max_booking_days_ahead ?? null,
  );
  const [selectedCourtId, setSelectedCourtId] = useState<CourtId>(
    (Object.keys(persistedSelection?.selections ?? {})[0] as CourtId) ?? initialCourtId,
  );
  const [selections, setSelections] = useState<CourtSelections>(persistedSelection?.selections ?? {});
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [bookingNotice, setBookingNotice] = useState<string | null>(null);
  const [activeHold, setActiveHold] = useState<LiveBookingHold | null>(null);
  const [isHoldBusy, setIsHoldBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const [holdCheckout, setHoldCheckout] = useState<{ id: string; status: string; checkout_url: string | null } | null>(null);
  const [checkoutResult, setCheckoutResult] = useState<CheckoutResult | null>(null);
  const [confirmingPayment, setConfirmingPayment] = useState(false);
  const returnCheckout = useRef(new URLSearchParams(window.location.search));
  const [holdDurationMinutes, setHoldDurationMinutes] = useState<number | null>(null);
  const [configured, setConfigured] = useState(false);
  const [configurationMessage, setConfigurationMessage] = useState<string | null>(null);
  const authResumeHandled = useRef(false);
  const holdRequestInFlight = useRef(false);
  const availabilityRequest = useRef(0);

  // Data / Async State
  const [schedules, setSchedules] = useState<CourtSchedule[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [showAuthGate, setShowAuthGate] = useState<boolean>(false);

  const selectDate = useCallback((date: string) => {
    setRequestedDate(date);
    setSelections({});
    setSelectionNotice(null);
  }, []);

  // Clear stale draft hours if the date is now outside the booking window.
  useEffect(() => {
    if (requestedDate !== selectedDate) selectDate(selectedDate);
  }, [requestedDate, selectedDate, selectDate]);

  // Avoid resetting a restored OAuth draft on first render.
  useEffect(() => {
    if (!initialCourtApplied.current) {
      initialCourtApplied.current = true;
      return;
    }
    setSelectedCourtId(initialCourtId);
    setSelections({});
    setSelectionNotice(null);
  }, [initialCourtId]);

  // Live public RPC, with no mock fallback and no fabricated operating hours.
  const loadAvailability = useCallback(async () => {
    const request = ++availabilityRequest.current;
    setIsLoading(true);
    setError(null);
    try {
      const result = await fetchCourtAvailability(selectedDate);
      if (request !== availabilityRequest.current) return;
      setSchedules(result.schedules);
      setConfigured(result.configured);
      setConfigurationMessage(result.message);
      setHoldDurationMinutes(result.holdDurationMinutes);
    } catch (err) {
      if (request !== availabilityRequest.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load availability');
      setSchedules([]);
      setConfigured(false);
    } finally {
      if (request === availabilityRequest.current) setIsLoading(false);
    }
  }, [selectedDate]);

  useEffect(() => {
    void loadAvailability();
  }, [loadAvailability]);

  // A stale draft must never silently turn into a smaller booking.
  useEffect(() => {
    if (isLoading || !schedules.length) return;
    if (Object.entries(selections).some(([id, times]) => {
      const court = schedules.find(c => c.courtId === id);
      return times.some(t => !court?.slots.some(s => s.time === t && s.status === 'available'));
    })) {
      setSelections({});
      setBookingNotice('Availability changed. Please select your courts and hours again.');
    }
  }, [schedules, selections, isLoading]);

  const currentDraft: BookingSummary | null = useMemo(() => {
    if (!configured || isLoading) return null;
    const lines: BookingDraft[] = [];
    const rates: number[] = [];
    for (const { courtId, courtName, slots } of schedules) {
      const selectedTimes = selections[courtId];
      if (!selectedTimes?.length) continue;
      const prices = selectedTimes.map(t => slots.find(s => s.time === t && s.status === 'available')?.pricePhp);
      if (prices.includes(undefined)) return null;
      rates.push(...prices as number[]);
      const { startTime, endTime, displayTimeWindow, totalHours } = computeConsecutiveWindow(selectedTimes);
      const { total, breakdown } = summarizePrice(prices as number[]);
      lines.push({ courtId, courtName, date: selectedDate, startTime, endTime, displayTimeWindow,
        selectedHours: totalHours, selectedTimes, priceEstimatePhp: total, priceBreakdown: breakdown });
    }
    if (!lines.length || lines.length !== Object.keys(selections).length) return null;
    const { total, breakdown } = summarizePrice(rates);
    return {
      lines, date: selectedDate, selectedHours: rates.length,
      courtName: lines.length === 1 ? lines[0].courtName : lines.length + ' courts',
      displayTimeWindow: lines.length === 1 ? lines[0].displayTimeWindow
        : lines.map(l => l.courtName + ' · ' + l.displayTimeWindow).join(' / '),
      priceEstimatePhp: total, priceBreakdown: breakdown,
    };
  }, [selectedDate, selections, schedules, configured, isLoading]);

  const removeCourt = (courtId: CourtId) => {
    const next = { ...selections };
    delete next[courtId];
    setSelections(next);
    setSelectionNotice(null);
  };

  const handleSelectSlot = (courtId: CourtId, time: string) => {
    if (isHoldBusy) return;
    setSelectedCourtId(courtId);
    const available = schedules.find(c => c.courtId === courtId)?.slots
      .filter(s => s.status === 'available').map(s => s.time) ?? [];
    const { nextTimes, notice } = handleHourlySlotToggle(selections[courtId] ?? [], time, available);
    if (nextTimes.length) setSelections({ ...(qrMode ? selections : {}), [courtId]: nextTimes });
    else removeCourt(courtId);
    setSelectionNotice(notice ?? null);
  };

  const handleSelectCourtTab = (courtId: CourtId) => {
    setSelectedCourtId(courtId);
    setSelectionNotice(null);
  };

  const requestHold = useCallback(async (selection: PendingBookingSelection) => {
    if (holdRequestInFlight.current) return;
    holdRequestInFlight.current = true;
    setIsHoldBusy(true);
    setBookingNotice(null);
    try {
      const lines = Object.entries(selection.selections).map(([courtId, times]) => {
        const sorted = [...times].sort();
        if (!sorted.length || sorted.some((time, i) => i > 0 &&
          parseTimeToMinutes(time) !== parseTimeToMinutes(sorted[i - 1]) + 60)) {
          throw new Error('Choose consecutive hours on each court.');
        }
        return { courtId: courtId as CourtId, ...computeConsecutiveWindow(sorted) };
      });
      const hold = await createBookingHold(selection.date, lines);
      setActiveHold(hold);
      setSelections({});
      setShowAuthGate(false);
      await loadAvailability();
    } catch (err) {
      setBookingNotice(err instanceof Error ? err.message : 'Unable to hold this court. Try again.');
      await loadAvailability();
    } finally {
      holdRequestInFlight.current = false;
      setIsHoldBusy(false);
    }
  }, [loadAvailability]);

  useEffect(() => {
    setHoldCheckout(null);
    if (!activeHold) return;
    void getHoldCheckout(activeHold.id).then(setHoldCheckout).catch(() => setHoldCheckout(null));
  }, [activeHold?.id]);

  // Returning from PayMongo: ask the server (which asks PayMongo) for the outcome.
  // A short poll covers webhook delivery delays.
  useEffect(() => {
    const checkoutId = returnCheckout.current.get('checkout');
    if (!checkoutId || authLoading || !user) return;
    const cancelled = returnCheckout.current.get('cancelled') === '1';
    returnCheckout.current = new URLSearchParams();
    window.history.replaceState({}, '', '/booking');
    if (cancelled) {
      setBookingNotice('Payment was not completed. You can continue payment while your hold is active.');
      return;
    }
    let stopped = false;
    setConfirmingPayment(true);
    void (async () => {
      try {
        for (let attempt = 0; attempt < 10 && !stopped; attempt++) {
          const result = await getCheckoutStatus(checkoutId);
          if (result.status === 'paid' || result.status === 'needs_reconciliation') {
            setCheckoutResult(result);
            setActiveHold(null);
            return;
          }
          if (result.status === 'expired') {
            setBookingNotice('This checkout was cancelled. Select your hours again to book.');
            return;
          }
          await new Promise((r) => setTimeout(r, 3000));
        }
        if (!stopped) setBookingNotice('We have not received payment confirmation yet. If you paid, it will appear in My Bookings shortly. Please do not pay twice.');
      } catch (err) {
        setBookingNotice(err instanceof Error ? err.message : 'Could not confirm payment status.');
      } finally {
        if (!stopped) setConfirmingPayment(false);
      }
    })();
    return () => { stopped = true; };
  }, [authLoading, user?.id]);

  const handlePay = async () => {
    if (!activeHold || paying) return;
    if (qrMode) { setShowQr(true); return; }
    setPaying(true);
    setBookingNotice(null);
    try {
      const checkout = holdCheckout?.status === 'open' && holdCheckout.checkout_url
        ? holdCheckout : await startCheckout(activeHold.id);
      if (checkout.status === 'open' && checkout.checkout_url) {
        window.location.assign(checkout.checkout_url);
        return; // keep the button disabled while the browser leaves
      }
      if (checkout.status === 'paid' || checkout.status === 'needs_reconciliation') {
        setCheckoutResult(await getCheckoutStatus(checkout.id));
        setActiveHold(null);
      } else {
        setBookingNotice('This checkout is no longer available. Select your hours again.');
      }
    } catch (err) {
      setBookingNotice(err instanceof Error ? err.message : 'Could not start payment.');
    }
    setPaying(false);
  };

  // Expire an open PayMongo session so it cannot be paid after the hold ends.
  // Returns true if the session turned out to be paid (result shown instead).
  const retireCheckout = async (): Promise<boolean> => {
    if (holdCheckout?.status !== 'open') return false;
    const result = await cancelCheckout(holdCheckout.id);
    if (result.status === 'paid' || result.status === 'needs_reconciliation') {
      setCheckoutResult(await getCheckoutStatus(result.id));
      setActiveHold(null);
      return true;
    }
    if (result.status === 'open') throw new Error('A payment is still processing. Please wait a moment.');
    return false;
  };

  // On OAuth return, resume the actual selected hours automatically.
  // The saved selection is a convenience only: the RPC revalidates every slot.
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      authResumeHandled.current = false;
      setActiveHold(null);
      return;
    }
    if (authResumeHandled.current) return;
    authResumeHandled.current = true;
    const pending = readPendingBooking();
    if (pending) {
      clearPendingBooking();
      setShowAuthGate(false);
      void requestHold(pending);
    } else {
      void getActiveBookingHold().then(setActiveHold).catch((err: unknown) => {
        setBookingNotice(err instanceof Error ? err.message : 'Unable to restore your hold.');
      });
    }
  }, [authLoading, user?.id, requestHold]);

  useEffect(() => {
    void fetchPaymentOptions().then(setPaymentOptions).catch(() => setPaymentOptions(null));
  }, []);

  // Resume an unfinished QR payment (it outlives the hold while the owner verifies).
  useEffect(() => {
    if (!user || !qrMode) { setManualPayment(null); return; }
    void fetchMyManualPayments().then((list) => {
      const open = list.find((p) => ['submitted', 'partially_paid'].includes(p.status)
        || (p.status === 'awaiting_payment' && p.hold_id === activeHold?.id));
      setManualPayment((current) => current ?? open ?? null);
    }).catch(() => undefined);
  }, [user?.id, qrMode, activeHold?.id]);

  const paymentId = manualPayment?.id;
  const paymentStatus = manualPayment?.status;
  useEffect(() => {
    if (!paymentId || !['submitted', 'partially_paid', 'awaiting_payment'].includes(paymentStatus ?? '')) return;
    const timer = window.setInterval(() => {
      void fetchMyManualPayments().then((list) => {
        const next = list.find((p) => p.id === paymentId);
        if (!next) return;
        setManualPayment(next);
        if (next.status === 'confirmed' || next.status === 'rejected' || next.status === 'needs_reconciliation') {
          setActiveHold(null);
          void loadAvailability();
        }
      }).catch(() => undefined);
    }, 20000);
    return () => window.clearInterval(timer);
  }, [paymentId, paymentStatus, loadAvailability]);

  const handleContinue = () => {
    if (!currentDraft || authLoading || isHoldBusy || activeHold) return;
    const selection = { date: currentDraft.date, selections };
    if (user) {
      void requestHold(selection);
      return;
    }
    savePendingBooking(selection);
    setShowAuthGate(true);
  };

  const handleReleaseHold = async () => {
    if (!activeHold || isHoldBusy) return;
    setIsHoldBusy(true);
    setBookingNotice(null);
    try {
      if (await retireCheckout()) return;
      if (manualPayment?.status === 'awaiting_payment' && manualPayment.receipts.length === 0) {
        await cancelManualPayment(manualPayment.id);
        setManualPayment(null);
        setShowQr(false);
      }
      const status = await releaseBookingHold(activeHold.id);
      if (status === 'released' || status === 'expired' || status === 'not_found') {
        setActiveHold(null);
        await loadAvailability();
      }
    } catch (err) {
      setBookingNotice(err instanceof Error ? err.message : 'Could not release this hold.');
    } finally {
      setIsHoldBusy(false);
    }
  };

  const handleExpiredHold = useCallback(() => {
    if (!activeHold) return;
    void retireCheckout().catch(() => undefined);
    void getActiveBookingHold(activeHold.id).then((hold) => {
      if (!hold) {
        setActiveHold(null);
        setBookingNotice('Your temporary hold has expired. You can select another available time.');
        void loadAvailability();
      } else {
        setActiveHold(hold);
      }
    }).catch(() => {
      // The server is authoritative. Keep the hold visible until confirmed.
      setBookingNotice('Could not verify hold expiry. Please retry your availability check.');
    });
  }, [activeHold?.id, loadAvailability, holdCheckout?.id, holdCheckout?.status]);

  const isAllFullyBooked = useMemo(() => {
    if (schedules.length === 0) return false;
    // Keep the grid visible when even one closure needs an explanation.
    return schedules.every((court) => court.slots.every((s) =>
      s.status !== 'available' && s.status !== 'closed'));
  }, [schedules]);

  return (
    <div className="min-h-screen bg-neutral-50 dark:bg-[#070D18] text-neutral-900 dark:text-neutral-100 pb-64 lg:pb-24 pt-24 sm:pt-28">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        {/* Navigation Breadcrumb / Top Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-200/80 dark:border-white/10">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onNavigateHome}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-white/10 text-xs font-semibold text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to Home</span>
            </button>

            <span className="text-neutral-300 dark:text-neutral-700 hidden sm:inline">|</span>

            <div className="text-xs text-neutral-500 dark:text-neutral-400">
              <span className="font-semibold text-neutral-900 dark:text-white">PADDLE TOP</span>
              <span className="mx-1.5">·</span>
              <span>Single Venue · Exactly 4 Courts</span>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span className="text-neutral-500 font-mono">Asia/Manila (PHT)</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#84CC16]" />
            <span className="font-semibold text-neutral-700 dark:text-neutral-300">Public Availability Mode</span>
          </div>
        </div>

        {bookingNotice && (
          <p role="status" className="rounded-xl border border-amber-200 dark:border-amber-700/30 bg-amber-50 dark:bg-amber-900/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
            {bookingNotice}
          </p>
        )}

        {confirmingPayment && (
          <p role="status" className="rounded-xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-[#0E172A] px-4 py-3 text-sm text-neutral-700 dark:text-neutral-200">
            Confirming your payment with the payment provider…
          </p>
        )}

        {checkoutResult && (
          <BookingConfirmationView
            result={checkoutResult}
            customerEmail={user?.email}
            onViewBookings={onNavigateBookings}
            onBookAnother={() => { setCheckoutResult(null); void loadAvailability(); }}
          />
        )}

        {activeHold && !checkoutResult && (!manualPayment || manualPayment.status === 'awaiting_payment') && (
          <ActiveHoldView
            paymentMode={paymentOptions?.payment_mode ?? null}
            hold={activeHold}
            releasing={isHoldBusy}
            paying={paying}
            checkoutStarted={holdCheckout?.status === 'open' && Boolean(holdCheckout.checkout_url)}
            onPay={() => void handlePay()}
            onRelease={() => void handleReleaseHold()}
            onExpired={handleExpiredHold}
          />
        )}

        {qrMode && user && paymentOptions && (manualPayment || (activeHold && showQr)) && (
          <ManualPaymentPanel
            key={manualPayment?.id ?? activeHold?.id}
            hold={activeHold}
            payment={manualPayment}
            options={paymentOptions}
            venue={venue}
            userId={user.id}
            onChange={setManualPayment}
            onViewBookings={onNavigateBookings}
            onDone={() => { setManualPayment(null); setShowQr(false); setActiveHold(null); void loadAvailability(); }}
          />
        )}

            {/* Page Header */}
            <div className="space-y-2">
              <div className="text-xs font-mono font-bold tracking-widest text-[#4D7C0F] dark:text-[#A3E635] uppercase">
                Court Availability & Hourly Reservations
              </div>
              <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-neutral-900 dark:text-white font-display">
                Reserve Your Court
              </h1>
              <p className="text-sm sm:text-base text-neutral-600 dark:text-neutral-300 max-w-2xl">
                {qrMode ? 'Choose hours on one or more courts for the same day. Keep hours consecutive on each court and pay once by QR.'
                  : 'Select a date, tap an open hour, and add consecutive hours to request a temporary hold.'}
              </p>
            </div>

            {/* Error State */}
            {error && (
              <BookingErrorState
                message={error}
                onRetry={() => loadAvailability()}
              />
            )}

            {/* Loading Skeleton */}
            {isLoading && !error && <BookingLoadingSkeleton />}

            {!isLoading && !error && !configured && (
              <div role="status" className="p-5 sm:p-6 rounded-2xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-[#0E172A] text-sm text-neutral-600 dark:text-neutral-300">
                {configurationMessage ?? 'Online booking is not configured yet.'}
              </div>
            )}

            {/* Loaded Content */}
            {!isLoading && !error && configured && (
              <>
                {/* Date Controls Row */}
                <div className="bg-white dark:bg-[#0E172A] p-5 sm:p-6 rounded-2xl border border-neutral-200/80 dark:border-white/10 shadow-xs">
                  <DateSelector
                    selectedDate={selectedDate}
                    today={today}
                    dates={dates}
                    nextDate={nextDate}
                    onSelectDate={selectDate}
                  />
                </div>

                {schedules.length === 0 ? (
                  <div className="text-sm text-neutral-500 dark:text-neutral-400 p-5">
                    No courts are currently enabled for online booking.
                  </div>
                ) : isAllFullyBooked ? (
                  <BookingEmptyState
                    onChangeDate={nextDate ? () => selectDate(nextDate) : undefined}
                  />
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                    {/* Primary Availability Area */}
                    <div className="lg:col-span-8 space-y-6">
                      {/* Desktop 4-Court Synchronized Grid (Hidden on Mobile) */}
                      <div className="hidden md:block">
                        <DesktopScheduleGrid
                          schedules={schedules}
                          selectedCourtId={selectedCourtId}
                          selections={selections}
                          onSelectSlot={handleSelectSlot}
                          onSelectCourtTab={handleSelectCourtTab}
                          notice={selectionNotice}
                        />
                      </div>

                      {/* Mobile Purpose-Built Stepped Flow (Hidden on Desktop) */}
                      <div className="md:hidden">
                        <MobileBookingFlow
                          schedules={schedules}
                          selectedCourtId={selectedCourtId}
                          selections={selections}
                          onSelectSlot={handleSelectSlot}
                          onSelectCourt={handleSelectCourtTab}
                          notice={selectionNotice}
                        />
                      </div>
                    </div>

                    {/* Desktop Sticky Summary Sidebar (Hidden on Mobile) */}
                    <div className="hidden lg:block lg:col-span-4 sticky top-28">
                      <BookingSummaryCard
                        draft={currentDraft}
                        onRemoveCourt={removeCourt}
                        onContinue={handleContinue}
                        isLoading={isLoading || isHoldBusy || Boolean(activeHold)}
                        holdDurationMinutes={holdDurationMinutes}
                      />
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Mobile Bottom Sticky Bar (Visible when slots are selected on mobile) */}
            {currentDraft && !activeHold && (
              <div className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#0E172A]/95 backdrop-blur-md border-t border-neutral-200 dark:border-white/10 p-4 shadow-xl">
                <div className="max-h-[24dvh] overflow-y-auto mb-2 space-y-1">
                  {currentDraft.lines.map(line => (
                    <div key={line.courtId} className="flex items-center justify-between gap-2 text-xs text-neutral-900 dark:text-white">
                      <span><strong>{line.courtName}</strong> · {line.displayTimeWindow}</span>
                      <button type="button" aria-label={'Remove ' + line.courtName} className="underline p-1"
                        onClick={() => removeCourt(line.courtId)}>Remove</button>
                    </div>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 text-neutral-900 dark:text-white">
                    <div className="text-xs">{currentDraft.courtName} · {currentDraft.selectedHours}h</div>
                    <strong>₱{currentDraft.priceEstimatePhp.toLocaleString()}</strong>
                  </div>
                  <button
                    type="button"
                    onClick={handleContinue}
                    disabled={isHoldBusy || authLoading}
                    className="py-3 px-3 text-sm rounded-xl bg-[#84CC16] hover:bg-[#A3E635] text-[#0A1120] font-bold text-sm shadow-md transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap"
                  >
                    Continue to Reserve
                  </button>
                </div>
              </div>
            )}
      </div>

      {showAuthGate && currentDraft && (
        <AuthGateModal
          draft={currentDraft}
          onClose={() => { clearPendingBooking(); setShowAuthGate(false); }}
        />
      )}
    </div>
  );
};
