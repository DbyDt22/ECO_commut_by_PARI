import { GeoPoint } from './api';

export type LocationResult = {
  name: string;
  address?: string;
  point: GeoPoint;
};

type Listener = () => void;

let pendingResult: LocationResult | null = null;
const listeners: Set<Listener> = new Set();

export function setLocationResult(result: LocationResult | null) {
  pendingResult = result;
  for (const fn of listeners) fn();
}

export function consumeLocationResult(): LocationResult | null {
  const r = pendingResult;
  pendingResult = null;
  return r;
}

export function onLocationResult(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
