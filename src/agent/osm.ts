import { VectorTile, classifyRings } from '@mapbox/vector-tile';
import * as turf from '@turf/turf';
import type { Feature, Polygon, Position } from 'geojson';
import { PbfReader } from 'pbf';
import { Pace } from '../geo/pace.ts';
import { AreaTest, cut, overlay, unionAll, type Area } from '../geo/tools.ts';
import type { BBox } from '../types.ts';
import { getLanguage, t } from '../i18n.ts';
import type { OsmKind } from './osmKinds.ts';

/**
 * Loads OpenStreetMap objects from the OpenFreeMap vector tiles, the same free service that draws
 * the basemap. Tiles arrive one by one, so the map can fill up while it works.
 */
const TILEJSON = 'https://tiles.openfreemap.org/planet';
const MAX_ZOOM = 14;
const MAX_TILES = 400;
export const MAX_OBJECTS = 150_000;
const PARALLEL = 8;

let template: Promise<string> | null = null;
const tileUrl = () => (template ??= fetch(TILEJSON)
  .then((r) => (r.ok ? (r.json() as Promise<{ tiles: string[] }>) : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then((j) => j.tiles[0]!)
  .catch((e: unknown) => {
    template = null;
    throw new Error(t('Could not reach OpenFreeMap, the source of the OpenStreetMap data. Check your connection.'), { cause: e });
  }));

const lonToX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const latToY = (lat: number, z: number) => {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};
const xToLon = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const yToLat = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

export interface Tile { z: number; x: number; y: number }

/** Tiles over an area, from its middle outwards, so the centre appears first. */
export function tilesFor(bbox: BBox, z: number): Tile[] {
  const [x0, x1] = [Math.floor(lonToX(bbox[0], z)), Math.floor(lonToX(bbox[2], z))];
  const [y0, y1] = [Math.floor(latToY(bbox[3], z)), Math.floor(latToY(bbox[1], z))];
  const [cx, cy] = [(lonToX(bbox[0], z) + lonToX(bbox[2], z)) / 2 - 0.5, (latToY(bbox[1], z) + latToY(bbox[3], z)) / 2 - 0.5];
  const last = 2 ** z - 1;
  const out: Tile[] = [];
  for (let x = Math.max(0, x0); x <= Math.min(last, x1); x++) for (let y = Math.max(0, y0); y <= Math.min(last, y1); y++) out.push({ z, x, y });
  return out.sort((a, b) => (a.x - cx) ** 2 + (a.y - cy) ** 2 - (b.x - cx) ** 2 - (b.y - cy) ** 2);
}
const countTiles = (b: BBox, z: number) =>
  (Math.floor(lonToX(b[2], z)) - Math.floor(lonToX(b[0], z)) + 1) * (Math.floor(latToY(b[1], z)) - Math.floor(latToY(b[3], z)) + 1);

const tileBox = ({ z, x, y }: Tile): BBox => [xToLon(x, z), yToLat(y + 1, z), xToLon(x + 1, z), yToLat(y, z)];

const NAMES = /^name[:_]/;
function clean(p: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (NAMES.test(k) || k === 'id' || k === 'layer' || k === 'rank') continue;
    if (k === 'render_height') out['height_m'] = v;
    else if (k !== 'render_min_height') out[k] = v;
  }
  return out;
}

type XY = { x: number; y: number };
/** The parts of a line inside the tile square. Tiles overlap a little, and lengths must not count twice. */
export function clipToTile(line: XY[], extent: number): XY[][] {
  const out: XY[][] = [];
  let current: XY[] = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    let [from, to] = [0, 1];
    for (const [p, q] of [[-dx, a.x], [dx, extent - a.x], [-dy, a.y], [dy, extent - a.y]] as const) {
      if (p === 0) {
        if (q < 0) to = -1;
      } else if (p < 0) from = Math.max(from, q / p);
      else to = Math.min(to, q / p);
    }
    if (from >= to) continue;
    const at = (u: number) => (u === 0 ? a : u === 1 ? b : { x: a.x + u * dx, y: a.y + u * dy });
    if (from > 0 || !current.length) {
      if (current.length > 1) out.push(current);
      current = [at(from)];
    }
    current.push(at(to));
    if (to < 1) {
      out.push(current);
      current = [];
    }
  }
  if (current.length > 1) out.push(current);
  return out;
}

/** Turns one tile into features. Polygons that reach over the tile edge come back separately. */
export function readTile(data: ArrayBuffer | Uint8Array, tile: Tile, kind: OsmKind): { whole: Feature[]; cut: Area[] } {
  const layer = new VectorTile(new PbfReader(data)).layers[kind.source];
  const whole: Feature[] = [];
  const crossing: Area[] = [];
  if (!layer) return { whole, cut: crossing };
  const e = layer.extent;
  const place = (p: XY): Position => [
    Number(xToLon(tile.x + p.x / e, tile.z).toFixed(7)), Number(yToLat(tile.y + p.y / e, tile.z).toFixed(7)),
  ];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    if (kind.keep && !kind.keep(f.properties)) continue;
    // Protected areas also come as label points, streets also as squares.
    if (f.type !== { point: 1, line: 2, area: 3 }[kind.shape]) continue;
    const properties = clean(f.properties);
    const geometry = f.loadGeometry();
    if (kind.shape === 'point') {
      for (const p of geometry.flat()) {
        if (p.x < 0 || p.y < 0 || p.x >= e || p.y >= e) continue;
        whole.push({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: place(p) } });
      }
    } else if (kind.shape === 'line') {
      for (const line of geometry) {
        for (const part of clipToTile(line, e)) whole.push({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: part.map(place) } });
      }
    } else {
      for (const rings of classifyRings(geometry)) {
        const feature: Feature<Polygon> = {
          type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: rings.map((r) => r.map(place)) },
        };
        const outer = rings[0]!;
        const outside = (p: XY) => p.x < 0 || p.y < 0 || p.x > e || p.y > e;
        if (outer.every((p) => p.x < 0) || outer.every((p) => p.y < 0) || outer.every((p) => p.x > e) || outer.every((p) => p.y > e)) continue;
        if (outer.some(outside)) crossing.push(feature);
        else whole.push(feature);
      }
    }
  }
  return { whole, cut: crossing };
}

interface Piece {
  feature: Area;
  box: BBox;
  /** Where the piece came from, or null once it is joined from several tiles. */
  tile: string | null;
}
/** Joins the pieces of polygons that tiles cut apart. Neighbours that only touch stay separate. */
export class Stitcher {
  private pieces: Piece[] = [];
  add(tile: Tile, incoming: Area[]): void {
    const key = `${tile.x}/${tile.y}`;
    for (const feature of incoming) {
      const piece: Piece = { feature, box: turf.bbox(feature) as BBox, tile: key };
      this.pieces = this.pieces.filter((old) => {
        if (old.tile === key) return true;
        let merged: Area | null = null;
        try {
          if (sameShape(piece, old)) merged = unionAll([old.feature, piece.feature]);
        } catch {
          // Two halves next to each other are better than no data at all.
        }
        if (!merged) return true;
        piece.feature = { ...merged, properties: old.feature.properties };
        piece.box = turf.bbox(merged) as BBox;
        piece.tile = null;
        return false;
      });
      this.pieces.push(piece);
    }
  }
  features = (): Area[] => this.pieces.map((p) => p.feature);
}
/** Tiles share one grid, so pieces of one shape overlap by the tile buffer and neighbours do not. */
function sameShape(a: Piece, b: Piece): boolean {
  if (a.box[0] > b.box[2] || b.box[0] > a.box[2] || a.box[1] > b.box[3] || b.box[1] > a.box[3]) return false;
  const shared = overlay('intersect', [a.feature, b.feature]);
  return !!shared && turf.area(shared) > 1.5;
}

export interface OsmResult { features: Feature[]; note: string | null }

export async function loadOsm(kind: OsmKind, bbox: BBox, area: Area, o: {
  signal: AbortSignal;
  onProgress: (tilesDone: number, tilesTotal: number, count: number) => void;
  /** Called now and then with everything found so far. */
  onPartial: (features: Feature[]) => void;
}): Promise<OsmResult> {
  let z = MAX_ZOOM;
  while (z > kind.minZoom && countTiles(bbox, z) > MAX_TILES / 2) z--;
  if (countTiles(bbox, z) > MAX_TILES * 4) throw new Error(t('This area is too large for {kind}. Choose a smaller place or zoom in.', { kind: t(kind.en) }));
  const test = new AreaTest(area);
  const tiles = tilesFor(bbox, z).filter((tile) => test.box(tileBox(tile)) !== 'out' || turf.booleanPointInPolygon(turf.pointOnFeature(area), turf.bboxPolygon(tileBox(tile))));
  if (tiles.length > MAX_TILES) throw new Error(t('This area is too large for {kind}. Choose a smaller place or zoom in.', { kind: t(kind.en) }));

  const url = await tileUrl();
  const whole: Feature[] = [];
  const stitcher = new Stitcher();
  // Objects are kept or dropped as a whole; roads, rivers and land areas are cut at the boundary.
  const objects = kind.shape === 'point' || kind.source === 'building';
  const inArea = (f: Feature): Feature[] => {
    if (!objects) return (turf.flatten(f as Feature<Polygon>).features as Feature[]).flatMap((p) => cut(p, test, true)).map((p) => ({ ...p, properties: f.properties }));
    if (f.geometry.type === 'Point') return test.contains(f.geometry.coordinates) ? [f] : [];
    const where = test.box(turf.bbox(f) as BBox);
    return where === 'in' || (where === 'cross' && test.contains(turf.pointOnFeature(f as Feature<Polygon>).geometry.coordinates)) ? [f] : [];
  };
  const all = () => [...whole, ...stitcher.features().flatMap(inArea)];
  let done = 0;
  let failed = 0;
  let full = false;
  const queue = [...tiles];
  const pace = new Pace();
  const work = async () => {
    for (let tile; !full && (tile = queue.shift()); ) {
      const address = url.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y));
      let data: ArrayBuffer | null = null;
      for (let attempt = 0; attempt < 3 && !data; attempt++) {
        o.signal.throwIfAborted();
        try {
          // Without a limit, one tile that never arrives would hold up everything.
          const r = await fetch(address, { signal: AbortSignal.any([o.signal, AbortSignal.timeout(20_000)]) });
          if (r.status === 404 || r.status === 204) break;
          if (r.ok) data = await r.arrayBuffer();
        } catch {
          o.signal.throwIfAborted();
        }
        if (!data && attempt < 2) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        else if (!data) failed++;
      }
      if (data?.byteLength) {
        const found = readTile(data, tile, kind);
        const inside = test.box(tileBox(tile)) === 'in';
        for (const f of found.whole) {
          if (inside) whole.push(f);
          else whole.push(...inArea(f));
        }
        stitcher.add(tile, found.cut);
      }
      done++;
      if (whole.length > MAX_OBJECTS) full = true;
      o.onProgress(done, tiles.length, whole.length);
      if (whole.length) pace.redraw(() => o.onPartial(all()));
      await pace.breathe();
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  if (failed === tiles.length) throw new Error(t('Could not reach OpenFreeMap, the source of the OpenStreetMap data. Check your connection.'));
  const notes = [
    failed ? t('{n} map tiles could not be loaded, so parts are missing.', { n: failed }) : '',
    full ? t('Stopped at {n} objects, so parts are missing. Choose a smaller area.', { n: MAX_OBJECTS.toLocaleString(getLanguage()) }) : '',
    z < MAX_ZOOM ? t('The area is large, so small objects are left out and shapes are simplified.') : '',
  ].filter(Boolean);
  return { features: all(), note: notes.join(' ') || null };
}
