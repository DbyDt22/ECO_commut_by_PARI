// Module 4: safety alerts + the SOS service.
//
// raiseAlert() is the single entry point for every alert, whether the
// anomaly detector raised it or a person pressed SOS. It:
//  1. stores the alert (so nothing is lost if nobody is connected),
//  2. pushes it live to the trip's room,
//  3. pushes admin_alert/sos levels to every connected admin,
//  4. for sos: emails the emergency contacts of the people at risk and
//     every admin account.
import { randomUUID } from 'node:crypto';
import { pool } from '../db/client.js';
import { GeoPoint } from '../routing/graph.js';
import { broadcastToAdmins, broadcastToTrip } from '../realtime/hub.js';
import { contactsForUsers } from './emergency-contacts.js';
import { sendSafetyNoticeEmail, sendSosEmail } from '../email/mailer.js';
import type { AlertLevel } from './anomaly-detector.js';
import { log } from '../lib/logger.js';
import { recordActivity } from '../admin/activity-log.js';

export type AlertStatus = 'open' | 'acknowledged' | 'resolved';
// What the anomaly was (see safety_alerts.kind in schema.sql).
export type AlertKind = 'off_route' | 'manual' | 'stall' | 'signal_lost' | 'overdue';

export type SafetyAlert = {
  id: string;
  tripId: string | null;
  raisedBy: string | null;
  raisedByName: string | null;
  level: AlertLevel;
  source: 'detector' | 'manual';
  kind: AlertKind;
  status: AlertStatus;
  location: GeoPoint | null;
  deviationMeters: number | null;
  message: string;
  vehiclePlate: string | null;
  createdAt: Date;
  acknowledgedAt: Date | null;
  resolvedAt: Date | null;
};

type AlertRow = {
  id: string;
  trip_id: string | null;
  raised_by: string | null;
  raised_by_name: string | null;
  level: AlertLevel;
  source: 'detector' | 'manual';
  kind: AlertKind;
  status: AlertStatus;
  lat: number | null;
  lng: number | null;
  deviation_meters: number | null;
  message: string;
  plate: string | null;
  created_at: Date;
  acknowledged_at: Date | null;
  resolved_at: Date | null;
};

const ALERT_SELECT = `
  SELECT safety_alerts.id, safety_alerts.trip_id, safety_alerts.raised_by,
         users.full_name AS raised_by_name, safety_alerts.level, safety_alerts.source, safety_alerts.kind,
         safety_alerts.status, safety_alerts.lat, safety_alerts.lng,
         safety_alerts.deviation_meters, safety_alerts.message, vehicles.plate,
         safety_alerts.created_at, safety_alerts.acknowledged_at, safety_alerts.resolved_at
  FROM safety_alerts
  LEFT JOIN users ON users.id = safety_alerts.raised_by
  LEFT JOIN trips ON trips.id = safety_alerts.trip_id
  LEFT JOIN vehicles ON vehicles.id = trips.vehicle_id`;

function toAlert(row: AlertRow): SafetyAlert {
  return {
    id: row.id,
    tripId: row.trip_id,
    raisedBy: row.raised_by,
    raisedByName: row.raised_by_name,
    level: row.level,
    source: row.source,
    kind: row.kind,
    status: row.status,
    location: row.lat !== null && row.lng !== null ? { lat: row.lat, lng: row.lng } : null,
    deviationMeters: row.deviation_meters,
    message: row.message,
    vehiclePlate: row.plate,
    createdAt: row.created_at,
    acknowledgedAt: row.acknowledged_at,
    resolvedAt: row.resolved_at,
  };
}

async function getAlert(alertId: string): Promise<SafetyAlert | null> {
  const result = await pool.query<AlertRow>(`${ALERT_SELECT} WHERE safety_alerts.id = $1`, [alertId]);
  return result.rows[0] ? toAlert(result.rows[0]) : null;
}

export type RaiseAlertInput = {
  tripId: string | null;
  raisedBy: string | null;
  level: AlertLevel;
  source: 'detector' | 'manual';
  // Defaults: 'manual' for source manual, 'off_route' for the detector.
  kind?: AlertKind;
  location: GeoPoint | null;
  deviationMeters?: number | null;
  message?: string;
};

export async function raiseAlert(input: RaiseAlertInput): Promise<SafetyAlert> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO safety_alerts (id, trip_id, raised_by, level, source, lat, lng, deviation_meters, message, kind)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      input.tripId,
      input.raisedBy,
      input.level,
      input.source,
      input.location?.lat ?? null,
      input.location?.lng ?? null,
      input.deviationMeters ?? null,
      input.message ?? '',
      input.kind ?? (input.source === 'manual' ? 'manual' : 'off_route'),
    ],
  );

  const alert = (await getAlert(id))!;
  log(alert.level === 'warning' ? 'info' : 'warn', 'safety_alert', {
    alertId: alert.id, tripId: alert.tripId, level: alert.level, kind: alert.kind, source: alert.source,
  });
  // Detector alerts have no request behind them, so log them here (SOS
  // presses are logged by the activity middleware as sos.raise).
  if (alert.source === 'detector') {
    recordActivity({
      action: `alert.${alert.kind}`,
      entityType: 'alert',
      entityId: alert.id,
      summary: `${alert.level === 'sos' ? 'Auto-SOS' : alert.level === 'admin_alert' ? 'Admin alert' : 'Warning'}: ${alert.message || alert.kind}`,
      details: { tripId: alert.tripId, level: alert.level, kind: alert.kind, vehicle: alert.vehiclePlate },
    });
  }
  const payload = { type: 'safety_alert', alert };

  if (alert.tripId) broadcastToTrip(alert.tripId, payload);
  if (alert.level !== 'warning') broadcastToAdmins(payload);
  if (alert.level === 'sos') {
    // Fire-and-forget: email delivery must never delay or fail the alert.
    notifySos(alert).catch((error) => console.error('SOS notification failed:', error));
  }

  return alert;
}

// Who is "at risk" for an SOS: for a manual SOS, the person who pressed
// it; for an automatic one, everyone on board (driver + confirmed riders).
async function peopleAtRisk(alert: SafetyAlert): Promise<string[]> {
  if (alert.source === 'manual' && alert.raisedBy) {
    return [alert.raisedBy];
  }
  if (!alert.tripId) return [];
  const result = await pool.query<{ user_id: string }>(
    `SELECT driver_id AS user_id FROM trips WHERE id = $1
     UNION
     SELECT rider_id FROM bookings WHERE trip_id = $1 AND status = 'confirmed'`,
    [alert.tripId],
  );
  return result.rows.map((row) => row.user_id);
}

async function notifySos(alert: SafetyAlert): Promise<void> {
  const atRisk = await peopleAtRisk(alert);
  const contacts = await contactsForUsers(atRisk);
  const admins = await pool.query<{ email: string }>(`SELECT email FROM users WHERE role = 'admin'`);

  const levelLabel =
    alert.source === 'manual'
      ? 'SOS button pressed'
      : alert.kind === 'off_route'
        ? 'Automatic SOS (vehicle off its planned route)'
        : `Automatic SOS (${alert.kind.replace('_', ' ')})`;

  for (const contact of contacts) {
    if (!contact.email) continue;
    await sendSosEmail(contact.email, {
      personName: contact.userName,
      levelLabel,
      message: alert.message,
      location: alert.location,
      vehiclePlate: alert.vehiclePlate,
      occurredAt: alert.createdAt,
    });
  }

  for (const admin of admins.rows) {
    await sendSosEmail(admin.email, {
      personName: alert.raisedByName ?? `trip ${alert.tripId ?? ''}`.trim(),
      levelLabel: `[ADMIN] ${levelLabel}`,
      message: alert.message,
      location: alert.location,
      vehiclePlate: alert.vehiclePlate,
      occurredAt: alert.createdAt,
    });
  }
}

export async function listAlerts(filter: { status?: AlertStatus; tripId?: string }): Promise<SafetyAlert[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (filter.status) {
    values.push(filter.status);
    conditions.push(`safety_alerts.status = $${values.length}`);
  }
  if (filter.tripId) {
    values.push(filter.tripId);
    conditions.push(`safety_alerts.trip_id = $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await pool.query<AlertRow>(
    `${ALERT_SELECT} ${where} ORDER BY safety_alerts.created_at DESC LIMIT 200`,
    values,
  );
  return result.rows.map(toAlert);
}

export type UpdateAlertResult =
  | { ok: true; alert: SafetyAlert }
  | { ok: false; reason: 'not_found' | 'invalid_transition' };

// open -> acknowledged -> resolved (open -> resolved also allowed).
export async function updateAlertStatus(
  alertId: string,
  adminId: string,
  next: 'acknowledged' | 'resolved',
): Promise<UpdateAlertResult> {
  const allowedFrom = next === 'acknowledged' ? ['open'] : ['open', 'acknowledged'];
  const column = next === 'acknowledged' ? 'acknowledged' : 'resolved';

  const result = await pool.query(
    `UPDATE safety_alerts
     SET status = $2, ${column}_at = now(), ${column}_by = $3
     WHERE id = $1 AND status = ANY($4::text[])`,
    [alertId, next, adminId, allowedFrom],
  );

  if ((result.rowCount ?? 0) === 0) {
    const exists = await getAlert(alertId);
    return { ok: false, reason: exists ? 'invalid_transition' : 'not_found' };
  }

  const alert = (await getAlert(alertId))!;
  const payload = { type: 'alert_updated', alert };
  if (alert.tripId) broadcastToTrip(alert.tripId, payload);
  broadcastToAdmins(payload);
  return { ok: true, alert };
}

// --- "I'm safe": the person who pressed SOS closes it themselves ---

export type MarkSafeResult =
  | { ok: true; alert: SafetyAlert }
  | { ok: false; reason: 'not_found' | 'not_yours' | 'already_resolved' };

export async function markSafe(alertId: string, userId: string): Promise<MarkSafeResult> {
  const existing = await getAlert(alertId);
  if (!existing) return { ok: false, reason: 'not_found' };
  if (existing.source !== 'manual' || existing.raisedBy !== userId) return { ok: false, reason: 'not_yours' };

  const updated = await pool.query(
    `UPDATE safety_alerts SET status = 'resolved', resolved_at = now(), resolved_by = $2,
       message = CASE WHEN message = '' THEN 'Marked safe by the sender' ELSE message || ' (marked safe by the sender)' END
     WHERE id = $1 AND status <> 'resolved'`,
    [alertId, userId],
  );
  if ((updated.rowCount ?? 0) === 0) return { ok: false, reason: 'already_resolved' };

  const alert = (await getAlert(alertId))!;
  const payload = { type: 'alert_updated', alert };
  if (alert.tripId) broadcastToTrip(alert.tripId, payload);
  broadcastToAdmins(payload);

  // Tell the same people who got the SOS that the person is safe.
  notifySafe(alert).catch((error) => console.error('Safe notification failed:', error));
  return { ok: true, alert };
}

async function notifySafe(alert: SafetyAlert): Promise<void> {
  const contacts = await contactsForUsers(alert.raisedBy ? [alert.raisedBy] : []);
  const admins = await pool.query<{ email: string }>(`SELECT email FROM users WHERE role = 'admin'`);
  const name = alert.raisedByName ?? 'An employee';
  const lines = [
    `${name} has marked themselves safe after pressing SOS.`,
    `SOS sent: ${alert.createdAt.toISOString()}`,
    `Marked safe: ${new Date().toISOString()}`,
  ];
  for (const email of [...contacts.map((c) => c.email), ...admins.rows.map((a) => a.email)]) {
    if (email) await sendSafetyNoticeEmail(email, `${name} is safe`, lines);
  }
}

// The caller's own SOS alerts that are still open (newest first), so the
// SOS screen can show its status after the app is reopened.
export async function activeSosFor(userId: string): Promise<SafetyAlert[]> {
  const result = await pool.query<AlertRow>(
    `${ALERT_SELECT}
     WHERE safety_alerts.raised_by = $1 AND safety_alerts.source = 'manual' AND safety_alerts.status <> 'resolved'
     ORDER BY safety_alerts.created_at DESC LIMIT 5`,
    [userId],
  );
  return result.rows.map(toAlert);
}

// Has an alert of this kind (any status) been raised on the trip since
// `since` (or ever, if null)? Lets the sweep raise each condition once:
// e.g. one "signal lost" per silence, one "overdue" per trip, even if an
// admin has already resolved it.
export async function hasAlertSince(tripId: string, kind: AlertKind, since: Date | null): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM safety_alerts
     WHERE trip_id = $1 AND kind = $2 AND ($3::timestamptz IS NULL OR created_at > $3)
     LIMIT 1`,
    [tripId, kind, since],
  );
  return (result.rowCount ?? 0) > 0;
}
