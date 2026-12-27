import type { ExpressionSpecification } from 'maplibre-gl';
import type { VectorLayer } from '../types.ts';
import { CATEGORICAL, RAMPS } from './ramps.ts';

export interface LegendEntry {
  color: string;
  label: string;
}
export type Symbology =
  | { type: 'single'; color: string }
  | { type: 'numeric'; field: string; min: number; max: number; stops: [number, string][] }
  | { type: 'category'; field: string; entries: LegendEntry[]; other: string };

/** Key in `style.colors` for all values without a color of their own. */
export const OTHER = '\u0000other';

const cache = new WeakMap<object, Map<string, Symbology>>();

/** Works out how a layer is coloured. The map, the legend and deck.gl all read this. */
export function symbologyOf(layer: VectorLayer): Symbology {
  const { colorBy, color, ramp, colors = {} } = layer.style;
  if (!colorBy) return { type: 'single', color };
  const key = `${colorBy}|${ramp}|${color}|${JSON.stringify(colors)}`;
  let byKey = cache.get(layer.data);
  if (!byKey) cache.set(layer.data, (byKey = new Map()));
  const hit = byKey.get(key);
  if (hit) return hit;

  const values = layer.data.features.map((f) => f.properties?.[colorBy] as unknown);
  const present = values.filter((v) => v != null);
  let result: Symbology;
  if (present.length > 0 && present.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    const sorted = Float64Array.from(present as number[]).sort();
    const q = (p: number) => sorted[Math.round(p * (sorted.length - 1))]!;
    const steps = RAMPS[ramp];
    // Quantile stops keep skewed fields such as population readable.
    const stops: [number, string][] = [];
    steps.forEach((c, i) => {
      const at = q(i / (steps.length - 1));
      const last = stops.at(-1);
      if (last && at <= last[0]) last[1] = c;
      else stops.push([at, c]);
    });
    result = { type: 'numeric', field: colorBy, min: sorted[0]!, max: sorted.at(-1)!, stops };
  } else {
    const counts = new Map<string, number>();
    for (const v of present) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
    const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, CATEGORICAL.length);
    result = {
      type: 'category',
      field: colorBy,
      entries: top.map(([label], i) => ({ label, color: colors[label] ?? CATEGORICAL[i]! })),
      other: colors[OTHER] ?? '#7d929b',
    };
  }
  byKey.set(key, result);
  return result;
}

export function colorExpression(s: Symbology): string | ExpressionSpecification {
  if (s.type === 'single') return s.color;
  if (s.type === 'numeric') {
    if (s.stops.length === 1) return s.stops[0]![1];
    return [
      'case',
      ['==', ['typeof', ['get', s.field]], 'number'],
      ['interpolate', ['linear'], ['get', s.field], ...s.stops.flat()],
      '#7d929b',
    ] as unknown as ExpressionSpecification;
  }
  if (s.entries.length === 0) return s.other;
  return [
    'match',
    ['to-string', ['get', s.field]],
    ...s.entries.flatMap((e) => [e.label, e.color]),
    s.other,
  ] as unknown as ExpressionSpecification;
}

export function colorOf(s: Symbology, value: unknown): string {
  if (s.type === 'single') return s.color;
  if (s.type === 'category') return s.entries.find((e) => e.label === String(value))?.color ?? s.other;
  if (typeof value !== 'number') return '#7d929b';
  let color = s.stops[0]![1];
  for (const [at, c] of s.stops) if (value >= at) color = c;
  return color;
}
