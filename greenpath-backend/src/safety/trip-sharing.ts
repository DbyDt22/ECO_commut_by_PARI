// Module 4: "Share my trips with my emergency contacts".
// When a trip starts, everyone on board who turned this on has their
// emergency contacts emailed (vehicle, driver, route, expected arrival);
// when it ends, they get "arrived safely". Fire-and-forget: email must
// never delay or fail the trip itself.
import { pool } from '../db/client.js';
import { sendSafetyNoticeEmail } from '../email/mailer.js';
import { contactsForUsers } from './emergency-contacts.js';
import { usersSharingTrips } from './safety-preferences.js';

type TripInfo = {
  driver_id: string;
  driver_name: string;
  plate: string;
  model: string;
  origin_lat: number;
  origin_lng: number;
  destination_lat: number;
  destination_lng: number;
  started_at: Date | null;
  route_time_seconds: number | null;
};

const mapLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

export async function notifyTripShare(tripId: string, event: 'started' | 'ended'): Promise<number> {
  const tripResult = await pool.query<TripInfo>(
    `SELECT trips.driver_id, users.full_name AS driver_name, vehicles.plate, vehicles.model,
            trips.origin_lat, trips.origin_lng, trips.destination_lat, trips.destination_lng,
            trips.started_at, trips.route_time_seconds
     FROM trips
     JOIN users ON users.id = trips.driver_id
     JOIN vehicles ON vehicles.id = trips.vehicle_id
     WHERE trips.id = $1`,
    [tripId],
  );
  const trip = tripResult.rows[0];
  if (!trip) return 0;

  const riders = await pool.query<{ rider_id: string }>(
    `SELECT rider_id FROM bookings WHERE trip_id = $1 AND status = 'confirmed'`,
    [tripId],
  );
  const onBoard = [trip.driver_id, ...riders.rows.map((r) => r.rider_id)];
  const sharing = await usersSharingTrips(onBoard);
  if (sharing.length === 0) return 0;

  const contacts = await contactsForUsers(sharing);
  const eta =
    trip.started_at && trip.route_time_seconds
      ? new Date(trip.started_at.getTime() + trip.route_time_seconds * 1000)
      : null;

  let sent = 0;
  for (const contact of contacts) {
    if (!contact.email) continue;
    const isDriver = contact.userId === trip.driver_id;
    const lines =
      event === 'started'
        ? [
            `${contact.userName} has started a ${isDriver ? 'trip as the driver' : 'shared ride'} with ECO COMMUTE.`,
            `Vehicle: ${trip.model || 'Vehicle'} ${trip.plate}${isDriver ? '' : `, driven by ${trip.driver_name}`}`,
            `From: ${mapLink(trip.origin_lat, trip.origin_lng)}`,
            `To: ${mapLink(trip.destination_lat, trip.destination_lng)}`,
            eta ? `Expected arrival: around ${eta.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : null,
            'You will get another email when the ride ends. You are receiving this because they listed you as an emergency contact.',
          ]
        : [
            `${contact.userName}'s ride with ECO COMMUTE (${trip.plate}) has ended.`,
            `Destination: ${mapLink(trip.destination_lat, trip.destination_lng)}`,
          ];
    await sendSafetyNoticeEmail(
      contact.email,
      event === 'started' ? `${contact.userName} started a ride` : `${contact.userName} arrived`,
      lines.filter((line): line is string => Boolean(line)),
    );
    sent += 1;
  }
  return sent;
}
