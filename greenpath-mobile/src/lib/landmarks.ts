// Well-known Colombo-area points, matching M1's demo routing graph
// (src/routing/network.ts on the backend) one-for-one. These are just
// convenient quick-picks for testing without a map — the real backend
// routes over the full OSM Colombo-metro road network now (Module 1 Step
// 4), so typing any real coordinate in range works too, not just these.
import { GeoPoint } from './api';

export type Landmark = {
  name: string;
  point: GeoPoint;
  address?: string;
};

export const COLOMBO_LANDMARKS: Landmark[] = [
  { name: 'Colombo Fort', point: { lat: 6.9271, lng: 79.8612 } },
  { name: 'Town Hall', point: { lat: 6.9147, lng: 79.8728 } },
  { name: 'Borella', point: { lat: 6.9061, lng: 79.8737 } },
  { name: 'Rajagiriya', point: { lat: 6.9007, lng: 79.8995 } },
  { name: 'Kirulapone', point: { lat: 6.8905, lng: 79.8565 } },
  { name: 'Maradana', point: { lat: 6.9344, lng: 79.8428 } },
  { name: 'Slave Island', point: { lat: 6.9219, lng: 79.8561 } },
];
