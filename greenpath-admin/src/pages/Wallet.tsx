// Module 3: commute wallet overview for admins.
//  - KPIs from GET /api/admin/wallet (balances held, this month's money in/out)
//  - Employer credit: add commute allowance to everyone or chosen employees
//    (POST /api/admin/wallet/credit). This is the "real" money source; the
//    app's own top-up is a clearly-labelled demo.
//  - Latest ledger entries. The ledger is append-only: nothing is edited or
//    deleted, a correction would be a new entry.
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import { formatLkr, formatTime, KIND_LABEL } from '../lib/format';

const formatDay = (iso: string) => new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });
import type { Employee, WalletSummary, WalletTransaction } from '../lib/types';
import { Avatar, Empty, ErrorBox, Loading, PageHead, Toast } from '../components/ui';
import { IconAlert, IconRoute, IconUsers, IconWallet } from '../components/icons';

type WalletData = { currency: string; summary: WalletSummary; transactions: WalletTransaction[] };

export default function Wallet() {
  const { data, error, loading, reload } = useApi<WalletData>('/api/admin/wallet');
  const [toast, setToast] = useState('');

  const s = data?.summary;

  return (
    <>
      <PageHead
        title="Wallet"
        sub="Ride fares share each trip's fuel cost; passengers' shares are paid to the driver when a trip completes."
      />
      <ErrorBox message={error} />
      {loading && !data ? (
        <Loading />
      ) : s ? (
        <>
          <div className="grid kpis">
            <div className="card kpi dark">
              <div className="kpi-label">
                <span className="kpi-icon"><IconWallet size={16} /></span>Held in wallets
              </div>
              <div className="kpi-value mono">{formatLkr(s.totalBalanceCents)}</div>
              <div className="kpi-note">Sum of every employee's balance</div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">
                <span className="kpi-icon"><IconUsers size={16} /></span>Employer credit
              </div>
              <div className="kpi-value mono">{formatLkr(s.thisMonth.employerCreditCents)}</div>
              <div className="kpi-note">This month</div>
            </div>
            <div className="card kpi">
              <div className="kpi-label">
                <span className="kpi-icon"><IconRoute size={16} /></span>Fares shared
              </div>
              <div className="kpi-value mono">{formatLkr(s.thisMonth.faresCents)}</div>
              <div className="kpi-note">
                This month · {s.thisMonth.settledTrips} completed trip{s.thisMonth.settledTrips === 1 ? '' : 's'}
              </div>
            </div>
            <div className={`card kpi ${s.negativeBalances > 0 ? 'alert' : ''}`}>
              <div className="kpi-label">
                <span className="kpi-icon"><IconAlert size={16} /></span>Below zero
              </div>
              <div className="kpi-value mono">{s.negativeBalances}</div>
              <div className="kpi-note">Can't book until they top up</div>
            </div>
          </div>

          <div className="grid two-col">
            <div className="card" style={{ padding: 0 }}>
              <div className="card-head" style={{ padding: '18px 20px 0' }}>
                <div className="card-title">Latest transactions</div>
                <div className="card-sub">Append-only ledger</div>
              </div>
              {data.transactions.length === 0 ? (
                <Empty>No wallet activity yet.</Empty>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Employee</th>
                        <th>Type</th>
                        <th>Details</th>
                        <th style={{ textAlign: 'right' }}>Amount</th>
                        <th>When</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.transactions.map((t) => (
                        <tr key={t.id}>
                          <td>
                            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                              <Avatar name={t.userName} />
                              <div className="strong" title={t.userEmail}>{t.userName}</div>
                            </div>
                          </td>
                          <td>
                            <span className={`pill ${t.kind}`}>{KIND_LABEL[t.kind]}</span>
                          </td>
                          <td className="small ellipsis" title={t.createdByName ? `${t.note} (by ${t.createdByName})` : t.note}>
                            {t.tripId ? <Link to={`/trips/${t.tripId}`}>View trip</Link> : t.note || '—'}
                          </td>
                          <td className={`mono strong nowrap ${t.amountCents > 0 ? 'amount-in' : 'amount-out'}`} style={{ textAlign: 'right' }}>
                            {formatLkr(t.amountCents, true)}
                          </td>
                          <td className="muted small nowrap">{formatTime(t.createdAt)}<div>{formatDay(t.createdAt)}</div></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <CreditForm
              onDone={(message) => {
                setToast(message);
                reload();
              }}
            />
          </div>
        </>
      ) : null}
      {toast ? <Toast message={toast} onDone={() => setToast('')} /> : null}
    </>
  );
}

function CreditForm({ onDone }: { onDone: (message: string) => void }) {
  const [target, setTarget] = useState<'all' | 'some'>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Map<string, string>>(new Map());
  const [amount, setAmount] = useState('2000');
  const [note, setNote] = useState('Monthly commute allowance');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const people = useApi<{ employees: Employee[] }>(
    target === 'some' ? `/api/admin/employees${search ? `?search=${encodeURIComponent(search)}` : ''}` : null,
  );

  function toggle(e: Employee) {
    setChosen((current) => {
      const next = new Map(current);
      if (next.has(e.id)) next.delete(e.id);
      else next.set(e.id, e.fullName);
      return next;
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    const rupees = Number(amount.replace(/,/g, ''));
    if (!Number.isFinite(rupees) || rupees <= 0) {
      setError('Enter an amount in rupees.');
      return;
    }
    if (target === 'some' && chosen.size === 0) {
      setError('Choose at least one employee.');
      return;
    }
    const who = target === 'all' ? 'every employee' : `${chosen.size} employee${chosen.size === 1 ? '' : 's'}`;
    if (!window.confirm(`Add ${formatLkr(Math.round(rupees * 100))} to ${who}?`)) return;
    setBusy(true);
    try {
      const result = await api<{ message: string }>('/api/admin/wallet/credit', {
        method: 'POST',
        body: {
          ...(target === 'all' ? { all: true } : { userIds: [...chosen.keys()] }),
          amountCents: Math.round(rupees * 100),
          note,
        },
      });
      setChosen(new Map());
      onDone(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add credit.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">Add employer credit</div>
      </div>
      <form className="form" onSubmit={submit}>
        <div>
          <div className="field-label">Who</div>
          <div className="segmented">
            <button type="button" className={target === 'all' ? 'on' : ''} onClick={() => setTarget('all')}>
              All employees
            </button>
            <button type="button" className={target === 'some' ? 'on' : ''} onClick={() => setTarget('some')}>
              Choose…
            </button>
          </div>
        </div>

        {target === 'some' ? (
          <div>
            <input
              className="input"
              placeholder="Search name or email…"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              style={{ width: '100%', marginBottom: 8 }}
            />
            <div className="check-list">
              {people.loading && !people.data ? (
                <Loading />
              ) : (people.data?.employees ?? []).length === 0 ? (
                <Empty>No employees found.</Empty>
              ) : (
                people.data?.employees.map((e) => (
                  <label className="check-row" key={e.id}>
                    <input type="checkbox" checked={chosen.has(e.id)} onChange={() => toggle(e)} />
                    <span style={{ flex: 1 }}>{e.fullName}</span>
                    <span className={`mono small ${e.balanceCents < 0 ? 'amount-out' : 'muted'}`}>{formatLkr(e.balanceCents)}</span>
                  </label>
                ))
              )}
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>
              {chosen.size === 0 ? 'Nobody chosen yet.' : `Chosen: ${[...chosen.values()].join(', ')}`}
            </div>
          </div>
        ) : null}

        <div>
          <div className="field-label">Amount (LKR each)</div>
          <input
            className="input"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,]/g, ''))}
            style={{ width: '100%' }}
          />
        </div>
        <div>
          <div className="field-label">Note (shown to the employee)</div>
          <input
            className="input"
            value={note}
            maxLength={120}
            onChange={(e) => setNote(e.target.value)}
            style={{ width: '100%' }}
          />
        </div>
        <ErrorBox message={error} />
        <button className="btn primary" type="submit" disabled={busy}>
          {busy ? 'Adding…' : 'Add credit'}
        </button>
        <div className="note-box">
          Employees can also top up in the app. That top-up is a demo with no payment gateway, so it is labelled
          "Top-up (demo)" here.
        </div>
      </form>
    </div>
  );
}
