// Side drawer for one database row: view every column, edit the editable
// ones with an input that fits the column's type, see rows in other
// tables that point at it, and its recent activity. Also used to add a
// new row (pk = null). Saving shows the exact changes first; deleting
// asks for confirmation. The server re-checks everything.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { formatDateTime, timeAgo } from '../lib/format';
import type { DbColumn, DbRow, DbRowResponse, DbTableMeta } from '../lib/types';
import { ErrorBox, Loading } from './ui';
import { displayValue, entityLink } from '../lib/db-format';

type Props = {
  meta: DbTableMeta;
  pk: string | null; // null = add a new row
  onClose: () => void;
  onSaved: (message: string, newPk?: string) => void;
  onDeleted: (message: string) => void;
};

// Editor form value for a column (strings, or a boolean, or null).
type Draft = Record<string, string | boolean | null>;

function pad(n: number) {
  return String(n).padStart(2, '0');
}

function toDraft(column: DbColumn, value: unknown): string | boolean | null {
  if (value === null || value === undefined) return null;
  switch (column.kind) {
    case 'boolean':
      return Boolean(value);
    case 'json':
      return JSON.stringify(value, null, 2);
    case 'datetime': {
      const d = new Date(String(value));
      if (Number.isNaN(d.getTime())) return String(value);
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }
    case 'date':
      return String(value).slice(0, 10);
    default:
      return String(value);
  }
}

// Form value -> what the API expects.
function fromDraft(column: DbColumn, value: string | boolean | null): unknown {
  if (value === null) return null;
  if (column.kind === 'boolean') return value;
  if (column.kind === 'json') return JSON.parse(String(value));
  if (column.kind === 'datetime') return value === '' ? null : new Date(String(value)).toISOString();
  return value;
}

function settableOnCreate(meta: DbTableMeta, c: DbColumn): boolean {
  if (c.name === meta.pk) return !c.hasDefault && Boolean(c.references); // e.g. safety_preferences.user_id
  if (meta.mode === 'append') return !c.generated && c.kind !== 'geometry' && c.name !== 'created_at';
  return c.editable;
}

export default function RowEditor({ meta, pk, onClose, onSaved, onDeleted }: Props) {
  const creating = pk === null;
  const [data, setData] = useState<DbRowResponse | null>(null);
  const [loading, setLoading] = useState(!creating);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<Draft>({});
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const original = useMemo(() => {
    const out: Draft = {};
    for (const c of meta.columns) out[c.name] = creating ? (c.kind === 'boolean' && !c.nullable ? false : null) : toDraft(c, data?.row[c.name]);
    return out;
  }, [meta, data, creating]);

  useEffect(() => {
    if (creating) {
      setDraft(original);
      return;
    }
    setLoading(true);
    api<DbRowResponse>(`/api/admin/db/tables/${meta.name}/rows/${encodeURIComponent(pk!)}`)
      .then((r) => {
        setData(r);
        setError('');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load the row.'))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.name, pk]);

  useEffect(() => setDraft(original), [original]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const editableColumns = meta.columns.filter((c) => (creating ? settableOnCreate(meta, c) : c.editable));
  const changed = editableColumns.filter((c) => JSON.stringify(draft[c.name] ?? null) !== JSON.stringify(original[c.name] ?? null));
  const canEdit = creating || meta.mode === 'edit';

  function validate(): string | null {
    for (const c of changed) {
      const v = draft[c.name];
      if (c.kind === 'json' && v !== null) {
        try {
          JSON.parse(String(v));
        } catch {
          return `"${c.name}" is not valid JSON.`;
        }
      }
      if ((c.kind === 'integer' || c.kind === 'number') && v !== null && v !== '' && !Number.isFinite(Number(v))) {
        return `"${c.name}" must be a number.`;
      }
    }
    if (password && password.length < 8) return 'New password must be at least 8 characters.';
    if (creating && meta.passwordField && !password) return 'Set a password for the new user.';
    return null;
  }

  async function save() {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    const payload: Record<string, unknown> = {};
    for (const c of changed) payload[c.name] = fromDraft(c, draft[c.name]);
    if (password) payload.new_password = password;
    if (Object.keys(payload).length === 0) return;

    if (!creating) {
      const lines = changed.map((c) => `• ${c.name}: ${displayValue(c, data?.row[c.name]) || '(empty)'} → ${draft[c.name] === null ? '(empty)' : String(draft[c.name]).slice(0, 80)}`);
      if (password) lines.push('• password: (new password set)');
      if (!window.confirm(`Save these changes to ${meta.label}?\n\n${lines.join('\n')}`)) return;
    }
    setBusy(true);
    setError('');
    try {
      if (creating) {
        const r = await api<{ message: string; row: DbRow }>(`/api/admin/db/tables/${meta.name}/rows`, { method: 'POST', body: { values: payload } });
        onSaved(r.message, String(r.row[meta.pk]));
      } else {
        const r = await api<{ message: string; row: DbRow }>(`/api/admin/db/tables/${meta.name}/rows/${encodeURIComponent(pk!)}`, {
          method: 'PATCH',
          body: { changes: payload },
        });
        setData((d) => (d ? { ...d, row: r.row } : d));
        setPassword('');
        onSaved(r.message);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const answer = window.prompt(`Delete this ${meta.label} row permanently? It is recorded in the activity log.\n\nType DELETE to confirm.`);
    if (answer !== 'DELETE') return;
    setBusy(true);
    try {
      const r = await api<{ message: string }>(`/api/admin/db/tables/${meta.name}/rows/${encodeURIComponent(pk!)}`, { method: 'DELETE' });
      onDeleted(r.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete.');
    } finally {
      setBusy(false);
    }
  }

  const title = creating
    ? `New ${meta.label} row`
    : meta.titleColumn && data?.row[meta.titleColumn]
      ? String(data.row[meta.titleColumn])
      : `${meta.label} row`;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={title}>
        <div className="drawer-head">
          <div>
            <div className="drawer-title">{title}</div>
            {!creating ? (
              <div className="muted small mono">
                {meta.name} · {meta.pk} = {pk}
              </div>
            ) : (
              <div className="muted small">Leave a field empty to use its default.</div>
            )}
          </div>
          <button className="btn sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <ErrorBox message={error} />
        {loading ? (
          <Loading />
        ) : (
          <div className="drawer-body">
            <div className="fields">
              {meta.columns
                .filter((c) => !creating || settableOnCreate(meta, c))
                .map((c) => (
                  <Field
                    key={c.name}
                    column={c}
                    editable={creating ? settableOnCreate(meta, c) : c.editable}
                    value={draft[c.name] ?? null}
                    original={creating ? undefined : data?.row[c.name]}
                    changed={changed.includes(c)}
                    onChange={(v) => setDraft((d) => ({ ...d, [c.name]: v }))}
                  />
                ))}
              {meta.passwordField && canEdit ? (
                <div className="field">
                  <label className="field-name">
                    {creating ? 'password' : 'new password'} <span className="field-type">hashed with bcrypt, never shown</span>
                  </label>
                  <input
                    className="input"
                    type="password"
                    autoComplete="new-password"
                    placeholder={creating ? 'At least 8 characters' : 'Leave empty to keep the current password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
              ) : null}
            </div>

            {canEdit ? (
              <div className="drawer-actions">
                <button className="btn primary" disabled={busy || (changed.length === 0 && !password)} onClick={save}>
                  {creating ? 'Add row' : busy ? 'Saving…' : changed.length || password ? `Save ${changed.length + (password ? 1 : 0)} change${changed.length + (password ? 1 : 0) === 1 ? '' : 's'}` : 'No changes'}
                </button>
                {!creating && changed.length ? (
                  <button className="btn" onClick={() => setDraft(original)}>
                    Undo
                  </button>
                ) : null}
                {!creating && meta.mode === 'edit' ? (
                  <button className="btn danger" style={{ marginLeft: 'auto' }} disabled={busy} onClick={remove}>
                    Delete row
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="muted small" style={{ marginTop: 12 }}>
                {meta.mode === 'append' ? 'Ledger entries can never be changed. Use "+ Add row" to add a correcting entry.' : 'This table is read-only.'}
              </div>
            )}

            {data && data.related.length ? (
              <div className="drawer-section">
                <div className="field-label">Rows that point here</div>
                {data.related.map((r) => (
                  <Link
                    key={`${r.table}.${r.column}`}
                    className="related-link"
                    to={`/database/${r.table}?filters=${encodeURIComponent(JSON.stringify([{ column: r.column, op: 'eq', value: pk }]))}`}
                    onClick={onClose}
                  >
                    <span>
                      {r.label} <span className="muted mono small">({r.column})</span>
                    </span>
                    <b className="mono">{r.count}</b>
                  </Link>
                ))}
              </div>
            ) : null}

            {data && data.activity.length ? (
              <div className="drawer-section">
                <div className="field-label">Recent activity</div>
                {data.activity.map((a) => {
                  const link = entityLink(a.entityType, a.entityId);
                  return (
                    <div key={a.id} className="mini-activity">
                      <div>
                        <code className="action-code">{a.action}</code> {a.outcome === 'failed' ? <span className="pill sos">Failed</span> : null}
                      </div>
                      <div className="small">{a.summary}</div>
                      <div className="muted small" title={formatDateTime(a.at)}>
                        {a.actorName ?? 'System'} · {timeAgo(a.at)}
                        {link && !link.endsWith(pk ?? '') ? (
                          <>
                            {' · '}
                            <Link to={link}>open</Link>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
                <Link className="small" to={`/activity`}>
                  Full activity log
                </Link>
              </div>
            ) : null}
          </div>
        )}
      </aside>
    </>
  );
}

function Field({
  column: c,
  editable,
  value,
  original,
  changed,
  onChange,
}: {
  column: DbColumn;
  editable: boolean;
  value: string | boolean | null;
  original: unknown;
  changed: boolean;
  onChange: (v: string | boolean | null) => void;
}) {
  const typeHint = `${c.type}${c.nullable ? ' · can be empty' : ''}${c.references ? ` → ${c.references.table}` : ''}`;
  if (!editable) {
    return (
      <div className="field readonly">
        <label className="field-name">
          {c.name} <span className="field-type">{typeHint} · read-only</span>
        </label>
        <div className="field-static mono">
          {original === null || original === undefined ? (
            <span className="null">empty</span>
          ) : c.references && typeof original === 'string' ? (
            <Link to={`/database/${c.references.table}/${encodeURIComponent(original)}`}>{original}</Link>
          ) : (
            displayValue(c, original)
          )}
        </div>
      </div>
    );
  }

  let input: React.ReactNode;
  if (c.kind === 'boolean') {
    input = (
      <select className="select" value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value === 'true')}>
        {c.nullable ? <option value="">(empty)</option> : null}
        <option value="true">true</option>
        <option value="false">false</option>
      </select>
    );
  } else if (c.options) {
    input = (
      <select className="select" value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}>
        {c.nullable || value === null ? <option value="">{c.nullable ? '(empty)' : 'choose…'}</option> : null}
        {c.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  } else if (c.kind === 'json') {
    input = (
      <textarea className="input json-input" rows={Math.min(14, String(value ?? '').split('\n').length + 1)} value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)} spellCheck={false} />
    );
  } else if (c.kind === 'datetime') {
    input = (
      <input className="input" type="datetime-local" step={1} value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)} />
    );
  } else if (c.kind === 'date') {
    input = <input className="input" type="date" value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)} />;
  } else {
    const numeric = c.kind === 'integer' || c.kind === 'number';
    input = (
      <input
        className={`input ${numeric || c.kind === 'uuid' ? 'mono' : ''}`}
        inputMode={numeric ? 'decimal' : undefined}
        value={value === null ? '' : String(value)}
        placeholder={value === null ? (c.hasDefault ? '(default)' : c.nullable ? '(empty)' : '') : undefined}
        onChange={(e) => onChange(e.target.value === '' && (c.nullable || c.hasDefault) && c.kind !== 'text' ? null : e.target.value)}
      />
    );
  }

  return (
    <div className={`field ${changed ? 'changed' : ''}`}>
      <label className="field-name">
        {c.name} <span className="field-type">{typeHint}</span>
      </label>
      {input}
      {c.nullable && value !== null && c.kind === 'text' && !c.options ? (
        <button className="link-btn small" onClick={() => onChange(null)}>
          Set empty
        </button>
      ) : null}
    </div>
  );
}
