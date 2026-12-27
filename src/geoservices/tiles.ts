import { transformer } from '../geo/projection.ts';
import { t } from '../i18n.ts';
import type { TileLayer, TileSource } from '../types.ts';
import { all, fetchService, parseXml, serviceUrl } from './ows.ts';

/** Pixels per map tile. */
export const TILE = 512;
const WORLD = 20037508.342789244;
type Box = [west: number, south: number, east: number, north: number];
type Point = [x: number, y: number];

export function mercatorBox(z: number, x: number, y: number): Box {
  const size = (2 * WORLD) / 2 ** z;
  return [x * size - WORLD, WORLD - (y + 1) * size, (x + 1) * size - WORLD, WORLD - y * size];
}

const mercator = transformer('EPSG:3857');
/** From web mercator into another projection. */
export function fromMercator(crs: string): (p: Point) => Point {
  if (crs === 'EPSG:3857') return (p) => p;
  const target = transformer(crs);
  return ([x, y]) => target.forward(...mercator.inverse(x, y));
}

/** An image from the service, or null where it has none. */
async function image(url: string, signal: AbortSignal): Promise<ImageBitmap | null> {
  let r: Response;
  try {
    r = await fetchService(url, signal);
  } catch (e) {
    // Tile servers answer 404, 400 or 403 for tiles outside their area.
    if (/\b(400|403|404|204)\b/.test((e as Error).message) && !/GetMap/i.test(url)) return null;
    throw e;
  }
  if (r.status === 204) return null;
  const type = r.headers.get('content-type') ?? '';
  if (/xml|text|html/.test(type)) {
    parseXml(await r.text());
    throw new Error(t('The service did not send an image.'));
  }
  const blob = await r.blob();
  return blob.size ? createImageBitmap(blob) : null;
}

export const getMapUrl = (s: Extract<TileSource, { type: 'wms' }>, box: Box, width: number, height: number, more: Record<string, string | number> = {}) =>
  serviceUrl(s.url, {
    SERVICE: 'WMS', VERSION: '1.3.0', REQUEST: 'GetMap', LAYERS: s.layer, STYLES: '', CRS: s.crs, BBOX: box.join(','),
    WIDTH: width, HEIGHT: height, FORMAT: 'image/png', TRANSPARENT: 'TRUE', ...more,
  });

/** Draws one web-mercator tile from a service, whatever projection the service uses. */
export async function serviceTile(source: TileSource, z: number, x: number, y: number, signal: AbortSignal): Promise<ImageBitmap> {
  const box = mercatorBox(z, x, y);
  const canvas = new OffscreenCanvas(TILE, TILE);
  const blank = () => {
    canvas.getContext('2d');
    return canvas.transferToImageBitmap();
  };
  if (source.type === 'wms' && source.crs === 'EPSG:3857') return (await image(getMapUrl(source, box, TILE, TILE), signal)) ?? blank();

  const project = fromMercator(source.type === 'wms' ? source.crs : source.grid.crs);
  // Far out the two projections bend against each other, so the tile is drawn in small cells.
  const cells = z < 11 ? 8 : 1;
  const corner = (i: number, j: number): Point => project([box[0] + ((box[2] - box[0]) * i) / cells, box[3] - ((box[3] - box[1]) * j) / cells]);
  const grid = Array.from({ length: cells + 1 }, (_, j) => Array.from({ length: cells + 1 }, (__, i) => corner(i, j)));
  const xs = grid.flat().map((p) => p[0]);
  const ys = grid.flat().map((p) => p[1]);
  const [west, south, east, north] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  if (![west, south, east, north].every(Number.isFinite)) return blank();
  const size = TILE / cells;
  const middle = Math.floor(cells / 2);
  const [a, b] = [grid[middle]![0]!, grid[middle]![cells]!];
  const wanted = Math.hypot(b[0] - a[0], b[1] - a[1]) / TILE;

  // First the plain picture in the service's own projection, then one turn and stretch into the tile.
  let sheet: OffscreenCanvas | ImageBitmap;
  let origin: Point;
  let resolution = wanted;
  if (source.type === 'wms') {
    const [w, h] = [Math.ceil((east - west) / wanted), Math.ceil((north - south) / wanted)];
    const got = await image(getMapUrl(source, [west, north - h * wanted, west + w * wanted, north], w, h), signal);
    if (!got) return blank();
    sheet = got;
    origin = [west, north];
  } else {
    const level = source.grid.levels.find((l) => l.resolution <= wanted * 1.25) ?? source.grid.levels.at(-1)!;
    resolution = level.resolution;
    const [tw, th] = [level.tile[0] * resolution, level.tile[1] * resolution];
    const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
    const first: Point = [clamp(Math.floor((west - level.origin[0]) / tw), level.count[0]), clamp(Math.floor((level.origin[1] - north) / th), level.count[1])];
    const end: Point = [clamp(Math.floor((east - level.origin[0]) / tw) + 1, level.count[0]), clamp(Math.floor((level.origin[1] - south) / th) + 1, level.count[1])];
    const [columns, rows] = [end[0] - first[0], end[1] - first[1]];
    // Zoomed far out, a tile would need hundreds of small ones.
    if (columns <= 0 || rows <= 0 || columns * rows > 40) return blank();
    const whole = new OffscreenCanvas(columns * level.tile[0], rows * level.tile[1]);
    const ctx = whole.getContext('2d')!;
    await Promise.all(Array.from({ length: columns * rows }, async (_, i) => {
      const [c, r] = [i % columns, Math.floor(i / columns)];
      const url = source.grid.template.replace('{TileMatrix}', encodeURIComponent(level.id)).replace('{TileRow}', String(first[1] + r)).replace('{TileCol}', String(first[0] + c));
      const got = await image(url, signal);
      if (got) ctx.drawImage(got, c * level.tile[0], r * level.tile[1]);
    }));
    sheet = whole;
    origin = [level.origin[0] + first[0] * tw, level.origin[1] - first[1] * th];
  }

  // Over one cell the two projections differ by a turn, a stretch and a shift, to a fraction of a pixel.
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const [topLeft, topRight, bottomLeft] = [grid[j]![i]!, grid[j]![i + 1]!, grid[j + 1]![i]!];
      const [ux, uy] = [(topRight[0] - topLeft[0]) / size, (topRight[1] - topLeft[1]) / size];
      const [vx, vy] = [(bottomLeft[0] - topLeft[0]) / size, (bottomLeft[1] - topLeft[1]) / size];
      const det = ux * vy - vx * uy;
      const toCell = (dx: number, dy: number): Point => [(dx * vy - vx * dy) / det, (ux * dy - dx * uy) / det];
      const [right, down] = [toCell(resolution, 0), toCell(0, -resolution)];
      const shift = toCell(origin[0] - topLeft[0], origin[1] - topLeft[1]);
      ctx.save();
      ctx.beginPath();
      ctx.rect(i * size, j * size, size, size);
      ctx.clip();
      ctx.setTransform(right[0], right[1], down[0], down[1], i * size + shift[0], j * size + shift[1]);
      ctx.drawImage(sheet, 0, 0);
      ctx.restore();
    }
  }
  return canvas.transferToImageBitmap();
}

const answers = new Map<string, string>();
/** What a WMS knows about a point, as label and value. Empty when it says nothing. */
export async function featureInfo(layer: TileLayer, lng: number, lat: number, zoom: number, signal: AbortSignal): Promise<[string, unknown][]> {
  const s = layer.source;
  if (s.type !== 'wms') return [];
  const [x, y] = fromMercator(s.crs)(mercator.forward(lng, lat));
  const half = (50.5 * 2 * WORLD * Math.cos((lat * Math.PI) / 180)) / (TILE * 2 ** zoom);
  const known = answers.get(s.url);
  for (const format of known ? [known] : ['application/json', 'application/geo+json', 'text/plain', 'text/html']) {
    try {
      const r = await fetchService(getMapUrl(s, [x - half, y - half, x + half, y + half], 101, 101, {
        REQUEST: 'GetFeatureInfo', QUERY_LAYERS: s.layer, INFO_FORMAT: format, I: 50, J: 50, FEATURE_COUNT: 3,
      }), signal, 15);
      const body = await r.text();
      if (/<(\w+:)?(ServiceException|ExceptionReport)/.test(body)) continue;
      const rows = infoRows(body);
      if (rows) {
        answers.set(s.url, format);
        return rows;
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  return [];
}

/** Null when the text is not in a format we read. */
function infoRows(body: string): [string, unknown][] | null {
  const clean = body.trim();
  if (!clean) return [];
  if (clean.startsWith('{')) {
    try {
      const { features } = JSON.parse(clean) as { features?: { properties?: Record<string, unknown> }[] };
      return Object.entries(features?.[0]?.properties ?? {}).filter(([, v]) => v !== null && v !== '' && typeof v !== 'object');
    } catch {
      return null;
    }
  }
  if (clean.startsWith('<')) {
    const doc = new DOMParser().parseFromString(clean, 'text/html');
    const rows = all(doc, 'tr').map((r) => [...r.children].map((c) => c.textContent.trim()));
    // ArcGIS sends a header row and value rows; others send one label and value per row.
    const pairs = rows.length >= 2 && rows[0]!.length > 2 ? rows[0]!.map((k, i) => [k, rows[1]![i] ?? '']) : rows.filter((r) => r.length === 2);
    return pairs.filter(([k, v]) => k && v).slice(0, 25) as [string, string][];
  }
  return [...clean.matchAll(/^\s*([^=:\n]+?)\s*[=:]\s*'?(.*?)'?\s*$/gm)].map((m): [string, string] => [m[1]!, m[2]!])
    .filter(([k, v]) => v && !/^(GetFeatureInfo results|Layer|Feature \d*)/i.test(k)).slice(0, 25);
}
