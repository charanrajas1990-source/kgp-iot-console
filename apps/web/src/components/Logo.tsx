import { useOrg } from '../lib/org.ts';
import { BLUE, LOGO_BLUE, LOGO_BOX, LOGO_NAVY, NAVY } from './logo-paths.mjs';

/** The client's logo mark. `onDark`: for the blue header, where the navy parts turn white. */
export function LogoMark({ size = 32, onDark = false }: { size?: number; onDark?: boolean }) {
  const { logo } = useOrg();
  if (logo) return <img className="org-logo" src={logo} width={size} height={size} alt="" />;
  return (
    <svg className="logo-mark" width={size} height={size} viewBox={LOGO_BOX} aria-hidden>
      <path d={LOGO_NAVY} fill={onDark ? '#FFFFFF' : `var(--logo-navy, ${NAVY})`} />
      <path d={LOGO_BLUE} fill={onDark ? '#7FB0FF' : BLUE} />
    </svg>
  );
}
