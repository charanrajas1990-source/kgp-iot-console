import { describe, expect, it, vi } from 'vitest';
import { hashPassword, passwordProblem, verifyPassword, generateOneTimePassword } from '../src/domain/password.ts';
import { bucketPoints, pickResolution } from '../src/domain/readings.ts';
import { mergeSummaries, summarizeRows } from '../src/domain/rollup.ts';
import { problemRank } from '../src/domain/fleet.ts';
import { LiveHub } from '../src/live/push.ts';
import type { TelemetryRow } from '../src/store/telemetry.ts';

describe('passwords', () => {
  it('hashes with scrypt and verifies', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('correct horse battery', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
  });
  it('explains weak passwords plainly', () => {
    expect(passwordProblem('short', 'a@b.c')).toMatch(/at least 10/);
    expect(passwordProblem('a@example.com', 'A@example.com')).toMatch(/email/);
    expect(passwordProblem('a-good-long-password', 'a@b.c')).toBeNull();
    expect(generateOneTimePassword()).toMatch(/^[\w]{4}-[\w]{4}-[\w]{4}-[\w]{4}$/);
  });
});

describe('summaries', () => {
  const rows: TelemetryRow[] = [
    { deviceId: 'd', at: '2026-12-26T07:31:00Z', receivedAt: '', values: { a: 5, t: 'x' } },
    { deviceId: 'd', at: '2026-12-26T07:30:00Z', receivedAt: '', values: { a: 1 } },
    { deviceId: 'd', at: '2026-12-26T07:32:00Z', receivedAt: '', values: { a: 3 } },
  ];
  it('summarizes numbers in time order, ignoring text', () => {
    const s = summarizeRows(rows);
    expect(s.messageCount).toBe(3);
    expect(s.metrics.a).toEqual({ count: 3, sum: 9, min: 1, max: 5, first: 1, last: 3, firstAt: '2026-12-26T07:30:00Z', lastAt: '2026-12-26T07:32:00Z', rise: 4, drops: 1, zeroDrops: 0 });
    expect(s.metrics.t).toBeUndefined();
  });
  it('merges hours into a day', () => {
    const h1 = { deviceId: 'd', bucket: '2026-12-26T13', updatedAt: '', ...summarizeRows(rows) };
    const h2 = { deviceId: 'd', bucket: '2026-12-26T12', updatedAt: '', ...summarizeRows([{ deviceId: 'd', at: '2026-12-26T06:59:00Z', receivedAt: '', values: { a: 10 } }]) };
    const m = mergeSummaries([h1, h2]);
    expect(m.metrics.a).toMatchObject({ count: 4, sum: 19, min: 1, max: 10, first: 10, last: 3 });
  });
});

describe('readings', () => {
  it('picks raw up to 48 h, hourly to 62 days, daily beyond', () => {
    const t = new Date('2026-12-26T00:00:00Z');
    const after = (h: number) => new Date(t.getTime() + h * 3600_000);
    expect(pickResolution(t, after(24), 'auto')).toBe('raw');
    expect(pickResolution(t, after(24 * 7), 'auto')).toBe('hour');
    expect(pickResolution(t, after(24 * 30), 'auto')).toBe('hour');
    expect(pickResolution(t, after(24 * 90), 'auto')).toBe('day');
  });
  it('buckets many raw points keeping min and max', () => {
    const from = new Date('2026-12-26T00:00:00Z');
    const to = new Date('2026-12-26T01:00:00Z');
    const pts = Array.from({ length: 3600 }, (_, i) => ({ t: new Date(from.getTime() + i * 1000).toISOString(), v: i === 100 ? 999 : 1 }));
    const b = bucketPoints(pts, from, to, 60);
    expect(b).toHaveLength(60);
    expect(b[1]!.max).toBe(999);
    expect(b[1]!.min).toBe(1);
  });
});

describe('problems first', () => {
  const base = { outOfRange: [], connectivity: 'online' } as any;
  it('orders out-of-range, offline, never, healthy', () => {
    expect(problemRank({ ...base, outOfRange: [{ metric: 'x', direction: 'high' }] })).toBe(0);
    expect(problemRank({ ...base, connectivity: 'offline' })).toBe(1);
    expect(problemRank({ ...base, connectivity: 'never' })).toBe(2);
    expect(problemRank(base)).toBe(3);
  });
});

describe('live hub batching', () => {
  it('sends at most one batch per interval, newest values per device, only for allowed sites', () => {
    vi.useFakeTimers();
    const hub = new LiveHub(1000);
    const a: any[] = [];
    const b: any[] = [];
    hub.add({ siteIds: '*', send: (e) => a.push(e) });
    hub.add({ siteIds: ['s2'], send: (e) => b.push(e) });
    hub.reading({ deviceId: 'd1', siteId: 's1', at: '1', receivedAt: '1', values: { x: 1, y: 1 } });
    hub.reading({ deviceId: 'd1', siteId: 's1', at: '2', receivedAt: '2', values: { x: 2 } });
    hub.reading({ deviceId: 'd2', siteId: 's2', at: '2', receivedAt: '2', values: { z: 5 } });
    expect(a).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    expect(a).toHaveLength(1);
    expect(a[0].items).toEqual([{ deviceId: 'd1', at: '2', values: { x: 2, y: 1 } }, { deviceId: 'd2', at: '2', values: { z: 5 } }]);
    expect(b[0].items.map((i: any) => i.deviceId)).toEqual(['d2']);
    hub.stop();
    vi.useRealTimers();
  });
});
