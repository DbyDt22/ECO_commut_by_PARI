// Database browser for one table: search, filter, sort, page, export CSV,
// and open a row to view, edit or delete it (or add a new row).
// The URL holds the state (?search=&filters=&sort=&dir=&page=), so a view
// can be bookmarked or opened from a link ("trips where driver_id = ...").
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { apiDownload } from '../lib/api';
import { useApi } from '../lib/hooks';
import { formatNumber } from '../lib/format';
import type { DbColumn, DbFilter, DbListResponse } from '../lib/types';
import { Empty, ErrorBox, Loading, PageHead, Toast } from '../components/ui';
import { IconChevronLeft } from '../components/icons';
import RowEditor from '../components/RowEditor';
import { displayValue } from '../lib/db-format';

const OPS: { value: DbFilter['op']; label: string; needsValue: boolean }[] = [
  { value: 'eq', label: 'is', needsValue: true },
  { value: 'neq', label: 'is not', needsValue: true },
  { value: 'contains', label: 'contains', needsValue: true },
  { value: 'gt', label: 'greater than', needsValue: true },
  { value: 'lt', label: 'less than', needsValue: true },
  { value: 'is_null', label: 'is empty', needsValue: false },
  { value: 'not_null', label: 'is not empty', needsValue: false },
];

const MODE = {
  edit: { label: 'Editable', note: 'Rows can be edited, added and deleted. Every change is logged with before/after values.' },
  append: { label: 'Add only', note: '' },
  readonly: { label: 'Read-only', note: '' },
} as const;

function parseFilters(raw: string | null): DbFilter[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function TableBrowser() {
  const { table = '', pk } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const search = params.get('search') ?? '';
  const filters = useMemo(() => parseFilters(params.get('filters')), [params]);
  const sort = params.get('sort') ?? '';
  const dir = params.get('dir') ?? '';
  const page = Number(params.get('page')) || 1;
  const pageSize = Number(params.get('pageSize')) || 50;
  const creating = params.get('new') === '1';

  const [searchInput, setSearchInput] = useState(search);
  const [toast, setToast] = useState('');
  const [newFilter, setNewFilter] = useState<DbFilter | null>(null);

  useEffect(() => setSearchInput(search), [search, table]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (searchInput !== search) update({ search: searchInput || null, page: null });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  const query = useMemo(() => {
    const q = new URLSearchParams();
    if (search) q.set('search', search);
    if (filters.length) q.set('filters', JSON.stringify(filters));
    if (sort) q.set('sort', sort);
    if (dir) q.set('dir', dir);
    q.set('page', String(page));
    q.set('pageSize', String(pageSize));
    return q.toString();
  }, [search, filters, sort, dir, page, pageSize]);

  const list = useApi<DbListResponse>(`/api/admin/db/tables/${table}?${query}`);

  function update(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    setParams(next);
  }

  function setFilters(next: DbFilter[]) {
    update({ filters: next.length ? JSON.stringify(next) : null, page: null });
  }

  function toggleSort(column: string) {
    if (sort === column) update({ dir: dir === 'asc' ? 'desc' : 'asc' });
    else update({ sort: column, dir: 'asc' });
  }

  async function exportCsv() {
    const q = new URLSearchParams();
    if (search) q.set('search', search);
    if (filters.length) q.set('filters', JSON.stringify(filters));
    try {
      await apiDownload(`/api/admin/db/tables/${table}/export?${q}`, `${table}-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Export failed.');
    }
  }

  const keepQuery = params.toString() ? `?${new URLSearchParams([...params].filter(([k]) => k !== 'new'))}` : '';
  const closeEditor = () => navigate(`/database/${table}${keepQuery}`);

  const data = list.data;
  const meta = data?.meta;
  const columns = meta?.columns ?? [];
  const first = data ? (data.page - 1) * data.pageSize + 1 : 0;
  const last = data ? Math.min(data.total, data.page * data.pageSize) : 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <Link to="/database" className="back-link">
        <IconChevronLeft size={16} /> Database
      </Link>
      <PageHead
        title={meta?.label ?? table}
        sub={
          meta ? (
            <>
              <span className="mono">{table}</span> · {meta.description}
            </>
          ) : undefined
        }
        right={
          meta ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" onClick={exportCsv}>
                Export CSV
              </button>
              {meta.insertable ? (
                <button className="btn primary" onClick={() => update({ new: '1' })}>
                  + Add row
                </button>
              ) : null}
            </div>
          ) : undefined
        }
      />

      {meta ? (
        <div className={`note-banner mode-${meta.mode}`}>
          <span className={`pill mode-${meta.mode}`}>{MODE[meta.mode].label}</span>
          <span>{meta.note ?? MODE[meta.mode].note}</span>
        </div>
      ) : null}

      <div className="card" style={{ padding: 0 }}>
        <div className="toolbar" style={{ padding: '16px 20px 0' }}>
          <input
            className="input"
            style={{ minWidth: 260 }}
            placeholder={meta?.searchable.length ? `Search ${meta.searchable.join(', ')} or id` : 'Search by id'}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
          {filters.map((f, i) => (
            <span key={i} className="filter-chip">
              <span className="mono">{f.column}</span> {OPS.find((o) => o.value === f.op)?.label}{' '}
              {OPS.find((o) => o.value === f.op)?.needsValue ? <b>{f.value}</b> : null}
              <button aria-label="Remove filter" onClick={() => setFilters(filters.filter((_, j) => j !== i))}>
                ×
              </button>
            </span>
          ))}
          {newFilter ? (
            <span className="filter-builder">
              <select className="select" value={newFilter.column} onChange={(e) => setNewFilter({ ...newFilter, column: e.target.value })}>
                {columns.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select className="select" value={newFilter.op} onChange={(e) => setNewFilter({ ...newFilter, op: e.target.value as DbFilter['op'] })}>
                {OPS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {OPS.find((o) => o.value === newFilter.op)?.needsValue ? (
                <FilterValue column={columns.find((c) => c.name === newFilter.column)} value={newFilter.value ?? ''} onChange={(v) => setNewFilter({ ...newFilter, value: v })} />
              ) : null}
              <button
                className="btn sm primary"
                onClick={() => {
                  setFilters([...filters, newFilter]);
                  setNewFilter(null);
                }}
              >
                Apply
              </button>
              <button className="btn sm" onClick={() => setNewFilter(null)}>
                Cancel
              </button>
            </span>
          ) : (
            <button className="btn sm" disabled={!columns.length} onClick={() => setNewFilter({ column: columns[0]?.name ?? '', op: 'eq', value: '' })}>
              + Filter
            </button>
          )}
          {search || filters.length ? (
            <button className="link-btn" onClick={() => update({ search: null, filters: null, page: null })}>
              Clear
            </button>
          ) : null}
        </div>

        <ErrorBox message={list.error} />
        {!data ? (
          list.loading ? <Loading /> : null
        ) : data.rows.length === 0 ? (
          <Empty>No rows match.</Empty>
        ) : (
          <div className="table-wrap db-table-wrap">
            <table className="db-table">
              <thead>
                <tr>
                  {columns.map((c) => (
                    <th key={c.name} onClick={() => toggleSort(c.name)} className="sortable" title={`${c.type}${c.nullable ? ', can be empty' : ''}`}>
                      {c.name}
                      {data.sort === c.name ? <span className="sort-arrow">{data.dir === 'asc' ? '↑' : '↓'}</span> : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => {
                  const id = String(row[data.meta.pk]);
                  return (
                    <tr key={id} className={`clickable ${pk === id ? 'row-selected' : ''}`} onClick={() => navigate(`/database/${table}/${encodeURIComponent(id)}${keepQuery}`)}>
                      {columns.map((c) => (
                        <td key={c.name} className={cellClass(c)}>
                          <Cell column={c} value={row[c.name]} />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data ? (
          <div className="pager">
            <span className="muted small">
              {data.total === 0 ? '0 rows' : `${formatNumber(first)}–${formatNumber(last)} of ${formatNumber(data.total)}`}
            </span>
            <select className="select" value={pageSize} onChange={(e) => update({ pageSize: e.target.value, page: null })}>
              {[25, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  {n} per page
                </option>
              ))}
            </select>
            <button className="btn sm" disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>
              Previous
            </button>
            <span className="small mono">
              {page} / {pages}
            </span>
            <button className="btn sm" disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>
              Next
            </button>
          </div>
        ) : null}
      </div>

      {meta && (pk || creating) ? (
        <RowEditor
          key={creating ? 'new' : pk}
          meta={meta}
          pk={creating ? null : pk ?? null}
          onClose={closeEditor}
          onSaved={(message, newPk) => {
            setToast(message);
            list.reload();
            if (newPk) navigate(`/database/${table}/${encodeURIComponent(newPk)}${keepQuery}`);
          }}
          onDeleted={(message) => {
            setToast(message);
            list.reload();
            closeEditor();
          }}
        />
      ) : null}
      {toast ? <Toast message={toast} onDone={() => setToast('')} /> : null}
    </>
  );
}

function cellClass(c: DbColumn): string {
  if (['integer', 'number'].includes(c.kind)) return 'mono num';
  if (['uuid', 'json', 'geometry', 'datetime', 'date'].includes(c.kind)) return 'mono small';
  return '';
}

function Cell({ column, value }: { column: DbColumn; value: unknown }) {
  if (value === null || value === undefined) return <span className="null">empty</span>;
  if (column.kind === 'boolean') return <span className={`pill ${value ? 'bool-true' : 'bool-false'}`}>{value ? 'true' : 'false'}</span>;
  if (column.options) return <span className="pill scheduled">{String(value)}</span>;
  if (column.references && typeof value === 'string') {
    return (
      <Link to={`/database/${column.references.table}/${encodeURIComponent(value)}`} onClick={(e) => e.stopPropagation()} title={value}>
        {value.slice(0, 8)}…
      </Link>
    );
  }
  const text = displayValue(column, value);
  return (
    <span className="cell-text" title={text.length > 40 ? text : undefined}>
      {text.length > 60 ? text.slice(0, 60) + '…' : text}
    </span>
  );
}

function FilterValue({ column, value, onChange }: { column?: DbColumn; value: string; onChange: (v: string) => void }) {
  if (column?.kind === 'boolean') {
    return (
      <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">choose…</option>
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  }
  if (column?.options) {
    return (
      <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">choose…</option>
        {column.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      className="input"
      style={{ width: 180 }}
      placeholder={column?.kind === 'datetime' ? '2026-12-07 or ISO time' : 'value'}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      autoFocus
    />
  );
}
