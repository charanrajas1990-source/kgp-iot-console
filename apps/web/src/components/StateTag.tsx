import { StateSymbol } from './Icon.tsx';
import { stateWord, type Shown } from '../lib/device.ts';
import { useOffline } from '../lib/offline.ts';
import { t } from '../lib/strings.ts';

export function StateTag({ s }: { s: Pick<Shown, 'tone' | 'conn' | 'breach' | 'alert'> }) {
  // Offline, nobody can know the state now: say it is the last known one.
  const { offline } = useOffline();
  const cls = s.tone === 'never' ? 'state-never' : s.tone === 'offline' ? 'state-offline' : `state-${s.tone}`;
  return (
    <span className={`state ${cls}`}>
      <StateSymbol tone={s.tone} />
      {offline ? t('lastKnownState', { state: stateWord(s) }) : stateWord(s)}
    </span>
  );
}
