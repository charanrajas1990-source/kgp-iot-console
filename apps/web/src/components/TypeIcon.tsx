import type { CSSProperties } from 'react';

/**
 * One line icon per device type (the `icon` name in each type profile), so devices are recognised at
 * a glance. Each has its own hue as well (scope UI-03). The colour is only a help: the type is always written too.
 */
const TYPE_PATHS: Record<string, string> = {
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V17h5v-1.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z',
  meter: 'M5 3h14v18H5zM8 7h8v5H8zM8 16h3M14 16h2',
  tank: 'M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3v12c0 1.7-3.1 3-7 3s-7-1.3-7-3zM5 12c0 1.7 3.1 3 7 3s7-1.3 7-3',
  cog: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1',
  traffic: 'M8 2.5h8v19H8zM12 7h.01M12 12h.01M12 17h.01',
  parking: 'M5 3h14v18H5zM10 16.5V7.5h3a2.5 2.5 0 0 1 0 5h-3',
  droplet: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  droplets: 'M8 4s4 4.3 4 7.3a4 4 0 0 1-8 0C4 8.3 8 4 8 4zM16.5 10s3.5 3.7 3.5 6.3a3.5 3.5 0 0 1-7 0c0-2.6 3.5-6.3 3.5-6.3z',
  wind: 'M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7',
  lungs: 'M3 7h8M3 12h12M3 17h6M15 7h.01M18.5 9.5h.01M19 14h.01M14 17h.01M18 18h.01',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8',
  leaf: 'M5 19C5 10 11 4 20 4c0 9-6 15-15 15zM5 19l8-8',
  gas: 'M8 21h8M9 21V9a3 3 0 0 1 6 0v12M12 3v3M7 13h2M15 13h2',
  valve: 'M3 10h4v6H3zM17 10h4v6h-4zM7 13h10M12 13V7M8 5h8',
  ev: 'M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h14M15 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-2-2M10 7l-2 4h4l-2 4',
  factory: 'M3 21V10l5 3v-3l5 3v-3l5 3V4h3v17zM7 17h2M12 17h2M17 17h2',
  sprout: 'M12 21v-9M12 12c0-4-3-6-7-6 0 4 3 6 7 6zM12 10c0-3.5 2.5-6 7-6 0 3.5-2.5 6-7 6z',
  navigation: 'M12 2.5l7 19-7-4-7 4z',
  building: 'M5 21V3h10v18M15 9h4v12M3 21h18M8 7h4M8 11h4M8 15h4',
  camera: 'M3 8h12v8H3zM15 11l6-3v8l-6-3',
  truck: 'M2 6h12v10H2zM14 10h4l3 3v3h-7M6 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  home: 'M3 11l9-8 9 8M5 9.5V21h14V9.5M10 21v-6h4v6',
  siren: 'M7 18v-6a5 5 0 0 1 10 0v6M4 18h16v3H4zM12 3v2M4.2 6.2l1.4 1.4M19.8 6.2l-1.4 1.4',
  flame: 'M12 21a6 6 0 0 0 6-6c0-4-3-6-4-10-2 2-3 4-3 6-1-1-2-2-2-3-2 2-3 4-3 7a6 6 0 0 0 6 6z',
  'cloud-sun': 'M7 18.5h9.5a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6-.6A3.9 3.9 0 0 0 7 18.5zM15.5 6.5a3 3 0 0 1 4 3.4M17 2.8v1.4M21.4 6.2l-1 .9',
  toolbox: 'M3 8h18v12H3zM8 8V5h8v3M3 13h18M10 13v2h4v-2',
  faucet: 'M4 10h10a3 3 0 0 1 3 3v2M4 7v6M14 10V6M10 6h8M17 18.5v.01M17 21v.01',
  generator: 'M3 7h18v12H3zM7 19v2M17 19v2M7 11h4v4H7zM14 11h4M14 15h4',
};

const ICONS = Object.keys(TYPE_PATHS);
/** A hue per icon, spread so that neighbours in the list differ clearly. */
const hueOf = (name: string | undefined) => (Math.max(0, ICONS.indexOf(name ?? '')) * 137.5) % 360;

export function TypeIcon({ name, size = 22 }: { name: string | undefined; size?: number }) {
  return (
    <svg className="type-icon" style={{ '--type-hue': hueOf(name) } as CSSProperties} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={(name && TYPE_PATHS[name]) || 'M4 4h16v16H4z'} />
    </svg>
  );
}
