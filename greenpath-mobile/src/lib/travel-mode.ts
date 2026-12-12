// Passenger / Driver travel mode. Every employee can both book and offer
// seats; the mode is only which view Home shows by default. Stored on the
// backend (users.preferred_mode) so it follows the user to a new phone.
// null = never chosen -> Home shows the "How are you travelling?" sheet.
import { apiRequest } from './api';

export type TravelMode = 'passenger' | 'driver';

export async function saveTravelMode(token: string, mode: TravelMode): Promise<boolean> {
  const result = await apiRequest('/api/auth/me/mode', {
    method: 'PATCH',
    token,
    body: { mode },
  });
  return result.ok;
}

// Passenger's default ride type — set on the "How do you want to ride?"
// sheet and by the Carpool | Shuttle switch on Find a Ride. Filters search
// results; a passenger can still book either kind.
export type RideType = 'carpool' | 'shuttle';

export async function saveRideType(token: string, rideType: RideType): Promise<boolean> {
  const result = await apiRequest('/api/auth/me/ride-type', {
    method: 'PATCH',
    token,
    body: { rideType },
  });
  return result.ok;
}
