import React, { useEffect, useState } from 'react';
import { preparePaddlePhoto, type PaddlePhoto } from '../../../services/paddlePhotos';
import { X, Upload } from 'lucide-react';
import { PaddleProduct } from '../../../types/paddle';
import { cleanSpecifications, specificationFields } from '../../../paddleSpecifications';
import { adminService } from '../../../services/adminService';

interface PaddleEditModalProps {
  inventory: PaddleProduct[];
  source: PaddleProduct | null;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  paddle?: PaddleProduct | null; // if null, create new
}

export const PaddleEditModal: React.FC<PaddleEditModalProps> = ({
  isOpen, inventory, source,
  onClose,
  onSuccess,
  paddle
}) => {
  const isEditing = Boolean(paddle);

  const original = source ?? paddle;
  const [withColor, setWithColor] = useState(!!original?.color);
  const [color, setColor] = useState(paddle?.color?.name ?? '');
  const [hex, setHex] = useState(paddle?.color?.hex ?? '#0d9488');
  const [preferred, setPreferred] = useState(paddle?.color?.preferred ?? false);
  const [override, setOverride] = useState(String(paddle?.color?.override ?? ''));
  const [linkId, setLinkId] = useState(source?.id ?? '');
  const linked = inventory.find(item => item.id === linkId);
  const families = inventory.filter((item, i) => item.color &&
    inventory.findIndex(other => other.color?.familyId === item.color?.familyId) === i);
  const [name, setName] = useState(original?.color?.model ?? paddle?.name ?? '');
  const [series, setSeries] = useState<string>(original?.series || '');
  const [tagline, setTagline] = useState<string>(paddle?.tagline || '');
  const [description, setDescription] = useState<string>(original?.description || '');
  const [specs, setSpecs] = useState(() => cleanSpecifications(original?.specifications));
  const [price, setPrice] = useState<string>(String(original?.color?.basePrice ?? original?.pricePHP ?? ''));
  const [stockQuantity, setStockQuantity] = useState<number>(paddle?.stockQuantity ?? 0);
  const [imageUrl, setImageUrl] = useState<string>(paddle?.imageUrl || '');
  const [featured, setFeatured] = useState<boolean>(paddle?.featured ?? false);
  // Only new, priced products default to published. An explicit draft stays hidden.
  const [visibilityChoice, setVisibilityChoice] = useState<boolean | undefined>(paddle?.visible);
  const visible = visibilityChoice ?? (price.trim() !== '' && Number(price) >= 0);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [photo, setPhoto] = useState<PaddlePhoto | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [preview, setPreview] = useState('');
  const [photoError, setPhotoError] = useState('');
  const managed = Boolean(paddle?.photoId && paddle.imageUrl === imageUrl);

  useEffect(() => {
    const url = photo ? URL.createObjectURL(photo.detail) : '';
    setPreview(url);
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [photo]);

  if (!isOpen) return null;

  const choosePhoto = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setPreparing(true);
    setPhotoError('');
    try {
      setPhoto(await preparePaddlePhoto(file));
      setImageUrl('');
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Could not read this photo.');
    } finally {
      setPreparing(false);
    }
  };

  const canPreviewLink = managed || /^https:\/\//i.test(imageUrl.trim());
  const previewUrl = photo ? preview : canPreviewLink ? imageUrl.trim() : '';


  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (saving || preparing || (!linked && !name.trim())) return;
    const pricePHP = price.trim() === '' ? null : Number(price);
    if ((visible || withColor) && pricePHP == null && !linked) {
      setErrorMsg('Set a price before making this paddle visible in the shop.');
      return;
    }
    if (!managed && imageUrl.trim() && !/^https:\/\//i.test(imageUrl.trim())) {
      setErrorMsg('Image URL must start with https:// (use a licensed image you host).');
      return;
    }

    const item: PaddleProduct = {
      id: paddle?.id || '',
      slug: paddle?.slug || '',
      name: name.trim(),
      color: withColor ? {
        familyId: paddle?.color?.familyId, name: color.trim(), hex, preferred, model: name.trim(),
        linkId: linkId || undefined, basePrice: linked?.color?.basePrice ?? pricePHP ?? 0,
        override: override === '' ? null : Number(override),
      } : undefined,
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
      specifications: cleanSpecifications(specs),
      themeColor: paddle?.themeColor || { face: '#0A1120', bezel: '#84CC16', accent: '#A3E635' }
    };

    setSaving(true);
    try {
      const saved = await adminService.savePaddleProduct(item, paddle ?? null, photo);
      // Stock moves only through admin_adjust_paddle_stock so concurrent sales are never overwritten.
      const delta = Math.max(0, stockQuantity) - (paddle?.stockQuantity ?? 0);
      if (!item.color && delta !== 0) await adminService.adjustPaddleStock(saved.id, delta);
      onSuccess();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save paddle.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 bg-black/70 backdrop-blur-sm overflow-y-auto">
      <div className="relative self-center-safe w-full max-w-lg bg-white dark:bg-[#0B1528] rounded-2xl border border-neutral-200 dark:border-white/10 shadow-2xl overflow-hidden my-8">
        <div className="px-6 py-5 border-b border-neutral-200 dark:border-white/10 flex items-center justify-between bg-neutral-50/50 dark:bg-white/[0.02]">
          <div>
            <h3 className="text-lg font-bold text-neutral-900 dark:text-white">
              {source ? 'Add Color Variation' : isEditing ? 'Edit Paddle Model' : 'Add New Paddle Model'}
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              Manage inventory details, price, and showcase visibility
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-600 dark:hover:text-white"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
              Model Name *
            </label>
            <input
              type="text"
              required
              disabled={!!linked}
              value={linked?.color?.model ?? name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. PT Sample Paddle Apex"
              className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#84CC16]"
            />
          </div>

          <fieldset className="space-y-3 rounded-xl border border-neutral-200 p-4 text-sm dark:border-white/15 dark:text-white">
            <legend className="px-1 font-semibold">Color variations</legend>
            {!original?.color && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={withColor}
                  onChange={e => { setWithColor(e.target.checked); setLinkId(''); }} />
                Sell this paddle by color
              </label>
            )}
            {withColor && (
              <>
                {!original?.color && families.length > 0 && (
                  <label className="block">Group with
                    <select className="mt-1 w-full rounded-lg border bg-white p-2 dark:bg-[#070D18]"
                      value={linkId} onChange={e => {
                        const id = e.target.value;
                        setLinkId(id);
                        const base = inventory.find(p => p.id === id)?.color?.basePrice;
                        setOverride(id && paddle?.pricePHP != null && paddle.pricePHP !== base ? String(paddle.pricePHP) : '');
                      }}>
                      <option value="">Start a new model</option>
                      {families.map(item => <option key={item.id} value={item.id}>{item.color?.model}</option>)}
                    </select>
                  </label>
                )}
                <p className="text-xs leading-5 text-neutral-600 dark:text-neutral-300">
                  {linked ? 'Uses the selected model’s name, series, base price, description and specifications. This color has its own photo, tagline and stock.'
                    : 'Name, series, base price, description and specs apply to all colors. Save the first color, then choose + Add color in inventory.'}
                </p>
                <div className="flex items-end gap-3">
                  <label className="min-w-0 flex-1">Color name
                    <input required maxLength={40} value={color} onChange={e => setColor(e.target.value)}
                      placeholder="e.g. Dark Cherry" className="mt-1 w-full rounded-lg border bg-transparent p-2" />
                  </label>
                  <label>Swatch
                    <input type="color" value={hex} onChange={e => setHex(e.target.value)}
                      className="mt-1 block h-10 w-16 cursor-pointer rounded-lg border bg-transparent p-1" />
                  </label>
                </div>
                <label className="block">Color price override (PHP)
                  <input type="number" min="0" step="0.01" value={override} onChange={e => setOverride(e.target.value)}
                    placeholder="Use model price" className="mt-1 w-full rounded-lg border bg-transparent p-2" />
                </label>
                {(linked || paddle?.color) && (
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={preferred} onChange={e => setPreferred(e.target.checked)} />
                    Show this color first when in stock
                  </label>
                )}
              </>
            )}
          </fieldset>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                Series
              </label>
              <input
                type="text"
                aria-label="Series"
                maxLength={60}
                disabled={!!linked}
                value={linked?.series ?? series}
                onChange={(e) => setSeries(e.target.value)}
                placeholder="e.g. Pro Series"
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1.5">
                {withColor ? 'Model Price (PHP)' : 'Price (PHP)'}
              </label>
              <input
                type="number"
                aria-label="Price in PHP"
                min={0}
                step="0.01"
                disabled={!!linked}
                value={linked?.color?.basePrice ?? price}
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
                  onChange={(e) => setVisibilityChoice(e.target.checked)}
                  className="rounded text-[#84CC16] focus:ring-[#84CC16]"
                />
                <span className="font-semibold">Visible in Public Shop</span>
              </label>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {visible ? 'Customers will see this paddle when you save.' : 'Draft only. Customers cannot see it.'}
              </p>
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
              disabled={!!linked}
              value={linked?.description ?? description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white"
            />
          </div>

          <fieldset disabled={saving || !!linked} className="min-w-0 space-y-3">
            <legend className="text-sm font-semibold text-neutral-900 dark:text-white">
              Product Specifications (optional)
            </legend>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              Leave a field blank to hide it in the shop. Include units for measurements.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {specificationFields.map(([key, label, example]) => (
                <label key={key} className="min-w-0 text-xs font-medium text-neutral-700 dark:text-neutral-300">
                  {label}
                  <input
                    type="text"
                    value={(linked?.specifications ?? specs)[key] ?? ''}
                    placeholder={`e.g. ${example}`}
                    onChange={(event) => {
                      const value = event.target.value;
                      setSpecs(previous => ({ ...previous, [key]: value }));
                    }}
                    className="mt-1.5 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm text-neutral-900 dark:border-white/10 dark:bg-[#070D18] dark:text-white"
                  />
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset disabled={preparing || saving} className="space-y-2">
            <legend className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
              Product photo (optional)
            </legend>
            <div className="flex items-center gap-3">
              {previewUrl && (
                <img src={previewUrl} alt="Paddle photo preview" referrerPolicy="no-referrer"
                  className="h-24 w-20 shrink-0 rounded-xl border border-neutral-200 dark:border-white/10 object-contain" />
              )}
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="relative inline-flex items-center gap-2 rounded-lg bg-lime-100 px-3 py-2 text-xs font-bold text-lime-950 focus-within:ring-2 focus-within:ring-lime-500">
                    <Upload size={14} aria-hidden="true" />
                    {preparing ? 'Preparing…' : previewUrl ? 'Replace photo' : 'Upload photo'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Upload paddle photo"
                      className="absolute inset-0 w-full opacity-0 cursor-pointer" onChange={choosePhoto} />
                  </label>
                  {(photo || imageUrl) && (
                    <button type="button" className="text-xs font-medium text-rose-600 dark:text-rose-400"
                      onClick={() => { setPhoto(null); setImageUrl(''); setPhotoError(''); }}>
                      Remove photo
                    </button>
                  )}
                </div>
                <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
                  JPG, PNG or WebP up to 20 MB. Saved photos are public, even for hidden models.
                </p>
              </div>
            </div>
            {photoError && <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">{photoError}</p>}
            {!photo && !managed && (
              <input id="paddle-image" type="url" aria-label="Product Photo URL (optional)" value={imageUrl}
                placeholder="Or paste an https:// image link"
                onChange={(e) => { setImageUrl(e.target.value); setPhotoError(''); }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-neutral-300 dark:border-white/10 bg-white dark:bg-[#070D18] text-sm text-neutral-900 dark:text-white" />
            )}
          </fieldset>

          {errorMsg && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 text-xs">
              {errorMsg}
            </div>
          )}
          <div className="pt-2 flex items-center justify-end gap-3">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl text-sm font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/5 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || preparing}
              className="disabled:opacity-60 px-6 py-2.5 rounded-xl bg-[#84CC16] hover:bg-[#65A30D] text-neutral-950 font-bold text-sm shadow-md transition-all active:scale-[0.98]"
            >
              {saving ? 'Saving…' : source ? 'Save Color' : isEditing ? 'Save Changes' : 'Create Paddle'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
