import { useOrg } from '../lib/org.ts';

/** The client's mark from the reference file (rounded square, K stroke, dot), redrawn and recoloured. */
export function LogoMark({ size = 32, inverse = false }: { size?: number; inverse?: boolean }) {
  const { logo } = useOrg();
  if (logo) return <img className="org-logo" src={logo} width={size} height={size} alt="" />;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="7" fill={inverse ? '#FFFFFF' : 'var(--brand)'} />
      <path d="M11 9v14M11 16.5 19.5 9M13.8 14.2 20 23" fill="none" stroke={inverse ? '#0B5C5A' : 'var(--brand-ink)'} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="24.4" cy="8.2" r="2" fill={inverse ? '#0B5C5A' : 'var(--brand-ink)'} />
    </svg>
  );
}
