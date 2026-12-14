import React, { useState } from 'react';
import { X } from 'lucide-react';
import { PaddleProduct } from '../../../types/paddle';
import { adminService } from '../../../services/adminService';

interface PaddleEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  paddle?: PaddleProduct | null; // if null, create new
}

export const PaddleEditModal: React.FC<PaddleEditModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  paddle
}) => {
  const isEditing = Boolean(paddle);

  const [name, setName] = useState<string>(paddle?.name || '');
  const [series, setSeries] = useState<string>(paddle?.series || '');
  const [tagline, setTagline] = useState<string>(paddle?.tagline || '');
  const [description, setDescription] = useState<string>(paddle?.description || '');
  const [price, setPrice] = useState<string>(paddle?.pricePHP == null ? '' : String(paddle.pricePHP));
  const [stockQuantity, setStockQuantity] = useState<number>(paddle?.stockQuantity ?? 0);
  const [imageUrl, setImageUrl] = useState<string>(paddle?.imageUrl || '');
  const [featured, setFeatured] = useState<boolean>(paddle?.featured ?? false);
  const [visible, setVisible] = useState<boolean>(paddle?.visible ?? false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!name.trim()) return;
    const pricePHP = price.trim() === '' ? null : Number(price);
    if (visible && pricePHP == null) {
      setErrorMsg('Set a price before making this paddle visible in the shop.');
      return;
    }
    if (imageUrl.trim() && !/^https:\/\//i.test(imageUrl.trim())) {
      setErrorMsg('Image URL must start with https:// (use a licensed image you host).');
      return;
    }

    const item: PaddleProduct = {
      id: paddle?.id || '',
      slug: paddle?.slug || '',
      name: name.trim(),
      series: series.trim(),
      tagline: tagline.trim(),
      shortDescription: tagline.trim(),
      description: description.trim(),
      pricePHP,
      stockQuantity,
      stockStatus: paddle?.stockStatus || 'SOLD_OUT',
      visible,
      featured,
      imageUrl: imageUrl.trim() || null,
      specifications: paddle?.specifications || {
        weight: '', surface: '', core: '', coreThickness: '', gripSize: '', shape: '', balancePoint: '', playStyle: ''
      },
      themeColor: paddle?.themeColor || { face: '#0A1120', bezel: '#84CC16', accent: '#A3E635' }
    };

    setSaving(true);
    try {
      const saved = await adminService.savePaddleProduct(item, !isEditing);
      // Stock moves only through admin_adjust_paddle_stock so concurrent sales are never overwritten.
      const delta = Math.max(0, stockQuantity) - (paddle?.stockQuantity ?? 0);
      if (delta !== 0) await adminService.adjustPaddleStock(saved.id, delta);
      onSuccess();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save paddle.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm overflow-y-auto">
      <div className="relative w-full max-w-lg bg-white dark:bg-[#0B1528] rounded-2xl border border-neutral-200 dark:border-white/10 shadow-2xl overflow-hidden my-8">
        <div className="px-6 py-5 border-b border-neutral-200 dark:border-white/10 flex items-center justify-between bg-neutral-50/50 dark:bg-white/[0.02]">
          <div>
            <h3 className="text-lg font-bold text-neutral-900 dark:text-white">
              {isEditing ? 'Edit Paddle Model' : 'Add New Paddle Model'}
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              Manage inventory details, price, and showcase visibility
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-600 dark:hover:text-white"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMsg && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 text-xs">
              {errorMsg}
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
              Model Name *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. PT Sample Paddle Apex"
              className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#84CC16]"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                Series
              </label>
              <input
                type="text"
                aria-label="Series"
                maxLength={60}
                value={series}
                onChange={(e) => setSeries(e.target.value)}
                placeholder="e.g. Pro Series"
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                Price (PHP)
              </label>
              <input
                type="number"
                aria-label="Price in PHP"
                min={0}
                step="0.01"
                value={price}
                placeholder="Not set"
                onChange={(e) => setPrice(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                Stock Quantity (Units)
              </label>
              <input
                type="number"
                aria-label="Stock quantity"
                min={0}
                value={stockQuantity}
                onChange={(e) => setStockQuantity(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
              />
              <span className="text-[11px] text-neutral-400 mt-1 block">
                {stockQuantity === 0 ? 'Stock 0 shows as sold out' : `${stockQuantity} units available`}
              </span>
            </div>

            <div className="flex flex-col justify-center space-y-2 pt-3">
              <label className="flex items-center gap-2 cursor-pointer text-xs text-neutral-700 dark:text-neutral-300">
                <input
                  type="checkbox"
                  checked={featured}
                  onChange={(e) => setFeatured(e.target.checked)}
                  className="rounded text-[#84CC16] focus:ring-[#84CC16]"
                />
                <span>Featured Showcase</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-xs text-neutral-700 dark:text-neutral-300">
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={(e) => setVisible(e.target.checked)}
                  className="rounded text-[#84CC16] focus:ring-[#84CC16]"
                />
                <span>Visible in Public Shop</span>
              </label>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
              Tagline / Subtitle
            </label>
            <input
              type="text"
              aria-label="Tagline"
              maxLength={200}
              value={tagline}
              onChange={(e) => setTagline(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
            />
          </div>

          <div>
            <label htmlFor="paddle-description" className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
              Description
            </label>
            <textarea
              id="paddle-description"
              rows={3}
              maxLength={5000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
            />
          </div>

          <div>
            <label htmlFor="paddle-image" className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
              Product Photo URL (optional)
            </label>
            <input
              id="paddle-image"
              type="url"
              value={imageUrl}
              placeholder="https://… (an image you own or are licensed to use)"
              onChange={(e) => setImageUrl(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
            />
            <span className="text-[11px] text-neutral-400 mt-1 block">Without a photo, the shop shows a labeled illustration.</span>
          </div>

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
              disabled={saving}
              className="disabled:opacity-60 px-6 py-2.5 rounded-xl bg-[#84CC16] hover:bg-[#65A30D] text-neutral-950 font-bold text-sm shadow-md transition-all active:scale-[0.98]"
            >
              {saving ? 'Saving…' : isEditing ? 'Save Changes' : 'Create Paddle'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
