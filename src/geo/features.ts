import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import type { BBox, Field } from '../types.ts';

type FC = FeatureCollection<Geometry | null>;

const GEOMETRY_TYPES = new Set([
  'Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon',
  'GeometryCollection',
]);

/** Accepts any GeoJSON object and returns a FeatureCollection. */
export function toFeatureCollection(input: unknown): FC {
  const obj = typeof input === 'string' ? (JSON.parse(input) as unknown) : input;
  if (Array.isArray(obj)) {
    return { type: 'FeatureCollection', features: obj.flatMap((o) => toFeatureCollection(o).features) };
  }
  const o = obj as { type?: string; features?: unknown } | null;
  if (o?.type === 'FeatureCollection' && Array.isArray(o.features)) {
    return {
      type: 'FeatureCollection',
      features: (o.features as Feature<Geometry | null>[]).map((f) => ({
        ...f,
        // A box that a file brings along can be wrong or in other coordinates, and Turf would trust it.
        bbox: undefined,
        geometry: f.geometry ?? null,
        properties: f.properties ?? {},
      })),
    };
  }
  if (o?.type === 'Feature') {
    const f = o as unknown as Feature<Geometry | null>;
    return { type: 'FeatureCollection', features: [{ ...f, properties: f.properties ?? {} }] };
  }
  if (o?.type && GEOMETRY_TYPES.has(o.type)) {
    return {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: o as unknown as Geometry }],
    };
  }
  throw new Error('This is not GeoJSON. Expected a FeatureCollection, a Feature or a geometry.');
}

export function eachPosition(geometry: Geometry | null, visit: (p: Position) => void): void {
  if (!geometry) return;
  if (geometry.type === 'GeometryCollection') {
    for (const g of geometry.geometries) eachPosition(g, visit);
    return;
  }
  const walk = (c: unknown): void => {
    if (!Array.isArray(c) || c.length === 0) return;
    if (typeof c[0] === 'number') visit(c as Position);
    else for (const item of c) walk(item);
  };
  walk(geometry.coordinates);
}

export function bboxOf(data: FC): BBox | null {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const f of data.features) {
    eachPosition(f.geometry, (p) => {
      const [x, y] = p as [number, number];
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
    });
  }
  return Number.isFinite(w) && Number.isFinite(s) ? [w, s, e, n] : null;
}

/** GeoJSON is always lon/lat. Out-of-range values mean the source was in a projected CRS. */
export function assertLonLat(bbox: BBox | null): void {
  if (!bbox) return;
  const [w, s, e, n] = bbox;
  if (w < -540 || e > 540 || s < -90.01 || n > 90.01) {
    throw new Error(
      `The coordinates (${w.toFixed(1)}, ${s.toFixed(1)} to ${e.toFixed(1)}, ${n.toFixed(1)}) are not ` +
        'longitude and latitude. Convert the data to EPSG:4326 first, for example with gdf.to_crs(4326).',
    );
  }
}

const typeOf = (v: unknown): Field['type'] =>
  typeof v === 'number' || typeof v === 'bigint'
    ? 'number'
    : typeof v === 'boolean'
      ? 'boolean'
      : typeof v === 'string'
        ? 'string'
        : 'mixed';

export function fieldsOf(data: FC): Field[] {
  const types = new Map<string, Field['type'] | null>();
  const step = Math.max(1, Math.floor(data.features.length / 2000));
  for (let i = 0; i < data.features.length; i += step) {
    for (const [key, value] of Object.entries(data.features[i]!.properties ?? {})) {
      const seen = types.get(key);
      if (value == null) {
        if (seen === undefined) types.set(key, null);
      } else {
        const t = typeOf(value);
        types.set(key, seen == null || seen === t ? t : 'mixed');
      }
    }
  }
  return [...types].map(([name, type]) => ({ name, type: type ?? 'mixed' }));
}

export function geometryTypesOf(data: FC): string[] {
  const out = new Set<string>();
  for (const f of data.features) if (f.geometry) out.add(f.geometry.type);
  return [...out];
}

export const isPointLayer = (types: string[]) =>
  types.length > 0 && types.every((t) => t === 'Point' || t === 'MultiPoint');

/** Turns a layer name into a table name that needs no quotes in SQL. */
export function tableName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug) return 'layer';
  return /^[0-9]/.test(slug) ? `t_${slug}` : slug;
}

export function unique(base: string, taken: ReadonlySet<string>, join: string): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${join}${i}`)) return `${base}${join}${i}`;
}
