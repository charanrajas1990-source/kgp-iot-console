/**
 * The four roles and their permission table, from the client's scope (section 6.1).
 * Operator is called "Worker" when a Vendor creates one; it is the same role.
 */
export type Role = 'Admin' | 'Vendor' | 'Operator' | 'Viewer';
export const ROLES: Role[] = ['Admin', 'Vendor', 'Operator', 'Viewer'];

export type Action =
  | 'view'
  | 'control'
  | 'reboot'
  | 'bulkCommands'
  | 'editSchedules'
  | 'viewAutomation'
  | 'editAutomation'
  | 'acknowledgeAlerts'
  | 'exportReports'
  | 'generateBills'
  | 'manageDevices'
  | 'ota'
  | 'manageUsers'
  | 'approve'
  | 'manageTariff'
  | 'manageSettings'
  | 'viewAudit'
  | 'viewLiveMessages';

const TABLE: Record<Action, Role[]> = {
  view: ['Admin', 'Vendor', 'Operator', 'Viewer'],
  control: ['Admin', 'Vendor', 'Operator'],
  reboot: ['Admin', 'Vendor', 'Operator'],
  bulkCommands: ['Admin', 'Vendor'],
  editSchedules: ['Admin', 'Vendor'],
  viewAutomation: ['Admin', 'Vendor', 'Operator'],
  editAutomation: ['Admin', 'Vendor'],
  acknowledgeAlerts: ['Admin', 'Vendor', 'Operator'],
  exportReports: ['Admin', 'Vendor'],
  generateBills: ['Admin', 'Operator'],
  manageDevices: ['Admin'],
  ota: ['Admin'],
  // A Vendor may create users only under its own company, as Vendor or Operator (checked in the user rules).
  manageUsers: ['Admin', 'Vendor'],
  approve: ['Admin'],
  manageTariff: ['Admin'],
  manageSettings: ['Admin'],
  // Admin sees everything; a Vendor its own devices and users; an Operator only their own actions.
  viewAudit: ['Admin', 'Vendor', 'Operator'],
  viewLiveMessages: ['Admin'],
};

/** For the "Roles and permissions" page (ROL-07): what each role may do, in the scope's words. */
export interface PermissionRow { label: string; cells: Record<Role, string>; /** Also in the short table on the Users page. */ main?: true }
export const PERMISSION_TABLE: PermissionRow[] = [
  { label: 'View dashboard, devices and map', main: true, cells: { Admin: 'All', Vendor: 'Own devices', Operator: 'Assigned', Viewer: 'Assigned' } },
  { label: 'View readings and charts', cells: { Admin: 'All', Vendor: 'Own devices', Operator: 'Assigned', Viewer: 'Assigned' } },
  { label: 'Control (ON, OFF, Auto)', main: true, cells: { Admin: 'Yes', Vendor: 'Own devices', Operator: 'Assigned', Viewer: 'No' } },
  { label: 'Reboot a device', cells: { Admin: 'Yes', Vendor: 'Own devices', Operator: 'Assigned', Viewer: 'No' } },
  { label: 'Reboot all / bulk commands', cells: { Admin: 'Yes (approval)', Vendor: 'Own devices (approval)', Operator: 'No', Viewer: 'No' } },
  { label: 'Schedules', cells: { Admin: 'Yes', Vendor: 'Own devices', Operator: 'View only', Viewer: 'View only' } },
  { label: 'Automation rules', cells: { Admin: 'Yes', Vendor: 'Own devices', Operator: 'View only', Viewer: 'No' } },
  { label: 'Add and edit devices', cells: { Admin: 'Yes (approval)', Vendor: 'No', Operator: 'No', Viewer: 'No' } },
  { label: 'Delete a device', cells: { Admin: 'Yes (approval)', Vendor: 'No', Operator: 'No', Viewer: 'No' } },
  { label: 'Upload firmware and push OTA', main: true, cells: { Admin: 'Yes (approval)', Vendor: 'No', Operator: 'No', Viewer: 'No' } },
  { label: 'See and acknowledge alerts', cells: { Admin: 'All', Vendor: 'Own devices', Operator: 'Assigned', Viewer: 'View only' } },
  { label: 'Reports and export', main: true, cells: { Admin: 'All', Vendor: 'Own devices', Operator: 'View only', Viewer: 'View only' } },
  { label: 'Generate bills', main: true, cells: { Admin: 'All', Vendor: 'No', Operator: 'Assigned', Viewer: 'No' } },
  { label: 'Audit logs', cells: { Admin: 'All', Vendor: 'Own devices and users', Operator: 'Own actions', Viewer: 'No' } },
  { label: 'Create users', main: true, cells: { Admin: 'All roles', Vendor: 'Vendor or Worker under them', Operator: 'No', Viewer: 'No' } },
  { label: 'Approve requests', cells: { Admin: 'Yes', Vendor: 'No', Operator: 'No', Viewer: 'No' } },
  { label: 'Settings', cells: { Admin: 'Yes', Vendor: 'No', Operator: 'No', Viewer: 'No' } },
];

export interface Principal {
  role: Role;
  /** Locations this user reaches; '*' means every location. */
  siteIds: string[] | '*';
  /** Single devices assigned outside those locations. */
  deviceIds?: string[];
  /** The vendor company a Vendor (or a Worker under one) belongs to. */
  vendor?: string;
}

/** What the access check needs to know about a device. */
export interface DeviceScope {
  id: string;
  siteId: string;
  vendor?: string;
}

export const sameVendor = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export function roleAllows(role: Role, action: Action): boolean {
  return TABLE[action].includes(role);
}

/** Location-level check. A Vendor has no locations of its own: it reaches devices by company. */
export function siteAllowed(p: Principal, siteId: string): boolean {
  if (p.role === 'Vendor') return false;
  return p.siteIds === '*' || p.siteIds.includes(siteId);
}

/**
 * Whether this user reaches this device. Admin: every device. Vendor: devices of its company.
 * Operator and Viewer: devices at their locations or assigned one by one; a Worker under a Vendor
 * only among that company's devices.
 */
export function deviceAllowed(p: Principal, d: DeviceScope): boolean {
  if (p.role === 'Admin') return p.siteIds === '*' || p.siteIds.includes(d.siteId);
  if (p.role === 'Vendor') return sameVendor(p.vendor, d.vendor);
  if (p.vendor && !sameVendor(p.vendor, d.vendor)) return false;
  return siteAllowed(p, d.siteId) || (p.deviceIds?.includes(d.id) ?? false);
}

/** True when the user reaches every device (an Admin with all locations). */
export const seesEverything = (p: Principal) => p.role === 'Admin' && p.siteIds === '*';

/**
 * The one permission check used by every route, export and live message.
 * Pass a device to check that device; a location id checks the whole location (site-level pages).
 */
export function can(p: Principal, action: Action, target?: string | DeviceScope): boolean {
  if (!roleAllows(p.role, action)) return false;
  if (target === undefined) return true;
  if (typeof target === 'string') return siteAllowed(p, target) || seesEverything(p);
  return deviceAllowed(p, target);
}
