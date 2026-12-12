import { useState } from 'react';

/*
 * Radar (spider) chart in plain SVG, scale 0–10, one polygon per series.
 * Colors come from CSS variables (--series-1…6, light and dark in styles.css). The first three
 * slots are validated to be told apart even when every polygon overlaps; slots 4–6 add a
 * second cue (marker shape + dashed line), and hovering/tapping a legend item highlights one series.
 */

export interface RadarAxis { id: number; label: string }
export interface RadarSeries { key: string; label: string; slot: number; values: Record<number, number | null | undefined> }

export const RADAR_MAX_SERIES = 6;
const SCALE_MAX = 10;
const RINGS = [2, 4, 6, 8, 10];
const SIZE = 400;
const CENTER = SIZE / 2;
const RADIUS = 135;
/** Empty band trimmed off the top and bottom (labels only need room at the sides). */
const VIEW_TRIM = 18;

export const seriesColor = (slot: number): string => `var(--series-${slot + 1})`;
const dashed = (slot: number): string | undefined => (slot >= 3 ? '6 4' : undefined);

function point(index: number, total: number, value: number): [number, number] {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
  return polar(angle, value);
}

function polar(angle: number, value: number): [number, number] {
  const r = (Math.max(0, Math.min(value, SCALE_MAX)) / SCALE_MAX) * RADIUS;
  return [CENTER + r * Math.cos(angle), CENTER + r * Math.sin(angle)];
}

/** Marker per slot: circle, square, triangle, diamond, triangle down, hexagon. */
export function Marker({ slot, x, y, size = 5 }: { slot: number; x: number; y: number; size?: number }) {
  const s = size;
  const common = { fill: seriesColor(slot), stroke: 'var(--surface)', strokeWidth: 2 };
  switch (slot % RADAR_MAX_SERIES) {
    case 1: return <rect x={x - s} y={y - s} width={s * 2} height={s * 2} rx={1.5} {...common} />;
    case 2: return <polygon points={`${x},${y - s * 1.2} ${x + s * 1.1},${y + s * 0.8} ${x - s * 1.1},${y + s * 0.8}`} {...common} />;
    case 3: return <polygon points={`${x},${y - s * 1.3} ${x + s * 1.3},${y} ${x},${y + s * 1.3} ${x - s * 1.3},${y}`} {...common} />;
    case 4: return <polygon points={`${x},${y + s * 1.2} ${x + s * 1.1},${y - s * 0.8} ${x - s * 1.1},${y - s * 0.8}`} {...common} />;
    case 5: return <polygon points={[0, 1, 2, 3, 4, 5].map((k) => `${x + s * 1.15 * Math.cos((Math.PI / 3) * k)},${y + s * 1.15 * Math.sin((Math.PI / 3) * k)}`).join(' ')} {...common} />;
    default: return <circle cx={x} cy={y} r={s} {...common} />;
  }
}

/** Legend swatch: the series line + its marker, so identity never depends on color alone. */
export function SeriesSwatch({ slot }: { slot: number }) {
  return (
    <svg width="28" height="14" viewBox="0 0 28 14" aria-hidden className="series-swatch">
      <line x1="1" y1="7" x2="27" y2="7" stroke={seriesColor(slot)} strokeWidth="2" strokeDasharray={dashed(slot)} />
      <Marker slot={slot} x={14} y={7} size={4} />
    </svg>
  );
}

const fmt = (value: number | null | undefined): string => (typeof value === 'number' ? (Math.round(value * 10) / 10).toString().replace('.', ',') : '—');

export function RadarChart({ axes, series, focus, onFocus }: {
  axes: RadarAxis[];
  series: RadarSeries[];
  focus?: string | null;
  onFocus?: (key: string | null) => void;
}) {
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  if (axes.length < 3) return <p className="muted">O gráfico de teia precisa de pelo menos 3 habilidades cadastradas.</p>;
  const total = axes.length;
  const ring = (value: number) => axes.map((_, i) => point(i, total, value).join(',')).join(' ');
  const dim = (key: string) => (focus && focus !== key ? 0.15 : 1);

  return (
    <div className="radar viz-root" onMouseLeave={() => setTip(null)}>
      <svg viewBox={`0 ${VIEW_TRIM} ${SIZE} ${SIZE - VIEW_TRIM * 2}`} role="img" aria-label={`Gráfico de teia comparando ${series.map((s) => s.label).join(', ')}`}>
        {RINGS.map((value) => (
          <polygon key={value} points={ring(value)} fill="none" stroke="var(--border)" strokeWidth={value === SCALE_MAX ? 1.2 : 0.8} />
        ))}
        {axes.map((axis, i) => {
          const [x, y] = point(i, total, SCALE_MAX);
          const [lx, ly] = point(i, total, SCALE_MAX * 1.16);
          const anchor = Math.abs(lx - CENTER) < 8 ? 'middle' : lx > CENTER ? 'start' : 'end';
          return (
            <g key={axis.id}>
              <line x1={CENTER} y1={CENTER} x2={x} y2={y} stroke="var(--border)" strokeWidth={0.8} />
              <text x={lx} y={ly} textAnchor={anchor} dominantBaseline="middle" className="radar-axis">{axis.label}</text>
            </g>
          );
        })}
        {/* Scale labels sit halfway between the first two spokes, away from axis labels and markers. */}
        {RINGS.map((value) => {
          const [x, y] = polar(-Math.PI / 2 + Math.PI / total, value);
          return <text key={`l${value}`} x={x + 3} y={y - 3} className="radar-tick">{value}</text>;
        })}
        {/* Polygons first, all markers on top: a later shape must not cover an earlier series' points. */}
        {series.map((s) => {
          const pts = axes.map((axis, i) => point(i, total, s.values[axis.id] ?? 0).join(',')).join(' ');
          return (
            <polygon key={s.key} points={pts} fill={seriesColor(s.slot)} fillOpacity={0.1} stroke={seriesColor(s.slot)} strokeWidth={2}
              strokeDasharray={dashed(s.slot)} strokeLinejoin="round" opacity={dim(s.key)} pointerEvents="none" style={{ transition: 'opacity .15s' }} />
          );
        })}
        {series.map((s) => {
          return (
            <g key={s.key} opacity={dim(s.key)} style={{ transition: 'opacity .15s' }}>
              {axes.map((axis, i) => {
                const value = s.values[axis.id];
                if (typeof value !== 'number') return null;
                const [x, y] = point(i, total, value);
                const text = `${s.label} · ${axis.label}: ${fmt(value)}`;
                return (
                  <g key={axis.id} onMouseEnter={() => { setTip({ x, y, text }); onFocus?.(s.key); }} onMouseLeave={() => onFocus?.(null)}>
                    <circle cx={x} cy={y} r={11} fill="transparent" />
                    <Marker slot={s.slot} x={x} y={y} />
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
      {tip && (
        <div className="radar-tip" style={{ left: `${(tip.x / SIZE) * 100}%`, top: `${(tip.y / SIZE) * 100}%` }}>{tip.text}</div>
      )}
    </div>
  );
}
