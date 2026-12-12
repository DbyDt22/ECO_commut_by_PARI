import { useState } from 'react';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import { formatDateTime } from '../lib/format';
import { classLabel, fuelLabel } from '../lib/carbon-format';
import type { Vehicle } from '../lib/types';
import { Empty, ErrorBox, Loading, PageHead } from '../components/ui';

export default function Fleet() {
  const { data, error, loading, setData } = useApi<{ vehicles: Vehicle[] }>('/api/admin/vehicles');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [filter, setFilter] = useState('');

  async function toggle(v: Vehicle) {
    if (v.isActive && !window.confirm(`Deactivate ${v.plate}? ${v.ownerName} won't be able to publish new trips with it. Trips already scheduled are not affected.`)) {
      return;
    }
    setBusyId(v.id);
    setActionError('');
    try {
      await api(`/api/admin/vehicles/${v.id}/active`, { method: 'POST', body: { isActive: !v.isActive } });
      setData((d) => ({ vehicles: (d?.vehicles ?? []).map((x) => (x.id === v.id ? { ...x, isActive: !v.isActive } : x)) }));
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Could not update.');
    } finally {
      setBusyId(null);
    }
  }

  const vehicles = (data?.vehicles ?? []).filter((v) =>
    `${v.plate} ${v.model} ${v.ownerName}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const active = data?.vehicles.filter((v) => v.isActive).length ?? 0;
  const seats = data?.vehicles.filter((v) => v.isActive).reduce((sum, v) => sum + v.capacity, 0) ?? 0;

  return (
    <>
      <PageHead
        title="Fleet"
        sub={`${active} active vehicle${active === 1 ? '' : 's'} · ${seats} seats offered to colleagues. Employees add their own cars in the app.`}
      />
      <div className="toolbar">
        <input className="input" placeholder="Filter by plate, model or owner…" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ minWidth: 280 }} />
      </div>
      <ErrorBox message={actionError || error} />
      <div className="card" style={{ padding: 0 }}>
        {loading && !data ? (
          <Loading />
        ) : vehicles.length === 0 ? (
          <Empty>No vehicles{filter ? ' match' : ' yet'}.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Vehicle</th>
                  <th>Seats</th>
                  <th>Fuel / size</th>
                  <th>Owner</th>
                  <th>Trips</th>
                  <th>Added</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {vehicles.map((v) => (
                  <tr key={v.id} style={{ opacity: v.isActive ? 1 : 0.6 }}>
                    <td>
                      <div className="strong">{v.plate}</div>
                      <div className="muted small">{v.model || '—'}</div>
                    </td>
                    <td className="mono">
                      {v.capacity} {v.capacity >= 8 ? <span className="pill muted" style={{ marginLeft: 6 }}>Shuttle</span> : null}
                    </td>
                    <td>
                      {v.fuelType === 'unknown' ? (
                        <span className="pill warning" title="Trips use an approximate CO2e factor until the driver sets the fuel">
                          Fuel not set
                        </span>
                      ) : (
                        fuelLabel(v.fuelType)
                      )}
                      <div className="muted small">{classLabel(v.vehicleClass)}</div>
                    </td>
                    <td>
                      <div>{v.ownerName}</div>
                      <div className="muted small">{v.ownerEmail}</div>
                    </td>
                    <td className="mono">
                      {v.tripsTotal} <span className="muted small">({v.tripsUpcoming} upcoming)</span>
                    </td>
                    <td className="muted small">{formatDateTime(v.createdAt)}</td>
                    <td>{v.isActive ? <span className="pill resolved">Active</span> : <span className="pill muted">Inactive</span>}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button className={`btn sm ${v.isActive ? 'danger' : ''}`} disabled={busyId === v.id} onClick={() => toggle(v)}>
                        {v.isActive ? 'Deactivate' : 'Activate'}
                      </button>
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
