import * as turf from '@turf/turf';
import type { Feature, FeatureCollection, Geometry, LineString, Polygon, Position } from 'geojson';
import type { Field } from '../types.ts';
import { areaOf, lengthOf } from './planar.ts';
import { classRank, isWithheld, numberReader, numberSteps, type NumberOptions, type Numbers } from './statistics.ts';
import { AreaTest, BoxIndex, cut, mergeSteps, parts, solid, type Area } from './tools.ts';

/** Which objects count as selected: cut at the edge, whole if they touch it, or only those fully inside. */
export type PerimeterRule = 'cut' | 'touch' | 'inside';
type FC = FeatureCollection<Geometry | null>;

export interface Selection {
  /** The selected objects, as the map shows them. */
  shown: FC;
  /** For each object in `shown`, the part of it inside the perimeter. */
  inside: Feature[];
  /** For each of them, how much of the whole object that is, from 0 to 1. Always 1 when whole objects are shown. */
  portions: number[];
  /** The layer data the objects were picked from. */
  source: FC;
  /** Objects in the whole layer. */
  total: number;
  /** True when at least one object was cut. */
  changed: boolean;
  /** Objects left out because their outline is damaged. */
  damaged: number;
}

/** Smaller leftovers are rounding noise from shapes that only share an edge with the perimeter: 1 dm², 1 cm. */
const MIN_AREA = 0.01;
const MIN_LENGTH = 0.01;
const matters = (f: Feature) =>
  f.geometry.type === 'Point' || (f.geometry.type.endsWith('Polygon') ? areaOf(f) >= MIN_AREA : lengthOf(f) >= MIN_LENGTH);

function join(pieces: Feature[]): Geometry {
  if (pieces.length === 1) return pieces[0]!.geometry;
  const flat = pieces.flatMap(parts).map((p) => p.geometry);
  if (flat.every((g) => g.type === 'Polygon')) return { type: 'MultiPolygon', coordinates: flat.map((g) => g.coordinates) };
  if (flat.every((g) => g.type === 'LineString')) return { type: 'MultiLineString', coordinates: flat.map((g) => g.coordinates) };
  if (flat.every((g) => g.type === 'Point')) return { type: 'MultiPoint', coordinates: flat.map((g) => g.coordinates) };
  return { type: 'GeometryCollection', geometries: flat };
}

/** Picks the objects of a layer inside an area, one at a time. Fills `out` and yields after each object. */
export function* selectSteps(data: FC, area: Area, rule: PerimeterRule, out: Selection): Generator<void> {
  const test = new AreaTest(area);
  const [w, s, e, n] = turf.bbox(area) as [number, number, number, number];
  out.total = data.features.length;
  out.source = data;
  for (const f of solid(data)) {
    yield;
    const [fw, fs, fe, fn] = turf.bbox(f) as [number, number, number, number];
    if (fw > e || fe < w || fs > n || fn < s) continue;
    const all = parts(f);
    let pieces: Feature[];
    try {
      pieces = all.flatMap((p) => cut(p, test, true)).filter(matters);
    } catch {
      out.damaged++;
      continue;
    }
    if (!pieces.length) continue;
    // `cut` hands back the very same part when all of it is inside.
    const same = pieces.length === all.length && pieces.every((p, i) => p === all[i]);
    const inside: Feature = same ? f : { type: 'Feature', geometry: join(pieces), properties: f.properties };
    const whole = same || size(f) - size(inside) < Math.max(MIN_AREA, size(f) * 1e-9);
    if (!whole && rule === 'inside') continue;
    if (!whole && rule === 'cut') {
      out.changed = true;
      out.shown.features.push(inside);
    } else out.shown.features.push(f);
    out.inside.push(whole ? f : inside);
    out.portions.push(whole || rule !== 'cut' ? 1 : size(inside) / size(f));
  }
}
/** One number to tell whether something was cut off. */
const size = (f: Feature) => areaOf(f) + lengthOf(f) + parts(f).filter((p) => p.geometry.type === 'Point').length;
export const emptySelection = (): Selection => ({ shown: { type: 'FeatureCollection', features: [] }, inside: [], portions: [], source: { type: 'FeatureCollection', features: [] }, total: 0, changed: false, damaged: 0 });

export interface Row {
  /** Null for the whole layer. */
  value: string | null;
  count: number;
  /** Square metres of ground covered inside the perimeter. Overlapping objects count once. */
  area: number;
  /** Metres inside the perimeter. */
  length: number;
  /** `area` as a fraction of the perimeter. */
  share: number;
}
export interface Report {
  total: Row;
  /** One row per value of the chosen field. Classes such as "20 - 40" are in order, all others start with the largest. */
  groups: Row[];
  /** Set when the field has too many values to list. */
  distinct: number;
  numbers: Numbers | null;
}
export const MAX_GROUPS = 200;
/** A number field with more values than this is a measurement, not a category. */
const MAX_NUMBER_GROUPS = 12;

/** Evaluates a selection. Yields between small pieces of work. */
export function* reportSteps(selection: Selection, perimeterArea: number, field: string | null, fields: Field[] = [], options: NumberOptions = {}): Generator<void, Report> {
  const { inside } = selection;
  const total = yield* row(null, inside, perimeterArea);
  const report: Report = { total, groups: [], distinct: 0, numbers: null };
  if (!field) return report;
  const values = inside.map((f) => f.properties?.[field] as unknown);
  const present = values.filter((v) => v !== null && v !== undefined && v !== '');
  const numeric = present.length > 0 && present.every((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const read = numberReader(field, fields);
  if (numeric) report.numbers = yield* numberSteps(inside, selection.portions, selection.source, field, fields, options);
  const text = (f: Feature, i: number) => ((v) => (v === null || v === undefined ? '' : String(v)))(numeric ? read(f) : values[i]);
  const groups = Map.groupBy(inside, text);
  report.distinct = groups.size;
  if (groups.size > (numeric ? MAX_NUMBER_GROUPS : MAX_GROUPS)) return report;
  for (const [value, members] of groups) report.groups.push(yield* row(value, members, perimeterArea));
  report.groups.sort((a, b) => b.area - a.area || b.length - a.length || b.count - a.count);
  // Classes and numbers keep their natural order, with missing values last.
  const ranks = new Map(report.groups.map((g) => [g.value, numeric ? (g.value ? Number(g.value) : null) : classRank(g.value ?? '')]));
  if (report.groups.every((g) => !g.value || isWithheld(g.value) || ranks.get(g.value) !== null)) report.groups.sort((a, b) => (ranks.get(a.value) ?? Infinity) - (ranks.get(b.value) ?? Infinity));
  return report;
}

function* row(value: string | null, features: Feature[], perimeterArea: number): Generator<void, Row> {
  let length = 0;
  const polygons: Area[] = [];
  for (const f of features) {
    length += lengthOf(f);
    for (const p of parts(f)) if (p.geometry.type === 'Polygon') polygons.push(p as Area);
    yield;
  }
  const area = yield* coveredArea(polygons);
  return { value, count: features.length, area, length, share: perimeterArea ? area / perimeterArea : 0 };
}

/** The area polygons cover together. Only those whose boxes overlap need merging. */
function* coveredArea(polygons: Area[]): Generator<void, number> {
  const boxes = polygons.map((p) => turf.bbox(p) as [number, number, number, number]);
  const index = new BoxIndex(boxes);
  const seen = new Set<number>();
  let sum = 0;
  for (let i = 0; i < polygons.length; i++) {
    if (seen.has(i)) continue;
    seen.add(i);
    const cluster = [i];
    for (const at of cluster) {
      for (const j of index.search(boxes[at]!)) {
        if (seen.has(j)) continue;
        seen.add(j);
        cluster.push(j);
      }
    }
    const members = cluster.map((c) => polygons[c]!);
    sum += members.length === 1 ? areaOf(members[0]!) : yield* mergedArea(members);
    yield;
  }
  return sum;
}
function* mergedArea(members: Area[]): Generator<void, number> {
  try {
    const steps = mergeSteps(members);
    let step = steps.next();
    while (!step.done) {
      yield;
      step = steps.next();
    }
    return step.value ? areaOf(step.value) : 0;
  } catch {
    // A damaged outline cannot be merged. The plain sum is right unless shapes overlap.
    return members.reduce((a, p) => a + areaOf(p), 0);
  }
}

/** Everything outside an area, as one shape to lay over the map. */
export function outsideOf(area: Area): Feature {
  const polygons = area.geometry.type === 'Polygon' ? [area.geometry.coordinates] : area.geometry.coordinates;
  const world: Position[] = [[-180, -85.06], [180, -85.06], [180, 85.06], [-180, 85.06], [-180, -85.06]];
  return turf.multiPolygon([[world, ...polygons.map((p) => p[0]!)], ...polygons.flatMap((p) => p.slice(1).map((hole) => [hole]))]);
}

/** True when an outline crosses itself, so that inside and outside are unclear. */
export const crossesItself = (f: Feature<Polygon | LineString>) => turf.kinks(f).features.length > 0;
