/**
 * A small set of reusable SVG instruments. Every one also shows the number and unit as text, and
 * marks the normal range when the device type has one. Colour follows device state only.
 */
import { formatNumber, getMetric, type DeviceTypeDef, type Limit, type MetricDef } from '@kgp/shared';
import { rangeText, type Tone } from '../../lib/device.ts';
import { t } from '../../lib/strings.ts';

const toneColor: Record<Tone, string> = {
  online: 'var(--normal)', attention: 'var(--attention)', fault: 'var(--fault)', offline: 'var(--offline)', never: 'var(--offline)',
};

interface Props {
  type: DeviceTypeDef;
  metric: MetricDef;
  value: number | string | undefined;
  values: Record<string, number | string>;
  tone: Tone;
  history?: number[];
}

function scaleOf(m: MetricDef, value: number | undefined): [number, number] {
  if (m.scale) return m.scale;
  const v = value ?? 0;
  return [Math.min(0, v), Math.max(1, Math.ceil((v * 1.5) / 10) * 10)];
}

function limitFor(type: DeviceTypeDef, key: string): Limit | undefined {
  return type.limit?.metric === key ? type.limit : undefined;
}

function Caption({ type, metric, value, label }: { type: DeviceTypeDef; metric: MetricDef; value: number | string | undefined; label?: string }) {
  const text = value === undefined ? t('noValue') : typeof value === 'number' ? formatNumber(value, metric.decimals) : String(value);
  const range = rangeText(type, metric.key);
  return (
    <div className="instrument-caption">
      <div className="reading-big num">{text}{metric.unit && value !== undefined && typeof value === 'number' && <span className="unit">{metric.unit}</span>}</div>
      <div className="label">{label ?? metric.label}</div>
      {range && <div className="range">{t('normalRange', { range })}</div>}
    </div>
  );
}

/** Tank level or dustbin fill: a vessel that fills, with the limit line marked. */
export function LevelGauge({ type, metric, value, tone }: Props) {
  const v = typeof value === 'number' ? value : undefined;
  const [lo, hi] = scaleOf(metric, v);
  const frac = v === undefined ? 0 : Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  const lim = limitFor(type, metric.key);
  const limVal = lim?.low ?? lim?.high;
  const limY = limVal !== undefined ? 150 - ((limVal - lo) / (hi - lo)) * 140 : undefined;
  const isBin = type.key === 'dustbin';
  return (
    <div className="instrument">
      <svg width="140" height="170" viewBox="0 0 140 170" role="img" aria-label={`${metric.label} ${v ?? t('noValue')}${metric.unit}`}>
        {isBin
          ? <path d="M30 18h80l-8 134H38z" fill="var(--surface-2)" stroke="var(--line-strong)" strokeWidth="2" />
          : <rect x="30" y="10" width="80" height="140" rx="6" fill="var(--surface-2)" stroke="var(--line-strong)" strokeWidth="2" />}
        <clipPath id={`clip-${metric.key}`}>
          {isBin ? <path d="M31 19h78l-8 132H39z" /> : <rect x="31" y="11" width="78" height="138" rx="5" />}
        </clipPath>
        <rect x="30" y={150 - frac * 140} width="80" height={frac * 140 + 2} fill={toneColor[tone]} opacity="0.85" clipPath={`url(#clip-${metric.key})`} className="fill-anim" />
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1="112" x2="120" y1={150 - f * 140} y2={150 - f * 140} stroke="var(--muted)" strokeWidth="1.5" />
        ))}
        {limY !== undefined && (
          <g>
            <line x1="22" x2="118" y1={limY} y2={limY} stroke="var(--text)" strokeWidth="1.5" strokeDasharray="5 3" />
            <text x="124" y={limY + 4} fontSize="11" fill="var(--muted)" fontFamily="var(--font-mono)">{formatNumber(limVal!, metric.decimals)}</text>
          </g>
        )}
      </svg>
      <Caption type={type} metric={metric} value={value} />
    </div>
  );
}

/** Motor, generator, machine: a dial with the safe band marked. */
export function Dial({ type, metric, value, tone }: Props) {
  const v = typeof value === 'number' ? value : undefined;
  const [lo, hi] = scaleOf(metric, v);
  const start = -225;
  const sweep = 270;
  const ang = (x: number) => start + (Math.min(hi, Math.max(lo, x)) - lo) / (hi - lo) * sweep;
  const pt = (a: number, r: number) => [100 + r * Math.cos((a * Math.PI) / 180), 100 + r * Math.sin((a * Math.PI) / 180)] as const;
  const arc = (a0: number, a1: number, r: number) => {
    const [x0, y0] = pt(a0, r);
    const [x1, y1] = pt(a1, r);
    return `M${x0} ${y0} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1} ${y1}`;
  };
  const lim = limitFor(type, metric.key);
  const safeLo = lim?.low ?? lo;
  const safeHi = lim?.high ?? hi;
  const ticks = Array.from({ length: 11 }, (_, i) => lo + ((hi - lo) * i) / 10);
  return (
    <div className="instrument">
      <svg width="200" height="170" viewBox="0 0 200 175" role="img" aria-label={`${metric.label} ${v ?? t('noValue')} ${metric.unit}`}>
        <path d={arc(start, start + sweep, 80)} fill="none" stroke="var(--surface-2)" strokeWidth="14" />
        {lim && <path d={arc(ang(safeLo), ang(safeHi), 80)} fill="none" stroke="var(--normal)" strokeOpacity="0.35" strokeWidth="14" />}
        {ticks.map((x, i) => {
          const [ax, ay] = pt(ang(x), 66);
          const [bx, by] = pt(ang(x), i % 5 === 0 ? 56 : 61);
          return <line key={i} x1={ax} y1={ay} x2={bx} y2={by} stroke="var(--muted)" strokeWidth={i % 5 === 0 ? 2 : 1} />;
        })}
        {[0, 5, 10].map((i) => {
          const [x, y] = pt(ang(ticks[i]!), 44);
          return <text key={i} x={x} y={y + 4} textAnchor="middle" fontSize="11" fill="var(--muted)" fontFamily="var(--font-mono)">{formatNumber(ticks[i]!, 0)}</text>;
        })}
        {v !== undefined && (() => {
          const [nx, ny] = pt(ang(v), 74);
          return <g className="needle"><line x1="100" y1="100" x2={nx} y2={ny} stroke={toneColor[tone]} strokeWidth="3.5" strokeLinecap="round" /><circle cx="100" cy="100" r="6" fill="var(--text)" /></g>;
        })()}
        <text x="100" y="160" textAnchor="middle" fontSize="12" fill="var(--muted)" fontFamily="var(--font-mono)">{metric.unit}</text>
      </svg>
      <Caption type={type} metric={metric} value={value} />
    </div>
  );
}

const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Wind: a compass showing direction, with speed in text. */
export function Compass({ type, metric, value, values, tone }: Props) {
  const dir = String(values.windDirection ?? '');
  const idx = DIRS.indexOf(dir.toUpperCase());
  const deg = idx >= 0 ? idx * 45 : null;
  return (
    <div className="instrument">
      <svg width="170" height="170" viewBox="0 0 170 170" role="img" aria-label={`Wind from ${dir || 'unknown'}`}>
        <circle cx="85" cy="85" r="70" fill="var(--surface-2)" stroke="var(--line-strong)" strokeWidth="2" />
        {DIRS.map((d, i) => {
          const a = ((i * 45 - 90) * Math.PI) / 180;
          return <text key={d} x={85 + 56 * Math.cos(a)} y={85 + 56 * Math.sin(a) + 4} textAnchor="middle" fontSize={i % 2 ? 10 : 13} fontWeight={i % 2 ? 400 : 600} fill={i % 2 ? 'var(--muted)' : 'var(--text)'} fontFamily="var(--font-display)">{d}</text>;
        })}
        {deg !== null && (
          <g transform={`rotate(${deg} 85 85)`} className="needle">
            <path d="M85 30 L94 85 L85 78 L76 85 Z" fill={toneColor[tone]} />
            <path d="M85 140 L94 85 L85 92 L76 85 Z" fill="var(--line-strong)" />
          </g>
        )}
        <circle cx="85" cy="85" r="4" fill="var(--text)" />
      </svg>
      <Caption type={type} metric={metric} value={value} />
      <div className="muted" style={{ fontSize: 14.5 }}>{getMetric(type, 'windDirection')?.label}: <b style={{ color: 'var(--text)' }}>{dir || t('noValue')}</b></div>
    </div>
  );
}

/** Traffic signal: its current light, with the word beside it. */
export function SignalHead({ type, metric, value, values }: Props) {
  const phase = String(values.phase ?? '').toLowerCase();
  const lamp = (name: string, color: string, y: number) => {
    const on = phase.startsWith(name);
    return <g key={name}><circle cx="45" cy={y} r="17" fill={on ? color : 'var(--surface-2)'} stroke="var(--line-strong)" strokeWidth="2" />{on && <circle cx="45" cy={y} r="6" fill="var(--surface)" opacity="0.35" />}</g>;
  };
  return (
    <div className="instrument">
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        <svg width="90" height="150" viewBox="0 0 90 150" role="img" aria-label={`Signal showing ${values.phase ?? 'unknown'}`}>
          <rect x="15" y="5" width="60" height="140" rx="12" fill="var(--text)" opacity="0.9" />
          {lamp('red', '#D8483B', 33)}{lamp('yellow', '#E7A92E', 75)}{lamp('green', '#3FA45F', 117)}
        </svg>
        <div>
          <div className="eyebrow">{getMetric(type, 'phase')?.label}</div>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 32, fontWeight: 600 }}>{String(values.phase ?? t('noValue'))}</div>
        </div>
      </div>
      <Caption type={type} metric={metric} value={value} />
    </div>
  );
}

/** Parking: a grid of slots; for large car parks one cell stands for several slots. */
export function SlotGrid({ type, metric, value, values, tone }: Props) {
  const total = Math.max(0, Number(values.total) || 0);
  const occupied = Math.max(0, Math.min(total, Number(values.occupied) || 0));
  const cells = Math.min(total, 100);
  const per = cells ? total / cells : 1;
  const filled = Math.round(occupied / per);
  const cols = 10;
  return (
    <div className="instrument">
      <svg width="220" height={Math.ceil(cells / cols) * 20 + 4} viewBox={`0 0 220 ${Math.ceil(cells / cols) * 20 + 4}`} role="img" aria-label={`${occupied} of ${total} slots occupied`}>
        {Array.from({ length: cells }, (_, i) => (
          <rect key={i} x={(i % cols) * 22 + 1} y={Math.floor(i / cols) * 20 + 1} width="19" height="16" rx="2"
            fill={i < filled ? toneColor[tone] : 'var(--surface-2)'} stroke="var(--line-strong)" strokeWidth="1" opacity={i < filled ? 0.85 : 1} />
        ))}
      </svg>
      {per > 1 && <div className="muted" style={{ fontSize: 14 }}>One square = {formatNumber(per, per % 1 ? 1 : 0)} slots</div>}
      <div className="muted num" style={{ fontSize: 15.5 }}><b style={{ color: 'var(--text)' }}>{formatNumber(occupied)}</b> occupied · <b style={{ color: 'var(--text)' }}>{formatNumber(total - occupied)}</b> free · {formatNumber(total)} slots</div>
      <Caption type={type} metric={metric} value={value} />
    </div>
  );
}

/** Everything else: a strong number with a small trend line and the normal range band. */
export function ValueTrend({ type, metric, value, tone, history }: Props) {
  const pts = (history ?? []).filter((x) => Number.isFinite(x));
  const lim = limitFor(type, metric.key);
  let spark = null;
  if (pts.length > 1) {
    const all = [...pts, ...(lim?.low !== undefined ? [lim.low] : []), ...(lim?.high !== undefined ? [lim.high] : [])];
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    const span = hi - lo || 1;
    const y = (v: number) => 50 - ((v - lo) / span) * 44;
    const d = pts.map((v, i) => `${i ? 'L' : 'M'}${(i / (pts.length - 1)) * 240} ${y(v)}`).join(' ');
    const bandTop = lim?.high !== undefined ? y(lim.high) : 3;
    const bandBottom = lim?.low !== undefined ? y(lim.low) : 53;
    spark = (
      <svg width="240" height="56" viewBox="0 0 240 56" aria-hidden>
        {lim && <rect x="0" y={Math.min(bandTop, bandBottom)} width="240" height={Math.abs(bandBottom - bandTop)} fill="var(--normal)" opacity="0.1" />}
        <path d={d} fill="none" stroke={toneColor[tone]} strokeWidth="2" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <div className="instrument">
      <Caption type={type} metric={metric} value={value} />
      {spark}
    </div>
  );
}

export function Instrument(props: Props) {
  const kind = props.metric.key === props.type.primary ? props.type.instrument : props.type.instrument === 'level' ? 'level' : 'dial';
  switch (kind) {
    case 'level': return <LevelGauge {...props} />;
    case 'dial': return props.metric.scale ? <Dial {...props} /> : <ValueTrend {...props} />;
    case 'compass': return <Compass {...props} />;
    case 'signal': return <SignalHead {...props} />;
    case 'slots': return <SlotGrid {...props} />;
    default: return <ValueTrend {...props} />;
  }
}
