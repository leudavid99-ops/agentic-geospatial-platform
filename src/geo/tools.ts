import * as turf from '@turf/turf';
import Flatbush from 'flatbush';
import type { Feature, FeatureCollection, Geometry, LineString, MultiPolygon, Polygon, Position } from 'geojson';
import { getLanguage, t } from '../i18n.ts';
import { addVector, useLayers } from '../store/layers.ts';
import { derivedFrom, selectedFrom } from './provenance.ts';
import type { VectorLayer } from '../types.ts';
import { Pace } from './pace.ts';

export type Area = Feature<Polygon | MultiPolygon>;
type FC = FeatureCollection<Geometry | null>;
type Box = [number, number, number, number];

export const TOOLS = [
  { id: 'buffer', label: 'Buffer', needs: 'distance' },
  { id: 'intersect', label: 'Intersect', needs: 'other' },
  { id: 'clip', label: 'Clip', needs: 'other' },
  { id: 'difference', label: 'Subtract', needs: 'other' },
  { id: 'near', label: 'Select nearby', needs: 'other+distance' },
  { id: 'count', label: 'Count points in polygons', needs: 'other' },
  { id: 'dissolve', label: 'Dissolve', needs: 'field' },
  { id: 'centroids', label: 'Centroids', needs: null },
] as const;
export type ToolId = (typeof TOOLS)[number]['id'];
export interface ToolOptions {
  /** Metres. */
  distance?: number;
  field?: string | null;
  /** The second input of a tool that compares two layers. */
  other?: FC;
  /** Merge overlapping buffers into one area. */
  merge?: boolean;
}

export const solid = (data: FC) => data.features.filter((f): f is Feature => f.geometry !== null);
export const areas = (data: FC): Area[] =>
  solid(data).filter((f): f is Area => f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon');
const boxOf = (f: Feature) => turf.bbox(f) as Box;
const parts = (f: Feature) => turf.flatten(f as Feature<Polygon>).features as Feature[];

export function unionAll(polygons: Area[]): Area | null {
  if (polygons.length < 2) return polygons[0] ?? null;
  return overlay('union', polygons);
}

/**
 * Union, intersection or difference of polygons. The library now and then fails on corners that almost
 * coincide. Moving all corners to a grid of a centimetre, then a decimetre, solves that.
 */
export function overlay(how: 'union' | 'intersect' | 'difference', polygons: Area[]): Area | null {
  for (const digits of [null, 7, 6]) {
    const input = digits === null ? polygons : polygons.map((p) => turf.truncate(p, { precision: digits, coordinates: 2 }));
    try {
      return turf[how](turf.featureCollection(input)) as Area | null;
    } catch (e) {
      if (digits === 6) throw new Error(t('Two shapes could not be combined because their outlines are damaged.'), { cause: e });
    }
  }
  return null;
}

/** Finds items by bounding box. */
export class BoxIndex {
  private readonly tree: Flatbush | null;
  constructor(readonly boxes: Box[]) {
    this.tree = boxes.length ? new Flatbush(boxes.length) : null;
    for (const b of boxes) this.tree!.add(...b);
    this.tree?.finish();
  }
  search = (b: Box): number[] => this.tree?.search(...b) ?? [];
}

/** Tells quickly whether a small box is inside, outside or across the edge of a large area. */
export class AreaTest {
  private readonly edges: BoxIndex;
  constructor(readonly area: Area) {
    const boxes: Box[] = [];
    const rings = area.geometry.type === 'Polygon' ? area.geometry.coordinates : area.geometry.coordinates.flat();
    for (const ring of rings) {
      for (let i = 1; i < ring.length; i++) {
        const [x1, y1] = ring[i - 1] as [number, number];
        const [x2, y2] = ring[i] as [number, number];
        boxes.push([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]);
      }
    }
    this.edges = new BoxIndex(boxes);
  }
  contains = (p: Position) => turf.booleanPointInPolygon(p, this.area);
  box(b: Box): 'in' | 'out' | 'cross' {
    if (this.edges.search(b).length) return 'cross';
    return this.contains([b[0], b[1]]) ? 'in' : 'out';
  }
}

/** Splits a line at a polygon's boundary and keeps the pieces on one side. */
function cutLine(line: Feature<LineString>, mask: Area, keepInside: boolean): Feature<LineString>[] {
  const pieces = turf.lineSplit(line, mask as Feature<Polygon>).features;
  return (pieces.length ? pieces : [line]).filter((piece) => {
    const middle = turf.along(piece, turf.length(piece) / 2);
    return turf.booleanPointInPolygon(middle, mask) === keepInside;
  });
}

/** The pieces of one simple geometry inside (or outside) an area. */
export function cut(part: Feature, test: AreaTest, inside: boolean): Feature[] {
  const g = part.geometry;
  if (g.type === 'Point') return test.contains(g.coordinates) === inside ? [part] : [];
  const where = test.box(boxOf(part));
  if (where !== 'cross') return (where === 'in') === inside ? [part] : [];
  if (g.type === 'LineString') return cutLine(part as Feature<LineString>, test.area, inside);
  if (g.type !== 'Polygon') return [];
  // Only the mask close to the part matters. Cropping it keeps a detailed coastline fast.
  const [w, s, e, n] = boxOf(part);
  const [px, py] = [(e - w) * 0.2 + 1e-6, (n - s) * 0.2 + 1e-6];
  const near = turf.bboxClip(test.area, [w - px, s - py, e + px, n + py]) as Area;
  if (!near.geometry.coordinates.flat(2).length) return inside ? [] : [part];
  const result = overlay(inside ? 'intersect' : 'difference', [part as Area, near]);
  return result ? [result] : [];
}

/** Merges polygons in small groups, neighbours first, which is much faster than all at once. */
function* mergeSteps(polygons: Area[]): Generator<number, Area | null> {
  let level = polygons.toSorted((a, b) => boxOf(a)[0] - boxOf(b)[0]);
  while (level.length > 1) {
    const next: Area[] = [];
    for (let i = 0; i < level.length; i += 6) {
      const merged = unionAll(level.slice(i, i + 6));
      if (merged) next.push(merged);
      yield 0;
    }
    level = next;
  }
  return level[0] ?? null;
}

/** Runs a tool one feature at a time. `out` grows while it works. Yields the number of features finished. */
export function* toolSteps(id: ToolId, input: FC, o: ToolOptions, out: Feature[]): Generator<number> {
  const features = solid(input);
  if (id === 'buffer') {
    if (!o.distance) throw new Error(t('Enter a distance other than 0.'));
    for (const f of features) {
      const b = turf.buffer(f, o.distance, { units: 'meters', steps: 12 });
      if (b) out.push({ ...b, properties: f.properties } as Feature);
      yield 1;
    }
    if (o.merge && out.length > 1) {
      const merged = yield* mergeSteps(out as Area[]);
      const count = out.length;
      if (merged) out.splice(0, count, ...parts(merged).map((p) => ({ ...p, properties: { distance_m: o.distance } })));
    }
    return;
  }
  if (id === 'centroids') {
    for (const f of features) {
      out.push(turf.centroid(f, { properties: f.properties ?? {} }));
      yield 1;
    }
    return;
  }
  if (id === 'dissolve') {
    const polygons = areas(input);
    if (!polygons.length) throw new Error(t('Dissolve needs a polygon layer.'));
    const groups = Map.groupBy(polygons, (f) => (o.field ? String(f.properties?.[o.field]) : ''));
    for (const [, members] of groups) {
      const merged = yield* mergeSteps(members);
      if (!merged) continue;
      const value = o.field ? { [o.field]: members[0]!.properties?.[o.field] as unknown } : {};
      out.push({ ...merged, properties: { ...value, feature_count: members.length } });
      yield members.length;
    }
    return;
  }

  if (id === 'near') {
    yield* nearSteps(features, solid(o.other ?? turf.featureCollection([])), o.distance ?? 0, out);
    return;
  }
  if (id === 'count') {
    const polygons = areas(input);
    if (!polygons.length) throw new Error(t('Counting needs a polygon layer.'));
    const points = solid(o.other ?? turf.featureCollection([])).map((f) => turf.pointOnFeature(f as Feature<Polygon>).geometry.coordinates);
    const index = new BoxIndex(points.map(([x, y]) => [x!, y!, x!, y!]));
    for (const f of polygons) {
      const test = new AreaTest(f);
      const count = index.search(boxOf(f)).filter((i) => test.contains(points[i]!)).length;
      const km2 = turf.area(f) / 1e6;
      out.push({ ...f, properties: { ...f.properties, count, per_km2: Number((count / km2).toPrecision(4)) } });
      yield 1;
    }
    return;
  }

  const others = areas(o.other ?? turf.featureCollection([]));
  if (!others.length) throw new Error(t('This needs polygons to work against. Choose a polygon layer or draw a polygon.'));
  const index = new BoxIndex(others.map(boxOf));
  const tests = new Map<string, AreaTest>();
  const testOf = (ids: number[]) => {
    const key = ids.join();
    let test = tests.get(key);
    if (!test) {
      test = new AreaTest(unionAll(ids.map((i) => others[i]!))!);
      if (tests.size > 500) tests.clear();
      tests.set(key, test);
    }
    return test;
  };
  for (const f of features) {
    for (const part of parts(f)) {
      const hits = index.search(boxOf(part)).sort((a, b) => a - b);
      if (id === 'intersect') {
        for (const i of hits) {
          for (const piece of cut(part, testOf([i]), true)) out.push({ ...piece, properties: { ...others[i]!.properties, ...f.properties } });
        }
      } else if (id === 'clip') {
        if (hits.length) for (const piece of cut(part, testOf(hits), true)) out.push({ ...piece, properties: f.properties });
      } else {
        const kept = hits.length ? cut(part, testOf(hits), false) : [part];
        for (const piece of kept) out.push({ ...piece, properties: f.properties });
      }
    }
    yield 1;
  }
}

/** Keeps input features that touch, or lie within a distance of, another layer. */
function* nearSteps(features: Feature[], others: Feature[], distance: number, out: Feature[]): Generator<number> {
  if (!others.length) throw new Error(t('The second layer is empty.'));
  // Work in metres on a local plane. Good to well under 1 % over the size of a city.
  const pieces = others.flatMap(parts);
  const index = new BoxIndex(pieces.map(boxOf));
  for (const f of features) {
    const [w, s, e, n] = boxOf(f);
    const dy = distance / 110_540;
    const dx = distance / (111_320 * Math.max(0.01, Math.cos((((s + n) / 2) * Math.PI) / 180)));
    const hits = index.search([w - dx, s - dy, e + dx, n + dy]);
    if (hits.length) {
      const mine = parts(f);
      if (hits.some((i) => mine.some((part) => withinDistance(part, pieces[i]!, distance)))) out.push(f);
    }
    yield 1;
  }
}

function withinDistance(a: Feature, b: Feature, distance: number): boolean {
  if (turf.booleanIntersects(a, b)) return true;
  if (!distance) return false;
  const [lon0, lat0] = turf.getCoord(turf.center(a)) as [number, number];
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const flat = (f: Feature) => rings(f.geometry).map((r) => r.map(([x, y]) => [(x! - lon0) * kx, (y! - lat0) * 110_540] as const));
  const A = flat(a);
  const B = flat(b);
  const limit = distance * distance;
  // Shapes that do not cross are closest at a corner of one of them.
  const close = (from: typeof A, to: typeof A) => from.some((r) => r.some(([px, py]) => to.some((ring) => {
    if (ring.length === 1) return (px - ring[0]![0]) ** 2 + (py - ring[0]![1]) ** 2 <= limit;
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1]!;
      const [x2, y2] = ring[i]!;
      const len = (x2 - x1) ** 2 + (y2 - y1) ** 2;
      const u = len ? Math.max(0, Math.min(1, ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / len)) : 0;
      if ((px - x1 - u * (x2 - x1)) ** 2 + (py - y1 - u * (y2 - y1)) ** 2 <= limit) return true;
    }
    return false;
  })));
  return close(A, B) || close(B, A);
}
function rings(g: Geometry): Position[][] {
  switch (g.type) {
    case 'Point': return [[g.coordinates]];
    case 'LineString': return [g.coordinates];
    case 'Polygon': return g.coordinates;
    default: return [];
  }
}

export function runTool(id: ToolId, input: FC, o: ToolOptions = {}): FC {
  const out: Feature[] = [];
  for (const _ of toolSteps(id, input, o, out)) { /* run to the end */ }
  return { type: 'FeatureCollection', features: out };
}

export interface Live {
  signal?: AbortSignal;
  /** Called every few hundred milliseconds with the result so far. */
  onProgress?: (features: Feature[], done: number, total: number) => void;
}
/** Like runTool, but leaves the page responsive and reports the growing result. */
export async function runToolLive(id: ToolId, input: FC, o: ToolOptions, live: Live = {}): Promise<FC> {
  const out: Feature[] = [];
  const total = input.features.length;
  let done = 0;
  const pace = new Pace();
  for (const n of toolSteps(id, input, o, out)) {
    done += n;
    if (live.onProgress) pace.redraw(() => live.onProgress!(out, Math.min(done, total), total));
    await pace.breathe();
    live.signal?.throwIfAborted();
  }
  return { type: 'FeatureCollection', features: out };
}

export async function applyTool(id: ToolId, layer: VectorLayer, o: ToolOptions, name?: string, live: Live = {}): Promise<VectorLayer> {
  const label = t(TOOLS.find((x) => x.id === id)!.label);
  const title = name ?? `${layer.name} ${label.toLowerCase()}`;
  const style = id === 'count' ? { colorBy: 'count', ramp: 'viridis' as const, fillOpacity: 0.6 } : {};
  // Objects picked by distance stay as they were. Everything else makes new shapes or attributes.
  const provenance = id === 'near' ? selectedFrom(layer) : derivedFrom([layer, o.other && useLayers.getState().layers.find((l) => l.kind === 'vector' && l.data === o.other)]);
  let shown: VectorLayer | undefined;
  const show = (features: Feature[]) => (shown = addVector({ type: 'FeatureCollection', features }, { name: title, origin: 'tool', style, provenance }));
  const data = await runToolLive(id, layer.data, o, {
    signal: live.signal,
    onProgress: (features, done, total) => {
      if (features.length) show(features);
      live.onProgress?.(features, done, total);
    },
  });
  if (!data.features.length) throw new Error(t('The result is empty: nothing in the two inputs matches.'));
  return show(data.features as Feature[]) ?? shown;
}

const km = (m: number) => (m >= 1000 ? `${(m / 1000).toLocaleString(getLanguage(), { maximumFractionDigits: 2 })} km` : `${m.toLocaleString(getLanguage(), { maximumFractionDigits: 1 })} m`);
const area = (m2: number) =>
  m2 >= 1e6 ? `${(m2 / 1e6).toLocaleString(getLanguage(), { maximumFractionDigits: 2 })} km²`
    : m2 >= 1e4 ? `${(m2 / 1e4).toLocaleString(getLanguage(), { maximumFractionDigits: 2 })} ha` : `${m2.toFixed(0)} m²`;
export const formatLength = km;
export const formatArea = area;

/** Text for the measure readout. */
export function measure(g: Geometry): string {
  if (g.type === 'LineString') return km(turf.length(turf.feature(g), { units: 'meters' }));
  if (g.type === 'Polygon') {
    const perimeter = turf.length(turf.polygonToLine(turf.feature(g)) as Feature<LineString>, { units: 'meters' });
    return `${area(turf.area(g))}, ${t('perimeter')} ${km(perimeter)}`;
  }
  if (g.type === 'Point') return `${g.coordinates[1]!.toFixed(5)}, ${g.coordinates[0]!.toFixed(5)}`;
  return '';
}
