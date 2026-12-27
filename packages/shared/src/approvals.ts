/** Approvals (scope 8): a second person agrees before important actions happen. */
export const APPROVAL_KINDS = {
  'device.add': 'Add a device',
  'device.import': 'Add devices from a file',
  'device.delete': 'Delete a device',
  'ota.push': 'Update firmware',
  'bulk.reboot': 'Reboot many devices',
  'bulk.schedule': 'Schedule a reboot of many devices',
  'user.create': 'Add a user',
  'user.role': 'Change a role',
} as const;
export type ApprovalKind = keyof typeof APPROVAL_KINDS;
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export const APPROVAL_HOURS = 48;

export interface ApprovalDto {
  id: string;
  kind: ApprovalKind;
  kindLabel: string;
  status: ApprovalStatus;
  /** One line: what will happen. */
  title: string;
  /** What will happen, to which devices, in detail. */
  details: { label: string; value: string }[];
  reason: string;
  requestedById: string;
  requestedByName: string;
  requestedAt: string;
  expiresAt: string;
  decidedByName?: string;
  decidedAt?: string;
  /** Why it was rejected. */
  decisionNote?: string;
  /** After approval: whether the action itself worked. */
  outcome?: 'done' | 'failed';
  outcomeText?: string;
  /** The user, update or device it made. */
  outcomeId?: string;
  /** What the person looking may do. */
  mayDecide: boolean;
  /** Why not, when it is because it is their own request. */
  whyNot?: string;
  mine: boolean;
}
/** For the bell (scope ALT-06, APR-03, APR-05). */
export interface NoticesDto {
  alerts: { id: string; deviceId: string; deviceName: string; text: string; at: string }[];
  alertCount: number;
  approvals: { id: string; title: string; requestedByName: string; at: string }[];
  results: { id: string; title: string; status: ApprovalStatus; outcome?: 'done' | 'failed'; at: string }[];
  /** Everything not seen or not dealt with yet. */
  count: number;
}
