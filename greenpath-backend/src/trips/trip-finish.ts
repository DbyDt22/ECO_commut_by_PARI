// What happens after a trip becomes 'completed', whoever completed it
// (the driver pressing Complete, or the server auto-completing a trip
// that reached its destination): stop live tracking, tell everyone in
// the trip room, settle fares and record the trip's CO2e (Module 3), and
// send "arrived" notices to emergency contacts of people who share their
// trips (Module 4).
import { pool } from '../db/client.js';
import { broadcastToTrip } from '../realtime/hub.js';
import { stopTracking } from '../realtime/ws-server.js';
import { settleTripFares } from '../wallet/wallet-service.js';
import { recordTripCarbon } from '../carbon/carbon-service.js';
import { notifyTripShare } from '../safety/trip-sharing.js';
import { log } from '../lib/logger.js';
import { recordActivity } from '../admin/activity-log.js';

export async function afterTripCompleted(
  tripId: string,
  options: { auto: boolean },
): Promise<{ fareTotalCents: number | null }> {
  stopTracking(tripId);

  // Settle first, so anyone refreshing their wallet on the "completed"
  // message already sees the fare. If settlement fails, the trip stays
  // completed; the periodic settleUnsettledTrips() sweep retries it.
  let fareTotalCents: number | null = null;
  try {
    const settled = await settleTripFares(tripId);
    if (settled.ok && settled.fare) fareTotalCents = settled.fare.totalCents;
  } catch (error) {
    console.error('Fare settlement failed (will retry):', error);
  }

  // CO2e for the trip, before the broadcast too, so the Impact screen is
  // up to date. A failure is retried by recordMissingTripCarbon().
  let co2AvoidedKg: number | null = null;
  try {
    const carbon = await recordTripCarbon(tripId);
    if (carbon.ok) co2AvoidedKg = carbon.avoidedGrams / 1000;
  } catch (error) {
    console.error('Carbon calculation failed (will retry):', error);
  }

  broadcastToTrip(tripId, {
    type: 'trip_status',
    tripId,
    status: 'completed',
    autoCompleted: options.auto,
    fareTotalCents,
    co2AvoidedKg,
  });

  notifyTripShare(tripId, 'ended').catch((error) => console.error('Trip share (ended) failed:', error));
  log('info', 'trip_completed', { tripId, auto: options.auto, fareTotalCents, co2AvoidedKg });
  return { fareTotalCents };
}

// Server-side completion of a trip that reached its destination but was
// never completed by the driver. The status check is in the UPDATE, so it
// can't race with the driver pressing Complete at the same moment.
export async function autoCompleteTrip(tripId: string): Promise<boolean> {
  const updated = await pool.query(
    `UPDATE trips SET status = 'completed', completed_at = now(), auto_completed = true
     WHERE id = $1 AND status = 'in_progress'`,
    [tripId],
  );
  if ((updated.rowCount ?? 0) === 0) return false;
  await afterTripCompleted(tripId, { auto: true });
  recordActivity({
    action: 'trip.auto_complete',
    entityType: 'trip',
    entityId: tripId,
    summary: 'Server completed the trip (vehicle reached the destination, nobody pressed Complete)',
  });
  return true;
}
