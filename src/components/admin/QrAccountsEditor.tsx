import React, { useEffect, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { adminService, useAsync, type AdminQrAccount } from '../../services/adminService';
import { qrImageUrl } from '../../services/bookingService';
import { AdminLoading, AdminNotice } from './AdminStates';

const inputClass = 'w-full px-3 py-2 rounded-lg border border-neutral-300 dark:border-white/10 bg-neutral-50 dark:bg-[#070D18] text-sm';
type Draft = Omit<AdminQrAccount, 'id' | 'image_path'> & { id: string | null; image_path: string | null };

// One QR account (GCash, BDO, ...). Images are uploaded here only; never put them in the code.
const AccountRow: React.FC<{ account: Draft; onSaved: () => void }> = ({ account, onSaved }) => {
  const [draft, setDraft] = useState(account);
  const [image, setImage] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = account.id ?? 'new';
  const preview = useMemo(() => (image ? URL.createObjectURL(image) : null), [image]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminService.saveQrAccount(draft, image);
      setImage(null);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the QR account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} className="p-4 rounded-xl border border-neutral-200 dark:border-white/10 flex flex-col sm:flex-row gap-4">
      <div className="w-28 h-28 shrink-0 rounded-lg border border-dashed border-neutral-300 dark:border-white/15 bg-white flex items-center justify-center overflow-hidden">
        {preview ? <img src={preview} alt="New QR preview" className="object-contain w-full h-full" />
          : draft.image_path ? <img src={qrImageUrl(draft.image_path)} alt={`${draft.label} QR`} className="object-contain w-full h-full" />
          : <span className="text-[11px] text-neutral-400 text-center px-2">No image yet</span>}
      </div>
      <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="text-xs font-semibold">Label (shown to customers)
          <input className={inputClass} required maxLength={60} value={draft.label} placeholder="GCash"
            onChange={(e) => setDraft({ ...draft, label: e.target.value })} />
        </label>
        <label className="text-xs font-semibold">Account name
          <input className={inputClass} maxLength={120} value={draft.account_name ?? ''} placeholder="As shown in the app"
            onChange={(e) => setDraft({ ...draft, account_name: e.target.value })} />
        </label>
        <label className="text-xs font-semibold">{draft.image_path ? 'Replace QR image' : 'QR image'} (PNG, JPEG or WebP, max 2 MB)
          <input id={`qr-image-${id}`} className={inputClass} type="file" accept="image/png,image/jpeg,image/webp" required={!draft.image_path}
            onChange={(e) => setImage(e.target.files?.[0] ?? null)} />
        </label>
        <div className="flex items-end gap-4">
          <label className="text-xs font-semibold">Order
            <input className={`${inputClass} w-20`} type="number" value={draft.sort_order}
              onChange={(e) => setDraft({ ...draft, sort_order: Number(e.target.value) })} />
          </label>
          <label className="flex items-center gap-2 text-xs font-semibold pb-2">
            <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
            Offer to customers
          </label>
        </div>
        <div className="sm:col-span-2 flex items-center gap-3">
          <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg bg-[#84CC16] text-neutral-950 text-xs font-bold disabled:opacity-50">
            {busy ? 'Saving…' : account.id ? 'Save account' : 'Add account'}
          </button>
          {error && <span role="alert" className="text-xs text-rose-600 dark:text-rose-400">{error}</span>}
        </div>
      </div>
    </form>
  );
};

export const QrAccountsEditor: React.FC = () => {
  const accounts = useAsync(() => adminService.getQrAccounts(), []);
  const [adding, setAdding] = useState(false);

  if (accounts.error) return <AdminNotice tone="error" onRetry={accounts.reload}>{accounts.error}</AdminNotice>;
  if (!accounts.data) return <AdminLoading label="Loading QR accounts…" />;
  return (
    <div className="space-y-3">
      {accounts.data.map((a) => (
        <AccountRow key={`${a.id}-${a.image_path}`} account={a} onSaved={accounts.reload} />
      ))}
      {adding ? (
        <AccountRow account={{ id: null, label: '', account_name: '', image_path: null, enabled: true, sort_order: accounts.data.length }}
          onSaved={() => { setAdding(false); accounts.reload(); }} />
      ) : (
        <button type="button" onClick={() => setAdding(true)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#3F6212] dark:text-[#A3E635]">
          <Plus size={14} /> Add a QR account
        </button>
      )}
    </div>
  );
};
