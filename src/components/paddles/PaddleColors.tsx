import React from 'react';
import type { PaddleProduct } from '../../types/paddle';

export const familyKey = (p: PaddleProduct) => p.color?.familyId ?? p.id;

export function groupPaddles(items: PaddleProduct[]) {
  const groups = new Map<string, PaddleProduct[]>();
  for (const item of items) {
    const key = familyKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return Array.from(groups.values(), group => group.sort((a, b) =>
    Number(!a.stockQuantity) - Number(!b.stockQuantity) ||
    Number(!!b.color?.preferred) - Number(!!a.color?.preferred)));
}

export function PaddleColors({ product, options, select }: {
  product: PaddleProduct; options: PaddleProduct[]; select: (p: PaddleProduct) => void;
}) {
  if (!product.color) return null;
  return (
    <div className="my-3" role="group" aria-label="Choose color">
      <div className="text-xs text-neutral-600 dark:text-neutral-300" aria-live="polite">
        Color · <strong>{product.color.name}</strong>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map(option => {
          const active = product.id === option.id;
          const sold = option.stockQuantity === 0;
          return (
            <button type="button" key={option.id} aria-pressed={active}
              onClick={() => select(option)}
              className={`flex min-h-10 max-w-full items-center gap-2 rounded-xl border px-2.5 py-2 text-xs font-medium text-neutral-900 dark:text-white focus-visible:outline-2 focus-visible:outline-lime-500 ${active
                ? 'border-lime-600 bg-lime-50 dark:border-lime-400 dark:bg-lime-400/10'
                : 'border-neutral-300 dark:border-white/20'}`}>
              <span className="h-5 w-5 shrink-0 rounded-full border border-black/20 ring-1 ring-white/40"
                style={{ backgroundColor: option.color?.hex }} />
              <span className="text-left [overflow-wrap:anywhere]">{option.color?.name}
                {sold && <small className="block text-[10px]">Sold out</small>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
