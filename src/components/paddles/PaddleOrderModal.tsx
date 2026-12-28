import { PaddleQrPayment } from './PaddleQrPayment';
import { fetchPaymentOptions, type PaymentOptions, type MyManualPayment } from '../../services/bookingService';
import React, { useEffect, useState } from 'react';
import { X, Check, ArrowRight, MapPin, Banknote, Copy, CheckCheck } from 'lucide-react';
import { PaddleProduct } from '../../types/paddle';
import { createPaddleOrder, createQrPaddleOrder, type PaddleOrderResult } from '../../services/paddleService';
import { useAuth } from '../../context/AuthContext';
import { useVenueSettings } from '../../services/venueService';

interface PaddleOrderModalProps {
  product: PaddleProduct;
  quantity: number;
  onClose: () => void;
  onOrderCompleted: () => void;
  onNavigateHome: () => void;
}

export const PaddleOrderModal: React.FC<PaddleOrderModalProps> = ({
  product,
  quantity,
  onClose,
  onOrderCompleted,
  onNavigateHome,
}) => {
  const { user, signInWithGoogle } = useAuth();
  const venue = useVenueSettings();
  const holdHours = venue?.paddle_order_hold_hours ?? null;
  const reservationsClosed = venue !== null && holdHours === null; // server enforces this too
  const [options, setOptions] = useState<PaymentOptions | null>(null);
  const [optionsFailed, setOptionsFailed] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [qrPayment, setQrPayment] = useState<MyManualPayment | null>(null);
  const [requestId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    void fetchPaymentOptions().then(setOptions).catch(() => setOptionsFailed(true));
  }, []);
  const [step, setStep] = useState<'QR' | 'DETAILS' | 'PAYMENT' | 'CONFIRMATION'>('DETAILS');
  const [copiedCode, setCopiedCode] = useState(false);

  const [fullName, setFullName] = useState<string>(
    (user?.user_metadata?.full_name as string | undefined) ?? '');
  const [mobile, setMobile] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [completedOrder, setCompletedOrder] = useState<PaddleOrderResult | null>(null);

  // Display estimate only; the server recomputes price and checks stock.
  const unitPrice = product.pricePHP ?? 0;
  const totalPrice = unitPrice * quantity;

  const validateStep1 = () => {
    const errs: Record<string, string> = {};
    if (!fullName.trim()) errs.fullName = 'Full name is required';
    if (!mobile.trim()) {
      errs.mobile = 'Mobile number is required';
    } else if (!/^[+\d][\d\s-]{9,15}$/.test(mobile.trim())) {
      errs.mobile = 'Please enter a valid mobile number';
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleProceedToPayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reservationsClosed && validateStep1()) setStep('PAYMENT');
  };

  const handleConfirmOrder = async () => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const details = {
        productId: product.id, quantity, name: fullName.trim(),
        phone: mobile.trim(), note: notes.trim() || undefined,
      };
      if (accountId) {
        const payment = await createQrPaddleOrder({ ...details, accountId, requestId });
        setQrPayment(payment);
        setStep('QR');
        onOrderCompleted();
        return;
      }
      const order = await createPaddleOrder(details);
      setCompletedOrder(order);
      onOrderCompleted();
      setStep('CONFIRMATION');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not place your order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyCode = () => {
    if (completedOrder) {
      void navigator.clipboard?.writeText(completedOrder.reference_code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 overflow-y-auto bg-neutral-950/80 backdrop-blur-xs animate-in fade-in"
    >
      <div
        className={`relative w-full ${step === 'QR' ? 'max-w-3xl' : 'max-w-xl'} bg-white dark:bg-[#0C1424] border border-neutral-200 dark:border-white/10 rounded-3xl shadow-2xl overflow-hidden my-8`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-100 dark:border-white/10">
          <div>
            <span className="text-xs font-mono uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
              {step === 'CONFIRMATION' ? 'Order Summary' : 'Venue Pickup Order'}
            </span>
            <h3 className="text-base font-bold text-neutral-900 dark:text-white">
              {step === 'QR' && 'Paddle QR payment'}
              {step === 'DETAILS' && 'Step 1 of 2: Customer Contact'}
              {step === 'PAYMENT' && 'Step 2 of 2: Review & Reserve'}
              {step === 'CONFIRMATION' && 'Order Reference & Status'}
            </h3>
          </div>

          {step !== 'CONFIRMATION' && (
            <button
              type="button"
              onClick={onClose}
              disabled={submitting} aria-label="Close"
              className="p-1.5 text-neutral-400 hover:text-neutral-700 dark:hover:text-white rounded-lg hover:bg-neutral-100 dark:hover:bg-white/10 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Modal Content */}
        <div key={step} className="p-4 sm:p-6 max-h-[75dvh] overflow-y-auto">
          {step === 'QR' && qrPayment?.paddle_order && user && (
            <PaddleQrPayment orderId={qrPayment.paddle_order.id} initial={qrPayment} userId={user.id} onDone={onClose} />
          )}
          {/* STEP 1: CUSTOMER CONTACT DETAILS */}
          {step === 'DETAILS' && !user && (
            <div className="space-y-5 text-center py-4">
              <p className="text-sm text-neutral-600 dark:text-neutral-300">
                Sign in with Google to reserve <strong>{product.name}</strong> for venue pickup.
              </p>
              <button type="button" onClick={() => void signInWithGoogle()}
                className="px-6 py-2.5 text-xs font-bold text-[#0A1120] bg-[#84CC16] hover:bg-[#A3E635] rounded-xl shadow-sm cursor-pointer">
                Continue with Google
              </button>
            </div>
          )}
          {step === 'DETAILS' && user && (
            <form onSubmit={handleProceedToPayment} className="space-y-6">
              {/* Item summary banner */}
              <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-white/[0.03] border border-neutral-100 dark:border-white/5 flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-bold text-neutral-900 dark:text-white">
                    {product.name}
                  </h4>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    {quantity} × ₱{unitPrice.toLocaleString()} · Venue pickup
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-base sm:text-lg font-black text-neutral-900 dark:text-white">
                    ₱{totalPrice.toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Input Fields */}
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-mono uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                    Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Maria Santos"
                    className="w-full px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-black/20 text-neutral-900 dark:text-white text-sm focus:outline-hidden focus:border-[#84CC16] focus:ring-1 focus:ring-[#84CC16]"
                  />
                  {errors.fullName && (
                    <p className="mt-1 text-xs text-rose-500">{errors.fullName}</p>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <label className="block text-xs font-mono uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                      Mobile Number *
                    </label>
                    <input
                      type="tel"
                      required
                      value={mobile}
                      onChange={(e) => setMobile(e.target.value)}
                      placeholder="0917 123 4567"
                      className="w-full px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-black/20 text-neutral-900 dark:text-white text-sm focus:outline-hidden focus:border-[#84CC16] focus:ring-1 focus:ring-[#84CC16]"
                    />
                    {errors.mobile && (
                      <p className="mt-1 text-xs text-rose-500">{errors.mobile}</p>
                    )}
                  </div>

                </div>

                <div>
                  <label className="block text-xs font-mono uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                    Player Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g. Picking up during 5pm session on Court 2"
                    className="w-full px-4 py-2.5 rounded-xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-black/20 text-neutral-900 dark:text-white text-sm focus:outline-hidden focus:border-[#84CC16] focus:ring-1 focus:ring-[#84CC16]"
                  />
                </div>
              </div>

              {/* Pickup Note */}
              <div className="flex items-start gap-2.5 text-xs text-neutral-500 dark:text-neutral-400 bg-neutral-50 dark:bg-white/[0.02] p-3 rounded-xl">
                <MapPin className="w-4 h-4 text-[#84CC16] shrink-0 mt-0.5" />
                <span>
                  Venue pickup only. We'll use your Google account email ({user.email}) and mobile number to contact you about your order.
                </span>
              </div>

              {reservationsClosed && (
                <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
                  Online paddle reservations are not open yet. Please ask at the venue counter.
                </p>
              )}

              {/* Form Actions */}
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 text-xs font-semibold text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/10 rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reservationsClosed}
                  className="px-6 py-2.5 text-xs font-bold text-[#0A1120] bg-[#84CC16] hover:bg-[#A3E635] rounded-xl transition-all shadow-sm flex items-center gap-1.5 cursor-pointer active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  <span>Review Order</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          )}

          {/* STEP 2: REVIEW & RESERVE */}
          {step === 'PAYMENT' && (
            <div className="space-y-6">
              <div className="space-y-2 p-4 rounded-2xl bg-neutral-50 dark:bg-white/[0.03] border border-neutral-100 dark:border-white/5 text-xs">
                <div className="flex justify-between text-neutral-500 dark:text-neutral-400">
                  <span>Product</span>
                  <span className="font-semibold text-neutral-900 dark:text-white">{product.name}</span>
                </div>
                <div className="flex justify-between text-neutral-500 dark:text-neutral-400">
                  <span>Quantity</span>
                  <span className="font-semibold text-neutral-900 dark:text-white">{quantity} {quantity === 1 ? 'unit' : 'units'}</span>
                </div>
                <div className="flex justify-between text-neutral-500 dark:text-neutral-400">
                  <span>Customer</span>
                  <span className="font-semibold text-neutral-900 dark:text-white">{fullName} ({mobile})</span>
                </div>
                <div className="flex justify-between text-neutral-500 dark:text-neutral-400">
                  <span>Fulfillment</span>
                  <span className="font-semibold text-[#3F6212] dark:text-[#A3E635]">Venue pickup</span>
                </div>
                <div className="pt-2 border-t border-neutral-200 dark:border-white/10 flex justify-between items-baseline text-sm">
                  <span className="font-bold text-neutral-900 dark:text-white">{accountId ? 'Total by QR' : 'Total due at pickup'}</span>
                  <span className="text-lg font-black text-neutral-900 dark:text-white">₱{totalPrice.toLocaleString()}</span>
                </div>
              </div>

              <fieldset disabled={submitting} className="space-y-2 text-sm">
                <legend className="font-bold mb-2">Payment method</legend>
                <label className="flex items-center gap-3 p-3 rounded-xl border border-neutral-200 dark:border-white/15 has-checked:border-lime-500 cursor-pointer">
                  <input type="radio" name="paddle-method" checked={!accountId} onChange={() => setAccountId('')} />
                  <Banknote className="w-5 h-5" /> Pay at Pickup
                </label>
                {!options && <p role="status" className="text-xs">
                  {optionsFailed ? 'QR options could not load. You can still pay at pickup.' : 'Checking QR options…'}
                </p>}
                {options?.payment_mode === 'manual_qr' && totalPrice > 0 && totalPrice <= 1000000 &&
                  options.qr_accounts.map((a) => (
                    <label key={a.id} className="flex items-center gap-3 p-3 rounded-xl border border-neutral-200 dark:border-white/15 has-checked:border-lime-500 cursor-pointer">
                      <input type="radio" name="paddle-method" checked={accountId === a.id} onChange={() => setAccountId(a.id)} />
                      Pay by QR · {a.label}
                    </label>
                  ))}
                <p className="pt-1 text-xs text-neutral-600 dark:text-neutral-300">
                  {accountId
                    ? `Venue pickup. Send proof before the payment deadline. Payment requires venue verification. You have ${options?.manual_payment_window_minutes} minutes to pay and submit your receipt.`
                    : holdHours !== null && `Pick up and pay within ${holdHours} ${holdHours === 1 ? 'hour' : 'hours'}, or the reservation is released.`}
                </p>
              </fieldset>

              {submitError && (
                <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{submitError}</p>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep('DETAILS')}
                  disabled={submitting}
                  className="px-4 py-2.5 text-xs font-semibold text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/10 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                >
                  Back to Details
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmOrder()}
                  disabled={submitting}
                  className="px-6 py-2.5 text-xs font-bold text-[#0A1120] bg-[#84CC16] hover:bg-[#A3E635] rounded-xl transition-all shadow-md flex items-center gap-1.5 cursor-pointer active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  <span>{submitting ? 'Reserving…' : accountId ? 'Reserve & show QR' : 'Reserve for Pickup'}</span>
                  <Check className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: ORDER CONFIRMATION */}
          {step === 'CONFIRMATION' && completedOrder && (
            <div className="space-y-6 text-center py-2 animate-in zoom-in-95">
              {/* Success Badge */}
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-[#84CC16]/20 text-[#84CC16] mb-1">
                <Check className="w-8 h-8" />
              </div>

              <div>
                <span className="text-xs font-mono uppercase tracking-widest text-[#3F6212] dark:text-[#A3E635] font-bold">
                  Order Placed
                </span>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-neutral-900 dark:text-white mt-1">
                  Reserved for Pickup
                </h3>
                <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 max-w-md mx-auto mt-2">
                  Thank you, <strong className="text-neutral-900 dark:text-white">{completedOrder.customer_name}</strong>. Your paddle is set aside at the venue.
                </p>
              </div>

              {/* Reference Code Box */}
              <div className="p-5 rounded-2xl bg-neutral-50 dark:bg-white/[0.04] border border-neutral-200 dark:border-white/10 max-w-md mx-auto">
                <span className="text-[11px] font-mono uppercase text-neutral-400 dark:text-neutral-500 block mb-1">
                  Your Pickup Reference Code
                </span>
                <div className="flex items-center justify-center gap-3">
                  <span className="text-2xl sm:text-3xl font-mono font-black text-neutral-900 dark:text-white tracking-wider">
                    {completedOrder.reference_code}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyCode}
                    className="p-2 text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white rounded-lg hover:bg-neutral-200 dark:hover:bg-white/10 transition-colors"
                    title="Copy code"
                  >
                    {copiedCode ? (
                      <CheckCheck className="w-5 h-5 text-[#84CC16]" />
                    ) : (
                      <Copy className="w-5 h-5" />
                    )}
                  </button>
                </div>
                {copiedCode && (
                  <span className="text-[11px] text-[#4D7C0F] dark:text-[#A3E635] font-medium block mt-1">
                    Copied to clipboard!
                  </span>
                )}
              </div>

              {/* Status & Summary Matrix */}
              <div className="max-w-md mx-auto text-left p-4 rounded-xl border border-neutral-100 dark:border-white/5 space-y-2 text-xs bg-white dark:bg-black/20">
                <div className="flex justify-between">
                  <span className="text-neutral-400 font-mono text-[11px]">Item</span>
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    {completedOrder.product_name} ({completedOrder.quantity}x)
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400 font-mono text-[11px]">Due at pickup</span>
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    ₱{Number(completedOrder.total_price_php).toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400 font-mono text-[11px]">Order Status</span>
                  <span className="font-semibold text-[#4D7C0F] dark:text-[#A3E635]">
                    Pending pickup
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400 font-mono text-[11px]">Payment Status</span>
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    Unpaid · pay at counter
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400 font-mono text-[11px]">Fulfillment</span>
                  <span className="font-semibold text-neutral-800 dark:text-neutral-200">
                    Venue Pickup
                  </span>
                </div>
              </div>

              {/* Pickup Note */}
              <div className="text-xs text-neutral-500 dark:text-neutral-400 max-w-md mx-auto leading-relaxed">
                Show your reference code <code className="font-mono text-neutral-900 dark:text-white font-bold">{completedOrder.reference_code}</code> at the front desk. You can also find this order under My Bookings.
                {completedOrder.expires_at && (
                  <span className="block mt-1 font-semibold text-amber-700 dark:text-amber-400">
                    Pick up and pay by {new Date(completedOrder.expires_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}, or the reservation is released.
                  </span>
                )}
              </div>

              {/* Action buttons */}
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full sm:w-auto px-6 py-2.5 text-xs font-bold text-neutral-700 dark:text-neutral-200 bg-neutral-100 hover:bg-neutral-200 dark:bg-white/10 dark:hover:bg-white/15 rounded-xl transition-colors cursor-pointer"
                >
                  Browse More Equipment
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateHome();
                  }}
                  className="w-full sm:w-auto px-6 py-2.5 text-xs font-bold text-[#0A1120] bg-[#84CC16] hover:bg-[#A3E635] rounded-xl transition-all shadow-sm cursor-pointer"
                >
                  Return to Home
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
