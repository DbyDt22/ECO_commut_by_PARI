// Module 3: how a trip's fuel cost is split (GET /api/trips/:id/fare).
//
// Charged rule: the DIRECT route (origin -> destination) is split equally
// between the driver and every passenger; any EXTRA distance is charged to
// passengers in proportion to the extra distance each one causes (route
// with everyone minus route without them).
// The Shapley column is shown for comparison only: the game-theory "fair"
// split of the same extra distance (average marginal cost over every order
// passengers could join). It's computed for up to 10 passengers.
import { useState } from 'react';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import { formatDistance, formatLkr } from '../lib/format';
import type { TripFare } from '../lib/types';
import { Empty, ErrorBox, Loading } from './ui';

export default function FareSplit({ tripId, completed }: { tripId: string; completed: boolean }) {
  const { data, error, loading, reload } = useApi<TripFare>(`/api/trips/${tripId}/fare`);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  async function settle() {
    setBusy(true);
    setActionError('');
    try {
      await api(`/api/admin/trips/${tripId}/settle`, { method: 'POST' });
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not settle.');
    } finally {
      setBusy(false);
    }
  }

  const f = data?.fare;
  const status = !data
    ? ''
    : data.preWallet
      ? 'Completed before the wallet existed (not charged)'
      : data.settled
        ? 'Charged'
        : data.estimate
          ? 'Estimate (charged when the trip completes)'
          : 'Not charged yet';

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="card-head">
        <div className="card-title">Fuel cost split</div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span className="card-sub">{status}</span>
          {completed && data && !data.settled ? (
            <button className="btn sm" disabled={busy} onClick={settle}>
              Charge now
            </button>
          ) : null}
        </div>
      </div>
      <ErrorBox message={actionError || error} />
      {loading && !data ? (
        <Loading />
      ) : f ? (
        <>
          <div className="detail-grid" style={{ marginBottom: 14 }}>
            <div>
              <div className="k">Route</div>
              <div className="v mono">{formatDistance(f.routeMeters)}</div>
            </div>
            <div>
              <div className="k">Rate</div>
              <div className="v mono">{formatLkr(f.ratePerKmCents)}/km</div>
            </div>
            <div>
              <div className="k">Trip fuel cost</div>
              <div className="v mono">{formatLkr(f.totalCents)}</div>
            </div>
            <div>
              <div className="k">Extra distance cost</div>
              <div className="v mono">{formatLkr(f.detourCents)}</div>
            </div>
          </div>
          {f.riders.length === 0 ? (
            <Empty>No confirmed passengers, so nobody is charged.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Who</th>
                    <th style={{ textAlign: 'right' }}>Equal share</th>
                    <th style={{ textAlign: 'right' }}>Extra distance</th>
                    <th style={{ textAlign: 'right' }}>Pays</th>
                    {f.shapleyComputed ? <th style={{ textAlign: 'right' }}>Shapley (compare)</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {f.riders.map((r) => (
                    <tr key={r.bookingId}>
                      <td className="strong">{r.riderName}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>{formatLkr(r.baseCents)}</td>
                      <td className="mono" style={{ textAlign: 'right' }}>
                        {r.detourCents > 0 ? `${formatLkr(r.detourCents)} · ${formatDistance(r.marginalDetourMeters)}` : '—'}
                      </td>
                      <td className="mono strong" style={{ textAlign: 'right' }}>{formatLkr(r.totalCents)}</td>
                      {f.shapleyComputed ? (
                        <td className="mono muted" style={{ textAlign: 'right' }}>{formatLkr(r.shapleyTotalCents)}</td>
                      ) : null}
                    </tr>
                  ))}
                  <tr>
                    <td className="strong">Driver (own share)</td>
                    <td className="mono" style={{ textAlign: 'right' }}>{formatLkr(f.driverShareCents)}</td>
                    <td className="mono" style={{ textAlign: 'right' }}>—</td>
                    <td className="mono strong" style={{ textAlign: 'right' }}>{formatLkr(f.driverShareCents)}</td>
                    {f.shapleyComputed ? (
                      <td className="mono muted" style={{ textAlign: 'right' }}>{formatLkr(f.driverShareCents)}</td>
                    ) : null}
                  </tr>
                  <tr className="fare-total">
                    <td>Driver receives from passengers</td>
                    <td />
                    <td />
                    <td className="mono" style={{ textAlign: 'right' }}>{formatLkr(f.totalCents - f.driverShareCents)}</td>
                    {f.shapleyComputed ? <td /> : null}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          <div className="note-box" style={{ marginTop: 14 }}>
            The direct route is split equally between the driver and every passenger. Extra distance from a
            passenger's own pickup or drop-off is paid by that passenger, in proportion to the extra distance they add.
            {f.shapleyComputed ? ' The Shapley column shows the game-theory split of the same extra distance, for comparison.' : ''}
          </div>
        </>
      ) : null}
    </div>
  );
}
