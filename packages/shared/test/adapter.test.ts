import { describe, expect, it } from 'vitest';
import { getType, parseDeviceTime, parseTelemetry, slugFromName, validateValues } from '../src/index.ts';

const now = new Date('2026-12-26T08:00:00Z');

describe('parseTelemetry', () => {
  it('parses the default format and takes the device id from the topic', () => {
    const r = parseTelemetry('devices/borewell-motor-01/telemetry', '{"device":"SOMETHING-ELSE","values":{"rpm":1440,"vibration":1.2}}', now);
    expect(r).toEqual({ ok: true, slug: 'borewell-motor-01', values: { rpm: 1440, vibration: 1.2 }, deviceName: 'SOMETHING-ELSE' });
  });

  it('accepts bytes as well as text', () => {
    const r = parseTelemetry('devices/a/telemetry', new TextEncoder().encode('{"values":{"x":1}}'), now);
    expect(r.ok).toBe(true);
  });

  it.each([
    ['devices/a/status', '{"values":{}}', 'Topic is not devices/{id}/telemetry'],
    ['devices/a/b/telemetry', '{"values":{}}', 'Topic is not devices/{id}/telemetry'],
    ['devices/UPPER/telemetry', '{"values":{}}', 'Device id in topic has characters that are not allowed'],
    ['devices/a/telemetry', 'not json', 'Message is not valid JSON'],
    ['devices/a/telemetry', '[1,2]', 'Message is not a JSON object'],
    ['devices/a/telemetry', '{"device":"X"}', 'Message has no "values" object'],
    ['devices/a/telemetry', '{"values":[1]}', 'Message has no "values" object'],
  ])('rejects %s %s', (topic, body, reason) => {
    const r = parseTelemetry(topic, body, now);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toBe(reason);
  });

  it('rejects messages over 8 KB', () => {
    const big = JSON.stringify({ values: { x: 'a'.repeat(9000) } });
    const r = parseTelemetry('devices/a/telemetry', big, now);
    expect(r.ok === false && r.reason).toMatch(/larger than/);
  });

  it('reads device time in seconds, milliseconds or ISO, and ignores absurd clocks', () => {
    expect(parseDeviceTime(1798272000, now)).toBe('2026-12-26T08:00:00.000Z');
    expect(parseDeviceTime(1798272000000, now)).toBe('2026-12-26T08:00:00.000Z');
    expect(parseDeviceTime('2026-12-26T07:59:00Z', now)).toBe('2026-12-26T07:59:00.000Z');
    expect(parseDeviceTime(0, now)).toBeUndefined(); // 1970: device has no clock
    expect(parseDeviceTime('yesterday', now)).toBeUndefined();
    const r = parseTelemetry('devices/a/telemetry', '{"values":{"x":1},"ts":1798272000,"msgId":7}', now);
    expect(r.ok && r.deviceTime).toBe('2026-12-26T08:00:00.000Z');
    expect(r.ok && r.messageId).toBe('7');
  });
});

describe('validateValues', () => {
  const motor = getType('motor')!;
  const tank = getType('tank')!;

  it('keeps valid numbers, records unknown fields and wrong types without dropping silently', () => {
    const r = validateValues(motor, { rpm: 1440, vibration: '1.2', colour: 'blue', temp: Number.NaN });
    expect(r.accepted).toEqual({ rpm: 1440 });
    expect(r.unknown).toEqual({ colour: 'blue' });
    expect(r.rejected.map((x) => x.key).sort()).toEqual(['temp', 'vibration']);
  });

  it('accepts text metrics and turns numbers and booleans into text', () => {
    expect(validateValues(tank, { pump: 'Running' }).accepted).toEqual({ pump: 'Running' });
    expect(validateValues(tank, { pump: true }).accepted).toEqual({ pump: 'ON' });
    expect(validateValues(tank, { pump: 3 }).accepted).toEqual({ pump: '3' });
    expect(validateValues(tank, { pump: 'x'.repeat(65) }).rejected).toHaveLength(1);
    expect(validateValues(tank, { pump: null }).rejected[0]!.reason).toMatch(/null/);
  });
});

describe('slugFromName', () => {
  it('matches the generator used in the reference firmware', () => {
    expect(slugFromName('BOREWELL-MOTOR-01')).toBe('borewell-motor-01');
    expect(slugFromName('  Main JN / Traffic Signal ')).toBe('main-jn-traffic-signal');
  });
});
