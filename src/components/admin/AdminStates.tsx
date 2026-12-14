import React from 'react';
import { RefreshCw } from 'lucide-react';

// Shared Owner Desk loading / notice / empty states.
export const AdminLoading: React.FC<{ label?: string }> = ({ label = 'Loading…' }) => (
  <div role="status" className="p-10 rounded-2xl bg-white dark:bg-[#0A1220] border border-neutral-200 dark:border-white/5 flex items-center justify-center gap-3 text-sm text-neutral-500 dark:text-neutral-400">
    <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
    {label}
  </div>
);

const TONES = {
  error: 'border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-300',
  warning: 'border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-950/20 text-amber-800 dark:text-amber-200',
  success: 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-300',
  info: 'border-neutral-200 dark:border-white/10 bg-white dark:bg-[#0A1220] text-neutral-600 dark:text-neutral-300',
};

export const AdminNotice: React.FC<{
  tone?: keyof typeof TONES; onRetry?: () => void; children: React.ReactNode;
}> = ({ tone = 'info', onRetry, children }) => (
  <div role={tone === 'error' ? 'alert' : 'status'}
    className={`px-4 py-3 rounded-xl border text-sm flex items-center justify-between gap-3 ${TONES[tone]}`}>
    <span>{children}</span>
    {onRetry && (
      <button type="button" onClick={onRetry} className="shrink-0 font-semibold underline cursor-pointer">Retry</button>
    )}
  </div>
);

export const AdminEmpty: React.FC<{ title: string; children?: React.ReactNode }> = ({ title, children }) => (
  <div className="py-12 px-6 text-center rounded-2xl border border-dashed border-neutral-300 dark:border-white/10 bg-white/60 dark:bg-white/[0.02]">
    <p className="font-semibold text-neutral-800 dark:text-neutral-200">{title}</p>
    {children && <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400 max-w-md mx-auto">{children}</p>}
  </div>
);
