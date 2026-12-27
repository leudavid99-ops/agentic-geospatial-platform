import { zipSync, strToU8 } from 'fflate';
import { getLanguage, t } from '../../i18n.ts';
import type { VectorLayer } from '../../types.ts';
import { explain } from '../provenance.ts';
import { toCsv, toGeoParquet } from './encode.ts';
import type { Files, GdalJob, GdalLayer } from './gdal.ts';
import { ascii, fitBytes, rename, renamed, split, tableOf, type Column, type Crs, type Family, type Table } from './table.ts';

export type ExportFormat = 'gpkg' | 'gdb' | 'shp' | 'fgb' | 'parquet' | 'geojson' | 'csv';
export const FORMATS: { id: ExportFormat; label: string; detail: string }[] = [
  { id: 'gpkg', label: 'GeoPackage', detail: 'Keeps everything. For QGIS, ArcGIS and most other programs' },
  { id: 'gdb', label: 'File Geodatabase', detail: 'For ArcGIS, as a zipped .gdb folder' },
  { id: 'parquet', label: 'GeoParquet', detail: 'Compact, for Python, DuckDB and data platforms' },
  { id: 'fgb', label: 'FlatGeobuf', detail: 'Quick to read over the web, with a spatial index' },
  { id: 'geojson', label: 'GeoJSON', detail: 'For web maps. Always in longitude and latitude' },
  { id: 'shp', label: 'Shapefile', detail: 'For older programs. Shortens names and long texts' },
  { id: 'csv', label: 'CSV', detail: 'Table for Excel, with coordinates as columns' },
];
export const formatById = (id: string) => FORMATS.find((f) => f.id === id);

export interface Exported { name: string; blob: Blob; /** What differs from the layer, in words. */ notes: string[] }
export type Writer = (job: GdalJob) => Promise<Files>;

/** Without umlauts and spaces, which some programs do not accept in a file name. */
const fileName = (l: VectorLayer) => ascii(l.name).toLowerCase().replace(/^(?=\d)/, 'layer_').slice(0, 50);
const SUFFIX: Record<Family, string> = { points: 'points', lines: 'lines', areas: 'areas' };
const list = (names: string[]) => `${names.slice(0, 8).join(', ')}${names.length > 8 ? ' …' : ''}`;
const changes = (cs: Column[]) => list(renamed(cs).map((c) => `${c.source} → ${c.name}`));

/** Shapefile stores numbers with 15 decimals, texts with 254 bytes, and cannot tell an empty text from none. */
function forShapefile(columns: Column[], notes: string[]): Column[] {
  const [cut, empty, tiny]: string[][] = [[], [], []];
  const out = columns.map((c) => {
    if (c.type === 'real' && c.values.some((v) => v !== null && v !== 0 && Math.abs(Number((v as number).toFixed(15)) / (v as number) - 1) > 1e-9)) tiny!.push(c.source);
    if (c.type !== 'text') return c;
    if (c.values.includes('')) empty!.push(c.source);
    const values = c.values.map((v) => (v === null ? v : fitBytes(v as string, 254)));
    const n = values.filter((v, i) => v !== c.values[i]).length;
    if (n) cut!.push(`${c.source} (${n})`);
    return n ? { ...c, values } : c;
  });
  if (cut!.length) notes.push(t('Texts cut to 254 bytes, with the number of objects: {fields}.', { fields: list(cut!) }));
  if (empty!.length) notes.push(t('Empty texts become missing values: {fields}.', { fields: list(empty!) }));
  if (tiny!.length) notes.push(t('Very small numbers lose digits: {fields}.', { fields: list(tiny!) }));
  return out;
}

function layersFor(format: 'gpkg' | 'gdb' | 'shp' | 'fgb', layer: VectorLayer, table: Table, notes: string[]): GdalLayer[] {
  let { columns } = table;
  if (format === 'shp') columns = forShapefile(columns, notes);
  columns = rename(columns, format === 'gdb' || format === 'shp' ? format : 'plain');
  const base = format === 'gpkg' ? layer.name.replace(/["\\/:]/g, ' ').trim() || fileName(layer) : fileName(layer);
  const of = (what: ReturnType<typeof split>[number], name: string, mixed = false): GdalLayer => ({ name, part: what, columns, mixed });
  const parts = split(table);
  const changed = renamed(columns);
  if (changed.length) {
    notes.push(format === 'shp' ? t('Field names shortened to 10 characters: {fields}. The file field_names.csv lists all of them.', { fields: changes(columns) })
      : t('Field names changed, because the format does not allow them: {fields}.', { fields: changes(columns) }));
  }
  const oneKind = parts.length < 2 && !table.geometries.some((g) => g?.type === 'GeometryCollection');
  if (format === 'fgb' && !oneKind) {
    return [of({ family: 'points', rows: table.geometries.map((_, i) => i), geometries: table.geometries, multi: false, z: false }, base, true)];
  }
  if (parts.length > 1) notes.push(t('Split by kind of geometry, because the format holds one per layer: {parts}.', { parts: parts.map((p) => `${base}_${SUFFIX[p.family]}`).join(', ') }));
  return parts.map((p) => of(p, parts.length > 1 ? `${base}_${SUFFIX[p.family]}` : base));
}

/** Writes a layer completely, or fails. Whatever a format cannot hold is said in the notes. */
export async function exportLayer(layer: VectorLayer, format: ExportFormat, crs: Crs, gdal: Writer): Promise<Exported> {
  if (!layer.data.features.length) throw new Error(t('"{name}" has no objects to export.', { name: layer.name }));
  const base = fileName(layer);
  if (format === 'geojson') {
    return { name: `${base}.geojson`, blob: new Blob([JSON.stringify(layer.data)], { type: 'application/geo+json' }), notes: [] };
  }
  const table = tableOf(layer, crs);
  const { notes } = table;
  if (format === 'parquet') return { name: `${base}.parquet`, blob: new Blob([toGeoParquet(table)], { type: 'application/vnd.apache.parquet' }), notes };
  if (format === 'csv') {
    const separator = getLanguage() === 'de' ? ';' : ',';
    notes.push(t('CSV stores no field types and no coordinate system. The column names tell which coordinates they are.'));
    const zeros = table.columns.filter((c) => c.type === 'text' && c.values.some((v) => /^0\d+$/.test(String(v)))).map((c) => c.source);
    if (zeros.length) notes.push(t('Excel drops the zeros at the start when it opens the file directly: {fields}. Import these columns as text.', { fields: list(zeros) }));
    return { name: `${base}.csv`, blob: new Blob([toCsv(table, separator)], { type: 'text/csv;charset=utf-8' }), notes };
  }
  const layers = layersFor(format, layer, table, notes);
  if (format === 'gdb') {
    const [flags, dates, big] = (['bool', 'date', 'int64'] as const).map((type) => table.columns.filter((c) => c.type === type).map((c) => c.source));
    if (flags!.length) notes.push(t('Yes and no are stored as 1 and 0: {fields}.', { fields: list(flags!) }));
    if (dates!.length) notes.push(t('Dates get the time 00:00: {fields}.', { fields: list(dates!) }));
    if (big!.length) notes.push(t('Large whole numbers are stored as decimal numbers, with the same value: {fields}.', { fields: list(big!) }));
  }
  const files = await gdal({
    format: ({ gpkg: 'GPKG', gdb: 'OpenFileGDB', shp: 'ESRI Shapefile', fgb: 'FlatGeobuf' } as const)[format], crs, layers, file: base,
    about: [layer.name, ...explain(layer.provenance)].join('. '),
  });
  if (format === 'gpkg' || format === 'fgb') {
    const [bytes] = Object.values(files);
    return { name: `${base}.${format}`, blob: new Blob([bytes!]), notes };
  }
  if (format === 'shp' && renamed(layers[0]!.columns).length) {
    files['field_names.csv'] = strToU8(`\uFEFFshapefile,original\r\n${layers[0]!.columns.map((c) => `${c.name},"${c.source.replaceAll('"', '""')}"`).join('\r\n')}\r\n`) as Uint8Array<ArrayBuffer>;
  }
  return { name: format === 'gdb' ? `${base}.gdb.zip` : `${base}_shp.zip`, blob: new Blob([zipSync(files) as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), notes };
}
