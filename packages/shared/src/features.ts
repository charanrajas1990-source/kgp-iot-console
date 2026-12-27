/**
 * Features that exist in this build. Anything not listed as true is hidden completely in the web app
 * and its routes are not registered in the API. Phases switch these on as they are finished.
 */
export const FEATURES = {
  overview: true,
  deviceDetail: true,
  history: true,
  sites: true,
  deviceManagement: true,
  users: true,
  auditScreen: true,
  discovered: true,
  qrCodes: true,
  liveMessages: true,
  control: true,
  reboot: true,
  alerts: true,
  email: true,
  settings: true,
  /** Development email outbox; switched on per environment, never in production. */
  devOutbox: false,
  pwa: true,
  billing: true,
  analytics: true,
  reports: true,
  /** Scope 1.7–1.10. */
  schedules: true,
  automation: true,
  intervals: true,
  ota: true,
  approvals: true,
  /** A broker password for each device. Only where our own broker runs: the one server, and a laptop. */
  devicePasswords: true,
  firmwareSketch: false,
} as const;

export type FeatureKey = keyof typeof FEATURES;
