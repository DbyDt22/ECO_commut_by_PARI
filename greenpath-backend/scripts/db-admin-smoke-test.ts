// Admin database management, end to end against a RUNNING backend:
//   npm run dev                              (terminal 1)
//   npx tsx scripts/db-admin-smoke-test.ts   (terminal 2)
//
// Covers: access control, table list, browsing (search / filter / sort),
// hidden password hashes, typed validation, edit / add / delete with
// before-after audit, the append-only wallet ledger, read-only tables,
// admin self-protection, foreign-key and unique-value errors, CSV export,
// the activity log (automatic + live over WebSocket), activity charts,
// database health, table maintenance and cancelling a running query.
import pg from 'pg';
import WebSocket from 'ws';
import 'dotenv/config';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const stamp = Date.now();
let failures = 0;
let checks = 0;

function check(name: string, condition: boolean, detail = ''): void {
  checks += 1;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!condition) failures += 1;
}

async function api(method: string, path: string, token?: string, body?: unknown) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* CSV */
  }
  return { status: response.status, json, text, type: response.headers.get('content-type') ?? '' };
}

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signUp(label: string, admin = false) {
  const email = `dbadmin-${label}-${stamp}@test.greenpath`;
  const reg = await api('POST', '/api/auth/register', undefined, { fullName: `DB ${label}`, email, password: 'password123' });
  await db.query(`UPDATE users SET email_verified = true WHERE email = $1`, [email]);
  if (admin) await db.query(`UPDATE users SET role = 'admin' WHERE email = $1`, [email]);
  const login = await api('POST', '/api/auth/login', undefined, { email, password: 'password123' });
  return { token: login.json.token as string, id: reg.json.user?.id as string, email };
}

const FORT = { lat: 6.9271, lng: 79.8612 };
const RAJAGIRIYA = { lat: 6.9007, lng: 79.8995 };

async function main() {
  const admin = await signUp('admin', true);
  const driver = await signUp('driver');

  // Live activity feed for admins.
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?token=${admin.token}`);
  const live: any[] = [];
  ws.on('message', (d) => live.push(JSON.parse(d.toString())));
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'join_admin' }));
  await sleep(300);

  // ---------------------------------------------------------- access
  check('non-admin cannot list tables (403)', (await api('GET', '/api/admin/db/tables', driver.token)).status === 403);
  check('non-admin cannot read the activity log (403)', (await api('GET', '/api/admin/activity', driver.token)).status === 403);
  check('signed-out request refused (401)', (await api('GET', '/api/admin/db/health')).status === 401);

  // ---------------------------------------------------------- browse
  const tables = await api('GET', '/api/admin/db/tables', admin.token);
  const names = (tables.json.tables ?? []).map((t: any) => t.name);
  check('table list covers the app tables', ['users', 'trips', 'bookings', 'wallet_ledger', 'activity_log', 'safety_alerts', 'road_edges'].every((n) => names.includes(n)), `${names.length} tables`);
  check('wallet ledger is marked append-only, activity log read-only',
    tables.json.tables.find((t: any) => t.name === 'wallet_ledger').mode === 'append' &&
    tables.json.tables.find((t: any) => t.name === 'activity_log').mode === 'readonly');

  const users = await api('GET', `/api/admin/db/tables/users?search=${encodeURIComponent(`dbadmin-`)}&pageSize=200`, admin.token);
  check('search finds the test users', users.json.rows?.some((r: any) => r.id === driver.id));
  check('password hashes are never returned', !users.text.includes('password_hash') && !users.text.includes('$2a$') && !users.text.includes('$2b$'));
  const roleCol = users.json.meta.columns.find((c: any) => c.name === 'role');
  check('role column offers the allowed values from the DB rule', JSON.stringify(roleCol.options) === JSON.stringify(['rider', 'driver', 'admin']));
  check('id and created_at are read-only', !users.json.meta.columns.find((c: any) => c.name === 'id').editable && !users.json.meta.columns.find((c: any) => c.name === 'created_at').editable);

  const filters = encodeURIComponent(JSON.stringify([{ column: 'role', op: 'eq', value: 'admin' }]));
  const admins = await api('GET', `/api/admin/db/tables/users?filters=${filters}&pageSize=200`, admin.token);
  check('filter role = admin', admins.json.rows.length > 0 && admins.json.rows.every((r: any) => r.role === 'admin'));
  const sorted = await api('GET', `/api/admin/db/tables/users?sort=full_name&dir=asc&pageSize=20`, admin.token);
  const sortedNames = sorted.json.rows.map((r: any) => r.full_name);
  const desc = await api('GET', `/api/admin/db/tables/users?sort=full_name&dir=desc&pageSize=20`, admin.token);
  check('sort by name, both directions',
    sorted.json.sort === 'full_name' && sorted.json.dir === 'asc' && sortedNames.length > 0 &&
    desc.json.dir === 'desc' && desc.json.rows[0].full_name !== sortedNames[0]);
  check('unknown filter column refused (400)',
    (await api('GET', `/api/admin/db/tables/users?filters=${encodeURIComponent(JSON.stringify([{ column: 'password_hash', op: 'eq', value: 'x' }]))}`, admin.token)).status === 400);
  check('unknown table refused (404)', (await api('GET', '/api/admin/db/tables/pg_shadow', admin.token)).status === 404);

  // ---------------------------------------------------------- add / edit / delete (users)
  const newEmail = `dbadmin-created-${stamp}@test.greenpath`;
  const created = await api('POST', '/api/admin/db/tables/users/rows', admin.token, {
    values: { full_name: 'Created In Browser', email: newEmail, role: 'rider', new_password: 'browser-pass-1' },
  });
  check('add a user row (with a password)', created.status === 201 && created.json.row?.email === newEmail);
  const newId = created.json.row?.id as string;
  const loginNew = await api('POST', '/api/auth/login', undefined, { email: newEmail, password: 'browser-pass-1' });
  check('...and that user can sign in with the password (it was hashed properly)', loginNew.status === 200);
  check('a user without a password is refused (400)',
    (await api('POST', '/api/admin/db/tables/users/rows', admin.token, { values: { full_name: 'No Pass', email: `x-${stamp}@t.greenpath` } })).status === 400);
  check('duplicate email refused with a clear message (409)',
    (await api('POST', '/api/admin/db/tables/users/rows', admin.token, { values: { full_name: 'Dup', email: newEmail, new_password: 'abcdefgh1' } })).status === 409);

  const edit = await api('PATCH', `/api/admin/db/tables/users/rows/${newId}`, admin.token, {
    changes: { full_name: 'Edited In Browser', role: 'driver', email_verified: true },
  });
  check('edit name, role and verified flag', edit.status === 200 && edit.json.row.full_name === 'Edited In Browser' && edit.json.row.role === 'driver' && edit.json.row.email_verified === true);
  check('invalid role refused (400)', (await api('PATCH', `/api/admin/db/tables/users/rows/${newId}`, admin.token, { changes: { role: 'superuser' } })).status === 400);
  check('invalid boolean refused (400)', (await api('PATCH', `/api/admin/db/tables/users/rows/${newId}`, admin.token, { changes: { email_verified: 'maybe' } })).status === 400);
  check('read-only column refused (400)', (await api('PATCH', `/api/admin/db/tables/users/rows/${newId}`, admin.token, { changes: { created_at: '2020-01-01' } })).status === 400);
  const pw = await api('PATCH', `/api/admin/db/tables/users/rows/${newId}`, admin.token, { changes: { new_password: 'changed-pass-2' } });
  check('set a new password', pw.status === 200 &&
    (await api('POST', '/api/auth/login', undefined, { email: newEmail, password: 'changed-pass-2' })).status === 200);

  const audit = await api('GET', `/api/admin/activity?action=admin.db.update&entityId=${newId}`, admin.token);
  const firstEdit = audit.json.entries?.find((e: any) => e.details?.changes?.full_name);
  check('edit is in the activity log with before/after values',
    firstEdit?.details.changes.full_name.from === 'Created In Browser' && firstEdit?.details.changes.full_name.to === 'Edited In Browser' &&
    firstEdit?.actorId === admin.id);
  const pwAudit = audit.json.entries?.find((e: any) => e.details?.changes?.password);
  check('password change is logged without the password or its hash', Boolean(pwAudit) && !JSON.stringify(audit.json).includes('changed-pass-2') && !JSON.stringify(audit.json).includes('$2'));

  const del = await api('DELETE', `/api/admin/db/tables/users/rows/${newId}`, admin.token);
  check('delete the user', del.status === 200 && (await api('GET', `/api/admin/db/tables/users/rows/${newId}`, admin.token)).status === 404);
  const delAudit = await api('GET', `/api/admin/activity?action=admin.db.delete&entityId=${newId}`, admin.token);
  check('delete is logged with the deleted values', delAudit.json.entries?.[0]?.details?.deleted?.email === newEmail);

  // ---------------------------------------------------------- self-protection + foreign keys
  check("admin can't remove their own admin role (409)",
    (await api('PATCH', `/api/admin/db/tables/users/rows/${admin.id}`, admin.token, { changes: { role: 'rider' } })).status === 409);
  check("admin can't delete themselves (409)", (await api('DELETE', `/api/admin/db/tables/users/rows/${admin.id}`, admin.token)).status === 409);

  const car = await api('POST', '/api/vehicles', driver.token, { plate: `DBA-${stamp % 10000}`, model: 'Toyota Axio', capacity: 3 });
  const trip = await api('POST', '/api/trips', driver.token, {
    vehicleId: car.json.vehicle.id, origin: FORT, destination: RAJAGIRIYA, departureTime: new Date(Date.now() + 7200_000).toISOString(),
  });
  const tripId = trip.json.trip.id as string;
  const fk = await api('DELETE', `/api/admin/db/tables/users/rows/${driver.id}`, admin.token);
  check('deleting a user who still has trips is refused with a clear reason (409)', fk.status === 409 && /still point/.test(fk.json.message ?? ''), fk.json.message);
  const rowView = await api('GET', `/api/admin/db/tables/users/rows/${driver.id}`, admin.token);
  check('row view shows related rows (vehicles, trips) and recent activity',
    rowView.json.related?.some((r: any) => r.table === 'trips' && r.count >= 1) &&
    rowView.json.related?.some((r: any) => r.table === 'vehicles' && r.count >= 1));

  // trips: typed edit + large JSON body
  const seats = await api('PATCH', `/api/admin/db/tables/trips/rows/${tripId}`, admin.token, { changes: { seat_capacity: 2 } });
  check('edit a trip number field', seats.status === 200 && seats.json.row.seat_capacity === 2);
  check('non-number refused (400)', (await api('PATCH', `/api/admin/db/tables/trips/rows/${tripId}`, admin.token, { changes: { seat_capacity: 'two' } })).status === 400);
  const longRoute = Array.from({ length: 400 }, (_, i) => ({ lat: 6.9271 - i * 0.00007, lng: 79.8612 + i * 0.0001 }));
  const routeEdit = await api('PATCH', `/api/admin/db/tables/trips/rows/${tripId}`, admin.token, { changes: { route_path: longRoute } });
  check('edit a large JSON column (> 10 KB body)', routeEdit.status === 200 && routeEdit.json.row.route_path.length === 400);
  check('invalid timestamp refused (400)',
    (await api('PATCH', `/api/admin/db/tables/trips/rows/${tripId}`, admin.token, { changes: { departure_time: 'tomorrow-ish' } })).status === 400);

  // ---------------------------------------------------------- wallet ledger (append-only)
  const ledger = await api('GET', `/api/admin/db/tables/wallet_ledger?pageSize=1`, admin.token);
  const someEntry = ledger.json.rows?.[0];
  if (someEntry) {
    check('ledger entry cannot be edited (405)', (await api('PATCH', `/api/admin/db/tables/wallet_ledger/rows/${someEntry.id}`, admin.token, { changes: { note: 'x' } })).status === 405);
    check('ledger entry cannot be deleted (405)', (await api('DELETE', `/api/admin/db/tables/wallet_ledger/rows/${someEntry.id}`, admin.token)).status === 405);
  }
  const correction = await api('POST', '/api/admin/db/tables/wallet_ledger/rows', admin.token, {
    values: { user_id: driver.id, amount_cents: 12345, kind: 'employer_credit', note: 'Correction from DB browser' },
  });
  check('add a correcting ledger entry', correction.status === 201 && correction.json.row.created_by === admin.id);
  const bal = await api('GET', '/api/wallet', driver.token);
  check('...and it shows in the employee wallet', bal.json.balanceCents === 12345);
  const badFare = await api('POST', '/api/admin/db/tables/wallet_ledger/rows', admin.token, {
    values: { user_id: driver.id, amount_cents: 500, kind: 'ride_fare', note: 'positive fare' },
  });
  check('ledger rules still apply (positive fare refused, 400)', badFare.status === 400, badFare.json.message);

  // ---------------------------------------------------------- read-only tables
  const act = await api('GET', '/api/admin/db/tables/activity_log?pageSize=1', admin.token);
  check('activity log rows cannot be edited (405)',
    (await api('PATCH', `/api/admin/db/tables/activity_log/rows/${act.json.rows[0].id}`, admin.token, { changes: { summary: 'tamper' } })).status === 405);
  check('road network cannot be changed (405)', (await api('POST', '/api/admin/db/tables/road_nodes/rows', admin.token, { values: { id: 1, lat: 1, lng: 1 } })).status === 405);
  check('GPS pings cannot be invented (405)', (await api('POST', '/api/admin/db/tables/trip_locations/rows', admin.token, { values: {} })).status === 405);

  // ---------------------------------------------------------- CSV export
  const csv = await api('GET', `/api/admin/db/tables/users/export?search=dbadmin-`, admin.token);
  const csvLines = csv.text.trim().split(/\r?\n/);
  check('CSV export of a filtered table', csv.status === 200 && csv.type.includes('text/csv') && csvLines[0].startsWith('id,full_name,email') && csvLines.length >= 3);
  check('CSV has no password data', !csv.text.includes('password_hash') && !csv.text.includes('$2'));

  // ---------------------------------------------------------- automatic activity log
  await api('POST', '/api/auth/login', undefined, { email: driver.email, password: 'wrong-password' });
  await api('POST', `/api/trips/${tripId}/book`, admin.token, {}); // admin books a seat
  await sleep(500);
  const failed = await api('GET', `/api/admin/activity?action=auth.login&outcome=failed&limit=20`, admin.token);
  const failEntry = failed.json.entries?.find((e: any) => e.details?.email === driver.email);
  check('failed sign-in is logged (with the email, never the password)', Boolean(failEntry) && !JSON.stringify(failed.json).includes('wrong-password'));
  const booking = await api('GET', `/api/admin/activity?action=booking.create&entityId=${tripId}`, admin.token);
  check('booking logged with who and which trip', booking.json.entries?.[0]?.actorId === admin.id);
  const prefix = await api('GET', `/api/admin/activity?action=admin.db.&limit=50`, admin.token);
  check('filter by action group (admin.db.*)', prefix.json.entries?.length > 0 && prefix.json.entries.every((e: any) => e.action.startsWith('admin.db.')));
  const byActor = await api('GET', `/api/admin/activity?actor=${encodeURIComponent('DB admin')}&limit=50`, admin.token);
  check('filter by person (name search)', byActor.json.entries?.length > 0 && byActor.json.entries.every((e: any) => e.actorName === 'DB admin'));
  const older = await api('GET', `/api/admin/activity?limit=2&before=${prefix.json.entries[0].id}`, admin.token);
  check('paging with ?before=', older.json.entries?.every((e: any) => Number(e.id) < Number(prefix.json.entries[0].id)));
  check('admins get new activity live over the WebSocket', live.some((m) => m.type === 'activity' && m.entry?.action === 'admin.db.update'));

  // ---------------------------------------------------------- charts
  const stats = await api('GET', '/api/admin/activity/stats?range=24h', admin.token);
  check('24-hour chart: 24 hourly buckets', stats.json.labels?.length === 24 && stats.json.unit === 'hour');
  check('chart counts today\'s sign-ups and bookings', stats.json.series?.signups?.total >= 2 && stats.json.series?.bookings?.total >= 1);
  const week = await api('GET', '/api/admin/activity/stats?range=7d', admin.token);
  check('7-day chart: 7 daily buckets', week.json.labels?.length === 7 && week.json.unit === 'day');

  // ---------------------------------------------------------- health + maintenance + cancel
  const health = await api('GET', '/api/admin/db/health', admin.token);
  check('health: server, size, connections, cache ratio',
    Boolean(health.json.server?.version) && health.json.server.databaseBytes > 0 && health.json.connections?.total >= 1 &&
    health.json.activity.cacheHitRatio > 0);
  check('health: per-table and per-index statistics', health.json.tables?.some((t: any) => t.name === 'users') && health.json.indexes?.length > 0);
  check('health: app query timings recorded', health.json.queryStats?.totalCalls > 50 && health.json.queryStats.byTotalTime.length > 0);
  check('health: size history has a snapshot', health.json.sizeHistory?.length >= 1);
  const analyze = await api('POST', '/api/admin/db/tables/users/maintenance', admin.token, { operation: 'analyze' });
  check('run ANALYZE on a table', analyze.status === 200 && /ANALYZE finished/.test(analyze.json.message));

  const sleeper = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await sleeper.connect();
  const sleeping = sleeper.query('SELECT pg_sleep(30) /* db-admin-smoke */').then(() => 'finished', (e) => e.message as string);
  await sleep(700);
  const live2 = await api('GET', '/api/admin/db/health', admin.token);
  const target = live2.json.liveQueries?.find((q: any) => q.query?.includes('db-admin-smoke') && q.state === 'active');
  check('a running query shows in live queries', Boolean(target), target ? `pid ${target.pid}, ${target.runningSeconds?.toFixed(1)} s` : '');
  if (target) {
    const cancel = await api('POST', `/api/admin/db/queries/${target.pid}/cancel`, admin.token);
    const outcome = await sleeping;
    check('admin cancels it', cancel.status === 200 && /cancel/i.test(outcome), outcome);
  }
  await sleeper.end();

  ws.close();
  await db.end();
  console.log(failures === 0 ? `\nALL CHECKS PASSED (${checks})` : `\n${failures} CHECK(S) FAILED of ${checks}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error(error);
  await db.end();
  process.exit(1);
});
