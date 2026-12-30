import React, { useState } from 'react';
import { Package, Plus, CircleCheckBig, PencilLine, X, ShoppingBag, Trash2 } from 'lucide-react';
import { PaddleProduct, PaddleOrder, OrderStatus } from '../../../types/paddle';
import { AdminPaymentMethod } from '../../../types/admin';
import { adminService, formatCurrencyPHP, paymentMethodLabel, PAYMENT_METHOD_LABELS, useAsync } from '../../../services/adminService';
import { AdminLoading, AdminNotice, AdminEmpty } from '../AdminStates';

const DESK_METHODS: AdminPaymentMethod[] = ['cash', 'gcash', 'card', 'bank_transfer', 'other'];
import { PaddleEditModal } from '../modals/PaddleEditModal';
import { PaddleGraphic } from '../../paddles/PaddleGraphic';

interface AdminPaddlesViewProps {
  onRefreshAll: () => void;
}

export const AdminPaddlesView: React.FC<AdminPaddlesViewProps> = ({ onRefreshAll }) => {
  const [activeTab, setActiveTab] = useState<'inventory' | 'orders'>('inventory');
  const inventory = useAsync(() => adminService.getPaddleInventory(), []);
  const orderList = useAsync(() => adminService.getPaddleOrders(), []);
  const paddles = inventory.data ?? [];
  const orders = orderList.data ?? [];

  const [source, setSource] = useState<PaddleProduct | null>(null);
  const [editPaddle, setEditPaddle] = useState<PaddleProduct | null | undefined>(undefined); // undefined=closed, null=create new
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sale, setSale] = useState<{ product: PaddleProduct; quantity: number; method: AdminPaymentMethod; customer: string } | null>(null);
  const [orderPayMethod, setOrderPayMethod] = useState<AdminPaymentMethod>('cash');

  const refresh = () => {
    inventory.reload();
    orderList.reload();
    onRefreshAll();
  };

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      setToastMsg(success);
      setTimeout(() => setToastMsg(null), 3000);
      refresh();
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Action failed.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleStockAdjust = (p: PaddleProduct, delta: number) =>
    run(() => adminService.adjustPaddleStock(p.id, delta), `${p.name} stock updated to ${p.stockQuantity + delta} units.`);

  const handleRemove = (p: PaddleProduct) => {
    if (!window.confirm(`Remove ${p.name}? Products with past orders are archived instead of deleted.`)) return;
    run(() => adminService.removePaddleProduct(p), `${p.name} removed from the catalog.`);
  };

  const handleCounterSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sale) return;
    const ok = await run(
      () => adminService.recordCounterSale(sale.product.id, sale.quantity, sale.customer.trim(), sale.method),
      `Counter sale recorded: ${sale.quantity}× ${sale.product.name}.`);
    if (ok) setSale(null);
  };

  const handleOrderStatusUpdate = (orderId: string, status: OrderStatus) =>
    run(() => adminService.updatePaddleOrderStatus(orderId, status), `Order status updated to "${status}".`);

  const handleOrderPayment = (orderId: string) =>
    run(() => adminService.recordPaddleOrderPayment(orderId, orderPayMethod), 'Payment recorded.');

  const getOrderStatusBadge = (status: OrderStatus) => {
    switch (status) {
      case 'Pending':
        return <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400">Pending</span>;
      case 'Confirmed':
        return <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-500/10 text-blue-600 dark:text-blue-400">Confirmed</span>;
      case 'Ready for Pickup':
        return <span className="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-[#84CC16]/20 text-[#65A30D] dark:text-[#A3E635] border border-[#84CC16]/30">Ready for Pickup</span>;
      case 'Completed':
        return <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-neutral-200 dark:bg-white/10 text-neutral-700 dark:text-neutral-300">Completed</span>;
      case 'Cancelled':
        return <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-red-500/10 text-red-600 dark:text-red-400">Cancelled</span>;
    }
  };

  return (
    <div className="space-y-6">
      {/* View Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 shadow-sm">
        <div>
          <div className="flex items-center gap-2">
            <Package size={20} strokeWidth={1.75} className="text-[#84CC16]" />
            <h2 className="text-xl font-bold text-neutral-900 dark:text-white">
              Paddle Equipment & Sales Desk
            </h2>
          </div>
          <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 mt-1">
            Manage paddle stock quantities, catalog models, and customer venue pickup orders
          </p>
        </div>

        <div className="flex items-center gap-2">
          {activeTab === 'inventory' && (
            <button
              type="button"
              onClick={() => setEditPaddle(null)}
              className="px-4 py-2.5 rounded-xl bg-[#84CC16] hover:bg-[#65A30D] text-neutral-950 font-bold text-xs shadow-md transition-all active:scale-[0.98] flex items-center gap-1.5"
            >
              <Plus size={16} strokeWidth={2} />
              <span>Add Paddle Model</span>
            </button>
          )}
        </div>
      </div>

      {actionError && <AdminNotice tone="error">{actionError}</AdminNotice>}

      {toastMsg && (
        <div className="p-4 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 text-xs font-semibold flex items-center justify-between shadow-lg">
          <span className="flex items-center gap-1.5">
            <CircleCheckBig size={16} strokeWidth={1.75} className="text-[#84CC16]" />
            <span>{toastMsg}</span>
          </span>
          <button type="button" onClick={() => setToastMsg(null)} className="opacity-60 hover:opacity-100">
            <X size={14} strokeWidth={2} />
          </button>
        </div>
      )}

      {/* Sub Tabs */}
      <div className="flex items-center gap-2 border-b border-neutral-200 dark:border-white/5 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('inventory')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === 'inventory'
              ? 'bg-[#84CC16] text-neutral-950 shadow-sm'
              : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
          }`}
        >
          Paddle Inventory ({paddles.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('orders')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
            activeTab === 'orders'
              ? 'bg-[#84CC16] text-neutral-950 shadow-sm'
              : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white'
          }`}
        >
          Customer Pickup Orders ({orders.length})
        </button>
      </div>

      {activeTab === 'inventory' && inventory.error && <AdminNotice tone="error" onRetry={inventory.reload}>{inventory.error}</AdminNotice>}
      {activeTab === 'inventory' && inventory.loading && !inventory.data && <AdminLoading label="Loading inventory…" />}
      {activeTab === 'inventory' && inventory.data && paddles.length === 0 && (
        <AdminEmpty title="No paddles yet">Add a paddle model to start selling at the counter or online.</AdminEmpty>
      )}
      {activeTab === 'orders' && orderList.error && <AdminNotice tone="error" onRetry={orderList.reload}>{orderList.error}</AdminNotice>}
      {activeTab === 'orders' && orderList.loading && !orderList.data && <AdminLoading label="Loading orders…" />}
      {activeTab === 'orders' && orderList.data && orders.length === 0 && (
        <AdminEmpty title="No paddle orders yet">Online pickup orders and counter sales will appear here.</AdminEmpty>
      )}

      {/* Tab 1: Inventory Management */}
      {activeTab === 'inventory' && paddles.length > 0 && (
        <div className="bg-white dark:bg-[#0A1220] rounded-2xl border border-neutral-200 dark:border-white/5 overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-neutral-200 dark:border-white/5 bg-neutral-50 dark:bg-white/[0.02] text-neutral-500 dark:text-neutral-400 font-semibold uppercase tracking-wider">
                  <th className="py-3.5 px-4">Model & Visual</th>
                  <th className="py-3.5 px-4">Series</th>
                  <th className="py-3.5 px-4">Price</th>
                  <th className="py-3.5 px-4">Stock Level</th>
                  <th className="py-3.5 px-4">Quick Adjust</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-white/5">
                {paddles.map((p) => {
                  const isSoldOut = p.stockQuantity === 0;
                  const isLow = p.stockQuantity > 0 && p.stockQuantity <= 4;

                  return (
                    <tr key={p.id} className="hover:bg-neutral-50/70 dark:hover:bg-white/[0.02] transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-12 flex items-center justify-center bg-neutral-100 dark:bg-white/5 rounded-lg p-0.5 shrink-0 overflow-hidden">
                            {p.imageUrl
                              ? <img src={p.thumbnailUrl ?? p.imageUrl} alt={p.name} className="w-full h-full object-contain" />
                              : <PaddleGraphic product={p} size="sm" className="!h-10 !w-8 transform scale-75" />}
                          </div>
                          <div>
                            <div className="font-bold text-neutral-900 dark:text-white">
                              {p.name}
                              {p.color && (
                                <div className="mt-1 flex items-center gap-2 text-xs font-medium">
                                  <span className="h-4 w-4 rounded-full border" style={{ backgroundColor: p.color.hex }} />
                                  {p.color.preferred && <span>Default</span>}
                                  <button type="button" className="underline underline-offset-2"
                                    onClick={() => { setSource(p); setEditPaddle(null); }}>
                                    + Add color
                                  </button>
                                </div>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mt-1">
                              <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${p.visible
                                ? 'bg-emerald-100 text-emerald-900' : 'bg-neutral-200 text-neutral-700'}`}>
                                {p.visible ? 'Published' : 'Draft'}
                              </span>
                              <button type="button" disabled={busy || (!p.visible && p.pricePHP == null)}
                                className="text-xs font-medium underline disabled:no-underline disabled:text-neutral-400"
                                onClick={() => run(() => adminService.setPaddleVisibility(p.id, !p.visible),
                                  p.name + (p.visible ? ' hidden from shop.' : ' published in shop.'))}>
                                {p.visible ? 'Hide from shop' : p.pricePHP == null ? 'Set price to publish' : 'Publish'}
                              </button>
                            </div>
                            {p.tagline && <div className="text-[11px] text-neutral-400">{p.tagline}</div>}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span className="font-medium text-neutral-700 dark:text-neutral-300">
                          {p.series}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-neutral-900 dark:text-white">
                        {p.pricePHP == null ? <span className="text-neutral-400 font-normal">Not set</span> : formatCurrencyPHP(p.pricePHP)}
                      </td>
                      <td className="py-3 px-4">
                        <span className={`font-mono font-extrabold text-sm ${isSoldOut ? 'text-red-500' : isLow ? 'text-amber-500' : 'text-neutral-900 dark:text-white'}`}>
                          {p.stockQuantity} units
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy || p.stockQuantity <= 0}
                            aria-label={`Decrease ${p.name} stock by 1`}
                            onClick={() => handleStockAdjust(p, -1)}
                            className="w-7 h-7 rounded-lg border border-neutral-200 dark:border-white/10 hover:bg-neutral-100 dark:hover:bg-white/5 disabled:opacity-30 disabled:pointer-events-none text-xs font-bold flex items-center justify-center transition-colors"
                            title="Decrease stock by 1"
                          >
                            -1
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Increase ${p.name} stock by 1`}
                            onClick={() => handleStockAdjust(p, +1)}
                            className="w-7 h-7 rounded-lg border border-neutral-200 dark:border-white/10 hover:bg-neutral-100 dark:hover:bg-white/5 text-xs font-bold flex items-center justify-center transition-colors"
                            title="Increase stock by 1"
                          >
                            +1
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {isSoldOut ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20">
                            Sold Out
                          </span>
                        ) : isLow ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                            Low Stock
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                            In Stock
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          disabled={p.stockQuantity === 0 || p.pricePHP == null}
                          onClick={() => setSale({ product: p, quantity: 1, method: 'cash', customer: '' })}
                          title={p.pricePHP == null ? 'Set a price first' : 'Record a sale at the counter'}
                          className="px-3 py-1.5 rounded-lg bg-[#84CC16]/10 border border-[#84CC16]/30 text-xs font-semibold text-[#65A30D] dark:text-[#A3E635] disabled:opacity-40 inline-flex items-center gap-1.5"
                        >
                          <ShoppingBag size={12} strokeWidth={1.75} />
                          <span>Sell</span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${p.name}`}
                          onClick={() => handleRemove(p)}
                          className="px-2 py-1.5 rounded-lg border border-neutral-200 dark:border-white/10 text-xs text-red-500 hover:border-red-300 inline-flex items-center"
                        >
                          <Trash2 size={12} strokeWidth={1.75} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditPaddle(p)}
                          className="px-3 py-1.5 rounded-lg border border-neutral-200 dark:border-white/10 hover:border-neutral-400 dark:hover:border-white/30 text-xs font-semibold text-neutral-700 dark:text-neutral-300 transition-colors inline-flex items-center gap-1.5"
                        >
                          <PencilLine size={12} strokeWidth={1.75} />
                          <span>Edit</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Pickup Orders */}
      {activeTab === 'orders' && orders.some((o) => !o.isQr && o.paymentStatus === 'Pending') && (
        <div className="flex items-center justify-end gap-2 text-xs text-neutral-500 dark:text-neutral-400">
          <label htmlFor="order-pay-method">Record counter payments as</label>
          <select
            id="order-pay-method"
            value={orderPayMethod}
            onChange={(e) => setOrderPayMethod(e.target.value as AdminPaymentMethod)}
            className="px-2.5 py-1.5 rounded-lg border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-xs text-neutral-900 dark:text-white"
          >
            {DESK_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
          </select>
        </div>
      )}
      {activeTab === 'orders' && orders.length > 0 && (
        <div className="bg-white dark:bg-[#0A1220] rounded-2xl border border-neutral-200 dark:border-white/5 overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-neutral-200 dark:border-white/5 bg-neutral-50 dark:bg-white/[0.02] text-neutral-500 dark:text-neutral-400 font-semibold uppercase tracking-wider">
                  <th className="py-3.5 px-4">Order Code</th>
                  <th className="py-3.5 px-4">Customer</th>
                  <th className="py-3.5 px-4">Paddle Item</th>
                  <th className="py-3.5 px-4">Total Amount</th>
                  <th className="py-3.5 px-4">Payment</th>
                  <th className="py-3.5 px-4">Fulfillment Status</th>
                  <th className="py-3.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-white/5">
                {orders.map((o) => (
                  <tr key={o.id} className="hover:bg-neutral-50/70 dark:hover:bg-white/[0.02] transition-colors">
                    <td className="py-3.5 px-4 font-mono font-bold text-neutral-900 dark:text-white">
                      {o.orderCode}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-neutral-900 dark:text-white">
                        {o.customer.fullName}
                      </div>
                      <div className="text-[11px] text-neutral-400">
                        {o.customer.mobile}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-neutral-800 dark:text-neutral-200">
                        {o.quantity}x {o.productName}
                      </div>
                      <div className="text-[11px] text-neutral-400">
                        {o.productSeries}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-mono font-bold text-neutral-900 dark:text-white">
                      {formatCurrencyPHP(o.totalPricePHP)}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-medium text-neutral-800 dark:text-neutral-200">
                        {o.paymentStatus === 'Paid' ? paymentMethodLabel(o.paymentMethod) : o.isQr ? `QR · ${o.paymentCode ?? 'Payments'}` : 'Pay at pickup'}
                      </div>
                      <div className="text-[11px] text-neutral-400">
                        {o.paymentStatus}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      {o.cancelledReason === 'expired'
                        ? <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-red-500/10 text-red-600 dark:text-red-400">Expired</span>
                        : getOrderStatusBadge(o.orderStatus)}
                      {o.expiresAt && o.paymentStatus === 'Pending' && o.orderStatus !== 'Cancelled' && o.orderStatus !== 'Completed' && (
                        <div className="text-[11px] text-neutral-400 mt-1">
                          {o.isQr ? 'QR deadline' : 'Pick up by'} {new Date(o.expiresAt).toLocaleString('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="flex items-center justify-end gap-1.5 flex-wrap">
                        {o.isQr && o.orderStatus === 'Pending' && <span className="text-xs font-semibold">Review in Payments</span>}
                        {!o.isQr && o.orderStatus === 'Pending' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleOrderStatusUpdate(o.id, 'Confirmed')}
                            className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-sm"
                          >
                            Confirm
                          </button>
                        )}
                        {!o.isQr && o.paymentStatus === 'Pending' && o.orderStatus !== 'Cancelled' && o.orderStatus !== 'Completed' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleOrderPayment(o.id)}
                            className="px-2.5 py-1.5 rounded-lg border border-[#84CC16]/50 text-[#65A30D] dark:text-[#A3E635] text-xs font-bold"
                          >
                            Record Payment
                          </button>
                        )}
                        {o.orderStatus === 'Confirmed' && (
                          <button
                            type="button"
                            onClick={() => handleOrderStatusUpdate(o.id, 'Ready for Pickup')}
                            className="px-2.5 py-1.5 rounded-lg bg-[#84CC16] hover:bg-[#65A30D] text-neutral-950 text-xs font-bold shadow-sm"
                          >
                            Mark Ready
                          </button>
                        )}
                        {o.orderStatus === 'Ready for Pickup' && o.paymentStatus === 'Paid' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleOrderStatusUpdate(o.id, 'Completed')}
                            className="px-2.5 py-1.5 rounded-lg bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 text-xs font-bold shadow-sm"
                          >
                            Mark Picked Up
                          </button>
                        )}
                        {o.orderStatus === 'Completed' && (
                          <span className="text-[11px] text-neutral-400 italic">Fulfilled</span>
                        )}
                        {!o.isQr && o.orderStatus !== 'Completed' && o.orderStatus !== 'Cancelled' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => window.confirm(`Cancel order ${o.orderCode}? Stock is returned.`) && handleOrderStatusUpdate(o.id, 'Cancelled')}
                            className="px-2.5 py-1.5 rounded-lg text-xs text-red-500 hover:text-red-600"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Counter Sale */}
      {sale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
          <form onSubmit={handleCounterSale} role="dialog" aria-label="Record counter sale" className="w-full max-w-sm bg-white dark:bg-[#0B1528] rounded-2xl border border-neutral-200 dark:border-white/10 shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-neutral-900 dark:text-white">Counter Sale</h3>
              <button type="button" aria-label="Close" onClick={() => setSale(null)} className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-600 dark:hover:text-white">
                <X size={18} strokeWidth={1.75} />
              </button>
            </div>
            <p className="text-sm text-neutral-700 dark:text-neutral-300">
              {sale.product.name} · {formatCurrencyPHP(sale.product.pricePHP ?? 0)} each · {sale.product.stockQuantity} in stock
            </p>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 space-y-1.5">
                <span className="block uppercase tracking-wider">Quantity</span>
                <input
                  type="number"
                  min={1}
                  max={Math.min(20, sale.product.stockQuantity)}
                  value={sale.quantity}
                  onChange={(e) => setSale({ ...sale, quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                  className="w-full px-3 py-2 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
                />
              </label>
              <label className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 space-y-1.5">
                <span className="block uppercase tracking-wider">Paid via</span>
                <select
                  value={sale.method}
                  onChange={(e) => setSale({ ...sale, method: e.target.value as AdminPaymentMethod })}
                  className="w-full px-3 py-2 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
                >
                  {DESK_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
                </select>
              </label>
            </div>
            <label className="block text-xs font-semibold text-neutral-500 dark:text-neutral-400 space-y-1.5">
              <span className="block uppercase tracking-wider">Customer name (optional)</span>
              <input
                type="text"
                maxLength={120}
                value={sale.customer}
                onChange={(e) => setSale({ ...sale, customer: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
              />
            </label>
            <div className="flex items-center justify-between pt-1">
              <span className="font-mono font-extrabold text-[#65A30D] dark:text-[#A3E635]">
                {formatCurrencyPHP((sale.product.pricePHP ?? 0) * sale.quantity)}
              </span>
              <button type="submit" disabled={busy} className="px-5 py-2.5 rounded-xl bg-[#84CC16] hover:bg-[#65A30D] disabled:opacity-60 text-neutral-950 font-bold text-sm">
                {busy ? 'Saving…' : 'Record Sale'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit / Add Modal */}
      {editPaddle !== undefined && (
        <PaddleEditModal
          isOpen={editPaddle !== undefined}
          source={source}
          inventory={paddles}
          onClose={() => { setSource(null); setEditPaddle(undefined); }}
          onSuccess={refresh}
          paddle={editPaddle}
        />
      )}
    </div>
  );
};
