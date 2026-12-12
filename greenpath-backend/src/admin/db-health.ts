// Database health for the admin dashboard: size, connections, cache hit
// ratio, per-table and per-index statistics, live queries, the app's own
// query timings (query-stats.ts) and size-over-time snapshots.
// Everything comes from Postgres's built-in statistics views.
import { pool } from '../db/client.js';
import { getQueryStats } from '../db/query-stats.js';
import { quoteIdent, TABLES } from './db-browser.js';

const n = (value: unknown) => (value === null || value === undefined ? null : Number(value));

export async function databaseHealth() {
  const [server, db, connections, tables, indexes, active, extensions, snapshots] = await Promise.all([
    pool.query(
      `SELECT current_setting('server_version') AS version, current_database() AS name,
              pg_database_size(current_database()) AS bytes, pg_postmaster_start_time() AS started_at,
              current_setting('max_connections')::int AS max_connections,
              current_setting('TimeZone') AS timezone`,
    ),
    pool.query(
      `SELECT blks_hit, blks_read, xact_commit, xact_rollback, deadlocks, temp_bytes,
              tup_inserted, tup_updated, tup_deleted, tup_fetched, stats_reset
       FROM pg_stat_database WHERE datname = current_database()`,
    ),
    pool.query(
      `SELECT coalesce(state, 'background') AS state, count(*)::int AS count
       FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1 ORDER BY 2 DESC`,
    ),
    pool.query(
      `SELECT relname AS name, n_live_tup AS live_rows, n_dead_tup AS dead_rows, seq_scan, idx_scan,
              n_tup_ins AS inserts, n_tup_upd AS updates, n_tup_del AS deletes,
              greatest(last_vacuum, last_autovacuum) AS last_vacuum,
              greatest(last_analyze, last_autoanalyze) AS last_analyze,
              pg_total_relation_size(relid) AS total_bytes, pg_relation_size(relid) AS table_bytes,
              pg_indexes_size(relid) AS index_bytes
       FROM pg_stat_user_tables WHERE schemaname = 'public' ORDER BY pg_total_relation_size(relid) DESC`,
    ),
    pool.query(
      `SELECT s.relname AS table_name, s.indexrelname AS index_name, s.idx_scan AS scans,
              pg_relation_size(s.indexrelid) AS bytes, i.indisunique AS unique, i.indisprimary AS primary
       FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
       WHERE s.schemaname = 'public' ORDER BY s.relname, s.indexrelname`,
    ),
    pool.query(
      `SELECT pid, usename AS user_name, application_name, client_addr::text AS client, state,
              wait_event_type, wait_event,
              extract(epoch FROM now() - query_start)::float AS running_seconds,
              extract(epoch FROM now() - backend_start)::float AS connected_seconds,
              left(regexp_replace(query, '\\s+', ' ', 'g'), 300) AS query
       FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
       ORDER BY (state = 'active') DESC, query_start NULLS LAST`,
    ),
    pool.query(`SELECT extname AS name, extversion AS version FROM pg_extension ORDER BY 1`),
    pool.query(
      `SELECT at, database_bytes, total_rows, connections FROM db_size_snapshots
       WHERE at > now() - interval '30 days' ORDER BY at`,
    ),
  ]);

  const s = server.rows[0];
  const d = db.rows[0] ?? {};
  const hits = n(d.blks_hit) ?? 0;
  const reads = n(d.blks_read) ?? 0;
  const commits = n(d.xact_commit) ?? 0;
  const rollbacks = n(d.xact_rollback) ?? 0;

  return {
    server: {
      version: s.version,
      database: s.name,
      databaseBytes: n(s.bytes),
      startedAt: s.started_at,
      maxConnections: s.max_connections,
      timezone: s.timezone,
    },
    connections: {
      byState: connections.rows,
      total: connections.rows.reduce((sum, r) => sum + r.count, 0),
      appPool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
    },
    activity: {
      cacheHitRatio: hits + reads > 0 ? hits / (hits + reads) : null,
      commits,
      rollbacks,
      rollbackRatio: commits + rollbacks > 0 ? rollbacks / (commits + rollbacks) : null,
      deadlocks: n(d.deadlocks),
      tempBytes: n(d.temp_bytes),
      rowsInserted: n(d.tup_inserted),
      rowsUpdated: n(d.tup_updated),
      rowsDeleted: n(d.tup_deleted),
      rowsFetched: n(d.tup_fetched),
      statsSince: d.stats_reset ?? s.started_at,
    },
    tables: tables.rows.map((t) => ({
      name: t.name,
      browsable: t.name in TABLES,
      liveRows: n(t.live_rows),
      deadRows: n(t.dead_rows),
      seqScans: n(t.seq_scan),
      indexScans: n(t.idx_scan),
      inserts: n(t.inserts),
      updates: n(t.updates),
      deletes: n(t.deletes),
      lastVacuum: t.last_vacuum,
      lastAnalyze: t.last_analyze,
      totalBytes: n(t.total_bytes),
      tableBytes: n(t.table_bytes),
      indexBytes: n(t.index_bytes),
    })),
    indexes: indexes.rows.map((i) => ({
      table: i.table_name,
      name: i.index_name,
      scans: n(i.scans),
      bytes: n(i.bytes),
      unique: i.unique,
      primary: i.primary,
    })),
    liveQueries: active.rows.map((q) => ({
      pid: q.pid,
      user: q.user_name,
      application: q.application_name,
      client: q.client,
      state: q.state,
      wait: q.wait_event_type ? `${q.wait_event_type}: ${q.wait_event}` : null,
      runningSeconds: q.state === 'active' ? n(q.running_seconds) : null,
      connectedSeconds: n(q.connected_seconds),
      query: q.query,
    })),
    extensions: extensions.rows,
    queryStats: getQueryStats(),
    sizeHistory: snapshots.rows.map((r) => ({
      at: r.at,
      databaseBytes: n(r.database_bytes),
      totalRows: n(r.total_rows),
      connections: r.connections,
    })),
  };
}

// Stop a running query on this database (never this connection itself).
export async function cancelQuery(pid: number): Promise<boolean> {
  const result = await pool.query<{ ok: boolean }>(
    `SELECT pg_cancel_backend(pid) AS ok FROM pg_stat_activity
     WHERE pid = $1 AND datname = current_database() AND pid <> pg_backend_pid()`,
    [pid],
  );
  return result.rows[0]?.ok === true;
}

// ANALYZE refreshes planner statistics; VACUUM (ANALYZE) also reclaims
// space from dead rows. Both are safe to run while the app is in use.
export async function maintainTable(table: string, operation: 'analyze' | 'vacuum'): Promise<number> {
  if (!(table in TABLES)) throw new Error('Unknown table');
  const started = performance.now();
  await pool.query(`${operation === 'vacuum' ? 'VACUUM (ANALYZE)' : 'ANALYZE'} ${quoteIdent(table)}`);
  return Math.round(performance.now() - started);
}

// One snapshot per hour at most (called at start-up and hourly).
export async function takeSizeSnapshot(): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO db_size_snapshots (at, database_bytes, total_rows, connections)
     SELECT now(), pg_database_size(current_database()),
            (SELECT coalesce(sum(n_live_tup), 0) FROM pg_stat_user_tables WHERE schemaname = 'public'),
            (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())
     WHERE NOT EXISTS (SELECT 1 FROM db_size_snapshots WHERE at > now() - interval '55 minutes')`,
  );
  await pool.query(`DELETE FROM db_size_snapshots WHERE at < now() - interval '90 days'`);
  return (result.rowCount ?? 0) > 0;
}
