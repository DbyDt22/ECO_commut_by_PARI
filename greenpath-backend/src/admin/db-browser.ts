// Admin Database browser: list, search, filter, sort, view, edit, add and
// delete rows of the app's tables, like a small database tool inside the
// dashboard.
//
// Safety rules:
//  - Only the tables in TABLES below. Column names come from Postgres's
//    own catalog, never from the request; every value is a query
//    parameter cast to the column's real type. No raw SQL from the browser.
//  - Hidden columns (password and code hashes) are never read or returned.
//    For users, a new password can be SET (it is hashed), never seen.
//  - Read-only columns: ids, generated geometry, creation times.
//  - wallet_ledger is append-only by design (a database trigger refuses
//    UPDATE/DELETE): add a correcting entry instead.
//  - activity_log, db_size_snapshots, trip_emissions (calculated) and the
//    road network are read-only.
//  - An admin can't delete their own account or remove their own admin
//    role, and the last admin can't be demoted or deleted.
//  - Every change is written to the activity log with before/after values.
import bcrypt from 'bcryptjs';
import type { PoolClient } from 'pg';
import { pool } from '../db/client.js';
import { recordActivity } from './activity-log.js';

export type TableMode = 'edit' | 'append' | 'readonly';

type TableConfig = {
  label: string;
  group: 'People' | 'Trips' | 'Safety' | 'Money' | 'Carbon' | 'Security' | 'System' | 'Road network';
  description: string;
  pk: string;
  mode: TableMode;
  hidden?: string[];
  readOnlyColumns?: string[];
  noInsert?: string; // reason inserts are not offered
  search?: string[];
  sort: { column: string; dir: 'asc' | 'desc' };
  titleColumn?: string;
  passwordField?: boolean;
  note?: string;
};

export const TABLES: Record<string, TableConfig> = {
  users: {
    label: 'Users',
    group: 'People',
    description: 'Every employee account, admins included.',
    pk: 'id',
    mode: 'edit',
    hidden: ['password_hash'],
    readOnlyColumns: ['id', 'created_at'],
    search: ['full_name', 'email', 'phone', 'company'],
    sort: { column: 'created_at', dir: 'desc' },
    titleColumn: 'full_name',
    passwordField: true,
    note: 'Passwords are never shown. Use "New password" to set one. You cannot remove your own admin role or delete yourself.',
  },
  vehicles: {
    label: 'Vehicles',
    group: 'Trips',
    description: 'Cars and shuttles registered by drivers.',
    pk: 'id',
    mode: 'edit',
    readOnlyColumns: ['id', 'created_at'],
    search: ['plate', 'model'],
    sort: { column: 'created_at', dir: 'desc' },
    titleColumn: 'plate',
  },
  trips: {
    label: 'Trips',
    group: 'Trips',
    description: 'Published rides, with status, seats and route.',
    pk: 'id',
    mode: 'edit',
    readOnlyColumns: ['id', 'created_at', 'route_geom'],
    search: ['status'],
    sort: { column: 'departure_time', dir: 'desc' },
    note: 'Direct edits skip the app\'s rules: changing status here does not notify riders, settle fares or stop live tracking. Prefer the Trips page actions where they exist.',
  },
  bookings: {
    label: 'Bookings',
    group: 'Trips',
    description: 'Seats booked on trips (confirmed, waitlisted, cancelled).',
    pk: 'id',
    mode: 'edit',
    readOnlyColumns: ['id', 'created_at'],
    search: ['status'],
    sort: { column: 'created_at', dir: 'desc' },
    note: 'Editing a booking does not update the trip\'s seats_booked counter or promote the waitlist.',
  },
  trip_locations: {
    label: 'GPS pings',
    group: 'Safety',
    description: 'Positions sent by drivers during live trips (deleted after the retention period).',
    pk: 'id',
    mode: 'edit',
    readOnlyColumns: ['id', 'geom'],
    noInsert: 'GPS pings come from the driver app.',
    sort: { column: 'recorded_at', dir: 'desc' },
  },
  safety_alerts: {
    label: 'Safety alerts',
    group: 'Safety',
    description: 'SOS presses and detector alerts (off route, stall, signal lost, overdue).',
    pk: 'id',
    mode: 'edit',
    readOnlyColumns: ['id', 'created_at'],
    search: ['message', 'kind', 'level', 'status'],
    sort: { column: 'created_at', dir: 'desc' },
  },
  emergency_contacts: {
    label: 'Emergency contacts',
    group: 'Safety',
    description: 'People notified when an employee sends an SOS.',
    pk: 'id',
    mode: 'edit',
    readOnlyColumns: ['id', 'created_at'],
    search: ['name', 'email', 'phone', 'relationship'],
    sort: { column: 'created_at', dir: 'desc' },
    titleColumn: 'name',
  },
  safety_preferences: {
    label: 'Safety preferences',
    group: 'Safety',
    description: 'Women-only access and trip sharing, per user.',
    pk: 'user_id',
    mode: 'edit',
    sort: { column: 'updated_at', dir: 'desc' },
  },
  wallet_ledger: {
    label: 'Wallet ledger',
    group: 'Money',
    description: 'Every money movement: top-ups, employer credit, fares, driver earnings.',
    pk: 'id',
    mode: 'append',
    readOnlyColumns: ['id', 'created_at'],
    search: ['kind', 'note'],
    sort: { column: 'created_at', dir: 'desc' },
    note: 'Append-only: entries can never be changed or deleted (a database rule enforces it). To fix a mistake, add a correcting entry. Amounts are in cents (LKR 1 = 100). A fare must be negative.',
  },
  emission_factors: {
    label: 'Emission factors',
    group: 'Carbon',
    description: 'kg CO2e per vehicle-km by vehicle size and fuel, one set per reporting year (DESNZ 2026 seeded).',
    pk: 'id',
    mode: 'edit',
    readOnlyColumns: ['id'],
    search: ['factor_set', 'vehicle_class', 'fuel_type', 'source'],
    sort: { column: 'vehicle_class', dir: 'asc' },
    note: 'Changing a factor does not change trips already recorded: open Carbon and press Recalculate for the period. A new reporting year = add rows with that year (a trip uses the newest year not after it).',
  },
  trip_emissions: {
    label: 'Trip CO2e',
    group: 'Carbon',
    description: 'One row per completed trip: the factor used, CO2e emitted, the drive-alone baseline and CO2e avoided (grams).',
    pk: 'trip_id',
    mode: 'readonly',
    search: ['ride_type', 'vehicle_class', 'fuel_type', 'factor_set'],
    sort: { column: 'completed_at', dir: 'desc' },
    note: 'Calculated automatically when a trip completes. To change these, fix the factor or the vehicle and use Recalculate on the Carbon page.',
  },
  otp_requests: {
    label: 'Email codes',
    group: 'Security',
    description: 'Email verification codes (the codes themselves are stored hashed and never shown).',
    pk: 'id',
    mode: 'edit',
    hidden: ['code_hash'],
    readOnlyColumns: ['id', 'created_at'],
    noInsert: 'Codes are created when someone asks for one in the app.',
    search: ['email'],
    sort: { column: 'created_at', dir: 'desc' },
  },
  password_reset_requests: {
    label: 'Password resets',
    group: 'Security',
    description: 'Password-reset codes (stored hashed and never shown).',
    pk: 'id',
    mode: 'edit',
    hidden: ['code_hash'],
    readOnlyColumns: ['id', 'created_at'],
    noInsert: 'Reset codes are created from the app.',
    search: ['email'],
    sort: { column: 'created_at', dir: 'desc' },
  },
  activity_log: {
    label: 'Activity log',
    group: 'System',
    description: 'Audit trail of everything that changed data. Read-only so it can be trusted.',
    pk: 'id',
    mode: 'readonly',
    search: ['action', 'summary', 'entity_type', 'entity_id'],
    sort: { column: 'id', dir: 'desc' },
  },
  db_size_snapshots: {
    label: 'Size snapshots',
    group: 'System',
    description: 'Hourly database size readings for the health chart.',
    pk: 'at',
    mode: 'readonly',
    sort: { column: 'at', dir: 'desc' },
  },
  road_nodes: {
    label: 'Road nodes',
    group: 'Road network',
    description: 'Junctions of the OpenStreetMap road graph used by the router.',
    pk: 'id',
    mode: 'readonly',
    sort: { column: 'id', dir: 'asc' },
    note: 'The router loads this graph into memory; change it by re-importing OSM data (scripts/import-osm-roads.ts).',
  },
  road_edges: {
    label: 'Road edges',
    group: 'Road network',
    description: 'Road segments between nodes, with length and travel time.',
    pk: 'id',
    mode: 'readonly',
    sort: { column: 'id', dir: 'asc' },
    note: 'The router loads this graph into memory; change it by re-importing OSM data (scripts/import-osm-roads.ts).',
  },
};

export const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

// --- column metadata (from the Postgres catalog) ------------------------

export type ColumnKind = 'text' | 'integer' | 'number' | 'boolean' | 'datetime' | 'date' | 'uuid' | 'json' | 'geometry' | 'other';

export type ColumnMeta = {
  name: string;
  type: string; // Postgres type, e.g. "timestamp with time zone"
  kind: ColumnKind;
  nullable: boolean;
  hasDefault: boolean;
  generated: boolean;
  editable: boolean;
  options: string[] | null; // allowed values from a CHECK (x IN (...)) rule
  references: { table: string; column: string } | null;
};

export type TableMeta = {
  name: string;
  label: string;
  group: string;
  description: string;
  mode: TableMode;
  pk: string;
  insertable: boolean;
  noInsertReason: string | null;
  note: string | null;
  titleColumn: string | null;
  passwordField: boolean;
  searchable: string[];
  defaultSort: { column: string; dir: 'asc' | 'desc' };
  columns: ColumnMeta[];
  referencedBy: { table: string; column: string }[];
};

function kindOf(type: string): ColumnKind {
  if (type === 'boolean') return 'boolean';
  if (['integer', 'bigint', 'smallint'].includes(type)) return 'integer';
  if (['double precision', 'real'].includes(type) || type.startsWith('numeric')) return 'number';
  if (type.startsWith('timestamp')) return 'datetime';
  if (type === 'date') return 'date';
  if (type === 'uuid') return 'uuid';
  if (type === 'jsonb' || type === 'json') return 'json';
  if (type.startsWith('geography') || type.startsWith('geometry')) return 'geometry';
  if (type === 'text' || type === 'citext' || type.startsWith('character')) return 'text';
  return 'other';
}

const metaCache = new Map<string, { at: number; meta: TableMeta }>();

export async function tableMeta(table: string): Promise<TableMeta | null> {
  const config = TABLES[table];
  if (!config) return null;
  const cached = metaCache.get(table);
  if (cached && Date.now() - cached.at < 60_000) return cached.meta;

  const [cols, checks, fks, refs] = await Promise.all([
    pool.query<{ name: string; type: string; notnull: boolean; has_default: boolean; generated: boolean }>(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
              (d.adbin IS NOT NULL) AS has_default, (a.attgenerated <> '') AS generated
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
       ORDER BY a.attnum`,
      [table],
    ),
    pool.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'`,
      [table],
    ),
    pool.query<{ col: string; ref_table: string; ref_col: string }>(
      `SELECT a.attname AS col, cl.relname AS ref_table, af.attname AS ref_col
       FROM pg_constraint c
       JOIN pg_class cl ON cl.oid = c.confrelid
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = c.confkey[1]
       WHERE c.conrelid = $1::regclass AND c.contype = 'f' AND array_length(c.conkey, 1) = 1`,
      [table],
    ),
    pool.query<{ table_name: string; col: string }>(
      `SELECT cl.relname AS table_name, a.attname AS col
       FROM pg_constraint c
       JOIN pg_class cl ON cl.oid = c.conrelid
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.confrelid = $1::regclass AND c.contype = 'f' AND array_length(c.conkey, 1) = 1
       ORDER BY 1, 2`,
      [table],
    ),
  ]);

  const hidden = new Set(config.hidden ?? []);
  const readOnly = new Set([...(config.readOnlyColumns ?? []), config.pk]);
  const columns: ColumnMeta[] = cols.rows
    .filter((c) => !hidden.has(c.name))
    .map((c) => {
      const kind = kindOf(c.type);
      let options: string[] | null = null;
      for (const { def } of checks.rows) {
        // CHECK ((status = ANY (ARRAY['a'::text, 'b'::text])))
        const pattern = new RegExp(`\\(?${c.name}\\)?(?:::text)? = ANY \\(\\(?ARRAY\\[([^\\]]+)\\]`);
        const match = pattern.exec(def);
        if (match) {
          options = [...match[1].matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));
          break;
        }
      }
      const fk = fks.rows.find((f) => f.col === c.name);
      return {
        name: c.name,
        type: c.type,
        kind,
        nullable: !c.notnull,
        hasDefault: c.has_default,
        generated: c.generated,
        editable: config.mode === 'edit' && !readOnly.has(c.name) && !c.generated && kind !== 'geometry',
        options,
        references: fk ? { table: fk.ref_table, column: fk.ref_col } : null,
      };
    });

  const meta: TableMeta = {
    name: table,
    label: config.label,
    group: config.group,
    description: config.description,
    mode: config.mode,
    pk: config.pk,
    insertable: config.mode !== 'readonly' && !config.noInsert,
    noInsertReason: config.noInsert ?? (config.mode === 'readonly' ? 'This table is read-only.' : null),
    note: config.note ?? null,
    titleColumn: config.titleColumn ?? null,
    passwordField: Boolean(config.passwordField),
    searchable: (config.search ?? []).filter((s) => columns.some((c) => c.name === s)),
    defaultSort: config.sort,
    columns,
    referencedBy: refs.rows
      .filter((r) => r.table_name in TABLES)
      .map((r) => ({ table: r.table_name, column: r.col })),
  };
  metaCache.set(table, { at: Date.now(), meta });
  return meta;
}

// SELECT list: geometry as readable WKT text; hidden columns left out.
function selectList(meta: TableMeta): string {
  return meta.columns
    .map((c) => (c.kind === 'geometry' ? `ST_AsText(${quoteIdent(c.name)}) AS ${quoteIdent(c.name)}` : quoteIdent(c.name)))
    .join(', ');
}

// --- listing -------------------------------------------------------------

export type Filter = { column: string; op: 'eq' | 'neq' | 'contains' | 'gt' | 'lt' | 'is_null' | 'not_null'; value?: string };

export type ListQuery = {
  search?: string;
  filters?: Filter[];
  sort?: string;
  dir?: 'asc' | 'desc';
  page?: number;
  pageSize?: number;
};

export class BrowserError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function buildWhere(meta: TableMeta, query: ListQuery, values: unknown[]): string {
  const where: string[] = [];
  const param = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const search = query.search?.trim();
  if (search) {
    const p = param(search);
    const parts = meta.searchable.map((c) => `${quoteIdent(c)}::text ILIKE '%' || ${p} || '%'`);
    parts.push(`${quoteIdent(meta.pk)}::text = ${p}`);
    where.push(`(${parts.join(' OR ')})`);
  }
  for (const filter of query.filters ?? []) {
    const column = meta.columns.find((c) => c.name === filter.column);
    if (!column) throw new BrowserError(400, `Unknown column "${filter.column}".`);
    const col = column.kind === 'geometry' ? `ST_AsText(${quoteIdent(column.name)})` : quoteIdent(column.name);
    const value = filter.value ?? '';
    switch (filter.op) {
      case 'eq':
        where.push(`${col}::text = ${param(value)}`);
        break;
      case 'neq':
        where.push(`${col}::text IS DISTINCT FROM ${param(value)}`);
        break;
      case 'contains':
        where.push(`${col}::text ILIKE '%' || ${param(value)} || '%'`);
        break;
      case 'gt':
      case 'lt':
        if (!['integer', 'number', 'datetime', 'date'].includes(column.kind)) {
          throw new BrowserError(400, `"${column.name}" can't be compared with > or <.`);
        }
        where.push(`${col} ${filter.op === 'gt' ? '>' : '<'} ${param(value)}::${column.type}`);
        break;
      case 'is_null':
        where.push(`${col} IS NULL`);
        break;
      case 'not_null':
        where.push(`${col} IS NOT NULL`);
        break;
      default:
        throw new BrowserError(400, 'Unknown filter.');
    }
  }
  return where.length ? `WHERE ${where.join(' AND ')}` : '';
}

export async function listRows(table: string, query: ListQuery) {
  const meta = await tableMeta(table);
  if (!meta) throw new BrowserError(404, 'Unknown table.');
  const values: unknown[] = [];
  const where = buildWhere(meta, query, values);
  const sortColumn = meta.columns.find((c) => c.name === (query.sort ?? meta.defaultSort.column))?.name ?? meta.pk;
  const dir = (query.dir ?? (query.sort ? 'asc' : meta.defaultSort.dir)) === 'desc' ? 'DESC' : 'ASC';
  const pageSize = Math.min(Math.max(query.pageSize ?? 50, 1), 200);
  const page = Math.max(query.page ?? 1, 1);

  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT ${selectList(meta)} FROM ${quoteIdent(table)} ${where}
       ORDER BY ${quoteIdent(sortColumn)} ${dir} NULLS LAST, ${quoteIdent(meta.pk)} ${dir}
       LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      values,
    ),
    pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${quoteIdent(table)} ${where}`, values),
  ]);
  return { meta, rows: rows.rows, total: Number(count.rows[0].n), page, pageSize, sort: sortColumn, dir: dir.toLowerCase() };
}

// Rows for CSV export (same search/filters, up to 10,000 rows).
export async function exportRows(table: string, query: ListQuery): Promise<{ meta: TableMeta; csv: string; count: number }> {
  const meta = await tableMeta(table);
  if (!meta) throw new BrowserError(404, 'Unknown table.');
  const values: unknown[] = [];
  const where = buildWhere(meta, query, values);
  const result = await pool.query(
    `SELECT ${selectList(meta)} FROM ${quoteIdent(table)} ${where}
     ORDER BY ${quoteIdent(meta.defaultSort.column)} ${meta.defaultSort.dir.toUpperCase()} LIMIT 10000`,
    values,
  );
  const cell = (value: unknown) => {
    if (value === null || value === undefined) return '';
    const text = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const header = meta.columns.map((c) => c.name).join(',');
  const lines = result.rows.map((row) => meta.columns.map((c) => cell(row[c.name])).join(','));
  return { meta, csv: [header, ...lines].join('\r\n') + '\r\n', count: result.rows.length };
}

// --- one row ---------------------------------------------------------------

async function selectRow(db: Pick<PoolClient, 'query'>, meta: TableMeta, pk: string, lock = false) {
  const result = await db.query(
    `SELECT ${selectList(meta)} FROM ${quoteIdent(meta.name)} WHERE ${quoteIdent(meta.pk)}::text = $1 ${lock ? 'FOR UPDATE' : ''}`,
    [pk],
  );
  return result.rows[0] ?? null;
}

export async function getRow(table: string, pk: string) {
  const meta = await tableMeta(table);
  if (!meta) throw new BrowserError(404, 'Unknown table.');
  const row = await selectRow(pool, meta, pk);
  if (!row) throw new BrowserError(404, 'That row does not exist (it may have been deleted).');
  // How many rows in other tables point at this one (for "related" links).
  const related = await Promise.all(
    meta.referencedBy.map(async (ref) => {
      const r = await pool.query<{ n: string }>(
        `SELECT count(*) AS n FROM ${quoteIdent(ref.table)} WHERE ${quoteIdent(ref.column)}::text = $1`,
        [pk],
      );
      return { table: ref.table, column: ref.column, label: TABLES[ref.table]?.label ?? ref.table, count: Number(r.rows[0].n) };
    }),
  );
  return { meta, row, related };
}

// --- value conversion --------------------------------------------------------

// Turn what the dashboard sent into a parameter for `$n::<type>`.
function toParam(column: ColumnMeta, value: unknown): unknown {
  if (value === null || value === undefined || (value === '' && column.kind !== 'text')) {
    if (!column.nullable && !column.hasDefault) throw new BrowserError(400, `"${column.name}" can't be empty.`);
    return null;
  }
  switch (column.kind) {
    case 'boolean':
      if (value === true || value === 'true') return true;
      if (value === false || value === 'false') return false;
      throw new BrowserError(400, `"${column.name}" must be true or false.`);
    case 'integer':
    case 'number': {
      const num = typeof value === 'number' ? value : Number(String(value).trim());
      if (!Number.isFinite(num) || (column.kind === 'integer' && !Number.isInteger(num))) {
        throw new BrowserError(400, `"${column.name}" must be ${column.kind === 'integer' ? 'a whole number' : 'a number'}.`);
      }
      return String(num);
    }
    case 'json':
      if (typeof value === 'string') {
        try {
          JSON.parse(value);
          return value;
        } catch {
          throw new BrowserError(400, `"${column.name}" is not valid JSON.`);
        }
      }
      return JSON.stringify(value);
    default:
      if (column.options && !column.options.includes(String(value))) {
        throw new BrowserError(400, `"${column.name}" must be one of: ${column.options.join(', ')}.`);
      }
      return String(value);
  }
}

// Postgres errors -> sentences an admin can act on.
export function friendlyDbError(error: unknown): BrowserError | null {
  const e = error as { code?: string; detail?: string; constraint?: string; column?: string; table?: string; message?: string };
  switch (e?.code) {
    case '23505':
      return new BrowserError(409, `That value must be unique. ${e.detail ?? ''}`.trim());
    case '23503':
      return new BrowserError(
        409,
        e.detail?.includes('still referenced')
          ? `Other rows still point to this one, so it can't be changed or deleted. ${e.detail}`
          : `That id doesn't exist in the linked table. ${e.detail ?? ''}`.trim(),
      );
    case '23514':
      return new BrowserError(400, `Not allowed by the rule "${e.constraint}".`);
    case '23502':
      return new BrowserError(400, `"${e.column}" can't be empty.`);
    case '22P02':
    case '22007':
    case '22008':
    case '22003':
    case '22023':
    case '42804':
      return new BrowserError(400, `Invalid value: ${e.message}`);
    case 'P0001':
      return new BrowserError(409, e.message ?? 'Refused by a database rule.');
    default:
      return null;
  }
}

type Actor = { id: string; ip?: string | null };

function diff(before: Record<string, unknown> | null, after: Record<string, unknown>, columns: string[]) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const name of columns) {
    const from = before?.[name] ?? null;
    const to = after[name] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[name] = { from, to };
  }
  return changes;
}

async function guardUsers(client: PoolClient, actor: Actor, pk: string, change: 'delete' | { role?: unknown }) {
  const target = await client.query<{ role: string }>('SELECT role FROM users WHERE id::text = $1', [pk]);
  const current = target.rows[0];
  if (!current) return;
  const losingAdmin = current.role === 'admin' && (change === 'delete' || (change.role !== undefined && change.role !== 'admin'));
  if (!losingAdmin) return;
  if (pk === actor.id) {
    throw new BrowserError(409, change === 'delete' ? "You can't delete your own account." : "You can't remove your own admin role.");
  }
  const admins = await client.query<{ n: string }>(`SELECT count(*) AS n FROM users WHERE role = 'admin'`);
  if (Number(admins.rows[0].n) <= 1) throw new BrowserError(409, 'This is the last admin; keep at least one.');
}

// --- edit ------------------------------------------------------------------------

export async function updateRow(table: string, pk: string, changes: Record<string, unknown>, actor: Actor) {
  const meta = await tableMeta(table);
  if (!meta) throw new BrowserError(404, 'Unknown table.');
  if (meta.mode !== 'edit') {
    throw new BrowserError(405, meta.mode === 'append' ? 'This table is append-only: add a correcting entry instead.' : 'This table is read-only.');
  }
  const entries = Object.entries(changes ?? {});
  if (entries.length === 0) throw new BrowserError(400, 'Nothing to change.');

  const sets: string[] = [];
  const values: unknown[] = [];
  const changedNames: string[] = [];
  let passwordChanged = false;
  for (const [name, value] of entries) {
    if (name === 'new_password' && meta.passwordField) {
      if (typeof value !== 'string' || value.length < 8) throw new BrowserError(400, 'New password must be at least 8 characters.');
      values.push(await bcrypt.hash(value, 12));
      sets.push(`password_hash = $${values.length}`);
      passwordChanged = true;
      continue;
    }
    const column = meta.columns.find((c) => c.name === name);
    if (!column) throw new BrowserError(400, `Unknown column "${name}".`);
    if (!column.editable) throw new BrowserError(400, `"${name}" can't be edited.`);
    values.push(toParam(column, value));
    sets.push(`${quoteIdent(name)} = $${values.length}::${column.type}`);
    changedNames.push(name);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const before = await selectRow(client, meta, pk, true);
    if (!before) throw new BrowserError(404, 'That row does not exist (it may have been deleted).');
    if (table === 'users') await guardUsers(client, actor, pk, { role: changes.role });
    if ((table === 'safety_preferences' || table === 'emission_factors') && 'updated_at' in before && !changedNames.includes('updated_at')) {
      sets.push('updated_at = now()');
    }
    values.push(pk);
    const updated = await client.query(
      `UPDATE ${quoteIdent(table)} SET ${sets.join(', ')} WHERE ${quoteIdent(meta.pk)}::text = $${values.length}
       RETURNING ${selectList(meta)}`,
      values,
    );
    await client.query('COMMIT');
    const after = updated.rows[0];
    const changed = diff(before, after, changedNames);
    if (passwordChanged) changed.password = { from: '(hidden)', to: '(new password set)' };
    recordActivity({
      action: 'admin.db.update',
      actorId: actor.id,
      entityType: table,
      entityId: pk,
      summary: `Edited ${meta.label} row: ${Object.keys(changed).join(', ') || 'no visible change'}`,
      details: { table, changes: changed },
      ip: actor.ip,
    });
    return after;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw friendlyDbError(error) ?? error;
  } finally {
    client.release();
  }
}

// --- add --------------------------------------------------------------------------

export async function insertRow(table: string, input: Record<string, unknown>, actor: Actor) {
  const meta = await tableMeta(table);
  if (!meta) throw new BrowserError(404, 'Unknown table.');
  if (!meta.insertable) throw new BrowserError(405, meta.noInsertReason ?? 'Rows cannot be added here.');

  const names: string[] = [];
  const exprs: string[] = [];
  const values: unknown[] = [];
  const add = (name: string, expr: string, value?: unknown) => {
    names.push(quoteIdent(name));
    if (value === undefined) exprs.push(expr);
    else {
      values.push(value);
      exprs.push(expr.replace('?', `$${values.length}`));
    }
  };

  // Primary key: generated here when it's a plain uuid with no default;
  // a key that points at another table (safety_preferences.user_id) must
  // be given.
  const pkColumn = meta.columns.find((c) => c.name === meta.pk);
  const pkGiven = Boolean(pkColumn && !pkColumn.hasDefault && pkColumn.references);
  if (pkColumn && !pkColumn.hasDefault && pkColumn.kind === 'uuid' && !pkColumn.references) add(meta.pk, 'gen_random_uuid()');
  if (pkGiven && (input?.[meta.pk] === undefined || input?.[meta.pk] === '')) {
    throw new BrowserError(400, `"${meta.pk}" is required.`);
  }

  for (const [name, value] of Object.entries(input ?? {})) {
    if (name === 'new_password' && meta.passwordField) continue;
    const column = meta.columns.find((c) => c.name === name);
    if (!column) throw new BrowserError(400, `Unknown column "${name}".`);
    const settable =
      (pkGiven && column.name === meta.pk) ||
      (meta.mode === 'append'
        ? !column.generated && column.name !== meta.pk && column.kind !== 'geometry' && column.name !== 'created_at'
        : column.editable);
    if (!settable) continue;
    if (value === '' || value === null || value === undefined) continue; // let the default apply
    add(name, `?::${column.type}`, toParam(column, value));
  }

  if (meta.passwordField) {
    const password = input?.new_password;
    if (typeof password !== 'string' || password.length < 8) throw new BrowserError(400, 'Set a password of at least 8 characters for the new user.');
    add('password_hash', '?', await bcrypt.hash(password, 12));
  }
  if (table === 'wallet_ledger' && !('created_by' in (input ?? {}))) add('created_by', '?::uuid', actor.id);

  try {
    const result = await pool.query(
      `INSERT INTO ${quoteIdent(table)} (${names.join(', ')}) VALUES (${exprs.join(', ')}) RETURNING ${selectList(meta)}`,
      values,
    );
    const row = result.rows[0];
    const pk = String(row[meta.pk]);
    recordActivity({
      action: 'admin.db.insert',
      actorId: actor.id,
      entityType: table,
      entityId: pk,
      summary: `Added a ${meta.label} row`,
      details: { table, values: Object.fromEntries(meta.columns.map((c) => [c.name, row[c.name]])) },
      ip: actor.ip,
    });
    return row;
  } catch (error) {
    throw friendlyDbError(error) ?? error;
  }
}

// --- delete -----------------------------------------------------------------------

export async function deleteRow(table: string, pk: string, actor: Actor) {
  const meta = await tableMeta(table);
  if (!meta) throw new BrowserError(404, 'Unknown table.');
  if (meta.mode !== 'edit') {
    throw new BrowserError(405, meta.mode === 'append' ? 'This table is append-only: entries can never be deleted.' : 'This table is read-only.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const before = await selectRow(client, meta, pk, true);
    if (!before) throw new BrowserError(404, 'That row does not exist (it may have been deleted).');
    if (table === 'users') await guardUsers(client, actor, pk, 'delete');
    await client.query(`DELETE FROM ${quoteIdent(table)} WHERE ${quoteIdent(meta.pk)}::text = $1`, [pk]);
    await client.query('COMMIT');
    recordActivity({
      action: 'admin.db.delete',
      actorId: actor.id,
      entityType: table,
      entityId: pk,
      summary: `Deleted a ${meta.label} row`,
      details: { table, deleted: before },
      ip: actor.ip,
    });
    return before;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw friendlyDbError(error) ?? error;
  } finally {
    client.release();
  }
}

// --- table list -------------------------------------------------------------------

export async function listTables() {
  const sizes = await pool.query<{ name: string; bytes: string }>(
    `SELECT relname AS name, pg_total_relation_size(relid) AS bytes FROM pg_stat_user_tables WHERE schemaname = 'public'`,
  );
  const bytes = new Map(sizes.rows.map((r) => [r.name, Number(r.bytes)]));
  return Promise.all(
    Object.entries(TABLES).map(async ([name, config]) => {
      const count = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${quoteIdent(name)}`);
      return {
        name,
        label: config.label,
        group: config.group,
        description: config.description,
        mode: config.mode,
        rows: Number(count.rows[0].n),
        bytes: bytes.get(name) ?? null,
      };
    }),
  );
}
