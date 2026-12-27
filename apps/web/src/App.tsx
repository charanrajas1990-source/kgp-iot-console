import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { AuthProvider, useAuth } from './lib/auth.tsx';
import { ChangePassword, ForgotPassword, Login, ResetPassword } from './pages/Login.tsx';
import { can, type Action, type FeatureKey } from '@kgp/shared';

// Each screen is its own file, loaded when it is first opened, so the first visit (often the sign-in
// page on a phone) downloads only what it shows. The service worker keeps them all for later visits.
const DeviceDetail = lazy(() => import('./pages/DeviceDetail.tsx').then((m) => ({ default: m.DeviceDetail })));
const Alerts = lazy(() => import('./pages/Alerts.tsx').then((m) => ({ default: m.Alerts })));
const AlertDetail = lazy(() => import('./pages/AlertDetail.tsx').then((m) => ({ default: m.AlertDetail })));
const AlertRules = lazy(() => import('./pages/AlertRules.tsx').then((m) => ({ default: m.AlertRules })));
const Settings = lazy(() => import('./pages/Settings.tsx').then((m) => ({ default: m.Settings })));
const DevOutbox = lazy(() => import('./pages/DevOutbox.tsx').then((m) => ({ default: m.DevOutbox })));
const Install = lazy(() => import('./pages/Install.tsx').then((m) => ({ default: m.Install })));
const Analytics = lazy(() => import('./pages/Analytics.tsx').then((m) => ({ default: m.Analytics })));
const Billing = lazy(() => import('./pages/Billing.tsx').then((m) => ({ default: m.Billing })));
const Invoice = lazy(() => import('./pages/Invoice.tsx').then((m) => ({ default: m.Invoice })));
const Reports = lazy(() => import('./pages/Reports.tsx').then((m) => ({ default: m.Reports })));
const Overview = lazy(() => import('./pages/Overview.tsx').then((m) => ({ default: m.Overview })));
const DeviceQr = lazy(() => import('./pages/DeviceQr.tsx').then((m) => ({ default: m.DeviceQr })));
const MapPage = lazy(() => import('./pages/Map.tsx').then((m) => ({ default: m.MapPage })));
const ReportsHome = lazy(() => import('./pages/ReportView.tsx').then((m) => ({ default: m.ReportsHome })));
const ReportView = lazy(() => import('./pages/ReportView.tsx').then((m) => ({ default: m.ReportView })));
const Schedules = lazy(() => import('./pages/Schedules.tsx').then((m) => ({ default: m.Schedules })));
const Automation = lazy(() => import('./pages/Automation.tsx').then((m) => ({ default: m.Automation })));
const DeviceTypes = lazy(() => import('./pages/DeviceTypes.tsx').then((m) => ({ default: m.DeviceTypes })));
const Intervals = lazy(() => import('./pages/Intervals.tsx').then((m) => ({ default: m.Intervals })));
const Updates = lazy(() => import('./pages/Updates.tsx').then((m) => ({ default: m.Updates })));
const PushUpdate = lazy(() => import('./pages/Updates.tsx').then((m) => ({ default: m.PushUpdate })));
const UpdateDetail = lazy(() => import('./pages/Updates.tsx').then((m) => ({ default: m.UpdateDetail })));
const Approvals = lazy(() => import('./pages/Approvals.tsx').then((m) => ({ default: m.Approvals })));
const ApprovalDetail = lazy(() => import('./pages/Approvals.tsx').then((m) => ({ default: m.ApprovalDetail })));
const Audit = lazy(() => import('./pages/manage/Audit.tsx').then((m) => ({ default: m.Audit })));
const DeviceForm = lazy(() => import('./pages/manage/DeviceForm.tsx').then((m) => ({ default: m.DeviceForm })));
const ManageDevices = lazy(() => import('./pages/manage/Devices.tsx').then((m) => ({ default: m.ManageDevices })));
const Discovered = lazy(() => import('./pages/manage/Discovered.tsx').then((m) => ({ default: m.Discovered })));
const ImportDevices = lazy(() => import('./pages/manage/ImportDevices.tsx').then((m) => ({ default: m.ImportDevices })));
const Messages = lazy(() => import('./pages/manage/Messages.tsx').then((m) => ({ default: m.Messages })));
const Sites = lazy(() => import('./pages/manage/Sites.tsx').then((m) => ({ default: m.Sites })));
const Users = lazy(() => import('./pages/manage/Users.tsx').then((m) => ({ default: m.Users })));
const Profile = lazy(() => import('./pages/Profile.tsx').then((m) => ({ default: m.Profile })));
const TwoStepRequired = lazy(() => import('./pages/Profile.tsx').then((m) => ({ default: m.TwoStepRequired })));
const Roles = lazy(() => import('./pages/Roles.tsx').then((m) => ({ default: m.Roles })));
const loadOverview = () => import('./pages/Overview.tsx');

function PageLoading() {
  return <div className="empty" aria-busy="true">Loading…</div>;
}

function Gate({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  const location = useLocation();
  if (state.status === 'loading') return <div className="empty" aria-busy="true">Loading…</div>;
  if (state.status === 'signedOut') return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (state.me.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (state.me.mustSetUpTwoStep) return <Navigate to="/two-step-setup" replace />;
  return <AppShell><Suspense fallback={<PageLoading />}>{children}</Suspense></AppShell>;
}

/** Shows a screen only when its feature is on and the role may use it. The server checks again. */
function Allowed({ feature, action, allSites, children }: { feature: FeatureKey; action: Action; allSites?: boolean; children: ReactNode }) {
  const { state } = useAuth();
  if (state.status !== 'signedIn') return null;
  const me = state.me;
  // allSites: an Admin must reach every location; a Vendor's reach is its company, checked by the server.
  if (!me.features[feature] || !can(me, action) || (allSites && me.role === 'Admin' && me.siteIds !== '*')) {
    return <div className="panel empty"><h3>You cannot open this page</h3><p>Your role does not include it. Ask an Admin if you need it.</p><p><a href="/">Go to the fleet overview</a></p></div>;
  }
  return <>{children}</>;
}

function LoginRoute() {
  const { state } = useAuth();
  // The form shows at once, while the server is still asked whether this person is already signed in:
  // on a slow connection that answer can take seconds. If they are, they move on to the overview.
  if (state.status === 'signedIn') return <Navigate to={state.me.mustChangePassword ? '/change-password' : '/'} replace />;
  return <Login />;
}

function SignedOutOnly({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  if (state.status === 'signedIn') return <Navigate to="/" replace />;
  return <>{children}</>;
}

function ChangeRoute() {
  const { state } = useAuth();
  if (state.status === 'loading') return null;
  if (state.status === 'signedOut') return <Navigate to="/login" replace />;
  return <ChangePassword />;
}

function TwoStepRoute() {
  const { state } = useAuth();
  if (state.status === 'loading') return null;
  if (state.status === 'signedOut') return <Navigate to="/login" replace />;
  if (!state.me.mustSetUpTwoStep) return <Navigate to="/" replace />;
  return <TwoStepRequired />;
}

function NotFound() {
  return <div className="panel empty"><h3>Page not found</h3><p><a href="/">Go to the fleet overview</a></p></div>;
}

export function App() {
  // Once the first page is up, fetch the overview's code quietly: it is the first screen after sign-in.
  useEffect(() => {
    const go = () => { void loadOverview().catch(() => undefined); };
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(go); else setTimeout(go, 1500);
  }, []);
  return (
    <BrowserRouter>
      <AuthProvider>
        <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/login" element={<LoginRoute />} />
          <Route path="/change-password" element={<ChangeRoute />} />
          <Route path="/forgot-password" element={<SignedOutOnly><ForgotPassword /></SignedOutOnly>} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/alerts" element={<Gate><Allowed feature="alerts" action="view"><Alerts /></Allowed></Gate>} />
          <Route path="/alerts/:id" element={<Gate><Allowed feature="alerts" action="view"><AlertDetail /></Allowed></Gate>} />
          <Route path="/alerts/rules" element={<Gate><Allowed feature="alerts" action="manageSettings"><AlertRules /></Allowed></Gate>} />
          <Route path="/billing" element={<Gate><Allowed feature="billing" action="view"><Billing /></Allowed></Gate>} />
          <Route path="/billing/invoices/:id" element={<Gate><Allowed feature="billing" action="view"><Invoice /></Allowed></Gate>} />
          <Route path="/reports" element={<Gate><Allowed feature="reports" action="view"><ReportsHome /></Allowed></Gate>} />
          <Route path="/reports/monthly" element={<Gate><Allowed feature="reports" action="view"><Reports /></Allowed></Gate>} />
          <Route path="/reports/:report" element={<Gate><Allowed feature="reports" action="view"><ReportView /></Allowed></Gate>} />
          <Route path="/analytics" element={<Gate><Allowed feature="analytics" action="view"><Analytics /></Allowed></Gate>} />
          <Route path="/map" element={<Gate><MapPage /></Gate>} />
          <Route path="/schedules" element={<Gate><Allowed feature="schedules" action="view"><Schedules /></Allowed></Gate>} />
          <Route path="/automation" element={<Gate><Allowed feature="automation" action="viewAutomation"><Automation /></Allowed></Gate>} />
          <Route path="/settings/intervals" element={<Gate><Allowed feature="intervals" action="manageSettings"><Intervals /></Allowed></Gate>} />
          <Route path="/settings/types" element={<Gate><Allowed feature="settings" action="manageSettings"><DeviceTypes /></Allowed></Gate>} />
          <Route path="/updates" element={<Gate><Allowed feature="ota" action="ota"><Updates /></Allowed></Gate>} />
          <Route path="/updates/new/:id" element={<Gate><Allowed feature="ota" action="ota"><PushUpdate /></Allowed></Gate>} />
          <Route path="/updates/:id" element={<Gate><Allowed feature="ota" action="ota"><UpdateDetail /></Allowed></Gate>} />
          <Route path="/approvals" element={<Gate><Allowed feature="approvals" action="view"><Approvals /></Allowed></Gate>} />
          <Route path="/approvals/:id" element={<Gate><Allowed feature="approvals" action="view"><ApprovalDetail /></Allowed></Gate>} />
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
          <Route path="/roles" element={<Gate><Roles /></Gate>} />
          <Route path="/profile" element={<Gate><Profile /></Gate>} />
          <Route path="/two-step-setup" element={<TwoStepRoute />} />
          <Route path="/manage/audit" element={<Gate><Allowed feature="auditScreen" action="viewAudit"><Audit /></Allowed></Gate>} />
          <Route path="/manage/messages" element={<Gate><Allowed feature="liveMessages" action="viewLiveMessages"><Messages /></Allowed></Gate>} />
          <Route path="*" element={<Gate><NotFound /></Gate>} />
        </Routes>
        </Suspense>
      </AuthProvider>
    </BrowserRouter>
  );
}
