// Shared helpers for the Activity and Database pages.
import type { DbColumn } from './types';

// Where an entry's "target" link goes.
export function entityLink(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  const table: Record<string, string> = {
    trip: 'trips',
    user: 'users',
    booking: 'bookings',
    vehicle: 'vehicles',
    alert: 'safety_alerts',
    contact: 'emergency_contacts',
  };
  if (type === 'trip' || type === 'trips') return `/trips/${id}`;
  if (type === 'table') return `/database/${id}`;
  const name = table[type] ?? type;
  return /^[a-z_]+$/.test(name) ? `/database/${name}/${encodeURIComponent(id)}` : null;
}


// How a value reads in the table and the drawer.
export function displayValue(column: DbColumn, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (column.kind === 'datetime') {
    const d = new Date(String(value));
    return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' });
  }
  if (column.kind === 'json') return JSON.stringify(value);
  return String(value);
}

