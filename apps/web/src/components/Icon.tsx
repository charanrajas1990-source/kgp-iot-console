/** Small line icons drawn for this app. Decorative unless given a label. */
const paths: Record<string, string> = {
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
  diagram: 'M4 4v16M4 8h6M4 16h6M10 8h10M10 16h10',
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
  download: 'M12 4v12M7 11l5 5 5-5M5 20h14',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 21h4',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 5l12 7-12 7z',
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
