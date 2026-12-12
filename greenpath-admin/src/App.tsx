import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { RealtimeProvider } from './lib/realtime';
import Layout from './components/Layout';
import { Loading } from './components/ui';
import Login from './pages/Login';
import Overview from './pages/Overview';
import LiveMap from './pages/LiveMap';
import Alerts from './pages/Alerts';
import Trips from './pages/Trips';
import TripDetail from './pages/TripDetail';
import Fleet from './pages/Fleet';
import Employees from './pages/Employees';
import Wallet from './pages/Wallet';
import Carbon from './pages/Carbon';
import Activity from './pages/Activity';
import Database from './pages/Database';
import TableBrowser from './pages/TableBrowser';

// Every page except /login needs a signed-in admin.
function RequireAdmin() {
  const { user, checking } = useAuth();
  if (checking) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  return (
    <RealtimeProvider>
      <Layout />
    </RealtimeProvider>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<RequireAdmin />}>
        <Route index element={<Overview />} />
        <Route path="live" element={<LiveMap />} />
        <Route path="alerts" element={<Alerts />} />
        <Route path="trips" element={<Trips />} />
        <Route path="trips/:id" element={<TripDetail />} />
        <Route path="fleet" element={<Fleet />} />
        <Route path="employees" element={<Employees />} />
        <Route path="wallet" element={<Wallet />} />
        <Route path="carbon" element={<Carbon />} />
        <Route path="activity" element={<Activity />} />
        <Route path="database" element={<Database />} />
        <Route path="database/:table" element={<TableBrowser />} />
        <Route path="database/:table/:pk" element={<TableBrowser />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
