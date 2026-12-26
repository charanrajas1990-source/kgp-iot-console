import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { AuthProvider, useAuth } from './lib/auth.tsx';
import { DeviceDetail } from './pages/DeviceDetail.tsx';
import { ChangePassword, ForgotPassword, Login, ResetPassword } from './pages/Login.tsx';
import { Alerts } from './pages/Alerts.tsx';
import { AlertRules } from './pages/AlertRules.tsx';
import { Settings } from './pages/Settings.tsx';
import { DevOutbox } from './pages/DevOutbox.tsx';
import { Install } from './pages/Install.tsx';
import { Analytics } from './pages/Analytics.tsx';
import { Billing } from './pages/Billing.tsx';
import { Invoice } from './pages/Invoice.tsx';
import { Reports } from './pages/Reports.tsx';
import { Overview } from './pages/Overview.tsx';
import { DeviceQr } from './pages/DeviceQr.tsx';
import { Audit } from './pages/manage/Audit.tsx';
import { DeviceForm } from './pages/manage/DeviceForm.tsx';
import { ManageDevices } from './pages/manage/Devices.tsx';
import { Discovered } from './pages/manage/Discovered.tsx';
import { ImportDevices } from './pages/manage/ImportDevices.tsx';
import { Messages } from './pages/manage/Messages.tsx';
import { Sites } from './pages/manage/Sites.tsx';
import { Users } from './pages/manage/Users.tsx';
import { can, type Action, type FeatureKey } from '@kgp/shared';

function Gate({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  const location = useLocation();
  if (state.status === 'loading') return <div className="empty" aria-busy="true">Loading…</div>;
  if (state.status === 'signedOut') return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (state.me.mustChangePassword) return <Navigate to="/change-password" replace />;
  return <AppShell>{children}</AppShell>;
}

/** Shows a screen only when its feature is on and the role may use it. The server checks again. */
function Allowed({ feature, action, allSites, children }: { feature: FeatureKey; action: Action; allSites?: boolean; children: ReactNode }) {
  const { state } = useAuth();
  if (state.status !== 'signedIn') return null;
  const me = state.me;
  if (!me.features[feature] || !can(me, action) || (allSites && me.siteIds !== '*')) {
    return <div className="panel empty"><h3>You cannot open this page</h3><p>Your role does not include it. Ask an Admin if you need it.</p><p><a href="/">Go to the fleet overview</a></p></div>;
  }
  return <>{children}</>;
}

function LoginRoute() {
  const { state } = useAuth();
  if (state.status === 'loading') return null;
  if (state.status === 'signedIn') return <Navigate to={state.me.mustChangePassword ? '/change-password' : '/'} replace />;
  return <Login />;
}

function SignedOutOnly({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  if (state.status === 'loading') return null;
  if (state.status === 'signedIn') return <Navigate to="/" replace />;
  return <>{children}</>;
}

function ChangeRoute() {
  const { state } = useAuth();
  if (state.status === 'loading') return null;
  if (state.status === 'signedOut') return <Navigate to="/login" replace />;
  return <ChangePassword />;
}

function NotFound() {
  return <div className="panel empty"><h3>Page not found</h3><p><a href="/">Go to the fleet overview</a></p></div>;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginRoute />} />
          <Route path="/change-password" element={<ChangeRoute />} />
          <Route path="/forgot-password" element={<SignedOutOnly><ForgotPassword /></SignedOutOnly>} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/alerts" element={<Gate><Allowed feature="alerts" action="view"><Alerts /></Allowed></Gate>} />
          <Route path="/alerts/rules" element={<Gate><Allowed feature="alerts" action="manageSettings"><AlertRules /></Allowed></Gate>} />
          <Route path="/billing" element={<Gate><Allowed feature="billing" action="view"><Billing /></Allowed></Gate>} />
          <Route path="/billing/invoices/:id" element={<Gate><Allowed feature="billing" action="view"><Invoice /></Allowed></Gate>} />
          <Route path="/reports" element={<Gate><Allowed feature="reports" action="view"><Reports /></Allowed></Gate>} />
          <Route path="/analytics" element={<Gate><Allowed feature="analytics" action="view"><Analytics /></Allowed></Gate>} />
          <Route path="/install" element={<Gate><Install /></Gate>} />
          <Route path="/settings" element={<Gate><Allowed feature="settings" action="manageSettings"><Settings /></Allowed></Gate>} />
          <Route path="/dev/outbox" element={<Gate><Allowed feature="devOutbox" action="manageSettings"><DevOutbox /></Allowed></Gate>} />
          <Route path="/" element={<Gate><Overview /></Gate>} />
          <Route path="/devices/:id" element={<Gate><DeviceDetail /></Gate>} />
          <Route path="/devices/:id/qr" element={<Gate><Allowed feature="qrCodes" action="view"><DeviceQr /></Allowed></Gate>} />
          <Route path="/manage/devices" element={<Gate><Allowed feature="deviceManagement" action="manageDevices"><ManageDevices /></Allowed></Gate>} />
          <Route path="/manage/devices/new" element={<Gate><Allowed feature="deviceManagement" action="manageDevices"><DeviceForm key="new" /></Allowed></Gate>} />
          <Route path="/manage/devices/import" element={<Gate><Allowed feature="deviceManagement" action="manageDevices"><ImportDevices /></Allowed></Gate>} />
          <Route path="/manage/devices/:id/edit" element={<Gate><Allowed feature="deviceManagement" action="manageDevices"><DeviceForm /></Allowed></Gate>} />
          <Route path="/manage/discovered" element={<Gate><Allowed feature="discovered" action="manageDevices"><Discovered /></Allowed></Gate>} />
          <Route path="/manage/sites" element={<Gate><Allowed feature="sites" action="manageSettings" allSites><Sites /></Allowed></Gate>} />
          <Route path="/manage/users" element={<Gate><Allowed feature="users" action="manageUsers" allSites><Users /></Allowed></Gate>} />
          <Route path="/manage/audit" element={<Gate><Allowed feature="auditScreen" action="viewAudit"><Audit /></Allowed></Gate>} />
          <Route path="/manage/messages" element={<Gate><Allowed feature="liveMessages" action="viewLiveMessages"><Messages /></Allowed></Gate>} />
          <Route path="*" element={<Gate><NotFound /></Gate>} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
