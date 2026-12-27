import type { ReactNode } from 'react';
import { Picture } from './Picture.tsx';

/** A row of summary figures, each with its picture and name. */
export function StatRow({ items, label }: { items: { picture: string; label: string; value: ReactNode }[]; label: string }) {
  return (
    <dl className="stat-row" aria-label={label}>
      {items.map((i) => <div key={i.label}><Picture of={i.picture} size={36} /><dt>{i.label}</dt><dd className="num">{i.value}</dd></div>)}
    </dl>
  );
}
