import type { Column, Crs, Part } from './table.ts';
import { wkbName } from './table.ts';

export type GdalFormat = 'GPKG' | 'OpenFileGDB' | 'FlatGeobuf' | 'ESRI Shapefile';
export interface GdalLayer { name: string; part: Part; columns: Column[]; mixed?: boolean }
export interface GdalJob { format: GdalFormat; crs: Crs; layers: GdalLayer[]; /** Name of the file without extension. */ file: string; about: string }
interface Dataset { pointer: number }
/** The parts of gdal3.js used here. */
export interface Gdal {
  open(path: string): Promise<{ datasets: Dataset[]; errors: unknown[] }>;
  close(d: Dataset): Promise<void>;
  ogr2ogr(d: Dataset, options: string[], name: string): Promise<unknown>;
  getInfo(d: Dataset): Promise<{ layers: { name: string; featureCount: number }[] }>;
  Module: { FS: FileSystem };
}
export type Files = Record<string, Uint8Array<ArrayBuffer>>;
interface FileSystem {
  readdir(p: string): string[]; readFile(p: string): Uint8Array<ArrayBuffer>; writeFile(p: string, d: string): void; unlink(p: string): void; rmdir(p: string): void;
  stat(p: string): { mode: number }; isDir(mode: number): boolean; mkdirTree(p: string): void;
}
const xml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const TYPE = { text: 'String', int32: 'Integer', int64: 'Integer64', real: 'Real', bool: 'Integer', date: 'Date' } as const;

/** The features as GeoJSON with plain column names, and a description that gives GDAL the exact types, which it would otherwise guess. */
function describe(l: GdalLayer, crs: Crs, path: string): { json: string; vrt: string } {
  const { part, columns } = l;
  const features = part.rows.map((row, i) => {
    const properties: Record<string, unknown> = {};
    // A value must exist once for each column, or GDAL does not know it.
    columns.forEach((c, k) => { properties[`c${k}`] = c.values[row]; });
    return JSON.stringify({ type: 'Feature', properties, geometry: part.geometries[i] });
  });
  const fields = columns.map((c, k) => `<Field name="${xml(c.name)}" src="c${k}" type="${TYPE[c.type]}"${c.type === 'bool' ? ' subtype="Boolean"' : ''}${c.name === c.source ? '' : ` alternativeName="${xml(c.source)}"`}/>`);
  return {
    json: `{"type":"FeatureCollection","features":[\n${features.join(',\n')}\n]}`,
    vrt: `<OGRVRTLayer name="${xml(l.name)}"><SrcDataSource>/input/${path}.geojson</SrcDataSource><OpenOptions><OOI key="DATE_AS_STRING">YES</OOI></OpenOptions><SrcLayer>${path}</SrcLayer>`
      + `<GeometryType>${l.mixed ? 'wkbUnknown' : wkbName(part)}</GeometryType><LayerSRS>EPSG:${crs}</LayerSRS>${fields.join('')}</OGRVRTLayer>`,
  };
}

const EXT = { GPKG: 'gpkg', OpenFileGDB: 'gdb', FlatGeobuf: 'fgb', 'ESRI Shapefile': 'shp' } as const;

function clean(fs: FileSystem, path: string): void {
  for (const f of fs.readdir(path)) {
    if (f === '.' || f === '..') continue;
    const p = `${path}/${f}`;
    if (fs.isDir(fs.stat(p).mode)) { clean(fs, p); fs.rmdir(p); } else fs.unlink(p);
  }
}
function collect(fs: FileSystem, path: string, prefix = ''): Files {
  const out: Files = {};
  for (const f of fs.readdir(path)) {
    if (f === '.' || f === '..') continue;
    const p = `${path}/${f}`;
    if (fs.isDir(fs.stat(p).mode)) Object.assign(out, collect(fs, p, `${prefix}${f}/`));
    else out[prefix + f] = fs.readFile(p);
  }
  return out;
}
const message = (e: unknown) => (Array.isArray(e) ? e : [e]).map((x) => (x as Error)?.message ?? String(x)).join(' ');

/** Writes the layers, then opens the result again and compares the number of objects. */
export async function writeWithGdal(gdal: Gdal, job: GdalJob): Promise<Files> {
  const fs = gdal.Module.FS;
  fs.mkdirTree('/input');
  fs.mkdirTree('/output');
  // A GeoPackage or geodatabase holds all layers, the other formats one per file.
  const files = job.format === 'GPKG' || job.format === 'OpenFileGDB' ? [{ name: job.file, layers: job.layers }] : job.layers.map((l) => ({ name: l.name, layers: [l] }));
  try {
    clean(fs, '/output');
    for (const { name, layers } of files) {
      const described = layers.map((l, i) => {
        const { json, vrt } = describe(l, job.crs, `layer${i}`);
        fs.writeFile(`/input/layer${i}.geojson`, json);
        return vrt;
      });
      fs.writeFile('/input/all.vrt', `<OGRVRTDataSource>${described.join('')}</OGRVRTDataSource>`);
      const { datasets, errors } = await gdal.open('/input/all.vrt');
      const source = datasets[0];
      if (!source) throw new Error(message(errors));
      const taken = new Set(layers[0]!.columns.map((c) => c.name.toLowerCase()));
      const free = (n: string) => { while (taken.has(n)) n += '_'; return n; };
      const layerOptions = { GPKG: [`FID=${free('fid')}`, `GEOMETRY_NAME=${free('geom')}`, `DESCRIPTION=${job.about}`], OpenFileGDB: [], 
        // The index has no place for objects without a shape.
        FlatGeobuf: layers[0]!.part.geometries.includes(null) ? ['SPATIAL_INDEX=NO'] : [], 'ESRI Shapefile': ['ENCODING=UTF-8'] }[job.format];
      try {
        await gdal.ogr2ogr(source, ['-f', job.format, '-a_srs', `EPSG:${job.crs}`, ...layerOptions.flatMap((o) => ['-lco', o])], name);
      } finally {
        await gdal.close(source);
      }
      const back = (await gdal.open(`/output/${name}.${EXT[job.format]}`)).datasets[0];
      if (!back) throw new Error(`${name} cannot be read again.`);
      const info = await gdal.getInfo(back);
      await gdal.close(back);
      layers.forEach((l, i) => {
        const count = info.layers[i]?.featureCount ?? 0;
        if (count !== l.part.rows.length) throw new Error(`${l.name}: ${count} / ${l.part.rows.length}`);
      });
    }
    return collect(fs, '/output');
  } catch (e) {
    throw new Error(message(e));
  } finally {
    clean(fs, '/input');
    clean(fs, '/output');
  }
}
