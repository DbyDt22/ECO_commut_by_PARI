// Small single-series charts in plain SVG (no chart library).
// Specs: columns <= 24px wide with a 4px rounded data-end and a square
// baseline; a 2px line with a 10% area wash and a ringed end-dot;
// hairline solid gridlines; clean round y-ticks; text in text inks (never
// the series colour). Hover: per-column tooltips (the whole column band is
// the hit target) and a crosshair on the line chart. Every chart can flip
// to a table view, so no value is only reachable by hovering.
// One series per chart, so no legend: the card title names the measure.
import { useEffect, useRef, useState, type ReactNode } from 'react';

// Validated with the dataviz palette checker against the white surface:
// lightness band, chroma floor and >= 3:1 contrast all pass.
export const SERIES_COLOR = '#0a8a6a';

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver((entries) => setWidth(Math.floor(entries[0].contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

// 0..max on clean steps (1, 2, 2.5, 5 x 10^n), three to five ticks.
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power;
  const cleanStep = max < 4 ? 1 : step;
  const ticks: number[] = [];
  for (let t = 0; t <= max + cleanStep * 0.001; t += cleanStep) ticks.push(Math.round(t * 1000) / 1000);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + cleanStep);
  return ticks;
}

const compact = (v: number) =>
  Math.abs(v) >= 10_000 ? new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(v) : v.toLocaleString('en-US');

function everyNth(count: number, maxLabels: number): number {
  return Math.max(1, Math.ceil(count / maxLabels));
}

type ChartCardProps = {
  title: string;
  value?: ReactNode; // headline number shown beside the title
  sub?: ReactNode;
  table: { header: [string, string]; rows: [string, string][] };
  children: ReactNode;
};

export function ChartCard({ title, value, sub, table, children }: ChartCardProps) {
  const [asTable, setAsTable] = useState(false);
  return (
    <div className="card chart-card">
      <div className="chart-head">
        <div>
          <div className="chart-title">{title}</div>
          {sub ? <div className="card-sub">{sub}</div> : null}
        </div>
        <div className="chart-head-right">
          {value !== undefined ? <div className="chart-value mono">{value}</div> : null}
          <button className="link-btn" onClick={() => setAsTable((v) => !v)}>
            {asTable ? 'Chart' : 'Table'}
          </button>
        </div>
      </div>
      {asTable ? (
        <div className="table-wrap chart-table">
          <table>
            <thead>
              <tr>
                <th>{table.header[0]}</th>
                <th style={{ textAlign: 'right' }}>{table.header[1]}</th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(([a, b], i) => (
                <tr key={i}>
                  <td>{a}</td>
                  <td className="mono" style={{ textAlign: 'right' }}>
                    {b}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        children
      )}
    </div>
  );
}

// --- columns (counts per hour / day) ------------------------------------------

type ColumnChartProps = {
  labels: string[];
  values: number[];
  axisLabel: (label: string, index: number) => string;
  tooltipLabel: (label: string) => string;
  unit: string; // e.g. "sign-ins"
  height?: number;
};

export function ColumnChart({ labels, values, axisLabel, tooltipLabel, unit, height = 150 }: ColumnChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const left = 34;
  const right = 6;
  const top = 10;
  const bottom = 22;
  const plotW = Math.max(0, width - left - right);
  const plotH = height - top - bottom;
  const ticks = niceTicks(Math.max(...values, 0));
  const max = ticks[ticks.length - 1] || 1;
  const band = values.length ? plotW / values.length : 0;
  const barW = Math.max(2, Math.min(24, band - 2));
  const y = (v: number) => top + plotH - (v / max) * plotH;
  const labelStep = everyNth(labels.length, Math.max(2, Math.floor(plotW / 56)));

  return (
    <div ref={ref} className="chart" style={{ height }}>
      {width > 0 ? (
        <svg width={width} height={height} role="img" aria-label={`${unit} per period`}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} className="chart-gridline" />
              <text x={left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="chart-tick">
                {compact(t)}
              </text>
            </g>
          ))}
          {values.map((v, i) => {
            const x = left + i * band + (band - barW) / 2;
            const h = (v / max) * plotH;
            const r = Math.min(4, barW / 2, h);
            const baseY = top + plotH;
            return (
              <g key={i}>
                {h > 0 ? (
                  <path
                    d={`M${x},${baseY} V${baseY - h + r} Q${x},${baseY - h} ${x + r},${baseY - h} H${x + barW - r} Q${x + barW},${baseY - h} ${x + barW},${baseY - h + r} V${baseY} Z`}
                    fill={SERIES_COLOR}
                    opacity={hover === null || hover === i ? 1 : 0.45}
                  />
                ) : null}
                {i % labelStep === 0 ? (
                  <text x={left + i * band + band / 2} y={height - 6} textAnchor="middle" className="chart-tick">
                    {axisLabel(labels[i], i)}
                  </text>
                ) : null}
                {/* hit target: the whole band, taller than the mark */}
                <rect
                  x={left + i * band}
                  y={top}
                  width={band}
                  height={plotH}
                  fill="transparent"
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                />
              </g>
            );
          })}
        </svg>
      ) : null}
      {hover !== null && width > 0 ? (
        <div
          className="chart-tooltip"
          style={{
            left: Math.min(Math.max(left + hover * band + band / 2, 70), width - 70),
            top: Math.max(0, y(values[hover]) - 46),
          }}
        >
          <div className="chart-tooltip-label">{tooltipLabel(labels[hover])}</div>
          <div>
            <span className="chart-key" />
            <b>{values[hover].toLocaleString('en-US')}</b> {unit}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// --- line (value over time) --------------------------------------------------------

type LineChartProps = {
  points: { at: string; value: number }[];
  format: (value: number) => string;
  height?: number;
};

export function LineChart({ points, format, height = 170 }: LineChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const left = 58;
  const right = 12;
  const top = 12;
  const bottom = 22;
  const plotW = Math.max(0, width - left - right);
  const plotH = height - top - bottom;

  const times = points.map((p) => new Date(p.at).getTime());
  const t0 = Math.min(...times);
  const t1 = Math.max(...times);
  const minV = Math.min(...points.map((p) => p.value));
  const maxV = Math.max(...points.map((p) => p.value));
  const pad = (maxV - minV) * 0.15 || maxV * 0.05 || 1;
  const lo = Math.max(0, minV - pad);
  const hi = maxV + pad;
  const x = (t: number) => left + (t1 === t0 ? plotW / 2 : ((t - t0) / (t1 - t0)) * plotW);
  const y = (v: number) => top + plotH - ((v - lo) / (hi - lo)) * plotH;
  const ticks = [lo, (lo + hi) / 2, hi];

  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(times[i]).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = points.length > 1 ? `${line} L${x(t1)},${top + plotH} L${x(t0)},${top + plotH} Z` : '';
  const last = points.length - 1;
  const dayLabel = (t: number) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });

  function onMove(event: React.MouseEvent<SVGRectElement>) {
    const box = (event.target as SVGRectElement).getBoundingClientRect();
    const px = event.clientX - box.left + left;
    let best = 0;
    for (let i = 1; i < points.length; i += 1) if (Math.abs(x(times[i]) - px) < Math.abs(x(times[best]) - px)) best = i;
    setHover(best);
  }

  return (
    <div ref={ref} className="chart" style={{ height }}>
      {width > 0 && points.length > 0 ? (
        <svg width={width} height={height} role="img" aria-label="Value over time">
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} className="chart-gridline" />
              <text x={left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="chart-tick">
                {format(t)}
              </text>
            </g>
          ))}
          <text x={left} y={height - 6} className="chart-tick">
            {dayLabel(t0)}
          </text>
          {t1 !== t0 ? (
            <text x={width - right} y={height - 6} textAnchor="end" className="chart-tick">
              {dayLabel(t1)}
            </text>
          ) : null}
          {area ? <path d={area} fill={SERIES_COLOR} opacity={0.1} /> : null}
          <path d={line} fill="none" stroke={SERIES_COLOR} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {hover !== null ? <line x1={x(times[hover])} x2={x(times[hover])} y1={top} y2={top + plotH} className="chart-crosshair" /> : null}
          <circle
            cx={x(times[hover ?? last])}
            cy={y(points[hover ?? last].value)}
            r={4}
            fill={SERIES_COLOR}
            stroke="#fff"
            strokeWidth={2}
          />
          <rect x={left} y={top} width={plotW} height={plotH} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
        </svg>
      ) : null}
      {hover !== null && width > 0 ? (
        <div
          className="chart-tooltip"
          style={{ left: Math.min(Math.max(x(times[hover]), 80), width - 80), top: Math.max(0, y(points[hover].value) - 50) }}
        >
          <div className="chart-tooltip-label">
            {new Date(times[hover]).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
          </div>
          <div>
            <span className="chart-key line" />
            <b>{format(points[hover].value)}</b>
          </div>
        </div>
      ) : null}
    </div>
  );
}
