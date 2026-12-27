import { useEffect, useRef, useState } from 'react';
import { BarController, BarElement, CategoryScale, Chart, Legend, LinearScale, LineController, LineElement, PointElement, Tooltip } from 'chart.js';
import { formatNumber, istDayKey, type DailySeries } from '@kgp/shared';
import { t } from '../lib/strings.ts';

Chart.register(BarController, BarElement, CategoryScale, LineController, LineElement, PointElement, LinearScale, Tooltip, Legend);

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const dayFmt = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });
/** Today is still running, so it is marked: a part day must not read as a drop. */
export const dayLabel = (d: string) => dayFmt.format(new Date(`${d}T00:00:00Z`)) + (d === istDayKey(new Date()) ? ` ${t('todaySoFar')}` : '');
/** Line styles as well as colours, so series can be told apart without colour. */
const DASHES = [[], [6, 4], [2, 3], [10, 3, 2, 3], [1, 0]];
const POINTS = ['circle', 'rect', 'triangle', 'rectRot', 'crossRot'] as const;

/**
 * One line (or stacked bar) per series, one point per IST day. Missing days are gaps, never zero.
 * A table with the same numbers can be opened under the chart.
 */
export function DailyChart({ data, decimals, kind = 'line', title, theme }: { data: DailySeries; decimals: number; kind?: 'line' | 'bar'; title: string; theme: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [table, setTable] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const muted = css('--muted'); const grid = css('--grid');
    const colors = [1, 2, 3, 4, 5].map((i) => css(`--series-${i}`));
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const unit = data.unit ? ` ${data.unit}` : '';
    const chart = new Chart(ref.current, {
      type: kind,
      data: {
        labels: data.days.map(dayLabel),
        datasets: data.series.map((s, i) => ({
          label: s.label, data: s.values, backgroundColor: colors[i % 5],
          // Stacked parts are set apart by a line of the panel's own colour.
          ...(kind === 'bar' ? { borderColor: css('--surface'), borderWidth: { top: 2 }, borderRadius: 3, maxBarThickness: 22 } : { borderColor: colors[i % 5], borderWidth: 2 }),
          borderDash: DASHES[i % 5], pointStyle: POINTS[i % 5], pointRadius: data.days.length <= 31 ? 3 : 0, spanGaps: false, tension: 0,
          ...(kind === 'bar' ? { stack: s.key === 'solar' ? 'gen' : 'use' } : {}),
        })),
      },
      options: {
        animation: reduce ? false : { duration: 250 }, responsive: true, maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: { stacked: kind === 'bar', grid: { display: false }, ticks: { color: muted, maxRotation: 0, autoSkip: true, autoSkipPadding: 14, font: { family: css('--font-mono'), size: 12.5 } } },
          y: { stacked: kind === 'bar', beginAtZero: kind === 'bar', grid: { color: grid }, border: { display: false }, ticks: { color: muted, callback: (v) => `${formatNumber(Number(v), decimals)}${unit}`, font: { family: css('--font-mono'), size: 12.5 } } },
        },
        plugins: {
          legend: { position: 'bottom', labels: { color: css('--text'), usePointStyle: true, boxWidth: 10, font: { family: css('--font'), size: 14.5 } } },
          tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.raw === null ? '—' : `${formatNumber(Number(c.raw), decimals)}${unit}`}` } },
        },
      },
    });
    return () => chart.destroy();
  }, [data, decimals, kind, theme]);

  return (
    <div>
      <div className="chart-box" style={{ height: 280 }}>
        <canvas ref={ref} role="img" aria-label={`${title}. ${data.series.map((s) => s.label).join(', ')}. ${t('analyticsTable')} below.`} />
      </div>
      <details className="chart-table" open={table} onToggle={(e) => setTable((e.target as HTMLDetailsElement).open)}>
        <summary>{t('analyticsTable')}</summary>
        {table && (
          <div className="table-scroll">
            <table className="dtable compact">
              <caption className="sr-only">{title}</caption>
              <thead><tr><th scope="col">{t('colDay')}</th>{data.series.map((s) => <th scope="col" key={s.key} className="num">{s.label}{data.unit ? ` (${data.unit})` : ''}</th>)}</tr></thead>
              <tbody>
                {data.days.map((d, i) => (
                  <tr key={d}><th scope="row">{dayLabel(d)}</th>{data.series.map((s) => <td key={s.key} className="num">{s.values[i] === null ? '—' : formatNumber(s.values[i]!, decimals)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  );
}
