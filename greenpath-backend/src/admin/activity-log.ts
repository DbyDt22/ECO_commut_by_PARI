// Activity log: who did what, when.
//
// 1. activityMiddleware records EVERY API request that changes data
//    (POST/PATCH/PUT/DELETE), after the response is sent: the action
//    (from the route), who (the signed-in user), the outcome, the id of the
//    thing it was about, and a few safe fields. Request bodies are never
//    stored, and passwords never are.
// 2. recordActivity() is called directly for things that don't come from
//    a request (detector alerts, auto-completed trips, retention purges)
//    and for Database-browser edits, which store before/after values.
// New entries are also pushed live to admins over the WebSocket.
import type { NextFunction, Request, Response } from 'express';
import { pool } from '../db/client.js';
import { broadcastToAdmins } from '../realtime/hub.js';

export type ActivityInput = {
  action: string;
  actorId?: string | null;
  actorRole?: string | null;
  outcome?: 'ok' | 'failed';
  statusCode?: number | null;
  entityType?: string | null;
  entityId?: string | null;
  summary?: string;
  details?: Record<string, unknown>;
  ip?: string | null;
};

export type ActivityEntry = {
  id: string;
  at: Date;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  outcome: 'ok' | 'failed';
  statusCode: number | null;
  entityType: string | null;
  entityId: string | null;
  summary: string;
  details: Record<string, unknown>;
  ip: string | null;
};

// --- route -> action -------------------------------------------------

type RouteInfo = { action: string; label: string; entity?: string };

const ROUTES: Record<string, RouteInfo> = {
  'POST /api/auth/register': { action: 'auth.register', label: 'Signed up', entity: 'user' },
  'POST /api/auth/login': { action: 'auth.login', label: 'Signed in', entity: 'user' },
  'POST /api/auth/otp/request': { action: 'auth.otp_request', label: 'Asked for an email code' },
  'POST /api/auth/otp/verify': { action: 'auth.email_verify', label: 'Verified email' },
  'POST /api/auth/password/request-reset': { action: 'auth.password_reset_request', label: 'Asked to reset password' },
  'POST /api/auth/password/reset': { action: 'auth.password_reset', label: 'Reset password' },
  'PATCH /api/auth/me': { action: 'profile.update', label: 'Updated profile', entity: 'user' },
  'PATCH /api/auth/me/mode': { action: 'profile.mode', label: 'Switched passenger/driver mode', entity: 'user' },
  'PATCH /api/auth/me/ride-type': { action: 'profile.ride_type', label: 'Switched carpool/shuttle', entity: 'user' },
  'POST /api/vehicles': { action: 'vehicle.create', label: 'Added a vehicle', entity: 'vehicle' },
  'PATCH /api/vehicles/:id': { action: 'vehicle.update', label: 'Changed vehicle fuel/size', entity: 'vehicle' },
  'POST /api/trips': { action: 'trip.create', label: 'Published a trip', entity: 'trip' },
  'POST /api/trips/:id/book': { action: 'booking.create', label: 'Booked a seat', entity: 'trip' },
  'POST /api/bookings/:id/cancel': { action: 'booking.cancel', label: 'Cancelled a booking', entity: 'booking' },
  'POST /api/trips/:id/start': { action: 'trip.start', label: 'Started a trip', entity: 'trip' },
  'POST /api/trips/:id/complete': { action: 'trip.complete', label: 'Completed a trip', entity: 'trip' },
  'POST /api/sos': { action: 'sos.raise', label: 'Sent an SOS', entity: 'alert' },
  'POST /api/sos/:id/safe': { action: 'sos.safe', label: 'Marked themselves safe', entity: 'alert' },
  'PATCH /api/me/safety-preferences': { action: 'safety.preferences', label: 'Changed safety settings', entity: 'user' },
  'POST /api/me/safety-preferences/women-only': { action: 'safety.women_only_request', label: 'Women-only access request', entity: 'user' },
  'POST /api/me/emergency-contacts': { action: 'contact.add', label: 'Added an emergency contact', entity: 'contact' },
  'DELETE /api/me/emergency-contacts/:id': { action: 'contact.remove', label: 'Removed an emergency contact', entity: 'contact' },
  'POST /api/admin/alerts/:id/:action': { action: 'admin.alert_update', label: 'Updated an alert', entity: 'alert' },
  'POST /api/wallet/topup': { action: 'wallet.topup', label: 'Topped up wallet (demo)', entity: 'user' },
  'POST /api/admin/trips/:id/cancel': { action: 'admin.trip_cancel', label: 'Cancelled a trip', entity: 'trip' },
  'POST /api/admin/vehicles/:id/active': { action: 'admin.vehicle_active', label: 'Changed vehicle status', entity: 'vehicle' },
  'POST /api/admin/employees/:id/role': { action: 'admin.role_change', label: 'Changed a role', entity: 'user' },
  'POST /api/admin/employees/:id/women-only': { action: 'admin.women_only_decision', label: 'Women-only access decision', entity: 'user' },
  'POST /api/admin/wallet/credit': { action: 'admin.wallet_credit', label: 'Added employer credit' },
  'POST /api/admin/trips/:id/settle': { action: 'admin.fare_settle', label: 'Settled trip fares', entity: 'trip' },
  'POST /api/admin/carbon/recalculate': { action: 'admin.carbon_recalculate', label: 'Recalculated trip CO2e' },
  'POST /api/admin/db/tables/:table/maintenance': { action: 'admin.db.maintenance', label: 'Ran table maintenance', entity: 'table' },
  'POST /api/admin/db/query-stats/reset': { action: 'admin.db.reset_query_stats', label: 'Reset query timings' },
  'POST /api/admin/db/queries/:pid/cancel': { action: 'admin.db.cancel_query', label: 'Cancelled a database query' },
};

// Read-only POSTs (calculations), not worth logging.
const SKIP = new Set(['POST /api/route', 'POST /api/trips/match', 'POST /api/trips/pack']);

// Request-body fields that are safe and useful to keep. Email only on the
// auth routes (to see failed sign-ins); NEVER passwords or codes.
const SAFE_FIELDS = [
  'role', 'decision', 'action', 'amountCents', 'all', 'mode', 'rideType', 'womenOnly',
  'preferWomenOnly', 'shareTripsWithContacts', 'active', 'reason', 'capacity', 'plate',
  'fuelType', 'vehicleClass', 'from', 'to',
];

function safeDetails(request: Request, routeKey: string): Record<string, unknown> {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const details: Record<string, unknown> = {};
  for (const key of SAFE_FIELDS) {
    const value = body[key];
    if (value !== undefined && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) {
      details[key] = typeof value === 'string' ? value.slice(0, 80) : value;
    }
  }
  if (Array.isArray(body.userIds)) details.userCount = body.userIds.length;
  if (routeKey.startsWith('POST /api/auth/') && typeof body.email === 'string') {
    details.email = body.email.trim().toLowerCase().slice(0, 120);
  }
  if (request.params?.action) details.alertAction = request.params.action;
  return details;
}

// Pull the id of whatever the response is about (a new trip, booking...).
function idFromBody(body: unknown): { id?: string; userId?: string } {
  if (!body || typeof body !== 'object') return {};
  const b = body as Record<string, { id?: unknown } | undefined>;
  for (const key of ['trip', 'booking', 'vehicle', 'alert', 'contact']) {
    const id = b[key]?.id;
    if (typeof id === 'string') return { id };
  }
  const user = b.user?.id;
  return typeof user === 'string' ? { id: user, userId: user } : {};
}

export function activityMiddleware(request: Request, response: Response, next: NextFunction) {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return next();

  // Capture only the response's id and message, not the whole body.
  let responseId: { id?: string; userId?: string } = {};
  let responseMessage = '';
  const originalJson = response.json.bind(response);
  response.json = (body: unknown) => {
    responseId = idFromBody(body);
    const message = (body as { message?: unknown } | null)?.message;
    if (typeof message === 'string') responseMessage = message.slice(0, 200);
    return originalJson(body);
  };

  response.on('finish', () => {
    if (response.locals.activityLogged) return; // already logged in detail (Database browser)
    const routePath = (request.route as { path?: string } | undefined)?.path;
    if (!routePath) return; // 404s, rate-limited requests
    const routeKey = `${request.method} ${routePath}`;
    if (SKIP.has(routeKey)) return;
    const info: RouteInfo = ROUTES[routeKey] ?? { action: `api.${request.method.toLowerCase()} ${routePath}`, label: routeKey };
    const ok = response.statusCode < 400;
    const action =
      info.action === 'admin.alert_update' && typeof request.params?.action === 'string'
        ? `admin.alert_${request.params.action}`
        : info.action;

    recordActivity({
      action,
      actorId: (response.locals.userId as string | undefined) ?? responseId.userId ?? null,
      outcome: ok ? 'ok' : 'failed',
      statusCode: response.statusCode,
      entityType: info.entity ?? null,
      entityId:
        (typeof request.params?.id === 'string' ? request.params.id : undefined) ??
        (typeof request.params?.table === 'string' ? request.params.table : undefined) ??
        (typeof request.params?.pid === 'string' ? `pid ${request.params.pid}` : undefined) ??
        responseId.id ??
        null,
      summary: ok ? info.label : `${info.label}: refused (${responseMessage || response.statusCode})`,
      details: safeDetails(request, routeKey),
      ip: request.ip ?? null,
    });
  });
  next();
}

// Fire-and-forget: logging must never slow down or break the request.
export function recordActivity(input: ActivityInput): void {
  insertActivity(input).catch((error) => console.error('Activity log write failed:', error));
}

export async function insertActivity(input: ActivityInput): Promise<ActivityEntry | null> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO activity_log (actor_id, actor_role, action, outcome, status_code, entity_type, entity_id, summary, details, ip)
     VALUES ($1, coalesce($2, (SELECT role FROM users WHERE id = $1)), $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
     RETURNING id`,
    [
      input.actorId ?? null,
      input.actorRole ?? null,
      input.action,
      input.outcome ?? 'ok',
      input.statusCode ?? null,
      input.entityType ?? null,
      input.entityId ?? null,
      (input.summary ?? '').slice(0, 500),
      JSON.stringify(input.details ?? {}),
      input.ip ?? null,
    ],
  );
  const entry = (await listActivity({ id: result.rows[0].id }))[0] ?? null;
  if (entry) broadcastToAdmins({ type: 'activity', entry });
  return entry;
}

// --- reading -----------------------------------------------------------

export type ActivityFilter = {
  id?: string;
  action?: string; // exact, or a prefix ending in '.' (e.g. 'auth.')
  actor?: string; // user id, or part of a name/email
  entityType?: string;
  entityId?: string;
  outcome?: 'ok' | 'failed';
  q?: string; // text in the summary
  from?: Date;
  to?: Date;
  beforeId?: string; // paging: entries older than this id
  limit?: number;
};

const ACTIVITY_SELECT = `
  SELECT a.id::text, a.at, a.actor_id, u.full_name AS actor_name, u.email AS actor_email, a.actor_role,
         a.action, a.outcome, a.status_code, a.entity_type, a.entity_id, a.summary, a.details, a.ip
  FROM activity_log a LEFT JOIN users u ON u.id = a.actor_id`;

export async function listActivity(filter: ActivityFilter): Promise<ActivityEntry[]> {
  const where: string[] = [];
  const values: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    values.push(value);
    where.push(sql.replace('?', `$${values.length}`));
  };
  if (filter.id) add('a.id = ?::bigint', filter.id);
  if (filter.action) {
    if (filter.action.endsWith('.')) add("a.action LIKE ? || '%'", filter.action);
    else add('a.action = ?', filter.action);
  }
  if (filter.actor) {
    if (/^[0-9a-f-]{36}$/i.test(filter.actor)) {
      add('a.actor_id = ?::uuid', filter.actor);
    } else {
      values.push(filter.actor);
      const n = values.length;
      where.push(`(u.full_name ILIKE '%' || $${n} || '%' OR u.email::text ILIKE '%' || $${n} || '%')`);
    }
  }
  if (filter.entityType) add('a.entity_type = ?', filter.entityType);
  if (filter.entityId) add('a.entity_id = ?', filter.entityId);
  if (filter.outcome) add('a.outcome = ?', filter.outcome);
  if (filter.q) add("a.summary ILIKE '%' || ? || '%'", filter.q);
  if (filter.from) add('a.at >= ?', filter.from);
  if (filter.to) add('a.at < ?', filter.to);
  if (filter.beforeId) add('a.id < ?::bigint', filter.beforeId);
  const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
  const result = await pool.query(
    `${ACTIVITY_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ${limit}`,
    values,
  );
  return result.rows.map((r) => ({
    id: r.id,
    at: r.at,
    actorId: r.actor_id,
    actorName: r.actor_name,
    actorEmail: r.actor_email,
    actorRole: r.actor_role,
    action: r.action,
    outcome: r.outcome,
    statusCode: r.status_code,
    entityType: r.entity_type,
    entityId: r.entity_id,
    summary: r.summary,
    details: r.details ?? {},
    ip: r.ip,
  }));
}

export async function activityActions(): Promise<{ action: string; count: number }[]> {
  const result = await pool.query<{ action: string; count: string }>(
    `SELECT action, count(*) FROM activity_log GROUP BY action ORDER BY action`,
  );
  return result.rows.map((r) => ({ action: r.action, count: Number(r.count) }));
}

// --- charts ------------------------------------------------------------

export type StatsRange = '24h' | '7d' | '30d';

// Buckets in the company's local time (REPORT_TIMEZONE, default Colombo),
// so "today" on the chart means today in Sri Lanka, not in UTC.
export function reportTimezone(env: NodeJS.ProcessEnv = process.env): string {
  return env.REPORT_TIMEZONE || 'Asia/Colombo';
}

const SERIES: Record<string, { sql: string; label: string }> = {
  signups: { label: 'Sign-ups', sql: 'SELECT created_at AS ts FROM users' },
  logins: { label: 'Sign-ins', sql: "SELECT at AS ts FROM activity_log WHERE action = 'auth.login' AND outcome = 'ok'" },
  failedLogins: { label: 'Failed sign-ins', sql: "SELECT at AS ts FROM activity_log WHERE action = 'auth.login' AND outcome = 'failed'" },
  bookings: { label: 'Bookings', sql: 'SELECT created_at AS ts FROM bookings' },
  tripsStarted: { label: 'Trips started', sql: 'SELECT started_at AS ts FROM trips WHERE started_at IS NOT NULL' },
  tripsCompleted: { label: 'Trips completed', sql: "SELECT completed_at AS ts FROM trips WHERE status = 'completed' AND completed_at IS NOT NULL" },
  alerts: { label: 'Safety alerts', sql: "SELECT created_at AS ts FROM safety_alerts WHERE level <> 'sos'" },
  sos: { label: 'SOS', sql: "SELECT created_at AS ts FROM safety_alerts WHERE level = 'sos'" },
  activeUsers: { label: 'Active users', sql: 'SELECT at AS ts, actor_id AS who FROM activity_log WHERE actor_id IS NOT NULL' },
};

export async function activityStats(range: StatsRange) {
  const unit = range === '24h' ? 'hour' : 'day';
  const count = range === '24h' ? 24 : range === '7d' ? 7 : 30;
  const tz = reportTimezone();
  const buckets = await pool.query<{ t: string }>(
    `SELECT to_char(g, 'YYYY-MM-DD"T"HH24:MI') AS t
     FROM generate_series(date_trunc($1, now() AT TIME ZONE $3) - ($2::int - 1) * ('1 ' || $1)::interval,
                          date_trunc($1, now() AT TIME ZONE $3), ('1 ' || $1)::interval) AS g`,
    [unit, count, tz],
  );
  const labels = buckets.rows.map((r) => r.t);
  const series: Record<string, { label: string; values: number[]; total: number }> = {};
  for (const [key, def] of Object.entries(SERIES)) {
    const counter = key === 'activeUsers' ? 'count(DISTINCT x.who)' : 'count(*)';
    const result = await pool.query<{ t: string; n: string }>(
      `SELECT to_char(date_trunc($1, x.ts AT TIME ZONE $3), 'YYYY-MM-DD"T"HH24:MI') AS t, ${counter} AS n
       FROM (${def.sql}) x
       WHERE x.ts >= (date_trunc($1, now() AT TIME ZONE $3) - ($2::int - 1) * ('1 ' || $1)::interval) AT TIME ZONE $3
       GROUP BY 1`,
      [unit, count, tz],
    );
    const byBucket = new Map(result.rows.map((r) => [r.t, Number(r.n)]));
    const values = labels.map((t) => byBucket.get(t) ?? 0);
    let total = values.reduce((sum, v) => sum + v, 0);
    if (key === 'activeUsers') {
      const distinct = await pool.query<{ n: string }>(
        `SELECT count(DISTINCT actor_id) AS n FROM activity_log
         WHERE actor_id IS NOT NULL
           AND at >= (date_trunc($1, now() AT TIME ZONE $3) - ($2::int - 1) * ('1 ' || $1)::interval) AT TIME ZONE $3`,
        [unit, count, tz],
      );
      total = Number(distinct.rows[0].n); // people, not person-buckets
    }
    series[key] = { label: def.label, values, total };
  }
  return { range, unit, timezone: tz, labels, series };
}

// --- retention ---------------------------------------------------------

export function activityRetentionDays(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.ACTIVITY_RETENTION_DAYS);
  return Number.isFinite(value) && value >= 7 ? Math.floor(value) : 180;
}

export async function purgeOldActivity(days = activityRetentionDays()): Promise<number> {
  const result = await pool.query(`DELETE FROM activity_log WHERE at < now() - make_interval(days => $1)`, [days]);
  return result.rowCount ?? 0;
}
