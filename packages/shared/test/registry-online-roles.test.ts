import { describe, expect, it } from 'vitest';
import {
  can, connectivity, DEVICE_TYPES, formatNumber, istDayKey, istHourKey, istHourStart, istMonthKey, limitBreach,
  readingPicture, roleAllows, TYPE_FAMILY, TYPE_PICTURE, type Action, type Role,
} from '../src/index.ts';

describe('device type registry', () => {
  const types = Object.values(DEVICE_TYPES);
  it('has the 29 types of the scope and the 36 added by the newer prototype, 31 controllable', () => {
    expect(types).toHaveLength(65);
    expect(types.filter((t) => t.controllable)).toHaveLength(31);
  });
  it.each(types.map((t) => [t.key, t]))('%s has a family and pictures', (k, t) => {
    expect(TYPE_FAMILY[k]).toBeDefined();
    expect(TYPE_PICTURE[k]).toBeDefined();
    for (const m of t.metrics) expect(readingPicture(k, m.key), m.key).toBeTruthy();
  });
  it.each(types.map((t) => [t.key, t]))('%s is consistent', (_k, t) => {
    const keys = t.metrics.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain(t.primary);
    if (t.limit) expect(t.metrics.find((m) => m.key === t.limit!.metric)?.kind).toBe('number');
    if (t.controllable) expect(t.controlLabels).toBeDefined();
    else expect(t.controlLabels).toBeUndefined();
    if (t.energy) expect(keys).toContain(t.energy.metric);
  });
  it('keeps the client control labels', () => {
    expect(DEVICE_TYPES.irrigation_valve!.controlLabels!.on).toBe('Valve OPEN');
    expect(DEVICE_TYPES.gps_tracker!.controlLabels!.off).toBe('Engine Immobilized');
  });
  it('judges limits from the reference', () => {
    expect(limitBreach(DEVICE_TYPES.tank!.limit, 19)).toBe('low');
    expect(limitBreach(DEVICE_TYPES.tank!.limit, 20)).toBeNull();
    expect(limitBreach(DEVICE_TYPES.water_quality!.limit, 8.6)).toBe('high');
    expect(limitBreach(DEVICE_TYPES.fire_alarm_gateway!.limit, 1)).toBe('high');
    expect(limitBreach(DEVICE_TYPES.fire_alarm_gateway!.limit, 0)).toBeNull();
    expect(limitBreach(DEVICE_TYPES.tank!.limit, 'n/a')).toBeNull();
  });
});

describe('online rule', () => {
  const now = new Date('2026-12-26T08:00:00Z');
  const ago = (s: number) => new Date(now.getTime() - s * 1000).toISOString();
  it('is online within 3 × interval and offline after', () => {
    expect(connectivity(ago(45), 15, now)).toBe('online');
    expect(connectivity(ago(46), 15, now)).toBe('offline');
    expect(connectivity(ago(170), 60, now)).toBe('online');
    expect(connectivity(ago(181), 60, now)).toBe('offline');
  });
  it('is "never" for a device that has not sent anything', () => {
    expect(connectivity(undefined, 15, now)).toBe('never');
    expect(connectivity('garbage', 15, now)).toBe('never');
  });
  it('falls back to 15 s when the interval is missing', () => {
    expect(connectivity(ago(40), 0, now)).toBe('online');
  });
});

describe('permissions table (client scope section 6.1)', () => {
  const expected: Record<Action, Role[]> = {
    view: ['Admin', 'Vendor', 'Operator', 'Viewer'], control: ['Admin', 'Vendor', 'Operator'], reboot: ['Admin', 'Vendor', 'Operator'],
    bulkCommands: ['Admin', 'Vendor'], editSchedules: ['Admin', 'Vendor'], viewAutomation: ['Admin', 'Vendor', 'Operator'],
    editAutomation: ['Admin', 'Vendor'], acknowledgeAlerts: ['Admin', 'Vendor', 'Operator'], exportReports: ['Admin', 'Vendor'],
    generateBills: ['Admin', 'Operator'], manageDevices: ['Admin'], ota: ['Admin'], manageUsers: ['Admin', 'Vendor'], approve: ['Admin'],
    manageTariff: ['Admin'], manageSettings: ['Admin'], viewAudit: ['Admin', 'Vendor', 'Operator'], viewLiveMessages: ['Admin'],
  };
  for (const [action, roles] of Object.entries(expected) as [Action, Role[]][]) {
    for (const role of ['Admin', 'Vendor', 'Operator', 'Viewer'] as Role[]) {
      it(`${role} ${roles.includes(role) ? 'may' : 'may not'} ${action}`, () => expect(roleAllows(role, action)).toBe(roles.includes(role)));
    }
  }
  it('enforces allowed sites', () => {
    const op = { role: 'Operator' as const, siteIds: ['site_undi'] };
    expect(can(op, 'view', 'site_undi')).toBe(true);
    expect(can(op, 'view', 'site_palakollu')).toBe(false);
    expect(can(op, 'control', 'site_palakollu')).toBe(false);
    expect(can({ role: 'Viewer', siteIds: '*' }, 'control', 'site_undi')).toBe(false);
    expect(can({ role: 'Admin', siteIds: '*' }, 'manageUsers')).toBe(true);
  });
});

describe('India time and numbers', () => {
  it('buckets by Asia/Kolkata, not UTC', () => {
    expect(istDayKey(new Date('2026-12-31T18:29:59Z'))).toBe('2026-12-31');
    expect(istDayKey(new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01');
    expect(istMonthKey(new Date('2026-11-30T18:30:00Z'))).toBe('2026-12');
    expect(istHourKey(new Date('2026-12-26T08:00:00Z'))).toBe('2026-12-26T13');
    expect(istHourStart('2026-12-26T13').toISOString()).toBe('2026-12-26T07:30:00.000Z');
  });
  it('uses Indian digit grouping', () => {
    expect(formatNumber(1234567.891, 1)).toBe('12,34,567.9');
    expect(formatNumber(48210)).toBe('48,210');
  });
});

import { guessType, nameFromSlug } from '../src/guess.ts';

describe('guessing the type of a discovered device', () => {
  it('suggests the type whose readings match, and nothing when unclear', () => {
    expect(guessType({ level: 50, volume: 2000, temp: 27, pump: 'Running' })).toBe('tank');
    expect(guessType({ rpm: 1440, vibration: 1.1, voltage: 410, current: 8, temp: 40, runHours: 3 })).toBe('motor');
    expect(guessType({ foo: 1 })).toBeUndefined();
    expect(guessType({})).toBeUndefined();
    expect(nameFromSlug('ohss_overhead-tank')).toBe('OHSS-OVERHEAD-TANK');
  });
});
