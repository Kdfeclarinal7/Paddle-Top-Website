export interface WalkInSlot {
  time: string;
  status: 'Open' | 'Booked' | 'Held' | 'Closed' | 'Past';
  price: number | null;
}

export function unavailableReason(slot: WalkInSlot) {
  if (slot.status !== 'Open') return slot.status;
  return slot.price == null ? 'Rate missing' : '';
}

// Stop at the first conflict. An end exactly on a blocked hour is valid.
export function walkInDurations(slots: WalkInSlot[], start: string) {
  const options: { hours: number; end: string; total: number }[] = [];
  const first = slots.findIndex(s => s.time === start);
  if (first < 0) return options;
  let cents = 0;
  let hour = Number(start.slice(0, 2));
  for (const slot of slots.slice(first)) {
    if (slot.time !== String(hour).padStart(2, '0') + ':00' || unavailableReason(slot)) break;
    cents += Math.round(Number(slot.price) * 100);
    hour++;
    options.push({ hours: options.length + 1, end: String(hour).padStart(2, '0') + ':00', total: cents / 100 });
  }
  return options;
}
