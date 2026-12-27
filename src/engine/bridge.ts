import { fitBounds, zoomToLayer } from '../geo/mapController.ts';
import { checkBands, openRaster, readRegion } from '../geo/raster.ts';
import { rasterStyle } from '../geo/rasterStyle.ts';
import { needsSigning } from '../stac/sign.ts';
import { CATALOGS, searchItems, type CatalogId } from '../stac/stac.ts';
import { addRaster, addVector, findLayer, patchLayer, removeLayer } from '../store/layers.ts';
import type { BBox, Layer, Metadata, Provenance, RasterSource, RasterStyle, VectorStyle } from '../types.ts';
import { backendAvailable, callBackend } from './backend.ts';

interface CogRequest {
  urls: string[];
  name: string;
  bands: number[] | null;
  style: Partial<RasterStyle>;
  opacity?: number | null;
  zoom?: boolean;
}
type Origin = Layer['origin'];

const cogSource = (urls: string[]): Extract<RasterSource, { type: 'cog' }> => ({
  type: 'cog', urls,
  ...(urls.some(needsSigning) ? { sign: 'planetary-computer' as const } : {}),
});

function finish(layer: Layer, o: { opacity?: number | null; zoom?: boolean }): void {
  if (o.opacity != null) patchLayer(layer.id, { opacity: Math.max(0, Math.min(1, o.opacity)) });
  if (o.zoom && layer.bbox) fitBounds(layer.bbox);
}

/** Opens the image before adding it, so a bad URL or band is an error and not an empty layer. */
export async function addRasterSource(
  source: RasterSource, o: Omit<CogRequest, 'urls'>, origin: Origin, about: { metadata?: Metadata; provenance?: Provenance } = {},
): Promise<void> {
  const raster = await openRaster(source);
  const style = rasterStyle(raster.bandCount, o.style, { bands: o.bands });
  checkBands(raster, style.bands);
  finish(addRaster({ name: o.name, origin, source, style, bbox: raster.bbox, ...about }), o);
}
const hostOf = (url: string | undefined) => (url && URL.canParse(url) ? new URL(url).host : undefined);
export const addCog = (r: CogRequest, origin: Origin) => addRasterSource(cogSource(r.urls), r, origin, { provenance: { kind: 'external', publisher: hostOf(r.urls[0]) } });

export function zoomTo(p: { layer?: string; bbox?: BBox }): void {
  if (p.bbox) fitBounds(p.bbox);
  else zoomToLayer(p.layer ?? '');
}

/** Fire-and-forget calls from Python. */
export async function bridgePost(method: string, payload: string, array?: Float32Array): Promise<void> {
  const p = JSON.parse(payload) as never;
  switch (method) {
    case 'add_geojson': {
      const r = p as { data: unknown; name: string; style: Partial<VectorStyle>; opacity: number | null; zoom: boolean };
      return finish(addVector(r.data, { name: r.name, origin: 'python', style: r.style }), r);
    }
    case 'add_cog':
      return addCog(p, 'python');
    case 'add_raster': {
      const r = p as CogRequest & {
        width: number; height: number; count: number; crs: string; bounds: [number, number, number, number];
      };
      const size = r.width * r.height;
      const bands = Array.from({ length: r.count }, (_, i) => array!.subarray(i * size, (i + 1) * size));
      const { width, height, bounds, crs } = r;
      return addRasterSource({ type: 'array', array: { width, height, bounds, crs, bands } }, r, 'python');
    }
    case 'zoom_to':
      return zoomTo(p);
    case 'remove_layer': {
      const layer = findLayer((p as { name: string }).name);
      if (layer) removeLayer(layer.id);
      return;
    }
    default:
      throw new Error(`Unknown bridge method ${method}`);
  }
}

let nextArray = 1;

/** Calls from Python that return a value. */
export async function bridgeCall(method: string, payload: string): Promise<{ value: string; array?: Float32Array }> {
  const p = JSON.parse(payload) as never;
  const json = (v: unknown) => ({ value: JSON.stringify(v) });
  switch (method) {
    case 'sql': {
      const { queryRows } = await import('./sql/duckdb.ts');
      return json(await queryRows((p as { query: string }).query));
    }
    case 'read_cog': {
      const r = p as { urls: string[]; bands: number[] | null; bbox: BBox | null; maxSize: number };
      const raster = await openRaster(cogSource(r.urls));
      const bands = r.bands ?? Array.from({ length: raster.bandCount }, (_, i) => i + 1);
      const region = await readRegion(raster, bands, r.bbox, Math.max(1, Math.min(4096, r.maxSize)));
      const size = region.width * region.height;
      const array = new Float32Array(size * region.bands.length);
      region.bands.forEach((b, i) => array.set(b, i * size));
      const { width, height, bounds, crs, nodata } = region;
      return { ...json({ key: `a${nextArray++}`, count: bands.length, width, height, bounds, crs, nodata }), array };
    }
    case 'stac_search': {
      const r = p as { catalog: CatalogId; collection: string; bbox: BBox; start: string; end: string; maxCloud: number; limit: number };
      if (!(r.catalog in CATALOGS)) {
        throw new Error(`Unknown catalog "${r.catalog}". Use one of: ${Object.keys(CATALOGS).join(', ')}.`);
      }
      return json(await searchItems(r, r));
    }
    case 'backend_health':
      return json(await backendAvailable());
    case 'backend': {
      const r = p as { path: string; payload: unknown };
      return json(await callBackend(r.path, r.payload));
    }
    default:
      throw new Error(`Unknown bridge method ${method}`);
  }
}
