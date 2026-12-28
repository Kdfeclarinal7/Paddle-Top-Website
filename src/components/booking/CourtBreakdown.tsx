import React from 'react';
import type { HeldCourt } from '../../services/bookingService';

const time = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', weekday: 'short', month: 'short', day: 'numeric' });

export function CourtBreakdown({ items }: { items: HeldCourt[] }) {
  return (
    <span className="block space-y-1 text-sm" data-testid="court-breakdown">
      <strong className="block">{day.format(new Date(items[0].starts_at))} · {items.length} courts</strong>
      {items.map(item => (
        <span key={item.court_id} className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span>{item.court_name} · {time.format(new Date(item.starts_at))} – {time.format(new Date(item.ends_at))}</span>
          <span className="font-mono">₱{item.total_price_php.toLocaleString('en-PH')}</span>
        </span>
      ))}
    </span>
  );
}
