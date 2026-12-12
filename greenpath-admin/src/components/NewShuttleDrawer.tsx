// "New shuttle trip" side drawer. Shuttles (vehicles with 8+ seats) are
// scheduled only here; the vehicle's owner drives them, and employees
// book seats in the app.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { Vehicle } from '../lib/types';
import PlaceSearch, { type Place } from './PlaceSearch';
import RoutePreview from './RoutePreview';
import { IconBus, IconCalendar, IconChevronDown, IconClock, IconClose } from './icons';

const SHUTTLE_MIN_SEATS = 8;
type Repeat = 'once' | 'weekdays' | 'daily';

const pad = (n: number) => String(n).padStart(2, '0');
const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toTimeInput = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// Next half hour, at least an hour away.
function defaultDeparture(): Date {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() <= 30 ? 30 : 60);
  return d;
}

export default function NewShuttleDrawer({ onClose, onCreated }: { onClose: () => void; onCreated: (message: string) => void }) {
  const { data, error: vehiclesError, loading: vehiclesLoading } = useApi<{ vehicles: Vehicle[] }>('/api/admin/vehicles');
  const shuttles = useMemo(
    () => (data?.vehicles ?? []).filter((v) => v.isActive && v.capacity >= SHUTTLE_MIN_SEATS),
    [data],
  );

  const initial = useMemo(defaultDeparture, []);
  const [vehicleId, setVehicleId] = useState('');
  const [origin, setOrigin] = useState<Place | null>(null);
  const [destination, setDestination] = useState<Place | null>(null);
  const [date, setDate] = useState(toDateInput(initial));
  const [time, setTime] = useState(toTimeInput(initial));
  const [repeat, setRepeat] = useState<Repeat>('once');
  const [womenOnly, setWomenOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!vehicleId && shuttles[0]) setVehicleId(shuttles[0].id);
  }, [shuttles, vehicleId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !saving && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const vehicle = shuttles.find((v) => v.id === vehicleId) ?? null;
  const departure = new Date(`${date}T${time}`);
  const departureValid = !Number.isNaN(departure.getTime());
  const inPast = departureValid && departure.getTime() <= Date.now();

  async function submit() {
    setError('');
    if (!vehicle) return setError('Choose a shuttle vehicle.');
    if (!origin || !destination) return setError('Choose where the shuttle starts and ends.');
    if (!departureValid) return setError('Choose a date and departure time.');
    if (inPast) return setError('That departure time has already passed.');
    setSaving(true);
    try {
      const result = await api<{ message: string }>('/api/admin/trips', {
        method: 'POST',
        body: {
          vehicleId: vehicle.id,
          origin: origin.point,
          destination: destination.point,
          departureTime: departure.toISOString(),
          repeat,
          utcOffsetMinutes: -departure.getTimezoneOffset(),
          womenOnly,
        },
      });
      onCreated(result.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the trip.');
      setSaving(false);
    }
  }

  return (
    <div className="drawer-layer">
      <div className="drawer-backdrop" onClick={() => !saving && onClose()} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="new-shuttle-title">
        <div className="drawer-head">
          <div>
            <h2 id="new-shuttle-title" className="drawer-title">New shuttle trip</h2>
            <div className="page-sub">Only admins can schedule shuttle trips.</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close" disabled={saving}>
            <IconClose size={18} />
          </button>
        </div>

        <div className="drawer-body">
          <div className="field">
            <label className="field-label" htmlFor="shuttle-vehicle">Vehicle &amp; driver</label>
            {vehiclesLoading && !data ? (
              <div className="picker-card muted">Loading vehicles…</div>
            ) : shuttles.length === 0 ? (
              <div className="picker-card muted small">
                {vehiclesError ||
                  `No active vehicles with ${SHUTTLE_MIN_SEATS}+ seats yet. Drivers add them in the app (Account → My vehicles); activate them in Fleet.`}
              </div>
            ) : (
              <div className="picker-card select-card">
                <IconBus size={20} />
                <div className="picker-text">
                  <div className="strong">{vehicle ? `${vehicle.model || 'Shuttle'} · ${vehicle.plate}` : 'Choose a vehicle'}</div>
                  {vehicle ? <div className="muted small">{vehicle.ownerName} · {vehicle.capacity} seats</div> : null}
                </div>
                <IconChevronDown size={18} />
                <select
                  id="shuttle-vehicle"
                  className="overlay-select"
                  value={vehicleId}
                  onChange={(e) => setVehicleId(e.target.value)}
                >
                  {shuttles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.model || 'Shuttle'} · {v.plate} — {v.ownerName}, {v.capacity} seats
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <PlaceSearch label="From" value={origin} onChange={setOrigin} placeholder="Search a place, e.g. Rajagiriya" />
          <PlaceSearch label="To" value={destination} onChange={setDestination} placeholder="Search a place, e.g. Colombo Fort" />

          <RoutePreview origin={origin?.point ?? null} destination={destination?.point ?? null} />

          <div className="field-row">
            <div className="field">
              <label className="field-label" htmlFor="shuttle-date">Date</label>
              <div className="place-input">
                <IconCalendar size={18} />
                <input id="shuttle-date" type="date" value={date} min={toDateInput(new Date())} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="shuttle-time">Departure</label>
              <div className="place-input">
                <IconClock size={18} />
                <input id="shuttle-time" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} />
              </div>
            </div>
          </div>
          {inPast ? <div className="field-hint danger">That time has already passed.</div> : null}

          <div className="field">
            <span className="field-label">Repeat</span>
            <div className="segmented wide" role="radiogroup" aria-label="Repeat">
              {(['once', 'weekdays', 'daily'] as Repeat[]).map((r) => (
                <button key={r} type="button" role="radio" aria-checked={repeat === r} className={repeat === r ? 'on' : ''} onClick={() => setRepeat(r)}>
                  {{ once: 'One-off', weekdays: 'Weekdays', daily: 'Daily' }[r]}
                </button>
              ))}
            </div>
            {repeat !== 'once' ? (
              <div className="field-hint">
                Creates a trip {repeat === 'weekdays' ? 'every weekday (Mon–Fri)' : 'every day'} at {time} for the next 2 weeks.
              </div>
            ) : null}
          </div>

          <div className="field-row">
            <div className="field">
              <span className="field-label">Seat capacity</span>
              <div className="place-input readonly">{vehicle ? `${vehicle.capacity} (from vehicle)` : '—'}</div>
            </div>
            <div className="field">
              <span className="field-label">Fare / seat</span>
              <div className="place-input readonly muted">Soon · with Wallet</div>
            </div>
          </div>

          <label className="toggle-card">
            <div>
              <div className="strong">Women-only trip</div>
              <div className="muted small">Only women-only riders can book</div>
            </div>
            <input type="checkbox" className="switch" checked={womenOnly} onChange={(e) => setWomenOnly(e.target.checked)} />
          </label>

          <div className="note">
            Shuttles are scheduled only here — the vehicle's owner drives them and employees book seats in the app.
            Employees can still offer carpools in their own cars.
          </div>

          {error ? <div className="error-box" style={{ marginBottom: 0 }}>{error}</div> : null}
        </div>

        <div className="drawer-foot">
          <button className="btn big" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn primary big grow" onClick={submit} disabled={saving || shuttles.length === 0}>
            {saving ? 'Creating…' : repeat === 'once' ? 'Create trip' : 'Create trips'}
          </button>
        </div>
      </aside>
    </div>
  );
}
