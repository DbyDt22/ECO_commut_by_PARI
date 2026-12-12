import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useApi } from '../lib/hooks';
import { formatDateTime, formatLkr } from '../lib/format';
import type { Employee, WomenOnlyStatus } from '../lib/types';
import { Avatar, Empty, ErrorBox, Loading, PageHead } from '../components/ui';

export default function Employees() {
  const { user } = useAuth();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [pendingOnly, setPendingOnly] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const query = new URLSearchParams();
  if (search) query.set('search', search);
  if (pendingOnly) query.set('womenOnly', 'pending');
  const { data, error, loading, setData } = useApi<{ employees: Employee[] }>(
    `/api/admin/employees${query.toString() ? `?${query}` : ''}`,
  );
  // Badge count for the "Women-only requests" filter.
  const pending = useApi<{ employees: Employee[] }>('/api/admin/employees?womenOnly=pending');
  const pendingCount = pending.data?.employees.length ?? 0;

  // Module 4: women-only ride access is confirmed by an admin.
  async function decideWomenOnly(e: Employee, decision: 'approve' | 'reject' | 'revoke') {
    const question = {
      approve: `Approve women-only ride access for ${e.fullName}?`,
      reject: `Decline ${e.fullName}'s women-only access request?`,
      revoke: `Remove women-only ride access from ${e.fullName}? Their existing bookings stay.`,
    }[decision];
    if (!window.confirm(question)) return;
    setBusyId(e.id);
    setActionError('');
    try {
      const r = await api<{ womenOnlyStatus: WomenOnlyStatus }>(`/api/admin/employees/${e.id}/women-only`, {
        method: 'POST',
        body: { decision },
      });
      setData((d) => ({
        employees: (d?.employees ?? []).map((x) => (x.id === e.id ? { ...x, womenOnlyStatus: r.womenOnlyStatus } : x)),
      }));
      pending.reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not save the decision.');
    } finally {
      setBusyId(null);
    }
  }

  async function setRole(e: Employee, role: 'admin' | 'rider') {
    const question =
      role === 'admin'
        ? `Give ${e.fullName} admin access? They'll be able to use this dashboard.`
        : `Remove admin access from ${e.fullName}?`;
    if (!window.confirm(question)) return;
    setBusyId(e.id);
    setActionError('');
    try {
      await api(`/api/admin/employees/${e.id}/role`, { method: 'POST', body: { role } });
      setData((d) => ({ employees: (d?.employees ?? []).map((x) => (x.id === e.id ? { ...x, role } : x)) }));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not change the role.');
    } finally {
      setBusyId(null);
    }
  }

  const employees = data?.employees ?? [];

  return (
    <>
      <PageHead
        title="Employees"
        sub="Everyone can book and offer seats in the app. Admin is the only special role."
      />
      <div className="toolbar">
        <input
          className="input"
          placeholder="Search name or email…"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          style={{ minWidth: 280 }}
        />
        <button className={`chip ${pendingOnly ? 'on' : ''}`} onClick={() => setPendingOnly((v) => !v)}>
          Women-only requests
          {pendingCount > 0 ? <span className="count">{pendingCount}</span> : null}
        </button>
      </div>
      <ErrorBox message={actionError || error} />
      <div className="card" style={{ padding: 0 }}>
        {loading && !data ? (
          <Loading />
        ) : employees.length === 0 ? (
          <Empty>No employees found.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Usually</th>
                  <th>Vehicles</th>
                  <th>Trips driven</th>
                  <th>Seats booked</th>
                  <th>Wallet</th>
                  <th>Women-only</th>
                  <th>Joined</th>
                  <th>Role</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {employees.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        <Avatar name={e.fullName} />
                        <div>
                          <div className="strong">{e.fullName}</div>
                          <div className="muted small">
                            {e.email}
                            {!e.emailVerified ? ' · not verified' : ''}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>{e.preferredMode ? <span className="pill muted">{e.preferredMode === 'driver' ? 'Drives' : 'Rides'}</span> : <span className="muted small">—</span>}</td>
                    <td className="mono">{e.vehicles}</td>
                    <td className="mono">{e.tripsDriven}</td>
                    <td className="mono">{e.bookings}</td>
                    <td className={`mono strong ${e.balanceCents < 0 ? 'amount-out' : ''}`}>{formatLkr(e.balanceCents)}</td>
                    <td>
                      <WomenOnlyCell
                        employee={e}
                        busy={busyId === e.id}
                        onDecide={(decision) => decideWomenOnly(e, decision)}
                      />
                    </td>
                    <td className="muted small">{formatDateTime(e.createdAt)}</td>
                    <td>{e.role === 'admin' ? <span className="pill admin">Admin</span> : <span className="pill muted">Employee</span>}</td>
                    <td style={{ textAlign: 'right' }}>
                      {e.id === user?.id ? (
                        <span className="muted small">You</span>
                      ) : e.role === 'admin' ? (
                        <button className="btn sm danger" disabled={busyId === e.id} onClick={() => setRole(e, 'rider')}>
                          Remove admin
                        </button>
                      ) : (
                        <button className="btn sm" disabled={busyId === e.id} onClick={() => setRole(e, 'admin')}>
                          Make admin
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function WomenOnlyCell({
  employee,
  busy,
  onDecide,
}: {
  employee: Employee;
  busy: boolean;
  onDecide: (decision: 'approve' | 'reject' | 'revoke') => void;
}) {
  const status = employee.womenOnlyStatus ?? 'none';
  if (status === 'pending') {
    return (
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="pill wo-pending">Requested</span>
        <button className="btn sm primary" disabled={busy} onClick={() => onDecide('approve')}>
          Approve
        </button>
        <button className="btn sm" disabled={busy} onClick={() => onDecide('reject')}>
          Decline
        </button>
      </div>
    );
  }
  if (status === 'approved') {
    return (
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span className="pill wo-approved">Approved</span>
        <button className="btn sm" disabled={busy} onClick={() => onDecide('revoke')} title="Remove access">
          Revoke
        </button>
      </div>
    );
  }
  if (status === 'rejected') return <span className="pill wo-rejected">Declined</span>;
  return <span className="muted small">—</span>;
}
