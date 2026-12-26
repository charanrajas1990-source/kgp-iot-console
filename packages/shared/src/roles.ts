export type Role = 'Admin' | 'Operator' | 'Viewer';
export const ROLES: Role[] = ['Admin', 'Operator', 'Viewer'];

export type Action =
  | 'view'
  | 'control'
  | 'acknowledgeAlerts'
  | 'generateBills'
  | 'manageDevices'
  | 'ota'
  | 'manageUsers'
  | 'manageTariff'
  | 'manageSettings'
  | 'viewAudit'
  | 'viewLiveMessages';

const TABLE: Record<Action, Role[]> = {
  view: ['Admin', 'Operator', 'Viewer'],
  control: ['Admin', 'Operator'],
  acknowledgeAlerts: ['Admin', 'Operator'],
  generateBills: ['Admin', 'Operator'],
  manageDevices: ['Admin'],
  ota: ['Admin'],
  manageUsers: ['Admin'],
  manageTariff: ['Admin'],
  manageSettings: ['Admin'],
  viewAudit: ['Admin'],
  viewLiveMessages: ['Admin'],
};

export interface Principal {
  role: Role;
  /** '*' means every site. */
  siteIds: string[] | '*';
}

export function roleAllows(role: Role, action: Action): boolean {
  return TABLE[action].includes(role);
}

export function siteAllowed(p: Principal, siteId: string): boolean {
  return p.siteIds === '*' || p.siteIds.includes(siteId);
}

/** The one permission check used by every route, export and WebSocket message. */
export function can(p: Principal, action: Action, siteId?: string): boolean {
  if (!roleAllows(p.role, action)) return false;
  if (siteId !== undefined && !siteAllowed(p, siteId)) return false;
  return true;
}
