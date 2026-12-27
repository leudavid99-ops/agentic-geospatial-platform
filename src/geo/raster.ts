import { fromBlob, fromUrl, Pool, type GeoTIFF, type GeoTIFFImage } from 'geotiff';
import { toProj4 } from 'geotiff-geokeys-to-proj4';
import { signUrl } from '../stac/sign.ts';
import type { BBox, RasterArray, RasterSource, RasterStyle } from '../types.ts';
import { transformer, xToLon, yToLat, type Transform } from './projection.ts';
import { rampTable } from './ramps.ts';

type Window = [x0: number, y0: number, x1: number, y1: number];
interface Level {
  width: number;
  height: number;
  /** Reads 0-based samples. The result has one array per sample, sized `out` or the window. */
  read(win: Window, samples: number[], signal?: AbortSignal, out?: [number, number]): Promise<ArrayLike<number>[]>;
}
/** One raster grid with its overviews, whatever it was opened from. */
export interface Reader {
  width: number;
  height: number;
  samples: number;
  crs: string;
  eightBit: boolean;
  nodata: number | null;
  bounds: [number, number, number, number];
  bbox: BBox;
  /** Full resolution first. */
  levels: Level[];
  toPixel: Transform;
}
export interface OpenRaster {
  readers: Reader[];
  bandCount: number;
  bbox: BBox;
}

let pool: Pool | null = null;
const decoders = () => (pool ??= new Pool(Math.min(4, navigator.hardwareConcurrency || 2)));

function makeReader(o: Omit<Reader, 'bbox' | 'toPixel'> & { unit?: [number, number] }): Reader {
  const { forward, inverse } = transformer(o.crs);
  const [xmin, ymin, xmax, ymax] = o.bounds;
  const [ux, uy] = o.unit ?? [1, 1];
  const sx = o.width / (xmax - xmin);
  const sy = o.height / (ymax - ymin);
  const toPixel: Transform = (lon, lat) => {
    const [x, y] = forward(lon, lat);
    return [(x / ux - xmin) * sx, (ymax - y / uy) * sy];
  };
  // Straight edges in the source CRS are curved in lon/lat, so walk along them.
  const bbox: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i <= 16; i++) {
    const x = xmin + ((xmax - xmin) * i) / 16;
    const y = ymin + ((ymax - ymin) * i) / 16;
    for (const [px, py] of [[x, ymin], [x, ymax], [xmin, y], [xmax, y]] as const) {
      const [lon, lat] = inverse(px * ux, py * uy);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      bbox[0] = Math.min(bbox[0], lon);
      bbox[1] = Math.min(bbox[1], lat);
      bbox[2] = Math.max(bbox[2], lon);
      bbox[3] = Math.max(bbox[3], lat);
    }
  }
  return { ...o, bbox, toPixel };
}

async function readTiff(tiff: GeoTIFF): Promise<Reader> {
  const main = await tiff.getImage(0);
  const keys = main.getGeoKeys();
  if (!keys || Object.keys(keys).length === 0) {
    throw new Error('This TIFF has no georeferencing, so it cannot be placed on the map.');
  }
  const projection = toProj4(keys as Parameters<typeof toProj4>[0]);
  const [width, height] = [main.getWidth(), main.getHeight()];
  const images: GeoTIFFImage[] = [main];
  const count = await tiff.getImageCount();
  for (let i = 1; i < count; i++) {
    const image = await tiff.getImage(i);
    const subfile = Number(image.fileDirectory.getValue('NewSubfileType') ?? 0);
    const sameShape = Math.abs(image.getWidth() / width - image.getHeight() / height) < 0.02;
    // Bit 1 marks a reduced-resolution copy and bit 4 marks a transparency mask.
    if ((subfile & 1) === 1 && (subfile & 4) === 0 && sameShape) images.push(image);
  }
  images.sort((a, b) => b.getWidth() - a.getWidth());
  const c = projection.conversionParameters;
  return makeReader({
    width,
    height,
    samples: main.getSamplesPerPixel(),
    crs: projection.proj4,
    eightBit: main.getBitsPerSample() === 8 && main.getSampleFormat() === 1,
    nodata: main.getGDALNoData(),
    bounds: main.getBoundingBox() as Reader['bounds'],
    unit: [c.x, c.y],
    levels: images.map((image) => ({
      width: image.getWidth(),
      height: image.getHeight(),
      read: async (window, samples, signal, out) =>
        (await image.readRasters({
          window, samples, signal, pool: decoders(), interleave: false,
          ...(out ? { width: out[0], height: out[1], resampleMethod: 'nearest' } : {}),
        })) as unknown as ArrayLike<number>[],
    })),
  });
}

function readArray(a: RasterArray): Reader {
  return makeReader({
    width: a.width, height: a.height, samples: a.bands.length, crs: a.crs,
    eightBit: false, nodata: null, bounds: a.bounds,
    levels: [{
      width: a.width,
      height: a.height,
      read: async ([x0, y0, x1, y1], samples, _signal, out) => {
        const [w, h] = out ?? [x1 - x0, y1 - y0];
        return samples.map((s) => {
          const src = a.bands[s]!;
          const dst = new Float32Array(w * h);
          for (let y = 0; y < h; y++) {
            const sy = y0 + Math.min(y1 - y0 - 1, Math.floor(((y + 0.5) * (y1 - y0)) / h));
            for (let x = 0; x < w; x++) {
              const sx = x0 + Math.min(x1 - x0 - 1, Math.floor(((x + 0.5) * (x1 - x0)) / w));
              dst[y * w + x] = src[sy * a.width + sx]!;
            }
          }
          return dst;
        });
      },
    }],
  });
}

const open = new Map<string, { reader: Promise<Reader>; expires: number }>();

function openUrl(url: string, sign: boolean): Promise<Reader> {
  const cached = open.get(url);
  if (cached && cached.expires > Date.now()) return cached.reader;
  const entry = { reader: null as unknown as Promise<Reader>, expires: Infinity };
  entry.reader = (async () => {
    let href = url;
    if (sign) {
      const signed = await signUrl(url);
      href = signed.href;
      entry.expires = signed.expires;
    }
    try {
      return await readTiff(await fromUrl(href, { allowFullFile: false }));
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      throw new Error(
        /fetch|network|load failed/i.test(why)
          ? `Could not read ${url}. The server may not allow requests from browsers (CORS), or the address is wrong.`
          : `Could not read ${url}: ${why}`,
      );
    }
  })();
  entry.reader.catch(() => open.delete(url));
  open.set(url, entry);
  return entry.reader;
}

const local = new WeakMap<object, Promise<Reader>>();
const remember = (key: object, make: () => Promise<Reader>) => {
  let r = local.get(key);
  if (!r) local.set(key, (r = make()));
  return r;
};

export async function openRaster(source: RasterSource): Promise<OpenRaster> {
  const readers =
    source.type === 'cog'
      ? await Promise.all(source.urls.map((u) => openUrl(u, source.sign === 'planetary-computer')))
      : source.type === 'file'
        ? [await remember(source.file, async () => readTiff(await fromBlob(source.file)))]
        : [await remember(source.array, async () => readArray(source.array))];
  return {
    readers,
    bandCount: readers.length > 1 ? readers.length : readers[0]!.samples,
    bbox: readers[0]!.bbox,
  };
}

/** Groups 1-based bands by the reader that holds them. */
function locate(raster: OpenRaster, bands: number[]) {
  return bands.map((band) => {
    if (!Number.isInteger(band) || band < 1 || band > raster.bandCount) {
      throw new Error(`Band ${band} does not exist. This image has ${raster.bandCount} band${raster.bandCount === 1 ? '' : 's'}, counted from 1.`);
    }
    return raster.readers.length > 1
      ? { reader: raster.readers[band - 1]!, sample: 0 }
      : { reader: raster.readers[0]!, sample: band - 1 };
  });
}
export const checkBands = (raster: OpenRaster, bands: number[]) => void locate(raster, bands);

/** Coarsest level that still has about one source pixel per output pixel. */
function pickLevel(reader: Reader, sourcePerOutput: number): Level {
  let best = reader.levels[0]!;
  for (const level of reader.levels) if (reader.width / level.width <= sourcePerOutput * 1.25) best = level;
  return best;
}

const GRID = 16;
export const TILE = 256;

/** Samples one tile. Missing pixels are NaN. */
async function sampleTile(
  reader: Reader, samples: number[], z: number, x: number, y: number,
  nodata: number | null, signal?: AbortSignal,
): Promise<Float32Array[]> {
  const n = 2 ** z;
  const out = samples.map(() => new Float32Array(TILE * TILE).fill(NaN));
  // Reproject a coarse grid and interpolate inside it. This stays well under a pixel of error.
  const px = new Float64Array((GRID + 1) ** 2);
  const py = new Float64Array((GRID + 1) ** 2);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let j = 0; j <= GRID; j++) {
    const lat = yToLat((y + j / GRID) / n);
    for (let i = 0; i <= GRID; i++) {
      const [sx, sy] = reader.toPixel(xToLon((x + i / GRID) / n), lat);
      const k = j * (GRID + 1) + i;
      px[k] = sx;
      py[k] = sy;
      if (sx < x0) x0 = sx;
      if (sx > x1) x1 = sx;
      if (sy < y0) y0 = sy;
      if (sy > y1) y1 = sy;
    }
  }
  if (!Number.isFinite(x0 + y0 + x1 + y1)) return out;
  if (x1 <= 0 || y1 <= 0 || x0 >= reader.width || y0 >= reader.height) return out;

  const level = pickLevel(reader, Math.max(x1 - x0, y1 - y0) / TILE);
  const fx = level.width / reader.width;
  const fy = level.height / reader.height;
  const win: Window = [
    Math.max(0, Math.floor(x0 * fx)), Math.max(0, Math.floor(y0 * fy)),
    Math.min(level.width, Math.ceil(x1 * fx) + 1), Math.min(level.height, Math.ceil(y1 * fy) + 1),
  ];
  const w = win[2] - win[0];
  if (w <= 0 || win[3] <= win[1]) return out;
  const data = await level.read(win, samples, signal);

  const cell = TILE / GRID;
  for (let ty = 0; ty < TILE; ty++) {
    const gy = (ty + 0.5) / cell;
    const j = Math.floor(gy);
    const v = gy - j;
    for (let tx = 0; tx < TILE; tx++) {
      const gx = (tx + 0.5) / cell;
      const i = Math.floor(gx);
      const u = gx - i;
      const k = j * (GRID + 1) + i;
      const m = k + GRID + 1;
      const sx = ((px[k]! * (1 - u) + px[k + 1]! * u) * (1 - v) + (px[m]! * (1 - u) + px[m + 1]! * u) * v) * fx;
      const sy = ((py[k]! * (1 - u) + py[k + 1]! * u) * (1 - v) + (py[m]! * (1 - u) + py[m + 1]! * u) * v) * fy;
      const cx = Math.floor(sx);
      const cy = Math.floor(sy);
      if (cx < win[0] || cy < win[1] || cx >= win[2] || cy >= win[3]) continue;
      const at = (cy - win[1]) * w + (cx - win[0]);
      for (let b = 0; b < data.length; b++) {
        const value = data[b]![at]!;
        if (value !== nodata) out[b]![ty * TILE + tx] = value;
      }
    }
  }
  return out;
}

async function sampleBands(
  raster: OpenRaster, style: RasterStyle, z: number, x: number, y: number, signal?: AbortSignal,
): Promise<Float32Array[]> {
  const refs = locate(raster, style.bands);
  if (raster.readers.length === 1) {
    const reader = raster.readers[0]!;
    return sampleTile(reader, refs.map((r) => r.sample), z, x, y, style.nodata ?? reader.nodata, signal);
  }
  return Promise.all(
    refs.map(async ({ reader }) => (await sampleTile(reader, [0], z, x, y, style.nodata ?? reader.nodata, signal))[0]!),
  );
}

export function colorize(bands: Float32Array[], style: RasterStyle, range: [number, number]): Uint8ClampedArray<ArrayBuffer> {
  const size = bands[0]!.length;
  const rgba = new Uint8ClampedArray(size * 4);
  const [lo, hi] = range;
  const span = hi - lo || 1;
  const { scale, offset } = style;
  if (style.mode === 'rgb') {
    for (let i = 0; i < size; i++) {
      let seen = false;
      for (let c = 0; c < 3; c++) {
        const raw = bands[Math.min(c, bands.length - 1)]![i]!;
        if (Number.isNaN(raw)) continue;
        seen = true;
        rgba[i * 4 + c] = ((raw * scale + offset - lo) / span) * 255;
      }
      if (seen) rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }
  const table = rampTable(style.ramp);
  const nd = style.mode === 'normalized-difference';
  for (let i = 0; i < size; i++) {
    let v = bands[0]![i]! * scale + offset;
    if (nd) {
      const b = bands[1]![i]! * scale + offset;
      v = v + b === 0 ? NaN : (v - b) / (v + b);
    }
    if (Number.isNaN(v)) continue;
    const t = Math.max(0, Math.min(255, Math.round(((v - lo) / span) * 255))) * 3;
    rgba[i * 4] = table[t]!;
    rgba[i * 4 + 1] = table[t + 1]!;
    rgba[i * 4 + 2] = table[t + 2]!;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

export async function renderTile(
  raster: OpenRaster, style: RasterStyle, range: [number, number],
  z: number, x: number, y: number, signal?: AbortSignal,
): Promise<ImageBitmap> {
  const bands = await sampleBands(raster, style, z, x, y, signal);
  return createImageBitmap(new ImageData(colorize(bands, style, range), TILE, TILE));
}

/** The display range: the one in the style, or a 2–98 % stretch from the smallest overview. */
export async function displayRange(raster: OpenRaster, style: RasterStyle): Promise<[number, number]> {
  if (style.range) return style.range;
  const refs = locate(raster, style.bands);
  if (style.mode === 'rgb' && refs.every((r) => r.reader.eightBit) && style.scale === 1) return [0, 255];
  const size = Math.min(256, ...refs.map((r) => Math.max(r.reader.levels.at(-1)!.width, 1)));
  const grids = await Promise.all(
    refs.map(async ({ reader, sample }) => {
      const level = reader.levels.at(-1)!;
      const data = (await level.read([0, 0, level.width, level.height], [sample], undefined, [size, size]))[0]!;
      const nodata = style.nodata ?? reader.nodata;
      return Float32Array.from(data, (v) => (v === nodata ? NaN : v * style.scale + style.offset));
    }),
  );
  const values =
    style.mode === 'normalized-difference'
      ? grids[0]!.map((a, i) => (a - grids[1]![i]!) / (a + grids[1]![i]!))
      : Float32Array.from(grids.flatMap((g) => [...g]));
  const sorted = values.filter((v) => Number.isFinite(v)).sort();
  if (sorted.length === 0) return [0, 1];
  const lo = sorted[Math.floor(sorted.length * 0.02)]!;
  const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))]!;
  return hi > lo ? [lo, hi] : [lo, lo + 1];
}

/** Pixel values under a point, for the inspector. */
export async function valuesAt(raster: OpenRaster, style: RasterStyle, lon: number, lat: number) {
  const refs = locate(raster, style.bands);
  return Promise.all(
    refs.map(async ({ reader, sample }, i) => {
      const [x, y] = reader.toPixel(lon, lat).map(Math.floor) as [number, number];
      if (!(x >= 0 && y >= 0 && x < reader.width && y < reader.height)) return null;
      const raw = (await reader.levels[0]!.read([x, y, x + 1, y + 1], [sample]))[0]![0]!;
      if (raw === (style.nodata ?? reader.nodata)) return null;
      return { band: style.bands[i]!, value: raw * style.scale + style.offset };
    }),
  );
}

/** Reads part of an image as arrays, for Python. Bands share the grid of the first one. */
export async function readRegion(
  raster: OpenRaster, bands: number[], bbox: BBox | null, maxSize: number,
): Promise<RasterArray & { nodata: number | null }> {
  const refs = locate(raster, bands);
  const base = refs[0]!.reader;
  let [x0, y0, x1, y1] = [0, 0, base.width, base.height];
  if (bbox) {
    const [w, s, e, n] = bbox;
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i <= 8; i++) {
      const lon = w + ((e - w) * i) / 8;
      const lat = s + ((n - s) * i) / 8;
      for (const [a, b] of [[lon, s], [lon, n], [w, lat], [e, lat]] as const) {
        const [px, py] = base.toPixel(a, b);
        xs.push(px);
        ys.push(py);
      }
    }
    x0 = Math.max(0, Math.floor(Math.min(...xs)));
    y0 = Math.max(0, Math.floor(Math.min(...ys)));
    x1 = Math.min(base.width, Math.ceil(Math.max(...xs)));
    y1 = Math.min(base.height, Math.ceil(Math.max(...ys)));
    if (!(x1 > x0 && y1 > y0)) throw new Error('The bounding box does not overlap this image.');
  }
  const shrink = Math.max(1, Math.max(x1 - x0, y1 - y0) / maxSize);
  const width = Math.max(1, Math.round((x1 - x0) / shrink));
  const height = Math.max(1, Math.round((y1 - y0) / shrink));
  const data = await Promise.all(
    refs.map(async ({ reader, sample }) => {
      const level = pickLevel(reader, shrink * (reader.width / base.width));
      const fx = level.width / base.width;
      const fy = level.height / base.height;
      const lx = Math.min(level.width - 1, Math.floor(x0 * fx));
      const ly = Math.min(level.height - 1, Math.floor(y0 * fy));
      const win: Window = [
        lx, ly,
        Math.max(lx + 1, Math.min(level.width, Math.round(x1 * fx))),
        Math.max(ly + 1, Math.min(level.height, Math.round(y1 * fy))),
      ];
      return Float32Array.from((await level.read(win, [sample], undefined, [width, height]))[0]!);
    }),
  );
  const [xmin, ymin, xmax, ymax] = base.bounds;
  const rx = (xmax - xmin) / base.width;
  const ry = (ymax - ymin) / base.height;
  return {
    width, height, bands: data, crs: base.crs, nodata: base.nodata,
    bounds: [xmin + x0 * rx, ymax - y1 * ry, xmin + x1 * rx, ymax - y0 * ry],
  };
}
