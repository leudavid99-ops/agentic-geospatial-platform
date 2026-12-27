import type { FeatureCollection, Geometry } from 'geojson';
import { addRasterSource } from '../engine/bridge.ts';
import { addVector, findLayer } from '../store/layers.ts';
import { needsSigning } from '../stac/sign.ts';
import { zoomToLayer } from './mapController.ts';

export const ACCEPT = '.geojson,.json,.parquet,.geoparquet,.csv,.tsv,.tif,.tiff,.zip';
type Kind = 'geojson' | 'parquet' | 'csv' | 'tiff' | 'shapefile';

export function kindOf(name: string): Kind | null {
  const ext = /\.([a-z]+)$/i.exec(name.split(/[?#]/)[0]!)?.[1]?.toLowerCase();
  switch (ext) {
    case 'geojson': case 'json': return 'geojson';
    case 'parquet': case 'geoparquet': return 'parquet';
    case 'csv': case 'tsv': return 'csv';
    case 'tif': case 'tiff': return 'tiff';
    case 'zip': return 'shapefile';
    default: return null;
  }
}
export function baseName(path: string): string {
  const last = path.split(/[?#]/)[0]!.split('/').pop() ?? path;
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch { /* keep the raw name */ }
  return name.replace(/\.[a-z]+$/i, '') || 'Layer';
}

/** Adds a file or URL to the map. Returns a note for the user, or null. */
export async function importData(source: File | string): Promise<{ name: string; note: string | null }> {
  const path = typeof source === 'string' ? source : source.name;
  const kind = kindOf(path);
  const name = baseName(path);
  if (!kind) {
    throw new Error(`${path} is not a supported type. Use GeoJSON, GeoParquet, CSV, GeoTIFF or a zipped Shapefile.`);
  }
  // A file from the web is not the person's own.
  const from = typeof source === 'string' ? { provenance: { kind: 'external' as const, publisher: new URL(source, location.href).host } } : {};
  let note: string | null = null;
  if (kind === 'tiff') {
    await addRasterSource(
      typeof source === 'string'
        ? { type: 'cog', urls: [source], ...(needsSigning(source) ? { sign: 'planetary-computer' as const } : {}) }
        : { type: 'file', file: source },
      { name, bands: null, style: {} }, 'file', from,
    );
  } else if (kind === 'parquet' || kind === 'csv') {
    const { readTable, resultFeatures } = await import('../engine/sql/duckdb.ts');
    const table = await readTable(source, kind);
    note = table.note;
    addVector({ type: 'FeatureCollection', features: resultFeatures(table.result) }, { name, origin: 'file', ...from });
  } else {
    const file = typeof source === 'string' ? await download(source) : source;
    if (kind === 'geojson') {
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error(`${path} is not valid JSON.`);
      }
      addVector(data, { name, origin: 'file', ...from });
    } else {
      const { default: shp } = await import('shpjs');
      const parsed = (await shp(await file.arrayBuffer())) as (FeatureCollection<Geometry> & { fileName?: string }) | (FeatureCollection<Geometry> & { fileName?: string })[];
      const parts = [parsed].flat();
      if (!parts.length) throw new Error(`${path} has no .shp file inside.`);
      for (const part of parts) {
        addVector(part, { name: parts.length > 1 ? baseName(part.fileName ?? name) : name, origin: 'file', ...from });
      }
    }
  }
  const layer = findLayer(name);
  if (layer?.bbox) zoomToLayer(layer.id);
  return { name, note };
}

async function download(url: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error(`Could not download ${url}. The server may not allow requests from browsers (CORS), or the address is wrong.`);
  }
  if (!response.ok) throw new Error(`Could not download ${url}: HTTP ${response.status}.`);
  return response.blob();
}
