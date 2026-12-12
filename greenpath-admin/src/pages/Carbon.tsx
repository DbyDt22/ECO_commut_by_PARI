// Module 3: carbon for admins.
//  - CO2e of every completed shared trip (GET /api/admin/carbon), for a
//    date range: emitted, avoided vs everyone driving alone, per month,
//    by ride type and by vehicle type, and the employees who avoided most.
//  - The GRI 305-3 / Scope 3 Category 7 report for a reporting year, as
//    CSV and PDF (GET /api/admin/carbon/gri.csv|.pdf).
//  - Data quality: vehicles with no fuel set, trips not calculated yet,
//    and Recalculate (after a factor or a vehicle was corrected).
//  - The emission factors in use (edit them in Database -> Emission factors).
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, apiDownload } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { CarbonData, GriReport } from '../lib/types';
import { classLabel, formatCo2, fuelLabel, monthLong, monthShort } from '../lib/carbon-format';
import { Avatar, Empty, ErrorBox, Loading, PageHead, Toast } from '../components/ui';
import { ChartCard, ColumnChart } from '../components/charts';
import { IconAlert, IconLeaf, IconRoute, IconUsers } from '../components/icons';

type Preset = '6m' | '12m' | 'year' | 'custom';

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function rangeFor(preset: Preset, custom: { from: string; to: string }): string {
  const today = new Date();
  if (preset === '6m') return '';
  if (preset === 'custom') return custom.from && custom.to ? `?from=${custom.from}&to=${custom.to}` : '';
  const from =
    preset === 'year' ? new Date(today.getFullYear(), 0, 1) : new Date(today.getFullYear(), today.getMonth() - 11, 1);
  return `?from=${isoDay(from)}&to=${isoDay(today)}`;
}

export default function Carbon() {
  const [preset, setPreset] = useState<Preset>('6m');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const query = rangeFor(preset, custom);
  const { data, error, loading, reload } = useApi<CarbonData>(`/api/admin/carbon${query}`);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  async function recalculate() {
    if (!window.confirm('Recalculate the CO2e of every completed trip with the current factors and vehicle details? Reports for past periods may change.')) return;
    setBusy(true);
    setActionError('');
    try {
      const result = await api<{ message: string; failed: number }>('/api/admin/carbon/recalculate', { method: 'POST', body: {} });
      setToast(result.failed ? `${result.message} ${result.failed} failed.` : result.message);
      reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Recalculation failed.');
    } finally {
      setBusy(false);
    }
  }

  const t = data?.totals;
  const months = data?.monthly ?? [];
  const solo = data?.factors.find((f) => f.vehicleClass === 'car_average' && f.fuelType === 'unknown');

  return (
    <>
      <PageHead
        title="Carbon"
        sub="CO₂e of every completed shared trip, and what sharing avoided compared with everyone driving alone."
        right={
          <div className="toolbar" style={{ marginBottom: 0 }}>
            <div className="segmented">
              {(
                [
                  ['6m', 'Last 6 months'],
                  ['12m', 'Last 12 months'],
                  ['year', 'This year'],
                  ['custom', 'Custom'],
                ] as const
              ).map(([value, label]) => (
                <button key={value} className={preset === value ? 'on' : ''} onClick={() => setPreset(value)}>
                  {label}
                </button>
              ))}
            </div>
            {preset === 'custom' ? (
              <>
                <input className="input" type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} aria-label="From" />
                <input className="input" type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} aria-label="To" />
              </>
            ) : null}
          </div>
        }
      />
      <ErrorBox message={error || actionError} />
      {loading && !data ? (
        <Loading />
      ) : data && t ? (
        <>
          <div className="grid kpis">
            <div className="card kpi dark">
              <div className="kpi-label">
                <span className="kpi-icon"><IconLeaf size={16} /></span>CO₂e emitted
              </div>
              <div className="kpi-value mono">{formatCo2(t.emissionsKg)}</div>
              <div className="kpi-note">
                {t.trips.toLocaleString('en-US')} trips · {t.vehicleKm.toLocaleString('en-US')} vehicle-km
              </div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">
                <span className="kpi-icon"><IconRoute size={16} /></span>Avoided by sharing
              </div>
              <div className="kpi-value mono">{formatCo2(t.avoidedKg)}</div>
              <div className="kpi-note">
                {t.reductionPercent != null ? `${t.reductionPercent}% below driving alone (${formatCo2(t.baselineKg)})` : 'No trips yet'}
              </div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">
                <span className="kpi-icon"><IconUsers size={16} /></span>Per passenger-km
              </div>
              <div className="kpi-value mono">{t.gramsPerPassengerKm != null ? `${t.gramsPerPassengerKm} g` : '—'}</div>
              <div className="kpi-note">
                {t.passengerKm.toLocaleString('en-US')} passenger-km{solo ? ` · driving alone ≈ ${Math.round(solo.kgPerKm * 1000)} g` : ''}
              </div>
            </div>
            <div className={`card kpi ${t.approximateSharePercent >= 50 ? 'alert' : ''}`}>
              <div className="kpi-label">
                <span className="kpi-icon"><IconAlert size={16} /></span>Approximate factor
              </div>
              <div className="kpi-value mono">{t.approximateSharePercent}%</div>
              <div className="kpi-note">of emissions (vehicle fuel or size not given)</div>
            </div>
          </div>

          <div className="grid chart-grid">
            <ChartCard
              title="CO₂e emitted per month"
              value={formatCo2(t.emissionsKg)}
              sub="kg CO₂e, all completed trips"
              table={{ header: ['Month', 'kg CO₂e'], rows: months.map((m) => [monthLong(m.month), m.emissionsKg.toFixed(1)]) }}
            >
              <ColumnChart
                labels={months.map((m) => m.month)}
                values={months.map((m) => Math.round(m.emissionsKg * 10) / 10)}
                axisLabel={(m) => monthShort(m)}
                tooltipLabel={(m) => monthLong(m)}
                unit="kg CO₂e"
              />
            </ChartCard>
            <ChartCard
              title="CO₂e avoided per month"
              value={formatCo2(t.avoidedKg)}
              sub="vs every person driving alone"
              table={{ header: ['Month', 'kg CO₂e avoided'], rows: months.map((m) => [monthLong(m.month), m.avoidedKg.toFixed(1)]) }}
            >
              <ColumnChart
                labels={months.map((m) => m.month)}
                values={months.map((m) => Math.max(0, Math.round(m.avoidedKg * 10) / 10))}
                axisLabel={(m) => monthShort(m)}
                tooltipLabel={(m) => monthLong(m)}
                unit="kg CO₂e avoided"
              />
            </ChartCard>
          </div>

          <div className="grid halves" style={{ marginTop: 16 }}>
            <div className="card" style={{ padding: 0 }}>
              <div className="card-head" style={{ padding: '18px 20px 0' }}>
                <div className="card-title">By ride type</div>
                <div className="card-sub">g per passenger-km = emissions ÷ distance people travelled</div>
              </div>
              {data.byRideType.length === 0 ? (
                <Empty>No completed trips in this period.</Empty>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th style={{ textAlign: 'right' }}>Trips</th>
                        <th style={{ textAlign: 'right' }}>Emitted</th>
                        <th style={{ textAlign: 'right' }}>Avoided</th>
                        <th style={{ textAlign: 'right' }}>g / pkm</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.byRideType.map((r) => (
                        <tr key={r.rideType}>
                          <td className="strong">{r.rideType === 'carpool' ? 'Carpool' : 'Shuttle'}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{r.trips}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{formatCo2(r.emissionsKg)}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{formatCo2(r.avoidedKg)}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{r.gramsPerPassengerKm ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="card" style={{ padding: 0 }}>
              <div className="card-head" style={{ padding: '18px 20px 0' }}>
                <div className="card-title">By vehicle type</div>
                <div className="card-sub">The factor each trip used</div>
              </div>
              {data.byVehicle.length === 0 ? (
                <Empty>No completed trips in this period.</Empty>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Vehicle</th>
                        <th style={{ textAlign: 'right' }}>kg / km</th>
                        <th style={{ textAlign: 'right' }}>Trips</th>
                        <th style={{ textAlign: 'right' }}>Emitted</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.byVehicle.map((v) => (
                        <tr key={`${v.vehicleClass}-${v.fuelType}-${v.kgPerKm}-${v.approximate}`}>
                          <td>
                            <span className="strong">{classLabel(v.vehicleClass)}</span>{' '}
                            <span className="muted">{fuelLabel(v.fuelType).toLowerCase()}</span>
                            {v.approximate ? <span className="pill warning" style={{ marginLeft: 6 }}>approx.</span> : null}
                          </td>
                          <td className="mono" style={{ textAlign: 'right' }}>{v.kgPerKm.toFixed(5)}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{v.trips}</td>
                          <td className="mono" style={{ textAlign: 'right' }}>{formatCo2(v.emissionsKg)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="grid halves" style={{ marginTop: 16 }}>
            <GriExport currentYear={data.currentYear} onDone={setToast} />

            <div className="card">
              <div className="card-head">
                <div className="card-title">Data quality</div>
                <button className="btn sm" onClick={recalculate} disabled={busy}>
                  {busy ? 'Recalculating…' : 'Recalculate all trips'}
                </button>
              </div>
              {data.dataQuality.tripsNotCalculated > 0 ? (
                <p className="small" style={{ color: 'var(--danger)', marginTop: 0 }}>
                  {data.dataQuality.tripsNotCalculated} completed trip(s) have no CO₂e yet (the server retries every 5 minutes, or press Recalculate).
                </p>
              ) : (
                <p className="small muted" style={{ marginTop: 0 }}>Every completed trip has a CO₂e calculation.</p>
              )}
              {data.dataQuality.unknownFuelVehicles.length === 0 ? (
                <p className="small muted">Every active vehicle has its fuel set.</p>
              ) : (
                <>
                  <p className="small muted">
                    {data.dataQuality.unknownFuelVehicles.length} active vehicle(s) have no fuel set, so their trips use an approximate
                    factor. Drivers set it in the app (My vehicles → tap the vehicle); then press Recalculate.
                  </p>
                  <div className="list">
                    {data.dataQuality.unknownFuelVehicles.slice(0, 6).map((v) => (
                      <div key={v.id} className="list-item">
                        <div style={{ flex: 1 }}>
                          <div className="strong">{v.plate}</div>
                          <div className="muted small">
                            {v.model || 'Vehicle'} · {v.seats} seats · {v.driverName}
                          </div>
                        </div>
                        <Link className="btn sm" to={`/database/vehicles/${v.id}`}>
                          Open
                        </Link>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="grid halves" style={{ marginTop: 16 }}>
            <div className="card">
              <div className="card-head">
                <div className="card-title">Most CO₂e avoided</div>
                <div className="card-sub">Employees, this period</div>
              </div>
              {data.topSavers.length === 0 ? (
                <Empty>No shared trips yet.</Empty>
              ) : (
                <div className="list">
                  {data.topSavers.map((p) => (
                    <div key={p.userId} className="list-item">
                      <Avatar name={p.name} />
                      <div style={{ flex: 1 }}>
                        <div className="strong">{p.name}</div>
                        <div className="muted small">
                          {p.trips} trip{p.trips === 1 ? '' : 's'} · footprint {formatCo2(p.footprintKg)}
                        </div>
                      </div>
                      <div className="mono strong">{formatCo2(p.avoidedKg)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <FactorsCard factors={data.factors} />
          </div>
        </>
      ) : null}
      {toast ? <Toast message={toast} onDone={() => setToast('')} /> : null}
    </>
  );
}

function GriExport({ currentYear, onDone }: { currentYear: number; onDone: (message: string) => void }) {
  const [year, setYear] = useState(currentYear);
  const [company, setCompany] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'' | 'csv' | 'pdf'>('');
  const params = `?year=${year}${company.trim() ? `&company=${encodeURIComponent(company.trim())}` : ''}`;
  const preview = useApi<GriReport>(`/api/admin/carbon/gri.json${params}`);
  const total = preview.data?.total;

  async function download(format: 'csv' | 'pdf') {
    setBusy(format);
    setError('');
    try {
      await apiDownload(`/api/admin/carbon/gri.${format}${params}`, `greenpath-gri-305-3-scope3-cat7-${year}.${format}`);
      onDone(`GRI ${format.toUpperCase()} for ${year} downloaded.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed.');
    } finally {
      setBusy('');
    }
  }

  const years = useMemo(() => [currentYear, currentYear - 1, currentYear - 2], [currentYear]);

  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">GRI 305-3 report</div>
        <div className="card-sub">Scope 3 · Category 7 employee commuting</div>
      </div>
      <div className="toolbar">
        <select className="select" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Reporting year">
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        <input
          className="input"
          placeholder="Company (optional, all if empty)"
          value={company}
          onChange={(e) => setCompany(e.target.value)}
          style={{ flex: 1 }}
        />
      </div>
      {preview.error ? <ErrorBox message={preview.error} /> : null}
      {total ? (
        <p className="small" style={{ marginTop: 0 }}>
          <span className="strong mono">{(total.emissionsGrams / 1_000_000).toFixed(3)} t CO₂e</span> from {total.trips} trip
          {total.trips === 1 ? '' : 's'} in {year}; {(total.avoidedGrams / 1_000_000).toFixed(3)} t avoided (reported separately, GRI
          305-5). Factors: {preview.data?.factorSets.join('; ') || 'none used'}.
          {preview.data && preview.data.tripsNotCalculated > 0 ? (
            <span style={{ color: 'var(--danger)' }}> {preview.data.tripsNotCalculated} trip(s) not calculated yet.</span>
          ) : null}
        </p>
      ) : null}
      <ErrorBox message={error} />
      <div className="toolbar" style={{ marginBottom: 0 }}>
        <button className="btn primary" onClick={() => download('pdf')} disabled={busy !== ''}>
          {busy === 'pdf' ? 'Preparing…' : 'Download PDF'}
        </button>
        <button className="btn" onClick={() => download('csv')} disabled={busy !== ''}>
          {busy === 'csv' ? 'Preparing…' : 'Download CSV'}
        </button>
      </div>
      <p className="small muted" style={{ marginBottom: 0 }}>
        The PDF covers disclosures a–h with the method and sources; the CSV has every month by ride type, for your sustainability
        team. If the company owns the shuttles, their fuel belongs in Scope 1: the ride type column lets you move it.
      </p>
    </div>
  );
}

function FactorsCard({ factors }: { factors: CarbonData['factors'] }) {
  const latestYear = factors.reduce((max, f) => Math.max(max, f.year), 0);
  const shown = factors.filter((f) => f.year === latestYear);
  return (
    <div className="card" style={{ padding: 0 }}>
      <div className="card-head" style={{ padding: '18px 20px 0' }}>
        <div className="card-title">Emission factors {latestYear || ''}</div>
        <Link className="btn sm" to="/database/emission_factors">
          Edit in Database
        </Link>
      </div>
      {shown.length === 0 ? (
        <Empty>No emission factors. Run the database migration.</Empty>
      ) : (
        <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Vehicle</th>
                <th>Fuel</th>
                <th style={{ textAlign: 'right' }}>kg CO₂e / km</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((f) => (
                <tr key={f.id}>
                  <td className="strong">{classLabel(f.vehicleClass)}</td>
                  <td>{fuelLabel(f.fuelType)}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>{f.kgPerKm.toFixed(5)}</td>
                  <td className="small">
                    {f.sourceUrl ? (
                      <a href={f.sourceUrl} target="_blank" rel="noreferrer" title={f.source}>
                        {f.factorSet}
                      </a>
                    ) : (
                      f.factorSet
                    )}
                    {f.isLocal ? <span className="pill muted" style={{ marginLeft: 6 }}>Sri Lanka grid</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
