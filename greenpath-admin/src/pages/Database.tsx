// Database: health of the Postgres database (GET /api/admin/db/health)
// and a way into every table (GET /api/admin/db/tables). Refreshes every
// 10 seconds while the tab is open.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi, usePolling } from '../lib/hooks';
import { formatBytes, formatDateTime, formatNumber } from '../lib/format';
import type { DbHealth, DbTableSummary } from '../lib/types';
import { ErrorBox, Loading, PageHead, Toast } from '../components/ui';
import { ChartCard, LineChart } from '../components/charts';

const MODE_LABEL = { edit: 'Editable', append: 'Add only', readonly: 'Read-only' } as const;

function since(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
}

function seconds(value: number | null): string {
  if (value === null) return '—';
  if (value < 1) return `${Math.round(value * 1000)} ms`;
  if (value < 120) return `${value.toFixed(1)} s`;
  return `${Math.round(value / 60)} min`;
}

export default function Database() {
  const health = useApi<DbHealth>('/api/admin/db/health');
  const tables = useApi<{ tables: DbTableSummary[] }>('/api/admin/db/tables');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [queryView, setQueryView] = useState<'avg' | 'total' | 'slow'>('avg');

  usePolling(() => {
    health.reload();
    tables.reload();
  }, 10_000);

  async function run(key: string, path: string, body?: unknown) {
    setBusy(key);
    try {
      const r = await api<{ message: string }>(path, { method: 'POST', body });
      setToast(r.message);
      health.reload();
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Failed.');
    } finally {
      setBusy(null);
    }
  }

  const h = health.data;
  const t = tables.data?.tables ?? [];
  const stats = new Map((h?.tables ?? []).map((x) => [x.name, x]));
  const groups = [...new Set(t.map((x) => x.group))];
  const totalRows = t.reduce((sum, x) => sum + x.rows, 0);

  return (
    <>
      <PageHead
        title="Database"
        sub={h ? `${h.server.database} · PostgreSQL ${h.server.version} · up ${since(h.server.startedAt)}` : 'Postgres health and every table'}
        right={
          <Link className="btn" to="/activity">
            Activity log
          </Link>
        }
      />
      <ErrorBox message={health.error || tables.error} />
      {!h ? (
        <Loading />
      ) : (
        <>
          <div className="grid kpis">
            <div className="card kpi dark">
              <div className="kpi-label">Database size</div>
              <div className="kpi-value mono">{formatBytes(h.server.databaseBytes)}</div>
              <div className="kpi-note">{formatNumber(totalRows)} rows in app tables</div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">Connections</div>
              <div className="kpi-value mono">
                {h.connections.total}
                <span className="kpi-of"> / {h.server.maxConnections}</span>
              </div>
              <div className="kpi-note">
                App pool: {h.connections.appPool.total} open, {h.connections.appPool.idle} idle
                {h.connections.appPool.waiting ? `, ${h.connections.appPool.waiting} waiting` : ''}
              </div>
            </div>
            <div className={`card kpi ${h.activity.cacheHitRatio !== null && h.activity.cacheHitRatio < 0.95 ? 'alert' : ''}`}>
              <div className="kpi-label">Cache hit ratio</div>
              <div className="kpi-value mono">{h.activity.cacheHitRatio === null ? '—' : `${(h.activity.cacheHitRatio * 100).toFixed(1)}%`}</div>
              <div className="kpi-note">Reads served from memory (healthy: above 99%)</div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">Queries timed</div>
              <div className="kpi-value mono">{formatNumber(h.queryStats.totalCalls, true)}</div>
              <div className="kpi-note">
                {h.queryStats.totalErrors} errors · {h.queryStats.recentSlow.length} slower than {h.queryStats.slowThresholdMs} ms
              </div>
            </div>
            <div className={`card kpi ${(h.activity.deadlocks ?? 0) > 0 ? 'alert' : ''}`}>
              <div className="kpi-label">Transactions</div>
              <div className="kpi-value mono">{formatNumber(h.activity.commits, true)}</div>
              <div className="kpi-note">
                {h.activity.rollbackRatio === null ? '' : `${(h.activity.rollbackRatio * 100).toFixed(2)}% rolled back`} · {h.activity.deadlocks ?? 0}{' '}
                deadlocks
              </div>
            </div>
          </div>

          <div className="grid halves">
            <ChartCard
              title="Database size"
              sub="Hourly snapshots, last 30 days"
              value={formatBytes(h.server.databaseBytes)}
              table={{
                header: ['Time', 'Size'],
                rows: h.sizeHistory.map((p) => [formatDateTime(p.at), formatBytes(p.databaseBytes)]),
              }}
            >
              {h.sizeHistory.length >= 2 ? (
                <LineChart points={h.sizeHistory.map((p) => ({ at: p.at, value: p.databaseBytes }))} format={formatBytes} />
              ) : (
                <div className="chart-empty">The chart fills in as hourly snapshots are taken ({h.sizeHistory.length} so far).</div>
              )}
            </ChartCard>

            <div className="card" style={{ padding: 0 }}>
              <div className="card-head" style={{ padding: '18px 20px 0' }}>
                <div className="card-title">Live connections</div>
                <div className="card-sub">{h.connections.byState.map((s) => `${s.count} ${s.state}`).join(' · ')}</div>
              </div>
              <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th>PID</th>
                      <th>State</th>
                      <th>Running</th>
                      <th>Query</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {h.liveQueries.map((q) => (
                      <tr key={q.pid}>
                        <td className="mono small">{q.pid}</td>
                        <td>
                          <span className={`pill ${q.state === 'active' ? 'in_progress' : 'scheduled'}`}>{q.state ?? '—'}</span>
                        </td>
                        <td className="mono small nowrap">{seconds(q.runningSeconds)}</td>
                        <td className="mono small ellipsis" style={{ maxWidth: 220 }} title={q.query}>
                          {q.query || '—'}
                        </td>
                        <td>
                          {q.state === 'active' ? (
                            <button
                              className="btn sm danger"
                              disabled={busy === `q${q.pid}`}
                              onClick={() => {
                                if (window.confirm(`Cancel the running query on connection ${q.pid}?`)) run(`q${q.pid}`, `/api/admin/db/queries/${q.pid}/cancel`);
                              }}
                            >
                              Cancel
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="card" style={{ marginTop: 16, padding: 0 }}>
            <div className="card-head" style={{ padding: '18px 20px 0' }}>
              <div className="card-title">Tables</div>
              <div className="card-sub">Click a table to browse, search and edit its rows</div>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Table</th>
                    <th>Access</th>
                    <th style={{ textAlign: 'right' }}>Rows</th>
                    <th style={{ textAlign: 'right' }}>Size</th>
                    <th style={{ textAlign: 'right' }}>Dead rows</th>
                    <th style={{ textAlign: 'right' }}>Index / seq scans</th>
                    <th>Last vacuum · analyze</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <GroupRows key={g} group={g}>
                      {t
                        .filter((x) => x.group === g)
                        .map((x) => {
                          const st = stats.get(x.name);
                          const dead = st?.deadRows ?? 0;
                          const live = st?.liveRows ?? 0;
                          return (
                            <tr key={x.name}>
                              <td>
                                <Link to={`/database/${x.name}`} className="strong">
                                  {x.label}
                                </Link>
                                <div className="muted small mono">{x.name}</div>
                              </td>
                              <td>
                                <span className={`pill mode-${x.mode}`}>{MODE_LABEL[x.mode]}</span>
                              </td>
                              <td className="mono" style={{ textAlign: 'right' }}>
                                {formatNumber(x.rows)}
                              </td>
                              <td className="mono" style={{ textAlign: 'right' }}>
                                {formatBytes(x.bytes)}
                              </td>
                              <td className={`mono ${dead > 1000 && dead > live * 0.2 ? 'amount-out' : ''}`} style={{ textAlign: 'right' }}>
                                {formatNumber(dead)}
                              </td>
                              <td className="mono small" style={{ textAlign: 'right' }}>
                                {formatNumber(st?.indexScans ?? 0, true)} / {formatNumber(st?.seqScans ?? 0, true)}
                              </td>
                              <td className="small muted">
                                {st?.lastVacuum ? since(st.lastVacuum) + ' ago' : 'never'} · {st?.lastAnalyze ? since(st.lastAnalyze) + ' ago' : 'never'}
                              </td>
                              <td className="nowrap">
                                <button className="btn sm" disabled={busy === `a${x.name}`} onClick={() => run(`a${x.name}`, `/api/admin/db/tables/${x.name}/maintenance`, { operation: 'analyze' })}>
                                  Analyze
                                </button>{' '}
                                <button className="btn sm" disabled={busy === `v${x.name}`} onClick={() => run(`v${x.name}`, `/api/admin/db/tables/${x.name}/maintenance`, { operation: 'vacuum' })}>
                                  Vacuum
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                    </GroupRows>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid two-col" style={{ marginTop: 16 }}>
            <div className="card" style={{ padding: 0 }}>
              <div className="card-head" style={{ padding: '18px 20px 0', flexWrap: 'wrap' }}>
                <div>
                  <div className="card-title">Query timings</div>
                  <div className="card-sub">
                    Every query the backend ran since {formatDateTime(h.queryStats.since)} ({formatNumber(h.queryStats.distinctQueries)} distinct). SQL only, never the
                    values.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <div className="segmented">
                    <button className={queryView === 'avg' ? 'on' : ''} onClick={() => setQueryView('avg')}>
                      Slowest
                    </button>
                    <button className={queryView === 'total' ? 'on' : ''} onClick={() => setQueryView('total')}>
                      Most time
                    </button>
                    <button className={queryView === 'slow' ? 'on' : ''} onClick={() => setQueryView('slow')}>
                      Slow log
                    </button>
                  </div>
                  <button className="btn sm" onClick={() => run('reset', '/api/admin/db/query-stats/reset')}>
                    Reset
                  </button>
                </div>
              </div>
              <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
                {queryView === 'slow' ? (
                  h.queryStats.recentSlow.length === 0 ? (
                    <div className="chart-empty">No query took longer than {h.queryStats.slowThresholdMs} ms.</div>
                  ) : (
                    <table>
                      <thead>
                        <tr>
                          <th>When</th>
                          <th style={{ textAlign: 'right' }}>Took</th>
                          <th>Query</th>
                        </tr>
                      </thead>
                      <tbody>
                        {h.queryStats.recentSlow.map((q, i) => (
                          <tr key={i}>
                            <td className="small nowrap">{formatDateTime(q.at)}</td>
                            <td className={`mono nowrap ${q.error ? 'amount-out' : ''}`} style={{ textAlign: 'right' }}>
                              {formatNumber(q.ms)} ms
                            </td>
                            <td className="mono small sql" title={q.text}>
                              {q.text}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Query</th>
                        <th style={{ textAlign: 'right' }}>Calls</th>
                        <th style={{ textAlign: 'right' }}>Avg</th>
                        <th style={{ textAlign: 'right' }}>Max</th>
                        <th style={{ textAlign: 'right' }}>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(queryView === 'avg' ? h.queryStats.byAverage : h.queryStats.byTotalTime).map((q, i) => (
                        <tr key={i}>
                          <td className="mono small sql" title={q.text}>
                            {q.text}
                            {q.errors ? <span className="pill sos" style={{ marginLeft: 6 }}>{q.errors} errors</span> : null}
                          </td>
                          <td className="mono small" style={{ textAlign: 'right' }}>
                            {formatNumber(q.calls, true)}
                          </td>
                          <td className="mono small nowrap" style={{ textAlign: 'right' }}>
                            {q.avgMs} ms
                          </td>
                          <td className="mono small nowrap" style={{ textAlign: 'right' }}>
                            {q.maxMs} ms
                          </td>
                          <td className="mono small nowrap" style={{ textAlign: 'right' }}>
                            {formatNumber(q.totalMs)} ms
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            <div className="card" style={{ padding: 0 }}>
              <div className="card-head" style={{ padding: '18px 20px 0' }}>
                <div>
                  <div className="card-title">Index usage</div>
                  <div className="card-sub">Never-used indexes (not primary or unique) cost writes for nothing.</div>
                </div>
              </div>
              <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Index</th>
                      <th style={{ textAlign: 'right' }}>Scans</th>
                      <th style={{ textAlign: 'right' }}>Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {h.indexes.map((i) => {
                      const unused = (i.scans ?? 0) === 0 && !i.primary && !i.unique;
                      return (
                        <tr key={i.name}>
                          <td>
                            <div className="mono small">{i.name}</div>
                            <div className="muted small">
                              {i.table}
                              {i.primary ? ' · primary key' : i.unique ? ' · unique' : ''}
                            </div>
                          </td>
                          <td className="mono small" style={{ textAlign: 'right' }}>
                            {unused ? <span className="pill wo-pending">unused</span> : formatNumber(i.scans, true)}
                          </td>
                          <td className="mono small" style={{ textAlign: 'right' }}>
                            {formatBytes(i.bytes)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="muted small" style={{ padding: '10px 20px 16px' }}>
                Extensions: {h.extensions.map((e) => `${e.name} ${e.version}`).join(', ')}
              </div>
            </div>
          </div>
        </>
      )}
      {toast ? <Toast message={toast} onDone={() => setToast('')} /> : null}
    </>
  );
}

function GroupRows({ group, children }: { group: string; children: React.ReactNode }) {
  return (
    <>
      <tr className="group-row">
        <td colSpan={8}>{group}</td>
      </tr>
      {children}
    </>
  );
}
