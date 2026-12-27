import * as turf from '@turf/turf';
import type { Feature, FeatureCollection, Geometry, LineString, MultiPolygon, Point, Polygon } from 'geojson';
import { addVector } from '../store/layers.ts';
import type { VectorLayer } from '../types.ts';

type Area = Feature<Polygon | MultiPolygon>;
type FC = FeatureCollection<Geometry | null>;

export const TOOLS = [
  { id: 'buffer', label: 'Buffer', needs: 'distance' },
  { id: 'centroids', label: 'Centroids', needs: null },
  { id: 'dissolve', label: 'Dissolve', needs: 'field' },
  { id: 'clip', label: 'Clip', needs: 'mask' },
  { id: 'intersect', label: 'Intersect', needs: 'overlay' },
] as const;
export type ToolId = (typeof TOOLS)[number]['id'];
export interface ToolOptions {
  distance?: number;
  field?: string | null;
  /** The second input for clip and intersect. */
  other?: FC;
}

const solid = (data: FC) => data.features.filter((f): f is Feature => f.geometry !== null);
const areas = (data: FC): Area[] =>
  solid(data).filter((f): f is Area => f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon');

function unionAll(polygons: Area[]): Area | null {
  if (polygons.length === 0) return null;
  if (polygons.length === 1) return polygons[0]!;
  return turf.union(turf.featureCollection(polygons)) as Area | null;
}
const overlaps = (a: number[], b: number[]) => a[0]! <= b[2]! && a[2]! >= b[0]! && a[1]! <= b[3]! && a[3]! >= b[1]!;

/** Splits a line at a polygon's boundary and keeps the pieces inside. */
function clipLine(line: Feature<LineString>, mask: Area): Feature<LineString>[] {
  const pieces = turf.lineSplit(line, mask as Feature<Polygon>).features;
  return (pieces.length ? pieces : [line]).filter((piece) => {
    const middle = turf.along(piece, turf.length(piece) / 2);
    return turf.booleanPointInPolygon(middle, mask);
  });
}

export function runTool(id: ToolId, input: FC, o: ToolOptions = {}): FC {
  const out: Feature[] = [];
  if (id === 'buffer') {
    if (!o.distance) throw new Error('Enter a buffer distance other than 0.');
    for (const f of solid(input)) {
      const b = turf.buffer(f, o.distance, { units: 'meters', steps: 16 });
      if (b) out.push({ ...b, properties: f.properties } as Feature);
    }
  } else if (id === 'centroids') {
    for (const f of solid(input)) out.push(turf.centroid(f, { properties: f.properties ?? {} }));
  } else if (id === 'dissolve') {
    const polygons = areas(input);
    if (!polygons.length) throw new Error('Dissolve needs a polygon layer.');
    const groups = Map.groupBy(polygons, (f) => (o.field ? String(f.properties?.[o.field]) : ''));
    for (const [, members] of groups) {
      const merged = unionAll(members);
      if (!merged) continue;
      const value = o.field ? { [o.field]: members[0]!.properties?.[o.field] as unknown } : {};
      out.push({ ...merged, properties: { ...value, feature_count: members.length } });
    }
  } else {
    const others = areas(o.other ?? turf.featureCollection([]));
    if (!others.length) {
      throw new Error(`${id === 'clip' ? 'Clip' : 'Intersect'} needs a polygon to work against. Choose a polygon layer or draw one.`);
    }
    const masks = id === 'clip' ? [unionAll(others)!] : others;
    const boxes = masks.map((m) => turf.bbox(m));
    for (const f of solid(input)) {
      const box = turf.bbox(f);
      masks.forEach((mask, i) => {
        if (!overlaps(box, boxes[i]!)) return;
        const properties = id === 'clip' ? f.properties : { ...mask.properties, ...f.properties };
        for (const part of turf.flatten(f as Feature<Polygon>).features as Feature[]) {
          const g = part.geometry;
          if (g.type === 'Point') {
            if (turf.booleanPointInPolygon(part as Feature<Point>, mask)) out.push({ ...part, properties });
          } else if (g.type === 'LineString') {
            for (const piece of clipLine(part as Feature<LineString>, mask)) out.push({ ...piece, properties });
          } else if (g.type === 'Polygon') {
            const cut = turf.intersect(turf.featureCollection([part as Area, mask]));
            if (cut) out.push({ ...cut, properties });
          }
        }
      });
    }
  }
  return { type: 'FeatureCollection', features: out };
}

export function applyTool(id: ToolId, layer: VectorLayer, o: ToolOptions): VectorLayer {
  const data = runTool(id, layer.data, o);
  if (!data.features.length) throw new Error('The result is empty: the two inputs do not overlap.');
  const label = TOOLS.find((t) => t.id === id)!.label;
  return addVector(data, { name: `${layer.name} ${label.toLowerCase()}`, origin: 'tool' });
}

const km = (m: number) => (m >= 1000 ? `${(m / 1000).toLocaleString('en', { maximumFractionDigits: 2 })} km` : `${m.toFixed(1)} m`);
const area = (m2: number) =>
  m2 >= 1e6 ? `${(m2 / 1e6).toLocaleString('en', { maximumFractionDigits: 2 })} km²`
    : m2 >= 1e4 ? `${(m2 / 1e4).toLocaleString('en', { maximumFractionDigits: 2 })} ha` : `${m2.toFixed(0)} m²`;

/** Text for the measure readout. */
export function measure(g: Geometry): string {
  if (g.type === 'LineString') return km(turf.length(turf.feature(g), { units: 'meters' }));
  if (g.type === 'Polygon') {
    const perimeter = turf.length(turf.polygonToLine(turf.feature(g)) as Feature<LineString>, { units: 'meters' });
    return `${area(turf.area(g))}, perimeter ${km(perimeter)}`;
  }
  if (g.type === 'Point') return `${g.coordinates[1]!.toFixed(5)}, ${g.coordinates[0]!.toFixed(5)}`;
  return '';
}
