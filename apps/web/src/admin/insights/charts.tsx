// Small charts for the overviews and the dashboard (docs/UI.md, "Charts"), drawn by our own code as SVG or plain
// boxes: no chart library. Every chart says in words what it shows, has its numbers beside it (a table under "Show
// the numbers", or the text of the figure itself), and tells series apart by a legend as well as colour; each column
// names its month and values when pointed at.
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { Icon } from '../../shared/ui';
import { rt } from '../../strings/insights';
import { type Gauge, longMonth, niceMax, type Segment, shortMonth } from './gauge';

export interface Series {
  name: string;
  /** One per point; null for one still to come (a day later this week), drawn as nothing. */
  values: (number | null)[];
}

/** One place along a chart's axis: a month, a day. */
export interface Point {
  key: string;
  /** Under its column ("Dec", "Mon"). */
  axis: string;
  /** In full, for the tooltip and the table ("December 2026"). */
  name: string;
}

/** An element's width in pixels, followed as it changes, so a chart's text keeps its size at any width. */
function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    measure();
    // Where it cannot follow (older browsers, tests), the first width stays.
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

/** A column with its top corners rounded, standing on the baseline. */
function column(x: number, y: number, w: number, h: number) {
  const r = Math.min(3, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

const GAP = 2;
const BAR_MAX = 18;
const shown = (v: number | null | undefined) => (v === null || v === undefined ? '—' : String(v));

function Legend({ items }: { items: { name: string; tone: number; note?: string }[] }) {
  return (
    <ul className="chart-legend">
      {items.map((i) => (
        <li key={i.name}>
          <span className={`chart-swatch chart-s${i.tone}`} aria-hidden="true" />
          {i.name}
          {i.note && <span className="muted"> · {i.note}</span>}
        </li>
      ))}
    </ul>
  );
}

/** The numbers behind a chart, as a table anyone can open (and screen readers can read). */
function Numbers({ caption, keyLabel, points, series }: { caption: string; keyLabel: string; points: Point[]; series: Series[] }) {
  return (
    <details className="chart-numbers">
      <summary>{rt.showNumbers}</summary>
      <table className="table table-compact">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{keyLabel}</th>
            {series.map((s) => (
              <th scope="col" key={s.name} className="num">
                {s.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {points.map((p, i) => (
            <tr key={p.key}>
              <th scope="row">{p.name}</th>
              {series.map((s) => (
                <td key={s.name} className="num">
                  {shown(s.values[i])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/**
 * Columns along an axis (one or two series side by side). One axis only: two series in one chart always count the
 * same thing (books issued and returned, say). `summary` is what the chart says, for those who cannot see it.
 */
export function Columns({
  title,
  summary,
  keyLabel,
  points,
  series,
  latest,
  height = 168,
}: {
  title: string;
  summary: string;
  keyLabel: string;
  points: Point[];
  series: Series[];
  /** Said beside each series' name (with two) or under the chart (with one): its last value, say. */
  latest?: (s: Series) => string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>(480);
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0))));
  const left = 34;
  const right = 6;
  const top = 10;
  const bottom = 22;
  const plotW = Math.max(60, width - left - right);
  const plotH = height - top - bottom;
  const slot = plotW / Math.max(1, points.length);
  const group = Math.min(slot * 0.7, BAR_MAX * series.length + GAP * (series.length - 1));
  const bar = (group - GAP * (series.length - 1)) / series.length;
  const y = (v: number) => top + plotH - (v / max) * plotH;
  // Narrow: every other name under the columns, always including the last one.
  const every = slot < 34 ? 2 : 1;
  const last = points.length - 1;
  return (
    <figure className="chart">
      <div ref={ref} className="chart-box">
        <svg width={width} height={height} role="img" aria-label={summary} className="chart-svg">
          {[0, max / 2, max].map((v) => (
            <g key={v}>
              <line className={v === 0 ? 'chart-base' : 'chart-grid'} x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} />
              <text className="chart-axis" x={left - 6} y={y(v)} dy="0.32em" textAnchor="end">
                {v}
              </text>
            </g>
          ))}
          {points.map((p, i) => {
            const x0 = left + i * slot + (slot - group) / 2;
            return (
              <g key={p.key}>
                {series.map((s, k) => {
                  const v = s.values[i] ?? 0;
                  return v > 0 ? <path key={s.name} className={`chart-mark chart-s${k + 1}`} d={column(x0 + k * (bar + GAP), y(v), bar, Math.max(1, top + plotH - y(v)))} /> : null;
                })}
                {(last - i) % every === 0 && (
                  <text className="chart-axis" x={left + i * slot + slot / 2} y={height - 6} textAnchor="middle">
                    {p.axis}
                  </text>
                )}
                <rect className="chart-hit" x={left + i * slot} y={top} width={slot} height={plotH}>
                  <title>{`${p.name}: ${series.map((s) => `${s.name} ${shown(s.values[i])}`).join(', ')}`}</title>
                </rect>
              </g>
            );
          })}
        </svg>
      </div>
      {series.length > 1 ? (
        <Legend items={series.map((s, k) => ({ name: s.name, tone: k + 1, note: latest?.(s) }))} />
      ) : (
        latest && series[0] && <p className="chart-caption">{latest(series[0])}</p>
      )}
      <Numbers caption={title} keyLabel={keyLabel} points={points} series={series} />
    </figure>
  );
}

/** Columns for each month, the current one (so far) on the right. */
export function MonthColumns({ title, months, series }: { title: string; months: string[]; series: Series[] }) {
  const last = months.length - 1;
  const points = months.map((m, i) => ({ key: m, axis: shortMonth(m, m.endsWith('-01') || i === 0), name: `${longMonth(m)}${i === last ? ` (${rt.thisMonthSoFar})` : ''}` }));
  const latestOf = (s: Series) => `${shown(s.values[last])} ${rt.thisMonthSoFar}`;
  const summary = `${rt.monthsChart(title, months.length)} ${
    months.length ? rt.chartLatest(longMonth(months[last]), series.map((s) => `${s.name} ${shown(s.values[last])}`).join(', ')) : ''
  }`;
  return (
    <Columns
      title={title}
      summary={summary}
      keyLabel={rt.month}
      points={points}
      series={series}
      latest={series.length > 1 ? latestOf : (s) => rt.chartLatest(longMonth(months[last] ?? ''), latestOf(s))}
    />
  );
}

/**
 * A labelled bar per row: the text carries the number, the bar only shows proportion. `key` tells apart rows whose
 * names may be the same (two books with one title); without it the name is the key.
 */
export function Bars({ rows, label }: { rows: { key?: string; name: string; value: number; text?: string }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="bars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key ?? r.name}>
          <span className="bar-label">{r.name}</span>
          <span className="bar-track" aria-hidden="true">
            <span className="bar-fill" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="bar-value">{r.text ?? r.value}</span>
        </li>
      ))}
    </ul>
  );
}

const STANDING_ICON = { met: 'check', onTrack: 'check', behind: 'alert', noTarget: 'tune' } as const;

/**
 * A figure against its target: the words say it all (what, how much, and whether it is on course); the bar shows how
 * full it is and, for a month's count, a mark where an even pace would have it today. Without a gauge (a figure not
 * counted at the branch), only the words: `value` and the `note` saying why.
 */
export function TargetMeter({ label, value, gauge, note }: { label: string; value: string; gauge: Gauge | null; note?: string }) {
  const head = (
    <div className="meter-head">
      <span className="meter-label">{label}</span>
      <span className="meter-value">{value}</span>
    </div>
  );
  if (!gauge) {
    return (
      <div className="meter">
        {head}
        {note && <span className="meter-standing muted small">{note}</span>}
      </div>
    );
  }
  const standing = rt.standing[gauge.standing];
  return (
    <div className="meter">
      {head}
      <div className="meter-track" aria-hidden="true">
        <span className="meter-fill" style={{ width: `${gauge.fill * 100}%` }} />
        {gauge.pace !== null && <span className="meter-pace" style={{ left: `${gauge.pace * 100}%` }} />}
      </div>
      <span className={`meter-standing meter-${gauge.standing}`}>
        <Icon name={STANDING_ICON[gauge.standing]} /> {standing}
      </span>
    </div>
  );
}

/** Parts of one whole in one bar, each named with its count in the legend under it. */
export function PartsBar({ label, parts, names }: { label: string; parts: Segment[]; names: Record<Segment['key'], string> }) {
  const shown = parts.filter((p) => p.value > 0);
  const words = parts.map((p) => `${names[p.key]} ${p.value}`).join(', ');
  return (
    <div className="parts">
      <div className="parts-bar" role="img" aria-label={rt.partsLabel(label, words)}>
        {shown.map((p) => (
          <span key={p.key} className={`parts-seg parts-${p.key}`} style={{ flexGrow: p.share }} title={`${names[p.key]}: ${p.value}`} />
        ))}
      </div>
      <ul className="parts-legend" aria-hidden="true">
        {parts.map((p) => (
          <li key={p.key}>
            <span className={`chart-swatch parts-${p.key}`} />
            {names[p.key]} <strong>{p.value}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface Stage {
  key: string;
  label: string;
  count: number;
  note: ReactNode;
  /** The list of the members at this stage. */
  to: string;
  /** Its part of the bar above the stages (disjoint from the others), if it has one. */
  part?: number;
}

/**
 * Members by where their paid terms stand: a bar of the parts, then each stage with its count, opening the member list
 * filtered to it.
 */
export function StageStrip({ label, stages }: { label: string; stages: Stage[] }) {
  const whole = stages.reduce((n, s) => n + (s.part ?? 0), 0);
  return (
    <div className="stages">
      {whole > 0 && (
        <div className="parts-bar" aria-hidden="true">
          {stages
            .filter((s) => (s.part ?? 0) > 0)
            .map((s) => (
              <span key={s.key} className={`parts-seg stage-${s.key}`} style={{ flexGrow: (s.part ?? 0) / whole }} />
            ))}
        </div>
      )}
      <ul className="stage-list" aria-label={label}>
        {stages.map((s) => (
          <li key={s.key}>
            {/* Named by what it shows (WCAG 2.5.3), with the words that say where it goes for those who don't see it. */}
            <Link to={s.to} className="stage-link">
              <span className={`chart-swatch stage-${s.key}`} aria-hidden="true" />
              <span className="stage-label">{s.label}</span>
              <strong className="stage-count">{s.count}</strong>
              <span className="stage-note">{s.note}</span>
              <span className="sr-only">{rt.stageOpenList}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
