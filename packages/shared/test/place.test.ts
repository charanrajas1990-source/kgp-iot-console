import { describe, expect, it } from 'vitest';
import { PERMISSIONS_POLICY } from '../src/csp.ts';
import { readPlace } from '../src/place.ts';

describe('a position copied from a map', () => {
  const at = { lat: 16.5449, lng: 81.5212 };
  it.each([
    ['16.5449, 81.5212'], ['16.5449 81.5212'], ['(16.5449, 81.5212)'], ['16.5449° N, 81.5212° E'], ['geo:16.5449,81.5212'],
    ['https://www.google.com/maps/@16.5449,81.5212,17z'], ['https://maps.google.com/?q=16.5449,81.5212'], ['https://www.google.com/maps/search/?api=1&query=16.5449%2C81.5212'],
    ['https://www.openstreetmap.org/?mlat=16.5449&mlon=81.5212#map=17/16.5/81.5'],
  ])('reads %s', (text) => { expect(readPlace(text)).toEqual(at); });
  it('takes the pin of the place, not the middle of the screen', () => {
    expect(readPlace('https://www.google.com/maps/place/X/@16.1,81.1,15z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d16.5449!4d81.5212!16s')).toEqual(at);
  });
  it('keeps south and west, and about 10 cm', () => {
    expect(readPlace('16.5° S, 81.5° W')).toEqual({ lat: -16.5, lng: -81.5 });
    expect(readPlace('16.54491234, 81.52125678')).toEqual({ lat: 16.544912, lng: 81.521257 });
  });
  it.each([[''], ['Bhimavaram'], ['https://maps.app.goo.gl/AbC123'], ['16.5449'], ['95, 81'], ['16, 200'], ['1, 2, 3'], ['%E0%A4%A']])('refuses %s', (text) => { expect(readPlace(text)).toBeNull(); });
  it('lets only the console itself ask for the position', () => { expect(PERMISSIONS_POLICY).toContain('geolocation=(self)'); expect(PERMISSIONS_POLICY).toContain('camera=()'); });
});
