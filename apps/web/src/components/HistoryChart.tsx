import { useEffect, useRef } from 'react';
import { Chart, Filler, LinearScale, LineController, LineElement, PointElement, Tooltip } from 'chart.js';
import { formatNumber, TIME_ZONE, type Limit, type ReadingPoint } from '@kgp/shared';

Chart.register(LineController, LineElement, PointElement, LinearScale, Tooltip, Filler);

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const IST_MS = 330 * 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** Tick positions on whole IST hours or days, so labels read 06:00, 09:00 rather than 07:13. */
export function niceTicks(fromMs: number, toMs: number): number[] {
  const span = toMs - fromMs;
  const steps = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY];
  const step = steps.find((s) => span / s <= 8) ?? 14 * DAY;
  const first = Math.ceil((fromMs + IST_MS) / step) * step - IST_MS;
  const out: number[] = [];
  for (let t = first; t <= toMs; t += step) out.push(t);
  return out;
}

function tickFormat(spanMs: number) {
  const opts: Intl.DateTimeFormatOptions = spanMs <= 48 * 3600_000
    ? { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false }
    : spanMs <= 3 * 24 * 3600_000
      ? { timeZone: TIME_ZONE, day: '2-digit', month: 'short', hour: '2-digit', hour12: false }
      : { timeZone: TIME_ZONE, day: '2-digit', month: 'short' };
  return new Intl.DateTimeFormat('en-IN', opts);
}
const tipFormat = new Intl.DateTimeFormat('en-IN', { timeZone: TIME_ZONE, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

export function HistoryChart({ points, from, to, unit, decimals, limit, label, theme }: {
  points: ReadingPoint[]; from: string; to: string; unit: string; decimals: number; limit?: Limit; label: string; theme: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const brand = css('--brand');
    const muted = css('--muted');
    const grid = css('--grid');
    const text = css('--text');
    const span = Date.parse(to) - Date.parse(from);
    const fmt = tickFormat(span);
    const hasRange = points.some((p) => p.min !== undefined);
    // Where nothing arrived for long, the line stops: joining the ends would draw readings that never were.
    const at = points.map((p) => Date.parse(p.t));
    const steps = at.slice(1).map((x, i) => x - at[i]!).sort((a, b) => a - b);
    const long = Math.max(15 * 60_000, 6 * (steps[Math.floor(steps.length / 2)] ?? Infinity));
    const xy = (k: 'v' | 'min' | 'max') => points.flatMap((p, i) => {
      const here = { x: at[i]!, y: (k === 'v' ? p.v : p[k]) ?? null };
      return i > 0 && at[i]! - at[i - 1]! > long ? [{ x: at[i - 1]! + 1, y: null }, here] : [here];
    });
    const limitLine = (v: number) => ({
      data: [{ x: Date.parse(from), y: v }, { x: Date.parse(to), y: v }], borderColor: text, borderDash: [5, 4], borderWidth: 1.2, pointRadius: 0, fill: false, label: 'limit',
    });
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const chart = new Chart(ref.current, {
      type: 'line',
      data: {
        datasets: [
          ...(hasRange ? [
            { data: xy('max'), borderWidth: 0, pointRadius: 0, fill: '+1', backgroundColor: `${brand}22`, label: 'max' },
            { data: xy('min'), borderWidth: 0, pointRadius: 0, fill: false, label: 'min' },
          ] : []),
          { data: xy('v'), borderColor: brand, borderWidth: 2, pointRadius: points.length < 60 ? 2 : 0, pointBackgroundColor: brand, tension: 0, fill: false, label, spanGaps: false },
          ...(limit?.low !== undefined ? [limitLine(limit.low)] : []),
          ...(limit?.high !== undefined && limit.high > 0 ? [limitLine(limit.high)] : []),
        ],
      },
      options: {
        animation: reduce ? false : { duration: 250 },
        responsive: true, maintainAspectRatio: false, parsing: false, normalized: true,
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        scales: {
          x: { type: 'linear', min: Date.parse(from), max: Date.parse(to), grid: { color: grid }, border: { display: false },
            afterBuildTicks: (axis) => {
              // Keep every label at least ~56 px apart so they never overlap on a phone.
              const all = niceTicks(Date.parse(from), Date.parse(to));
              const step = Math.max(1, Math.ceil(all.length / Math.max(2, Math.floor((axis.width || 600) / 56))));
              axis.ticks = all.filter((_, i) => i % step === 0).map((value) => ({ value }));
            },
            ticks: { color: muted, autoSkip: false, maxRotation: 0, callback: (v) => fmt.format(new Date(Number(v))), font: { family: 'IBM Plex Mono', size: 12.5 } } },
          y: { grid: { color: grid }, border: { display: false }, ticks: { color: muted, precision: decimals, callback: (v) => `${formatNumber(Number(v) === 0 ? 0 : Number(v), decimals)}${unit ? ` ${unit}` : ''}`, font: { family: 'IBM Plex Mono', size: 12.5 } } },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            filter: (item) => item.dataset.label === label,
            callbacks: {
              title: (items) => `${tipFormat.format(new Date(Number(items[0]?.parsed.x)))} IST`,
              label: (item) => {
                const p = points[item.dataIndex];
                const main = `${formatNumber(Number(item.parsed.y), decimals)} ${unit}`;
                return p?.min !== undefined ? `${main} (low ${formatNumber(p.min, decimals)}, high ${formatNumber(p.max ?? 0, decimals)})` : main;
              },
            },
          },
        },
      },
    });
    return () => chart.destroy();
  }, [points, from, to, unit, decimals, limit, label, theme]);
  return <canvas ref={ref} role="img" aria-label={`${label} chart`} />;
}
