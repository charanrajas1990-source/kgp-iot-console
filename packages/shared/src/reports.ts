/** The seven reports of scope 4 and the fleet summary, as plain tables, so screen, Excel and PDF show exactly the same. */

export const REPORT_KEYS = ['summary', 'energy', 'uptime', 'readings', 'alerts', 'commands', 'firmware', 'inventory'] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export const REPORT_TITLES: Record<ReportKey, string> = {
  summary: 'Fleet summary', energy: 'Energy usage', uptime: 'Device uptime', readings: 'Readings summary', alerts: 'Alerts',
  commands: 'Commands', firmware: 'Firmware', inventory: 'Device inventory',
};

/** Reports of what is true now; a date range does not apply to them. */
export const REPORTS_NOW: readonly ReportKey[] = ['inventory'];

export type ReportCell = string | number | null;
export interface ReportColumn {
  label: string;
  /** `time` cells are ISO instants, `seconds` are durations; the screen writes both in words. */
  kind: 'text' | 'number' | 'time' | 'seconds';
  decimals?: number;
}
export interface ReportSection {
  title: string;
  columns: ReportColumn[];
  rows: ReportCell[][];
  /** Last line of the table, same columns. */
  total?: ReportCell[];
}
export interface ReportDto {
  report: ReportKey;
  title: string;
  from: string;
  to: string;
  generatedAt: string;
  /** The filters in words, printed on the downloads. */
  filters: string[];
  sections: ReportSection[];
  notes: string[];
}

export type ReportGroup = 'day' | 'week' | 'month';

/** "2 h 5 min", "3 d 4 h", "40 s". */
export function durationText(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}
