/** Small line icons drawn for this app. Decorative unless given a label. */
const paths: Record<string, string> = {
  overview: 'M4 5h7v6H4zM13 5h7v3h-7zM13 11h7v8h-7zM4 14h7v5H4z',
  map: 'M9 5 3.500 7v12L9 17l6 2 5.500-2V5L15 7zM9 5v12M15 7v12',
  chart: 'M4 20V4M4 20h16M8.500 16v-5M13 16V7M17.500 16v-7',
  report: 'M6 3.500h8l4 4V20.500H6zM14 3.500v4h4M9 12h6M9 16h6',
  bill: 'M5 3.500h14v17l-3.500-2-3.500 2-3.500-2-3.500 2zM9 8h6M9 12h6',
  device: 'M7 7h10v10H7zM10 3.500V7M14 3.500V7M10 17v3.500M14 17v3.500M3.500 10H7M3.500 14H7M17 10h3.500M17 14h3.500',
  calendar: 'M4.500 6h15v14h-15zM4.500 10.500h15M8.500 3.500V8M15.500 3.500V8',
  bolt: 'M13 3 5.500 13.500H12L11 21l7.500-10.500H12z',
  tick: 'M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17zM8.500 12l2.500 2.500 4.500-5',
  radar: 'M12 12l6-6M20.500 12a8.500 8.500 0 1 1-4-7.200M16 12a4 4 0 1 1-2-3.500',
  pin: 'M12 21s6.500-6 6.500-11a6.500 6.500 0 0 0-13 0c0 5 6.500 11 6.500 11zM12 12.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  people: 'M9 11.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20q0-6 6.500-6t6.500 6M15.500 5a3.500 3.500 0 0 1 0 6.500M18 14.500q3.500 1 3.500 5.500',
  book: 'M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h12M9 8h6',
  message: 'M4 5h16v11h-9l-4 4v-4H4z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 3.500v3M12 17.500v3M3.500 12h3M17.500 12h3M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2',
  shield: 'M12 3.500 5 6v5.500c0 4.500 3 7.500 7 9 4-1.500 7-4.500 7-9V6zM9 12l2 2 4-4',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20.500q0-6.500 7.500-6.500t7.500 6.500',
  phone: 'M8 3h8v18H8zM11 18h2',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.3 15.3 20 20',
  back: 'M19 12H5M11 6l-6 6 6 6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5V5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  logout: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10',
  wifi: 'M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
  lte: 'M5 20v-3M9.5 20v-6M14 20v-9M18.5 20V5',
  clock: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 7.5V12l3 2',
  chevron: 'M9.5 6l6 6-6 6',
  info: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 11v5M12 8h.01',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  refresh: 'M20 5v5h-5M4 19v-5h5M19 10a7.500 7.500 0 0 0-13.500-2.500M5 14a7.500 7.500 0 0 0 13.500 2.500',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 21h4',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 5l12 7-12 7z',
  mail: 'M3.500 6h17v12h-17zM3.500 7l8.500 6.500L20.500 7',
  lock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3',
  login: 'M10 4H5v16h5M12 8l4 4-4 4M4 12h12',
  power: 'M12 3.500V12M7 6.500a8 8 0 1 0 10 0',
  pen: 'M4 20l1-4.500L16 4.500l3.500 3.500L8.500 19zM14 6.500l3.500 3.500',
  screen: 'M3.500 5h17v11h-17zM9 20h6M12 16v4',
  terminal: 'M3.500 5h17v14h-17zM7.500 9.500l3 2.500-3 2.500M13 15h4',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  printer: 'M7 9V4h10v5M7 17H4v-7h16v7h-3M7 14h10v6H7z',
};

export function Icon({ name, size = 18, label }: { name: keyof typeof paths | string; size?: number; label?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <path d={paths[name] ?? ''} />
    </svg>
  );
}

/** State symbols: shape differs per state, so colour is never the only signal. */
export function StateSymbol({ tone, size = 14 }: { tone: 'online' | 'attention' | 'fault' | 'offline' | 'never'; size?: number }) {
  const s = size;
  switch (tone) {
    case 'online':
      return <svg width={s} height={s} viewBox="0 0 14 14" aria-hidden><circle cx="7" cy="7" r="5.5" fill="currentColor" /></svg>;
    case 'attention':
      return <svg width={s} height={s} viewBox="0 0 14 14" aria-hidden><path d="M7 1.2 13 12.4H1z" fill="currentColor" /><path d="M7 5.2v3.4M7 10.4v.2" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" /></svg>;
    case 'fault':
      return <svg width={s} height={s} viewBox="0 0 14 14" aria-hidden><rect x="1.5" y="1.5" width="11" height="11" fill="currentColor" /><path d="M4.6 4.6l4.8 4.8M9.4 4.6 4.6 9.4" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" /></svg>;
    case 'offline':
      return <svg width={s} height={s} viewBox="0 0 14 14" aria-hidden><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M3.3 10.7 10.7 3.3" stroke="currentColor" strokeWidth="1.8" /></svg>;
    default:
      return <svg width={s} height={s} viewBox="0 0 14 14" aria-hidden><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.2 2" /></svg>;
  }
}
