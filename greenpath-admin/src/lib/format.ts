import type { GeoPoint } from './api';

export function formatDateTime(iso: string | Date): string {
  const d = new Date(iso);
  return d.toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export function formatTime(iso: string | Date): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function formatDay(isoDay: string): string {
  // "2026-12-05" -> "Sat 5"
  const [y, m, d] = isoDay.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', day: 'numeric' });
}

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export function formatDistance(meters: number | null | undefined): string {
  if (meters == null) return '—';
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

// Same Colombo landmarks the mobile app uses, so places read the same way.
export const LANDMARKS: Array<{ name: string; point: GeoPoint }> = [
  { name: 'Colombo Fort', point: { lat: 6.9271, lng: 79.8612 } },
  { name: 'Town Hall', point: { lat: 6.9147, lng: 79.8728 } },
  { name: 'Borella', point: { lat: 6.9061, lng: 79.8737 } },
  { name: 'Rajagiriya', point: { lat: 6.9007, lng: 79.8995 } },
  { name: 'Kirulapone', point: { lat: 6.8905, lng: 79.8565 } },
  { name: 'Maradana', point: { lat: 6.9344, lng: 79.8428 } },
  { name: 'Slave Island', point: { lat: 6.9219, lng: 79.8561 } },
];

function haversine(a: GeoPoint, b: GeoPoint): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(toRad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(toRad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

export function placeName(p: GeoPoint): string {
  let best: { name: string; d: number } | null = null;
  for (const l of LANDMARKS) {
    const d = haversine(p, l.point);
    if (!best || d < best.d) best = { name: l.name, d };
  }
  return best && best.d <= 600 ? best.name : `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
}

export const STATUS_LABEL: Record<string, string> = {
  scheduled: 'Scheduled',
  in_progress: 'Live',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

// 123456 -> "LKR 1,234.56" (whole rupees drop the ".00"); sign adds "+".
export function formatLkr(cents: number, sign = false): string {
  const abs = Math.abs(cents);
  const rupees = Math.floor(abs / 100).toLocaleString('en-US');
  const rest = abs % 100;
  const body = rest === 0 ? rupees : `${rupees}.${String(rest).padStart(2, '0')}`;
  return `${cents < 0 ? '−' : sign && cents > 0 ? '+' : ''}LKR ${body}`;
}

export const KIND_LABEL = {
  topup: 'Top-up (demo)',
  employer_credit: 'Employer credit',
  ride_fare: 'Ride fare',
  ride_earning: 'Fuel share received',
} as const;

export const LEVEL_LABEL = { warning: 'Off route', admin_alert: 'Admin alert', sos: 'SOS' } as const;

// 1536 -> "1.5 KB"
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

// 12900 -> "12,900"; compact: 12900 -> "12.9K"
export function formatNumber(value: number | null | undefined, compact = false): string {
  if (value === null || value === undefined) return '—';
  if (compact && Math.abs(value) >= 10_000) {
    return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  }
  return value.toLocaleString('en-US');
}
