import * as turf from '@turf/turf';
import type { Feature, Geometry, Position } from 'geojson';
import { eachPosition } from '../geo/features.ts';
import { Pace } from '../geo/pace.ts';
import { resolveCrs, transformer, type Transform } from '../geo/projection.ts';
import type { Area } from '../geo/tools.ts';
import { getLanguage, t } from '../i18n.ts';
import type { BBox } from '../types.ts';
import { all, capabilities, child, epsgOf, fetchService, parseXml, serviceUrl } from './ows.ts';
import type { ServiceLayer } from './types.ts';

/** More would make the page slow, or crash it. Detailed outlines reach the limit on points first. */
const MAX_FEATURES = 150_000;
const MAX_POINTS = 2_000_000;
const PAGE = 2000;

export interface Job {
  signal: AbortSignal;
  /** Every feature so far, and the total if the service knows it. */
  onPart: (features: Feature[], total: number | null) => void;
}

export interface Loaded { features: Feature[]; note: string; /** Some of the objects are missing. */ partial: boolean }

/** True once more objects would be too many. */
export const stopped = (received: number, points: number, total: number | null = null) => points > MAX_POINTS || (received >= MAX_FEATURES && (total === null || total > received));
export const stoppedNote = (n: number, total: number | null) =>
  t('Stopped at {n} of {total} objects. Choose a smaller area for the rest.', { n: n.toLocaleString(getLanguage()), total: total?.toLocaleString(getLanguage()) ?? '?' });

/** Collects the objects that touch an area, with their coordinates turned into longitude and latitude. */
export function collector(area: Area | null, place: Transform, signal: AbortSignal) {
  const pace = new Pace();
  const inside = area && areaTest(area);
  const features: Feature[] = [];
  let [points, missing] = [0, 0];
  return {
    features,
    points: () => points,
    /** Objects without a shape. */
    missing: () => missing,
    async take(raw: Feature[], redraw?: () => void) {
      for (const f of raw) {
        if (!f.geometry) {
          missing++;
          continue;
        }
        if (points > MAX_POINTS) break;
        // A box that came along is still in the old coordinates, and would be trusted.
        const { bbox: _, ...rest } = f;
        const g = { ...rest, type: 'Feature' as const, properties: plain(f.properties), geometry: moved(f.geometry, place) };
        if (!inside || inside(g)) {
          features.push(g);
          eachPosition(g.geometry, () => points++);
        }
        await pace.breathe();
        signal.throwIfAborted();
      }
      if (redraw) pace.redraw(redraw);
    },
  };
}

/** Loads the features of a WFS layer in longitude and latitude, page by page. */
export async function loadWfs(layer: ServiceLayer, area: Area | null, { signal, onPart }: Job): Promise<Loaded> {
  const doc = await capabilities(layer.url, 'WFS');
  const type = all(doc, 'FeatureType').find((n) => {
    const name = child(n, 'Name')?.textContent.trim();
    return name === layer.name || name?.split(':').pop() === layer.name;
  });
  if (!type) throw new Error(t('The service has no layer called "{name}" any more.', { name: layer.name }));
  const version = doc.documentElement.getAttribute('version') ?? '2.0.0';
  const v2 = version.startsWith('2');
  const crsList = [...type.children].filter((c) => /^(Default|Other)?(CRS|SRS)$/.test(c.localName)).map((c) => c.textContent.trim());
  const crs = [2056, 21781].map((code) => crsList.find((c) => epsgOf(c) === code)).find(Boolean) ?? crsList.find(known) ?? 'EPSG:4326';
  const code = epsgOf(crs);
  const formats = [...all(type, 'Format'), ...all(doc, 'Parameter').filter((p) => /^outputFormat$/i.test(p.getAttribute('name') ?? '')).flatMap((p) => all(p, 'Value'))]
    .map((f) => f.textContent.trim());
  const json = formats.find((f) => /geo\+?json/i.test(f)) ?? formats.find((f) => /json/i.test(f) && !/jsonp|javascript/i.test(f));

  const params = {
    SERVICE: 'WFS', VERSION: version, REQUEST: 'GetFeature', [v2 ? 'TYPENAMES' : 'TYPENAME']: child(type, 'Name')!.textContent.trim(), SRSNAME: crs,
    ...(area ? { BBOX: bboxParam(turf.bbox(area) as BBox, crs, code) } : {}),
  };
  let total: number | null = null;
  try {
    const answer = parseXml(await (await fetchService(serviceUrl(layer.url, { ...params, RESULTTYPE: 'hits' }), signal)).text()).documentElement;
    const n = Number(answer.getAttribute('numberMatched') ?? answer.getAttribute('numberOfFeatures') ?? NaN);
    if (Number.isFinite(n)) total = n;
  } catch {
    signal.throwIfAborted();
  }
  if (total === 0) return { features: [], note: '', partial: false };

  const place = reader(code, /^urn|^http/i.test(crs), layer.bbox);
  const page = async (start: number, count: number | null) => {
    const text = await (await fetchService(serviceUrl(layer.url, {
      ...params, ...(json ? { OUTPUTFORMAT: json } : {}),
      ...(count ? { [v2 ? 'COUNT' : 'MAXFEATURES']: count } : {}), ...(start ? { STARTINDEX: start } : {}),
    }), signal, 120)).text();
    return /^\s*\{/.test(text) ? ((JSON.parse(text) as { features?: Feature[] }).features ?? []) : readGml(parseXml(text), child(type, 'Name')!.textContent.trim());
  };

  let { take, features, points } = collector(area, place, signal);
  let received = 0;
  let first = '';
  for (;;) {
    let raw = await page(received, PAGE);
    const mark = raw.length ? JSON.stringify([raw[0]!.id, raw[0]!.properties, raw[0]!.geometry]) : '';
    if (received && mark === first) {
      // The service ignores the start of the page, so take everything at once.
      raw = await page(0, null);
      ({ take, features, points } = collector(area, place, signal));
      await take(raw);
      break;
    }
    first ||= mark;
    if (!raw.length) break;
    received += raw.length;
    await take(raw, () => onPart(features, total));
    if ((total !== null && received >= total) || (total === null && raw.length < 100) || stopped(received, points())) break;
  }
  const partial = stopped(received, points(), total);
  return { features, note: partial ? stoppedNote(features.length, total) : '', partial };
}

function known(crs: string): boolean {
  try {
    return !!resolveCrs(`EPSG:${epsgOf(crs)}`);
  } catch {
    return false;
  }
}

function bboxParam(box: BBox, crs: string, code: number): string {
  if (code === 4326) return [...(/^urn|^http/i.test(crs) && !/CRS:?84/i.test(crs) ? [box[1], box[0], box[3], box[2]] : box), crs].join(',');
  const { forward } = transformer(`EPSG:${code}`);
  const corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].map(([x, y]) => forward(x!, y!));
  const [xs, ys] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), crs].map((v) => (typeof v === 'number' ? v.toFixed(1) : v)).join(',');
}

/**
 * Turns the coordinates of an answer into longitude and latitude. Services answer in degrees although asked for
 * metres, or swap the axes, so this goes by the size of the numbers.
 */
export function reader(code: number, formal: boolean, bbox: BBox | null): Transform {
  const lv95 = transformer('EPSG:2056').inverse;
  const lv03 = transformer('EPSG:21781').inverse;
  const other = Number.isFinite(code) && code !== 4326 ? transformer(`EPSG:${code}`).inverse : null;
  const swiss = code === 2056 || code === 21781;
  const within = (x: number, y: number) => !!bbox && x >= bbox[0] - 0.5 && x <= bbox[2] + 0.5 && y >= bbox[1] - 0.5 && y <= bbox[3] + 0.5;
  return (x, y) => {
    if (Math.abs(x) <= 180 && Math.abs(y) <= 180) {
      const swapped = Math.abs(y) > 90 || (swiss ? x > 40 && y < 20 : within(y, x) ? !within(x, y) : formal && !bbox);
      return swapped ? [y, x] : [x, y];
    }
    if (!swiss && other) return other(x, y);
    const [east, north] = x > y ? [x, y] : [y, x];
    return east > 2_000_000 ? lv95(east, north) : lv03(east, north);
  };
}

type Nested = Position | Nested[];
function moved(g: Geometry, place: Transform): Geometry {
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map((x) => moved(x, place)) };
  const walk = (c: Nested): Nested => (typeof c[0] === 'number' ? place(c[0], c[1] as number) : (c as Nested[]).map(walk));
  return { type: g.type, coordinates: walk(g.coordinates as Nested) } as Geometry;
}
const plain = (p: Feature['properties']) =>
  Object.fromEntries(Object.entries(p ?? {}).filter(([k, v]) => k !== 'boundedBy' && (v === null || typeof v !== 'object')));

/** Tells whether a feature touches an area, with a quick look at the boxes first. */
function areaTest(area: Area): (f: Feature) => boolean {
  const [w, s, e, n] = turf.bbox(area) as BBox;
  const corners = area.geometry.type === 'Polygon' && area.geometry.coordinates.length === 1 && area.geometry.coordinates[0]!.length === 5;
  return (f) => {
    const b = turf.bbox(f);
    if (b[0]! > e || b[2]! < w || b[1]! > n || b[3]! < s) return false;
    if (corners) return true;
    try {
      return turf.booleanIntersects(f as never, area as never);
    } catch {
      return true;
    }
  };
}

/* ---------- GML ---------- */

const GEOMETRY = /^(Point|LineString|Curve|Polygon|Surface|MultiPoint|MultiCurve|MultiLineString|MultiSurface|MultiPolygon|MultiGeometry|CompositeCurve|CompositeSurface|PolyhedralSurface)$/;

/** Reads the features of a GML 2 or 3 answer. Arcs become straight pieces between their given points. */
export function readGml(doc: Document, typeName: string): Feature[] {
  const local = typeName.split(':').pop()!;
  return all(doc, local).filter((n) => /member/i.test(n.parentElement?.localName ?? '')).map((node) => {
    const properties: Record<string, unknown> = {};
    let geometry: Geometry | null = null;
    for (const c of node.children) {
      if (c.localName === 'boundedBy') continue;
      const g = [...c.children].find((x) => GEOMETRY.test(x.localName));
      if (g) geometry ??= gmlGeometry(g);
      else if (!c.children.length) properties[c.localName] = value(c.textContent.trim());
    }
    return { type: 'Feature', ...(node.getAttribute('gml:id') ? { id: node.getAttribute('gml:id')! } : {}), properties, geometry: geometry as Geometry };
  });
}
/** Numbers become numbers, but codes with a leading zero stay text. */
const value = (s: string) => (s === '' ? null : /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(s) ? Number(s) : s);

function positions(node: Element): Position[] {
  const lists = all(node, 'posList');
  const out: Position[] = [];
  if (lists.length) {
    for (const l of lists) {
      const size = Number(l.getAttribute('srsDimension') ?? l.closest('[srsDimension]')?.getAttribute('srsDimension') ?? 2) || 2;
      const v = l.textContent.trim().split(/\s+/).map(Number);
      for (let i = 0; i + 1 < v.length; i += size) {
        const p: Position = [v[i]!, v[i + 1]!];
        const last = out.at(-1);
        if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
      }
    }
    return out;
  }
  const points = [...all(node, 'pos'), ...all(node, 'coordinates')];
  for (const p of points) {
    if (p.localName === 'pos') out.push(p.textContent.trim().split(/\s+/).map(Number).slice(0, 2));
    else for (const pair of p.textContent.trim().split(/\s+/)) out.push(pair.split(',').map(Number).slice(0, 2));
  }
  return out;
}

function gmlGeometry(node: Element): Geometry | null {
  const kind = node.localName;
  const rings = (n: Element) => [...all(n, 'exterior'), ...all(n, 'outerBoundaryIs'), ...all(n, 'interior'), ...all(n, 'innerBoundaryIs')].map(positions).filter((r) => r.length > 3);
  if (kind === 'Point') return { type: 'Point', coordinates: positions(node)[0]! };
  if (kind === 'MultiPoint') return { type: 'MultiPoint', coordinates: positions(node) };
  if (/Polygon|Surface/.test(kind)) {
    const parts = kind === 'Polygon' ? [node] : [...all(node, 'Polygon'), ...all(node, 'PolygonPatch')];
    const polygons = parts.map(rings).filter((r) => r.length);
    if (!polygons.length) return null;
    return polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0]! } : { type: 'MultiPolygon', coordinates: polygons };
  }
  if (kind === 'LineString' || kind === 'Curve') return { type: 'LineString', coordinates: positions(node) };
  if (kind === 'MultiGeometry') {
    const parts = [...node.children].flatMap((m) => [...m.children]).map(gmlGeometry).filter((g) => g !== null);
    return parts.length ? { type: 'GeometryCollection', geometries: parts } : null;
  }
  const lines = [...all(node, 'LineString'), ...all(node, 'Curve')].map(positions).filter((l) => l.length > 1);
  if (!lines.length) return null;
  return lines.length === 1 ? { type: 'LineString', coordinates: lines[0]! } : { type: 'MultiLineString', coordinates: lines };
}
