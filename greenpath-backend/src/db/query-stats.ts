// Times every SQL query the backend runs, so the admin "Database health"
// page can show the slowest and most expensive queries. Works without any
// Postgres extension (pg_stat_statements needs a server restart with
// shared_preload_libraries, which a student Mac setup usually lacks).
//
// Only the SQL text is kept (whitespace collapsed, cut to 400 chars),
// never the parameter values, which can hold personal data.
import pg from 'pg';

type Stat = {
  text: string;
  calls: number;
  totalMs: number;
  maxMs: number;
  errors: number;
  rows: number;
  lastAt: number;
};

const stats = new Map<string, Stat>();
const slowLog: { at: number; ms: number; text: string; error: boolean }[] = [];
const MAX_DISTINCT = 500;
const SLOW_LOG_SIZE = 50;
const startedAt = Date.now();
let installed = false;

export function slowQueryMs(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.SLOW_QUERY_MS);
  return Number.isFinite(value) && value > 0 ? value : 200;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 400);
}

function record(text: string, ms: number, error: boolean, rows: number | null | undefined): void {
  const key = normalize(text);
  let stat = stats.get(key);
  if (!stat) {
    if (stats.size >= MAX_DISTINCT) {
      // Drop the least-used query to keep memory bounded.
      let victim: string | null = null;
      let fewest = Infinity;
      for (const [k, s] of stats) if (s.calls < fewest) (fewest = s.calls), (victim = k);
      if (victim) stats.delete(victim);
    }
    stat = { text: key, calls: 0, totalMs: 0, maxMs: 0, errors: 0, rows: 0, lastAt: 0 };
    stats.set(key, stat);
  }
  stat.calls += 1;
  stat.totalMs += ms;
  stat.maxMs = Math.max(stat.maxMs, ms);
  stat.rows += rows ?? 0;
  stat.lastAt = Date.now();
  if (error) stat.errors += 1;
  if (ms >= slowQueryMs()) {
    slowLog.push({ at: Date.now(), ms, text: key, error });
    if (slowLog.length > SLOW_LOG_SIZE) slowLog.shift();
  }
}

// Wraps pg's Client.prototype.query once at start-up. Handles both the
// promise style (our code) and the callback style (pg's Pool uses it).
export function installQueryStats(): void {
  if (installed) return;
  installed = true;
  const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = proto.query;
  proto.query = function (this: unknown, ...args: unknown[]) {
    const config = args[0] as string | { text?: unknown; submit?: unknown } | undefined;
    const text = typeof config === 'string' ? config : config && typeof config.text === 'string' ? config.text : null;
    if (!text || (typeof config === 'object' && typeof config?.submit === 'function')) {
      return original.apply(this, args); // cursors / streams: leave alone
    }
    const start = performance.now();
    const done = (error: unknown, result?: { rowCount?: number | null }) =>
      record(text, performance.now() - start, Boolean(error), result?.rowCount);

    const cbIndex = args.findIndex((arg) => typeof arg === 'function');
    if (cbIndex >= 0) {
      const callback = args[cbIndex] as (...cbArgs: unknown[]) => unknown;
      args[cbIndex] = function (this: unknown, error: unknown, result: { rowCount?: number | null }) {
        done(error, result);
        return callback.apply(this, [error, result]);
      };
      return original.apply(this, args);
    }
    const returned = original.apply(this, args) as Promise<{ rowCount?: number | null }> | undefined;
    if (returned && typeof returned.then === 'function') {
      returned.then(
        (result) => done(null, result),
        (error) => done(error),
      );
    }
    return returned;
  };
}

export function getQueryStats() {
  const all = [...stats.values()].map((s) => ({
    text: s.text,
    calls: s.calls,
    totalMs: Math.round(s.totalMs),
    avgMs: Math.round((s.totalMs / s.calls) * 100) / 100,
    maxMs: Math.round(s.maxMs * 100) / 100,
    errors: s.errors,
    avgRows: Math.round((s.rows / s.calls) * 10) / 10,
    lastAt: new Date(s.lastAt),
  }));
  const totalCalls = all.reduce((sum, s) => sum + s.calls, 0);
  return {
    since: new Date(startedAt),
    slowThresholdMs: slowQueryMs(),
    distinctQueries: all.length,
    totalCalls,
    totalErrors: all.reduce((sum, s) => sum + s.errors, 0),
    byTotalTime: [...all].sort((a, b) => b.totalMs - a.totalMs).slice(0, 15),
    byAverage: [...all].filter((s) => s.calls >= 1).sort((a, b) => b.avgMs - a.avgMs).slice(0, 15),
    recentSlow: [...slowLog].reverse().map((s) => ({ ...s, at: new Date(s.at), ms: Math.round(s.ms) })),
  };
}

export function resetQueryStats(): void {
  stats.clear();
  slowLog.length = 0;
}
