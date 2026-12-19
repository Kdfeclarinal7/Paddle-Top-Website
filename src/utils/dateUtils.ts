// Date utilities for PADDLE TOP booking flow

export function getTodayString(): string {
  // Venue-local date regardless of the customer's device timezone.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return value('year') + '-' + value('month') + '-' + value('day');
}

export function parseDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function formatDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(dateStr: string, days: number): string {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() + days);
  return formatDateString(d);
}

export function formatDisplayDate(dateStr: string): string {
  const d = parseDate(dateStr);
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatShortDate(dateStr: string): {
  dayName: string;
  dayNumber: number;
  monthName: string;
  isToday: boolean;
} {
  const d = parseDate(dateStr);
  const todayStr = getTodayString();
  return {
    dayName: d.toLocaleDateString('en-US', { weekday: 'short' }),
    dayNumber: d.getDate(),
    monthName: d.toLocaleDateString('en-US', { month: 'short' }),
    isToday: dateStr === todayStr,
  };
}

export function getDatesWindow(startDateStr: string, daysCount = 14): string[] {
  const dates: string[] = [];
  for (let i = 0; i < daysCount; i++) {
    dates.push(addDays(startDateStr, i));
  }
  return dates;
}

// The venue limit counts days AFTER today. Fourteen is only the strip width.
export function getBookingCalendar(today: string, selected: string, daysAhead: number | null) {
  const last = daysAhead === null ? null : addDays(today, daysAhead);
  const date = selected < today ? today : last && selected > last ? last : selected;
  const count = 14;
  // Keep nearby dates on both sides and fill the strip at the two boundaries.
  let start = addDays(date, -Math.floor((count - 1) / 2));
  if (last && addDays(start, count - 1) > last) start = addDays(last, 1 - count);
  if (start < today) start = today;

  return {
    date,
    dates: getDatesWindow(start, count).filter(day => !last || day <= last),
    nextDate: date === last ? null : addDays(date, 1),
  };
}
