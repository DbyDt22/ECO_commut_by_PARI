import { useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { usePolling } from '../lib/hooks';
import { useRealtimeMessages } from '../lib/realtime';
import type { SafetyAlert } from '../lib/types';
import { IconActivity, IconAlert, IconBus, IconDatabase, IconGrid, IconLeaf, IconMap, IconRoute, IconUsers, IconWallet } from './icons';
import { Toast } from './ui';

const NAV = [
  { to: '/', label: 'Overview', icon: IconGrid, end: true },
  { to: '/live', label: 'Live map', icon: IconMap },
  { to: '/alerts', label: 'Safety alerts', icon: IconAlert, counter: true },
  { to: '/trips', label: 'Trips', icon: IconRoute },
  { to: '/fleet', label: 'Fleet', icon: IconBus },
  { to: '/employees', label: 'Employees', icon: IconUsers },
  { to: '/wallet', label: 'Wallet', icon: IconWallet },
  { to: '/carbon', label: 'Carbon', icon: IconLeaf },
  { to: '/activity', label: 'Activity', icon: IconActivity },
  { to: '/database', label: 'Database', icon: IconDatabase },
];

export default function Layout() {
  const { user, signOut } = useAuth();
  const [openAlerts, setOpenAlerts] = useState<number | null>(null);
  const [toast, setToast] = useState<{ message: string; sos: boolean } | null>(null);

  const refreshCount = useCallback(() => {
    api<{ alerts: SafetyAlert[] }>('/api/admin/alerts?status=open')
      .then((r) => setOpenAlerts(r.alerts.length))
      .catch(() => undefined);
  }, []);

  useEffect(refreshCount, [refreshCount]);
  usePolling(refreshCount, 30_000);

  // New admin-level alerts pop a toast wherever you are in the dashboard.
  useRealtimeMessages((message) => {
    if (message.type === 'safety_alert') {
      refreshCount();
      const a = message.alert;
      if (a.level !== 'warning') {
        setToast({
          sos: a.level === 'sos',
          message: `${a.level === 'sos' ? 'SOS' : 'Admin alert'}${a.vehiclePlate ? ` · ${a.vehiclePlate}` : ''}: ${a.message || 'New safety alert'}`,
        });
      }
    } else if (message.type === 'alert_updated') {
      refreshCount();
    }
  });

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <IconLeaf />
          </span>
          <span>
            <div className="brand-name">ECO COMMUTE</div>
            <div className="brand-sub">Shuttle admin</div>
          </span>
        </div>

        {NAV.map(({ to, label, icon: Icon, end, counter }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <Icon />
            {label}
            {counter && openAlerts ? <span className="nav-count">{openAlerts}</span> : null}
          </NavLink>
        ))}

        <div className="sidebar-foot">
          <div className="who">{user?.fullName}</div>
          <div className="email">{user?.email}</div>
          <button className="link-button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </aside>

      <main className="main">
        <Outlet />
      </main>

      {toast ? <Toast message={toast.message} tone={toast.sos ? 'sos' : undefined} onDone={() => setToast(null)} /> : null}
    </div>
  );
}
